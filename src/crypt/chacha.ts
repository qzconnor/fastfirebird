// ChaCha20 für die Leitungsverschlüsselung, Plugins "ChaCha" und "ChaCha64"
// (Firebird: src/plugins/crypt/chacha/ChaCha.cpp, ab FB 4). Die Rechnung selbst macht node:crypto ('chacha20').
//
// Firebird-Festlegungen:
// - Schlüssel = SHA-256 des Sitzungsschlüssels (mindestens 16 Byte), ChaCha mit 20 Runden.
// - Der Server erzeugt den IV und schickt ihn mit der Schlüsselliste (TAG_PLUGIN_SPECIFIC, ab Protokoll 16).
//   "ChaCha": 16 Byte, davon 12 Byte Nonce und in Byte 12–15 der Startwert des 32-Bit-Zählers (big-endian; der
//   Server setzt 0). "ChaCha64": 8 Byte Nonce, 64-Bit-Zähler ab 0.
// - Beide Richtungen nutzen denselben Schlüssel und IV, jede mit eigenem Zustand.
//
// node:crypto erwartet einen IV aus 16 Byte: Zähler (32 Bit, little-endian) und 12 Byte Nonce. Läuft der Zähler
// über, zählt OpenSSL im nächsten Wort weiter (providers/implementations/ciphers/cipher_chacha20_hw.c); damit
// ergeben Zähler 0 in den ersten 8 Byte und die 8-Byte-Nonce dahinter genau die Variante mit 64-Bit-Zähler.
// Für "ChaCha" (32-Bit-Zähler) bricht Firebird beim Überlauf ab (libtomcrypt: CRYPT_OVERFLOW); hier ebenso.

import { type Cipheriv, createCipheriv, createHash } from 'node:crypto';
import type { WireCipher } from './cipher.ts';

const BLOCK = 64;

export class ChaCha implements WireCipher {
  private readonly cipher: Cipheriv;
  /** Bytes bis zum Überlauf des 32-Bit-Zählers ("ChaCha"); Infinity bei "ChaCha64". */
  private remaining: number;

  /**
   * @param sessionKey Sitzungsschlüssel der Anmeldung
   * @param iv IV vom Server: 16 Byte ("ChaCha"), 12 Byte (Nonce, Zähler 0) oder 8 Byte ("ChaCha64")
   */
  constructor(sessionKey: Uint8Array, iv: Uint8Array) {
    if (sessionKey.length < 16) throw new RangeError('ChaCha: Schlüssel zu kurz (mindestens 16 Byte)');
    const key = createHash('sha256').update(sessionKey).digest();
    const nodeIv = Buffer.alloc(16);
    switch (iv.length) {
      case 16:
      case 12: {
        const counter = iv.length === 16 ? ((iv[12] << 24) | (iv[13] << 16) | (iv[14] << 8) | iv[15]) >>> 0 : 0;
        nodeIv.writeUInt32LE(counter, 0);
        nodeIv.set(iv.subarray(0, 12), 4);
        this.remaining = (2 ** 32 - counter) * BLOCK;
        break;
      }
      case 8:
        nodeIv.set(iv, 8);
        this.remaining = Number.POSITIVE_INFINITY;
        break;
      default:
        throw new RangeError(`ChaCha: IV mit ${iv.length} Byte, nötig sind 8, 12 oder 16`);
    }
    this.cipher = createCipheriv('chacha20', key, nodeIv);
  }

  update(data: Buffer): Buffer {
    this.remaining -= data.length;
    if (this.remaining < 0) throw new RangeError('ChaCha: Zähler übergelaufen, die Verbindung muss neu aufgebaut werden');
    return this.cipher.update(data);
  }
}
