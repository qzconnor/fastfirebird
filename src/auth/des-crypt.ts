// Klassisches Unix-crypt(3) auf DES-Basis, wie es Firebird für Legacy_Auth verwendet
// (src/common/enc.cpp: ENC_crypt, src/auth/SecurityDatabase/LegacyClient.cpp).
//
// Umgesetzt nach dem DES-Standard (FIPS 46-3) und der bekannten crypt(3)-Beschreibung:
// - Schlüssel: die ersten 8 Zeichen, jedes um 1 Bit nach links verschoben (das Paritätsbit fällt weg).
// - Salz: 2 Zeichen aus "./0-9A-Za-z" = 12 Bit; Bit i gesetzt => E-Ausgabebits i und i+24 tauschen.
// - Ein Nullblock wird 25-mal verschlüsselt; die 64 Bit (+ 2 Nullbits) ergeben 11 Zeichen zu je 6 Bit.
// Nur für Legacy_Auth; Geschwindigkeit spielt keine Rolle, deshalb bitweise und gut prüfbar.

const ITOA64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

// Tabellen aus FIPS 46-3 (Bitpositionen ab 1).
const IP = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4, 62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8, 57, 49, 41,
  33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3, 61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];
const FP = [
  40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31, 38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29, 36, 4, 44, 12,
  52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27, 34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];
const E = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9, 8, 9, 10, 11, 12, 13, 12, 13, 14, 15, 16, 17, 16, 17, 18, 19, 20, 21, 20, 21, 22, 23, 24, 25, 24, 25,
  26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];
const P = [16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25];
const PC1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36, 63, 55, 47, 39, 31, 23, 15, 7,
  62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];
const PC2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2, 41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48,
  44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];
const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const S = [
  [
    14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11,
    15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
  ],
  [
    15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1,
    5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
  ],
  [
    10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0,
    11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
  ],
  [
    7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13,
    15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
  ],
  [
    2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8,
    15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
  ],
  [
    12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3,
    7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
  ],
  [
    4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14,
    10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
  ],
  [
    13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2,
    0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
  ],
];

type Bits = number[];

const permute = (input: Bits, table: number[]): Bits => table.map((p) => input[p - 1]);

function bytesToBits(bytes: number[]): Bits {
  const bits: Bits = [];
  for (const b of bytes) for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
  return bits;
}

function roundKeys(key: Bits): Bits[] {
  const cd = permute(key, PC1);
  let c = cd.slice(0, 28);
  let d = cd.slice(28);
  return SHIFTS.map((n) => {
    c = [...c.slice(n), ...c.slice(0, n)];
    d = [...d.slice(n), ...d.slice(0, n)];
    return permute([...c, ...d], PC2);
  });
}

function encryptBlock(block: Bits, keys: Bits[], salt: number): Bits {
  const ip = permute(block, IP);
  let l = ip.slice(0, 32);
  let r = ip.slice(32);
  for (const k of keys) {
    const er = permute(r, E);
    for (let i = 0; i < 12; i++) {
      if ((salt >> i) & 1) [er[i], er[i + 24]] = [er[i + 24], er[i]];
    }
    const f: Bits = [];
    for (let s = 0; s < 8; s++) {
      const x = er.slice(s * 6, s * 6 + 6).map((bit, i) => bit ^ k[s * 6 + i]);
      const row = (x[0] << 1) | x[5];
      const col = (x[1] << 3) | (x[2] << 2) | (x[3] << 1) | x[4];
      const v = S[s][row * 16 + col];
      f.push((v >> 3) & 1, (v >> 2) & 1, (v >> 1) & 1, v & 1);
    }
    const pf = permute(f, P);
    const next = l.map((bit, i) => bit ^ pf[i]);
    l = r;
    r = next;
  }
  return permute([...r, ...l], FP);
}

function a64toi(c: string): number {
  const i = ITOA64.indexOf(c);
  return Math.max(i, 0); // Zeichen außerhalb des Alphabets zählen als 0 (a64toi ist mit 0 vorbelegt)
}

/**
 * crypt(3) mit klassischem DES. `password` als Bytes (z. B. UTF-8), es zählen die ersten 8.
 * Liefert 13 Zeichen: 2 Salz + 11 Hash.
 */
export function desCrypt(password: Uint8Array, salt: string): string {
  // Wie in C endet das Passwort am ersten Nullbyte.
  const end = password.indexOf(0) < 0 ? password.length : password.indexOf(0);
  const keyBytes: number[] = [];
  for (let i = 0; i < 8; i++) keyBytes.push(i < end ? (password[i] << 1) & 0xff : 0);
  const s0 = salt[0] ?? '.';
  const s1 = salt[1] ?? '.';
  const saltBits = a64toi(s0) | (a64toi(s1) << 6);
  const keys = roundKeys(bytesToBits(keyBytes));
  let block: Bits = new Array(64).fill(0);
  for (let i = 0; i < 25; i++) block = encryptBlock(block, keys, saltBits);
  const bits = [...block, 0, 0];
  let out = s0 + s1;
  for (let i = 0; i < 66; i += 6) {
    let v = 0;
    for (let j = 0; j < 6; j++) v = (v << 1) | bits[i + j];
    out += ITOA64[v];
  }
  return out;
}

/** Salz von Legacy_Auth (src/auth/SecurityDatabase/LegacyHash.h: LEGACY_PASSWORD_SALT). */
export const LEGACY_PASSWORD_SALT = '9z';

/** Daten für Legacy_Auth: crypt(Passwort, "9z") ohne die beiden Salzzeichen (LegacyClient.cpp). */
export function legacyAuthData(password: string): Buffer {
  return Buffer.from(desCrypt(Buffer.from(password, 'utf8'), LEGACY_PASSWORD_SALT).slice(2), 'latin1');
}
