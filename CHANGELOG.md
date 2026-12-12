# Changelog

## 0.1.0 (unreleased)

First public version. Pure TypeScript Firebird client for Node.js ≥ 22 that speaks the wire protocol directly
(no fbclient, no native addons, no runtime dependencies).

- **Connect:** protocol 13 to 18 (Firebird 3, 4, 5), authentication Srp256, Srp and Legacy_Auth, wire encryption
  ChaCha64, ChaCha and Arc4, zlib wire compression, `createDatabase`, `dropDatabase`, database info.
- **SQL:** prepared statements with parameters, transactions with all isolation levels, statement cache (LRU),
  all Firebird 3 to 5 data types (INT128, DECFLOAT, time zones, BOOLEAN, BLOBs) with configurable value
  representation.
- **Large results:** cursor with prefetch and backpressure, `RowReader` without one object per row, columnar mode
  with typed arrays; fetch size like fbclient (up to 1,000 rows or 1 MiB per block).
- **BLOBs:** streaming reads (several requests in flight) and writes (packets with a bounded window).
- **Batch API** (Firebird 4+, row by row with the same result on Firebird 3), per-row errors.
- **Pool** with min/max, idle and acquire timeouts; cancellation via `AbortSignal` and server-side statement
  timeouts.
- **Benchmarks** against the .NET provider (FirebirdClient 10.3), node-firebird and node-firebird-driver-native on
  Windows and WSL2: faster than the .NET provider in every scenario (see BENCHMARKS.md).
