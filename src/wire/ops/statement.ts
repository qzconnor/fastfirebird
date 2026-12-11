// Transaktionen, Anweisungen und BLOBs (src/remote/protocol.cpp: xdr_protocol; Abläufe wie
// src/remote/client/interface.cpp, eigene Umsetzung).

import { ProtocolError } from '../../errors.ts';
import { Op } from '../protocol.ts';
import type { XdrReader } from '../xdr-reader.ts';
import type { XdrWriter } from '../xdr-writer.ts';
import { type Response, readOperation, readResponseBody } from './response.ts';

const EMPTY = Buffer.alloc(0);

/** op_transaction: p_sttr_database (short), p_sttr_tpb (cstring). Antwort: op_response, object = Transaktion. */
export function writeStartTransaction(w: XdrWriter, database: number, tpb: Uint8Array): void {
  w.int32(Op.transaction);
  w.int32(database);
  w.opaque(tpb);
}

/**
 * Operationen mit nur einem Objekt-Handle (P_RLSE): op_commit, op_rollback, op_commit_retaining,
 * op_rollback_retaining, op_allocate_statement (Handle der Datenbank), op_close_blob, op_cancel_blob.
 */
export function writeObjectOp(w: XdrWriter, op: number, object: number): void {
  w.int32(op);
  w.int32(object);
}

/**
 * op_prepare_statement: Transaktion, Anweisung, Dialekt, SQL-Text, Info-Items, Pufferlänge (P_SQLST).
 * Antwort: op_response mit der Info-Antwort in data und STMT_* -Flags in object.
 */
export function writePrepare(
  w: XdrWriter,
  transaction: number,
  statement: number,
  dialect: number,
  sql: string,
  items: Uint8Array,
  bufferLength: number,
): void {
  w.int32(Op.prepareStatement);
  w.int32(transaction);
  w.int32(statement);
  w.int32(dialect);
  w.string(sql);
  w.opaque(items);
  w.int32(bufferLength);
}

/** op_info_sql: wie op_info_database (P_INFO). */
export function writeInfoSql(w: XdrWriter, statement: number, items: Uint8Array, bufferLength: number): void {
  w.int32(Op.infoSql);
  w.int32(statement);
  w.int32(0);
  w.opaque(items);
  w.int32(bufferLength);
}

/** op_free_statement: Anweisung, Option (DSQL_close, DSQL_drop, DSQL_unprepare). */
export function writeFreeStatement(w: XdrWriter, statement: number, option: number): void {
  w.int32(Op.freeStatement);
  w.int32(statement);
  w.int32(option);
}

export interface ExecuteRequest {
  statement: number;
  transaction: number;
  /** BLR der Eingabenachricht; leer ohne Parameter. */
  inBlr: Uint8Array;
  /** Schreibt die gepackte Eingabenachricht; nur mit Parametern. */
  writeInput?: (w: XdrWriter) => void;
  /** Nur op_execute2: BLR der Ausgabenachricht. */
  outBlr?: Uint8Array;
  /** Zeitgrenze in ms (Protokoll ≥ 16), 0 = keine. */
  timeout: number;
  /** Cursor-Flags (Protokoll ≥ 18), 0 = vorwärts. */
  cursorFlags: number;
}

/**
 * op_execute / op_execute2 (P_SQLDATA): Anweisung, Transaktion, BLR, Nachrichtennummer, Anzahl Nachrichten,
 * ggf. Nachricht; bei op_execute2 Ausgabe-BLR und -Nachrichtennummer; ab Protokoll 16 Zeitgrenze, ab 18
 * Cursor-Flags. Antwort: op_response (op_execute2 vorher op_sql_response mit der Ausgabezeile).
 */
export function writeExecute(w: XdrWriter, protocol: number, req: ExecuteRequest): void {
  w.int32(req.outBlr ? Op.execute2 : Op.execute);
  w.int32(req.statement);
  w.int32(req.transaction);
  w.opaque(req.inBlr);
  w.int32(0);
  if (req.writeInput) {
    w.int32(1);
    req.writeInput(w);
  } else {
    w.int32(0);
  }
  if (req.outBlr) {
    w.opaque(req.outBlr);
    w.int32(0);
  }
  if (protocol >= 16) w.int32(req.timeout);
  if (protocol >= 18) w.int32(req.cursorFlags);
}

/** op_fetch (P_SQLDATA): Anweisung, Ausgabe-BLR, Nachrichtennummer, gewünschte Zeilenzahl. */
export function writeFetch(w: XdrWriter, statement: number, outBlr: Uint8Array, count: number): void {
  w.int32(Op.fetch);
  w.int32(statement);
  w.opaque(outBlr);
  w.int32(0);
  w.int32(count);
}

/** op_open_blob2 (P_BLOB): BPB, Transaktion, BLOB-ID. Antwort: op_response, object = BLOB-Handle. */
export function writeOpenBlob(w: XdrWriter, transaction: number, id: bigint, bpb: Uint8Array = EMPTY): void {
  w.int32(Op.openBlob2);
  w.opaque(bpb);
  w.int32(transaction);
  w.int64(id);
}

/** op_create_blob2 (P_BLOB): BPB, Transaktion, BLOB-ID 0. Antwort: op_response mit Handle und neuer ID in blobId. */
export function writeCreateBlob(w: XdrWriter, transaction: number, bpb: Uint8Array = EMPTY): void {
  w.int32(Op.createBlob2);
  w.opaque(bpb);
  w.int32(transaction);
  w.int64(0n);
}

/**
 * op_get_segment (P_SGMT): BLOB-Handle, Pufferlänge, leeres Segment. Antwort: op_response, data = Folge aus
 * Länge (2 Byte LE) und Segment; object 0 = weitere Daten, 1 = Segment unvollständig, 2 = Ende
 * (src/remote/server/server.cpp: rem_port::get_segment).
 */
export function writeGetSegment(w: XdrWriter, blob: number, bufferLength: number): void {
  w.int32(Op.getSegment);
  w.int32(blob);
  w.int32(bufferLength);
  w.opaque(EMPTY);
}

/** op_put_segment (P_SGMT): BLOB-Handle, Länge, Segment. */
export function writePutSegment(w: XdrWriter, blob: number, data: Uint8Array): void {
  w.int32(Op.putSegment);
  w.int32(blob);
  w.int32(data.length);
  w.opaque(data);
}

/** op_sql_response: Anzahl Nachrichten (0 oder 1), ggf. Ausgabezeile. Danach folgt op_response. */
export function readSqlResponse<T>(r: XdrReader, decodeRow: (r: XdrReader) => T): { row: T | undefined } | { error: Response } {
  const op = readOperation(r);
  if (op === Op.response) return { error: readResponseBody(r) };
  if (op !== Op.sqlResponse) throw new ProtocolError(`op_sql_response erwartet, Server sendet Operation ${op}`);
  const messages = r.int32();
  return { row: messages ? decodeRow(r) : undefined };
}

/** Status in op_fetch_response, wenn der Cursor am Ende ist. */
export const FETCH_EOF = 100;

/**
 * Liest die Antwort auf op_fetch: Zeilen als op_fetch_response mit einer Nachricht, abgeschlossen von
 * op_fetch_response ohne Nachricht (Status 0: weitere Zeilen abholbar, 100: Ende) oder op_response bei Fehler.
 * Verarbeitete Zeilen werden über XdrReader.mark freigegeben; der Parser setzt nach fehlenden Daten fort.
 */
export class FetchParser<T> {
  readonly rows: T[] = [];
  eof = false;
  error: Response | undefined;
  private readonly decodeRow: (r: XdrReader) => T;

  constructor(decodeRow: (r: XdrReader) => T) {
    this.decodeRow = decodeRow;
  }

  readonly parse = (r: XdrReader): this => {
    for (;;) {
      const op = readOperation(r);
      if (op === Op.fetchResponse) {
        const status = r.int32();
        const messages = r.int32();
        if (messages === 0) {
          this.eof = status === FETCH_EOF;
          return this;
        }
        this.rows.push(this.decodeRow(r));
        r.mark = r.pos;
      } else if (op === Op.response) {
        this.error = readResponseBody(r);
        return this;
      } else {
        throw new ProtocolError(`op_fetch_response erwartet, Server sendet Operation ${op}`);
      }
    }
  };
}

/** Segmente aus der Antwort auf op_get_segment an `chunks` anhängen. */
export function collectSegments(data: Buffer, chunks: Buffer[]): number {
  let p = 0;
  let total = 0;
  while (p + 2 <= data.length) {
    const n = data.readUInt16LE(p);
    p += 2;
    if (p + n > data.length) throw new ProtocolError('BLOB-Segment unvollständig');
    chunks.push(data.subarray(p, p + n));
    total += n;
    p += n;
  }
  return total;
}
