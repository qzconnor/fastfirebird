// Vorbereitete Anweisungen: ausführen, Zeilen holen, BLOB-Inhalte nachladen.

import { FirebirdError, gdsCode, isError } from '../errors.ts';
import { CS_NONE, CS_OCTETS, charsetById, textDecoder } from '../types/charsets.ts';
import { checkLocalTimeZone } from '../types/datetime.ts';
import type { ColumnVector, ValueVector } from '../wire/columnar.ts';
import { ColumnStore } from '../wire/columnar.ts';
import type { WireConnection } from '../wire/connection.ts';
import { createDecoder, type RowDecoder, usesLocalDates } from '../wire/decoder.ts';
import type { ColumnDescriptor, StatementDescription } from '../wire/describe.ts';
import { ArrayStore, type FetcherOptions, RowFetcher, type RowStore } from '../wire/fetch.ts';
import { BlobId, type BoundParameter, bindParameters, buildBlr, messageLength, type ValueOptions, writeMessage } from '../wire/message.ts';
import type { Response } from '../wire/ops/response.ts';
import { writeFreeStatement, writeInfoSql } from '../wire/ops/statement.ts';
import {
  BATCH_BUFFER_LIMIT,
  BATCH_EXECUTE_FAILED,
  BATCH_SUCCESS_NO_INFO,
  DSQL_close,
  DSQL_drop,
  isc_arg_gds,
  isc_info_end,
  isc_info_req_delete_count,
  isc_info_req_insert_count,
  isc_info_req_update_count,
  isc_info_sql_records,
  SqlType,
  STMT_FLAG_HAS_CURSOR,
  StatementType,
} from '../wire/protocol.ts';
import { type RawBatch, RawStore } from '../wire/raw.ts';
import { BatchError, type BatchOptions, type BatchResult, batchParameters, bindBatch } from './batch.ts';
import { RowView } from './row-view.ts';
import type { Session } from './session.ts';
import type { Transaction } from './transaction.ts';

export type StatementKind =
  | 'select'
  | 'insert'
  | 'update'
  | 'delete'
  | 'ddl'
  | 'get-segment'
  | 'put-segment'
  | 'execute-procedure'
  | 'start-transaction'
  | 'commit'
  | 'rollback'
  | 'select-for-update'
  | 'set-generator'
  | 'savepoint'
  | 'unknown';

const KIND_BY_TYPE: Record<number, StatementKind> = {
  [StatementType.select]: 'select',
  [StatementType.insert]: 'insert',
  [StatementType.update]: 'update',
  [StatementType.delete]: 'delete',
  [StatementType.ddl]: 'ddl',
  [StatementType.getSegment]: 'get-segment',
  [StatementType.putSegment]: 'put-segment',
  [StatementType.execProcedure]: 'execute-procedure',
  [StatementType.startTransaction]: 'start-transaction',
  [StatementType.commit]: 'commit',
  [StatementType.rollback]: 'rollback',
  [StatementType.selectForUpdate]: 'select-for-update',
  [StatementType.setGenerator]: 'set-generator',
  [StatementType.savepoint]: 'savepoint',
};

/** Beschreibung einer Ergebnisspalte oder eines Parameters. */
export interface ColumnInfo {
  /** Spaltenname im Ergebnis (Alias, sonst Feldname). */
  name: string;
  /** Feldname in der Tabelle (leer bei Ausdrücken). */
  field: string;
  relation: string;
  owner: string;
  /** SQL-Typ als Text, z. B. "VARCHAR", "NUMERIC", "TIMESTAMP WITH TIME ZONE". */
  type: string;
  /** SQL-Typnummer (SQL_* aus sqlda_pub.h, ohne Nullbit). */
  sqlType: number;
  nullable: boolean;
  /** Skala (≤ 0) bei NUMERIC/DECIMAL. */
  scale: number;
  /** Länge in Bytes. */
  length: number;
  /** BLOB-Subtyp. */
  subType: number;
  /** Zeichensatz bei Text und Text-BLOB, z. B. "UTF8". */
  charset: string | undefined;
}

export interface ExecuteOptions {
  /** Zeilen als Objekte mit Spaltennamen (Standard) oder als Arrays. */
  rowMode?: 'objects' | 'arrays';
  /**
   * Zeilen je op_fetch. Standard wie fbclient: so viele, wie in 1 MiB passen, höchstens 1.000 (mindestens 10); der
   * Server kürzt einen Block ohnehin nach 16 Netzwerkpaketen.
   */
  fetchSize?: number;
  /** Abweichende Darstellung der Werte für diesen Aufruf. */
  values?: Partial<ValueOptions>;
  /**
   * Zeitgrenze der Ausführung in ms (ab Firebird 4); der Server bricht danach mit isc_req_stmt_timeout ab.
   * Standard: ConnectOptions.statementTimeout; 0 = keine.
   */
  timeout?: number;
  /**
   * Abbruch von außen: beim Signal schickt der Treiber op_cancel, der Server beendet die Anweisung mit isc_cancelled
   * (FirebirdError, symbol 'cancelled'). Bei Cursorn gilt das Signal bis zum Schließen.
   */
  signal?: AbortSignal;
}

export interface CursorOptions extends ExecuteOptions {
  /** Höchstzahl ungelesener Zeilen im Speicher, bevor nachgefordert wird; Standard 2 × fetchSize. */
  maxBuffered?: number;
}

/** Optionen für openReader (rowMode spielt dort keine Rolle). */
export type ReaderOptions = Omit<CursorOptions, 'rowMode'>;

/** Ergebnis im Spaltenmodus: je Ergebnisspalte ein Vektor mit rowCount Werten. */
export interface ColumnarResult {
  columns: ColumnInfo[];
  rowCount: number;
  vectors: ColumnVector[];
}

export interface QueryResult<R = Record<string, unknown>> {
  columns: ColumnInfo[];
  rows: R[];
  /** Geänderte Zeilen bei INSERT, UPDATE, DELETE (und MERGE / UPDATE OR INSERT); sonst undefined. */
  rowsAffected: number | undefined;
}

/**
 * Zeilen je op_fetch wie fbclient (remote.cpp: REMOTE_compute_batch_size, remote.h: MAX_ROWS_PER_BATCH,
 * MIN_ROWS_PER_BATCH, MAX_BATCH_CACHE_SIZE). Gemessen (B3 cursor, Windows): 400 Zeilen je Fetch 3,4 bis 3,6 s,
 * 800 bis 3.200 Zeilen 1,8 s; mit kleinen Blöcken wartet der Server je Fetch eine Latenz lang auf den nächsten.
 */
const MAX_ROWS_PER_FETCH = 1000;
const MIN_ROWS_PER_FETCH = 10;
const FETCH_BLOCK_BYTES = 1024 * 1024;
const NO_WATCH = () => {};
const CURSOR_CLOSE_ERROR = gdsCode('dsql_cursor_close_err');
const CANCELLED = gdsCode('cancelled') ?? 335544794;
const RECORDS_ITEMS = Buffer.from([isc_info_sql_records, isc_info_end]);

export function typeName(c: ColumnDescriptor): string {
  switch (c.type) {
    case SqlType.short:
    case SqlType.long:
    case SqlType.int64:
    case SqlType.int128:
      if (c.subType === 2) return 'DECIMAL';
      if (c.subType === 1 || c.scale < 0) return 'NUMERIC';
      return c.type === SqlType.short ? 'SMALLINT' : c.type === SqlType.long ? 'INTEGER' : c.type === SqlType.int64 ? 'BIGINT' : 'INT128';
    case SqlType.float:
      return 'FLOAT';
    case SqlType.double:
    case SqlType.dFloat:
      return 'DOUBLE PRECISION';
    case SqlType.dec16:
      return 'DECFLOAT(16)';
    case SqlType.dec34:
      return 'DECFLOAT(34)';
    case SqlType.boolean:
      return 'BOOLEAN';
    case SqlType.text:
      return 'CHAR';
    case SqlType.varying:
      return 'VARCHAR';
    case SqlType.date:
      return 'DATE';
    case SqlType.time:
      return 'TIME';
    case SqlType.timestamp:
      return 'TIMESTAMP';
    case SqlType.timeTz:
    case SqlType.timeTzEx:
      return 'TIME WITH TIME ZONE';
    case SqlType.timestampTz:
    case SqlType.timestampTzEx:
      return 'TIMESTAMP WITH TIME ZONE';
    case SqlType.blob:
      return 'BLOB';
    case SqlType.array:
      return 'ARRAY';
    case SqlType.null:
      return 'NULL';
    default:
      return `SQL_${c.type}`;
  }
}

function columnInfo(c: ColumnDescriptor): ColumnInfo {
  const text = c.type === SqlType.text || c.type === SqlType.varying || (c.type === SqlType.blob && c.subType === 1);
  return {
    name: c.alias || c.field,
    field: c.field,
    relation: c.relation,
    owner: c.owner,
    type: typeName(c),
    sqlType: c.type,
    nullable: c.nullable,
    scale: c.scale,
    length: c.length,
    subType: c.subType,
    charset: text ? charsetById(c.charset).name : undefined,
  };
}

/** Summe der geänderten Zeilen aus der Antwort auf isc_info_sql_records. */
function parseRecords(data: Buffer): number | undefined {
  if (data[0] !== isc_info_sql_records) return undefined;
  let p = 3;
  const end = 3 + data.readUInt16LE(1);
  let total = 0;
  while (p < end && data[p] !== isc_info_end) {
    const item = data[p];
    const len = data.readUInt16LE(p + 1);
    const value = len === 4 ? data.readUInt32LE(p + 3) : 0;
    if (item === isc_info_req_insert_count || item === isc_info_req_update_count || item === isc_info_req_delete_count) total += value;
    p += 3 + len;
  }
  return total;
}

/** Eine Darstellung (Form und Wertoptionen) mit ihrem Decoder. */
interface DecoderEntry {
  decode: RowDecoder;
  localDates: boolean;
}

export class Statement {
  readonly sql: string;
  readonly kind: StatementKind;
  readonly columns: readonly ColumnInfo[];
  readonly parameters: readonly ColumnInfo[];

  private readonly session: Session;
  private handle: number;
  private readonly description: StatementDescription;
  private readonly hasCursor: boolean;
  private readonly outBlr: Buffer;
  private fetchRows = 0;
  private readonly names: string[];
  private readonly blobColumns: number[];
  private readonly decoders = new Map<string, DecoderEntry>();
  /** Cursor auf dem Server noch offen: vor der nächsten Ausführung schließen (im selben Netzwerkpaket). */
  private cursorOpen = false;
  /** Offener Cursor dieser Anweisung (openCursor), bis er geschlossen ist. */
  private activeCursor: { close(): Promise<void> } | undefined;

  /** @internal */
  constructor(session: Session, handle: number, description: StatementDescription, sql: string) {
    this.session = session;
    this.handle = handle;
    this.description = description;
    this.sql = sql;
    this.kind = KIND_BY_TYPE[description.type] ?? 'unknown';
    this.hasCursor =
      description.flags !== undefined
        ? (description.flags & STMT_FLAG_HAS_CURSOR) !== 0
        : description.type === StatementType.select || description.type === StatementType.selectForUpdate;
    this.columns = description.outputs.map(columnInfo);
    this.parameters = description.inputs.map(columnInfo);
    this.names = this.columns.map((c) => c.name);
    this.outBlr = buildBlr(description.outputs);
    this.blobColumns = description.outputs.flatMap((c, i) => (c.type === SqlType.blob ? [i] : []));
  }

  get closed(): boolean {
    return this.handle < 0 || this.session.closed;
  }

  /** Ausführen und alle Zeilen holen. */
  async execute<R = Record<string, unknown>>(
    transaction: Transaction,
    params: readonly unknown[] = [],
    options: ExecuteOptions = {},
  ): Promise<QueryResult<R>> {
    this.check();
    transaction.check();
    const store = new ArrayStore(this.decoder(options));
    const fetchSize = options.fetchSize ?? this.defaultFetchSize;
    const unwatch = this.watch(options.signal);
    const result = await this.session
      .run(async (wire) => {
        const run = await this.start(wire, transaction, params, options, store, { fetchSize, maxBuffered: Number.POSITIVE_INFINITY });
        const rows = run.fetcher ? await run.fetcher.all() : (run.first ?? []);
        if (this.resolvesBlobs(options)) await this.resolveRows(rows, options, (id) => wire.readBlob(transaction.handle, id));
        return { rows, rowsAffected: run.rowsAffected };
      })
      .finally(unwatch);
    return { columns: this.columns as ColumnInfo[], rows: result.rows as R[], rowsAffected: result.rowsAffected };
  }

  /**
   * Ausführen und alle Zeilen spaltenweise holen (Typed Arrays je Spalte, siehe ColumnVector). Wertoptionen gelten
   * für Spalten, die nicht als Typed Array dargestellt werden.
   */
  async executeColumnar(transaction: Transaction, params: readonly unknown[] = [], options: ExecuteOptions = {}): Promise<ColumnarResult> {
    this.check();
    transaction.check();
    const values = this.valueOptions(options);
    const store = new ColumnStore(this.description.outputs, values, this.session.charset);
    const fetchSize = options.fetchSize ?? this.defaultFetchSize;
    const unwatch = this.watch(options.signal);
    const data = await this.session
      .run(async (wire) => {
        const run = await this.start(wire, transaction, params, options, store, { fetchSize, maxBuffered: Number.POSITIVE_INFINITY });
        const result = run.fetcher ? await run.fetcher.all() : (run.first ?? store.take());
        for (const i of this.resolvesBlobs(options) ? this.blobColumns : []) {
          const vector = result.vectors[i] as ValueVector;
          for (let row = 0; row < vector.length; row++) {
            const v = vector.values[row];
            if (v instanceof BlobId)
              vector.values[row] = this.blobContent(v.subType, v.charset, await wire.readBlob(transaction.handle, v.id));
          }
        }
        return result;
      })
      .finally(unwatch);
    return { columns: this.columns as ColumnInfo[], rowCount: data.rowCount, vectors: data.vectors };
  }

  /**
   * Ausführen und einen Cursor öffnen: Zeilen kommen blockweise mit Vorausabruf, höchstens `maxBuffered` liegen
   * ungelesen im Speicher. Bis zum Schließen des Cursors kann die Anweisung nicht erneut ausgeführt werden; andere
   * Anweisungen auf derselben Verbindung laufen dazwischen.
   */
  async openCursor<R = Record<string, unknown>>(
    transaction: Transaction,
    params: readonly unknown[] = [],
    options: CursorOptions = {},
  ): Promise<Cursor<R>> {
    this.check();
    transaction.check();
    const store = new ArrayStore(this.decoder(options));
    const resolve = this.resolvesBlobs(options)
      ? (rows: unknown[]) => this.session.run((w) => this.resolveRows(rows, options, (id) => w.readBlob(transaction.handle, id)))
      : undefined;
    return this.open(
      transaction,
      params,
      options,
      store,
      (run, onClose) => new Cursor<R>(this.columns as ColumnInfo[], run, resolve, onClose),
    );
  }

  /**
   * Ausführen und einen RowReader öffnen: wie openCursor, aber ohne Objekt je Zeile. Die Zeilen bleiben roh im
   * Speicher, RowView dekodiert einen Wert erst beim Zugriff (getNumber, getString, …).
   */
  async openReader(transaction: Transaction, params: readonly unknown[] = [], options: ReaderOptions = {}): Promise<RowReader> {
    this.check();
    transaction.check();
    const values = this.valueOptions(options);
    if (usesLocalDates({ columns: this.description.outputs, values: { ...values, dateTime: 'date' } })) checkLocalTimeZone();
    const view = new RowView(this.columns, this.description.outputs, values, this.session.charset);
    const resolve = this.resolvesBlobs(options)
      ? (batch: RawBatch) => this.session.run((w) => this.resolveRaw(batch, (id) => w.readBlob(transaction.handle, id)))
      : undefined;
    const store = new RawStore(this.description.outputs);
    return this.open(
      transaction,
      params,
      options,
      store,
      (run, onClose) => new RowReader(this.columns as ColumnInfo[], run, resolve, onClose, view),
    );
  }

  /**
   * Anweisung für viele Parameterzeilen ausführen (INSERT, UPDATE, DELETE, EXECUTE PROCEDURE ohne Ausgabe). Ab
   * Firebird 4 (Protokoll 16) über die Batch-API: alle Zeilen in einem Format, wenige Roundtrips, Ergebnis je Zeile.
   * Darunter (Firebird 3) Zeile für Zeile mit demselben Ergebnis. Ohne continueOnError wirft eine gescheiterte Zeile
   * BatchError (Zeilen davor sind ausgeführt).
   */
  async executeBatch(transaction: Transaction, rows: readonly (readonly unknown[])[], options: BatchOptions = {}): Promise<BatchResult> {
    this.check();
    transaction.check();
    if (this.hasCursor || this.description.outputs.length > 0)
      throw new Error('executeBatch: Anweisungen mit Ergebnis (SELECT, RETURNING) sind im Batch nicht möglich');
    const result: BatchResult = { rowCount: 0, rowsAffected: [], errors: [] };
    if (rows.length > 0) {
      if (this.session.wire.protocolVersion < 16) await this.executeRows(transaction, rows, options, result);
      else await this.session.run((wire) => this.runBatch(wire, transaction, rows, options, result));
    }
    if (result.errors.length > 0 && !options.continueOnError) throw new BatchError(result.errors[0], result);
    return result;
  }

  private async runBatch(
    wire: WireConnection,
    transaction: Transaction,
    rows: readonly (readonly unknown[])[],
    options: BatchOptions,
    result: BatchResult,
  ): Promise<void> {
    const { fields, rows: bound } = bindBatch(this.description.inputs, rows, this.session.supportsInt128);
    const { length, aligned } = messageLength(fields);
    const hasBlobs = fields.some((f) => f.type === SqlType.blob);
    // BLOBs: neue anlegen, alle unter einer laufenden Nummer im Batch anmelden (BLOB_ID_USER)
    const blobs: Array<[bigint, bigint]> = [];
    if (hasBlobs) {
      let next = 1n;
      for (const row of bound) {
        for (const p of row) {
          if (p.field.type !== SqlType.blob || p.value === null) continue;
          const existing = p.upload ? await wire.writeBlob(transaction.handle, p.upload) : (p.value as bigint);
          p.upload = undefined;
          blobs.push([existing, next]);
          p.value = next++;
        }
      }
    }
    // Der Server puffert die Nachrichten eines op_batch_exec (Standard 16 MiB); größere Batches in Teilen
    const perExec = Math.max(1, Math.floor((BATCH_BUFFER_LIMIT * 0.9) / aligned));
    const create = { blr: buildBlr(fields), messageLength: length, pb: batchParameters(options, hasBlobs), blobs };
    try {
      for (let start = 0; start < bound.length; start += perExec) {
        const end = Math.min(bound.length, start + perExec);
        const reply = await wire.batchExecute(this.handle, transaction.handle, start === 0 ? create : undefined, end - start, (w) => {
          for (let i = start; i < end; i++) writeMessage(w, bound[i], fields);
        });
        if (!('records' in reply)) throw new FirebirdError(reply.status);
        result.rowCount += reply.records;
        for (let i = 0; i < reply.records; i++)
          result.rowsAffected.push(i < reply.updates.length ? reply.updates[i] : BATCH_SUCCESS_NO_INFO);
        for (const e of reply.errors) {
          result.errors.push({ index: start + e.index, error: e.status ? new FirebirdError(e.status) : undefined });
          if (e.index < reply.updates.length) result.rowsAffected[start + e.index] = BATCH_EXECUTE_FAILED;
        }
        if (reply.errors.length > 0 && !options.continueOnError) break;
      }
    } finally {
      await wire.batchRelease(this.handle).catch(() => {});
    }
  }

  /** Ohne Batch-API (Firebird 3): Zeile für Zeile, Ergebnis wie beim Batch. */
  private async executeRows(
    transaction: Transaction,
    rows: readonly (readonly unknown[])[],
    options: BatchOptions,
    result: BatchResult,
  ): Promise<void> {
    for (let i = 0; i < rows.length; i++) {
      try {
        const { rowsAffected } = await this.execute(transaction, rows[i]);
        result.rowsAffected.push(rowsAffected ?? BATCH_SUCCESS_NO_INFO);
      } catch (e) {
        if (!(e instanceof FirebirdError)) throw e;
        result.rowsAffected.push(BATCH_EXECUTE_FAILED);
        result.errors.push({ index: i, error: e });
        if (!options.continueOnError) {
          result.rowCount = i + 1;
          return;
        }
      }
    }
    result.rowCount = rows.length;
  }

  /** Anweisung auf dem Server freigeben (ein offener Cursor wird geschlossen). */
  async close(): Promise<void> {
    if (this.handle < 0) return;
    await this.activeCursor?.close();
    const handle = this.handle;
    this.handle = -1;
    if (this.session.closed) return;
    await this.session.run((wire) => wire.freeStatement(handle, DSQL_drop));
  }

  /** @internal Innerhalb von session.run freigeben (Statement-Cache). */
  async freeOn(wire: WireConnection): Promise<void> {
    if (this.handle < 0) return;
    const handle = this.handle;
    this.handle = -1;
    if (!wire.closed) await wire.freeStatement(handle, DSQL_drop);
  }

  /** Cursor oder RowReader öffnen; die Anweisung gilt als belegt, bis er geschlossen ist. */
  private async open<B, C extends BlockCursor<B>>(
    transaction: Transaction,
    params: readonly unknown[],
    options: CursorOptions,
    store: RowStore<B>,
    create: (run: CursorRun<B>, onClose: () => void) => C,
  ): Promise<C> {
    const fetchSize = options.fetchSize ?? this.defaultFetchSize;
    const maxBuffered = options.maxBuffered ?? 2 * fetchSize;
    // Offener Cursor zählt als laufende Operation (Abbruch während des Vorausabrufs); Signal gilt bis zum Schließen
    let cursor: C | undefined;
    const unwatch = this.watch(options.signal, () => cursor?.abort());
    const release = this.session.hold();
    try {
      cursor = await this.session.run(async (wire) => {
        const run = await this.start(wire, transaction, params, options, store, { fetchSize, maxBuffered });
        return create(run, () => {
          if (this.activeCursor === cursor) this.activeCursor = undefined;
          release();
          unwatch();
        });
      });
    } catch (e) {
      release();
      unwatch();
      throw e;
    }
    this.activeCursor = cursor;
    return cursor;
  }

  /** BLOB-Inhalte nach dem Fetch laden (nicht mit values.blob = 'id')? */
  /** Zeilen je op_fetch nach der Länge der Ausgabenachricht (siehe MAX_ROWS_PER_FETCH). */
  private get defaultFetchSize(): number {
    if (this.fetchRows === 0) {
      const { length } = messageLength(this.description.outputs);
      this.fetchRows = Math.max(MIN_ROWS_PER_FETCH, Math.min(MAX_ROWS_PER_FETCH, Math.floor(FETCH_BLOCK_BYTES / Math.max(length, 1))));
    }
    return this.fetchRows;
  }

  private resolvesBlobs(options: ExecuteOptions): boolean {
    return this.blobColumns.length > 0 && this.valueOptions(options).blob !== 'id';
  }

  /** AbortSignal beobachten: beim Abbruch op_cancel (und `also`); liefert die Abmeldung. */
  private watch(signal: AbortSignal | undefined, also?: () => void): () => void {
    if (!signal) return NO_WATCH;
    signal.throwIfAborted();
    const onAbort = () => {
      this.session.cancel();
      also?.();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    return () => signal.removeEventListener('abort', onAbort);
  }

  private valueOptions(options: ExecuteOptions): ValueOptions {
    return options.values ? { ...this.session.values, ...options.values } : this.session.values;
  }

  /** Decoder für Form und Wertoptionen des Aufrufs (je Anweisung zwischengespeichert). */
  private decoder(options: ExecuteOptions): RowDecoder {
    const shape = options.rowMode === 'arrays' ? 'array' : 'object';
    const values = this.valueOptions(options);
    const key = `${shape}|${values.bigint}|${values.int128}|${values.numeric}|${values.decfloat}|${values.dateTime}`;
    let entry = this.decoders.get(key);
    if (entry) {
      if (entry.localDates) checkLocalTimeZone();
    } else {
      const spec = { columns: this.description.outputs, values, charset: this.session.charset, shape, names: this.names } as const;
      entry = { decode: createDecoder({ ...spec, codegen: this.session.codegen }), localDates: usesLocalDates(spec) };
      this.decoders.set(key, entry);
    }
    return entry.decode;
  }

  /**
   * Parameter binden, BLOB-Parameter anlegen und ausführen; bei Anweisungen mit Cursor geht der erste op_fetch
   * im selben Netzwerkpaket mit. Die Zeilen landen in `store`. Läuft innerhalb von session.run.
   */
  private async start<B>(
    wire: WireConnection,
    transaction: Transaction,
    params: readonly unknown[],
    options: ExecuteOptions,
    store: RowStore<B>,
    fetchOptions: FetcherOptions,
  ): Promise<CursorRun<B> & { rowsAffected: number | undefined }> {
    if (this.activeCursor) throw new Error('Die Anweisung hat einen offenen Cursor; erst Cursor.close() aufrufen');
    // Zwischengespeicherte Anweisungen halten Existenzsperren; DDL auf ihre Tabellen schlüge sonst fehl
    if (this.kind === 'ddl') for (const cached of this.session.statements.drain()) await cached.freeOn(wire);
    const bound = bindParameters(this.description.inputs, params, this.session.supportsInt128);
    await uploadBlobs(bound, (data) => wire.writeBlob(transaction.handle, data));
    const singleton = !this.hasCursor && this.description.outputs.length > 0;
    const counts =
      !this.hasCursor &&
      (this.description.type === StatementType.insert ||
        this.description.type === StatementType.update ||
        this.description.type === StatementType.delete);
    const timeout = options.timeout ?? this.session.statementTimeout;
    if (timeout > 0 && wire.protocolVersion < 16) throw new Error('Zeitgrenzen für Anweisungen gibt es erst ab Firebird 4');
    const closeFirst = this.cursorOpen;
    const fetcher = this.hasCursor ? new RowFetcher(wire, this.handle, this.outBlr, store, fetchOptions) : undefined;
    const result = await wire.execute(
      {
        statement: this.handle,
        transaction: transaction.handle,
        inBlr: buildBlr(bound.map((b) => b.field)),
        writeInput: bound.length ? (w) => writeMessage(w, bound) : undefined,
        outBlr: singleton ? this.outBlr : undefined,
        timeout,
        cursorFlags: 0,
      },
      {
        before: closeFirst ? (w) => writeFreeStatement(w, this.handle, DSQL_close) : undefined,
        after: counts ? (w) => writeInfoSql(w, this.handle, RECORDS_ITEMS, 64) : undefined,
        // Ausgabezeile ohne Cursor (z. B. EXECUTE PROCEDURE): eine Zeile in der Ablage
        decodeRow: singleton
          ? (r) => {
              store.add(r);
              return store.take();
            }
          : undefined,
        fetch: fetcher ? { fetcher, outBlr: this.outBlr, count: fetchOptions.fetchSize } : undefined,
      },
    );
    if (closeFirst) this.cursorOpen = false;
    // Schlug execute fehl, ist auch der mitgeschickte op_fetch gescheitert; dessen Antwort verwerfen
    if (fetcher && isError(result.execute.status)) fetcher.close();
    throwIfFailed(result.before, true);
    throwIfFailed(result.execute);
    throwIfFailed(result.after);
    if (fetcher) this.cursorOpen = true;
    return { fetcher, first: result.row as B | undefined, rowsAffected: result.after ? parseRecords(result.after.data) : undefined };
  }

  /** Inhalt eines BLOBs: Text-BLOB als Zeichenkette, sonst Bytes. */
  private blobContent(subType: number, charset: number, data: Buffer): unknown {
    const cs = charsetById(charset);
    return subType === 1 && cs.id !== CS_OCTETS
      ? textDecoder(cs.id === CS_NONE ? this.session.charset : cs, this.session.charset)(data, 0, data.length)
      : data;
  }

  private async resolveRows(rows: unknown[], options: ExecuteOptions, read: (id: bigint) => Promise<Buffer>): Promise<void> {
    const arrays = options.rowMode === 'arrays';
    for (const row of rows) {
      for (const i of this.blobColumns) {
        const key = arrays ? i : this.names[i];
        const v = (row as Record<string | number, unknown>)[key];
        if (v instanceof BlobId) (row as Record<string | number, unknown>)[key] = this.blobContent(v.subType, v.charset, await read(v.id));
      }
    }
  }

  private async resolveRaw(batch: RawBatch, read: (id: bigint) => Promise<Buffer>): Promise<void> {
    const n = this.description.outputs.length;
    const blobs: unknown[] = new Array(batch.rows * n);
    batch.blobs = blobs;
    for (let row = 0; row < batch.rows; row++) {
      for (const i of this.blobColumns) {
        const o = batch.offsets[row * n + i];
        if (o < 0) continue;
        const c = this.description.outputs[i];
        blobs[row * n + i] = this.blobContent(c.subType, c.charset, await read(batch.buf.readBigInt64BE(o)));
      }
    }
  }

  private check(): void {
    if (this.handle < 0) throw new Error('Anweisung ist bereits geschlossen');
  }
}

/** Ergebnis von execute mit Cursor (fetcher) oder einer einzelnen Ausgabezeile (first). */
interface CursorRun<B> {
  fetcher?: RowFetcher<B>;
  first?: B;
}

/** Gemeinsamer Ablauf von Cursor und RowReader: Blöcke holen, BLOBs auflösen, schließen. */
abstract class BlockCursor<B> {
  readonly columns: readonly ColumnInfo[];
  private readonly fetcher: RowFetcher<B> | undefined;
  private first: B | undefined;
  private readonly resolve: ((block: B) => Promise<void>) | undefined;
  private readonly hooks: Array<(failed: boolean) => void | Promise<void>> = [];
  private closing: Promise<void> | undefined;
  private aborted = false;

  constructor(columns: readonly ColumnInfo[], run: CursorRun<B>, resolve: ((block: B) => Promise<void>) | undefined, onClose: () => void) {
    this.columns = columns;
    // Ohne Fetcher (Anweisung ohne Cursor, z. B. EXECUTE PROCEDURE): höchstens eine Zeile, sofort da
    this.fetcher = run.fetcher;
    this.first = run.first;
    this.resolve = resolve;
    this.hooks.push(onClose);
  }

  /** @internal Aufräumen beim Schließen (in Reihenfolge); `failed`: Lesen endete mit einem Fehler. */
  onClose(hook: (failed: boolean) => void | Promise<void>): void {
    this.hooks.push(hook);
  }

  /** Cursor schließen; ungelesene Zeilen werden verworfen. */
  close(): Promise<void> {
    return this.finish(false);
  }

  /**
   * @internal Abbruch (AbortSignal): der nächste Lesezugriff endet mit isc_cancelled, auch wenn der Server gerade
   * keinen Fetch bearbeitet hat und op_cancel deshalb ins Leere ging.
   */
  abort(): void {
    this.aborted = true;
  }

  /** Nächster Block (alle bereits empfangenen Zeilen, mindestens eine); undefined am Ende, dann geschlossen. */
  protected async nextBlock(): Promise<B | undefined> {
    if (this.closing) return undefined;
    let block: B | undefined;
    try {
      if (this.aborted) throw new FirebirdError([{ type: isc_arg_gds, value: CANCELLED }]);
      if (this.fetcher) {
        block = await this.fetcher.take();
      } else {
        block = this.first;
        this.first = undefined;
      }
      if (block !== undefined && this.resolve) await this.resolve(block);
    } catch (e) {
      await this.finish(true);
      throw e;
    }
    if (block === undefined) {
      await this.close();
      return undefined;
    }
    return block;
  }

  private finish(failed: boolean): Promise<void> {
    this.closing ??= (async () => {
      this.fetcher?.close();
      for (const hook of this.hooks) await hook(failed);
    })();
    return this.closing;
  }
}

const DONE: IteratorResult<never> = Object.freeze({ value: undefined, done: true }) as IteratorResult<never>;

/**
 * Offener Cursor. Zeilen einzeln mit `for await (const row of cursor)` oder blockweise mit `nextRows()` bzw.
 * `for await (const rows of cursor.batches())`. Am Ende (oder bei `break`) schließt er sich selbst.
 */
export class Cursor<R = Record<string, unknown>> extends BlockCursor<unknown[]> implements AsyncIterable<R> {
  /** Nächste Zeilen (alle bereits empfangenen, mindestens eine); undefined am Ende. */
  async nextRows(): Promise<R[] | undefined> {
    return (await this.nextBlock()) as R[] | undefined;
  }

  /** Blöcke von Zeilen (Stream mit Gegendruck). */
  batches(): AsyncIterable<R[]> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          const rows = await this.nextRows();
          return rows ? { value: rows, done: false } : DONE;
        },
        return: async () => {
          await this.close();
          return DONE;
        },
      }),
    };
  }

  [Symbol.asyncIterator](): AsyncIterator<R> {
    let rows: R[] = [];
    let i = 0;
    const result: IteratorResult<R> = { value: undefined as R, done: false };
    return {
      next: () => {
        if (i < rows.length) {
          result.value = rows[i++];
          return Promise.resolve(result);
        }
        return this.nextRows().then((next) => {
          if (!next) return DONE;
          rows = next;
          i = 1;
          result.value = next[0];
          return result;
        });
      },
      return: async () => {
        await this.close();
        return DONE;
      },
    };
  }
}

/**
 * Offener Cursor ohne Objekt je Zeile (Attachment.openReader). `for await (const row of reader)` liefert für jede
 * Zeile dasselbe RowView-Objekt, das auf die aktuelle Zeile zeigt. Schneller ohne Promise je Zeile:
 * `for await (const block of reader.batches()) while (block.next()) …`.
 */
export class RowReader extends BlockCursor<RawBatch> implements AsyncIterable<RowView> {
  private readonly view: RowView;

  /** @internal */
  constructor(
    columns: readonly ColumnInfo[],
    run: CursorRun<RawBatch>,
    resolve: ((block: RawBatch) => Promise<void>) | undefined,
    onClose: () => void,
    view: RowView,
  ) {
    super(columns, run, resolve, onClose);
    this.view = view;
  }

  /** Blöcke: dieselbe RowView, jeweils vor der ersten Zeile des nächsten Blocks; mit view.next() weiter. */
  batches(): AsyncIterable<RowView> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          const block = await this.nextBlock();
          if (!block) return DONE;
          this.view.load(block);
          return { value: this.view, done: false };
        },
        return: async () => {
          await this.close();
          return DONE;
        },
      }),
    };
  }

  [Symbol.asyncIterator](): AsyncIterator<RowView> {
    const view = this.view;
    const result: IteratorResult<RowView> = { value: view, done: false };
    const advance = async (): Promise<IteratorResult<RowView>> => {
      for (;;) {
        const block = await this.nextBlock();
        if (!block) return DONE;
        view.load(block);
        if (view.next()) return result;
      }
    };
    return {
      next: () => (view.next() ? Promise.resolve(result) : advance()),
      return: async () => {
        await this.close();
        return DONE;
      },
    };
  }
}

async function uploadBlobs(bound: BoundParameter[], write: (data: Buffer | AsyncIterable<Uint8Array>) => Promise<bigint>): Promise<void> {
  for (const b of bound) if (b.upload) b.value = await write(b.upload);
}

function throwIfFailed(r: Response | undefined, ignoreClosedCursor = false): void {
  if (!r || !isError(r.status)) return;
  const error = new FirebirdError(r.status);
  if (ignoreClosedCursor && error.gdscode === CURSOR_CLOSE_ERROR) return;
  throw error;
}
