// Testserver aus test/servers.json (docker-compose.yml). Nicht erreichbare Server werden übersprungen;
// mit FFB_REQUIRE_SERVERS=1 schlagen die Tests stattdessen fehl.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect as netConnect } from 'node:net';
import { join } from 'node:path';

export interface TestServer {
  name: string;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  version: number;
}

const raw = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'servers.json'), 'utf8'));
export const SERVERS: TestServer[] = Object.entries(raw)
  .filter(([name]) => !name.startsWith('$'))
  .map(([name, s]) => ({ name, ...(s as Omit<TestServer, 'name'>) }));

function reachable(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = netConnect({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

const up = await Promise.all(SERVERS.map((s) => reachable(s.host, s.port)));
export const AVAILABLE = new Set(SERVERS.filter((_, i) => up[i]).map((s) => s.name));

if (AVAILABLE.size < SERVERS.length) {
  const missing = SERVERS.filter((s) => !AVAILABLE.has(s.name)).map((s) => s.name);
  if (process.env.FFB_REQUIRE_SERVERS === '1') throw new Error(`Testserver nicht erreichbar: ${missing.join(', ')} (npm run db:up)`);
  console.warn(`Testserver nicht erreichbar, Tests übersprungen: ${missing.join(', ')} (npm run db:up)`);
}

/** Pfad für eine Wegwerf-Datenbank neben der Test-Datenbank. */
export function scratchDatabase(s: TestServer, tag: string): string {
  return s.database.replace(/[^/]+$/, `ffb_${tag}_${process.pid}_${Date.now()}.fdb`);
}

/**
 * Benutzer für Legacy_Auth anlegen (nur fb3/fb4, siehe docker-compose.yml). Unser Treiber kann vor M2 noch kein
 * SQL, deshalb über node-firebird (Dev-Abhängigkeit der Benchmarks).
 */
export const LEGACY_USER = { user: 'FFB_LEGACY', password: 'legacy12' };

export function ensureLegacyUser(s: TestServer): Promise<void> {
  // biome-ignore lint/suspicious/noExplicitAny: node-firebird ohne Typen
  const Firebird: any = createRequire(import.meta.url)('node-firebird');
  const sql = `CREATE OR ALTER USER ${LEGACY_USER.user} PASSWORD '${LEGACY_USER.password}' USING PLUGIN Legacy_UserManager`;
  return new Promise((resolve, reject) => {
    Firebird.attach(
      { host: s.host, port: s.port, database: s.database, user: s.user, password: s.password },
      // biome-ignore lint/suspicious/noExplicitAny: siehe oben
      (err: Error | null, db: any) => {
        if (err) return reject(err);
        db.query(sql, [], (e: Error | null) => db.detach(() => (e ? reject(e) : resolve())));
      },
    );
  });
}
