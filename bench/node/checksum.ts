// Prüfsumme nach HANDOVER.md, Abschnitt "Prüfsumme" (identisch zu bench/dotnet/Checksum.cs):
// je Spalte ein 32-Bit-Hash, h = (h XOR w) * 16777619 mod 2^32, Start 2166136261.

import type { Column } from './config.ts';

const OFFSET = 2166136261 | 0;
const PRIME = 16777619;
const NULL_MARKER = 0x9e3779b9 | 0;
const TWO32 = 4294967296;

const f64 = new Float64Array(1);
const i32 = new Int32Array(f64.buffer);

export interface Checksum {
  rows: number;
  cols: string[];
}

export function mix(h: number, w: number): number {
  return Math.imul(h ^ w, PRIME);
}

export function hex(h: number): string {
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Firebird liefert HASH(... USING CRC32) mit umgekehrter Byte-Reihenfolge (siehe HANDOVER.md, B6). */
export function swap32(x: number): number {
  return (((x & 0xff) << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | ((x >>> 24) & 0xff)) >>> 0;
}

export function checksumOf(rows: number, ...values: number[]): Checksum {
  return { rows, cols: values.map(hex) };
}

export function sameChecksum(a: Checksum | undefined, b: Checksum | undefined): boolean {
  return !!a && !!b && a.rows === b.rows && a.cols.length === b.cols.length && a.cols.every((c, i) => c === b.cols[i]);
}

type Hasher = (h: Int32Array, c: number, v: unknown) => void;

function long(h: Int32Array, c: number, v: number | bigint | string): void {
  let lo: number;
  let hi: number;
  if (typeof v === 'number') {
    hi = Math.floor(v / TWO32);
    lo = v - hi * TWO32;
  } else {
    const b = BigInt.asIntN(64, BigInt(v));
    lo = Number(b & 0xffffffffn);
    hi = Number(b >> 32n);
  }
  h[c] = Math.imul(Math.imul(h[c] ^ (lo | 0), PRIME) ^ (hi | 0), PRIME);
}

function str(h: Int32Array, c: number, s: string): void {
  const n = s.length;
  let x = Math.imul(h[c] ^ n, PRIME);
  x = Math.imul(x ^ (n > 0 ? s.charCodeAt(0) : 0), PRIME);
  h[c] = Math.imul(x ^ (n > 0 ? s.charCodeAt(n - 1) : 0), PRIME);
}

const POW10 = [1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000];

function hasherFor(col: Column): Hasher {
  switch (col.type) {
    case 'int':
      return (h, c, v) => {
        h[c] = Math.imul(h[c] ^ (v as number), PRIME);
      };
    case 'boolean':
      return (h, c, v) => {
        h[c] = Math.imul(h[c] ^ (v ? 1 : 0), PRIME);
      };
    case 'bigint':
      return (h, c, v) => long(h, c, v as number | bigint | string);
    case 'double':
      return (h, c, v) => {
        f64[0] = v as number;
        h[c] = Math.imul(Math.imul(h[c] ^ i32[0], PRIME) ^ i32[1], PRIME);
      };
    case 'varchar':
    case 'char':
      return (h, c, v) => str(h, c, v as string);
    case 'timestamp':
      return (h, c, v) => long(h, c, (v as Date).getTime());
    case 'date':
      return (h, c, v) => {
        h[c] = Math.imul(h[c] ^ Math.floor((v as Date).getTime() / 86400000), PRIME);
      };
    case 'numeric': {
      const f = POW10[col.scale ?? 0];
      return (h, c, v) => long(h, c, typeof v === 'number' ? Math.round(v * f) : (v as bigint | string));
    }
  }
}

/** Hasht Zeilen beliebiger Form; `get(row, i)` liefert den Wert der i-ten Spalte (null = NULL). */
export class ColumnHasher {
  readonly h: Int32Array;
  rows = 0;
  private readonly fns: Hasher[];

  constructor(columns: Column[]) {
    this.h = new Int32Array(columns.length).fill(OFFSET);
    this.fns = columns.map(hasherFor);
  }

  /** Zeile als Array (Spaltenreihenfolge wie in scenarios.json). */
  array(row: readonly unknown[]): void {
    const { h, fns } = this;
    for (let i = 0; i < fns.length; i++) {
      const v = row[i];
      if (v === null || v === undefined) h[i] = Math.imul(h[i] ^ NULL_MARKER, PRIME);
      else fns[i](h, i, v);
    }
    this.rows++;
  }

  /** Zeile als Objekt mit Spaltennamen als Schlüssel. */
  object(row: Record<string, unknown>, keys: readonly string[]): void {
    const { h, fns } = this;
    for (let i = 0; i < fns.length; i++) {
      const v = row[keys[i]];
      if (v === null || v === undefined) h[i] = Math.imul(h[i] ^ NULL_MARKER, PRIME);
      else fns[i](h, i, v);
    }
    this.rows++;
  }

  /** B7: alle Spalten-Hashes zu einem Wert falten. */
  fold(): number {
    let x = OFFSET;
    for (const v of this.h) x = mix(x, v);
    return x;
  }

  result(): Checksum {
    return { rows: this.rows, cols: Array.from(this.h, hex) };
  }
}
