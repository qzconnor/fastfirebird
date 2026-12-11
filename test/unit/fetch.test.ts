import { describe, expect, it } from 'vitest';
import { FirebirdError } from '../../src/errors.ts';
import { charsetById } from '../../src/types/charsets.ts';
import { createDecoder } from '../../src/wire/decoder.ts';
import type { ColumnDescriptor } from '../../src/wire/describe.ts';
import { ArrayStore, BatchParser, type FetchChannel, RowFetcher } from '../../src/wire/fetch.ts';
import { DEFAULT_VALUE_OPTIONS } from '../../src/wire/message.ts';
import { Op, SqlType } from '../../src/wire/protocol.ts';
import type { Parser } from '../../src/wire/socket.ts';
import { NEED_MORE, XdrReader } from '../../src/wire/xdr-reader.ts';
import { XdrWriter } from '../../src/wire/xdr-writer.ts';

const INT: ColumnDescriptor = {
  type: SqlType.long,
  nullable: false,
  subType: 0,
  scale: 0,
  length: 4,
  charset: 0,
  field: 'N',
  relation: '',
  owner: '',
  alias: '',
};
const decode = createDecoder({ columns: [INT], values: DEFAULT_VALUE_OPTIONS, charset: charsetById(4), shape: 'array' });

/** Antwort auf op_fetch: Zeilen `from` bis `to` (einschließlich), dann Blockende mit `status`. */
function batch(from: number, to: number, status: number): Buffer {
  const w = new XdrWriter();
  for (let i = from; i <= to; i++)
    w.int32(Op.fetchResponse)
      .int32(0)
      .int32(1)
      .fixed(Buffer.from([0]))
      .int32(i);
  w.int32(Op.fetchResponse).int32(status).int32(0);
  return w.toBuffer();
}

/** op_response mit Fehler isc_req_sync (335544364). */
function reqSync(): Buffer {
  const w = new XdrWriter();
  w.int32(Op.response).int32(0).int64(0n).opaque(Buffer.alloc(0));
  w.int32(1).int32(335544364).int32(0); // isc_arg_gds, req_sync, isc_arg_end
  return w.toBuffer();
}

/** Kanal, der gesendete op_fetch nur aufzeichnet; der Test liefert die Antworten. */
class FakeChannel implements FetchChannel {
  readonly sent: Parser<void>[] = [];
  sendFetch(_s: number, _b: Uint8Array, _c: number, parse: Parser<void>): Promise<void> {
    this.sent.push(parse);
    return Promise.resolve();
  }
}

/** Daten ab `from` bis `upTo` lesen lassen; liefert, wie weit verarbeitet wurde (Marke bei fehlenden Daten). */
function feed(parse: Parser<void>, data: Buffer, upTo = data.length, from = 0): number {
  const r = new XdrReader(data, from, upTo);
  try {
    parse(r);
    return r.pos;
  } catch (e) {
    if (e !== NEED_MORE) throw e;
    return r.mark;
  }
}

describe('Fetch-Antworten', () => {
  it('liest Zeilen fortlaufend weiter, wenn Daten in Stücken kommen (XdrReader.mark)', () => {
    const rows: unknown[] = [];
    const store = new ArrayStore(decode);
    const sink = { onRow: () => rows.push(...store.take()), onEnd: () => rows.push('ende'), onError: () => {} };
    const parser = new BatchParser(store, sink);
    const all = batch(1, 3, 100);
    // zweieinhalb Zeilen vorhanden
    const mark = feed(parser.parse, all, 20 * 2 + 10);
    expect(mark).toBe(40);
    expect(rows).toEqual([[1], [2]]);
    parser.parse(new XdrReader(all, mark, all.length));
    expect(rows).toEqual([[1], [2], [3], 'ende']);
  });

  it('fordert ab halbem Block vor, höchstens zwei op_fetch, und verwirft isc_req_sync nach dem Ende', async () => {
    const ch = new FakeChannel();
    const f = new RowFetcher(ch, 1, Buffer.alloc(0), new ArrayStore(decode), { fetchSize: 4, maxBuffered: Number.POSITIVE_INFINITY });
    f.start();
    expect(ch.sent.length).toBe(1);
    const b1 = batch(1, 4, 0);
    // eine Zeile: noch nichts vorausfordern
    let mark = feed(ch.sent[0], b1, 30);
    expect(mark).toBe(20);
    expect(ch.sent.length).toBe(1);
    // halber Block (2 Zeilen): zweiter op_fetch
    mark = feed(ch.sent[0], b1, 50, mark);
    expect(mark).toBe(40);
    expect(ch.sent.length).toBe(2);
    // Rest des ersten Blocks: kein dritter, solange der zweite nicht halb da ist
    feed(ch.sent[0], b1, b1.length, mark);
    expect(ch.sent.length).toBe(2);
    // zweiter Block mit 3 Zeilen und Ende; der vorausgeschickte dritte kommt erst ab halbem Block
    feed(ch.sent[1], batch(5, 7, 100));
    expect(ch.sent.length).toBe(3);
    // Antwort auf den überzähligen op_fetch: Fehler, wird verworfen
    feed(ch.sent[2], reqSync());
    expect(f.error).toBeUndefined();
    expect(await f.all()).toEqual([[1], [2], [3], [4], [5], [6], [7]]);
  });

  it('fordert bei breiten Zeilen ab 32 KB im Block vor, auch vor dem halben Block', () => {
    const TEXT: ColumnDescriptor = { ...INT, type: SqlType.varying, length: 32765, charset: 4 };
    const wide = createDecoder({ columns: [TEXT], values: DEFAULT_VALUE_OPTIONS, charset: charsetById(4), shape: 'array' });
    const ch = new FakeChannel();
    const f = new RowFetcher(ch, 1, Buffer.alloc(0), new ArrayStore(wide), { fetchSize: 400, maxBuffered: Number.POSITIVE_INFINITY });
    f.start();
    const w = new XdrWriter();
    const row = Buffer.alloc(10000, 0x61);
    for (let i = 0; i < 4; i++)
      w.int32(Op.fetchResponse)
        .int32(0)
        .int32(1)
        .fixed(Buffer.from([0]))
        .opaque(row);
    const data = w.toBuffer();
    // drei Zeilen (~30 KB): noch nicht
    let mark = feed(ch.sent[0], data, 3 * (12 + 4 + 4 + 10000) + 1);
    expect(ch.sent.length).toBe(1);
    // vierte Zeile: über 32 KB
    mark = feed(ch.sent[0], data, data.length, mark);
    expect(ch.sent.length).toBe(2);
  });

  it('meldet Fehler mitten im Ergebnis, nach den bis dahin gelesenen Zeilen', async () => {
    const ch = new FakeChannel();
    const f = new RowFetcher(ch, 1, Buffer.alloc(0), new ArrayStore(decode), { fetchSize: 10, maxBuffered: 100 });
    f.start();
    feed(ch.sent[0], batch(1, 3, 0));
    expect(await f.take()).toEqual([[1], [2], [3]]);
    expect(ch.sent.length).toBe(2);
    feed(ch.sent[1], reqSync());
    await expect(f.take()).rejects.toBeInstanceOf(FirebirdError);
  });

  it('fordert nichts nach, solange zu viele Zeilen ungelesen sind', async () => {
    const ch = new FakeChannel();
    const f = new RowFetcher(ch, 1, Buffer.alloc(0), new ArrayStore(decode), { fetchSize: 4, maxBuffered: 4 });
    f.start();
    // halber Block: zweiter op_fetch (noch 2 < 4 ungelesen)
    feed(ch.sent[0], batch(1, 4, 0));
    expect(ch.sent.length).toBe(2);
    feed(ch.sent[1], batch(5, 8, 0));
    // 8 ungelesen ≥ 4: kein weiterer
    expect(ch.sent.length).toBe(2);
    expect((await f.take())?.length).toBe(8);
    expect(ch.sent.length).toBe(3);
    feed(ch.sent[2], batch(9, 9, 100));
    expect(await f.take()).toEqual([[9]]);
    expect(await f.take()).toBeUndefined();
  });
});
