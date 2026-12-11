import { describe, expect, it } from 'vitest';
import { createDecoder } from '../../src/wire/decoder.ts';
import type { ValueOptions } from '../../src/wire/message.ts';
import { SqlType } from '../../src/wire/protocol.ts';
import { NEED_MORE, XdrReader } from '../../src/wire/xdr-reader.ts';
import { XdrWriter } from '../../src/wire/xdr-writer.ts';
import { allOptions, col, columns, decodeAll, LATIN1, rows, UTF8 } from './row-fixtures.ts';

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
