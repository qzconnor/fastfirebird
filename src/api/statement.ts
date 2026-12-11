// Vorbereitete Anweisungen: ausführen, Zeilen holen, BLOB-Inhalte nachladen.

import { FirebirdError, gdsCode, isError } from '../errors.ts';
import { CS_NONE, CS_OCTETS, charsetById, textDecoder } from '../types/charsets.ts';
import { checkLocalTimeZone } from '../types/datetime.ts';
import type { WireConnection } from '../wire/connection.ts';
import { createDecoder, type RowDecoder, usesLocalDates } from '../wire/decoder.ts';
import type { ColumnDescriptor, StatementDescription } from '../wire/describe.ts';
import { type FetcherOptions, RowFetcher } from '../wire/fetch.ts';
import { BlobId, type BoundParameter, bindParameters, buildBlr, type ValueOptions, writeMessage } from '../wire/message.ts';
import type { Response } from '../wire/ops/response.ts';
import { writeFreeStatement, writeInfoSql } from '../wire/ops/statement.ts';
import {
  DSQL_close,
  DSQL_drop,
  isc_info_end,
  isc_info_req_delete_count,
  isc_info_req_insert_count,
  isc_info_req_update_count,
  isc_info_sql_records,
  SqlType,
  STMT_FLAG_HAS_CURSOR,
  StatementType,
} from '../wire/protocol.ts';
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
  /** Zeilen je op_fetch; Standard 400. */
  fetchSize?: number;
  /** Abweichende Darstellung der Werte für diesen Aufruf. */
  values?: Partial<ValueOptions>;
  /** Zeitgrenze in ms (ab Firebird 4); 0 = keine. */
  timeout?: number;
}

export interface CursorOptions extends ExecuteOptions {
  /** Höchstzahl ungelesener Zeilen im Speicher, bevor nachgefordert wird; Standard 2 × fetchSize. */
  maxBuffered?: number;
}

export interface QueryResult<R = Record<string, unknown>> {
  columns: ColumnInfo[];
  rows: R[];
  /** Geänderte Zeilen bei INSERT, UPDATE, DELETE (und MERGE / UPDATE OR INSERT); sonst undefined. */
  rowsAffected: number | undefined;
}

const DEFAULT_FETCH_SIZE = 400;
const CURSOR_CLOSE_ERROR = gdsCode('dsql_cursor_close_err');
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
  private readonly names: string[];
  private readonly blobColumns: number[];
  private readonly decoders = new Map<string, DecoderEntry>();
  /** Cursor auf dem Server noch offen: vor der nächsten Ausführung schließen (im selben Netzwerkpaket). */
  private cursorOpen = false;
  /** Offener Cursor dieser Anweisung (openCursor), bis er geschlossen ist. */
  private activeCursor: Cursor<unknown> | undefined;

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
    const decode = this.decoder(options);
    const fetchSize = options.fetchSize ?? DEFAULT_FETCH_SIZE;
    const result = await this.session.run(async (wire) => {
      const run = await this.start(wire, transaction, params, options, decode, { fetchSize, maxBuffered: Number.POSITIVE_INFINITY });
      const rows = run.fetcher ? await run.fetcher.all() : run.row !== undefined ? [run.row] : [];
      if (this.blobColumns.length) await this.resolveBlobs(rows, options, (id) => wire.readBlob(transaction.handle, id));
      return { rows, rowsAffected: run.rowsAffected };
    });
    return { columns: this.columns as ColumnInfo[], rows: result.rows as R[], rowsAffected: result.rowsAffected };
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
    const decode = this.decoder(options);
    const fetchSize = options.fetchSize ?? DEFAULT_FETCH_SIZE;
    const maxBuffered = options.maxBuffered ?? 2 * fetchSize;
    const cursor = await this.session.run(async (wire) => {
      const run = await this.start(wire, transaction, params, options, decode, { fetchSize, maxBuffered });
      const resolve = this.blobColumns.length
        ? (rows: unknown[]) => this.session.run((w) => this.resolveBlobs(rows, options, (id) => w.readBlob(transaction.handle, id)))
        : undefined;
      return new Cursor<R>(this.columns as ColumnInfo[], run, resolve, () => {
        if (this.activeCursor === cursor) this.activeCursor = undefined;
      });
    });
    this.activeCursor = cursor as Cursor<unknown>;
    return cursor;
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

  /** Decoder für Form und Wertoptionen des Aufrufs (je Anweisung zwischengespeichert). */
  private decoder(options: ExecuteOptions): RowDecoder {
    const shape = options.rowMode === 'arrays' ? 'array' : 'object';
    const values = options.values ? { ...this.session.values, ...options.values } : this.session.values;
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
   * im selben Netzwerkpaket mit. Läuft innerhalb von session.run.
   */
  private async start(
    wire: WireConnection,
    transaction: Transaction,
    params: readonly unknown[],
    options: ExecuteOptions,
    decode: RowDecoder,
    fetchOptions: FetcherOptions,
  ): Promise<{ fetcher?: RowFetcher<unknown>; row?: unknown; rowsAffected: number | undefined }> {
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
    const closeFirst = this.cursorOpen;
    const fetcher = this.hasCursor ? new RowFetcher(wire, this.handle, this.outBlr, decode, fetchOptions) : undefined;
    const result = await wire.execute(
      {
        statement: this.handle,
        transaction: transaction.handle,
        inBlr: buildBlr(bound.map((b) => b.field)),
        writeInput: bound.length ? (w) => writeMessage(w, bound) : undefined,
        outBlr: singleton ? this.outBlr : undefined,
        timeout: options.timeout ?? 0,
        cursorFlags: 0,
      },
      {
        before: closeFirst ? (w) => writeFreeStatement(w, this.handle, DSQL_close) : undefined,
        after: counts ? (w) => writeInfoSql(w, this.handle, RECORDS_ITEMS, 64) : undefined,
        decodeRow: singleton ? decode : undefined,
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
    return { fetcher, row: result.row, rowsAffected: result.after ? parseRecords(result.after.data) : undefined };
  }

  private async resolveBlobs(rows: unknown[], options: ExecuteOptions, read: (id: bigint) => Promise<Buffer>): Promise<void> {
    const arrays = options.rowMode === 'arrays';
    for (const row of rows) {
      for (const i of this.blobColumns) {
        const key = arrays ? i : this.names[i];
        const v = (row as Record<string | number, unknown>)[key];
        if (!(v instanceof BlobId)) continue;
        const data = await read(v.id);
        const cs = charsetById(v.charset);
        (row as Record<string | number, unknown>)[key] =
          v.subType === 1 && cs.id !== CS_OCTETS
            ? textDecoder(cs.id === CS_NONE ? this.session.charset : cs, this.session.charset)(data, 0, data.length)
            : data;
      }
    }
  }

  private check(): void {
    if (this.handle < 0) throw new Error('Anweisung ist bereits geschlossen');
  }
}

/**
 * Offener Cursor. Zeilen einzeln mit `for await (const row of cursor)` oder blockweise mit `nextRows()` bzw.
 * `for await (const rows of cursor.batches())`. Am Ende (oder bei `break`) schließt er sich selbst.
 */
export class Cursor<R = Record<string, unknown>> implements AsyncIterable<R> {
  readonly columns: readonly ColumnInfo[];
  private readonly fetcher: RowFetcher<unknown>;
  private readonly resolve: ((rows: unknown[]) => Promise<void>) | undefined;
  private readonly hooks: Array<(failed: boolean) => void | Promise<void>> = [];
  private closing: Promise<void> | undefined;
  private first: unknown[] | undefined;

  /** @internal */
  constructor(
    columns: readonly ColumnInfo[],
    run: { fetcher?: RowFetcher<unknown>; row?: unknown },
    resolve: ((rows: unknown[]) => Promise<void>) | undefined,
    onClose: () => void,
  ) {
    this.columns = columns;
    if (!run.fetcher) {
      // Anweisung ohne Cursor (z. B. EXECUTE PROCEDURE): höchstens eine Zeile, sofort da
      this.fetcher = SINGLE_ROW;
      this.first = run.row !== undefined ? [run.row] : [];
    } else {
      this.fetcher = run.fetcher;
    }
    this.resolve = resolve;
    this.hooks.push(onClose);
  }

  /** @internal Aufräumen beim Schließen (in Reihenfolge); `failed`: Lesen endete mit einem Fehler. */
  onClose(hook: (failed: boolean) => void | Promise<void>): void {
    this.hooks.push(hook);
  }

  /** Nächste Zeilen (alle bereits empfangenen, mindestens eine); undefined am Ende. */
  async nextRows(): Promise<R[] | undefined> {
    if (this.closing) return undefined;
    let rows: unknown[] | undefined;
    try {
      if (this.first) {
        rows = this.first.length ? this.first : undefined;
        this.first = [];
      } else {
        rows = await this.fetcher.take();
      }
      if (rows && this.resolve) await this.resolve(rows);
    } catch (e) {
      await this.finish(true);
      throw e;
    }
    if (!rows) {
      await this.close();
      return undefined;
    }
    return rows as R[];
  }

  /** Blöcke von Zeilen (Stream mit Gegendruck). */
  batches(): AsyncIterable<R[]> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          const rows = await this.nextRows();
          return rows ? { value: rows, done: false } : { value: undefined, done: true };
        },
        return: async () => {
          await this.close();
          return { value: undefined, done: true };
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
          if (!next) return { value: undefined, done: true };
          rows = next;
          i = 1;
          result.value = next[0];
          return result;
        });
      },
      return: async () => {
        await this.close();
        return { value: undefined, done: true };
      },
    };
  }

  /** Cursor schließen; ungelesene Zeilen werden verworfen. */
  close(): Promise<void> {
    return this.finish(false);
  }

  private finish(failed: boolean): Promise<void> {
    this.closing ??= (async () => {
      this.fetcher.close();
      for (const hook of this.hooks) await hook(failed);
    })();
    return this.closing;
  }
}

/** Platzhalter-Fetcher für Anweisungen ohne Cursor. */
const SINGLE_ROW = {
  take: async () => undefined,
  close: () => {},
} as unknown as RowFetcher<unknown>;

async function uploadBlobs(bound: BoundParameter[], write: (data: Buffer) => Promise<bigint>): Promise<void> {
  for (const b of bound) if (b.upload) b.value = await write(b.upload);
}

function throwIfFailed(r: Response | undefined, ignoreClosedCursor = false): void {
  if (!r || !isError(r.status)) return;
  const error = new FirebirdError(r.status);
  if (ignoreClosedCursor && error.gdscode === CURSOR_CLOSE_ERROR) return;
  throw error;
}
