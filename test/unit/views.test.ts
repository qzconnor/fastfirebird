// M3: Ausgabemodi ohne Objekt je Zeile: RowView über rohe Zeilen (raw.ts) und Spaltenmodus (columnar.ts), geprüft
// gegen den Zeilendecoder mit allen Typen und Wertoptionen.

import { describe, expect, it } from 'vitest';
import { RowView } from '../../src/api/row-view.ts';
import type { Charset } from '../../src/types/charsets.ts';
import { ColumnStore, type ColumnVector, type EpochVector } from '../../src/wire/columnar.ts';
import { createDecoder } from '../../src/wire/decoder.ts';
import { BatchParser, type RowStore } from '../../src/wire/fetch.ts';
import { BlobId, type ValueOptions } from '../../src/wire/message.ts';
import { Op, SqlType } from '../../src/wire/protocol.ts';
import { RawStore } from '../../src/wire/raw.ts';
import { NEED_MORE, XdrReader } from '../../src/wire/xdr-reader.ts';
import { allOptions, CASES, columns, decodeAll, LATIN1, rows, UTF8 } from './row-fixtures.ts';

const COUNT = 60;
const { data, ends } = rows(COUNT, 11);
const names = columns.map((_, i) => `C${i}`);

const DEFAULTS: ValueOptions = { bigint: 'auto', int128: 'string', numeric: 'number', decfloat: 'string', dateTime: 'date' };
const TEXT: ValueOptions = { bigint: 'string', int128: 'string', numeric: 'string', decfloat: 'string', dateTime: 'string' };

/** Zeilen in die Ablage, jede zuerst mit jeder zu kurzen Länge (muss NEED_MORE ohne Wirkung werfen). */
function fill(store: RowStore<unknown>, truncate: boolean): void {
  for (let row = 0; row < COUNT; row++) {
    const start = row === 0 ? 0 : ends[row - 1];
    if (truncate) for (let end = start; end < ends[row]; end++) expect(() => store.add(new XdrReader(data, start, end))).toThrow(NEED_MORE);
    const r = new XdrReader(data, start, ends[row]);
    store.add(r);
    expect(r.pos).toBe(ends[row]);
  }
  expect(store.count).toBe(COUNT);
}

function expected(values: ValueOptions, charset: Charset): unknown[][] {
  return decodeAll(createDecoder({ columns, values, charset, shape: 'array' }), data) as unknown[][];
}

function view(values: ValueOptions, charset: Charset, store = new RawStore(columns)): RowView {
  if (store.count === 0) fill(store, false);
  const v = new RowView(
    names.map((name) => ({ name })),
    columns,
    values,
    charset,
  );
  v.load(store.take());
  return v;
}

/** Gleich bis auf Rundung im letzten Bit (NUMERIC über 2^53 wird auf verschiedenen Wegen gerundet). */
function near(actual: number, want: number): boolean {
  return Object.is(actual, want) || Math.abs(actual - want) <= Math.abs(want) * 2 ** -50;
}

describe('RowView über rohe Zeilen', () => {
  it('RawStore übernimmt nur vollständige Zeilen', () => {
    const store = new RawStore(columns);
    fill(store, true);
    const batch = store.take();
    expect(batch.rows).toBe(COUNT);
    expect(store.count).toBe(0);
  });

  it('übernimmt die Zeilen, bevor der Empfangspuffer weiterverwendet wird (BatchParser, Daten in Stücken)', () => {
    // op_fetch_response je Zeile, am Ende Status 100 ohne Nachricht
    const frames: Buffer[] = [];
    const head = (status: number, messages: number) => {
      const h = Buffer.alloc(12);
      h.writeInt32BE(Op.fetchResponse, 0);
      h.writeInt32BE(status, 4);
      h.writeInt32BE(messages, 8);
      return h;
    };
    for (let row = 0; row < COUNT; row++) frames.push(head(0, 1), data.subarray(row === 0 ? 0 : ends[row - 1], ends[row]));
    frames.push(head(100, 0));
    const wire = Buffer.concat(frames);
    const want = expected(DEFAULTS, UTF8);
    for (const chunk of [1, 7, 100, 999, wire.length]) {
      const store = new RawStore(columns);
      let ended = false;
      const parser = new BatchParser(store, { onRow: () => {}, onEnd: () => (ended = true), onError: () => {} });
      // Empfangspuffer wie in socket.ts: Unverarbeitetes nach vorn, danach wird der Rest überschrieben
      const recv = Buffer.alloc(wire.length);
      let filled = 0;
      let sent = 0;
      while (!ended) {
        const n = Math.min(chunk, wire.length - sent);
        wire.copy(recv, filled, sent, sent + n);
        sent += n;
        filled += n;
        const r = new XdrReader(recv, 0, filled);
        try {
          parser.parse(r);
          r.mark = r.pos;
        } catch (e) {
          if (e !== NEED_MORE) throw e;
        }
        recv.copy(recv, 0, r.mark, filled);
        filled -= r.mark;
        recv.fill(0xee, filled);
      }
      const v = new RowView(
        names.map((name) => ({ name })),
        columns,
        DEFAULTS,
        UTF8,
      );
      v.load(store.take());
      for (let row = 0; row < COUNT; row++) {
        expect(v.next()).toBe(true);
        expect(v.toArray(), `Stückgröße ${chunk}, Zeile ${row}`).toEqual(want[row]);
      }
    }
  });

  it('getValue/toArray liefern dieselben Werte wie der Zeilendecoder (alle Optionen, beide Zeichensätze)', () => {
    for (const charset of [UTF8, LATIN1]) {
      const store = new RawStore(columns);
      fill(store, false);
      const batch = store.take();
      for (const values of allOptions()) {
        const want = expected(values, charset);
        const v = new RowView(
          names.map((name) => ({ name })),
          columns,
          values,
          charset,
        );
        v.load(batch);
        for (let row = 0; row < COUNT; row++) {
          expect(v.next()).toBe(true);
          expect(v.toArray()).toEqual(want[row]);
        }
        expect(v.next()).toBe(false);
      }
    }
  });

  it('typisierte Getter je Typ, NULL und unpassende Typen werfen', () => {
    const v = view(DEFAULTS, UTF8);
    const def = expected(DEFAULTS, UTF8);
    const text = expected(TEXT, UTF8);
    let checked = 0;
    for (let row = 0; row < COUNT; row++) {
      v.next();
      CASES.forEach(({ column: c }, i) => {
        const nul = def[row][i] === null;
        expect(v.isNull(i)).toBe(nul);
        if (nul) {
          expect(v.getValue(i)).toBeNull();
          expect(() => v.getNumber(i)).toThrow(/NULL/);
          return;
        }
        const s = text[row][i];
        const integer = c.type === SqlType.short || c.type === SqlType.long || c.type === SqlType.int64 || c.type === SqlType.int128;
        if (integer) {
          // SMALLINT/INTEGER ohne Skala kommen auch in Textform als Zahl
          const exact = Number.isInteger(s) || (typeof s === 'string' && /^-?\d+$/.test(s));
          expect(near(v.getNumber(i), Number(s)), `${row}/${i}`).toBe(true);
          if (exact) expect(v.getBigInt(i)).toBe(BigInt(s as string | number));
          else expect(() => v.getBigInt(i)).toThrow(TypeError);
          expect(() => v.getBoolean(i)).toThrow(TypeError);
        } else if (c.type === SqlType.double || c.type === SqlType.float) {
          expect(Object.is(v.getNumber(i), def[row][i])).toBe(true);
        } else if (c.type === SqlType.dec16 || c.type === SqlType.dec34) {
          expect(Object.is(v.getNumber(i), Number(s))).toBe(true);
          expect(v.getString(i)).toBe(s);
        } else if (c.type === SqlType.boolean) {
          expect(v.getBoolean(i)).toBe(def[row][i]);
          expect(v.getString(i)).toBe(String(def[row][i]));
        } else if (c.type === SqlType.varying || c.type === SqlType.text) {
          if (c.charset === 1) {
            expect(v.getValue(i)).toEqual(def[row][i]);
            expect(() => v.getString(i)).toThrow(TypeError);
          } else {
            expect(v.getString(i)).toBe(def[row][i]);
          }
          expect(() => v.getNumber(i)).toThrow(TypeError);
        } else if (c.type === SqlType.date || c.type === SqlType.timestamp) {
          expect(v.getDate(i)).toEqual(def[row][i]);
          expect(v.getString(i)).toBe(s);
        } else if (c.type === SqlType.time) {
          expect(v.getString(i)).toBe(s);
          expect(() => v.getDate(i)).toThrow(TypeError);
        } else if (c.type === SqlType.timestampTz || c.type === SqlType.timestampTzEx) {
          expect(v.getDate(i)).toEqual((def[row][i] as { utc: Date }).utc);
        } else if (c.type === SqlType.blob) {
          expect(v.getValue(i)).toBeInstanceOf(BlobId);
        }
        checked++;
      });
    }
    expect(checked).toBeGreaterThan(COUNT * CASES.length * 0.7);
  });

  it('Spaltenindex und Zeilenposition werden geprüft', () => {
    const store = new RawStore(columns);
    fill(store, false);
    const v = new RowView(
      names.map((name) => ({ name })),
      columns,
      DEFAULTS,
      UTF8,
    );
    v.load(store.take());
    expect(() => v.isNull(0)).toThrow(/aktuelle Zeile/);
    v.next();
    expect(() => v.getValue(columns.length)).toThrow(RangeError);
    expect(() => v.getValue(-1)).toThrow(RangeError);
    expect(v.indexOf('C3')).toBe(3);
    expect(v.toObject()).toEqual(Object.fromEntries(names.map((n, i) => [n, v.getValue(i)])));
  });
});

describe('Spaltenmodus', () => {
  /** Wert des Vektors in der Form, die der Zeilendecoder mit `ref` liefert. */
  function check(vector: ColumnVector, i: number, values: ValueOptions, charset: Charset): void {
    const c = columns[i];
    const plain = c.scale === 0 && c.subType === 0;
    const want = (o: ValueOptions) => expected(o, charset).map((r) => r[i]);
    let ref: unknown[];
    switch (vector.type) {
      case 'int32':
        expect(c.type === SqlType.short || c.type === SqlType.long).toBe(true);
        ref = want(values);
        break;
      case 'int64':
        expect(c.type === SqlType.int64 && plain).toBe(true);
        ref = want({ ...values, bigint: 'bigint' });
        break;
      case 'float64':
        ref = want({ ...values, numeric: 'number' });
        break;
      case 'boolean':
        ref = want(values);
        break;
      case 'date':
      case 'timestamp':
        ref = want({ ...values, dateTime: 'epoch' });
        expect(Array.from({ length: COUNT }, (_, r) => (vector as EpochVector).getDate(r))).toEqual(want({ ...values, dateTime: 'date' }));
        break;
      default:
        ref = want(values);
    }
    expect(vector.length).toBe(COUNT);
    for (let r = 0; r < COUNT; r++) {
      expect(vector.isNull(r)).toBe(ref[r] === null);
      expect(vector.get(r), `Spalte ${i} Zeile ${r}`).toEqual(ref[r]);
    }
  }

  it('liefert je Typ den passenden Vektor mit denselben Werten wie der Zeilendecoder', () => {
    for (const charset of [UTF8, LATIN1]) {
      for (const values of [DEFAULTS, { ...TEXT, decfloat: 'object' } as ValueOptions]) {
        const store = new ColumnStore(columns, values, charset);
        fill(store, charset === UTF8 && values === DEFAULTS);
        const { rowCount, vectors } = store.take();
        expect(rowCount).toBe(COUNT);
        expect(vectors.map((v) => v.type)).toEqual(
          columns.map((c) => {
            const plain = c.scale === 0 && c.subType === 0;
            switch (c.type) {
              case SqlType.short:
              case SqlType.long:
                return plain ? 'int32' : values.numeric === 'number' ? 'float64' : 'value';
              case SqlType.int64:
                return plain ? 'int64' : values.numeric === 'number' ? 'float64' : 'value';
              case SqlType.double:
              case SqlType.float:
                return 'float64';
              case SqlType.boolean:
                return 'boolean';
              case SqlType.date:
                return 'date';
              case SqlType.timestamp:
                return 'timestamp';
              case SqlType.varying:
              case SqlType.text:
                return c.charset === 1 ? 'value' : 'string';
              default:
                return 'value';
            }
          }),
        );
        vectors.forEach((v, i) => {
          check(v, i, values, charset);
        });
      }
    }
  });

  it('ohne NULLs fehlt die NULL-Maske; viele Zeilen (Wachstum der Puffer)', () => {
    const store = new ColumnStore(columns, DEFAULTS, UTF8);
    const want = expected(DEFAULTS, UTF8);
    // jede Zeile 50-mal: über die Anfangsgröße (1024 Zeilen) hinaus
    for (let k = 0; k < 50; k++) {
      for (let row = 0; row < COUNT; row++) store.add(new XdrReader(data, row === 0 ? 0 : ends[row - 1], ends[row]));
    }
    const { rowCount, vectors } = store.take();
    expect(rowCount).toBe(COUNT * 50);
    for (const r of [0, 1, COUNT - 1, COUNT * 25 + 7, COUNT * 50 - 1]) {
      expect(vectors.map((v) => (v.type === 'date' || v.type === 'timestamp' ? v.getDate(r) : v.get(r)))).toEqual(
        want[r % COUNT].map((x, i) => (vectors[i].type === 'int64' && typeof x === 'number' ? BigInt(x) : x)),
      );
    }

    const single = new ColumnStore(columns.slice(0, 2), DEFAULTS, UTF8);
    const w = Buffer.from([0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0, 9]);
    single.add(new XdrReader(w));
    const one = single.take();
    expect(one.vectors.map((v) => v.nulls)).toEqual([undefined, undefined]);
    expect(one.vectors.map((v) => v.get(0))).toEqual([7, 9]);
  });
});
