// M3: Statement-Cache (ConnectOptions.statementCache) gegen FB 3, 4 und 5. Welche Anweisungen eine Verbindung
// auf dem Server hält, zeigt MON$STATEMENTS über eine zweite Verbindung ohne Cache.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Attachment, connect, createDatabase, FirebirdError } from '../../src/index.ts';
import { AVAILABLE, SERVERS, scratchDatabase } from './servers.ts';

const ID_SQL = 'SELECT CURRENT_CONNECTION AS ID FROM RDB$DATABASE';

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`Statement-Cache ${s.name} (Firebird ${s.version})`, () => {
    let monitor: Attachment;
    let att: Attachment;
    let id: number;
    const options = { host: s.host, port: s.port, user: s.user, password: s.password };
    const database = scratchDatabase(s, 'stmtcache');

    /** SQL-Texte der Anweisungen, die `att` gerade auf dem Server hält (sortiert). */
    async function held(): Promise<string[]> {
      // Ein Roundtrip auf att: Freigaben ohne Antwort (lazy send) sind danach sicher verarbeitet
      await att.serverVersions();
      const { rows } = await monitor.query<unknown[]>(
        'SELECT MON$SQL_TEXT FROM MON$STATEMENTS WHERE MON$ATTACHMENT_ID = ? AND MON$SQL_TEXT IS NOT NULL',
        [id],
        { rowMode: 'arrays' },
      );
      return rows.map((r) => r[0] as string).sort();
    }

    beforeAll(async () => {
      monitor = await createDatabase({ ...options, database, defaultCharset: 'UTF8' });
      await monitor.query('CREATE TABLE T (ID INTEGER NOT NULL PRIMARY KEY, V VARCHAR(20))');
      att = await connect({ ...options, database, statementCache: 2 });
      id = (await att.query<{ ID: number }>(ID_SQL)).rows[0].ID;
    });

    afterAll(async () => {
      await att?.detach();
      await monitor?.dropDatabase();
    });

    it('verwendet Anweisungen nach SQL-Text wieder, verdrängt die älteste und gibt sie frei', async () => {
      const q1 = 'SELECT 1 AS X FROM RDB$DATABASE';
      const q2 = 'SELECT 2 AS X FROM RDB$DATABASE';
      expect(await held()).toEqual([ID_SQL]);
      expect((await att.query(q1)).rows).toEqual([{ X: 1 }]);
      expect((await att.query(q1)).rows).toEqual([{ X: 1 }]);
      expect(await held()).toEqual([ID_SQL, q1].sort());
      expect((await att.query(q2)).rows).toEqual([{ X: 2 }]);
      expect(await held()).toEqual([q1, q2].sort());
      await att.clearStatementCache();
      expect(await held()).toEqual([]);
    });

    it('nach einem Fehler wird die Anweisung freigegeben und beim nächsten Mal neu vorbereitet', async () => {
      const sql = 'SELECT 10 / CAST(? AS INTEGER) AS Q FROM RDB$DATABASE';
      await expect(att.query(sql, [0])).rejects.toBeInstanceOf(FirebirdError);
      expect(await held()).not.toContain(sql);
      expect((await att.query(sql, [5])).rows).toEqual([{ Q: 2 }]);
      expect((await att.query(sql, [2])).rows).toEqual([{ Q: 5 }]);
      expect(await held()).toContain(sql);
      await att.clearStatementCache();
    });

    it('gleichzeitige Aufrufe mit demselben SQL-Text bekommen je eine eigene Anweisung', async () => {
      const sql = 'SELECT CAST(? AS INTEGER) * 2 AS D FROM RDB$DATABASE';
      const results = await Promise.all([1, 2, 3, 4, 5].map((i) => att.query<{ D: number }>(sql, [i])));
      expect(results.map((r) => r.rows[0].D)).toEqual([2, 4, 6, 8, 10]);
      expect((await held()).filter((t) => t === sql)).toHaveLength(1);
      await att.clearStatementCache();
    });

    it('wiederverwendete Anweisungen laufen in der Transaktion des Aufrufs', async () => {
      const count = 'SELECT COUNT(*) AS N FROM T';
      const insert = 'INSERT INTO T (ID, V) VALUES (?, ?)';
      expect((await att.query(count)).rows).toEqual([{ N: 0 }]);
      const tx = await att.startTransaction();
      for (let i = 1; i <= 3; i++) await att.query(insert, [i, `v${i}`], { transaction: tx });
      expect((await att.query(count, [], { transaction: tx })).rows).toEqual([{ N: 3 }]);
      // andere Transaktion: die nicht festgeschriebenen Zeilen sind nicht sichtbar
      expect((await att.query(count)).rows).toEqual([{ N: 0 }]);
      await tx.rollback();
      expect((await att.query(count)).rows).toEqual([{ N: 0 }]);
      await att.clearStatementCache();
    });

    it('openCursor gibt die Anweisung beim Schließen zurück, nach einem Lesefehler nicht', async () => {
      const sql = `WITH RECURSIVE R (N) AS (SELECT 1 FROM RDB$DATABASE UNION ALL SELECT N + 1 FROM R WHERE N < 500)
        SELECT N FROM R`;
      for (let pass = 0; pass < 2; pass++) {
        let n = 0;
        for await (const _ of await att.openCursor(sql, [], { fetchSize: 50 })) if (++n === 120 && pass === 1) break;
        expect(n).toBe(pass === 0 ? 500 : 120);
      }
      expect((await held()).filter((t) => t === sql)).toHaveLength(1);
      const failing =
        'SELECT 1 / (N - 300) FROM (SELECT 1 + RDB$RELATION_ID AS N FROM RDB$RELATIONS UNION ALL SELECT 300 FROM RDB$DATABASE)';
      const error = await (async () => {
        for await (const _ of await att.openCursor(failing)) {
          // nur lesen
        }
      })().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FirebirdError);
      expect(await held()).not.toContain(failing);
      await att.clearStatementCache();
    });

    it('DDL auf derselben Verbindung leert den Cache vorher (sonst "object in use")', async () => {
      await att.query('CREATE TABLE D (ID INTEGER)');
      await att.query('INSERT INTO D (ID) VALUES (?)', [1]);
      expect((await att.query('SELECT ID FROM D')).rows).toEqual([{ ID: 1 }]);
      expect(await held()).toContain('SELECT ID FROM D');
      await att.query('DROP TABLE D');
      expect(await held()).toEqual([]);
      await expect(att.query('SELECT ID FROM D')).rejects.toThrow(/D/);
    });

    it('Größe 0 (Standard) hält keine Anweisungen', async () => {
      const plain = await connect({ ...options, database });
      try {
        const plainId = (await plain.query<{ ID: number }>(ID_SQL)).rows[0].ID;
        await plain.query('SELECT 1 AS X FROM RDB$DATABASE');
        await plain.serverVersions();
        const { rows } = await monitor.query(
          'SELECT COUNT(*) AS N FROM MON$STATEMENTS WHERE MON$ATTACHMENT_ID = ? AND MON$SQL_TEXT IS NOT NULL',
          [plainId],
        );
        expect(rows).toEqual([{ N: 0 }]);
      } finally {
        await plain.detach();
      }
    });
  });
}
