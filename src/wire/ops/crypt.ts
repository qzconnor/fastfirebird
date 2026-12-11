// Leitungsverschlüsselung: Schlüsselliste des Servers und op_crypt
// (src/remote/remote.cpp: rem_port::addServerKeys; src/remote/server/server.cpp: SrvAuthBlock::extractNewKeys;
// src/remote/protocol.cpp: xdr_protocol, op_crypt).

import type { ServerKey } from '../../crypt/cipher.ts';
import { ProtocolError } from '../../errors.ts';
import { Op, TAG_KEY_PLUGINS, TAG_KEY_TYPE, TAG_PLUGIN_SPECIFIC } from '../protocol.ts';
import type { XdrWriter } from '../xdr-writer.ts';

/** op_crypt: p_plugin, p_key (beide cstring). Geht unverschlüsselt hinaus; die Antwort ist schon verschlüsselt. */
export function writeCrypt(w: XdrWriter, plugin: string, keyType: string): void {
  w.int32(Op.crypt);
  w.string(plugin);
  w.string(keyType);
}

/**
 * Schlüsselliste aus op_accept_data / op_cond_accept (p_acpt_keys), op_cont_auth (p_keys) oder op_response
 * (p_resp_data) lesen und an `into` anhängen. Format: Clumplets ohne Kennbyte am Anfang, je Eintrag Tag (1 Byte),
 * Länge (1 Byte) und Daten (ClumpletReader::UnTagged). Auf TAG_KEY_TYPE folgt TAG_KEY_PLUGINS (Liste mit
 * Leerzeichen); TAG_PLUGIN_SPECIFIC ("Plugin\0Daten") gehört zum zuletzt genannten Schlüssel.
 */
export function readServerKeys(data: Uint8Array, into: ServerKey[]): void {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.length);
  let type = '';
  let current: ServerKey | undefined;
  for (let p = 0; p < buf.length; ) {
    if (p + 2 > buf.length) throw new ProtocolError('Schlüsselliste des Servers ist abgeschnitten');
    const tag = buf[p];
    const length = buf[p + 1];
    const start = p + 2;
    const end = start + length;
    if (end > buf.length) throw new ProtocolError('Schlüsselliste des Servers ist abgeschnitten');
    switch (tag) {
      case TAG_KEY_TYPE:
        type = buf.toString('utf8', start, end);
        break;
      case TAG_KEY_PLUGINS:
        current = {
          type,
          plugins: buf
            .toString('utf8', start, end)
            .split(/[\s,;]+/)
            .filter(Boolean),
          specific: new Map(),
        };
        into.push(current);
        break;
      case TAG_PLUGIN_SPECIFIC: {
        const zero = buf.indexOf(0, start);
        // Wie addServerKeys: ohne Nullbyte oder ohne Daten dahinter wird der Eintrag übergangen.
        if (current && zero >= 0 && zero + 1 < end)
          current.specific.set(buf.toString('utf8', start, zero), Buffer.from(buf.subarray(zero + 1, end)));
        break;
      }
      // TAG_KNOWN_PLUGINS (Auth-Plugins des Servers) wird hier nicht gebraucht.
    }
    p = end;
  }
}
