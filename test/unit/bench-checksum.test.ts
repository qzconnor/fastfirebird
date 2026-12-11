// Die Prüfsumme muss in Node und C# bitgleich sein (HANDOVER.md, "Prüfsumme").
// Erwartete Werte sind von Hand nach der Spezifikation berechnet, nicht aus der Implementierung übernommen.

import { describe, expect, it } from 'vitest';
import { ColumnHasher, checksumOf, hex, mix } from '../../bench/node/checksum.ts';
import { blobBytes, Minstd, seed } from '../../bench/node/config.ts';
import { percentile } from '../../bench/node/stats.ts';

const OFFSET = 2166136261;
const PRIME = 16777619n;

/** Referenz mit BigInt: (h XOR w) * PRIME mod 2^32. */
function refMix(h: bigint, w: bigint): bigint {
  return ((h ^ (w & 0xffffffffn)) * PRIME) & 0xffffffffn;
}

function refHash(words: bigint[]): string {
  let h = BigInt(OFFSET);
  for (const w of words) h = refMix(h, w);
  return h.toString(16).padStart(8, '0');
}

function words64(v: bigint): bigint[] {
  const u = BigInt.asUintN(64, v);
  return [u & 0xffffffffn, u >> 32n];
}

describe('Prüfsumme', () => {
  it('mix entspricht der Referenz', () => {
    expect(hex(mix(OFFSET | 0, 0x12345678))).toBe(refHash([0x12345678n]));
  });

  it('INTEGER inklusive negativer Werte', () => {
    const h = new ColumnHasher([{ name: 'A', sql: 'a', type: 'int' }]);
    h.array([-1]);
    h.array([2147483647]);
    h.array([-2147483648]);
    expect(h.result().cols[0]).toBe(refHash([0xffffffffn, 0x7fffffffn, 0x80000000n]));
  });

  it('BIGINT als number, bigint und string: untere, dann obere 32 Bit (Zweierkomplement)', () => {
    const values = [-1n, -4503599122455800n, 9007199254740991n, -9007199254740991n, 0n];
    const expected = refHash(values.flatMap(words64));
    for (const conv of [(v: bigint) => Number(v), (v: bigint) => v, (v: bigint) => v.toString()]) {
      const h = new ColumnHasher([{ name: 'B', sql: 'b', type: 'bigint' }]);
      for (const v of values) h.array([conv(v)]);
      expect(h.result().cols[0]).toBe(expected);
    }
  });

  it('DOUBLE über das IEEE-754-Bitmuster, auch -0', () => {
    const view = new DataView(new ArrayBuffer(8));
    const bits = (d: number) => {
      view.setFloat64(0, d);
      return view.getBigUint64(0);
    };
    const values = [33379.290819547925, -0, 1 / 3, -133632.66725596666];
    const h = new ColumnHasher([{ name: 'D', sql: 'd', type: 'double' }]);
    for (const v of values) h.array([v]);
    expect(h.result().cols[0]).toBe(refHash(values.flatMap((v) => words64(bits(v)))));
  });

  it('NUMERIC(18,4) als skalierte Ganzzahl', () => {
    const h = new ColumnHasher([{ name: 'N', sql: 'n', type: 'numeric', scale: 4 }]);
    h.array([-370858206.8223]);
    h.array([248037134.4656]);
    expect(h.result().cols[0]).toBe(refHash([...words64(-3708582068223n), ...words64(2480371344656n)]));
  });

  it('Strings: Länge in UTF-16-Einheiten, erste und letzte Einheit (Surrogatpaar zählt doppelt)', () => {
    const h = new ColumnHasher([{ name: 'S', sql: 's', type: 'varchar' }]);
    h.array(['a😀']);
    h.array(['']);
    expect(h.result().cols[0]).toBe(refHash([3n, 0x61n, 0xde00n, 0n, 0n, 0n]));
  });

  it('TIMESTAMP als Epoch-Millisekunden, DATE als Tage seit 1970-01-01', () => {
    const h = new ColumnHasher([
      { name: 'T', sql: 't', type: 'timestamp' },
      { name: 'D', sql: 'd', type: 'date' },
    ]);
    h.array([new Date(Date.UTC(2008, 7, 24, 0, 8, 57, 807)), new Date(Date.UTC(2009, 4, 17))]);
    const res = h.result();
    expect(res.cols[0]).toBe(refHash(words64(BigInt(Date.UTC(2008, 7, 24, 0, 8, 57, 807)))));
    expect(res.cols[1]).toBe(refHash([BigInt(Date.UTC(2009, 4, 17) / 86400000)]));
  });

  it('NULL und BOOLEAN', () => {
    const h = new ColumnHasher([
      { name: 'N', sql: 'n', type: 'int', nullable: true },
      { name: 'B', sql: 'b', type: 'boolean' },
    ]);
    h.array([null, true]);
    h.array([5, false]);
    const res = h.result();
    expect(res.cols[0]).toBe(refHash([0x9e3779b9n, 5n]));
    expect(res.cols[1]).toBe(refHash([1n, 0n]));
    expect(res.rows).toBe(2);
  });

  it('Objektzeilen ergeben dieselbe Prüfsumme wie Arrayzeilen', () => {
    const cols = [
      { name: 'ID', sql: 'id', type: 'int' as const },
      { name: 'S', sql: 's', type: 'varchar' as const },
    ];
    const a = new ColumnHasher(cols);
    const o = new ColumnHasher(cols);
    a.array([1, 'x']);
    o.object({ ID: 1, S: 'x' }, ['ID', 'S']);
    expect(a.result()).toEqual(o.result());
  });

  it('checksumOf formatiert Werte als 8 Hex-Ziffern', () => {
    expect(checksumOf(3, 1000, -1)).toEqual({ rows: 3, cols: ['000003e8', 'ffffffff'] });
  });
});

describe('Hilfen der Benchmark-Suite', () => {
  it('MINSTD liefert die Standardfolge (Seed 1: 48271, 182605794, ...)', () => {
    const g = new Minstd(1);
    expect([g.next(), g.next(), g.next()]).toEqual([48271, 182605794, 1291394886]);
  });

  it('B6-Bytes: je 4 Byte ein MINSTD-Wert (Seed + 4), Little Endian', () => {
    const b = blobBytes(10);
    const g = new Minstd(seed + 4);
    expect(b.length).toBe(10);
    expect(b.readUInt32LE(0)).toBe(g.next());
    expect(b.readUInt32LE(4)).toBe(g.next());
    expect([b[8], b[9]]).toEqual([0, 0]);
  });

  it('Perzentile mit linearer Interpolation', () => {
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5], 0.95)).toBeCloseTo(4.8);
  });
});
