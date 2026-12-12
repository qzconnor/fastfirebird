// Der eigene Treiber. Stand M5: B1 (Verbindung), B2 (vorbereitete Anweisung), B3/B4 in den Modi cursor
// (Attachment.openReader mit typisierten Gettern je Spalte, wie FbDataReader in bench/dotnet), arrays und objects,
// B5 (Batch-API), B6 (BLOB als Strom), B7 (Pool mit Statement-Cache), B8 (B3 mit Arc4) und B8c (B3 mit ChaCha64).
// Verbindung wie das .NET-Gegenstück: B1–B7 unverschlüsselt (WireCrypt=Disabled), B8 nur Arc4 (Required).

import { crc32 } from 'node:zlib';
import {
  type Attachment,
  type BlobId,
  type ConnectOptions,
  connect,
  createPool,
  type Pool,
  type RowView,
  type TransactionOptions,
  VERSION,
} from '../../../src/index.ts';
import { ColumnHasher, checksumOf } from '../checksum.ts';
import {
  b7Ids,
  blobBytes,
  type Column,
  columns,
  dataOf,
  expectedWire,
  type Mode,
  param,
  type ScenarioId,
  server,
  sql,
  text,
} from '../config.ts';
import { swap32 } from './node-firebird.ts';
import { type Driver, type ScenarioImpl, WIRE_SQL, type WireInfo } from './types.ts';

function options(id: ScenarioId): ConnectOptions {
  const wire = expectedWire(id);
  return {
    host: server.host,
    port: server.port,
    database: server.database,
    user: server.user,
    password: server.password,
    charset: server.charset,
    ...(wire.plugin ? { wireCrypt: 'required' as const, wireCryptPlugins: [wire.plugin] } : { wireCrypt: 'disabled' as const }),
  };
}

/** Wie bench/dotnet Config.Tx("read"): READ COMMITTED, RECORD_VERSION, nur lesen, warten. */
const READ: TransactionOptions = { isolation: 'read-committed', readOnly: true, wait: true };
/** Wie bench/dotnet Config.Tx("write"): SNAPSHOT, lesen und schreiben, warten. */
const WRITE: TransactionOptions = { isolation: 'snapshot', readOnly: false, wait: true };

async function wire(att: Attachment): Promise<WireInfo> {
  const { rows } = await att.query(WIRE_SQL);
  const r = rows[0] as Record<string, string | null>;
  return { encrypted: r.ENCRYPTED, plugin: r.PLUGIN, compressed: r.COMPRESSED, engine: r.ENGINE };
}

/** Typisierter Getter je Spaltenart (wie Checksum.Row in bench/dotnet: GetInt32, GetInt64, GetString, …). */
function getter(c: Column): (row: RowView, i: number) => unknown {
  switch (c.type) {
    case 'int':
    case 'double':
    case 'numeric':
      return (row, i) => row.getNumber(i);
    case 'boolean':
      return (row, i) => row.getBoolean(i);
    case 'bigint':
      // number bis 2^53, darüber bigint (Standarddarstellung)
      return (row, i) => row.getValue(i);
    case 'varchar':
    case 'char':
      return (row, i) => row.getString(i);
    case 'timestamp':
    case 'date':
      return (row, i) => row.getDate(i);
  }
}

/** B3/B4/B8/B8c: Ergebnis vollständig lesen. */
function readScenario(id: 'B3' | 'B4' | 'B8' | 'B8c', mode: Mode): ScenarioImpl {
  const query = sql(dataOf(id));
  const cols = columns(dataOf(id));
  const keys = cols.map((c) => c.name.toUpperCase());
  let att: Attachment;
  return {
    async setup() {
      att = await connect(options(id));
      return wire(att);
    },
    async run() {
      const tx = await att.startTransaction(READ);
      const h = new ColumnHasher(cols);
      if (mode === 'cursor') {
        const get = cols.map(getter);
        const values = new Array<unknown>(cols.length);
        for await (const row of (await att.openReader(query, [], { transaction: tx })).batches()) {
          while (row.next()) {
            for (let i = 0; i < values.length; i++) values[i] = row.isNull(i) ? null : get[i](row, i);
            h.array(values);
          }
        }
      } else if (mode === 'arrays') {
        const { rows } = await att.query<unknown[]>(query, [], { transaction: tx, rowMode: 'arrays' });
        for (const row of rows) h.array(row);
      } else {
        const { rows } = await att.query(query, [], { transaction: tx });
        for (const row of rows) h.object(row, keys);
      }
      await tx.commit();
      return h.result();
    },
    async teardown() {
      await att.detach();
    },
  };
}

export const driver: Driver = {
  name: 'fastfirebird',
  version: VERSION,
  modes: {
    B1: ['connect'],
    B2: ['arrays'],
    B3: ['cursor', 'arrays', 'objects'],
    B4: ['cursor', 'arrays'],
    B8: ['cursor'],
    B5: ['batch'],
    B6w: ['stream'],
    B6r: ['stream'],
    B7: ['arrays'],
    B8c: ['cursor'],
  },
  create(id: ScenarioId, mode: Mode): ScenarioImpl | { unsupported: string } {
    switch (id) {
      case 'B1': {
        const n = param('B1', 'connects');
        return {
          async setup() {
            const att = await connect(options(id));
            try {
              return await wire(att);
            } finally {
              await att.detach();
            }
          },
          async run() {
            let ok = 0;
            for (let i = 0; i < n; i++) {
              const att = await connect(options(id));
              await att.detach();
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
        let att: Attachment;
        return {
          async setup() {
            att = await connect(options(id));
            return wire(att);
          },
          async run() {
            const tx = await att.startTransaction(READ);
            // einmal vorbereitet, n-mal ausgeführt (entspricht FbCommand.Prepare + ExecuteScalar)
            const st = await att.prepare(tx, query);
            let sum = 0;
            for (let i = 0; i < n; i++) {
              const { rows } = await st.execute<unknown[]>(tx, [], { rowMode: 'arrays' });
              sum += rows[0][0] as number;
            }
            await st.close();
            await tx.commit();
            return checksumOf(n, sum);
          },
          async teardown() {
            await att.detach();
          },
        };
      }

      case 'B3':
      case 'B4':
      case 'B8':
      case 'B8c':
        return readScenario(id, mode);

      case 'B5':
        return batchScenario();

      case 'B6w':
      case 'B6r':
        return blobScenario(id);

      case 'B7':
        return poolScenario();

      default:
        return { unsupported: 'folgt mit späteren Meilensteinen (Stand M5)' };
    }
  },
};

/**
 * B6w: 100 MiB als Buffer-Parameter einfügen (wie FbDbType.Binary in bench/dotnet; der Treiber schreibt ihn per
 * op_batch_segments mit begrenztem Fenster). B6r: BLOB-ID holen und als Strom lesen, CRC-32 je Stück (wie
 * GetStream + Read in Stücken).
 */
function blobScenario(id: 'B6w' | 'B6r'): ScenarioImpl {
  const data = blobBytes(param('B6', 'bytes'));
  const expected = crc32(data);
  let att: Attachment;
  const insert = async () => {
    const tx = await att.startTransaction(WRITE);
    await att.query(sql('B6', 'insertSql'), [data], { transaction: tx });
    await tx.commit();
  };
  const recreate = async () => {
    await att.query(text('B6', 'recreateSql'));
  };
  const impl: ScenarioImpl = {
    async setup() {
      att = await connect(options(id));
      if (id === 'B6r') {
        await recreate();
        await insert();
      }
      return wire(att);
    },
    async run() {
      if (id === 'B6w') {
        await insert();
        return undefined;
      }
      const tx = await att.startTransaction(READ);
      const { rows } = await att.query<unknown[]>(sql('B6', 'selectSql'), [], {
        transaction: tx,
        rowMode: 'arrays',
        values: { blob: 'id' },
      });
      let crc = 0;
      let len = 0;
      for await (const chunk of await att.openBlob(tx, rows[0][0] as BlobId)) {
        crc = crc32(chunk, crc);
        len += chunk.length;
      }
      await tx.commit();
      if (crc !== expected) impl.note = `CRC ${crc.toString(16)} statt ${expected.toString(16)}`;
      return checksumOf(len, crc);
    },
    async teardown() {
      await att.detach();
    },
  };
  if (id === 'B6w') {
    impl.before = recreate;
    impl.after = async () => {
      const { rows } = await att.query<unknown[]>(text('B6', 'verifySql'), [], { rowMode: 'arrays' });
      const [len, crc] = rows[0] as [number, number];
      return checksumOf(Number(len), swap32(Number(crc)));
    };
  }
  return impl;
}

/** B5: Zeilen vorab lesen, dann einmal vorbereitet blockweise über die Batch-API einfügen (wie FbBatchCommand). */
function batchScenario(): ScenarioImpl {
  const batchRows = param('B5', 'batchRows');
  let att: Attachment;
  let rows: unknown[][] = [];
  return {
    async setup() {
      att = await connect(options('B5'));
      const tx = await att.startTransaction(READ);
      rows = (await att.query<unknown[]>(sql('B5', 'sourceSql'), [], { transaction: tx, rowMode: 'arrays' })).rows;
      await tx.commit();
      return wire(att);
    },
    async before() {
      await att.query(text('B5', 'recreateSql'));
    },
    async run() {
      const tx = await att.startTransaction(WRITE);
      const st = await att.prepare(tx, text('B5', 'insertSql'));
      for (let start = 0; start < rows.length; start += batchRows) {
        await st.executeBatch(tx, rows.slice(start, start + batchRows));
      }
      await st.close();
      await tx.commit();
      return undefined;
    },
    async after() {
      const { rows: m } = await att.query<unknown[]>(text('B5', 'verifySql'), [], { rowMode: 'arrays' });
      const { rows: t } = await att.query<unknown[]>('SELECT COUNT(*) FROM b5', [], { rowMode: 'arrays' });
      return checksumOf(Number(t[0][0]), Number(m[0][0]));
    },
    async teardown() {
      await att.detach();
    },
  };
}

/**
 * B7: 1 000 Abfragen gleichzeitig über einen Pool der Größe 10, je Abfrage eigene Transaktion (wie FbCommand ohne
 * Transaktion in bench/dotnet). Der Statement-Cache hält die vorbereitete Anweisung je Verbindung.
 */
function poolScenario(): ScenarioImpl {
  const ids = b7Ids();
  const query = sql('B7');
  const cols = columns('B7');
  let pool: Pool;
  return {
    async setup() {
      pool = createPool({ ...options('B7'), max: param('B7', 'poolSize'), statementCache: 16 });
      return pool.withConnection(wire);
    },
    async run() {
      const results = await Promise.all(
        ids.map((id) =>
          pool.withConnection(async (att) => {
            const h = new ColumnHasher(cols);
            const { rows } = await att.query<unknown[]>(query, [id], { rowMode: 'arrays' });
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
      await pool.close();
    },
  };
}
