// M5: Abbruch (op_cancel, AbortSignal) und Zeitgrenzen für Anweisungen gegen FB 3, 4 und 5.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Attachment, connect, FirebirdError, gdsCode } from '../../src/index.ts';
import { AVAILABLE, SERVERS } from './servers.ts';

/** Läuft ohne Abbruch viele Sekunden (Kreuzprodukt der Systemtabelle). */
const LONG = 'SELECT COUNT(*) FROM RDB$TYPES A, RDB$TYPES B, RDB$TYPES C, RDB$TYPES D';
const MANY_ROWS = 'SELECT A.RDB$TYPE, B.RDB$TYPE FROM RDB$TYPES A, RDB$TYPES B, RDB$TYPES C';

const symbolOf = (e: unknown) => (e instanceof FirebirdError ? e.symbol : String(e));

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`Abbruch ${s.name} (Firebird ${s.version})`, () => {
    let att: Attachment;
    const options = { host: s.host, port: s.port, database: s.database, user: s.user, password: s.password };

    beforeAll(async () => {
      att = await connect(options);
    });

    afterAll(async () => {
      await att?.detach();
    });

    const alive = async (a = att) => expect((await a.query('SELECT 1 AS X FROM RDB$DATABASE')).rows).toEqual([{ X: 1 }]);

    it('cancelOperation bricht eine laufende Abfrage ab; ohne laufende Operation passiert nichts', async () => {
      expect(att.cancelOperation()).toBe(false);
      await alive();
      const started = Date.now();
      const running = att.query(LONG).catch((e) => e);
      setTimeout(() => expect(att.cancelOperation()).toBe(true), 300);
      const e = await running;
      expect(symbolOf(e)).toBe('cancelled');
      expect(Date.now() - started).toBeLessThan(10_000);
      await alive();
    }, 20_000);

    it('AbortSignal bei query und beim Lesen eines Cursors', async () => {
      const e = await att.query(LONG, [], { signal: AbortSignal.timeout(300) }).catch((x) => x);
      expect(symbolOf(e)).toBe('cancelled');
      await alive();
      const already = new AbortController();
      already.abort();
      await expect(att.query('SELECT 1 FROM RDB$DATABASE', [], { signal: already.signal })).rejects.toThrow();
      await alive();

      const controller = new AbortController();
      const reader = await att.openReader(MANY_ROWS, [], { signal: controller.signal });
      let n = 0;
      const failure = await (async () => {
        for await (const _ of reader) if (++n === 5000) controller.abort();
      })().catch((x) => x);
      expect(symbolOf(failure)).toBe('cancelled');
      expect(n).toBeGreaterThanOrEqual(5000);
      await alive();
    }, 30_000);

    it('über eine verschlüsselte Leitung', async () => {
      const crypt = await connect({ ...options, wireCrypt: 'required' });
      const e = await crypt.query(LONG, [], { signal: AbortSignal.timeout(300) }).catch((x) => x);
      expect(symbolOf(e)).toBe('cancelled');
      await alive(crypt);
      await crypt.detach();
    }, 20_000);

    if (s.version >= 4) {
      it('Zeitgrenze je Aufruf und als Vorgabe der Verbindung', async () => {
        const e = await att.query(LONG, [], { timeout: 300 }).catch((x) => x);
        expect(e).toBeInstanceOf(FirebirdError);
        expect((e as FirebirdError).gdscodes).toContain(gdsCode('req_stmt_timeout'));
        await alive();
        const limited = await connect({ ...options, statementTimeout: 300 });
        const e2 = await limited.query(LONG).catch((x) => x);
        expect((e2 as FirebirdError).gdscodes).toContain(gdsCode('req_stmt_timeout'));
        // je Aufruf aufgehoben
        expect((await limited.query('SELECT 1 AS X FROM RDB$DATABASE', [], { timeout: 0 })).rows).toEqual([{ X: 1 }]);
        await limited.detach();
      }, 20_000);
    } else {
      it('Zeitgrenze wird unter Firebird 3 abgelehnt', async () => {
        await expect(att.query('SELECT 1 FROM RDB$DATABASE', [], { timeout: 100 })).rejects.toThrow(/erst ab Firebird 4/);
        await alive();
      });
    }
  });
}
