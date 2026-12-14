// Batch-API ab Protokoll 16 (src/remote/protocol.cpp: op_batch_*; Ablauf wie src/remote/client/interface.cpp
// Batch, eigene Umsetzung). op_batch_create, op_batch_msg, op_batch_regblob und op_batch_rls beantwortet der
// Server mit ptype_lazy_send zurückgestellt (server.cpp: send_response mit defer), op_batch_exec sofort mit
// op_batch_cs oder bei einem Fehler mit op_response.

import type { StatusItem } from '../../errors.ts';
import { ProtocolError } from '../../errors.ts';
import { Op } from '../protocol.ts';
import type { XdrReader } from '../xdr-reader.ts';
import type { XdrWriter } from '../xdr-writer.ts';
import { type Response, readOperation, readResponseBody, readStatusVector } from './response.ts';

/** op_batch_create (P_BATCH_CREATE): Anweisung, BLR der Nachricht, Nachrichtenlänge, Parameterblock. */
export function writeBatchCreate(w: XdrWriter, statement: number, blr: Uint8Array, messageLength: number, pb: Uint8Array): void {
  w.int32(Op.batchCreate);
  w.int32(statement);
  w.opaque(blr);
  w.uint32(messageLength);
  w.opaque(pb);
}

/**
 * Nachrichten 0 … count-1 als op_batch_msg (P_BATCH_MSG: Anweisung, Anzahl, dann die gepackten Nachrichten wie
 * bei op_execute), aufgeteilt in Pakete von etwa `packetBytes` (siehe BATCH_MSG_BYTES). Liefert die Zahl der
 * Pakete; der Server beantwortet jedes einzeln.
 */
export function writeBatchMessages(
  w: XdrWriter,
  statement: number,
  count: number,
  writeMessage: (w: XdrWriter, index: number) => void,
  packetBytes: number,
): number {
  let packets = 0;
  let i = 0;
  while (i < count) {
    w.int32(Op.batchMsg);
    w.int32(statement);
    const countAt = w.length;
    w.uint32(0);
    const start = w.length;
    let n = 0;
    do {
      writeMessage(w, i++);
      n++;
    } while (i < count && w.length - start < packetBytes);
    w.patchUint32(countAt, n);
    packets++;
  }
  return packets;
}

/** op_batch_regblob (P_BATCH_REGBLOB): vorhandenen BLOB unter einer ID des Batches anmelden. */
export function writeBatchRegblob(w: XdrWriter, statement: number, existing: bigint, batchId: bigint): void {
  w.int32(Op.batchRegblob);
  w.int32(statement);
  w.int64(existing);
  w.int64(batchId);
}

/** op_batch_exec (P_BATCH_EXEC): Anweisung, Transaktion. */
export function writeBatchExec(w: XdrWriter, statement: number, transaction: number): void {
  w.int32(Op.batchExec);
  w.int32(statement);
  w.int32(transaction);
}

/** op_batch_rls (P_BATCH_FREE_CANCEL): Batch der Anweisung freigeben. */
export function writeBatchRelease(w: XdrWriter, statement: number): void {
  w.int32(Op.batchRls);
  w.int32(statement);
}

/** Ergebnis von op_batch_exec (P_BATCH_CS). */
export interface BatchCompletion {
  /** Verarbeitete Nachrichten. */
  records: number;
  /** Je Nachricht die geänderten Zeilen bzw. -1 (gescheitert), -2 (ohne Zählung); leer ohne TAG_RECORD_COUNTS. */
  updates: Int32Array;
  /** Gescheiterte Nachrichten mit Statusvektor (die ersten TAG_DETAILED_ERRORS) oder ohne. */
  errors: Array<{ index: number; status: StatusItem[] | undefined }>;
}

/** Antwort auf op_batch_exec: op_batch_cs oder op_response (Fehler der ganzen Ausführung). */
export function readBatchExecReply(r: XdrReader): BatchCompletion | Response {
  const op = readOperation(r);
  if (op === Op.response) return readResponseBody(r);
  if (op !== Op.batchCs) throw new ProtocolError(`op_batch_cs erwartet, Server sendet Operation ${op}`);
  r.int32(); // Anweisung
  const records = r.uint32();
  const updateCount = r.uint32();
  const vectors = r.uint32();
  const plain = r.uint32();
  const updates = new Int32Array(updateCount);
  for (let i = 0; i < updateCount; i++) updates[i] = r.int32();
  const errors: BatchCompletion['errors'] = [];
  for (let i = 0; i < vectors; i++) {
    const index = r.uint32();
    errors.push({ index, status: readStatusVector(r) });
  }
  for (let i = 0; i < plain; i++) errors.push({ index: r.uint32(), status: undefined });
  errors.sort((a, b) => a.index - b.index);
  return { records, updates, errors };
}
