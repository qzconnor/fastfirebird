// Verbindungsaufbau: op_connect und die möglichen Antworten
// (src/remote/protocol.cpp: xdr_protocol; src/remote/inet.cpp: INET_analyze; src/remote/server/server.cpp: accept_connection).

import { ProtocolError } from '../../errors.ts';
import { ARCH_GENERIC, CONNECT_VERSION3, MAX_OFFERED_VERSIONS, Op, PFLAG_COMPRESS, PTYPE_LAZY_SEND } from '../protocol.ts';
import type { XdrReader } from '../xdr-reader.ts';
import type { XdrWriter } from '../xdr-writer.ts';
import { type Response, readOperation, readResponseBody } from './response.ts';

export interface ProtocolOffer {
  version: number;
  maxType: number;
  weight: number;
}

/**
 * Angebotene Protokollversionen, höhere Version mit höherem Gewicht (wie inet.cpp: protocols_to_try,
 * Gewicht 2 * Rang). Der Server nimmt die passende Version mit dem höchsten Gewicht. Mit `compress` bittet der
 * Client um zlib-Kompression (pflag_compress in max_type, ab Protokoll 13); der Server stimmt dann immer zu
 * (server.cpp: accept_connection).
 */
export function protocolOffers(versions: number[], compress = false): ProtocolOffer[] {
  if (versions.length > MAX_OFFERED_VERSIONS) throw new RangeError(`höchstens ${MAX_OFFERED_VERSIONS} Protokollversionen`);
  const maxType = PTYPE_LAZY_SEND | (compress ? PFLAG_COMPRESS : 0);
  return versions.map((version, i) => ({ version, maxType, weight: (i + 1) * 2 }));
}

export function writeConnect(w: XdrWriter, file: string, userId: Uint8Array, offers: ProtocolOffer[]): void {
  w.int32(Op.connect);
  w.int32(0); // p_cnct_operation, inet.cpp: 0
  w.int32(CONNECT_VERSION3);
  w.int32(ARCH_GENERIC); // p_cnct_client
  w.string(file);
  w.int32(offers.length);
  w.opaque(userId);
  for (const o of offers) {
    w.int32(o.version);
    w.int32(ARCH_GENERIC);
    w.int32(0); // min_type
    w.int32(o.maxType);
    w.int32(o.weight);
  }
}

export interface Accept {
  op: typeof Op.accept | typeof Op.acceptData | typeof Op.condAccept;
  version: number;
  architecture: number;
  type: number;
  /** Nur bei op_accept_data / op_cond_accept: */
  data: Buffer;
  plugin: string;
  authenticated: boolean;
  keys: Buffer;
}

export type ConnectReply = { op: typeof Op.reject } | { op: typeof Op.response; response: Response } | Accept;

/** Antwort auf op_connect lesen. */
export function readConnectReply(r: XdrReader): ConnectReply {
  const op = readOperation(r);
  switch (op) {
    case Op.reject:
      return { op };
    case Op.response:
      return { op, response: readResponseBody(r) };
    case Op.accept: {
      const version = r.int32() & 0xffff;
      const architecture = r.int32();
      const type = r.int32() & 0xffff;
      return { op, version, architecture, type, data: Buffer.alloc(0), plugin: '', authenticated: false, keys: Buffer.alloc(0) };
    }
    case Op.acceptData:
    case Op.condAccept: {
      const version = r.int32() & 0xffff;
      const architecture = r.int32();
      const type = r.int32() & 0xffff;
      const data = r.opaque();
      const plugin = r.string();
      const authenticated = (r.int32() & 0xffff) !== 0;
      const keys = r.opaque();
      return { op, version, architecture, type, data, plugin, authenticated, keys };
    }
    default:
      throw new ProtocolError(`Unerwartete Antwort auf op_connect: Operation ${op}`);
  }
}
