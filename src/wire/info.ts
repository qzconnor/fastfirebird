// Antworten auf Informationsabfragen (op_info_database u. a.): Folge aus Kennung, 2 Byte Länge (LE), Daten;
// Ende mit isc_info_end (src/common/classes/ClumpletReader.cpp: InfoResponse).

import { ProtocolError } from '../errors.ts';
import { isc_info_end, isc_info_error, isc_info_truncated } from './protocol.ts';

export function parseInfo(buf: Buffer): Map<number, Buffer> {
  const out = new Map<number, Buffer>();
  let p = 0;
  while (p < buf.length) {
    const item = buf[p++];
    if (item === isc_info_end) break;
    if (item === isc_info_truncated) throw new ProtocolError('Info-Antwort abgeschnitten (Puffer zu klein)');
    if (p + 2 > buf.length) throw new ProtocolError('Info-Antwort unvollständig');
    const len = buf.readUInt16LE(p);
    p += 2;
    if (item === isc_info_error)
      throw new ProtocolError(`Info-Abfrage vom Server abgelehnt (Code ${buf.subarray(p, p + len).toString('hex')})`);
    out.set(item, buf.subarray(p, p + len));
    p += len;
  }
  return out;
}

/** Liste von Zeichenketten: Anzahl (1 Byte), je Eintrag Länge (1 Byte) und Text (z. B. isc_info_firebird_version). */
export function parseStringList(data: Buffer): string[] {
  const out: string[] = [];
  let p = 1;
  for (let i = 0; i < data[0] && p < data.length; i++) {
    const len = data[p++];
    out.push(data.toString('utf8', p, p + len));
    p += len;
  }
  return out;
}
