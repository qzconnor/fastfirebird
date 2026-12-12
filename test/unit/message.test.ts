import { describe, expect, it } from 'vitest';
import { charsetById } from '../../src/types/charsets.ts';
import { type ColumnDescriptor, continuationItems, DescriptionBuilder } from '../../src/wire/describe.ts';
import {
  BlobId,
  bindParameters,
  buildBlr,
  createRowDecoder,
  DEFAULT_VALUE_OPTIONS,
  type MessageField,
  scaledToString,
  type ValueOptions,
  writeMessage,
} from '../../src/wire/message.ts';
import { SqlType } from '../../src/wire/protocol.ts';
import { NEED_MORE, XdrReader } from '../../src/wire/xdr-reader.ts';
import { XdrWriter } from '../../src/wire/xdr-writer.ts';

const UTF8 = charsetById(4);

function col(type: number, extra: Partial<ColumnDescriptor> = {}): ColumnDescriptor {
  return { type, nullable: true, subType: 0, scale: 0, length: 0, charset: 0, field: '', relation: '', owner: '', alias: '', ...extra };
}

const asColumn = (f: MessageField): ColumnDescriptor => col(f.type, f);

const LOSSLESS: ValueOptions = { bigint: 'string', int128: 'string', numeric: 'string', decfloat: 'string', dateTime: 'string' };

describe('BLR', () => {
  it('beschreibt Felder wie BlrFromMessage.cpp, je Feld mit NULL-Indikator', () => {
    const blr = buildBlr([
      { type: SqlType.varying, scale: 0, length: 40, charset: 4, subType: 0 },
      { type: SqlType.long, scale: -2, length: 4, charset: 0, subType: 0 },
      { type: SqlType.blob, scale: 0, length: 8, charset: 4, subType: 1 },
    ]);
    expect([...blr]).toEqual([
      5,
      2,
      4,
      0,
      6,
      0, // blr_version5, blr_begin, blr_message 0, 6 Felder
      38,
      4,
      0,
      40,
      0,
      7,
      0, // blr_varying2 UTF8 40, blr_short 0
      8,
      0xfe,
      7,
      0, // blr_long Skala -2
      17,
      1,
      0,
      4,
      0,
      7,
      0, // blr_blob2 Subtyp 1 UTF8
      255,
      76, // blr_end, blr_eoc
    ]);
    expect(buildBlr([]).length).toBe(0);
  });
});

describe('Nachrichten', () => {
  it('kodiert Parameter und dekodiert dieselbe Nachricht zurück (alle Grundtypen, NULL-Bitmap > 8 Felder)', () => {
    const inputs = [
      col(SqlType.long),
      col(SqlType.int64),
      col(SqlType.int64, { scale: -4, subType: 1 }),
      col(SqlType.double),
      col(SqlType.float),
      col(SqlType.boolean),
      col(SqlType.varying, { length: 40, charset: 4 }),
      col(SqlType.varying, { length: 4, charset: 1 }),
      col(SqlType.timestamp),
      col(SqlType.date),
      col(SqlType.time),
      col(SqlType.long),
      col(SqlType.int64),
    ];
    const ts = new Date(2024, 1, 29, 13, 45, 6, 789);
    const values = [-5, 2n ** 40n, 12345, 0.1, 1.5, true, 'Grüße 😀', Buffer.from([0xde, 0xad]), ts, ts, ts, null, -(2n ** 62n)];
    const bound = bindParameters(inputs, values, true);
    const w = new XdrWriter();
    writeMessage(w, bound);
    const msg = w.toBuffer();
    expect(msg.length % 4).toBe(0);
    const decode = createRowDecoder(
      bound.map((b) => asColumn(b.field)),
      LOSSLESS,
      UTF8,
    );
    const r = new XdrReader(msg);
    const row = decode(r);
    expect(r.pos).toBe(msg.length);
    expect(row).toEqual([
      -5,
      '1099511627776',
      '12345.0000',
      0.1,
      1.5,
      true,
      'Grüße 😀',
      Buffer.from([0xde, 0xad]),
      '2024-02-29T13:45:06.7890',
      '2024-02-29',
      '13:45:06.7890',
      null,
      '-4611686018427387904',
    ]);
  });

  it('wählt Text, wo der beschriebene Typ den Wert nicht genau fasst', () => {
    const [a, b, c, d] = bindParameters(
      [col(SqlType.int64, { scale: -2, subType: 1 }), col(SqlType.date), col(SqlType.long), col(SqlType.dec16)],
      [1.005, '2024-01-01', 2 ** 40, 3],
      true,
    );
    expect(a.field.type).toBe(SqlType.varying);
    expect(a.value).toEqual(Buffer.from('1.005'));
    expect(b.field.type).toBe(SqlType.varying);
    expect(c.field.type).toBe(SqlType.int64);
    expect(d.field.type).toBe(SqlType.varying);
    expect(() => bindParameters([col(SqlType.long)], [], true)).toThrow(RangeError);
    expect(() => bindParameters([col(SqlType.long)], [{}], true)).toThrow(TypeError);
    // BLOB-Parameter werden vorher als BLOB angelegt
    const [blob] = bindParameters([col(SqlType.blob, { subType: 1, charset: 4 })], ['x'], true);
    expect(blob.upload).toEqual(Buffer.from('x'));
    // INT128 nur, wenn der Server ihn kennt; sonst als Text
    const big = 2n ** 70n;
    expect(bindParameters([col(SqlType.int64)], [big], true)[0].field.type).toBe(SqlType.int128);
    expect(bindParameters([col(SqlType.int64)], [big], false)[0].field.type).toBe(SqlType.varying);
  });

  it('skaliert Dezimalbrüche genau dann, wenn ihre kürzeste Dezimalform in die Skala passt', () => {
    // Bezug: Regel über String(v); der Treiber rechnet sie ohne Text (Schnellweg) und muss dasselbe liefern
    const reference = (v: number, k: number): bigint | undefined => {
      const str = String(v);
      const dot = str.indexOf('.');
      const fraction = dot < 0 ? 0 : str.length - dot - 1;
      if (fraction > k) return undefined;
      return BigInt(dot < 0 ? str : str.slice(0, dot) + str.slice(dot + 1)) * 10n ** BigInt(k - fraction);
    };
    let seed = 7;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const values: number[] = [0.1, 0.2, 0.3, 1.005, 12.5, -12.5, 123.4567, 99999999.9999, 0.0001, 0.00015, 1234567890.1234, 2 ** -20];
    for (let i = 0; i < 20000; i++) {
      const digits = Math.floor(random() * 7);
      values.push(Math.round((random() - 0.5) * 10 ** (4 + Math.floor(random() * 10))) / 10 ** digits, (random() - 0.5) * 1000);
    }
    for (const scale of [-1, -2, -4, -6, -8]) {
      for (const v of values) {
        if (Number.isInteger(v) || String(v).includes('e')) continue;
        const [p] = bindParameters([col(SqlType.int64, { scale, subType: 2 })], [v], true);
        const expected = reference(v, -scale);
        if (expected === undefined) {
          expect(p.field.type, `${v} (${scale})`).toBe(SqlType.varying);
        } else {
          expect(p.field.scale).toBe(scale);
          expect(BigInt(p.value as number | bigint), `${v} (${scale})`).toBe(expected);
        }
      }
    }
  });

  it('dekodiert CHAR in Mehrbyte-Sätzen auf n Zeichen, NUMERIC je nach Option, BLOB als ID', () => {
    const w = new XdrWriter();
    w.fixed(Buffer.from([0]));
    // CHAR(3) UTF8 = 12 Bytes: 'ä' plus Leerzeichen
    w.fixed(Buffer.from('ä'), 12, 0x20);
    // CHAR(2) UTF8 mit Emoji (Surrogatpaar zählt als ein Zeichen)
    w.fixed(Buffer.from('😀'), 8, 0x20);
    w.int32(-500); // NUMERIC(9,2)
    w.int32(-7); // NUMERIC(9,0)
    w.int32(0).uint32(0xffffffff); // BIGINT 2^32-1
    w.int64(42n); // BLOB-ID
    const cols = [
      col(SqlType.text, { length: 12, charset: 4 }),
      col(SqlType.text, { length: 8, charset: 4 }),
      col(SqlType.long, { scale: -2, subType: 1 }),
      col(SqlType.long, { subType: 1 }),
      col(SqlType.int64),
      col(SqlType.blob, { subType: 1, charset: 4 }),
    ];
    const msg = w.toBuffer();
    const row = createRowDecoder(cols, DEFAULT_VALUE_OPTIONS, UTF8)(new XdrReader(msg));
    expect(row.slice(0, 5)).toEqual(['ä  ', '😀 ', -5, -7, 4294967295]);
    expect(row[5]).toEqual(new BlobId(42n, 1, 4));
    const scaled = createRowDecoder(cols, { ...DEFAULT_VALUE_OPTIONS, numeric: 'scaled' }, UTF8)(new XdrReader(msg));
    expect(scaled[2]).toEqual({ value: -500n, scale: -2 });
    const text = createRowDecoder(cols, LOSSLESS, UTF8)(new XdrReader(msg));
    expect(text.slice(2, 5)).toEqual(['-5.00', '-7', '4294967295']);
    // unvollständige Nachricht: warten statt falsch lesen
    expect(() => createRowDecoder(cols, LOSSLESS, UTF8)(new XdrReader(msg, 0, msg.length - 4))).toThrow(NEED_MORE);
  });

  it('BIGINT als number bis einschließlich ±2^53, darüber als bigint', () => {
    const w = new XdrWriter();
    w.fixed(Buffer.from([0]));
    w.int64(2n ** 53n)
      .int64(-(2n ** 53n))
      .int64(2n ** 53n + 1n)
      .int64(-(2n ** 53n) - 1n);
    const cols = [col(SqlType.int64), col(SqlType.int64), col(SqlType.int64), col(SqlType.int64)];
    const row = createRowDecoder(cols, DEFAULT_VALUE_OPTIONS, UTF8)(new XdrReader(w.toBuffer()));
    expect(row).toEqual([2 ** 53, -(2 ** 53), 2n ** 53n + 1n, -(2n ** 53n) - 1n]);
  });

  it('schreibt skalierte Ganzzahlen mit genau -scale Nachkommastellen', () => {
    expect(scaledToString(-500, -4)).toBe('-0.0500');
    expect(scaledToString(0, -4)).toBe('0.0000');
    expect(scaledToString(-9223372036854775808n, -4)).toBe('-922337203685477.5808');
    expect(scaledToString(15, 0)).toBe('15');
    expect(scaledToString(15, 2)).toBe('1500');
  });
});

describe('Anweisungsbeschreibung', () => {
  /** Info-Antwort zusammensetzen: [Item, Länge LE, Daten]. */
  function info(...parts: Array<number | [number, number | string]>): Buffer {
    const out: number[] = [];
    for (const p of parts) {
      if (typeof p === 'number') {
        out.push(p);
        continue;
      }
      const [item, value] = p;
      const data =
        typeof value === 'string'
          ? [...Buffer.from(value)]
          : [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
      out.push(item, data.length & 0xff, data.length >> 8, ...data);
    }
    return Buffer.from(out);
  }

  const variable = (seq: number, name: string) =>
    [
      [9, seq],
      [11, SqlType.varying + 1],
      [12, 4],
      [13, 0],
      [14, 40],
      [16, name],
      [17, 'T'],
      [18, 'SYSDBA'],
      [19, name.toLowerCase()],
      8,
    ] as Array<number | [number, number | string]>;

  it('liest Typ, Flags, Parameter und Spalten; setzt nach isc_info_truncated fort', () => {
    const b = new DescriptionBuilder();
    const first = info([21, 1], [27, 1], 5, [7, 0], 4, [7, 2], ...variable(1, 'A'), 2);
    expect(b.parse(first)).toBe(4);
    expect(b.nextIndex(4)).toBe(2);
    expect([...continuationItems(4, 2)].slice(0, 5)).toEqual([20, 2, 2, 0, 4]);
    expect(b.parse(info(4, [7, 2], ...variable(2, 'B'), 1))).toBeUndefined();
    const d = b.result();
    expect(d.type).toBe(1);
    expect(d.flags).toBe(1);
    expect(d.inputs).toEqual([]);
    expect(d.outputs.map((c) => [c.field, c.alias, c.type, c.nullable, c.charset, c.length])).toEqual([
      ['A', 'a', SqlType.varying, true, 4, 40],
      ['B', 'b', SqlType.varying, true, 4, 40],
    ]);
  });
});
