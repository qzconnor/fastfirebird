// WireSocket: Pakete ohne Längenpräfix, die in beliebigen Stücken ankommen.

import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionError, WireSocket } from '../../src/wire/socket.ts';
import type { XdrReader } from '../../src/wire/xdr-reader.ts';
import { XdrWriter } from '../../src/wire/xdr-writer.ts';

let server: Server | undefined;

async function serve(onConnect: (s: Socket) => void): Promise<number> {
  server = createServer(onConnect);
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('kein Port');
  return address.port;
}

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

/** Paket: Zahl + Byte-Kette. */
const packet = (n: number, text: string) => new XdrWriter().int32(n).string(text).toBuffer();
const parse = (r: XdrReader) => ({ n: r.int32(), text: r.string() });

describe('WireSocket', () => {
  it('setzt byteweise ankommende Pakete zusammen', async () => {
    const data = Buffer.concat([packet(1, 'eins'), packet(2, 'x'.repeat(100_000))]);
    const port = await serve(async (s) => {
      // erste 64 Bytes einzeln, den Rest in großen Stücken
      for (let i = 0; i < 64; i++) {
        s.write(data.subarray(i, i + 1));
        await new Promise((r) => setTimeout(r, 1));
      }
      s.write(data.subarray(64));
    });
    const ws = await WireSocket.connect({ host: '127.0.0.1', port });
    expect(await ws.receive(parse)).toEqual({ n: 1, text: 'eins' });
    const second = await ws.receive(parse);
    expect(second.n).toBe(2);
    expect(second.text.length).toBe(100_000);
    ws.close();
  });

  it('bedient mehrere wartende Empfänger aus einem Stück', async () => {
    const port = await serve((s) => s.write(Buffer.concat([packet(1, 'a'), packet(2, 'b'), packet(3, 'c')])));
    const ws = await WireSocket.connect({ host: '127.0.0.1', port });
    const all = await Promise.all([ws.receive(parse), ws.receive(parse), ws.receive(parse)]);
    expect(all.map((p) => p.n)).toEqual([1, 2, 3]);
    ws.close();
  });

  it('weist Wartende ab, wenn der Server die Verbindung schließt', async () => {
    const port = await serve((s) => s.end(Buffer.from([0, 0])));
    const ws = await WireSocket.connect({ host: '127.0.0.1', port });
    await expect(ws.receive(parse)).rejects.toBeInstanceOf(ConnectionError);
    expect(ws.closed).toBe(true);
  });

  it('meldet einen Parserfehler und schließt die Verbindung', async () => {
    const port = await serve((s) => s.write(packet(1, 'a')));
    const ws = await WireSocket.connect({ host: '127.0.0.1', port });
    await expect(
      ws.receive(() => {
        throw new Error('kaputt');
      }),
    ).rejects.toThrow('kaputt');
    expect(ws.closed).toBe(true);
  });
});
