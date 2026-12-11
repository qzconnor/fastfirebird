// Der eigene Treiber. Stand M3: B1 (Verbindung), B2 (vorbereitete Anweisung), B3/B4 in den Modi cursor
// (Attachment.openReader mit typisierten Gettern je Spalte, wie FbDataReader in bench/dotnet), arrays und objects.
// Batch, Streams und Pool folgen mit M5 und M6 (HANDOVER.md). Verbindung unverschlüsselt wie das .NET-Gegenstück in
// B1–B7.

import { type Attachment, connect, type RowView, type TransactionOptions, VERSION } from '../../../src/index.ts';
import { ColumnHasher, checksumOf } from '../checksum.ts';
import { type Column, columns, type Mode, param, type ScenarioId, server, sql } from '../config.ts';
import { type Driver, type ScenarioImpl, WIRE_SQL, type WireInfo } from './types.ts';

function options() {
  return {
    host: server.host,
    port: server.port,
    database: server.database,
    user: server.user,
    password: server.password,
    charset: server.charset,
  };
}

/** Wie bench/dotnet Config.Tx("read"): READ COMMITTED, RECORD_VERSION, nur lesen, warten. */
const READ: TransactionOptions = { isolation: 'read-committed', readOnly: true, wait: true };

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

/** B3/B4: Ergebnis vollständig lesen. */
function readScenario(id: 'B3' | 'B4', mode: Mode): ScenarioImpl {
  const query = sql(id);
  const cols = columns(id);
  const keys = cols.map((c) => c.name.toUpperCase());
  let att: Attachment;
  return {
    async setup() {
      att = await connect(options());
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
  modes: { B1: ['connect'], B2: ['arrays'], B3: ['cursor', 'arrays', 'objects'], B4: ['cursor', 'arrays'] },
  create(id: ScenarioId, mode: Mode): ScenarioImpl | { unsupported: string } {
    switch (id) {
      case 'B1': {
        const n = param('B1', 'connects');
        return {
          async setup() {
            const att = await connect(options());
            try {
              return await wire(att);
            } finally {
              await att.detach();
            }
          },
          async run() {
            let ok = 0;
            for (let i = 0; i < n; i++) {
              const att = await connect(options());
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
            att = await connect(options());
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
        return readScenario(id, mode);

      default:
        return { unsupported: 'folgt mit späteren Meilensteinen (Stand M3)' };
    }
  },
};
