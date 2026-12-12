// BLOBs als Datenstrom: lesen mit Vorausabruf, schreiben mit begrenztem Fenster (src/wire/blob.ts).

import { Readable } from 'node:stream';
import { SegmentReader, SegmentWriter } from '../wire/blob.ts';
import { BlobId } from '../wire/message.ts';
import type { Session } from './session.ts';

/**
 * Offener BLOB zum Lesen. `for await (const chunk of reader)` liefert Buffer (je Antwort des Servers bis 64 KiB);
 * `stream()` macht daraus einen Readable. Am Ende (oder bei `break`) schließt er sich selbst.
 */
export class BlobReader implements AsyncIterable<Buffer> {
  private readonly session: Session;
  private readonly handle: number;
  private readonly reader: SegmentReader;
  private closing: Promise<void> | undefined;

  /** @internal */
  constructor(session: Session, handle: number) {
    this.session = session;
    this.handle = handle;
    this.reader = new SegmentReader((n) => session.wire.requestSegments(handle, n));
  }

  /** Nächstes Stück; undefined am Ende (der BLOB ist dann geschlossen). */
  async read(): Promise<Buffer | undefined> {
    if (this.closing) return undefined;
    let segments: Buffer[] | undefined;
    try {
      segments = await this.reader.next();
    } catch (e) {
      await this.close().catch(() => {});
      throw e;
    }
    if (!segments) {
      await this.close();
      return undefined;
    }
    return segments.length === 1 ? segments[0] : Buffer.concat(segments);
  }

  /** Den ganzen Rest lesen. */
  async readAll(): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for (let c = await this.read(); c; c = await this.read()) chunks.push(c);
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
  }

  /** BLOB schließen; ungelesene Daten werden verworfen. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      await this.reader.drain();
      if (!this.session.closed) await this.session.run((wire) => wire.closeBlob(this.handle));
    })();
    return this.closing;
  }

  /** Als Node-Readable (Gegendruck über den Vorausabruf). */
  stream(): Readable {
    return Readable.from(this, { objectMode: false });
  }

  [Symbol.asyncIterator](): AsyncIterator<Buffer> {
    return {
      next: async () => {
        const value = await this.read();
        return value ? { value, done: false } : { value: undefined, done: true };
      },
      return: async () => {
        await this.close();
        return { value: undefined, done: true };
      },
    };
  }
}

/**
 * Neuer BLOB zum Schreiben. Nach `close()` ist die gelieferte BlobId als Parameter einer BLOB-Spalte verwendbar
 * (in derselben Transaktion). `cancel()` verwirft den BLOB.
 */
export class BlobWriter {
  private readonly session: Session;
  private readonly handle: number;
  private readonly id: bigint;
  private readonly writer: SegmentWriter;
  private finished = false;

  /** @internal */
  constructor(session: Session, handle: number, id: bigint) {
    this.session = session;
    this.handle = handle;
    this.id = id;
    this.writer = new SegmentWriter((d) => session.wire.putSegments(handle, d));
  }

  /** Daten anhängen (Text als UTF-8). Wartet nur, wenn zu viele Daten unbestätigt unterwegs sind. */
  async write(data: Uint8Array | string): Promise<void> {
    if (this.finished) throw new Error('BLOB ist bereits geschlossen');
    try {
      await this.writer.write(typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
    } catch (e) {
      await this.cancel();
      throw e;
    }
  }

  /** Alles senden, BLOB schließen; liefert die ID für einen Parameter. */
  async close(): Promise<BlobId> {
    if (this.finished) throw new Error('BLOB ist bereits geschlossen');
    try {
      await this.writer.finish();
    } catch (e) {
      await this.cancel();
      throw e;
    }
    this.finished = true;
    await this.session.run((wire) => wire.closeBlob(this.handle));
    return new BlobId(this.id, 0, 0);
  }

  /** BLOB verwerfen (op_cancel_blob). */
  async cancel(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    await this.writer.abandon();
    if (!this.session.closed) await this.session.run((wire) => wire.closeBlob(this.handle, true)).catch(() => {});
  }
}
