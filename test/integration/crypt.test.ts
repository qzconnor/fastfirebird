// M4: Leitungsverschlüsselung (Arc4, ChaCha, ChaCha64) und Kompression gegen FB 3, 4 und 5 sowie gegen einen
// FB 5 mit Werkseinstellungen (WireCrypt = Required).

import { describe, expect, it } from 'vitest';
import { type Attachment, type ConnectOptions, connect, FirebirdError, ProtocolError } from '../../src/index.ts';
import { AVAILABLE, ensureLegacyUser, LEGACY_USER, SERVERS, STOCK_SERVERS, type TestServer } from './servers.ts';

interface WireState {
  encrypted: string | null;
  compressed: string | null;
  plugin?: string | null;
}

/** Sicht des Servers auf die Verbindung (RDB$GET_CONTEXT; WIRE_CRYPT_PLUGIN gibt es erst ab FB 4). */
async function wireState(att: Attachment, version: number): Promise<WireState> {
  const plugin = version >= 4 ? ", RDB$GET_CONTEXT('SYSTEM', 'WIRE_CRYPT_PLUGIN') AS PLUGIN" : '';
  const { rows } = await att.query(
    `SELECT RDB$GET_CONTEXT('SYSTEM', 'WIRE_ENCRYPTED') AS ENCRYPTED, RDB$GET_CONTEXT('SYSTEM', 'WIRE_COMPRESSED') AS COMPRESSED${plugin} FROM RDB$DATABASE`,
  );
  const r = rows[0] as Record<string, string | null>;
  return version >= 4
    ? { encrypted: r.ENCRYPTED, compressed: r.COMPRESSED, plugin: r.PLUGIN }
    : { encrypted: r.ENCRYPTED, compressed: r.COMPRESSED };
}

/** 20 000 Zeilen (gut 1 MB, viele Netzwerkpakete) mit Prüfsumme über alle Werte. */
const ROWS_SQL = `WITH RECURSIVE R(N) AS (SELECT 1 FROM RDB$DATABASE UNION ALL SELECT N + 1 FROM R WHERE N < 1000)
  SELECT A.N * 1000 + B.N AS ID, 'Zeile ' || (A.N * 1000 + B.N) || ' äöü' AS S FROM R A CROSS JOIN R B WHERE A.N <= 20 ORDER BY 1`;

/** Viele Zeilen und einen BLOB über die Leitung schicken und prüfen. */
async function exercise(att: Attachment): Promise<void> {
  const { rows } = await att.query<unknown[]>(ROWS_SQL, [], { rowMode: 'arrays' });
  expect(rows.length).toBe(20_000);
  let bad = 0;
  (rows as [number, string][]).forEach(([id, s], i) => {
    const expected = (Math.floor(i / 1000) + 1) * 1000 + (i % 1000) + 1;
    if (id !== expected || s !== `Zeile ${expected} äöü`) bad++;
  });
  expect(bad).toBe(0);
  const blob = Buffer.alloc(300_000);
  for (let i = 0; i < blob.length; i++) blob[i] = (i * 31) & 0xff;
  const back = await att.query('SELECT CAST(? AS BLOB SUB_TYPE BINARY) AS B FROM RDB$DATABASE', [blob]);
  expect((back.rows[0].B as Buffer).equals(blob)).toBe(true);
}

function options(s: TestServer): ConnectOptions {
  return { host: s.host, port: s.port, database: s.database, user: s.user, password: s.password };
}

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`${s.name} (Firebird ${s.version})`, () => {
    const base = options(s);
    /** FB 3 kennt nur Arc4; ChaCha und ChaCha64 gibt es ab FB 4. */
    const plugins = s.version >= 4 ? ['ChaCha64', 'ChaCha', 'Arc4'] : ['Arc4'];

    it('verschlüsselt standardmäßig mit dem ersten gemeinsamen Plugin', async () => {
      const att = await connect(base);
      expect(att.wireCryptPlugin).toBe(plugins[0]);
      expect(att.wireCompression).toBe(false);
      const state = await wireState(att, s.version);
      expect(state.encrypted).toBe('TRUE');
      expect(state.compressed).toBe('FALSE');
      if (s.version >= 4) expect(state.plugin).toBe(plugins[0]);
      await att.detach();
    });

    for (const plugin of plugins) {
      it(`überträgt Zeilen und BLOBs mit ${plugin}`, async () => {
        const att = await connect({ ...base, wireCrypt: 'required', wireCryptPlugins: [plugin] });
        expect(att.wireCryptPlugin).toBe(plugin);
        const state = await wireState(att, s.version);
        expect(state.encrypted).toBe('TRUE');
        if (s.version >= 4) expect(state.plugin).toBe(plugin);
        await exercise(att);
        await att.detach();
      });
    }

    it('bleibt mit wireCrypt "disabled" unverschlüsselt', async () => {
      const att = await connect({ ...base, wireCrypt: 'disabled' });
      expect(att.wireCryptPlugin).toBeUndefined();
      expect((await wireState(att, s.version)).encrypted).toBe('FALSE');
      await att.detach();
    });

    it('verweigert "required" ohne gemeinsames Plugin', async () => {
      const e = await connect({ ...base, wireCrypt: 'required', wireCryptPlugins: ['Gibtsnicht'] }).catch((err: unknown) => err);
      expect(e).toBeInstanceOf(ProtocolError);
      expect((e as Error).message).toMatch(/Leitungsverschlüsselung verlangt/);
      // mit "enabled" geht es unverschlüsselt weiter
      const att = await connect({ ...base, wireCryptPlugins: ['Gibtsnicht'] });
      expect(att.wireCryptPlugin).toBeUndefined();
      await att.detach();
    });

    // Nicht gegen FB 3: Laufen dort komprimierte Verbindungen, scheitert der Server gelegentlich beim Aufbau anderer,
    // unkomprimierter Verbindungen (auch mit fbclient, gemessen mit 3.0.14; HANDOVER.md, Stand M4). Die übrigen
    // Testdateien laufen parallel und würden davon getroffen.
    for (const crypt of s.version >= 4 ? (['disabled', 'enabled'] as const) : []) {
      it(`komprimiert auf Wunsch (Verschlüsselung ${crypt})`, async () => {
        const att = await connect({ ...base, wireCrypt: crypt, wireCompression: true });
        expect(att.wireCompression).toBe(true);
        expect(att.wireCryptPlugin).toBe(crypt === 'enabled' ? plugins[0] : undefined);
        const state = await wireState(att, s.version);
        expect(state.compressed).toBe('TRUE');
        expect(state.encrypted).toBe(crypt === 'enabled' ? 'TRUE' : 'FALSE');
        await exercise(att);
        await att.detach();
      });
    }

    if (s.name === 'fb3' || s.name === 'fb4') {
      it('Legacy_Auth liefert keinen Schlüssel: "enabled" unverschlüsselt, "required" abgelehnt', async () => {
        await ensureLegacyUser(s);
        const legacy = { ...base, ...LEGACY_USER, authPlugins: ['Legacy_Auth'] };
        const att = await connect(legacy);
        expect(att.authPlugin).toBe('Legacy_Auth');
        expect(att.wireCryptPlugin).toBeUndefined();
        await att.detach();
        await expect(connect({ ...legacy, wireCrypt: 'required' })).rejects.toThrow(/Leitungsverschlüsselung verlangt/);
      });
    }
  });
}

for (const s of STOCK_SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`${s.name} (Firebird ${s.version}, Werkseinstellungen)`, () => {
    const base = options(s);

    it('läuft mit unveränderter firebird.conf (WireCrypt = Required)', async () => {
      const att = await connect(base);
      // WireCrypt hat keinen festen Standardwert (Server Required, Client Enabled): RDB$CONFIG_VALUE
      // ist dann NULL, nur RDB$CONFIG_DEFAULT meldet "Required" (config.cpp, Config::getDefaultValue).
      const { rows } = await att.query<unknown[]>(
        `SELECT TRIM(RDB$CONFIG_NAME), COALESCE(RDB$CONFIG_VALUE, RDB$CONFIG_DEFAULT), RDB$CONFIG_IS_SET FROM RDB$CONFIG
          WHERE RDB$CONFIG_NAME IN ('WireCrypt', 'WireCompression', 'AuthServer') ORDER BY 1`,
        [],
        { rowMode: 'arrays' },
      );
      expect(rows).toEqual([
        ['AuthServer', 'Srp256', false],
        ['WireCompression', 'false', false],
        ['WireCrypt', 'Required', false],
      ]);
      expect(att.authPlugin).toBe('Srp256');
      expect(att.wireCryptPlugin).toBe('ChaCha64');
      await exercise(att);
      await att.detach();
    });

    it('lehnt ab, wenn der Client die Verschlüsselung abschaltet', async () => {
      const e = await connect({ ...base, wireCrypt: 'disabled' }).catch((err: unknown) => err);
      expect(e).toBeInstanceOf(FirebirdError);
      expect((e as FirebirdError).symbol).toBe('wirecrypt_incompatible');
    });

    it('verbindet mit Arc4 und Kompression', async () => {
      const att = await connect({ ...base, wireCryptPlugins: ['Arc4'], wireCompression: true });
      expect(att.wireCryptPlugin).toBe('Arc4');
      expect(att.wireCompression).toBe(true);
      await exercise(att);
      await att.detach();
    });
  });
}
