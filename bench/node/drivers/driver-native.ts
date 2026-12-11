// Vergleichstreiber node-firebird-driver-native (fbclient über natives Addon).
// Die Clientbibliothek kommt aus .tools/ (bench/setup/fbclient.ts); die Verschlüsselung steuert
// deren firebird.conf: Variante "plain" (WireCrypt = Disabled) bzw. "crypt" (Required, Arc4) für B8.
//
// Nicht unterstützt: B5 (keine Batch-API im Treiber). B7: der Treiber hat keinen Pool, der Adapter
// verwendet einen minimalen Pool mit fester Größe.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { crc32 } from 'node:zlib';
import { clientDir, clientLibrary } from '../../setup/fbclient.ts';
import { ColumnHasher, checksumOf } from '../checksum.ts';
import { b7Ids, blobBytes, columns, type Mode, param, type ScenarioId, server, sql, text } from '../config.ts';
import { type Driver, type ScenarioImpl, WIRE_SQL, type WireInfo } from './types.ts';

const require = createRequire(import.meta.url);
const version: string = require('node-firebird-driver-native/package.json').version;

// biome-ignore lint/suspicious/noExplicitAny: Treibertypen werden hier nicht gebraucht
type Any = any;

const uri = `${server.host}/${server.port}:${server.database}`;
const connectOptions = { username: server.user, password: server.password };
const READ = { isolation: 'READ_COMMITTED', readCommittedMode: 'RECORD_VERSION', accessMode: 'READ_ONLY', waitMode: 'WAIT' };
const WRITE = { isolation: 'SNAPSHOT', accessMode: 'READ_WRITE', waitMode: 'WAIT' };

/** Die Variante muss vor dem Laden von fbclient feststehen; run-one.ts setzt FIREBIRD passend. */
export function variantFor(id: ScenarioId): 'plain' | 'crypt' {
  return id === 'B8' ? 'crypt' : 'plain';
}

export function envFor(id: ScenarioId): Record<string, string> {
  return { FIREBIRD: clientDir(variantFor(id)) };
}

function client(id: ScenarioId): Any {
  const { createNativeClient } = require('node-firebird-driver-native');
  return createNativeClient(clientLibrary(variantFor(id)));
}

/**
 * Unter Linux braucht libfbclient aus dem Firebird-5-Paket libtommath vom System (nicht im Paket). Fehlt sie,
 * scheitert das Laden erst im Treiber mit einer allgemeinen Meldung; hier wird es vorher erkannt.
 */
function missingLinuxLibraries(): string | undefined {
  if (process.platform !== 'linux' || !existsSync(clientLibrary('plain'))) return undefined;
  let out: string;
  try {
    out = execFileSync('ldd', [clientLibrary('plain')], { encoding: 'utf8' });
  } catch {
    return undefined; // ohne ldd: der Treiber meldet es selbst
  }
  const missing = [...out.matchAll(/^\s*(\S+) => not found/gm)].map((m) => m[1]);
  if (missing.length === 0) return undefined;
  const hint = missing.some((m) => m.startsWith('libtommath')) ? ' (Ubuntu: sudo apt install libtommath1)' : '';
  return `Firebird-Clientbibliothek lädt nicht, es fehlt ${missing.join(', ')}${hint}`;
}

async function wire(att: Any): Promise<WireInfo> {
  const tx = await att.startTransaction(READ);
  const r = await att.executeSingleton(tx, WIRE_SQL);
  await tx.commit();
  return { encrypted: r[0], plugin: r[1], compressed: r[2], engine: r[3] };
}

async function exec(att: Any, statement: string, tx = WRITE): Promise<void> {
  const t = await att.startTransaction(tx);
  await att.execute(t, statement);
  await t.commit();
}

function readScenario(id: 'B3' | 'B4' | 'B8', mode: Mode): ScenarioImpl {
  const dataId = id === 'B8' ? 'B3' : id;
  const query = sql(dataId);
  const cols = columns(dataId);
  const keys = cols.map((c) => c.name);
  let c: Any;
  let att: Any;
  return {
    async setup() {
      c = client(id);
      att = await c.connect(uri, connectOptions);
      return wire(att);
    },
    async run() {
      const tx = await att.startTransaction(READ);
      const rs = await att.executeQuery(tx, query);
      const h = new ColumnHasher(cols);
      if (mode === 'cursor') {
        for (let rows = await rs.fetch(); rows.length > 0; rows = await rs.fetch()) {
          for (const row of rows) h.array(row);
        }
      } else if (mode === 'arrays') {
        const all: unknown[][] = [];
        for (let rows = await rs.fetch(); rows.length > 0; rows = await rs.fetch()) {
          for (const row of rows) all.push(row);
        }
        for (const row of all) h.array(row);
      } else {
        const all: Record<string, unknown>[] = [];
        for (let rows = await rs.fetchAsObject(); rows.length > 0; rows = await rs.fetchAsObject()) {
          for (const row of rows) all.push(row as Record<string, unknown>);
        }
        for (const row of all) h.object(row, keys);
      }
      await rs.close();
      await tx.commit();
      return h.result();
    },
    async teardown() {
      await att.disconnect();
      await c.dispose();
    },
  };
}

export const driver: Driver = {
  name: 'node-firebird-driver-native',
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
  unavailable() {
    try {
      require('node-firebird-native-api');
    } catch {
      // Typisch für WSL ohne build-essential: node-gyp konnte das Addon bei npm ci nicht bauen
      return 'natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host)';
    }
    return missingLinuxLibraries();
  },
  create(id: ScenarioId, mode: Mode) {
    switch (id) {
      case 'B1': {
        const n = param('B1', 'connects');
        let c: Any;
        return {
          async setup() {
            c = client(id);
            const att = await c.connect(uri, connectOptions);
            const w = await wire(att);
            await att.disconnect();
            return w;
          },
          async run() {
            let ok = 0;
            for (let i = 0; i < n; i++) {
              const att = await c.connect(uri, connectOptions);
              await att.disconnect();
              ok++;
            }
            return checksumOf(ok);
          },
          async teardown() {
            await c.dispose();
          },
        };
      }

      case 'B2': {
        const n = param('B2', 'executions');
        let c: Any;
        let att: Any;
        return {
          async setup() {
            c = client(id);
            att = await c.connect(uri, connectOptions);
            return wire(att);
          },
          async run() {
            const tx = await att.startTransaction(READ);
            const stmt = await att.prepare(tx, sql('B2'));
            let sum = 0;
            for (let i = 0; i < n; i++) {
              const rs = await stmt.executeQuery(tx);
              const rows = await rs.fetch();
              sum += rows[0][0];
              await rs.close();
            }
            await stmt.dispose();
            await tx.commit();
            return checksumOf(n, sum);
          },
          async teardown() {
            await att.disconnect();
            await c.dispose();
          },
        };
      }

      case 'B3':
      case 'B4':
      case 'B8':
        return readScenario(id, mode);

      case 'B5':
        return { unsupported: 'keine Batch-API im Treiber' };

      case 'B6w':
      case 'B6r': {
        const data = blobBytes(param('B6', 'bytes'));
        const expected = crc32(data);
        const chunk = param('B6', 'chunkBytes');
        let c: Any;
        let att: Any;
        const insert = async () => {
          const tx = await att.startTransaction(WRITE);
          const blob = await att.createBlob(tx);
          // Segmente höchstens 65535 Byte (Grenze von putSegment).
          for (let off = 0; off < data.length; off += 65535) await blob.write(data.subarray(off, off + 65535));
          await blob.close();
          await att.execute(tx, text('B6', 'insertSql'), [blob.blob]);
          await tx.commit();
        };
        const impl: ScenarioImpl = {
          async setup() {
            c = client(id);
            att = await c.connect(uri, connectOptions);
            if (id === 'B6r') {
              await exec(att, text('B6', 'recreateSql'));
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
            const [blobRef] = await att.executeSingleton(tx, text('B6', 'selectSql'));
            const stream = await att.openBlob(tx, blobRef);
            const buf = Buffer.allocUnsafe(chunk);
            let len = 0;
            let crc = 0;
            for (let n = await stream.read(buf); n !== -1; n = await stream.read(buf)) {
              crc = crc32(buf.subarray(0, n), crc);
              len += n;
            }
            await stream.close();
            await tx.commit();
            if (crc !== expected) impl.note = `CRC ${crc.toString(16)} statt ${expected.toString(16)}`;
            return checksumOf(len, crc);
          },
          async teardown() {
            await att.disconnect();
            await c.dispose();
          },
        };
        if (id === 'B6w') {
          impl.before = () => exec(att, text('B6', 'recreateSql'));
          impl.after = async () => {
            const tx = await att.startTransaction(READ);
            const [len, crc] = await att.executeSingleton(tx, text('B6', 'verifySql'));
            await tx.commit();
            return checksumOf(Number(len), swap32(Number(crc)));
          };
        }
        return impl;
      }

      case 'B7': {
        const ids = b7Ids();
        const query = sql('B7');
        const cols = columns('B7');
        const size = param('B7', 'poolSize');
        let c: Any;
        const idle: Any[] = [];
        const waiting: ((att: Any) => void)[] = [];
        let created = 0;
        const acquire = async (): Promise<Any> => {
          const free = idle.pop();
          if (free) return free;
          if (created < size) {
            created++;
            return c.connect(uri, connectOptions);
          }
          return new Promise((resolve) => waiting.push(resolve));
        };
        const release = (att: Any) => {
          const next = waiting.shift();
          if (next) next(att);
          else idle.push(att);
        };
        return {
          note: 'Pool im Adapter (Treiber hat keinen)',
          async setup() {
            c = client(id);
            const att = await acquire();
            const w = await wire(att);
            release(att);
            return w;
          },
          async run() {
            const results = await Promise.all(
              ids.map(async (id) => {
                const att = await acquire();
                try {
                  const tx = await att.startTransaction();
                  const rs = await att.executeQuery(tx, query, [id]);
                  const h = new ColumnHasher(cols);
                  for (const row of await rs.fetch()) h.array(row);
                  await rs.close();
                  await tx.commit();
                  return [h.rows, h.fold()] as const;
                } finally {
                  release(att);
                }
              }),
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
            for (const att of idle) await att.disconnect();
            await c.dispose();
          },
        };
      }
    }
    return { unsupported: `Szenario ${id} nicht implementiert` };
  },
};

function swap32(x: number): number {
  return (((x & 0xff) << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | ((x >>> 24) & 0xff)) >>> 0;
}
