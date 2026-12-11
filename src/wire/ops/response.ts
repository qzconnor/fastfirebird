// Allgemeine Antwort (op_response) und Statusvektor (src/remote/protocol.cpp: xdr_protocol, xdr_status_vector).

import { ProtocolError, type StatusItem } from '../../errors.ts';
import {
  isc_arg_end,
  isc_arg_gds,
  isc_arg_interpreted,
  isc_arg_next_mach,
  isc_arg_number,
  isc_arg_sql_state,
  isc_arg_string,
  isc_arg_unix,
  isc_arg_warning,
  isc_arg_win32,
  Op,
} from '../protocol.ts';
import type { XdrReader } from '../xdr-reader.ts';

/** Leerer Statusvektor (Erfolg ohne Warnungen); geteilt, nicht verändern. */
export const STATUS_OK: readonly StatusItem[] = Object.freeze([]);

/** Statusvektor lesen. Der häufigste Fall (isc_arg_gds, 0, isc_arg_end) liefert STATUS_OK ohne Speicher. */
export function readStatusVector(r: XdrReader): StatusItem[] {
  const start = r.pos;
  if (r.int32() === isc_arg_gds && r.int32() === 0 && r.int32() === isc_arg_end) return STATUS_OK as StatusItem[];
  r.pos = start;
  const items: StatusItem[] = [];
  for (;;) {
    const type = r.int32();
    switch (type) {
      case isc_arg_end:
        return items;
      case isc_arg_interpreted:
      case isc_arg_string:
      case isc_arg_sql_state:
        items.push({ type, value: r.string() });
        break;
      case isc_arg_gds:
      case isc_arg_number:
      case isc_arg_unix:
      case isc_arg_win32:
      case isc_arg_warning:
      case isc_arg_next_mach:
        items.push({ type, value: r.int32() });
        break;
      default:
        throw new ProtocolError(`Statusvektor: unbekannter Argumenttyp ${type}`);
    }
  }
}

export interface Response {
  /** Objekt-Handle (z. B. der Datenbank nach op_attach). */
  object: number;
  /** BLOB-ID bzw. Transaktions-/Anweisungskennung je nach Operation (xdr_quad). */
  blobId: bigint;
  data: Buffer;
  status: StatusItem[];
}

/** Rumpf von op_response nach dem Operationscode. */
export function readResponseBody(r: XdrReader): Response {
  const object = r.int32();
  const blobId = r.int64();
  const data = r.opaque();
  const status = readStatusVector(r);
  return { object, blobId, data, status };
}

/** Nächsten Operationscode lesen; op_dummy (Lebenszeichen des Servers) wird übersprungen. */
export function readOperation(r: XdrReader): number {
  for (;;) {
    const op = r.int32();
    if (op !== Op.dummy) return op;
  }
}

/** Erwartet op_response (z. B. nach op_detach). */
export function readResponse(r: XdrReader): Response {
  const op = readOperation(r);
  if (op !== Op.response) throw new ProtocolError(`op_response erwartet, Server sendet Operation ${op}`);
  return readResponseBody(r);
}
