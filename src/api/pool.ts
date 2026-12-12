// Verbindungspool: höchstens `max` Verbindungen, Anfragen der Reihe nach bedient, Leerlauf nach idleTimeout beendet.

import { type Attachment, type ConnectOptions, connect, type QueryOptions } from './attachment.ts';
import type { BatchOptions, BatchResult } from './batch.ts';
import type { QueryResult } from './statement.ts';
import type { Transaction } from './transaction.ts';

export interface PoolOptions extends ConnectOptions {
  /** Höchstzahl der Verbindungen; Standard 10. */
  max?: number;
  /** Verbindungen, die auch im Leerlauf offen bleiben; Standard 0. */
  min?: number;
  /** Ungenutzte Verbindungen über `min` werden nach dieser Zeit (ms) getrennt; Standard 30 000, 0 = nie. */
  idleTimeout?: number;
  /** Höchste Wartezeit (ms) auf eine freie Verbindung, danach Fehler; Standard 0 = unbegrenzt. */
  acquireTimeout?: number;
}

interface Idle {
  attachment: Attachment;
  since: number;
}

interface Waiter {
  resolve(att: Attachment): void;
  reject(e: unknown): void;
  timer?: NodeJS.Timeout;
}

/**
 * Verbindungspool. `withConnection(fn)` leiht eine Verbindung für die Dauer von `fn`; `query`, `executeBatch` und
 * `transaction` sind Abkürzungen dafür. Bei der Rückgabe werden offene Transaktionen zurückgerollt; getrennte oder
 * gestörte Verbindungen werden verworfen.
 */
export class Pool {
  private readonly options: ConnectOptions;
  private readonly max: number;
  private readonly min: number;
  private readonly idleTimeout: number;
  private readonly acquireTimeout: number;
  private readonly idle: Idle[] = [];
  private readonly waiters: Waiter[] = [];
  /** Verbindungen insgesamt (verliehen, frei und im Aufbau). */
  private total = 0;
  private closing: Promise<void> | undefined;
  private sweeper: NodeJS.Timeout | undefined;

  constructor(options: PoolOptions) {
    const { max = 10, min = 0, idleTimeout = 30_000, acquireTimeout = 0, ...connectOptions } = options;
    if (!Number.isInteger(max) || max < 1) throw new RangeError('Pool: max muss eine ganze Zahl ≥ 1 sein');
    this.options = connectOptions;
    this.max = max;
    this.min = Math.min(Math.max(0, min), max);
    this.idleTimeout = idleTimeout;
    this.acquireTimeout = acquireTimeout;
  }

  /** Verbindungen insgesamt, frei und wartende Anfragen. */
  get stats(): { total: number; idle: number; waiting: number } {
    return { total: this.total, idle: this.idle.length, waiting: this.waiters.length };
  }

  /** Verbindung ausleihen; mit release() zurückgeben (oder withConnection benutzen). */
  async acquire(): Promise<Attachment> {
    if (this.closing) throw new Error('Pool ist geschlossen');
    for (;;) {
      const free = this.idle.pop();
      if (!free) break;
      if (!free.attachment.closed) return free.attachment;
      this.total--;
    }
    if (this.total < this.max) return this.open();
    return new Promise<Attachment>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject };
      if (this.acquireTimeout > 0) {
        waiter.timer = setTimeout(() => {
          const i = this.waiters.indexOf(waiter);
          if (i >= 0) this.waiters.splice(i, 1);
          reject(new Error(`Pool: keine freie Verbindung innerhalb von ${this.acquireTimeout} ms`));
        }, this.acquireTimeout);
      }
      this.waiters.push(waiter);
    });
  }

  /** Verbindung zurückgeben. Offene Transaktionen werden zurückgerollt. */
  async release(attachment: Attachment): Promise<void> {
    const usable = !this.closing && (await attachment.reset().catch(() => false));
    if (!usable) {
      this.total--;
      if (!attachment.closed) await attachment.detach().catch(() => attachment.destroy());
      // Platz frei: wartende Anfrage mit neuer Verbindung bedienen (ihre Wartezeit endet hier, sonst ginge die
      // Verbindung verloren, wenn sie während des Aufbaus abliefe)
      const waiter = this.waiters.shift();
      if (waiter) {
        if (waiter.timer) clearTimeout(waiter.timer);
        this.open().then(waiter.resolve, waiter.reject);
      }
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      this.handOver(waiter)(attachment);
      return;
    }
    this.idle.push({ attachment, since: Date.now() });
    this.scheduleSweep();
  }

  /** `fn` mit einer geliehenen Verbindung ausführen; die Verbindung geht danach zurück (auch bei Fehlern). */
  async withConnection<T>(fn: (attachment: Attachment) => Promise<T>): Promise<T> {
    const attachment = await this.acquire();
    try {
      return await fn(attachment);
    } finally {
      await this.release(attachment);
    }
  }

  /** Abfrage auf einer geliehenen Verbindung (siehe Attachment.query). */
  query<R = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
    options: Omit<QueryOptions, 'transaction'> = {},
  ): Promise<QueryResult<R>> {
    return this.withConnection((att) => att.query<R>(sql, params, options));
  }

  /** Batch auf einer geliehenen Verbindung (siehe Attachment.executeBatch). */
  executeBatch(sql: string, rows: readonly (readonly unknown[])[], options: BatchOptions = {}): Promise<BatchResult> {
    return this.withConnection((att) => att.executeBatch(sql, rows, options));
  }

  /**
   * `fn` in einer Transaktion auf einer geliehenen Verbindung: Festschreiben bei Erfolg, sonst Zurückrollen.
   */
  transaction<T>(
    fn: (attachment: Attachment, transaction: Transaction) => Promise<T>,
    options?: Parameters<Attachment['startTransaction']>[0],
  ): Promise<T> {
    return this.withConnection(async (att) => {
      const tx = await att.startTransaction(options);
      try {
        const result = await fn(att, tx);
        await tx.commit();
        return result;
      } catch (e) {
        if (tx.active) await tx.rollback().catch(() => {});
        throw e;
      }
    });
  }

  /** Pool schließen: wartende Anfragen scheitern, freie Verbindungen werden getrennt, verliehene bei Rückgabe. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      if (this.sweeper) clearTimeout(this.sweeper);
      for (const w of this.waiters.splice(0)) {
        if (w.timer) clearTimeout(w.timer);
        w.reject(new Error('Pool ist geschlossen'));
      }
      const idle = this.idle.splice(0);
      this.total -= idle.length;
      await Promise.all(idle.map((i) => i.attachment.detach().catch(() => i.attachment.destroy())));
    })();
    return this.closing;
  }

  private async open(): Promise<Attachment> {
    this.total++;
    try {
      return await connect(this.options);
    } catch (e) {
      this.total--;
      throw e;
    }
  }

  private handOver(waiter: Waiter): (att: Attachment) => void {
    return (att) => {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve(att);
    };
  }

  /** Freie Verbindungen über `min` nach idleTimeout trennen. */
  private scheduleSweep(): void {
    if (this.idleTimeout <= 0 || this.sweeper || this.idle.length <= this.min) return;
    this.sweeper = setTimeout(() => {
      this.sweeper = undefined;
      const now = Date.now();
      // älteste zuerst (idle wird von hinten verliehen)
      while (this.idle.length > this.min && now - this.idle[0].since >= this.idleTimeout) {
        const { attachment } = this.idle.shift() as Idle;
        this.total--;
        attachment.detach().catch(() => attachment.destroy());
      }
      this.scheduleSweep();
    }, this.idleTimeout);
    this.sweeper.unref();
  }
}

/** Pool anlegen (Verbindungen entstehen bei Bedarf). */
export function createPool(options: PoolOptions): Pool {
  return new Pool(options);
}
