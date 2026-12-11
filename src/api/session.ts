// Gemeinsamer Zustand einer Verbindung für Attachment, Transaction und Statement.

import { type Charset, CS_UTF8, charsetById, charsetByName } from '../types/charsets.ts';
import type { WireConnection } from '../wire/connection.ts';
import { DEFAULT_VALUE_OPTIONS, type ValueOptions } from '../wire/message.ts';
import type { Statement } from './statement.ts';
import { StatementCache } from './statement-cache.ts';

export class Session {
  readonly wire: WireConnection;
  /** Zeichensatz der Verbindung (isc_dpb_lc_ctype); dient auch für Spalten mit Zeichensatz NONE. */
  readonly charset: Charset;
  readonly values: ValueOptions;
  /** Zeilendecoder per Codegen (false: interpretierend, z. B. wenn eine CSP `new Function` verbietet). */
  readonly codegen: boolean;
  /** Vorbereitete Anweisungen für query() und openCursor() (Größe 0: aus). */
  readonly statements: StatementCache<Statement>;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(wire: WireConnection, charset: string, values: Partial<ValueOptions> | undefined, codegen = true, statementCache = 0) {
    this.wire = wire;
    this.charset = charsetByName(charset) ?? charsetById(CS_UTF8);
    this.values = { ...DEFAULT_VALUE_OPTIONS, ...values };
    this.codegen = codegen;
    this.statements = new StatementCache(statementCache);
  }

  get closed(): boolean {
    return this.wire.closed;
  }

  /** INT128 als Nachrichtentyp kennt erst Firebird 4 (Protokoll 16 und höher). */
  get supportsInt128(): boolean {
    return this.wire.protocolVersion >= 16;
  }

  /**
   * Führt `fn` aus, sobald vorherige Operationen fertig sind: Eine Verbindung bearbeitet eine Anfrage nach der
   * anderen; gleichzeitige Aufrufe würden sonst Pakete und Antworten mischen.
   */
  run<T>(fn: (wire: WireConnection) => Promise<T>): Promise<T> {
    const result = this.queue.then(() => fn(this.wire));
    this.queue = result.catch(() => {});
    return result;
  }
}
