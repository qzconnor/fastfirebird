// DECFLOAT(16) und DECFLOAT(34): IEEE 754-2008 decimal64/decimal128 im DPD-Format (densely packed decimal).
//
// Firebird nutzt die decNumber-Bibliothek; auf der Leitung steht das Bitmuster big-endian
// (src/common/xdr.cpp: xdr_dec64, xdr_dec128, xdr_decfloat_hyper).
//
// Aufbau (höchstwertiges Bit zuerst): Vorzeichen (1), Kombinationsfeld (5), Exponent-Fortsetzung
// (8 bzw. 12), Koeffizient-Fortsetzung als Deklets zu je 10 Bit für 3 Ziffern (5 bzw. 11 Deklets).
// Kombinationsfeld: 11110 = unendlich, 11111 = NaN (nächstes Bit 1: signalisierend); 11xxx: Exponent-
// Oberbits = Bit 2-3, erste Ziffer 8 + Bit 4; sonst Exponent-Oberbits = Bit 0-1, erste Ziffer = Bit 2-4.

export interface DecFloat {
  sign: 0 | 1;
  /** Koeffizient als Dezimalziffern ohne führende Nullen ("0" bei null). Leer bei Sonderwerten. */
  coefficient: string;
  exponent: number;
  special?: 'NaN' | 'sNaN' | 'Infinity';
}

interface Format {
  bits: number;
  exponentBits: number;
  declets: number;
  bias: number;
  precision: number;
}

export const DECIMAL64: Format = { bits: 64, exponentBits: 8, declets: 5, bias: 398, precision: 16 };
export const DECIMAL128: Format = { bits: 128, exponentBits: 12, declets: 11, bias: 6176, precision: 34 };

/** Deklet (10 Bit, Namen p q r s t u v w x y vom höchsten Bit an) zu einer Zahl 0 ... 999. */
function decodeDeclet(d: number): number {
  const p = (d >> 9) & 1;
  const q = (d >> 8) & 1;
  const r = (d >> 7) & 1;
  const s = (d >> 6) & 1;
  const t = (d >> 5) & 1;
  const u = (d >> 4) & 1;
  const v = (d >> 3) & 1;
  const w = (d >> 2) & 1;
  const x = (d >> 1) & 1;
  const y = d & 1;
  let a: number;
  let b: number;
  let c: number;
  if (!v) {
    a = (p << 2) | (q << 1) | r;
    b = (s << 2) | (t << 1) | u;
    c = (w << 2) | (x << 1) | y;
  } else if (!w && !x) {
    a = (p << 2) | (q << 1) | r;
    b = (s << 2) | (t << 1) | u;
    c = 8 | y;
  } else if (!w && x) {
    a = (p << 2) | (q << 1) | r;
    b = 8 | u;
    c = (s << 2) | (t << 1) | y;
  } else if (w && !x) {
    a = 8 | r;
    b = (s << 2) | (t << 1) | u;
    c = (p << 2) | (q << 1) | y;
  } else if (!s && !t) {
    a = 8 | r;
    b = 8 | u;
    c = (p << 2) | (q << 1) | y;
  } else if (!s && t) {
    a = 8 | r;
    b = (p << 2) | (q << 1) | u;
    c = 8 | y;
  } else if (s && !t) {
    a = (p << 2) | (q << 1) | r;
    b = 8 | u;
    c = 8 | y;
  } else {
    a = 8 | r;
    b = 8 | u;
    c = 8 | y;
  }
  return a * 100 + b * 10 + c;
}

/** Zahl 0 ... 999 zu einem Deklet (kanonische Kodierung). */
function encodeDeclet(n: number): number {
  const a = Math.floor(n / 100);
  const b = Math.floor(n / 10) % 10;
  const c = n % 10;
  const al = a >= 8;
  const bl = b >= 8;
  const cl = c >= 8;
  const bits = (pqr: number, stu: number, vwx: number, y: number) => (pqr << 7) | (stu << 4) | (vwx << 1) | y;
  if (!al && !bl && !cl) return (a << 7) | (b << 4) | c;
  if (!al && !bl && cl) return bits(a, b, 0b100, c & 1);
  if (!al && bl && !cl) return bits(a, ((c >> 1) << 1) | (b & 1), 0b101, c & 1);
  if (al && !bl && !cl) return bits(((c >> 1) << 1) | (a & 1), b, 0b110, c & 1);
  if (al && bl && !cl) return bits(((c >> 1) << 1) | (a & 1), 0b000 | (b & 1), 0b111, c & 1);
  if (al && !bl && cl) return bits(((b >> 1) << 1) | (a & 1), 0b010 | (b & 1), 0b111, c & 1);
  if (!al && bl && cl) return bits(a, 0b100 | (b & 1), 0b111, c & 1);
  return bits(a & 1, 0b110 | (b & 1), 0b111, c & 1);
}

/** Bitmuster (als bigint) zu DecFloat. */
export function decodeDecFloat(value: bigint, f: Format): DecFloat {
  const total = BigInt(f.bits);
  const sign = Number((value >> (total - 1n)) & 1n) as 0 | 1;
  const combination = Number((value >> (total - 6n)) & 0x1fn);
  if ((combination & 0b11110) === 0b11110) {
    if (combination & 1) {
      const signaling = Number((value >> (total - 7n)) & 1n);
      return { sign, coefficient: '', exponent: 0, special: signaling ? 'sNaN' : 'NaN' };
    }
    return { sign, coefficient: '', exponent: 0, special: 'Infinity' };
  }
  const continuation = Number((value >> (total - 6n - BigInt(f.exponentBits))) & ((1n << BigInt(f.exponentBits)) - 1n));
  let exponentHigh: number;
  let lead: number;
  if ((combination & 0b11000) === 0b11000) {
    exponentHigh = (combination >> 1) & 3;
    lead = 8 + (combination & 1);
  } else {
    exponentHigh = combination >> 3;
    lead = combination & 7;
  }
  const exponent = exponentHigh * 2 ** f.exponentBits + continuation - f.bias;
  let digits = lead === 0 ? '' : String(lead);
  for (let i = f.declets - 1; i >= 0; i--) {
    const n = decodeDeclet(Number((value >> BigInt(10 * i)) & 0x3ffn));
    if (digits) digits += n < 10 ? `00${n}` : n < 100 ? `0${n}` : `${n}`;
    else if (n) digits = String(n);
  }
  return { sign, coefficient: digits || '0', exponent };
}

/** DecFloat zu Bitmuster. Wirft RangeError, wenn Koeffizient oder Exponent nicht ins Format passen. */
export function encodeDecFloat(d: DecFloat, f: Format): bigint {
  const total = BigInt(f.bits);
  const sign = BigInt(d.sign) << (total - 1n);
  if (d.special === 'Infinity') return sign | (0b11110n << (total - 6n));
  if (d.special === 'NaN') return sign | (0b11111n << (total - 6n));
  if (d.special === 'sNaN') return sign | (0b111111n << (total - 7n));
  const digits = d.coefficient.replace(/^0+/, '');
  if (!/^\d*$/.test(d.coefficient)) throw new RangeError(`DECFLOAT: ungültiger Koeffizient ${d.coefficient}`);
  if (digits.length > f.precision) throw new RangeError(`DECFLOAT: mehr als ${f.precision} Stellen`);
  const biased = d.exponent + f.bias;
  if (!Number.isInteger(biased) || biased < 0 || biased >= 3 * 2 ** f.exponentBits)
    throw new RangeError(`DECFLOAT: Exponent ${d.exponent} außerhalb des Bereichs`);
  const padded = digits.padStart(f.precision, '0');
  const lead = Number(padded[0]);
  const exponentHigh = Math.floor(biased / 2 ** f.exponentBits);
  const continuation = biased % 2 ** f.exponentBits;
  const combination = lead < 8 ? (exponentHigh << 3) | lead : 0b11000 | (exponentHigh << 1) | (lead & 1);
  let value = sign | (BigInt(combination) << (total - 6n)) | (BigInt(continuation) << (total - 6n - BigInt(f.exponentBits)));
  for (let i = 0; i < f.declets; i++) {
    const n = Number(padded.slice(1 + 3 * i, 4 + 3 * i));
    value |= BigInt(encodeDeclet(n)) << BigInt(10 * (f.declets - 1 - i));
  }
  return value;
}

/**
 * Darstellung nach "to-scientific-string" der General Decimal Arithmetic Specification: ohne Exponent,
 * solange der Exponent ≤ 0 und der angepasste Exponent ≥ -6 ist, sonst mit "E". Verlustfrei, die Kohorte
 * bleibt erhalten ("1.0" ≠ "1.00").
 */
export function decFloatToString(d: DecFloat): string {
  const minus = d.sign ? '-' : '';
  if (d.special) return minus + d.special;
  const c = d.coefficient;
  const adjusted = d.exponent + c.length - 1;
  if (d.exponent <= 0 && adjusted >= -6) {
    if (d.exponent === 0) return minus + c;
    const point = c.length + d.exponent;
    if (point > 0) return `${minus}${c.slice(0, point)}.${c.slice(point)}`;
    return `${minus}0.${'0'.repeat(-point)}${c}`;
  }
  const mantissa = c.length > 1 ? `${c[0]}.${c.slice(1)}` : c;
  return `${minus}${mantissa}E${adjusted >= 0 ? '+' : '-'}${Math.abs(adjusted)}`;
}

/** Umkehrung von decFloatToString (auch für Eingaben wie "1.5e3", "-Inf", "nan"). */
export function parseDecFloat(text: string): DecFloat {
  const s = text.trim();
  const m = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(s);
  if (m) {
    const intPart = m[2] ?? '';
    const fracPart = m[3] ?? m[4] ?? '';
    const coefficient = (intPart + fracPart).replace(/^0+(?=\d)/, '');
    return {
      sign: m[1] === '-' ? 1 : 0,
      coefficient,
      exponent: Number(m[5] ?? 0) - fracPart.length,
    };
  }
  const special = /^([+-])?(inf|infinity|nan|snan)$/i.exec(s);
  if (special) {
    const kind = special[2].toLowerCase();
    return {
      sign: special[1] === '-' ? 1 : 0,
      coefficient: '',
      exponent: 0,
      special: kind === 'nan' ? 'NaN' : kind === 'snan' ? 'sNaN' : 'Infinity',
    };
  }
  throw new RangeError(`DECFLOAT: keine Dezimalzahl: ${text}`);
}
