// WireSocket: Pakete ohne Längenpräfix, die in beliebigen Stücken ankommen.

import { randomBytes } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { constants, createDeflate, createInflate, type Deflate, type Inflate } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { Arc4 } from '../../src/crypt/arc4.ts';
import { ConnectionError, WireSocket } from '../../src/wire/socket.ts';
import { NEED_MORE, XdrReader } from '../../src/wire/xdr-reader.ts';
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

/**
 * Gegenstelle wie der Firebird-Server (inet.cpp, remote.cpp): senden = komprimieren, dann verschlüsseln;
 * empfangen = entschlüsseln, dann entpacken. Umschalten an denselben Stellen wie server.cpp.
 */
class FakeServer {
  private inflate: Inflate | undefined;
  private deflate: Deflate | undefined;
  private encrypt: Arc4 | undefined;
  private decrypt: Arc4 | undefined;
  private data = Buffer.alloc(0);
  private wake: (() => void) | undefined;
  private readonly reader = new XdrReader();
  private readonly socket: Socket;

  constructor(socket: Socket) {
    this.socket = socket;
    socket.on('data', (chunk: Buffer) => {
      this.decrypt?.transform(chunk);
      if (this.inflate) this.inflate.write(chunk);
      else this.plain(chunk);
    });
  }

  startCompression(): void {
    this.deflate = createDeflate({ flush: constants.Z_SYNC_FLUSH });
    this.inflate = createInflate({ flush: constants.Z_SYNC_FLUSH });
    this.deflate.on('data', (out: Buffer) => this.raw(out));
    this.inflate.on('data', (out: Buffer) => this.plain(out));
  }

  /** server.cpp: start_crypt, beide Richtungen auf einmal, vor der Antwort auf op_crypt. */
  startCrypt(key: Buffer): void {
    this.encrypt = new Arc4(key);
    this.decrypt = new Arc4(key);
  }

  send(data: Buffer): void {
    if (this.deflate) this.deflate.write(data);
    else this.raw(data);
  }

  async read(): Promise<{ n: number; text: string }> {
    for (;;) {
      this.reader.reset(this.data, 0, this.data.length);
      try {
        const value = parse(this.reader);
        this.data = this.data.subarray(this.reader.pos);
        return value;
      } catch (e) {
        if (e !== NEED_MORE) throw e;
      }
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  private raw(data: Buffer): void {
    const out = Buffer.from(data);
    this.encrypt?.transform(out);
    this.socket.write(out);
  }

  private plain(chunk: Buffer): void {
    this.data = Buffer.concat([this.data, chunk]);
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
}

describe('WireSocket mit Kompression und Verschlüsselung', () => {
  it('schaltet an denselben Stellen um wie der Server', async () => {
    const key = randomBytes(20);
    const big = 'x'.repeat(200_000);
    const log: string[] = [];
    const port = await serve(async (s) => {
      const peer = new FakeServer(s);
      // op_connect / op_accept mit pflag_compress: Antwort noch unkomprimiert, danach beide Richtungen komprimiert
      log.push((await peer.read()).text);
      peer.send(packet(1, 'accept'));
      peer.startCompression();
      log.push((await peer.read()).text);
      peer.send(packet(2, big));
      // op_crypt kommt komprimiert, aber unverschlüsselt; die Antwort geht schon verschlüsselt hinaus
      log.push((await peer.read()).text);
      peer.startCrypt(key);
      peer.send(packet(3, 'crypt ok'));
      log.push((await peer.read()).text);
      peer.send(packet(4, big));
    });
    const ws = await WireSocket.connect({ host: '127.0.0.1', port });
    ws.send(packet(1, 'connect'));
    expect(await ws.receive(parse)).toEqual({ n: 1, text: 'accept' });
    ws.startCompression();
    expect(ws.compressed).toBe(true);
    ws.send(packet(2, 'komprimiert'));
    expect((await ws.receive(parse)).text).toBe(big);
    ws.send(packet(3, 'op_crypt'));
    ws.startDecryption(new Arc4(key));
    expect(await ws.receive(parse)).toEqual({ n: 3, text: 'crypt ok' });
    ws.startEncryption(new Arc4(key));
    ws.send(packet(4, 'geheim'));
    expect((await ws.receive(parse)).text).toBe(big);
    expect(log).toEqual(['connect', 'komprimiert', 'op_crypt', 'geheim']);
    ws.close();
  });

  it('beendet die Verbindung, wenn der Datenstrom nicht entpackt werden kann', async () => {
    const port = await serve((s) => s.write(Buffer.from('kein zlib-Strom')));
    const ws = await WireSocket.connect({ host: '127.0.0.1', port });
    ws.startCompression();
    await expect(ws.receive(parse)).rejects.toThrow(/Kompression gestört/);
    expect(ws.closed).toBe(true);
  });

  it('end() schickt das letzte Paket komprimiert und verschlüsselt', async () => {
    const key = randomBytes(20);
    let last: Promise<{ n: number; text: string }> | undefined;
    const closed = new Promise<void>((resolve) => {
      serve((s) => {
        const peer = new FakeServer(s);
        peer.startCompression();
        peer.startCrypt(key);
        last = peer.read();
        s.on('end', () => resolve());
      }).then((port) => {
        WireSocket.connect({ host: '127.0.0.1', port }).then((ws) => {
          ws.startCompression();
          ws.startDecryption(new Arc4(key));
          ws.startEncryption(new Arc4(key));
          ws.end(packet(9, 'tschüss'));
        });
      });
    });
    await closed;
    expect(await last).toEqual({ n: 9, text: 'tschüss' });
  });
});
