import { describe, expect, it } from 'vitest';
import { writeBatchMessages } from '../../src/wire/ops/batch.ts';
import { Op } from '../../src/wire/protocol.ts';
import { XdrReader } from '../../src/wire/xdr-reader.ts';
import { XdrWriter } from '../../src/wire/xdr-writer.ts';

/** Pakete aus dem Puffer lesen: je Paket Anweisung und die Nachrichtennummern (Nachricht = Nummer + 996 Füllbytes). */
function parse(buffer: Buffer): { statement: number; messages: number[] }[] {
  const r = new XdrReader(buffer);
  const packets: { statement: number; messages: number[] }[] = [];
  while (r.remaining > 0) {
    expect(r.int32()).toBe(Op.batchMsg);
    const statement = r.int32();
    const count = r.uint32();
    const messages: number[] = [];
    for (let i = 0; i < count; i++) {
      messages.push(r.int32());
      r.fixed(996);
    }
    packets.push({ statement, messages });
  }
  return packets;
}

const message = (w: XdrWriter, i: number) => w.int32(i).fixed(Buffer.alloc(996));

describe('writeBatchMessages', () => {
  it('teilt in Pakete von etwa der Richtgröße; jede Nachricht genau einmal, in Reihenfolge', () => {
    const w = new XdrWriter();
    const packets = writeBatchMessages(w, 7, 23, message, 4096);
    const parsed = parse(w.finish());
    // 1000 Byte je Nachricht: ein Paket ist voll, sobald es 4096 Byte erreicht, also nach 5 Nachrichten
    expect(packets).toBe(5);
    expect(parsed.map((p) => p.messages.length)).toEqual([5, 5, 5, 5, 3]);
    expect(parsed.every((p) => p.statement === 7)).toBe(true);
    expect(parsed.flatMap((p) => p.messages)).toEqual(Array.from({ length: 23 }, (_, i) => i));
  });

  it('eine Nachricht über der Richtgröße bildet ein eigenes Paket', () => {
    const w = new XdrWriter();
    expect(writeBatchMessages(w, 1, 3, message, 100)).toBe(3);
    expect(parse(w.finish()).map((p) => p.messages)).toEqual([[0], [1], [2]]);
  });

  it('alles in einem Paket, wenn es unter der Richtgröße bleibt', () => {
    const w = new XdrWriter();
    expect(writeBatchMessages(w, 1, 4, message, 1 << 20)).toBe(1);
    expect(parse(w.finish()).map((p) => p.messages.length)).toEqual([4]);
  });
});

describe('XdrWriter.patchUint32', () => {
  it('überschreibt ein geschriebenes Langwort und prüft die Grenzen', () => {
    const w = new XdrWriter();
    w.int32(1).uint32(0).int32(3);
    w.patchUint32(4, 0xdeadbeef);
    expect(w.finish().toString('hex')).toBe('00000001deadbeef00000003');
    expect(() => w.patchUint32(10, 1)).toThrow(RangeError);
  });
});
