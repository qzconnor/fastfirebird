// Transaktionen: Optionen → TPB (src/include/firebird/impl/consts_pub.h: isc_tpb_*), Commit und Rollback.

import {
  isc_tpb_concurrency,
  isc_tpb_consistency,
  isc_tpb_lock_timeout,
  isc_tpb_no_auto_undo,
  isc_tpb_no_rec_version,
  isc_tpb_nowait,
  isc_tpb_read,
  isc_tpb_read_committed,
  isc_tpb_read_consistency,
  isc_tpb_rec_version,
  isc_tpb_version3,
  isc_tpb_wait,
  isc_tpb_write,
  Op,
} from '../wire/protocol.ts';
import type { Session } from './session.ts';

export type IsolationLevel =
  /** READ COMMITTED RECORD_VERSION: sieht festgeschriebene Änderungen, liest die jeweils letzte Version. */
  | 'read-committed'
  /** READ COMMITTED NO RECORD_VERSION: wartet auf nicht festgeschriebene Versionen. */
  | 'read-committed-no-record-version'
  /** READ COMMITTED READ CONSISTENCY (ab FB 4): jede Anweisung sieht einen festen Stand. */
  | 'read-committed-read-consistency'
  /** SNAPSHOT (concurrency): fester Stand ab Transaktionsbeginn. */
  | 'snapshot'
  /** SNAPSHOT TABLE STABILITY (consistency): sperrt gelesene Tabellen. */
  | 'snapshot-table-stability';

export interface TransactionOptions {
  /** Standard 'read-committed'. */
  isolation?: IsolationLevel;
  /** Nur lesen; Standard false. */
  readOnly?: boolean;
  /** Bei Sperrkonflikten warten (Standard true) oder sofort mit Fehler abbrechen. */
  wait?: boolean;
  /** Höchste Wartezeit in Sekunden bei Sperrkonflikten (setzt wait voraus). */
  lockTimeout?: number;
  /** Undo-Log für Rollback führen; Standard true. false beschleunigt große Massenänderungen. */
  autoUndo?: boolean;
}

/** TPB zu den Optionen. */
export function buildTpb(o: TransactionOptions = {}): Buffer {
  const out = [isc_tpb_version3, o.readOnly ? isc_tpb_read : isc_tpb_write];
  switch (o.isolation ?? 'read-committed') {
    case 'read-committed':
      out.push(isc_tpb_read_committed, isc_tpb_rec_version);
      break;
    case 'read-committed-no-record-version':
      out.push(isc_tpb_read_committed, isc_tpb_no_rec_version);
      break;
    case 'read-committed-read-consistency':
      out.push(isc_tpb_read_committed, isc_tpb_read_consistency);
      break;
    case 'snapshot':
      out.push(isc_tpb_concurrency);
      break;
    case 'snapshot-table-stability':
      out.push(isc_tpb_consistency);
      break;
    default:
      throw new RangeError(`Unbekannte Isolationsstufe ${o.isolation}`);
  }
  const wait = o.wait ?? true;
  out.push(wait ? isc_tpb_wait : isc_tpb_nowait);
  if (o.lockTimeout !== undefined) {
    if (!wait) throw new RangeError('lockTimeout setzt wait: true voraus');
    const t = o.lockTimeout;
    out.push(isc_tpb_lock_timeout, 4, t & 0xff, (t >> 8) & 0xff, (t >> 16) & 0xff, (t >>> 24) & 0xff);
  }
  if (o.autoUndo === false) out.push(isc_tpb_no_auto_undo);
  return Buffer.from(out);
}

export class Transaction {
  /** @internal Handle auf dem Server. */
  readonly handle: number;
  private readonly session: Session;
  private ended = false;

  /** @internal */
  constructor(session: Session, handle: number) {
    this.session = session;
    this.handle = handle;
    session.transactions.add(this);
  }

  /** false nach commit() oder rollback(). */
  get active(): boolean {
    return !this.ended && !this.session.closed;
  }

  /** Festschreiben und beenden. */
  async commit(): Promise<void> {
    await this.end(Op.commit);
  }

  /** Zurückrollen und beenden. */
  async rollback(): Promise<void> {
    await this.end(Op.rollback);
  }

  /** Festschreiben; die Transaktion bleibt mit neuem Stand offen. */
  async commitRetaining(): Promise<void> {
    this.check();
    await this.session.run((wire) => wire.transactionOp(Op.commitRetaining, this.handle));
  }

  /** Zurückrollen; die Transaktion bleibt offen. */
  async rollbackRetaining(): Promise<void> {
    this.check();
    await this.session.run((wire) => wire.transactionOp(Op.rollbackRetaining, this.handle));
  }

  private async end(op: number): Promise<void> {
    this.check();
    await this.session.run((wire) => wire.transactionOp(op, this.handle));
    this.ended = true;
    this.session.transactions.delete(this);
  }

  /** @internal */
  check(): void {
    if (this.ended) throw new Error('Transaktion ist bereits beendet');
  }
}
