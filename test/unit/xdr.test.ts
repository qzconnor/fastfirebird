import { describe, expect, it } from 'vitest';
import { NEED_MORE, XdrReader } from '../../src/wire/xdr-reader.ts';
import { XdrWriter } from '../../src/wire/xdr-writer.ts';

const hex = (b: Buffer) => b.toString('hex');

describe('XdrWriter', () => {
  it('schreibt Ganzzahlen big-endian in 4 Byte', () => {
    const w = new XdrWriter(4);
    w.int32(1).int32(-1).uint32(0x80000000);
    expect(hex(w.finish())).toBe('00000001' + 'ffffffff' + '80000000');
  });

  it('schreibt xdr_quad als high, low', () => {
    const w = new XdrWriter();
    w.int64(0x0102030405060708n).int64(-2n);
    expect(hex(w.finish())).toBe('0102030405060708' + 'fffffffffffffffe');
  });

  it('schreibt sichere Ganzzahlen als number wie als bigint', () => {
    for (const v of [
      0,
      1,
      -1,
      2 ** 32,
      -(2 ** 32),
      2 ** 32 - 1,
      123456789012,
      -987654321098,
      Number.MAX_SAFE_INTEGER,
      Number.MIN_SAFE_INTEGER,
    ]) {
      expect(hex(new XdrWriter().int64(v).finish())).toBe(hex(new XdrWriter().int64(BigInt(v)).finish()));
    }
  });

  it('füllt Byte-Ketten mit Nullbytes auf 4 Byte auf', () => {
    const w = new XdrWriter();
    w.opaque(Buffer.from([0xaa]))
      .opaque(Buffer.alloc(0))
      .opaque(Buffer.from([1, 2, 3, 4]));
    expect(hex(w.finish())).toBe('00000001' + 'aa000000' + '00000000' + '00000004' + '01020304');
  });

  it('schreibt Zeichenketten als UTF-8 mit Bytelänge', () => {
    const w = new XdrWriter();
    w.string('äb');
    expect(hex(w.finish())).toBe('00000003' + 'c3a46200');
  });

  it('wächst über die Anfangsgröße hinaus und behält den Inhalt', () => {
    const w = new XdrWriter(8);
    const data = Buffer.alloc(1000, 7);
    w.int32(5).opaque(data).int32(6);
    const out = w.finish();
    expect(out.length).toBe(4 + 4 + 1000 + 4);
    expect(out.readInt32BE(0)).toBe(5);
    expect(out.subarray(8, 1008).equals(data)).toBe(true);
    expect(out.readInt32BE(1008)).toBe(6);
  });

  it('beginnt nach reset() von vorn', () => {
    const w = new XdrWriter();
    w.int32(1).reset().int32(2);
    expect(hex(w.finish())).toBe('00000002');
  });
});

describe('XdrReader', () => {
  it('liest, was der Writer schreibt', () => {
    const w = new XdrWriter();
    w.int32(-7).uint32(0xfffffffe).int64(-5n).opaque(Buffer.from('xyz')).string('Grüße').int32(9);
    const r = new XdrReader(w.toBuffer());
    expect(r.int32()).toBe(-7);
    expect(r.uint32()).toBe(0xfffffffe);
    expect(r.int64()).toBe(-5n);
    expect(r.opaque().toString()).toBe('xyz');
    expect(r.string()).toBe('Grüße');
    expect(r.int32()).toBe(9);
    expect(r.remaining).toBe(0);
  });

  it('wirft NEED_MORE bei unvollständigen Daten, auch wenn nur die Auffüllung fehlt', () => {
    const full = new XdrWriter().opaque(Buffer.from([1, 2, 3])).toBuffer(); // 4 + 3 + 1 Auffüllung
    for (let cut = 0; cut < full.length; cut++) {
      const r = new XdrReader(full, 0, cut);
      expect(() => r.opaque()).toThrow(NEED_MORE);
    }
    expect(new XdrReader(full).opaque()).toEqual(Buffer.from([1, 2, 3]));
  });

  it('opaque() liefert eine Kopie, opaqueView() eine Sicht', () => {
    const buf = new XdrWriter().opaque(Buffer.from([1, 2])).toBuffer();
    const copy = new XdrReader(buf).opaque();
    const view = new XdrReader(buf).opaqueView();
    buf[4] = 9;
    expect(copy[0]).toBe(1);
    expect(view[0]).toBe(9);
  });

  it('liest innerhalb eines Ausschnitts', () => {
    const buf = Buffer.from('ffffffff0000002affffffff', 'hex');
    const r = new XdrReader(buf, 4, 8);
    expect(r.int32()).toBe(42);
    expect(() => r.int32()).toThrow(NEED_MORE);
  });
});
