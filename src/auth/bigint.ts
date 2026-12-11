// Hilfen für große Ganzzahlen (SRP). Bytefolgen sind vorzeichenlos big-endian ohne führende Nullbytes,
// wie BigInteger::getBytes (src/common/BigInteger.cpp, mp_to_unsigned_bin).

import { createPrivateKey, createPublicKey, diffieHellman } from 'node:crypto';

export function bigFromBytes(bytes: Uint8Array): bigint {
  if (bytes.length === 0) return 0n;
  return BigInt(`0x${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('hex')}`);
}

export function bigToBytes(value: bigint): Buffer {
  if (value === 0n) return Buffer.alloc(0);
  let hex = value.toString(16);
  if (hex.length & 1) hex = `0${hex}`;
  return Buffer.from(hex, 'hex');
}

/** Hexadezimaltext in Großbuchstaben ohne führende Nullen (BigInteger::getText, mp_toradix). */
export function bigToHex(value: bigint): string {
  return value.toString(16).toUpperCase();
}

/** Liest Hexadezimaltext (BigInteger(const char*), mp_read_radix mit Basis 16). */
export function bigFromHex(text: string): bigint {
  if (!/^[0-9a-fA-F]+$/.test(text)) throw new RangeError(`Keine Hexadezimalzahl: ${text.slice(0, 40)}`);
  return BigInt(`0x${text}`);
}

/** Nicht-negativer Rest (BigInt-% übernimmt das Vorzeichen des Dividenden, mp_mod nicht). */
export function mod(a: bigint, m: bigint): bigint {
  const r = a % m;
  return r < 0n ? r + m : r;
}

const WINDOW = 5;

/** base^exp mod m mit Fensterverfahren (5 Bit, nur ungerade Potenzen vorberechnet). */
export function modPow(base: bigint, exp: bigint, m: bigint): bigint {
  if (m === 1n) return 0n;
  if (exp < 0n) throw new RangeError('negativer Exponent');
  const b = mod(base, m);
  if (exp === 0n) return 1n;
  const bits = exp.toString(2);
  const table: bigint[] = new Array(1 << (WINDOW - 1));
  table[0] = b;
  const b2 = (b * b) % m;
  for (let i = 1; i < table.length; i++) table[i] = (table[i - 1] * b2) % m;
  let r = 1n;
  let i = 0;
  while (i < bits.length) {
    if (bits.charCodeAt(i) === 48) {
      r = (r * r) % m;
      i++;
      continue;
    }
    let j = Math.min(i + WINDOW, bits.length);
    while (bits.charCodeAt(j - 1) === 48) j--;
    const window = Number.parseInt(bits.slice(i, j), 2);
    for (let k = i; k < j; k++) r = (r * r) % m;
    r = (r * table[(window - 1) >> 1]) % m;
    i = j;
  }
  return r;
}

// --- modPow über OpenSSL -------------------------------------------------------------------------------------
//
// node:crypto bietet keine freie modulare Potenzierung, wohl aber Diffie-Hellman: Das gemeinsame Geheimnis
// ist base^exp mod p, wenn exp der private und base der öffentliche Schlüssel ist. Beide Schlüssel werden als
// DER (PKCS#8 / SPKI, dhKeyAgreement mit p und g) selbst kodiert; so entfällt die teure Primzahlprüfung von
// createDiffieHellman (~24 ms je Modulus). Gemessen bei 1024 Bit: ~0,44 ms statt ~1,1 ms mit BigInt.
// OpenSSL lehnt öffentliche Schlüssel außerhalb [2, p-2] ab; dafür und bei jedem anderen Fehler rechnet BigInt.

function derLength(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function der(tag: number, ...body: Buffer[]): Buffer {
  const content = Buffer.concat(body);
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

/** INTEGER, nicht negativ (führendes Nullbyte, wenn das höchste Bit gesetzt ist). */
function derInteger(value: bigint): Buffer {
  const b = bigToBytes(value);
  const body = b.length === 0 ? Buffer.from([0]) : b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b;
  return der(0x02, body);
}

/** OID 1.2.840.113549.1.3.1 (dhKeyAgreement, PKCS #3). */
const DH_OID = Buffer.from('06092a864886f70d010301', 'hex');

const algorithms = new Map<bigint, Buffer>();

function dhAlgorithm(m: bigint): Buffer {
  let a = algorithms.get(m);
  if (!a) {
    a = der(0x30, DH_OID, der(0x30, derInteger(m), derInteger(2n)));
    algorithms.set(m, a);
  }
  return a;
}

let openSslUsable = true;

/** base^exp mod m; nutzt OpenSSL, wo es geht (m ungerade, mindestens 512 Bit). */
export function modPowFast(base: bigint, exp: bigint, m: bigint): bigint {
  const b = mod(base, m);
  if (!openSslUsable || exp <= 0n || b < 2n || b > m - 2n || exp >= m || (m & 1n) === 0n) return modPow(b, exp, m);
  try {
    const algo = dhAlgorithm(m);
    const privateKey = createPrivateKey({
      key: der(0x30, derInteger(0n), algo, der(0x04, derInteger(exp))),
      format: 'der',
      type: 'pkcs8',
    });
    const publicKey = createPublicKey({ key: der(0x30, algo, der(0x03, Buffer.from([0]), derInteger(b))), format: 'der', type: 'spki' });
    return bigFromBytes(diffieHellman({ privateKey, publicKey }));
  } catch {
    // z. B. OpenSSL im FIPS-Modus ohne DH mit 1024 Bit: dauerhaft BigInt
    openSslUsable = false;
    return modPow(b, exp, m);
  }
}
