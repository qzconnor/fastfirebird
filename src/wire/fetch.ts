// Zeilen eines offenen Cursors holen (op_fetch), mit Vorausabruf und Gegendruck.
//
// Der Server liest nach jedem Block schon die nächsten Zeilen in seinen Zwischenspeicher (src/remote/server/
// server.cpp: rem_port::fetch, Schleife nach send). Der Client hält zusätzlich die Leitung voll: Den nächsten
// op_fetch schickt er im laufenden Block, sobald dessen halbe Zeilenzahl oder 32 KB Zeilendaten da sind,
// spätestens an dessen Ende. Es sind höchstens zwei op_fetch unterwegs. Kleine Ergebnisse (unter der Schwelle)
// lösen keinen Vorausabruf aus.
//
// Zur Schwelle (gemessen unter Windows gegen FB 5 in Docker, fetchSize 400; Ursache nicht geklärt, der Client
// wartete jeweils bei gleicher CPU-Zeit): Der Server beendet Blöcke auch vorzeitig, nach 16 Netzwerkpaketen
// (MAX_PACKETS_PER_BATCH in remote.h), bei B4 (~600 Byte je Zeile) nach ~210 Zeilen. Ging der Vorausabruf erst kurz
// vor diesem Ende hinaus, dauerte B4 ein Vielfaches (0,63 s ab Zeile 1–100, 1,2 s ab 150, 1,9 s ab 200). B3
// (~140 Byte je Zeile, Blöcke voll) war dagegen mit einem sehr frühen Vorausabruf langsamer (2,5 s ab Zeile 64 =
// 9 KB, 2,07 s ab Zeile 200). Eine Byte-Schwelle von 24 bis 48 KB passt zu beiden (B3 2,08–2,12 s, B4 0,69–0,74 s).
// Ist der Cursor beim vorausgeschickten op_fetch schon am Ende, antwortet der Server darauf mit isc_req_sync
// (gemessen an FB 3, 4 und 5; die Verbindung bleibt brauchbar); diese Antwort wird verworfen.
//
// Gegendruck: Liegen mehr als `maxBuffered` Zeilen ungelesen vor, wird nichts nachgefordert, bis der Verbraucher
// Zeilen abholt (Cursor- und Stream-Modus; konstanter Speicher unabhängig von der Zeilenzahl).
//
// Zeilen werden beim Eintreffen abgelegt (XdrReader.mark nach jeder Zeile), nicht erst am Blockende: dekodiert als
// Arrays oder Objekte (ArrayStore), roh für RowView (raw.ts) oder spaltenweise (columnar.ts).

import { FirebirdError, isError, ProtocolError } from '../errors.ts';
import type { RowDecoder } from './decoder.ts';
import { type Response, readOperation, readResponseBody } from './ops/response.ts';
import { Op } from './protocol.ts';
import type { Parser } from './socket.ts';
import type { XdrReader } from './xdr-reader.ts';

/** Status in op_fetch_response, wenn der Cursor am Ende ist. */
export const FETCH_EOF = 100;

/** Was der Fetcher von der Verbindung braucht: op_fetch senden und den Leser sofort anmelden. */
export interface FetchChannel {
  sendFetch(statement: number, outBlr: Uint8Array, count: number, parse: Parser<void>): Promise<void>;
}

/** Ablage für empfangene Zeilen. B: was take() liefert, z. B. ein Array von Zeilen. */
export interface RowStore<B> {
  /** Eine Zeile lesen und ablegen. Ist sie unvollständig, wirft add NEED_MORE, ohne etwas abzulegen. */
  add(r: XdrReader): void;
  /** Abgelegte, noch nicht abgeholte Zeilen. */
  readonly count: number;
  /** Abgelegte Zeilen abholen; danach ist die Ablage leer. */
  take(): B;
  /** Abgelegte Zeilen verwerfen. */
  clear(): void;
  /** Am Ende jedes Parser-Aufrufs: Daten, die noch auf den Empfangspuffer verweisen, übernehmen. */
  flush?(): void;
}

/** Zeilen dekodiert, als Array. */
export class ArrayStore<T> implements RowStore<T[]> {
  private rows: T[] = [];
  private readonly decode: RowDecoder<T>;

  constructor(decode: RowDecoder<T>) {
    this.decode = decode;
  }

  add(r: XdrReader): void {
    this.rows.push(this.decode(r));
  }

  get count(): number {
    return this.rows.length;
  }

  take(): T[] {
    const out = this.rows;
    this.rows = [];
    return out;
  }

  clear(): void {
    this.rows = [];
  }
}

/** Ziel für die Zeilen eines Blocks. */
interface BatchSink {
  onRow(batch: BatchParser): void;
  onEnd(batch: BatchParser, status: number): void;
  onError(batch: BatchParser, response: Response): void;
}

/**
 * Liest die Antwort auf einen op_fetch: Zeilen als op_fetch_response mit einer Nachricht, abgeschlossen von
 * op_fetch_response ohne Nachricht (Status 0: weitere Zeilen abholbar, 100: Ende) oder op_response bei Fehler.
 */
export class BatchParser {
  rows = 0;
  /** Bytes der Zeilen dieses Blocks (ohne Paketköpfe). */
  bytes = 0;
  private readonly store: RowStore<unknown>;
  private readonly sink: BatchSink;

  constructor(store: RowStore<unknown>, sink: BatchSink) {
    this.store = store;
    this.sink = sink;
  }

  readonly parse = (r: XdrReader): void => {
    try {
      this.parseRows(r);
    } finally {
      // Danach darf der Empfänger den Puffer weiterverwenden
      this.store.flush?.();
    }
  };

  private parseRows(r: XdrReader): void {
    for (;;) {
      const op = readOperation(r);
      if (op === Op.fetchResponse) {
        const status = r.int32();
        const messages = r.int32();
        if (messages === 0) {
          this.sink.onEnd(this, status);
          return;
        }
        const start = r.pos;
        this.store.add(r);
        this.bytes += r.pos - start;
        r.mark = r.pos;
        this.rows++;
        this.sink.onRow(this);
      } else if (op === Op.response) {
        this.sink.onError(this, readResponseBody(r));
        return;
      } else {
        throw new ProtocolError(`op_fetch_response erwartet, Server sendet Operation ${op}`);
      }
    }
  }
}

/** Byte-Schwelle für den Vorausabruf im laufenden Block (die Zeilenschwelle ist der halbe Block). */
const AHEAD_BYTES = 32 * 1024;

export interface FetcherOptions {
  /** Zeilen je op_fetch. */
  fetchSize: number;
  /** Höchstens so viele ungelesene Zeilen, bevor nachgefordert wird; Infinity = alles sammeln. */
  maxBuffered: number;
}

/** Holt die Zeilen eines Cursors in eine Ablage; take() bzw. all() liefern deren Inhalt (B). */
export class RowFetcher<B> implements BatchSink {
  /** Ende erreicht (alle Zeilen empfangen). */
  eof = false;
  error: Error | undefined;

  /** Gesendete op_fetch, deren Antwort noch nicht vollständig ist (älteste zuerst). */
  private readonly pending: BatchParser[] = [];
  private closed = false;
  private wake: (() => void) | undefined;

  private readonly channel: FetchChannel;
  private readonly statement: number;
  private readonly outBlr: Uint8Array;
  private readonly store: RowStore<B>;
  private readonly fetchSize: number;
  private readonly maxBuffered: number;
  /** Ab so vielen Zeilen bzw. Bytes im laufenden Block wird der nächste angefordert. */
  private readonly aheadRows: number;

  constructor(channel: FetchChannel, statement: number, outBlr: Uint8Array, store: RowStore<B>, options: FetcherOptions) {
    this.channel = channel;
    this.statement = statement;
    this.outBlr = outBlr;
    this.store = store;
    this.fetchSize = options.fetchSize;
    this.maxBuffered = options.maxBuffered;
    this.aheadRows = Math.max(1, options.fetchSize >> 1);
  }

  /**
   * Leser für einen op_fetch, den der Aufrufer selbst schreibt (z. B. im selben Paket wie op_execute). Muss
   * unmittelbar nach dem Senden angemeldet werden: `socket.receive(fetcher.firstBatch())`.
   */
  firstBatch(): Parser<void> {
    const batch = new BatchParser(this.store, this);
    this.pending.push(batch);
    return batch.parse;
  }

  /** Den ersten op_fetch selbst schicken (ohne op_execute im selben Paket). */
  start(): void {
    this.request();
  }

  /** Zeilen von op_fetch, wenn der Aufrufer den ersten Block selbst angemeldet hat: Fehler der Verbindung melden. */
  watch(received: Promise<void>): void {
    received.catch((e: Error) => this.fail(e));
  }

  /** Alle Zeilen bis zum Ende (nur mit maxBuffered = Infinity sinnvoll). */
  async all(): Promise<B> {
    while (!this.eof) {
      if (this.error) throw this.error;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
    if (this.error) throw this.error;
    return this.store.take();
  }

  /** Alle bisher empfangenen Zeilen abholen; wartet, bis welche da sind. undefined = Ende. */
  async take(): Promise<B | undefined> {
    for (;;) {
      if (this.store.count > 0) {
        const out = this.store.take();
        this.topUp();
        return out;
      }
      if (this.error) throw this.error;
      if (this.eof || this.closed) return undefined;
      this.topUp();
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  /** Nichts mehr anfordern; noch unterwegs befindliche Antworten werden gelesen und verworfen. */
  close(): void {
    this.closed = true;
    this.store.clear();
    this.notify();
  }

  // --- BatchSink --------------------------------------------------------------------------------------------

  onRow(batch: BatchParser): void {
    if (this.closed) {
      this.store.clear();
      return;
    }
    // Laufender Block weit genug und der jüngste angeforderte: nächsten schon jetzt anfordern
    if (this.pending.length === 1 && this.ahead(batch)) this.topUp();
    if (this.wake) this.notify();
  }

  onEnd(batch: BatchParser, status: number): void {
    this.finish(batch);
    if (this.eof || this.error) return; // Antwort auf einen vorausgeschickten op_fetch nach dem Ende
    if (status === FETCH_EOF) this.eof = true;
    else this.topUp();
    this.notify();
  }

  onError(batch: BatchParser, response: Response): void {
    this.finish(batch);
    if (this.eof || this.error) return;
    this.error = isError(response.status)
      ? new FirebirdError(response.status)
      : new ProtocolError('op_response ohne Fehler als Antwort auf op_fetch');
    this.notify();
  }

  // --- intern -----------------------------------------------------------------------------------------------

  private finish(batch: BatchParser): void {
    const i = this.pending.indexOf(batch);
    if (i >= 0) this.pending.splice(i, 1);
  }

  /** So viele op_fetch schicken, dass einer unterwegs ist (zwei, wenn der laufende Block schon halb da ist). */
  private topUp(): void {
    if (this.closed || this.eof || this.error) return;
    if (this.store.count >= this.maxBuffered) return;
    if (this.pending.length === 0 || (this.pending.length === 1 && this.ahead(this.pending[0]))) this.request();
  }

  private ahead(batch: BatchParser): boolean {
    return batch.rows >= this.aheadRows || batch.bytes >= AHEAD_BYTES;
  }

  private request(): void {
    const batch = new BatchParser(this.store, this);
    this.pending.push(batch);
    this.channel.sendFetch(this.statement, this.outBlr, this.fetchSize, batch.parse).catch((e: Error) => this.fail(e));
  }

  private fail(e: Error): void {
    if (this.eof || this.error) return;
    this.error = e;
    this.notify();
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
}
