// Datenbank-Operationen: op_attach, op_create, op_detach, op_drop_database, op_cont_auth, op_info_database
// (src/remote/protocol.cpp: xdr_protocol).

import { ProtocolError } from '../../errors.ts';
import { Op } from '../protocol.ts';
import type { XdrReader } from '../xdr-reader.ts';
import type { XdrWriter } from '../xdr-writer.ts';
import { type Response, readOperation, readResponseBody } from './response.ts';

const EMPTY = Buffer.alloc(0);

/** op_attach / op_create: p_atch_database (short), p_atch_file (cstring), p_atch_dpb (cstring). */
export function writeAttach(w: XdrWriter, op: typeof Op.attach | typeof Op.create, file: string, dpb: Uint8Array): void {
  w.int32(op);
  w.int32(0); // p_atch_database: unbenutzt
  w.string(file);
  w.opaque(dpb);
}

/** op_detach / op_drop_database: p_rlse_object (short). */
export function writeRelease(w: XdrWriter, op: typeof Op.detach | typeof Op.dropDatabase, object: number): void {
  w.int32(op);
  w.int32(object);
}

export interface AuthContinue {
  data: Uint8Array;
  name: string;
  list: string;
  keys?: Uint8Array;
}

/** op_cont_auth: p_data, p_name, p_list, p_keys (alle cstring). */
export function writeContAuth(w: XdrWriter, a: AuthContinue): void {
  w.int32(Op.contAuth);
  w.opaque(a.data);
  w.string(a.name);
  w.string(a.list);
  w.opaque(a.keys ?? EMPTY);
}

/** op_info_database: p_info_object (short), p_info_incarnation (short), p_info_items (cstring), p_info_buffer_length (long). */
export function writeInfoDatabase(w: XdrWriter, object: number, items: Uint8Array, bufferLength: number): void {
  w.int32(Op.infoDatabase);
  w.int32(object);
  w.int32(0);
  w.opaque(items);
  w.int32(bufferLength);
}

export type AuthReply =
  | { op: typeof Op.response; response: Response }
  | { op: typeof Op.contAuth; data: Buffer; name: string; list: string; keys: Buffer };

/** Antwort während der Anmeldung: op_response (fertig oder Fehler) oder op_cont_auth (weitere Runde). */
export function readAuthReply(r: XdrReader): AuthReply {
  const op = readOperation(r);
  switch (op) {
    case Op.response:
      return { op, response: readResponseBody(r) };
    case Op.contAuth: {
      const data = r.opaque();
      const name = r.string();
      const list = r.string();
      const keys = r.opaque();
      return { op, data, name, list, keys };
    }
    case Op.cryptKeyCallback:
      throw new ProtocolError('Der Server fragt nach einem Datenbank-Schlüssel (op_crypt_key_callback); das wird nicht unterstützt');
    default:
      throw new ProtocolError(`Unerwartete Antwort während der Anmeldung: Operation ${op}`);
  }
}
