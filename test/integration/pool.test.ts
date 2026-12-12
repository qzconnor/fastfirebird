// M6: Verbindungspool gegen FB 3, 4 und 5.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Attachment, createDatabase, createPool, type Pool, type PoolOptions } from '../../src/index.ts';
import { AVAILABLE, SERVERS, scratchDatabase } from './servers.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`Pool ${s.name} (Firebird ${s.version})`, () => {
    let owner: Attachment;
    const options = { host: s.host, port: s.port, user: s.user, password: s.password };
    const database = scratchDatabase(s, 'pool');
    const pools: Pool[] = [];
    const pool = (extra: Partial<PoolOptions> = {}) => {
      const p = createPool({ ...options, database, ...extra });
      pools.push(p);
      return p;
    };

    beforeAll(async () => {
      owner = await createDatabase({ ...options, database });
      await owner.query('CREATE TABLE P (ID INTEGER NOT NULL PRIMARY KEY, S VARCHAR(20))');
    });

    afterAll(async () => {
      for (const p of pools) await p.close();
      await owner?.dropDatabase();
    });

    it('verteilt viele parallele Abfragen auf höchstens max Verbindungen', async () => {
      const p = pool({ max: 4, statementCache: 8 });
      let peak = 0;
      const results = await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          p.withConnection(async (att) => {
            peak = Math.max(peak, p.stats.total);
            const { rows } = await att.query<unknown[]>('SELECT CAST(? AS INTEGER) * 2 FROM RDB$DATABASE', [i], { rowMode: 'arrays' });
            return rows[0][0];
          }),
        ),
      );
      expect(results).toEqual(Array.from({ length: 200 }, (_, i) => i * 2));
      expect(peak).toBeLessThanOrEqual(4);
      expect(p.stats).toEqual({ total: 4, idle: 4, waiting: 0 });
      expect((await p.query('SELECT 1 AS X FROM RDB$DATABASE')).rows).toEqual([{ X: 1 }]);
    }, 30_000);

    it('rollt offene Transaktionen bei der Rückgabe zurück; transaction() schreibt fest oder rollt zurück', async () => {
      const p = pool({ max: 1 });
      await p.withConnection(async (att) => {
        const tx = await att.startTransaction();
        await att.query('INSERT INTO P VALUES (1, ?)', ['vergessen'], { transaction: tx });
      });
      expect((await p.query('SELECT COUNT(*) AS N FROM P')).rows).toEqual([{ N: 0 }]);
      await p.transaction(async (att, tx) => {
        await att.query('INSERT INTO P VALUES (2, ?)', ['fest'], { transaction: tx });
      });
      await expect(
        p.transaction(async (att, tx) => {
          await att.query('INSERT INTO P VALUES (3, ?)', ['zurück'], { transaction: tx });
          throw new Error('Abbruch');
        }),
      ).rejects.toThrow('Abbruch');
      expect((await p.query<unknown[]>('SELECT ID FROM P ORDER BY ID', [], { rowMode: 'arrays' })).rows).toEqual([[2]]);
      expect(
        (
          await p.executeBatch('INSERT INTO P VALUES (?, ?)', [
            [4, 'a'],
            [5, 'b'],
          ])
        ).rowsAffected,
      ).toEqual([1, 1]);
    });

    it('verwirft getrennte Verbindungen, begrenzt die Wartezeit, trennt Leerlauf und schließt', async () => {
      const p = pool({ max: 1, acquireTimeout: 200, idleTimeout: 150 });
      await p.withConnection(async (att) => att.destroy());
      expect(p.stats.total).toBe(0);
      expect((await p.query('SELECT 1 AS X FROM RDB$DATABASE')).rows).toEqual([{ X: 1 }]);

      const held = await p.acquire();
      await expect(p.acquire()).rejects.toThrow(/keine freie Verbindung/);
      const waiting = p.acquire();
      await p.release(held);
      await p.release(await waiting);

      await sleep(400);
      expect(p.stats.total).toBe(0);

      const busy = await p.acquire();
      const pending = p.acquire().catch((e) => e);
      await p.close();
      expect(String(await pending)).toMatch(/geschlossen/);
      await p.release(busy);
      expect(p.stats.total).toBe(0);
      await expect(p.acquire()).rejects.toThrow(/geschlossen/);
    });
  });
}
