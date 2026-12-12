# fastfirebird

[Deutsch](README.md) · **English** · Website: [qzconnor.github.io/fastfirebird](https://qzconnor.github.io/fastfirebird/en/)

Firebird client for Node.js that speaks the wire protocol directly (no fbclient, no native addons).
Goals, rules and milestones: [HANDOVER.md](HANDOVER.md) (German). Measurements: [BENCHMARKS.md](BENCHMARKS.md) (German).

Status: milestone M7. The driver connects (Srp256, Srp, Legacy_Auth), encrypts the wire (ChaCha64, ChaCha, Arc4) and
compresses it on request (zlib), runs SQL with parameters in transactions and reads every data type of Firebird 3 to 5:
as objects, as arrays, through cursors with prefetch, through a row view without one object per row, or column by
column in typed arrays. BLOBs can be read and written as streams, many parameter rows can be run through the batch
API, running statements can be cancelled and given timeouts; for server applications there is a connection pool. It
works against servers with an unchanged firebird.conf (WireCrypt = Required). The correctness oracle matches the .NET
driver field by field. Runnable examples: [examples/](examples/), every function and option:
[API reference](docs/API.en.md).

## Installation

```sh
npm install fastfirebird
```

Node 22 or later, no runtime dependencies, ESM and CommonJS with types. Tested against Firebird 3.0, 4.0 and 5.0.
Changes: [CHANGELOG.md](CHANGELOG.md).

## Development requirements

- Node 24 (tests also on Node 22), .NET SDK 10, Docker Desktop (on Windows with the WSL2 backend)
- `npm ci`

## Usage (as of M7)

```ts
import { connect, FirebirdError } from 'fastfirebird';

const db = await connect({ host: 'localhost', port: 3050, database: '/data/test.fdb', user: 'SYSDBA', password: 'masterkey' });

// A transaction of its own per call (commit on success, rollback on error)
const { rows } = await db.query('SELECT id, name FROM customers WHERE city = ?', ['Cologne']); // [{ ID: 1, NAME: '...' }]
const { rowsAffected } = await db.query('UPDATE customers SET active = ? WHERE id = ?', [true, 1]);

// Explicit transaction, prepared statement, rows as arrays
const tx = await db.startTransaction({ isolation: 'snapshot' }); // default: 'read-committed'
const st = await db.prepare(tx, 'INSERT INTO log (ts, text, data) VALUES (?, ?, ?) RETURNING id');
const { rows: [[id]] } = await st.execute<unknown[]>(tx, [new Date(), 'Text', Buffer.from([1, 2])], { rowMode: 'arrays' });
await st.close();
await tx.commit();

try {
  await db.query('SELECT * FROM does_not_exist');
} catch (e) {
  if (e instanceof FirebirdError) console.log(e.gdscode, e.symbol, e.sqlState, e.message); // 335544569 dsql_error 42S02 ...
}
await db.detach();
```

Large results: cursors with prefetch and backpressure (at most `maxBuffered` unread rows, default 2 × `fetchSize`;
`fetchSize` like fbclient up to 1,000 rows or 1 MiB per block), row view and columnar mode:

```ts
// Cursor: rows as objects or arrays, one by one or in blocks (cursor.batches(), cursor.nextRows())
for await (const row of await db.openCursor<unknown[]>('SELECT id, name FROM customers', [], { rowMode: 'arrays' })) {
  if (row[0] === 42) break; // break closes the cursor, the statement and its own transaction
}

// Row view: one object for all rows, values decoded only when accessed
const reader = await db.openReader('SELECT id, name, birthday FROM customers');
for await (const row of reader.batches()) {
  while (row.next()) {
    const id = row.getNumber(0);
    const name = row.isNull(1) ? null : row.getString(1);
    const day = row.isNull(2) ? null : row.getDate(2); // also getBigInt, getBoolean, getValue, toArray, toObject
  }
}

// Columnar mode: one typed array per column (int32, int64, float64, boolean, date/timestamp as ms, string as bytes)
const { rowCount, vectors } = await db.queryColumnar('SELECT id, amount, name FROM bookings');
const amount = vectors[1]; // Float64Vector: amount.values[i], amount.isNull(i), amount.get(i)
```

Options on `connect`: `statementCache: n` keeps up to n prepared statements per connection for `query`,
`queryColumnar`, `openCursor` and `openReader` (LRU by SQL text, default 0 = off). Caution: in Firebird prepared
statements hold existence locks on their tables; `DROP TABLE` from another connection waits until they are released
(`db.clearStatementCache()`). Before DDL on the same connection the driver clears the cache itself. `codegen: false`
turns off the row decoders built with `new Function` (Content Security Policy).

Wire encryption and compression like `WireCrypt`, `WireCryptPlugin` and `WireCompression` in firebird.conf:

```ts
const db = await connect({
  ...target,
  wireCrypt: 'required',          // default 'enabled': encrypt when the server allows it; 'disabled': never
  wireCryptPlugins: ['ChaCha64'], // default ChaCha64, ChaCha, Arc4 (FB 3 only supports Arc4)
  wireCompression: true,          // default false
});
console.log(db.wireCryptPlugin, db.wireCompression); // 'ChaCha64' true
```

Encryption uses the session key of the Srp login; Legacy_Auth provides none, so the wire then stays unencrypted (with
`'required'` the connection fails). `'disabled'` fails against servers with `WireCrypt = Required`, the Firebird
default.

Value representation (option `values` on `connect` or per call):

| Type | Default | Alternatives |
|---|---|---|
| SMALLINT, INTEGER | `number` | |
| BIGINT | `number` up to ±2^53, `bigint` above | `bigint: 'bigint' \| 'string'` |
| INT128 | `string` | `int128: 'bigint'` |
| NUMERIC/DECIMAL | `number` | `numeric: 'string'` (exactly `scale` decimal places) \| `'scaled'` (`{ value: bigint, scale }`) |
| DECFLOAT | `string` (lossless, e.g. `"1.00"`, `"1E-398"`) | `decfloat: 'object'` |
| FLOAT, DOUBLE PRECISION | `number` | |
| BOOLEAN | `boolean` | |
| CHAR, VARCHAR, text BLOB | `string` (CHAR with padding) | |
| OCTETS, BINARY, binary BLOB | `Buffer` | |
| DATE, TIMESTAMP | `Date` (local wall time) | `dateTime: 'epoch'` (ms, wall time as UTC) \| `'string'` (100 µs precision) |
| TIME | `"HH:MM:SS.ffff"` | `dateTime: 'epoch'` (ms since midnight) |
| … WITH TIME ZONE | `{ utc, timeZone }` with `utc` as above, as an instant | |

Parameters: `number`, `bigint`, `string`, `boolean`, `Date`, `Buffer`/`Uint8Array`, `null`. If a value does not fit the
described type exactly (e.g. `1.005` for NUMERIC(9,2) or text for DATE), it is sent as text and the server converts
it. Strings and buffers for BLOB parameters are created as BLOBs, a `Readable` or `AsyncIterable<Uint8Array>` is
streamed. NUMERIC values such as `12.5` are sent exactly as a scaled integer when their decimal form fits the scale.

BLOBs as streams (several read requests in flight, writing in packets with a bounded window):

```ts
const tx = await db.startTransaction();
const { rows } = await db.query('SELECT DATA FROM DOCUMENT WHERE ID = ?', [1], { transaction: tx, values: { blob: 'id' } });
for await (const chunk of await db.openBlob(tx, rows[0].DATA)) hash.update(chunk); // or (await db.openBlob(…)).stream()

const writer = await db.createBlob(tx);
await writer.write(part1);
await writer.write(part2);
await db.query('INSERT INTO DOCUMENT (ID, DATA) VALUES (?, ?)', [2, await writer.close()], { transaction: tx });
await db.query('INSERT INTO DOCUMENT (ID, DATA) VALUES (?, ?)', [3, fs.createReadStream('file.bin')], { transaction: tx });
await tx.commit();
```

Batch (from Firebird 4 on via `op_batch_*`, one round trip per block; on Firebird 3 row by row with the same result):

```ts
const result = await db.executeBatch('INSERT INTO T (ID, NAME) VALUES (?, ?)', rows, { continueOnError: true });
result.rowsAffected; // 1 per row, or -1 on errors
result.errors;       // [{ index, error: FirebirdError }]
// without continueOnError: BatchError on the first failed row (error.index, error.result)
```

Cancellation and timeouts:

```ts
await db.query(sql, [], { signal: AbortSignal.timeout(5000) }); // FirebirdError, symbol 'cancelled'
db.cancelOperation();                                           // cancels the running operation
await db.query(sql, [], { timeout: 2000 });                      // FB 4 and later: isc_req_stmt_timeout
const limited = await connect({ ...target, statementTimeout: 30_000 }); // default per execution
```

Pool (connections are opened on demand, at most `max`; further requests wait in order):

```ts
import { createPool } from 'fastfirebird';

const pool = createPool({ ...target, max: 10, idleTimeout: 30_000, acquireTimeout: 5_000, statementCache: 32 });
const { rows } = await pool.query('SELECT name FROM customers WHERE id = ?', [1]);  // borrows, queries, returns
await pool.executeBatch('INSERT INTO log (text) VALUES (?)', [['a'], ['b']]);
await pool.transaction(async (db, tx) => {                                          // commit on success, else rollback
  await db.query('UPDATE account SET balance = balance - ? WHERE id = ?', [10, 1], { transaction: tx });
  await db.query('UPDATE account SET balance = balance + ? WHERE id = ?', [10, 2], { transaction: tx });
});
await pool.withConnection(async (db) => { /* any work with one connection */ });
await pool.close();
```

On return the pool rolls back open transactions of the connection; it discards closed or broken connections and opens
new ones when needed. `min` connections stay open even when idle, the others are closed after `idleTimeout`. Prepared
statements (`statementCache`) stay with their connection in the pool.

## Documentation website

```sh
npm run docs   # docs/site/index.html (German) and docs/site/en/index.html (English) from the READMEs, docs/ and examples/
```

No dependencies; the page also works straight from the file system. On GitHub the workflow
`.github/workflows/pages.yml` publishes it on every push to `main`.

## Tests

```sh
npm test                          # unit and integration tests; unreachable test servers are skipped
FFB_REQUIRE_SERVERS=1 npm test    # integration tests must run (start the servers first with npm run db:up)
node scripts/gen-messages.ts      # regenerate src/errors/messages.ts from the Firebird sources (see file header)
node scripts/gen-timezones.ts     # regenerate src/types/timezones.ts from TimeZones.h
```

## Servers

```sh
npm run db:up      # Firebird 3.0.14 / 4.0.7 / 5.0.4 on ports 3053 / 3054 / 3055, plus 5.0.4 with factory settings on 3056
npm run db:down
```

The servers on 3053 to 3055 allow encryption but do not require it (`WireCrypt = Enabled`, so the client chooses, as in
the benchmarks); the server on 3056 runs with an unchanged firebird.conf (`WireCrypt = Required`).

## Benchmarks

```sh
npm run bench:setup-tools   # Firebird 5 client library for node-firebird-driver-native into .tools/
npm run bench:quick         # small data sets, to check the infrastructure
npm run bench               # full run on this host, updates BENCHMARKS.md
npm run bench:all           # plus the same run in WSL2 (Windows only)
npm run bench:report        # regenerate BENCHMARKS.md from bench/results/*.json
```

The runner creates the benchmark database on the first run (`bench/sql/generate.sql`, about 75 s) and recreates it
when the generator or the scenarios change. Options are listed at the top of [bench/runner.ts](bench/runner.ts).

### WSL2

Once, without root: `npm run bench:setup-wsl` (or in WSL `bash bench/setup/wsl.sh`). The script installs Node and .NET
in the home directory and creates the working copy `~/fastfirebird`, which fetches the **committed** state of this repo
via git. The comparison driver node-firebird-driver-native needs `build-essential` (native addon) and `libtommath1`
(required by libfbclient) in WSL: `sudo apt install build-essential libtommath1`. If one of them is missing, it shows
up as n/a.

## Correctness oracle

```sh
npm run oracle:dotnet -- --server fb5 --out test/oracle/expected/fb5.json
```

Runs `test/oracle/queries.json` with the .NET driver and writes the normal form described in HANDOVER.md.
`test/oracle/oracle.test.ts` (part of `npm test`) runs the same queries with fastfirebird and compares field by field;
values that FirebirdClient does not return (zones with a fixed offset) are checked by hand in `test/oracle/manual.json`.

## License

[MIT](LICENSE). The error message texts in `src/errors/messages.ts` come from the Firebird project; origin and license
notes in [NOTICE](NOTICE).
