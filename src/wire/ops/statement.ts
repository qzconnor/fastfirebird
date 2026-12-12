// Transaktionen, Anweisungen und BLOBs (src/remote/protocol.cpp: xdr_protocol; Abläufe wie
// src/remote/client/interface.cpp, eigene Umsetzung).

import { ProtocolError } from '../../errors.ts';
import { Op } from '../protocol.ts';
import type { XdrReader } from '../xdr-reader.ts';
import type { XdrWriter } from '../xdr-writer.ts';
import { type Response, readOperation, readResponse, readResponseBody } from './response.ts';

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

/** Größtes BLOB-Segment (Segmentlänge ist USHORT). */
export const BLOB_SEGMENT_MAX = 65535;

/**
 * op_batch_segments (P_SGMT): BLOB-Handle, Länge (ungenutzt), Daten als Folge aus Länge (2 Byte LE) und Segment.
 * Der Server legt jedes Segment einzeln an (server.cpp: rem_port::put_segment) und antwortet einmal je Paket.
 */
export function writeBatchSegments(w: XdrWriter, blob: number, data: Uint8Array): void {
  const segments = Math.ceil(data.length / BLOB_SEGMENT_MAX);
  const total = data.length + 2 * segments;
  w.int32(Op.batchSegments);
  w.int32(blob);
  w.int32(0);
  w.int32(total);
  const head = Buffer.alloc(2);
  for (let p = 0; p < data.length; p += BLOB_SEGMENT_MAX) {
    const n = Math.min(BLOB_SEGMENT_MAX, data.length - p);
    head.writeUInt16LE(n, 0);
    w.raw(head);
    w.raw(data.subarray(p, p + n));
  }
  w.raw(EMPTY_PAD.subarray(0, (4 - (total & 3)) & 3));
}

const EMPTY_PAD = Buffer.alloc(4);

/**
 * Antwort auf op_execute2: op_sql_response (Anzahl Nachrichten 0 oder 1, ggf. Ausgabezeile), danach op_response.
 * Schlägt die Ausführung fehl, kommt nur op_response; dann ist das Ergebnis diese Antwort. Nach der Zeile wird
 * XdrReader.mark gesetzt; fehlen danach Daten, setzt der Leser beim op_response fort.
 */
export class Execute2Parser<T> {
  private readonly decodeRow: (r: XdrReader) => T;
  private row: T | undefined;
  private haveRow = false;

  constructor(decodeRow: (r: XdrReader) => T) {
    this.decodeRow = decodeRow;
  }

  readonly parse = (r: XdrReader): { row: T | undefined; response: Response } | Response => {
    if (!this.haveRow) {
      const op = readOperation(r);
      if (op === Op.response) return readResponseBody(r);
      if (op !== Op.sqlResponse) throw new ProtocolError(`op_sql_response erwartet, Server sendet Operation ${op}`);
      const messages = r.int32();
      this.row = messages ? this.decodeRow(r) : undefined;
      this.haveRow = true;
      r.mark = r.pos;
    }
    return { row: this.row, response: readResponse(r) };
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
