# Examples

[Deutsch](README.md)

Runnable against a server of your own, e.g. the test server from `docker-compose.yml`:

```sh
FB_HOST=localhost FB_PORT=3055 FB_DATABASE=/var/lib/firebird/data/test.fdb ISC_USER=SYSDBA ISC_PASSWORD=masterkey \
  node examples/01-abfragen.ts
```

In Git Bash on Windows also set `MSYS2_ENV_CONV_EXCL=FB_DATABASE`, otherwise the database path is rewritten into a
Windows path. In your own projects import from `fastfirebird` instead of `../src/index.ts`. The comments in the
examples are in German.

| File | Content |
|---|---|
| `01-abfragen.ts` | Connecting, parameters, transactions, value representation |
| `02-cursor.ts` | Large results with cursor, RowReader and columnar mode |
| `03-blobs.ts` | Reading and writing BLOBs as streams |
| `04-batch.ts` | Many rows through the batch API, errors per row |
| `05-pool.ts` | Connection pool, cancellation and timeouts |
