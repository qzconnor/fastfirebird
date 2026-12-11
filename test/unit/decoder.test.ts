import { describe, expect, it } from 'vitest';
import { charsetById } from '../../src/types/charsets.ts';
import { DECIMAL64, DECIMAL128, encodeDecFloat, parseDecFloat } from '../../src/types/decfloat.ts';
import { createDecoder } from '../../src/wire/decoder.ts';
import type { ColumnDescriptor } from '../../src/wire/describe.ts';
import type { ValueOptions } from '../../src/wire/message.ts';
import { SqlType } from '../../src/wire/protocol.ts';
import { NEED_MORE, XdrReader } from '../../src/wire/xdr-reader.ts';
import { XdrWriter } from '../../src/wire/xdr-writer.ts';

function col(type: number, extra: Partial<ColumnDescriptor> = {}): ColumnDescriptor {
  return { type, nullable: true, subType: 0, scale: 0, length: 0, charset: 0, field: '', relation: '', owner: '', alias: '', ...extra };
}

/** Pseudozufall, reproduzierbar. */
function rng(seed: number) {
  let x = seed;
  return () => {
    x = (x * 48271) % 2147483647;
    return x / 2147483647;
  };
}

/** Spalte mit Erzeuger für einen zufälligen Rohwert (so, wie der Server ihn schickt). */
interface Case {
  column: ColumnDescriptor;
  write(w: XdrWriter, rand: () => number): void;
}

const int32 = (rand: () => number) => Math.floor(rand() * 4294967296) - 2147483648;
const int64 = (rand: () => number) => {
  // abwechselnd kleine, große und Grenzwerte
  const k = Math.floor(rand() * 4);
  if (k === 0) return BigInt(int32(rand));
  if (k === 1) return BigInt.asIntN(64, (BigInt(int32(rand)) << 32n) | BigInt(int32(rand) >>> 0));
  return [2n ** 53n, -(2n ** 53n), 2n ** 53n + 1n, -(2n ** 63n)][Math.floor(rand() * 4)];
};
const zone = (rand: () => number) => (rand() < 0.5 ? Math.floor(rand() * 2879) : 65535 - Math.floor(rand() * 600));
const time = (rand: () => number) => Math.floor(rand() * 864000000);
const date = (rand: () => number) => Math.floor(rand() * 3652059) + 1721426 - 2400001; // MJD 0001-01-01 ... 9999-12-31

function text(rand: () => number, max: number, alphabet: string[]): string {
  let s = '';
  const n = Math.floor(rand() * (max + 1));
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
  return s;
}

const ASCII = 'abcXYZ 019,.-'.split('');
const UNICODE = ['a', 'ä', 'ß', '€', '😀', ' ', 'Z'];
const DECIMALS = ['0', '-0', '1.00', '123.456', '-9.999999999999999E+384', '1E-398', 'Infinity', 'NaN'];

const CASES: Case[] = [
  { column: col(SqlType.short), write: (w, r) => w.int32(Math.floor(r() * 65536) - 32768) },
  { column: col(SqlType.long), write: (w, r) => w.int32(int32(r)) },
  { column: col(SqlType.long, { scale: -2, subType: 1 }), write: (w, r) => w.int32(int32(r)) },
  { column: col(SqlType.long, { subType: 2 }), write: (w, r) => w.int32(int32(r)) },
  { column: col(SqlType.int64), write: (w, r) => w.int64(int64(r)) },
  { column: col(SqlType.int64, { scale: -4, subType: 1 }), write: (w, r) => w.int64(int64(r)) },
  { column: col(SqlType.int128), write: (w, r) => w.int64(int64(r)).int64(int64(r)) },
  { column: col(SqlType.int128, { scale: -6, subType: 2 }), write: (w, r) => w.int64(int64(r)).int64(int64(r)) },
  { column: col(SqlType.double), write: (w, r) => w.double(r() < 0.1 ? Number.NaN : (r() - 0.5) * 1e300) },
  { column: col(SqlType.float), write: (w, r) => w.float((r() - 0.5) * 1e6) },
  { column: col(SqlType.boolean), write: (w, r) => w.fixed(Buffer.from([r() < 0.5 ? 0 : 1])) },
  {
    column: col(SqlType.dec16),
    write: (w, r) => w.int64(BigInt.asIntN(64, encodeDecFloat(parseDecFloat(DECIMALS[Math.floor(r() * 8)]), DECIMAL64))),
  },
  {
    column: col(SqlType.dec34),
    write: (w, r) => {
      const bits = encodeDecFloat(parseDecFloat(DECIMALS[Math.floor(r() * 7)]), DECIMAL128);
      w.int64(BigInt.asIntN(64, bits >> 64n)).int64(BigInt.asIntN(64, bits));
    },
  },
  { column: col(SqlType.varying, { length: 80, charset: 4 }), write: (w, r) => w.opaque(Buffer.from(text(r, 20, UNICODE))) },
  { column: col(SqlType.varying, { length: 20, charset: 0 }), write: (w, r) => w.opaque(Buffer.from(text(r, 20, ASCII))) },
  { column: col(SqlType.varying, { length: 20, charset: 53 }), write: (w, r) => w.opaque(Buffer.from(text(r, 20, ASCII))) },
  { column: col(SqlType.varying, { length: 8, charset: 1 }), write: (w, r) => w.opaque(Buffer.from([r() * 256, r() * 256])) },
  {
    column: col(SqlType.text, { length: 20, charset: 4 }), // CHAR(5) UTF8
    write: (w, r) => w.fixed(Buffer.from(text(r, 5, UNICODE).trimEnd()), 20, 0x20),
  },
  { column: col(SqlType.text, { length: 7, charset: 2 }), write: (w, r) => w.fixed(Buffer.from(text(r, 7, ASCII)), 7, 0x20) },
  { column: col(SqlType.text, { length: 3, charset: 1 }), write: (w, r) => w.fixed(Buffer.from([r() * 256, 1, 2])) },
  { column: col(SqlType.date), write: (w, r) => w.int32(date(r)) },
  { column: col(SqlType.time), write: (w, r) => w.int32(time(r)) },
  { column: col(SqlType.timestamp), write: (w, r) => w.int32(date(r)).int32(time(r)) },
  { column: col(SqlType.timeTz), write: (w, r) => w.int32(time(r)).int32(zone(r)) },
  { column: col(SqlType.timeTzEx), write: (w, r) => w.int32(time(r)).int32(zone(r)).int32(60) },
  { column: col(SqlType.timestampTz), write: (w, r) => w.int32(date(r)).int32(time(r)).int32(zone(r)) },
  { column: col(SqlType.timestampTzEx), write: (w, r) => w.int32(date(r)).int32(time(r)).int32(zone(r)).int32(-90) },
  { column: col(SqlType.blob, { subType: 1, charset: 4 }), write: (w, r) => w.int64(int64(r)) },
  { column: col(SqlType.blob), write: (w, r) => w.int64(int64(r)) },
  { column: col(SqlType.array), write: (w, r) => w.int64(int64(r)) },
];

/** Alle Kombinationen der Darstellungsoptionen. */
function* allOptions(): Generator<ValueOptions> {
  for (const bigint of ['auto', 'bigint', 'string'] as const)
    for (const int128 of ['string', 'bigint'] as const)
      for (const numeric of ['number', 'string', 'scaled'] as const)
        for (const decfloat of ['string', 'object'] as const)
          for (const dateTime of ['date', 'epoch', 'string'] as const) yield { bigint, int128, numeric, decfloat, dateTime };
}

/** `count` Zeilen mit zufälligen NULLs hintereinander. */
function rows(count: number, seed: number): { data: Buffer; ends: number[] } {
  const rand = rng(seed);
  const w = new XdrWriter();
  const ends: number[] = [];
  for (let i = 0; i < count; i++) {
    const nulls = CASES.map(() => rand() < 0.2);
    const bitmap = Buffer.alloc((CASES.length + 7) >> 3);
    nulls.forEach((n, j) => {
      if (n) bitmap[j >> 3] |= 1 << (j & 7);
    });
    w.fixed(bitmap);
    CASES.forEach((c, j) => {
      if (!nulls[j]) c.write(w, rand);
    });
    ends.push(w.toBuffer().length);
  }
  return { data: w.toBuffer(), ends };
}

const UTF8 = charsetById(4);
const LATIN1 = charsetById(21);
const columns = CASES.map((c) => c.column);

function decodeAll(decode: (r: XdrReader) => unknown, data: Buffer): unknown[] {
  const r = new XdrReader(data);
  const out: unknown[] = [];
  while (r.pos < data.length) out.push(decode(r));
  return out;
}

describe('Zeilendecoder per Codegen', () => {
  const { data, ends } = rows(60, 7);

  it('liefert dieselben Werte wie der interpretierende Decoder (alle Typen und Optionen, Arrays und Objekte)', () => {
    const names = columns.map((_, i) => (i === 3 ? '__proto__' : i === 5 ? 'C4' : `C${i}`));
    let combos = 0;
    for (const values of allOptions()) {
      for (const charset of [UTF8, LATIN1]) {
        for (const shape of ['array', 'object'] as const) {
          const spec = { columns, values, charset, shape, names };
          const fast = createDecoder(spec);
          const slow = createDecoder({ ...spec, codegen: false });
          expect(fast.name).toBe('decodeRow');
          expect(slow.name).not.toBe('decodeRow');
          expect(decodeAll(fast, data)).toEqual(decodeAll(slow, data));
          combos++;
        }
      }
    }
    expect(combos).toBe(432);
  });

  it('setzt __proto__ als eigene Eigenschaft und nimmt bei doppelten Namen den letzten Wert', () => {
    const w = new XdrWriter();
    w.fixed(Buffer.from([0]))
      .int32(1)
      .int32(2)
      .int32(3);
    const cols = [col(SqlType.long), col(SqlType.long), col(SqlType.long)];
    const values: ValueOptions = { bigint: 'auto', int128: 'string', numeric: 'number', decfloat: 'string', dateTime: 'date' };
    for (const codegen of [true, false]) {
      const decode = createDecoder({ columns: cols, values, charset: UTF8, shape: 'object', names: ['__proto__', 'A', 'A'], codegen });
      const row = decode(new XdrReader(w.toBuffer())) as Record<string, unknown>;
      expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
      expect(Object.hasOwn(row, '__proto__')).toBe(true);
      expect(Object.getOwnPropertyDescriptor(row, '__proto__')?.value).toBe(1);
      expect(row.A).toBe(3);
    }
  });

  it('wirft NEED_MORE bei jeder unvollständigen Zeile', () => {
    const values: ValueOptions = { bigint: 'auto', int128: 'string', numeric: 'number', decfloat: 'string', dateTime: 'date' };
    const decode = createDecoder({ columns, values, charset: UTF8, shape: 'array' });
    for (let row = 0; row < 8; row++) {
      const start = row === 0 ? 0 : ends[row - 1];
      for (let end = start; end < ends[row]; end++) {
        expect(() => decode(new XdrReader(data, start, end)), `Zeile ${row}, ${end - start} Bytes`).toThrow(NEED_MORE);
      }
      const r = new XdrReader(data, start, ends[row]);
      decode(r);
      expect(r.pos).toBe(ends[row]);
    }
  });
});
