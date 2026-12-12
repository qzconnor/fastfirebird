// BLOB-Inhalte lesen und schreiben, mit mehreren Anfragen unterwegs statt einer je Roundtrip.
// Lesen: op_get_segment liefert höchstens 64 KiB je Antwort (Pufferlänge USHORT, server.cpp: get_segment); mehrere
// Anfragen gehen voraus. Nach dem Ende beantwortet der Server weitere Anfragen mit Status 2 ohne Daten, deshalb
// darf der Vorausabruf über das Ende hinausgehen.
// Schreiben: op_batch_segments trägt mehrere Segmente je Paket (server.cpp: put_segment), eine Antwort je Paket.

import { FirebirdError, isError } from '../errors.ts';
import type { Response } from './ops/response.ts';
import { collectSegments } from './ops/statement.ts';

/**
 * Ausstehende op_get_segment beim Lesen (je bis 64 KiB). Gemessen B6r (100 MiB, Windows): Tiefe 1 734 ms, 2 395 ms,
 * 4 314 ms, 8 286 ms, 16 272 ms.
 */
export const BLOB_READ_AHEAD = 8;
/**
 * Bytes je op_batch_segments-Paket. Gemessen B6w (100 MiB, Windows) mit Paket/Fenster 64 KiB/1 MiB 1 655 ms,
 * 256 KiB/2 MiB 1 602 ms, 1 MiB/8 MiB 1 717 ms: das Schreiben begrenzt der Server.
 */
export const BLOB_PACKET_BYTES = 256 * 1024;
/** Höchstens so viele Bytes unbestätigt unterwegs, bevor der Schreiber auf Antworten wartet. */
export const BLOB_WRITE_WINDOW = 2 * 1024 * 1024;

/** Status in der Antwort auf op_get_segment: 2 = Ende des BLOBs. */
const SEGMENT_EOF = 2;

/** Liest einen geöffneten BLOB in Stücken; `request(n)` schickt n op_get_segment und liefert die Antworten. */
export class SegmentReader {
  private readonly request: (count: number) => Promise<Response>[];
  private readonly depth: number;
  private pending: Promise<Response>[] = [];
  private eof = false;

  constructor(request: (count: number) => Promise<Response>[], depth = BLOB_READ_AHEAD) {
    this.request = request;
    this.depth = Math.max(1, depth);
  }

  get done(): boolean {
    return this.eof && this.pending.length === 0;
  }

  /** Nächste Segmente (mindestens eins); undefined am Ende. */
  async next(): Promise<Buffer[] | undefined> {
    for (;;) {
      if (this.pending.length === 0) {
        if (this.eof) return undefined;
        this.pending = this.request(this.depth);
      }
      const r = await (this.pending.shift() as Promise<Response>);
      if (isError(r.status)) {
        this.eof = true;
        await this.drain();
        throw new FirebirdError(r.status);
      }
      if (r.object === SEGMENT_EOF) this.eof = true;
      else if (!this.eof && this.pending.length <= this.depth >> 1) this.pending.push(...this.request(this.depth - this.pending.length));
      const chunks: Buffer[] = [];
      collectSegments(r.data, chunks);
      if (chunks.length > 0) return chunks;
    }
  }

  /** Ausstehende Antworten abholen (vor op_close_blob, damit die Reihenfolge stimmt). */
  async drain(): Promise<void> {
    this.eof = true;
    const pending = this.pending;
    this.pending = [];
    await Promise.allSettled(pending);
  }
}

/**
 * Schreibt in einen angelegten BLOB; `put(data)` schickt die Daten als op_batch_segments-Pakete und liefert deren
 * Antworten. Kleine Stücke werden gesammelt, damit die Segmente nicht winzig werden.
 */
export class SegmentWriter {
  private readonly put: (data: Uint8Array) => Promise<Response[]>;
  private readonly inFlight: Array<{ bytes: number; done: Promise<Response[]> }> = [];
  private inFlightBytes = 0;
  private buffered: Buffer[] = [];
  private bufferedBytes = 0;
  private failure: FirebirdError | undefined;

  constructor(put: (data: Uint8Array) => Promise<Response[]>) {
    this.put = put;
  }

  async write(data: Uint8Array): Promise<void> {
    this.check();
    if (data.length === 0) return;
    if (this.bufferedBytes === 0 && data.length >= BLOB_PACKET_BYTES) {
      for (let p = 0; p < data.length; p += BLOB_PACKET_BYTES) {
        await this.send(data.subarray(p, Math.min(p + BLOB_PACKET_BYTES, data.length)));
      }
      return;
    }
    this.buffered.push(Buffer.from(data));
    this.bufferedBytes += data.length;
    if (this.bufferedBytes >= BLOB_PACKET_BYTES) await this.flushBuffered();
  }

  /** Rest senden und auf alle Antworten warten; wirft den ersten Fehler. */
  async finish(): Promise<void> {
    await this.flushBuffered();
    while (this.inFlight.length > 0) await this.settleOldest();
    this.check();
  }

  /** Auf alle Antworten warten, ohne Fehler zu werfen (vor op_cancel_blob). */
  async abandon(): Promise<void> {
    this.buffered = [];
    this.bufferedBytes = 0;
    const all = this.inFlight.splice(0).map((f) => f.done);
    this.inFlightBytes = 0;
    await Promise.allSettled(all);
  }

  private async flushBuffered(): Promise<void> {
    if (this.bufferedBytes === 0) return;
    const data = this.buffered.length === 1 ? this.buffered[0] : Buffer.concat(this.buffered, this.bufferedBytes);
    this.buffered = [];
    this.bufferedBytes = 0;
    await this.send(data);
  }

  private async send(data: Uint8Array): Promise<void> {
    while (this.inFlight.length > 0 && this.inFlightBytes + data.length > BLOB_WRITE_WINDOW) await this.settleOldest();
    this.check();
    this.inFlight.push({ bytes: data.length, done: this.put(data) });
    this.inFlightBytes += data.length;
  }

  private async settleOldest(): Promise<void> {
    const oldest = this.inFlight.shift();
    if (!oldest) return;
    this.inFlightBytes -= oldest.bytes;
    const responses = await oldest.done;
    for (const r of responses) if (isError(r.status) && !this.failure) this.failure = new FirebirdError(r.status);
  }

  private check(): void {
    if (this.failure) throw this.failure;
  }
}
