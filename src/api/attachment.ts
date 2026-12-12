// Öffentliche API für Verbindungen: verbinden, anlegen, trennen, löschen; Transaktionen und Anweisungen.

import { normalizeLogin } from '../auth/login.ts';
import { DEFAULT_AUTH_PLUGINS } from '../auth/plugins.ts';
import { Dpb } from '../wire/clumplets.ts';
import { WireConnection, type WireCryptMode } from '../wire/connection.ts';
import { continuationItems, DescriptionBuilder, PREPARE_INFO_ITEMS } from '../wire/describe.ts';
import { parseInfo, parseStringList } from '../wire/info.ts';
import { BlobId, type ValueOptions } from '../wire/message.ts';
import {
  DSQL_drop,
  isc_dpb_client_version,
  isc_dpb_force_write,
  isc_dpb_lc_ctype,
  isc_dpb_page_size,
  isc_dpb_process_id,
  isc_dpb_process_name,
  isc_dpb_set_db_charset,
  isc_dpb_sql_dialect,
  isc_dpb_sql_role_name,
  isc_dpb_user_name,
  isc_dpb_utf8_filename,
  isc_info_end,
  isc_info_firebird_version,
  Op,
} from '../wire/protocol.ts';
import type { BatchOptions, BatchResult } from './batch.ts';
import { BlobReader, BlobWriter } from './blob.ts';
import { Session } from './session.ts';
import {
  type ColumnarResult,
  type Cursor,
  type CursorOptions,
  type ExecuteOptions,
  type QueryResult,
  type ReaderOptions,
  type RowReader,
  Statement,
  type StatementKind,
} from './statement.ts';
import { buildTpb, Transaction, type TransactionOptions } from './transaction.ts';

export const VERSION = '0.0.0';

export interface ConnectOptions {
  /** Server; Standard "localhost". */
  host?: string;
  /** Port; Standard 3050. */
  port?: number;
  /** Datenbankpfad oder Alias auf dem Server. */
  database: string;
  /** Benutzer; Standard: Umgebungsvariable ISC_USER. */
  user?: string;
  /** Passwort; Standard: Umgebungsvariable ISC_PASSWORD. */
  password?: string;
  role?: string;
  /** Zeichensatz der Verbindung; Standard UTF8. */
  charset?: string;
  /** Auth-Plugins in gewünschter Reihenfolge; Standard Srp256, Srp, Legacy_Auth. */
  authPlugins?: readonly string[];
  /** Zeit für den TCP-Verbindungsaufbau in ms; Standard ohne Grenze. */
  connectTimeout?: number;
  /**
   * Leitungsverschlüsselung wie WireCrypt in firebird.conf; Standard 'enabled' (verschlüsselt, wenn der Server es
   * erlaubt). 'required' verbindet nur verschlüsselt, 'disabled' nie (scheitert an Servern mit WireCrypt = Required,
   * der Voreinstellung von Firebird).
   */
  wireCrypt?: WireCryptMode;
  /** Plugins der Leitungsverschlüsselung in gewünschter Reihenfolge; Standard ChaCha64, ChaCha, Arc4 (FB 3 kann nur Arc4). */
  wireCryptPlugins?: readonly string[];
  /** zlib-Kompression der Leitung (WireCompression); Standard false. */
  wireCompression?: boolean;
  /** Darstellung der Werte in Ergebniszeilen (Standard siehe DEFAULT_VALUE_OPTIONS). */
  values?: Partial<ValueOptions>;
  /**
   * Zeilendecoder per Codegen (`new Function`, Standard true). false für Umgebungen, deren Content-Security-Policy
   * `new Function` verbietet; ohne diese Angabe wird das beim ersten Versuch erkannt.
   */
  codegen?: boolean;
  /**
   * Anzahl vorbereiteter Anweisungen, die query() und openCursor() je Verbindung aufbewahren und wiederverwenden
   * (LRU nach SQL-Text); Standard 0 = aus. Vorsicht: Eine vorbereitete Anweisung hält in Firebird Existenzsperren
   * auf ihre Tabellen. DROP TABLE über eine andere Verbindung wartet dann (bzw. scheitert mit "object in use"),
   * bis die Anweisung freigegeben ist, siehe clearStatementCache(). Vor DDL auf derselben Verbindung leert der
   * Treiber den Cache selbst.
   */
  statementCache?: number;
  /** Zeitgrenze je Ausführung in ms (ab Firebird 4), überschreibbar mit ExecuteOptions.timeout; Standard 0 = keine. */
  statementTimeout?: number;
}

export interface CreateDatabaseOptions extends ConnectOptions {
  /** Seitengröße in Bytes (4096 ... 32768); Standard des Servers. */
  pageSize?: number;
  /** Standardzeichensatz der neuen Datenbank. */
  defaultCharset?: string;
  /** Forced Writes; Standard des Servers (an). */
  forcedWrites?: boolean;
}

const SQL_DIALECT = 3;

function credentialsOf(o: ConnectOptions) {
  const user = o.user ?? process.env.ISC_USER;
  const password = o.password ?? process.env.ISC_PASSWORD;
  if (!user) throw new TypeError('Benutzer fehlt (Option user oder Umgebungsvariable ISC_USER)');
  if (password === undefined) throw new TypeError('Passwort fehlt (Option password oder Umgebungsvariable ISC_PASSWORD)');
  return { user, credentials: { login: normalizeLogin(user), password } };
}

function baseDpb(o: ConnectOptions, user: string): Dpb {
  const dpb = new Dpb()
    .flag(isc_dpb_utf8_filename)
    .string(isc_dpb_user_name, user)
    .string(isc_dpb_lc_ctype, o.charset ?? 'UTF8')
    .int(isc_dpb_sql_dialect, SQL_DIALECT)
    .int(isc_dpb_process_id, process.pid)
    .string(isc_dpb_process_name, process.argv[1] ?? process.execPath)
    .string(isc_dpb_client_version, `fastfirebird ${VERSION}`);
  if (o.role) dpb.string(isc_dpb_sql_role_name, o.role);
  return dpb;
}

async function open(o: ConnectOptions, op: typeof Op.attach | typeof Op.create, extend?: (dpb: Dpb) => void): Promise<Attachment> {
  const { user, credentials } = credentialsOf(o);
  const wire = await WireConnection.open({
    host: o.host ?? 'localhost',
    port: o.port ?? 3050,
    database: o.database,
    user,
    credentials,
    plugins: o.authPlugins ?? DEFAULT_AUTH_PLUGINS,
    connectTimeout: o.connectTimeout,
    wireCrypt: o.wireCrypt,
    wireCryptPlugins: o.wireCryptPlugins,
    wireCompression: o.wireCompression,
  });
  try {
    const dpb = baseDpb(o, user);
    extend?.(dpb);
    await wire.attach(op, dpb);
    return new Attachment(
      new Session(wire, o.charset ?? 'UTF8', o.values, o.codegen ?? true, o.statementCache ?? 0, o.statementTimeout ?? 0),
    );
  } catch (e) {
    wire.close();
    throw e;
  }
}

/** Mit einer bestehenden Datenbank verbinden. */
export function connect(options: ConnectOptions): Promise<Attachment> {
  return open(options, Op.attach);
}

/** Datenbank anlegen und mit ihr verbunden bleiben. */
export function createDatabase(options: CreateDatabaseOptions): Promise<Attachment> {
  return open(options, Op.create, (dpb) => {
    if (options.pageSize) dpb.int(isc_dpb_page_size, options.pageSize);
    if (options.defaultCharset) dpb.string(isc_dpb_set_db_charset, options.defaultCharset);
    if (options.forcedWrites !== undefined) dpb.int(isc_dpb_force_write, options.forcedWrites ? 1 : 0);
  });
}

/** Optionen für query(): Ausführung plus optional eine bestehende Transaktion. */
export interface QueryOptions extends ExecuteOptions {
  /** Ohne Angabe läuft die Abfrage in einer eigenen Transaktion, die danach festgeschrieben wird. */
  transaction?: Transaction;
}

/** Größe des Info-Puffers bei prepare; reicht er nicht, wird mit isc_info_sql_sqlda_start nachgefragt. */
const DESCRIBE_BUFFER = 65535;

/** Anweisungen, die der Statement-Cache aufbewahrt (DDL und Transaktionssteuerung nicht). */
const CACHEABLE = new Set<StatementKind>(['select', 'select-for-update', 'insert', 'update', 'delete', 'execute-procedure']);

export class Attachment {
  private readonly session: Session;
  private readonly wire: WireConnection;

  /** @internal */
  constructor(session: Session) {
    this.session = session;
    this.wire = session.wire;
  }

  /** Ausgehandelte Protokollversion, z. B. 18. */
  get protocolVersion(): number {
    return this.wire.protocolVersion;
  }

  /** Auth-Plugin der Anmeldung, z. B. "Srp256". */
  get authPlugin(): string {
    return this.wire.authPlugin;
  }

  /** Plugin der Leitungsverschlüsselung, z. B. "ChaCha64"; undefined = unverschlüsselt. */
  get wireCryptPlugin(): string | undefined {
    return this.wire.wireCryptPlugin;
  }

  /** Läuft die Verbindung mit zlib-Kompression? */
  get wireCompression(): boolean {
    return this.wire.wireCompression;
  }

  get closed(): boolean {
    return this.wire.closed;
  }

  /**
   * Informationsabfrage zur Datenbank (op_info_database) mit Kennungen aus inf_pub.h (isc_info_*, fb_info_*).
   * Liefert je Kennung die rohen Daten der Antwort.
   */
  async databaseInfo(items: readonly number[], bufferLength = 1024): Promise<Map<number, Buffer>> {
    const request = Buffer.from([...items, isc_info_end]);
    return parseInfo(await this.session.run((wire) => wire.infoDatabase(request, bufferLength)));
  }

  /** Versionstexte des Servers (isc_info_firebird_version), z. B. ["LI-V5.0.4.1812 Firebird 5.0", ...]. */
  async serverVersions(): Promise<string[]> {
    const data = (await this.databaseInfo([isc_info_firebird_version])).get(isc_info_firebird_version);
    return data ? parseStringList(data) : [];
  }

  /** Transaktion starten (Standard: READ COMMITTED, lesen und schreiben, warten). */
  async startTransaction(options?: TransactionOptions): Promise<Transaction> {
    const tpb = buildTpb(options);
    const handle = await this.session.run((wire) => wire.startTransaction(tpb));
    return new Transaction(this.session, handle);
  }

  /** Anweisung vorbereiten. Nach Gebrauch mit Statement.close() freigeben. */
  async prepare(transaction: Transaction, sql: string): Promise<Statement> {
    transaction.check();
    return this.session.run(async (wire) => {
      const prepared = await wire.prepare(transaction.handle, sql, SQL_DIALECT, PREPARE_INFO_ITEMS, DESCRIBE_BUFFER);
      try {
        const builder = new DescriptionBuilder();
        let missing = builder.parse(prepared.info);
        while (missing !== undefined) {
          const from = builder.nextIndex(missing);
          const more = await wire.infoSql(prepared.statement, continuationItems(missing, from), DESCRIBE_BUFFER);
          missing = builder.parse(more);
          if (missing !== undefined && builder.nextIndex(missing) <= from)
            throw new Error('Anweisungsbeschreibung: keine weiteren Daten vom Server');
        }
        return new Statement(this.session, prepared.statement, builder.result(), sql);
      } catch (e) {
        await wire.freeStatement(prepared.statement, DSQL_drop).catch(() => {});
        throw e;
      }
    });
  }

  /**
   * Anweisung vorbereiten, ausführen, alle Zeilen holen und freigeben. Ohne options.transaction in einer eigenen
   * Transaktion, die bei Erfolg festgeschrieben und bei Fehlern zurückgerollt wird.
   */
  query<R = Record<string, unknown>>(sql: string, params: readonly unknown[] = [], options: QueryOptions = {}): Promise<QueryResult<R>> {
    return this.withStatement(sql, options, (st, tx) => st.execute<R>(tx, params, options));
  }

  /**
   * Anweisung vorbereiten und für alle Parameterzeilen ausführen (siehe Statement.executeBatch); ohne
   * options.transaction in einer eigenen Transaktion, die bei Erfolg festgeschrieben wird.
   */
  executeBatch(
    sql: string,
    rows: readonly (readonly unknown[])[],
    options: BatchOptions & { transaction?: Transaction } = {},
  ): Promise<BatchResult> {
    return this.withStatement(sql, options, (st, tx) => st.executeBatch(tx, rows, options));
  }

  /** Wie query(), aber alle Zeilen spaltenweise in Typed Arrays (siehe Statement.executeColumnar). */
  queryColumnar(sql: string, params: readonly unknown[] = [], options: QueryOptions = {}): Promise<ColumnarResult> {
    return this.withStatement(sql, options, (st, tx) => st.executeColumnar(tx, params, options));
  }

  /**
   * Anweisung vorbereiten und einen Cursor öffnen (Zeilen blockweise mit Vorausabruf, siehe Cursor). Beim
   * Schließen des Cursors (auch durch Ende oder `break` in `for await`) wird die Anweisung freigegeben; ohne
   * options.transaction läuft er in einer eigenen Transaktion, die dabei festgeschrieben wird (nach einem Fehler
   * beim Lesen zurückgerollt).
   */
  openCursor<R = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
    options: CursorOptions & { transaction?: Transaction } = {},
  ): Promise<Cursor<R>> {
    return this.openWith(sql, options, (st, tx) => st.openCursor<R>(tx, params, options));
  }

  /**
   * Wie openCursor(), aber ohne Objekt je Zeile: `for await (const row of reader)` liefert eine RowView mit
   * typisierten Gettern (getNumber, getString, getDate, …), die Werte erst beim Zugriff dekodiert.
   */
  openReader(
    sql: string,
    params: readonly unknown[] = [],
    options: ReaderOptions & { transaction?: Transaction } = {},
  ): Promise<RowReader> {
    return this.openWith(sql, options, (st, tx) => st.openReader(tx, params, options));
  }

  /**
   * Laufende Operation dieser Verbindung abbrechen (op_cancel); sie endet mit FirebirdError, symbol 'cancelled'.
   * Liefert false, wenn gerade nichts läuft. Für einzelne Aufrufe siehe ExecuteOptions.signal.
   */
  cancelOperation(): boolean {
    return this.session.cancel();
  }

  /**
   * BLOB als Datenstrom öffnen (BlobId aus einer Abfrage mit values.blob = 'id'). Die Transaktion muss bis zum
   * Ende des Lesens offen bleiben.
   */
  async openBlob(transaction: Transaction, blob: BlobId | bigint): Promise<BlobReader> {
    transaction.check();
    const id = blob instanceof BlobId ? blob.id : blob;
    const handle = await this.session.run((wire) => wire.openBlob(transaction.handle, id));
    return new BlobReader(this.session, handle);
  }

  /** BLOB vollständig lesen. */
  async readBlob(transaction: Transaction, blob: BlobId | bigint): Promise<Buffer> {
    transaction.check();
    const id = blob instanceof BlobId ? blob.id : blob;
    return this.session.run((wire) => wire.readBlob(transaction.handle, id));
  }

  /**
   * Neuen BLOB anlegen und stückweise schreiben (BlobWriter). Die ID aus close() ist in derselben Transaktion als
   * Parameter für eine BLOB-Spalte verwendbar. Für Inhalte, die schon im Speicher liegen, reicht ein Buffer als
   * Parameter; ein Readable bzw. AsyncIterable als Parameter wird ebenfalls gestreamt.
   */
  async createBlob(transaction: Transaction): Promise<BlobWriter> {
    transaction.check();
    const { handle, id } = await this.session.run((wire) => wire.createBlob(transaction.handle));
    return new BlobWriter(this.session, handle, id);
  }

  /**
   * Alle Anweisungen im Statement-Cache freigeben, z. B. bevor eine andere Verbindung Tabellen löscht, die sie
   * benutzen (siehe ConnectOptions.statementCache).
   */
  async clearStatementCache(): Promise<void> {
    const statements = this.session.statements.drain();
    if (statements.length === 0 || this.session.closed) return;
    await this.session.run(async (wire) => {
      for (const st of statements) await st.freeOn(wire);
    });
  }

  /** @internal Für den Pool: offene Transaktionen zurückrollen; false, wenn die Verbindung nicht mehr brauchbar ist. */
  async reset(): Promise<boolean> {
    if (this.closed) return false;
    for (const tx of [...this.session.transactions]) {
      try {
        await tx.rollback();
      } catch {
        return false;
      }
    }
    return !this.closed;
  }

  /** Verbindung sofort schließen, ohne den Server zu benachrichtigen (z. B. wenn er nicht mehr antwortet). */
  destroy(): void {
    this.wire.close();
  }

  /** Verbindung zur Datenbank trennen. */
  async detach(): Promise<void> {
    // Der Server gibt beim Trennen alle Anweisungen frei
    this.session.statements.drain();
    await this.session.run((wire) => wire.detach());
  }

  /** Anweisung holen, ausführen und zurückgeben; ohne options.transaction in einer eigenen Transaktion. */
  private async withStatement<T>(
    sql: string,
    options: { transaction?: Transaction },
    run: (statement: Statement, transaction: Transaction) => Promise<T>,
  ): Promise<T> {
    const own = options.transaction === undefined;
    const transaction = options.transaction ?? (await this.startTransaction());
    try {
      const statement = await this.acquire(transaction, sql);
      let result: T;
      let ok = false;
      try {
        result = await run(statement, transaction);
        ok = true;
      } finally {
        await this.release(statement, ok);
      }
      if (own) await transaction.commit();
      return result;
    } catch (e) {
      if (own && transaction.active) await transaction.rollback().catch(() => {});
      throw e;
    }
  }

  /** Cursor oder RowReader öffnen; Anweisung und eigene Transaktion enden mit seinem Schließen. */
  private async openWith<C extends Cursor<unknown> | RowReader>(
    sql: string,
    options: { transaction?: Transaction },
    open: (statement: Statement, transaction: Transaction) => Promise<C>,
  ): Promise<C> {
    const own = options.transaction === undefined;
    const transaction = options.transaction ?? (await this.startTransaction());
    let statement: Statement | undefined;
    try {
      statement = await this.acquire(transaction, sql);
      const st = statement;
      const cursor = await open(st, transaction);
      cursor.onClose(async (failed) => {
        await this.release(st, !failed);
        if (own && transaction.active) await (failed ? transaction.rollback() : transaction.commit());
      });
      return cursor;
    } catch (e) {
      if (statement) await this.release(statement, false).catch(() => {});
      if (own && transaction.active) await transaction.rollback().catch(() => {});
      throw e;
    }
  }

  /** Anweisung aus dem Statement-Cache oder neu vorbereitet. */
  private async acquire(transaction: Transaction, sql: string): Promise<Statement> {
    return this.session.statements.take(sql) ?? (await this.prepare(transaction, sql));
  }

  /** Anweisung nach query()/openCursor() zurück in den Cache oder freigeben (nach Fehlern immer freigeben). */
  private async release(statement: Statement, ok: boolean): Promise<void> {
    const close = ok && CACHEABLE.has(statement.kind) ? this.session.statements.put(statement) : statement;
    await close?.close();
  }

  /** Angemeldete Datenbank löschen; die Verbindung endet damit. */
  async dropDatabase(): Promise<void> {
    await this.session.run((wire) => wire.dropDatabase());
  }
}
