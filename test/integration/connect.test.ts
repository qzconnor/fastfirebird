// M1: Verbindungsaufbau, Anmeldung, Anlegen und Löschen von Datenbanken gegen FB 3, 4 und 5.

import { describe, expect, it } from 'vitest';
import { ConnectionError, connect, createDatabase, FirebirdError, gdsCode } from '../../src/index.ts';
import { AVAILABLE, ensureLegacyUser, LEGACY_USER, SERVERS, scratchDatabase } from './servers.ts';

/** Erwartete Protokollversion und Plugin bei Standardeinstellungen des Clients. */
const EXPECTED: Record<string, { protocol: number; plugin: string }> = {
  fb3: { protocol: 15, plugin: 'Srp' }, // FB 3 kennt Protokoll bis 15; AuthServer beginnt mit Srp (Wechsel von Srp256)
  fb4: { protocol: 17, plugin: 'Srp256' },
  fb5: { protocol: 18, plugin: 'Srp256' }, // 19 bieten wir erst mit den BLOBs an (M5)
};

/** Erwartet einen FirebirdError mit einem der Symbole. */
async function expectFirebirdError(p: Promise<unknown>, ...symbols: string[]): Promise<FirebirdError> {
  const e = await p.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(FirebirdError);
  const fe = e as FirebirdError;
  expect(symbols, fe.message).toContain(fe.symbol);
  expect(fe.gdscode).toBe(gdsCode(fe.symbol));
  return fe;
}

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`${s.name} (Firebird ${s.version})`, () => {
    const base = { host: s.host, port: s.port, database: s.database, user: s.user, password: s.password };

    it('verbindet und trennt', async () => {
      const att = await connect(base);
      expect(att.protocolVersion).toBe(EXPECTED[s.name].protocol);
      expect(att.authPlugin).toBe(EXPECTED[s.name].plugin);
      const versions = await att.serverVersions();
      expect(versions[0]).toMatch(new RegExp(`V${s.version}\\.\\d+\\.\\d+`));
      await att.detach();
      expect(att.closed).toBe(true);
    });

    it('nimmt den Benutzernamen in beliebiger Schreibweise', async () => {
      const att = await connect({ ...base, user: 'sysdba' });
      await att.detach();
    });

    it('meldet ein falsches Passwort als isc_login', async () => {
      const e = await expectFirebirdError(connect({ ...base, password: 'falsch' }), 'login');
      expect(e.gdscode).toBe(335544472);
      expect(e.sqlState).toBe('28000');
      expect(e.sqlCode).toBe(-902);
      expect(e.message).toMatch(/user name and password are not defined/);
    });

    it('meldet einen unbekannten Benutzer als isc_login', async () => {
      // Eindeutiger Name je Lauf: Nach jeder vierten Fehlanmeldung desselben Namens innerhalb von 8 s wartet der
      // Server 8 s (server.cpp: FailedLogins, loginFail); bei schnell wiederholten Testläufen liefe der Test sonst ab.
      await expectFirebirdError(connect({ ...base, user: `GIBT_ES_NICHT_${process.pid}_${Date.now() % 100000}` }), 'login');
    });

    it('meldet eine fehlende Datenbank mit Pfad', async () => {
      const path = scratchDatabase(s, 'fehlt');
      const e = await expectFirebirdError(connect({ ...base, database: path }), 'io_error');
      expect(e.message).toContain(path);
      expect(e.gdscodes.length).toBeGreaterThan(1);
    });

    it('legt eine Datenbank an und löscht sie wieder', async () => {
      const database = scratchDatabase(s, 'create');
      const created = await createDatabase({ ...base, database, pageSize: 16384, defaultCharset: 'UTF8', forcedWrites: false });
      await created.detach();
      const again = await connect({ ...base, database });
      await again.dropDatabase();
      expect(again.closed).toBe(true);
      await expectFirebirdError(connect({ ...base, database }), 'io_error');
    });

    it('meldet einen nicht erreichbaren Port als ConnectionError', async () => {
      await expect(connect({ ...base, port: 1 })).rejects.toBeInstanceOf(ConnectionError);
    });

    it('scheitert sauber, wenn kein angebotenes Plugin passt', async () => {
      // fb3 erlaubt kein Srp256, fb5 nur Srp256. Der Server schreibt "No matching plugins on server" ins
      // firebird.log und meldet dem Client nur isc_login_error (server.cpp: ServerAuth::authenticate).
      const only = s.name === 'fb3' ? 'Srp256' : s.name === 'fb5' ? 'Srp' : undefined;
      if (!only) return;
      await expectFirebirdError(connect({ ...base, authPlugins: [only] }), 'login_error');
    });

    if (s.name === 'fb3' || s.name === 'fb4') {
      it('meldet sich mit Srp (SHA-1) an', async () => {
        const att = await connect({ ...base, authPlugins: ['Srp'] });
        expect(att.authPlugin).toBe('Srp');
        await att.detach();
      });

      it('meldet sich mit Legacy_Auth an', async () => {
        await ensureLegacyUser(s);
        const legacy = { ...base, ...LEGACY_USER };
        // Srp-Plugins scheitern für diesen Benutzer; nur Legacy_Auth anbieten
        const att = await connect({ ...legacy, authPlugins: ['Legacy_Auth'] });
        expect(att.authPlugin).toBe('Legacy_Auth');
        await att.detach();
        // FB 3 meldet hier isc_login_error (Grund steht im firebird.log), FB 4 isc_login
        await expectFirebirdError(connect({ ...legacy, password: 'falsch12', authPlugins: ['Legacy_Auth'] }), 'login', 'login_error');
      });
    }
  });
}
