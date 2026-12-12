# API reference

[Deutsch](API.md) · **English**

All public functions, classes and types of `fastfirebird`. Introduction with examples:
[README](../README.en.md) (section “Usage”), runnable programs: [examples/](../examples/). Everything is exported from
the package itself:

```ts
import { connect, createPool, FirebirdError, type ConnectOptions } from 'fastfirebird';
```

**Contents:** [Connecting](#connecting) · [Attachment](#attachment) · [Transaction](#transaction) ·
[Statement](#statement) · [Execution options](#execution-options) · [Results](#results) ·
[Cursor](#cursor) · [RowReader and RowView](#rowreader-and-rowview) · [Columnar mode](#columnar-mode) ·
[Values and parameters](#values-and-parameters) · [BLOBs](#blobs) · [Batch](#batch) · [Pool](#pool) ·
[Cancellation and timeouts](#cancellation-and-timeouts) · [Errors](#errors)

Conventions: all I/O methods return promises. A connection handles one request at a time; concurrent calls on the
same connection are queued and run in order. For real parallelism use several connections or a [pool](#pool).

---

## Connecting

### `connect(options: ConnectOptions): Promise<Attachment>`

Connects to an existing database.

### `createDatabase(options: CreateDatabaseOptions): Promise<Attachment>`

Creates a database and stays connected to it.

### `ConnectOptions`

| Option | Type | Default | Meaning |
|---|---|---|---|
| `database` | `string` | – (required) | Database path or alias on the server |
| `host` | `string` | `'localhost'` | Server |
| `port` | `number` | `3050` | Port |
| `user` | `string` | `ISC_USER` | User (otherwise the environment variable) |
| `password` | `string` | `ISC_PASSWORD` | Password (otherwise the environment variable) |
| `role` | `string` | – | SQL role |
| `charset` | `string` | `'UTF8'` | Connection character set |
| `authPlugins` | `readonly string[]` | `['Srp256', 'Srp', 'Legacy_Auth']` | Authentication plugins in order of preference |
| `connectTimeout` | `number` (ms) | no limit | Time allowed for the TCP connect |
| `wireCrypt` | `WireCryptMode` | `'enabled'` | Wire encryption, like `WireCrypt` in firebird.conf |
| `wireCryptPlugins` | `readonly string[]` | `DEFAULT_WIRE_CRYPT_PLUGINS` | Encryption plugins in order of preference |
| `wireCompression` | `boolean` | `false` | zlib wire compression |
| `values` | `Partial<ValueOptions>` | `DEFAULT_VALUE_OPTIONS` | Value representation (see [ValueOptions](#valueoptions)) |
| `codegen` | `boolean` | `true` | Row decoders generated with `new Function`; `false` for environments with a strict Content Security Policy (otherwise detected on the first attempt) |
| `statementCache` | `number` | `0` (off) | Prepared statements kept per connection for `query`, `queryColumnar`, `openCursor`, `openReader` (LRU by SQL text) |
| `statementTimeout` | `number` (ms) | `0` (none) | Timeout per execution (Firebird 4 and later), overridden by `ExecuteOptions.timeout` |

`statementCache`: in Firebird a prepared statement holds existence locks on its tables. `DROP TABLE` from another
connection then waits until the statement is released (`attachment.clearStatementCache()`). Before DDL on the same
connection the driver clears the cache itself.

### `CreateDatabaseOptions extends ConnectOptions`

| Option | Type | Default | Meaning |
|---|---|---|---|
| `pageSize` | `number` | server default | Page size in bytes (4096 … 32768) |
| `defaultCharset` | `string` | – | Default character set of the new database |
| `forcedWrites` | `boolean` | server default (on) | Forced writes |

### `WireCryptMode = 'disabled' | 'enabled' | 'required'`

- `'enabled'`: encrypts when the server allows it. Legacy_Auth provides no key; the connection then stays
  unencrypted.
- `'required'`: encrypted only, otherwise the connection fails.
- `'disabled'`: never; fails against servers with `WireCrypt = Required` (the Firebird default).

### Constants

- `DEFAULT_WIRE_CRYPT_PLUGINS`: `['ChaCha64', 'ChaCha', 'Arc4']` (Firebird 3 only supports Arc4).
- `VERSION`: driver version.

---

## Attachment

A connection to a database, returned by `connect` or `createDatabase`.

### Properties

| Property | Type | Meaning |
|---|---|---|
| `protocolVersion` | `number` | Negotiated protocol version (FB 3: 15, FB 4: 17, FB 5: 18) |
| `authPlugin` | `string` | Authentication plugin used, e.g. `'Srp256'` |
| `wireCryptPlugin` | `string \| undefined` | Encryption plugin, e.g. `'ChaCha64'`; `undefined` = unencrypted |
| `wireCompression` | `boolean` | Is the connection compressed? |
| `closed` | `boolean` | Is the connection closed? |

### Queries

Without `options.transaction` these methods run in a transaction of their own, committed on success and rolled back
on errors (for cursors when they are closed).

| Method | Result | Meaning |
|---|---|---|
| `query<R>(sql, params?, options?: QueryOptions)` | `Promise<QueryResult<R>>` | Prepare, execute, fetch all rows, release |
| `queryColumnar(sql, params?, options?: QueryOptions)` | `Promise<ColumnarResult>` | Like `query`, result column by column in typed arrays |
| `openCursor<R>(sql, params?, options?: CursorOptions & { transaction? })` | `Promise<Cursor<R>>` | Rows in blocks with prefetch and backpressure |
| `openReader(sql, params?, options?: ReaderOptions & { transaction? })` | `Promise<RowReader>` | Like `openCursor`, but without one object per row ([RowView](#rowreader-and-rowview)) |
| `executeBatch(sql, rows, options?: BatchOptions & { transaction? })` | `Promise<BatchResult>` | One statement for many parameter rows ([Batch](#batch)) |

`params` is an array in the order of the `?` placeholders in the SQL (see [Parameters](#parameters)).

### Transactions and statements

| Method | Result | Meaning |
|---|---|---|
| `startTransaction(options?: TransactionOptions)` | `Promise<Transaction>` | Start a transaction (default: READ COMMITTED, read/write, wait) |
| `prepare(transaction, sql)` | `Promise<Statement>` | Prepare a statement; release it with `statement.close()` when done |
| `clearStatementCache()` | `Promise<void>` | Release all statements in the statement cache |

### BLOB methods

| Method | Result | Meaning |
|---|---|---|
| `openBlob(transaction, blob: BlobId \| bigint)` | `Promise<BlobReader>` | Open a BLOB as a stream (BlobId from a query with `values: { blob: 'id' }`) |
| `readBlob(transaction, blob: BlobId \| bigint)` | `Promise<Buffer>` | Read a whole BLOB |
| `createBlob(transaction)` | `Promise<BlobWriter>` | Write a new BLOB piece by piece |

The transaction must stay open until reading has finished or the BlobId has been used.

### Other

| Method | Result | Meaning |
|---|---|---|
| `serverVersions()` | `Promise<string[]>` | Server version strings, e.g. `['LI-V5.0.4.1812 Firebird 5.0', …]` |
| `databaseInfo(items: number[], bufferLength = 1024)` | `Promise<Map<number, Buffer>>` | Information request (`isc_info_*`, `fb_info_*` from inf_pub.h); raw answer per item |
| `cancelOperation()` | `boolean` | Cancel the running operation (see [Cancellation](#cancellation-and-timeouts)); `false` if nothing is running |
| `detach()` | `Promise<void>` | Close the connection |
| `destroy()` | `void` | Close the connection immediately, without notifying the server |
| `dropDatabase()` | `Promise<void>` | Delete the attached database; this ends the connection |

### `QueryOptions extends ExecuteOptions`

| Option | Type | Meaning |
|---|---|---|
| `transaction` | `Transaction` | Existing transaction; without it each call runs in a transaction of its own |

---

## Transaction

| Member | Result | Meaning |
|---|---|---|
| `active` | `boolean` | `false` after `commit()` or `rollback()` |
| `commit()` | `Promise<void>` | Commit and end |
| `rollback()` | `Promise<void>` | Roll back and end |
| `commitRetaining()` | `Promise<void>` | Commit; the transaction stays open with a new snapshot |
| `rollbackRetaining()` | `Promise<void>` | Roll back; the transaction stays open |

### `TransactionOptions`

| Option | Type | Default | Meaning |
|---|---|---|---|
| `isolation` | `IsolationLevel` | `'read-committed'` | Isolation level |
| `readOnly` | `boolean` | `false` | Read only |
| `wait` | `boolean` | `true` | Wait on lock conflicts or fail immediately |
| `lockTimeout` | `number` (s) | – | Maximum wait on lock conflicts (requires `wait`) |
| `autoUndo` | `boolean` | `true` | Keep an undo log; `false` speeds up large bulk changes |

### `IsolationLevel`

| Value | SQL | Meaning |
|---|---|---|
| `'read-committed'` | READ COMMITTED RECORD_VERSION | Sees committed changes, reads the latest committed version |
| `'read-committed-no-record-version'` | READ COMMITTED NO RECORD_VERSION | Waits for uncommitted versions |
| `'read-committed-read-consistency'` | READ COMMITTED READ CONSISTENCY | Firebird 4 and later: each statement sees a stable snapshot |
| `'snapshot'` | SNAPSHOT (concurrency) | Stable snapshot from the start of the transaction |
| `'snapshot-table-stability'` | SNAPSHOT TABLE STABILITY (consistency) | Locks the tables it reads |

---

## Statement

Prepared statement from `attachment.prepare(transaction, sql)`. Can be executed many times, also in other
transactions of the same connection.

| Member | Type / result | Meaning |
|---|---|---|
| `sql` | `string` | SQL text |
| `kind` | `StatementKind` | Kind of statement |
| `columns` | `readonly ColumnInfo[]` | Result columns |
| `parameters` | `readonly ColumnInfo[]` | Parameters (`?`) |
| `closed` | `boolean` | Released? |
| `execute<R>(transaction, params?, options?: ExecuteOptions)` | `Promise<QueryResult<R>>` | Execute and fetch all rows |
| `executeColumnar(transaction, params?, options?: ExecuteOptions)` | `Promise<ColumnarResult>` | Execute, all rows column by column |
| `openCursor<R>(transaction, params?, options?: CursorOptions)` | `Promise<Cursor<R>>` | Execute and open a cursor; cannot be executed again until the cursor is closed |
| `openReader(transaction, params?, options?: ReaderOptions)` | `Promise<RowReader>` | Execute and open a RowReader |
| `executeBatch(transaction, rows, options?: BatchOptions)` | `Promise<BatchResult>` | Execute for many parameter rows ([Batch](#batch)) |
| `close()` | `Promise<void>` | Release on the server (an open cursor is closed) |

### `StatementKind`

`'select'`, `'insert'`, `'update'`, `'delete'`, `'ddl'`, `'get-segment'`, `'put-segment'`, `'execute-procedure'`,
`'start-transaction'`, `'commit'`, `'rollback'`, `'select-for-update'`, `'set-generator'`, `'savepoint'`, `'unknown'`.

---

## Execution options

### `ExecuteOptions`

| Option | Type | Default | Meaning |
|---|---|---|---|
| `rowMode` | `'objects' \| 'arrays'` | `'objects'` | Rows as objects keyed by column name, or as arrays |
| `fetchSize` | `number` | adaptive | Rows per `op_fetch`: as many as fit in 1 MiB, at most 1,000, at least 10 (like fbclient) |
| `values` | `Partial<ValueOptions>` | connection | Different value representation for this call |
| `timeout` | `number` (ms) | `statementTimeout` | Execution timeout (Firebird 4 and later); `0` = none |
| `signal` | `AbortSignal` | – | Cancellation from outside; for cursors until they are closed |

### `CursorOptions extends ExecuteOptions`

| Option | Type | Default | Meaning |
|---|---|---|---|
| `maxBuffered` | `number` | `2 × fetchSize` | Maximum number of unread rows in memory before more are requested |

### `ReaderOptions = Omit<CursorOptions, 'rowMode'>`

---

## Results

### `QueryResult<R = Record<string, unknown>>`

| Field | Type | Meaning |
|---|---|---|
| `columns` | `ColumnInfo[]` | Result columns |
| `rows` | `R[]` | Rows (objects or arrays depending on `rowMode`) |
| `rowsAffected` | `number \| undefined` | Changed rows for INSERT, UPDATE, DELETE, MERGE, UPDATE OR INSERT; otherwise `undefined` |

With `RETURNING`, `rows` holds the returned values.

### `ColumnInfo`

Description of a result column or a parameter.

| Field | Type | Meaning |
|---|---|---|
| `name` | `string` | Column name in the result (alias, otherwise field name) |
| `field` | `string` | Field name in the table (empty for expressions) |
| `relation` | `string` | Table |
| `owner` | `string` | Owner of the table |
| `type` | `string` | SQL type as text, e.g. `'VARCHAR'`, `'NUMERIC'`, `'TIMESTAMP WITH TIME ZONE'` |
| `sqlType` | `number` | SQL type number (`SQL_*` from sqlda_pub.h, without the null bit) |
| `nullable` | `boolean` | May be NULL |
| `scale` | `number` | Scale (≤ 0) for NUMERIC/DECIMAL |
| `length` | `number` | Length in bytes |
| `subType` | `number` | BLOB subtype |
| `charset` | `string \| undefined` | Character set of text and text BLOBs, e.g. `'UTF8'` |

---

## Cursor

`Cursor<R>` from `openCursor`: rows arrive in blocks, the next block is prefetched, and at most `maxBuffered` unread
rows are held in memory. Memory use does not depend on the number of rows.

| Member | Result | Meaning |
|---|---|---|
| `columns` | `readonly ColumnInfo[]` | Result columns |
| `for await (const row of cursor)` | `R` | Row by row |
| `batches()` | `AsyncIterable<R[]>` | Blocks of rows (a stream with backpressure) |
| `nextRows()` | `Promise<R[] \| undefined>` | All rows received so far (at least one); `undefined` at the end |
| `close()` | `Promise<void>` | Close; unread rows are discarded |

The cursor closes itself at the end, on `break` in `for await` and after an error. When opened through
`attachment.openCursor` it then also releases the statement and ends its own transaction (commit; rollback after a
read error).

---

## RowReader and RowView

`RowReader` from `openReader`: like a cursor, but without one object per row. Rows stay raw in memory and a single
`RowView` decodes values only when they are accessed. The fastest way to read large results.

```ts
for await (const row of await db.openReader('SELECT id, name FROM customers')) {
  const id = row.getNumber(0);
  const name = row.isNull(1) ? null : row.getString(1);
}
// or block by block: for await (const view of reader.batches()) while (view.next()) { … }
```

| `RowReader` | Result | Meaning |
|---|---|---|
| `columns` | `readonly ColumnInfo[]` | Result columns |
| `for await (const row of reader)` | `RowView` | The same RowView, positioned on the next row each time |
| `batches()` | `AsyncIterable<RowView>` | Per block the same RowView before the first row; advance with `view.next()` |
| `close()` | `Promise<void>` | Close |

### `RowView`

Values are valid only until the reader moves to the next row. Getters take the column index (from 0). Typed getters
throw on NULL (check `isNull` first) and do not convert text to numbers.

| Method | Result | Meaning |
|---|---|---|
| `columns` | `readonly { name: string, … }[]` | Columns |
| `next()` | `boolean` | Move to the next row of the current block (only with `batches()`); `false` at the end of the block |
| `indexOf(name)` | `number` | Index of the column (the first one for duplicate names), `-1` if there is none |
| `isNull(i)` | `boolean` | Value is NULL |
| `getNumber(i)` | `number` | Integer and floating point types, NUMERIC/DECIMAL, DECFLOAT (rounded above 2^53) |
| `getBigInt(i)` | `bigint` | Integer (SMALLINT to INT128, without scale) |
| `getString(i)` | `string` | CHAR, VARCHAR, text BLOB; other types in their text form |
| `getBoolean(i)` | `boolean` | BOOLEAN |
| `getDate(i)` | `Date` | DATE, TIMESTAMP (local wall time); WITH TIME ZONE as an instant |
| `getValue(i)` | `unknown` | Value as in row mode (the call's value options), BLOBs with content |
| `toArray()` | `unknown[]` | Whole row as with `rowMode: 'arrays'` |
| `toObject()` | `Record<string, unknown>` | Whole row as with `rowMode: 'objects'` |

---

## Columnar mode

`queryColumnar` and `statement.executeColumnar` return a `ColumnarResult`:

| Field | Type | Meaning |
|---|---|---|
| `columns` | `ColumnInfo[]` | Result columns |
| `rowCount` | `number` | Number of rows |
| `vectors` | `ColumnVector[]` | One vector per column with `rowCount` values |

All vectors have `length`, `nulls: Uint8Array | undefined` (1 = NULL; `undefined` when the column contains no NULLs),
`isNull(i)` and `get(i)` (the value or `null`).

| Class | `type` | Values | SQL types |
|---|---|---|---|
| `Int32Vector` | `'int32'` | `values: Int32Array` | SMALLINT, INTEGER (without scale) |
| `Int64Vector` | `'int64'` | `values: BigInt64Array` | BIGINT (without scale) |
| `Float64Vector` | `'float64'` | `values: Float64Array` | FLOAT, DOUBLE PRECISION; NUMERIC/DECIMAL with `numeric: 'number'` (default) |
| `BooleanVector` | `'boolean'` | `values: Uint8Array` (0/1) | BOOLEAN |
| `EpochVector` | `'date' \| 'timestamp'` | `values: Float64Array` (ms since 1970, wall time as UTC); `getDate(i)` as a local Date | DATE, TIMESTAMP |
| `StringVector` | `'string'` | `data: Buffer`, `offsets: Int32Array`; value i in `[offsets[i], offsets[i + 1])` | CHAR, VARCHAR (except OCTETS) |
| `ValueVector` | `'value'` | `values: unknown[]` (as in row mode) | all other types |

`ColumnVector` is the union of these classes; distinguish them by `vector.type`.

---

## Values and parameters

### `ValueOptions`

Representation of values in results; set on `connect` (`values`) or per call (`ExecuteOptions.values`).

| Option | Values | Default | Meaning |
|---|---|---|---|
| `bigint` | `'auto' \| 'bigint' \| 'string'` | `'auto'` | BIGINT: `'auto'` = `number` up to ±2^53, `bigint` above |
| `int128` | `'string' \| 'bigint'` | `'string'` | INT128 without scale |
| `numeric` | `'number' \| 'string' \| 'scaled'` | `'number'` | NUMERIC/DECIMAL: rounded, exact as text with `scale` decimal places, or `ScaledInteger` |
| `decfloat` | `'string' \| 'object'` | `'string'` | DECFLOAT: lossless text (e.g. `'1.00'`) or `DecFloat` |
| `dateTime` | `'date' \| 'epoch' \| 'string'` | `'date'` | DATE/TIMESTAMP as `Date` (local wall time), milliseconds (wall time as UTC) or text with 100 µs precision; TIME as text with `'date'` |
| `blob` | `'content' \| 'id'` | `'content'` | Load BLOB content (text BLOB as `string`, otherwise `Buffer`) or return a `BlobId` |

`DEFAULT_VALUE_OPTIONS` holds the defaults. Time zone types always arrive as `ZonedValue` with `utc` in the chosen
form. Full table of all SQL types: [README](../README.en.md), section “Usage”, value representation.

### Value types

| Type | Fields | Meaning |
|---|---|---|
| `BlobId` | `id: bigint`, `subType: number`, `charset: number` | Reference to a BLOB (with `values: { blob: 'id' }` or from `BlobWriter.close()`) |
| `ScaledInteger` | `value: bigint`, `scale: number` | Exact NUMERIC: value = `value × 10^scale` |
| `ZonedValue<T>` | `utc: T`, `timeZone: string` | Value WITH TIME ZONE: instant and zone (e.g. `'Europe/Berlin'`) |
| `DecFloat` | `sign: 0 \| 1`, `coefficient: string`, `exponent: number`, `special?: 'NaN' \| 'sNaN' \| 'Infinity'` | DECFLOAT as an object |

### Parameters

Accepted JS values: `number`, `bigint`, `string`, `boolean`, `Date`, `Buffer`/`Uint8Array`, `BlobId`, `null`, and for
BLOB columns a `Readable` or `AsyncIterable<Uint8Array>` (streamed).

- If a value fits the described type exactly, it is sent in that type (e.g. `12.5` for NUMERIC(18,4) as a scaled
  integer when its decimal form fits the scale).
- Otherwise it is sent as text and the server converts it (e.g. `1.005` for NUMERIC(9,2), or text for DATE).
- Strings and buffers for BLOB columns are created as BLOBs before execution.

---

## BLOBs

### `BlobReader`

From `attachment.openBlob`. Returns chunks of up to 64 KiB; up to 8 read requests are in flight at once.

| Member | Result | Meaning |
|---|---|---|
| `for await (const chunk of reader)` | `Buffer` | Chunk by chunk; closes itself at the end or on `break` |
| `read()` | `Promise<Buffer \| undefined>` | Next chunk; `undefined` at the end |
| `readAll()` | `Promise<Buffer>` | Read all the rest |
| `stream()` | `Readable` | As a Node Readable with backpressure |
| `close()` | `Promise<void>` | Close; unread data is discarded |

### `BlobWriter`

From `attachment.createBlob`. Writes in packets of 256 KiB with at most 2 MiB unacknowledged in flight.

| Method | Result | Meaning |
|---|---|---|
| `write(data: Uint8Array \| string)` | `Promise<void>` | Append data (text as UTF-8) |
| `close()` | `Promise<BlobId>` | Send everything and close; the BlobId can be used as a parameter (in the same transaction) |
| `cancel()` | `Promise<void>` | Discard the BLOB |

---

## Batch

`attachment.executeBatch(sql, rows, options)` or `statement.executeBatch(transaction, rows, options)`: one statement
(INSERT, UPDATE, DELETE, EXECUTE PROCEDURE without output) for many parameter rows. From Firebird 4 on it uses the
server's batch API (few round trips, up to 16 MiB per execution, larger batches are split); on Firebird 3 it runs row
by row with the same result. Statements that return rows (SELECT, RETURNING) are not allowed.

### `BatchOptions`

| Option | Type | Default | Meaning |
|---|---|---|---|
| `continueOnError` | `boolean` | `false` | Continue after failed rows and report the errors in the result; otherwise `BatchError` on the first one (rows before it have been executed, not committed) |
| `detailedErrors` | `number` | `64` (at most 256) | Errors for which the server returns the full status vector |

### `BatchResult`

| Field | Type | Meaning |
|---|---|---|
| `rowCount` | `number` | Rows executed (fewer than passed after an abort) |
| `rowsAffected` | `number[]` | Changed records per row; `-1` = failed, `-2` = no information |
| `errors` | `BatchRowError[]` | Failed rows |

### `BatchRowError`

| Field | Type | Meaning |
|---|---|---|
| `index` | `number` | Index of the row in the array passed in |
| `error` | `FirebirdError \| undefined` | The error; `undefined` when the server reports only the position (more than `detailedErrors` errors) |

---

## Pool

### `createPool(options: PoolOptions): Pool`

Connections are opened on demand. Once `max` is reached, further requests wait in order.

### `PoolOptions extends ConnectOptions`

| Option | Type | Default | Meaning |
|---|---|---|---|
| `max` | `number` | `10` | Maximum number of connections |
| `min` | `number` | `0` | Connections kept open even when idle |
| `idleTimeout` | `number` (ms) | `30000` | Idle connections above `min` are closed after this time; `0` = never |
| `acquireTimeout` | `number` (ms) | `0` (unlimited) | Maximum wait for a free connection |

### `Pool`

| Method | Result | Meaning |
|---|---|---|
| `withConnection(fn: (db: Attachment) => Promise<T>)` | `Promise<T>` | `fn` with a borrowed connection; returned afterwards, also on errors |
| `query<R>(sql, params?, options?)` | `Promise<QueryResult<R>>` | Query on a borrowed connection (in its own transaction) |
| `executeBatch(sql, rows, options?: BatchOptions)` | `Promise<BatchResult>` | Batch on a borrowed connection |
| `transaction(fn: (db, tx) => Promise<T>, options?: TransactionOptions)` | `Promise<T>` | `fn` inside a transaction: commit on success, otherwise rollback |
| `acquire()` | `Promise<Attachment>` | Borrow a connection; give it back with `release()` |
| `release(db)` | `Promise<void>` | Return a connection |
| `stats` | `{ total, idle, waiting }` | Total connections, idle ones, waiting requests |
| `close()` | `Promise<void>` | Waiting requests fail, idle connections are closed, borrowed ones when returned |

On return the pool rolls back open transactions of the connection. It discards closed or broken connections.
Prepared statements (`statementCache`) stay with their connection.

---

## Cancellation and timeouts

- **`signal: AbortSignal`** (in `ExecuteOptions`): on abort the driver sends `op_cancel`; the statement ends with
  `FirebirdError`, `symbol === 'cancelled'`. An open cursor also ends at its next read.
  Example: `{ signal: AbortSignal.timeout(5000) }`.
- **`attachment.cancelOperation()`**: cancels the connection's running operation; `false` if nothing is running.
- **`timeout`** (ms, in `ExecuteOptions`) or **`statementTimeout`** (on `connect`): timeout enforced by the server
  (Firebird 4 and later), error `req_stmt_timeout`. On Firebird 3 the driver throws instead of silently ignoring it.

---

## Errors

### `FirebirdError extends Error`

An error reported by the server.

| Field | Type | Meaning |
|---|---|---|
| `message` | `string` | Readable text from the server's messages |
| `gdscode` | `number` | First error code, e.g. `335544472` |
| `gdscodes` | `number[]` | All error codes in order |
| `symbol` | `string` | Symbol of the first code without `isc_`, e.g. `'login'`, `'unique_key_violation'`; empty if unknown |
| `sqlState` | `string` | SQLSTATE, e.g. `'42S02'` |
| `sqlCode` | `number` | SQLCODE |
| `args` | `(string \| number)[]` | Arguments of all error codes |
| `warnings` | `string[]` | Warnings that came with the error |
| `status` | `StatusItem[]` | Full status vector (`{ type, value }` per entry) |

### Other error classes

| Class | When |
|---|---|
| `BatchError extends FirebirdError` | `executeBatch` without `continueOnError` and a failed row; `index` = first failed row, `result` = `BatchResult` |
| `ConnectionError extends Error` | Network errors: connect, lost connection, timeout (`cause` holds the original error) |
| `ProtocolError extends Error` | Unexpected answer from the server (a bug in the driver or the protocol) |
| `TypeError`, `RangeError` | Wrong arguments, e.g. missing user, wrong number of parameters, unsupported parameter type |

### `gdsCode(symbol: string): number | undefined`

Error code for a symbol, e.g. `gdsCode('unique_key_violation')`, to compare with `error.gdscode`.
