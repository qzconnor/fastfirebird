// Vergleichstreiber node-firebird (reines JS, Wire-Protokoll).
//
// Abweichung: node-firebird 2.25.0 kann sich gegen FB 5 nicht ohne Wire Encryption anmelden
// (bei op_accept_data schickt es in op_cont_auth erneut den öffentlichen SRP-Schlüssel statt
// des Beweises; der Server antwortet "Unavailable database"). B1–B7 laufen deshalb mit der
// Standardverschlüsselung des Treibers (ChaCha64), B8 wie vorgesehen mit Arc4.

import { createRequire } from 'node:module';
import { crc32 } from 'node:zlib';
import { type Checksum, ColumnHasher, checksumOf } from '../checksum.ts';
import { b7Ids, blobBytes, columns, type Mode, param, type ScenarioId, server, sql, text } from '../config.ts';
import { type Driver, type ScenarioImpl, WIRE_SQL, type WireInfo } from './types.ts';

const require = createRequire(import.meta.url);
// biome-ignore lint/suspicious/noExplicitAny: Treiber ohne passende Typen für alle Pfade
const Firebird: any = require('node-firebird');
const version: string = require('node-firebird/package.json').version;

const ENCRYPTION_NOTE = 'verschlüsselt (ChaCha64): node-firebird scheitert bei WireCrypt=Disabled';

// biome-ignore lint/suspicious/noExplicitAny: siehe oben
type Db = any;

function options(extra: Record<string, unknown> = {}) {
  return {
    host: server.host,
    port: server.port,
    database: server.database,
    user: server.user,
    password: server.password,
    encoding: server.charset,
    // Dokumentierte Leistungsoptionen des Treibers (statementCacheSize nur in B2/B7, siehe dort):
    blobChunkSize: 65535, // B6: maximale Segmentgröße beim Schreiben
    blobReadChunkSize: 65535, // B6: maximale Segmentgröße beim Lesen
    ...extra,
  };
}

const READ = () => Firebird.ISOLATION_READ_COMMITTED_READ_ONLY;
const WRITE = () => Firebird.ISOLATION_REPEATABLE_READ;

async function wire(db: Db): Promise<WireInfo> {
  const [r] = await db.queryAsync(WIRE_SQL, []);
  return { encrypted: r.ENCRYPTED, plugin: r.PLUGIN, compressed: r.COMPRESSED, engine: r.ENGINE };
}

async function readBlob(fn: (cb: (err: Error | null, name: string, e: NodeJS.EventEmitter) => void) => void) {
  return new Promise<{ len: number; crc: number }>((resolve, reject) => {
    fn((err, _name, e) => {
      if (err) return reject(err);
      let len = 0;
      let crc = 0;
      e.on('data', (chunk: Buffer) => {
        len += chunk.length;
        crc = crc32(chunk, crc);
      });
      e.on('end', () => resolve({ len, crc }));
      e.on('error', reject);
    });
  });
}

/** B3/B4/B8: Ergebnis vollständig lesen. */
function readScenario(id: 'B3' | 'B4' | 'B8', mode: Mode): ScenarioImpl {
  const dataId = id === 'B8' ? 'B3' : id;
  const query = sql(dataId);
  const cols = columns(dataId);
  const keys = cols.map((c) => c.name);
  const extra = id === 'B8' ? { wireCrypt: Firebird.WIRE_CRYPT_REQUIRED, wireCryptPlugin: 'Arc4' } : {};
  let db: Db;
  return {
    note: id === 'B8' ? undefined : ENCRYPTION_NOTE,
    async setup() {
      db = await Firebird.attachAsync(options(extra));
      return wire(db);
    },
    async run() {
      const tx = await db.transactionAsync(READ());
      const h = new ColumnHasher(cols);
      if (mode === 'cursor') {
        await tx.sequentiallyAsync(query, [], (row: unknown[]) => h.array(row), true);
      } else if (mode === 'arrays') {
        const rows: unknown[][] = await tx.executeAsync(query, []);
        for (const row of rows) h.array(row);
      } else {
        const rows: Record<string, unknown>[] = await tx.queryAsync(query, []);
        for (const row of rows) h.object(row, keys);
      }
      await tx.commitAsync();
      return h.result();
    },
    async teardown() {
      await db.detachAsync();
    },
  };
}

export const driver: Driver = {
  name: 'node-firebird',
  version,
  modes: {
    B1: ['connect'],
    B2: ['arrays'],
    B3: ['cursor', 'arrays', 'objects'],
    B4: ['cursor', 'arrays'],
    B5: ['batch'],
    B6w: ['stream'],
    B6r: ['stream'],
    B7: ['arrays'],
    B8: ['cursor'],
  },
  create(id: ScenarioId, mode: Mode) {
    switch (id) {
      case 'B1': {
        const n = param('B1', 'connects');
        return {
          note: ENCRYPTION_NOTE,
          async setup() {
            const db = await Firebird.attachAsync(options());
            const w = await wire(db);
            await db.detachAsync();
            return w;
          },
          async run() {
            let ok = 0;
            for (let i = 0; i < n; i++) {
              const db = await Firebird.attachAsync(options());
              await db.detachAsync();
              ok++;
            }
            return checksumOf(ok);
          },
          async teardown() {},
        };
      }

      case 'B2': {
        const n = param('B2', 'executions');
        const query = sql('B2');
        let db: Db;
        return {
          note: ENCRYPTION_NOTE,
          async setup() {
            // Statement-Cache: wiederholte Ausführung ohne erneutes Prepare (entspricht FbCommand.Prepare).
            db = await Firebird.attachAsync(options({ statementCacheSize: 16 }));
            return wire(db);
          },
          async run() {
            const tx = await db.transactionAsync(READ());
            let sum = 0;
            for (let i = 0; i < n; i++) {
              const rows: unknown[][] = await tx.executeAsync(query, []);
              sum += rows[0][0] as number;
            }
            await tx.commitAsync();
            return checksumOf(n, sum);
          },
          async teardown() {
            await db.detachAsync();
          },
        };
      }

      case 'B3':
      case 'B4':
      case 'B8':
        return readScenario(id, mode);

      case 'B5': {
        const batchRows = param('B5', 'batchRows');
        const insert = text('B5', 'insertSql');
        let db: Db;
        let rows: unknown[][] = [];
        return {
          note: ENCRYPTION_NOTE,
          async setup() {
            db = await Firebird.attachAsync(options());
            const tx = await db.transactionAsync(READ());
            rows = await tx.executeAsync(sql('B5', 'sourceSql'), []);
            await tx.commitAsync();
            return wire(db);
          },
          async before() {
            await db.queryAsync(text('B5', 'recreateSql'), []);
          },
          async run() {
            const tx = await db.transactionAsync(WRITE());
            // Einmal vorbereiten, dann blockweise über die Batch-API ausführen (wie FbBatchCommand).
            const stmt = await tx.newStatementAsync(insert);
            for (let start = 0; start < rows.length; start += batchRows) {
              const res = await stmt.executeBatchAsync(tx, rows.slice(start, start + batchRows));
              if (!res.success) throw new Error(`Batch-Fehler: ${JSON.stringify(res.errors.slice(0, 3))}`);
            }
            await stmt.dropAsync();
            await tx.commitAsync();
            return undefined;
          },
          async after() {
            const [[matching]] = await db.executeAsync(text('B5', 'verifySql'), []);
            const [[total]] = await db.executeAsync('SELECT COUNT(*) FROM b5', []);
            return checksumOf(total, matching);
          },
          async teardown() {
            await db.detachAsync();
          },
        };
      }

      case 'B6w':
      case 'B6r': {
        const data = blobBytes(param('B6', 'bytes'));
        const expected = crc32(data);
        let db: Db;
        const insert = async () => {
          const tx = await db.transactionAsync(WRITE());
          await tx.queryAsync(text('B6', 'insertSql'), [data]);
          await tx.commitAsync();
        };
        const recreate = () => db.queryAsync(text('B6', 'recreateSql'), []);
        const impl: ScenarioImpl = {
          note: ENCRYPTION_NOTE,
          async setup() {
            db = await Firebird.attachAsync(options());
            if (id === 'B6r') {
              await recreate();
              await insert();
            }
            return wire(db);
          },
          async run() {
            if (id === 'B6w') {
              await insert();
              return undefined;
            }
            const tx = await db.transactionAsync(READ());
            const [row] = await tx.queryAsync(text('B6', 'selectSql'), []);
            const { len, crc } = await readBlob(row.DATA);
            await tx.commitAsync();
            if (crc !== expected) impl.note = `CRC ${crc.toString(16)} statt ${expected.toString(16)}`;
            return checksumOf(len, crc);
          },
          async teardown() {
            await db.detachAsync();
          },
        };
        if (id === 'B6w') {
          impl.before = async () => {
            await recreate();
          };
          impl.after = async () => {
            const [[len, crc]] = await db.executeAsync(text('B6', 'verifySql'), []);
            return checksumOf(Number(len), swap32(Number(crc)));
          };
        }
        return impl;
      }

      case 'B7': {
        const ids = b7Ids();
        const query = sql('B7');
        const cols = columns('B7');
        // biome-ignore lint/suspicious/noExplicitAny: Pool-Typ
        let pool: any;
        return {
          note: ENCRYPTION_NOTE,
          async setup() {
            pool = Firebird.pool(param('B7', 'poolSize'), options({ statementCacheSize: 16 }));
            return pool.withConnection((db: Db) => wire(db));
          },
          async run() {
            const results = await Promise.all(
              ids.map((id) =>
                pool.withConnection(async (db: Db) => {
                  const h = new ColumnHasher(cols);
                  const rows: unknown[][] = await db.executeAsync(query, [id]);
                  for (const row of rows) h.array(row);
                  return [h.rows, h.fold()] as const;
                }),
              ),
            );
            let rows = 0;
            let sum = 0;
            for (const [r, f] of results) {
              rows += r;
              sum = (sum + f) | 0;
            }
            return checksumOf(rows, sum);
          },
          async teardown() {
            await pool.destroyAsync();
          },
        };
      }
    }
    return { unsupported: `Szenario ${id} nicht implementiert` };
  },
};

/** Firebird liefert HASH(... USING CRC32) mit umgekehrter Byte-Reihenfolge (siehe HANDOVER.md, B6). */
export function swap32(x: number): number {
  return (((x & 0xff) << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | ((x >>> 24) & 0xff)) >>> 0;
}

export type { Checksum };
