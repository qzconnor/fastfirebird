// Vorbereitete Anweisungen: ausführen, Zeilen holen, BLOB-Inhalte nachladen.

import { FirebirdError, gdsCode, isError } from '../errors.ts';
import { CS_NONE, CS_OCTETS, charsetById, textDecoder } from '../types/charsets.ts';
import type { ColumnDescriptor, StatementDescription } from '../wire/describe.ts';
import {
  BlobId,
  type BoundParameter,
  bindParameters,
  buildBlr,
  createRowDecoder,
  type ValueOptions,
  writeMessage,
} from '../wire/message.ts';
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
import type { XdrReader } from '../wire/xdr-reader.ts';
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
  private decoder: ((r: XdrReader) => unknown[]) | undefined;
  /** Cursor auf dem Server noch offen: vor der nächsten Ausführung schließen (im selben Netzwerkpaket). */
  private cursorOpen = false;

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
    const values = options.values ? { ...this.session.values, ...options.values } : this.session.values;
    const decoder = options.values ? createRowDecoder(this.description.outputs, values, this.session.charset) : this.defaultDecoder();
    const fetchSize = options.fetchSize ?? DEFAULT_FETCH_SIZE;
    const rows = await this.session.run(async (wire) => {
      const bound = bindParameters(this.description.inputs, params, this.session.supportsInt128);
      await uploadBlobs(bound, (data) => wire.writeBlob(transaction.handle, data));
      const singleton = !this.hasCursor && this.description.outputs.length > 0;
      const counts =
        !this.hasCursor &&
        (this.description.type === StatementType.insert ||
          this.description.type === StatementType.update ||
          this.description.type === StatementType.delete);
      const closeFirst = this.cursorOpen;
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
          decodeRow: singleton ? decoder : undefined,
        },
      );
      if (closeFirst) this.cursorOpen = false;
      throwIfFailed(result.before, true);
      throwIfFailed(result.execute);
      throwIfFailed(result.after);

      let rows: unknown[][];
      if (this.hasCursor) {
        this.cursorOpen = true;
        rows = [];
        for (;;) {
          const batch = await wire.fetch(this.handle, this.outBlr, fetchSize, decoder);
          for (const row of batch.rows) rows.push(row);
          if (batch.eof) break;
        }
      } else {
        rows = result.row ? [result.row] : [];
      }
      if (this.blobColumns.length) {
        await this.resolveBlobs(rows, (id) => wire.readBlob(transaction.handle, id));
      }
      return { rows, rowsAffected: result.after ? parseRecords(result.after.data) : undefined };
    });
    return {
      columns: this.columns as ColumnInfo[],
      rows: (options.rowMode === 'arrays' ? rows.rows : rows.rows.map((r) => this.toObject(r))) as R[],
      rowsAffected: rows.rowsAffected,
    };
  }

  /** Anweisung auf dem Server freigeben. */
  async close(): Promise<void> {
    if (this.handle < 0) return;
    const handle = this.handle;
    this.handle = -1;
    if (this.session.closed) return;
    await this.session.run((wire) => wire.freeStatement(handle, DSQL_drop));
  }

  private defaultDecoder(): (r: XdrReader) => unknown[] {
    this.decoder ??= createRowDecoder(this.description.outputs, this.session.values, this.session.charset);
    return this.decoder;
  }

  private toObject(row: unknown[]): Record<string, unknown> {
    const o: Record<string, unknown> = {};
    for (let i = 0; i < row.length; i++) o[this.names[i]] = row[i];
    return o;
  }

  private async resolveBlobs(rows: unknown[][], read: (id: bigint) => Promise<Buffer>): Promise<void> {
    for (const row of rows) {
      for (const i of this.blobColumns) {
        const v = row[i];
        if (!(v instanceof BlobId)) continue;
        const data = await read(v.id);
        const cs = charsetById(v.charset);
        if (v.subType === 1 && cs.id !== CS_OCTETS) {
          row[i] = textDecoder(cs.id === CS_NONE ? this.session.charset : cs, this.session.charset)(data, 0, data.length);
        } else {
          row[i] = data;
        }
      }
    }
  }

  private check(): void {
    if (this.handle < 0) throw new Error('Anweisung ist bereits geschlossen');
  }
}

async function uploadBlobs(bound: BoundParameter[], write: (data: Buffer) => Promise<bigint>): Promise<void> {
  for (const b of bound) if (b.upload) b.value = await write(b.upload);
}

function throwIfFailed(r: Response | undefined, ignoreClosedCursor = false): void {
  if (!r || !isError(r.status)) return;
  const error = new FirebirdError(r.status);
  if (ignoreClosedCursor && error.gdscode === CURSOR_CLOSE_ERROR) return;
  throw error;
}
