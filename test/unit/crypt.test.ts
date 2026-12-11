// M4: Chiffren der Leitungsverschlüsselung, Schlüsselliste des Servers, Auswahl des Plugins.

import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Arc4 } from '../../src/crypt/arc4.ts';
import { ChaCha } from '../../src/crypt/chacha.ts';
import { chooseCrypt, type ServerKey } from '../../src/crypt/cipher.ts';
import { ProtocolError } from '../../src/errors.ts';
import { readServerKeys } from '../../src/wire/ops/crypt.ts';

const hex = (s: string) => Buffer.from(s.replace(/\s+/g, ''), 'hex');

function arc4(key: Uint8Array, data: Uint8Array): Buffer {
  const out = Buffer.from(data);
  new Arc4(key).transform(out);
  return out;
}

describe('Arc4', () => {
  it('liefert die bekannten Testvektoren', () => {
    // Klassische Beispiele (Schlüssel, Klartext, Geheimtext)
    expect(arc4(Buffer.from('Key'), Buffer.from('Plaintext'))).toEqual(hex('BBF316E8D940AF0AD3'));
    expect(arc4(Buffer.from('Wiki'), Buffer.from('pedia'))).toEqual(hex('1021BF0420'));
    expect(arc4(Buffer.from('Secret'), Buffer.from('Attack at dawn'))).toEqual(hex('45A01F645FC35B383552544B9BF5'));
    // RFC 6229, 40-Bit-Schlüssel 0x0102030405, Schlüsselstrom ab Offset 0
    expect(arc4(hex('0102030405'), Buffer.alloc(16))).toEqual(hex('b2396305f03dc027ccc3524a0a1118a8'));
  });

  it('ergibt in Stücken denselben Strom wie in einem Stück', () => {
    const key = randomBytes(20);
    const data = randomBytes(10_000);
    const whole = arc4(key, data);
    const cipher = new Arc4(key);
    const parts = Buffer.from(data);
    for (let p = 0; p < parts.length; ) {
      const n = Math.min(1 + (p % 997), parts.length - p);
      cipher.transform(parts, p, p + n);
      p += n;
    }
    expect(parts).toEqual(whole);
  });

  it('entschlüsselt mit eigenem Zustand je Richtung', () => {
    const key = randomBytes(20);
    const plain = randomBytes(5000);
    const sent = new Arc4(key).update(Buffer.from(plain));
    expect(sent).not.toEqual(plain);
    expect(new Arc4(key).update(Buffer.from(sent))).toEqual(plain);
  });
});

// --- Referenz für ChaCha20 (RFC 8439, Abschnitt 2.3) mit frei wählbaren Zustandswörtern 12 bis 15 -----------------

function rotl(v: number, n: number): number {
  return ((v << n) | (v >>> (32 - n))) >>> 0;
}

function quarter(x: Uint32Array, a: number, b: number, c: number, d: number): void {
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] = rotl(x[d] ^ x[a], 16);
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] = rotl(x[b] ^ x[c], 12);
  x[a] = (x[a] + x[b]) >>> 0;
  x[d] = rotl(x[d] ^ x[a], 8);
  x[c] = (x[c] + x[d]) >>> 0;
  x[b] = rotl(x[b] ^ x[c], 7);
}

/** Ein Block Schlüsselstrom; `tail` sind die Zustandswörter 12–15 (Zähler und Nonce). */
function chachaBlock(key: Buffer, tail: [number, number, number, number]): Buffer {
  const init = new Uint32Array(16);
  init.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
  for (let i = 0; i < 8; i++) init[4 + i] = key.readUInt32LE(i * 4);
  init.set(tail, 12);
  const x = init.slice();
  for (let i = 0; i < 10; i++) {
    quarter(x, 0, 4, 8, 12);
    quarter(x, 1, 5, 9, 13);
    quarter(x, 2, 6, 10, 14);
    quarter(x, 3, 7, 11, 15);
    quarter(x, 0, 5, 10, 15);
    quarter(x, 1, 6, 11, 12);
    quarter(x, 2, 7, 8, 13);
    quarter(x, 3, 4, 9, 14);
  }
  const out = Buffer.alloc(64);
  for (let i = 0; i < 16; i++) out.writeUInt32LE((x[i] + init[i]) >>> 0, i * 4);
  return out;
}

const word = (b: Uint8Array, at: number) => Buffer.from(b).readUInt32LE(at);

describe('ChaCha', () => {
  it('Referenz stimmt mit RFC 8439 (2.4.2) überein', () => {
    const key = hex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
    const nonce = hex('000000000000004a00000000');
    const block = chachaBlock(key, [1, word(nonce, 0), word(nonce, 4), word(nonce, 8)]);
    const plain = Buffer.from(
      "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
    );
    const first = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) first[i] = plain[i] ^ block[i];
    expect(first).toEqual(hex('6e2e359a2568f98041ba0728dd0d6981'));
  });

  it('"ChaCha": Schlüssel SHA-256, 12 Byte Nonce, Zähler big-endian aus Byte 12–15', () => {
    const sessionKey = randomBytes(20);
    const iv = Buffer.concat([randomBytes(12), Buffer.from([0, 0, 1, 2])]);
    const key = createHash('sha256').update(sessionKey).digest();
    const counter = 0x0102;
    const expected = Buffer.concat([0, 1, 2].map((i) => chachaBlock(key, [counter + i, word(iv, 0), word(iv, 4), word(iv, 8)])));
    expect(new ChaCha(sessionKey, iv).update(Buffer.alloc(192))).toEqual(expected);
  });

  it('"ChaCha64": 8 Byte Nonce, 64-Bit-Zähler ab 0', () => {
    const sessionKey = randomBytes(20);
    const iv = randomBytes(8);
    const key = createHash('sha256').update(sessionKey).digest();
    const expected = Buffer.concat([0, 1].map((i) => chachaBlock(key, [i, 0, word(iv, 0), word(iv, 4)])));
    expect(new ChaCha(sessionKey, iv).update(Buffer.alloc(128))).toEqual(expected);
  });

  it('node:crypto trägt den Überlauf des Zählers ins nächste Wort (Grundlage für "ChaCha64")', () => {
    const key = randomBytes(32);
    const nonce = randomBytes(8);
    const iv = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]), nonce]);
    const out = createCipheriv('chacha20', key, iv).update(Buffer.alloc(128));
    expect(out.subarray(0, 64)).toEqual(chachaBlock(key, [0xffffffff, 0, word(nonce, 0), word(nonce, 4)]));
    expect(out.subarray(64)).toEqual(chachaBlock(key, [0, 1, word(nonce, 0), word(nonce, 4)]));
  });

  it('bricht beim Überlauf des 32-Bit-Zählers ab wie Firebird', () => {
    const iv = Buffer.concat([randomBytes(12), Buffer.from([0xff, 0xff, 0xff, 0xff])]);
    const cipher = new ChaCha(randomBytes(20), iv);
    cipher.update(Buffer.alloc(64));
    expect(() => cipher.update(Buffer.alloc(1))).toThrow(/übergelaufen/);
  });

  it('verlangt mindestens 16 Byte Schlüssel und einen IV mit 8, 12 oder 16 Byte', () => {
    expect(() => new ChaCha(randomBytes(15), randomBytes(16))).toThrow(/zu kurz/);
    expect(() => new ChaCha(randomBytes(20), randomBytes(10))).toThrow(/IV/);
  });
});

// --- Schlüsselliste ----------------------------------------------------------------------------------------------

function clump(tag: number, data: Buffer | string): Buffer {
  const d = typeof data === 'string' ? Buffer.from(data) : data;
  return Buffer.concat([Buffer.from([tag, d.length]), d]);
}

describe('Schlüsselliste des Servers', () => {
  const iv16 = randomBytes(16);
  const iv8 = randomBytes(8);
  const list = Buffer.concat([
    clump(0, 'Symmetric'),
    clump(1, 'ChaCha64 ChaCha Arc4'),
    clump(3, Buffer.concat([Buffer.from('ChaCha64\0'), iv8])),
    clump(3, Buffer.concat([Buffer.from('ChaCha\0'), iv16])),
    clump(2, 'Srp256, Srp'),
  ]);

  it('liest Typ, Plugins und IVs', () => {
    const keys: ServerKey[] = [];
    readServerKeys(list, keys);
    expect(keys).toEqual([
      {
        type: 'Symmetric',
        plugins: ['ChaCha64', 'ChaCha', 'Arc4'],
        specific: new Map([
          ['ChaCha64', iv8],
          ['ChaCha', iv16],
        ]),
      },
    ]);
  });

  it('hängt an bestehende Einträge an; leere Liste ändert nichts', () => {
    const keys: ServerKey[] = [];
    readServerKeys(Buffer.alloc(0), keys);
    readServerKeys(Buffer.concat([clump(0, 'Symmetric'), clump(1, 'Arc4')]), keys);
    readServerKeys(Buffer.concat([clump(0, 'Other'), clump(1, 'X')]), keys);
    expect(keys.map((k) => [k.type, k.plugins])).toEqual([
      ['Symmetric', ['Arc4']],
      ['Other', ['X']],
    ]);
  });

  it('übergeht plugin-spezifische Daten ohne Nullbyte oder ohne Inhalt', () => {
    const keys: ServerKey[] = [];
    readServerKeys(Buffer.concat([clump(0, 'Symmetric'), clump(1, 'ChaCha'), clump(3, 'ChaCha'), clump(3, 'ChaCha\0')]), keys);
    expect(keys[0].specific.size).toBe(0);
  });

  it('meldet abgeschnittene Listen', () => {
    expect(() => readServerKeys(list.subarray(0, list.length - 1), [])).toThrow(ProtocolError);
    expect(() => readServerKeys(Buffer.from([0]), [])).toThrow(ProtocolError);
  });
});

describe('Auswahl des Plugins', () => {
  const sessionKey = randomBytes(20);
  const full: ServerKey = {
    type: 'Symmetric',
    plugins: ['ChaCha64', 'ChaCha', 'Arc4'],
    specific: new Map([
      ['ChaCha64', randomBytes(8)],
      ['ChaCha', randomBytes(16)],
    ]),
  };

  it('nimmt das erste Plugin der Client-Liste, das der Server anbietet', () => {
    expect(chooseCrypt([full], 'Symmetric', sessionKey, ['ChaCha64', 'ChaCha', 'Arc4'])?.plugin).toBe('ChaCha64');
    expect(chooseCrypt([full], 'Symmetric', sessionKey, ['Arc4', 'ChaCha'])?.plugin).toBe('Arc4');
    expect(chooseCrypt([{ ...full, plugins: ['Arc4'] }], 'Symmetric', sessionKey, ['ChaCha64', 'Arc4'])?.plugin).toBe('Arc4');
  });

  it('übergeht ChaCha ohne IV vom Server (Protokoll < 16) und unbekannte Plugins', () => {
    const noIv: ServerKey = { ...full, specific: new Map() };
    expect(chooseCrypt([noIv], 'Symmetric', sessionKey, ['ChaCha64', 'ChaCha', 'Arc4'])?.plugin).toBe('Arc4');
    expect(chooseCrypt([noIv], 'Symmetric', sessionKey, ['ChaCha'])).toBeUndefined();
    expect(chooseCrypt([full], 'Symmetric', sessionKey, ['Foo'])).toBeUndefined();
    expect(chooseCrypt([full], 'Other', sessionKey, ['Arc4'])).toBeUndefined();
  });

  it('liefert getrennte Zustände für beide Richtungen', () => {
    const choice = chooseCrypt([full], 'Symmetric', sessionKey, ['Arc4']);
    if (!choice) throw new Error('keine Auswahl');
    const plain = randomBytes(100);
    const wire = choice.encrypt.update(Buffer.from(plain));
    // Gegenstelle mit demselben Schlüssel entschlüsselt mit ihrem eigenen Zustand
    expect(new Arc4(sessionKey).update(Buffer.from(wire))).toEqual(plain);
    expect(choice.decrypt.update(Buffer.from(wire))).toEqual(plain);
  });
});
