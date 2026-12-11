// Arc4 (RC4) für die Leitungsverschlüsselung, Plugin "Arc4" (Firebird: src/plugins/crypt/arc4/Arc4.cpp).
// Node 24 (OpenSSL 3) bietet RC4 nicht mehr an, deshalb eine eigene Umsetzung des Verfahrens.
//
// Firebird nimmt den Sitzungsschlüssel der Anmeldung unverändert als Schlüssel (SRP: K = SHA-1(S), 20 Byte) und
// führt je Richtung einen eigenen Zustand, beide mit demselben Schlüssel.

import type { WireCipher } from './cipher.ts';

export class Arc4 implements WireCipher {
  /** Permutation S. Uint8Array ist hier etwas schneller als Int32Array (gemessen 640 statt 615 MiB/s, Node 24). */
  private readonly s = new Uint8Array(256);
  private i = 0;
  private j = 0;

  constructor(key: Uint8Array) {
    if (key.length === 0) throw new RangeError('Arc4: leerer Schlüssel');
    const s = this.s;
    for (let n = 0; n < 256; n++) s[n] = n;
    for (let n = 0, j = 0; n < 256; n++) {
      const t = s[n];
      j = (j + key[n % key.length] + t) & 0xff;
      s[n] = s[j];
      s[j] = t;
    }
  }

  /** Schlüsselstrom auf `data[start, end)` anwenden, an Ort und Stelle (ver- und entschlüsseln sind gleich). */
  transform(data: Uint8Array, start = 0, end = data.length): void {
    const s = this.s;
    let i = this.i;
    let j = this.j;
    for (let p = start; p < end; p++) {
      i = (i + 1) & 0xff;
      const si = s[i];
      j = (j + si) & 0xff;
      const sj = s[j];
      s[i] = sj;
      s[j] = si;
      data[p] ^= s[(si + sj) & 0xff];
    }
    this.i = i;
    this.j = j;
  }

  update(data: Buffer): Buffer {
    this.transform(data);
    return data;
  }
}
