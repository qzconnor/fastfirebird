// fastfirebird: Firebird-Client für Node.js über das Wire-Protokoll (ohne fbclient, ohne native Addons).

export {
  Attachment,
  type ConnectOptions,
  type CreateDatabaseOptions,
  connect,
  createDatabase,
  type QueryOptions,
  VERSION,
} from './api/attachment.ts';
export { BatchError, type BatchOptions, type BatchResult, type BatchRowError } from './api/batch.ts';
export { BlobReader, BlobWriter } from './api/blob.ts';
export { createPool, Pool, type PoolOptions } from './api/pool.ts';
export { RowView } from './api/row-view.ts';
export {
  type ColumnarResult,
  type ColumnInfo,
  Cursor,
  type CursorOptions,
  type ExecuteOptions,
  type QueryResult,
  type ReaderOptions,
  RowReader,
  Statement,
  type StatementKind,
} from './api/statement.ts';
export { type IsolationLevel, Transaction, type TransactionOptions } from './api/transaction.ts';
export { DEFAULT_WIRE_CRYPT_PLUGINS } from './crypt/cipher.ts';
export { FirebirdError, gdsCode, ProtocolError, type StatusItem } from './errors.ts';
export type { DecFloat } from './types/decfloat.ts';
export {
  BooleanVector,
  type ColumnVector,
  EpochVector,
  Float64Vector,
  Int32Vector,
  Int64Vector,
  StringVector,
  ValueVector,
} from './wire/columnar.ts';
export type { WireCryptMode } from './wire/connection.ts';
export { BlobId, DEFAULT_VALUE_OPTIONS, type ScaledInteger, type ValueOptions, type ZonedValue } from './wire/message.ts';
export { ConnectionError } from './wire/socket.ts';
