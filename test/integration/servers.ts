// Testserver aus test/servers.json (docker-compose.yml). Nicht erreichbare Server werden übersprungen;
// mit FFB_REQUIRE_SERVERS=1 schlagen die Tests stattdessen fehl.

import { readFileSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { join } from 'node:path';
import { connect } from '../../src/index.ts';

export interface TestServer {
  name: string;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  version: number;
  /** Server mit Werkseinstellungen (firebird.conf unverändert); nur für eigene Tests, nicht für alle Suiten. */
  stock?: boolean;
}

const raw = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'servers.json'), 'utf8'));
const ALL: TestServer[] = Object.entries(raw)
  .filter(([name]) => !name.startsWith('$'))
  .map(([name, s]) => ({ name, ...(s as Omit<TestServer, 'name'>) }));
/** Server, gegen die alle Suiten laufen (FB 3, 4, 5). */
export const SERVERS: TestServer[] = ALL.filter((s) => !s.stock);
/** Server mit Werkseinstellungen (M4: WireCrypt = Required). */
export const STOCK_SERVERS: TestServer[] = ALL.filter((s) => s.stock);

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

const up = await Promise.all(ALL.map((s) => reachable(s.host, s.port)));
export const AVAILABLE = new Set(ALL.filter((_, i) => up[i]).map((s) => s.name));

if (AVAILABLE.size < ALL.length) {
  const missing = ALL.filter((s) => !AVAILABLE.has(s.name)).map((s) => s.name);
  if (process.env.FFB_REQUIRE_SERVERS === '1') throw new Error(`Testserver nicht erreichbar: ${missing.join(', ')} (npm run db:up)`);
  console.warn(`Testserver nicht erreichbar, Tests übersprungen: ${missing.join(', ')} (npm run db:up)`);
}

/** Pfad für eine Wegwerf-Datenbank neben der Test-Datenbank. */
export function scratchDatabase(s: TestServer, tag: string): string {
  return s.database.replace(/[^/]+$/, `ffb_${tag}_${process.pid}_${Date.now()}.fdb`);
}

/** Benutzer für Legacy_Auth (nur fb3/fb4, siehe docker-compose.yml). */
export const LEGACY_USER = { user: 'FFB_LEGACY', password: 'legacy12' };

/**
 * Legt den Legacy-Benutzer an, falls er fehlt. Mehrere Testdateien laufen parallel; legt eine andere ihn gleichzeitig
 * an, scheitert CREATE USER hier, der Benutzer ist danach aber da.
 */
export async function ensureLegacyUser(s: TestServer): Promise<void> {
  const att = await connect({ host: s.host, port: s.port, database: s.database, user: s.user, password: s.password });
  const exists = async () =>
    (
      await att.query(`SELECT COUNT(*) AS N FROM SEC$USERS WHERE SEC$USER_NAME = ? AND SEC$PLUGIN = 'Legacy_UserManager'`, [
        LEGACY_USER.user,
      ])
    ).rows[0].N !== 0;
  try {
    if (await exists()) return;
    try {
      await att.query(`CREATE USER ${LEGACY_USER.user} PASSWORD '${LEGACY_USER.password}' USING PLUGIN Legacy_UserManager`);
    } catch (e) {
      if (!(await exists())) throw e;
    }
  } finally {
    await att.detach();
  }
}
