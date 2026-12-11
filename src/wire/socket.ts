// TCP-Verbindung zum Server mit Paket-Dekodierung ohne Längenpräfix.
//
// Empfangene Daten landen in einem wiederverwendeten Puffer. Wartende Empfänger (Parser) werden der Reihe
// nach bedient: Ein Parser liest ab der aktuellen Position; wirft er NEED_MORE, bleibt alles liegen, bis mehr
// Daten kommen. Kein Buffer.concat je Paket.

import { connect as netConnect, type Socket } from 'node:net';
import { NEED_MORE, XdrReader } from './xdr-reader.ts';

export type Parser<T> = (r: XdrReader) => T;

interface Waiter {
  parse: Parser<unknown>;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export class ConnectionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ConnectionError';
  }
}

export interface SocketOptions {
  host: string;
  port: number;
  /** Zeit für den TCP-Verbindungsaufbau in ms; 0 = ohne Grenze. */
  connectTimeout?: number;
}

export class WireSocket {
  private buf: Buffer;
  private head = 0;
  private tail = 0;
  private readonly reader = new XdrReader();
  private readonly waiters: Waiter[] = [];
  private failure: Error | undefined;

  private readonly socket: Socket;

  private constructor(socket: Socket) {
    this.socket = socket;
    this.buf = Buffer.allocUnsafe(64 * 1024);
    socket.setNoDelay(true);
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('error', (err) => this.fail(new ConnectionError(`Verbindungsfehler: ${err.message}`, { cause: err })));
    socket.on('close', () => this.fail(new ConnectionError('Verbindung vom Server geschlossen')));
  }

  static connect(options: SocketOptions): Promise<WireSocket> {
    return new Promise((resolve, reject) => {
      const socket = netConnect({ host: options.host, port: options.port });
      let timer: NodeJS.Timeout | undefined;
      const onError = (err: Error) => {
        clearTimeout(timer);
        socket.destroy();
        reject(new ConnectionError(`Verbindung zu ${options.host}:${options.port} fehlgeschlagen: ${err.message}`, { cause: err }));
      };
      socket.once('error', onError);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.off('error', onError);
        resolve(new WireSocket(socket));
      });
      if (options.connectTimeout) {
        timer = setTimeout(() => onError(new Error(`Zeitüberschreitung nach ${options.connectTimeout} ms`)), options.connectTimeout);
      }
    });
  }

  get closed(): boolean {
    return this.failure !== undefined;
  }

  /** Daten senden. Der Puffer darf danach nicht mehr verändert werden (Node hält ihn ggf. bis zum Abschluss). */
  send(data: Uint8Array): void {
    if (this.failure) throw this.failure;
    this.socket.write(data);
  }

  /** Nächstes Paket mit `parse` lesen, sobald genügend Daten da sind. */
  receive<T>(parse: Parser<T>): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<T>((resolve, reject) => {
      this.waiters.push({ parse, resolve: resolve as (v: unknown) => void, reject });
      if (this.waiters.length === 1 && this.tail > this.head) this.drain();
    });
  }

  /** Letzte Daten senden und die Verbindung geordnet beenden (socket.end). */
  end(data?: Uint8Array): void {
    if (this.failure) return;
    this.fail(new ConnectionError('Verbindung geschlossen'));
    if (data) this.socket.end(data);
    else this.socket.end();
  }

  /** Verbindung schließen; wartende Empfänger erhalten einen Fehler. */
  close(): void {
    this.fail(new ConnectionError('Verbindung geschlossen'));
    this.socket.destroy();
  }

  private onData(chunk: Buffer): void {
    const free = this.buf.length - this.tail;
    if (chunk.length > free) {
      const used = this.tail - this.head;
      if (used + chunk.length <= this.buf.length) {
        this.buf.copy(this.buf, 0, this.head, this.tail);
      } else {
        let size = this.buf.length * 2;
        while (size < used + chunk.length) size *= 2;
        const next = Buffer.allocUnsafe(size);
        this.buf.copy(next, 0, this.head, this.tail);
        this.buf = next;
      }
      this.head = 0;
      this.tail = used;
    }
    chunk.copy(this.buf, this.tail);
    this.tail += chunk.length;
    this.drain();
  }

  private drain(): void {
    while (this.waiters.length && this.tail > this.head) {
      const w = this.waiters[0];
      this.reader.reset(this.buf, this.head, this.tail);
      let value: unknown;
      try {
        value = w.parse(this.reader);
      } catch (e) {
        if (e === NEED_MORE) {
          // Bereits verarbeitete Pakete freigeben (XdrReader.mark); der Parser setzt beim nächsten Aufruf fort.
          this.head = this.reader.mark;
          if (this.head === this.tail) this.head = this.tail = 0;
          return;
        }
        // Paket nicht lesbar: der Datenstrom ist nicht mehr synchron, Verbindung aufgeben.
        this.waiters.shift();
        w.reject(e as Error);
        this.close();
        return;
      }
      this.head = this.reader.pos;
      if (this.head === this.tail) this.head = this.tail = 0;
      this.waiters.shift();
      w.resolve(value);
    }
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const w of this.waiters.splice(0)) w.reject(error);
  }
}
