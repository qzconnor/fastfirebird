// Hilfen für große Ganzzahlen (SRP). Bytefolgen sind vorzeichenlos big-endian ohne führende Nullbytes,
// wie BigInteger::getBytes (src/common/BigInteger.cpp, mp_to_unsigned_bin).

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
