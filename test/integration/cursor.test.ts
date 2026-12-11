// M3: Cursor mit Vorausabruf, execute+fetch in einem Paket, Codegen-Decoder gegen FB 3, 4 und 5.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Attachment, connect, createDatabase, FirebirdError } from '../../src/index.ts';
import { AVAILABLE, SERVERS, scratchDatabase } from './servers.ts';

/** 1 ... 10 000 (FB begrenzt Rekursion auf 1024 Ebenen, daher Kreuzprodukt). */
const NUMBERS = `WITH RECURSIVE R (N) AS (SELECT 0 FROM RDB$DATABASE UNION ALL SELECT N + 1 FROM R WHERE N < 99)
  SELECT A.N * 100 + B.N + 1 AS N, LPAD('', MOD(A.N * 100 + B.N, 40), 'x') AS S FROM R A CROSS JOIN R B ORDER BY 1`;

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`Cursor ${s.name} (Firebird ${s.version})`, () => {
    let att: Attachment;
    const options = { host: s.host, port: s.port, user: s.user, password: s.password };
    const database = scratchDatabase(s, 'cursor');

    beforeAll(async () => {
      att = await createDatabase({ ...options, database, defaultCharset: 'UTF8' });
      await att.query('CREATE TABLE T (ID INTEGER NOT NULL PRIMARY KEY, TXT BLOB SUB_TYPE TEXT, D DATE, TS TIMESTAMP, N NUMERIC(18,4))');
    });

    afterAll(async () => {
      await att?.dropDatabase();
    });

    it('liest alle Zeilen einzeln und blockweise, mit kleinen und großen Blöcken', async () => {
      for (const fetchSize of [7, 400, 5000]) {
        const seen: number[] = [];
        for await (const row of await att.openCursor<unknown[]>(NUMBERS, [], { rowMode: 'arrays', fetchSize })) {
          seen.push(row[0] as number);
          expect(row[1]).toBe('x'.repeat((seen.length - 1) % 40));
        }
        expect(seen.length).toBe(10000);
        expect(seen[9999]).toBe(10000);
        let count = 0;
        const cursor = await att.openCursor(NUMBERS, [], { fetchSize, maxBuffered: 50 });
        for await (const rows of cursor.batches()) {
          // Gegendruck: nie viel mehr als maxBuffered + ein Block auf einmal
          expect(rows.length).toBeLessThanOrEqual(50 + 2 * fetchSize);
          count += rows.length;
        }
        expect(count).toBe(10000);
      }
    });

    it('break schließt den Cursor; Anweisung und Verbindung bleiben benutzbar', async () => {
      const tx = await att.startTransaction();
      const st = await att.prepare(tx, NUMBERS);
      let n = 0;
      for await (const _ of await st.openCursor(tx, [], { fetchSize: 100 })) if (++n === 150) break;
      expect(n).toBe(150);
      // erneut ausführen: der serverseitige Cursor wird im selben Paket geschlossen
      expect((await st.execute<unknown[]>(tx, [], { rowMode: 'arrays' })).rows.length).toBe(10000);
      await st.close();
      await tx.commit();
      expect((await att.query('SELECT 1 AS X FROM RDB$DATABASE')).rows).toEqual([{ X: 1 }]);
    });

    it('andere Abfragen laufen, während ein Cursor offen ist', async () => {
      const cursor = await att.openCursor<unknown[]>(NUMBERS, [], { rowMode: 'arrays', fetchSize: 50, maxBuffered: 100 });
      const first = await cursor.nextRows();
      expect(first?.[0]).toEqual([1, '']);
      // dazwischen: Abfragen, auch gleichzeitig, auf derselben Verbindung
      const [a, b] = await Promise.all([
        att.query<unknown[]>('SELECT COUNT(*) FROM RDB$RELATIONS', [], { rowMode: 'arrays' }),
        att.query<unknown[]>(NUMBERS, [], { rowMode: 'arrays', fetchSize: 33 }),
      ]);
      expect(a.rows[0][0]).toBeGreaterThan(10);
      expect(b.rows.length).toBe(10000);
      let total = first?.length ?? 0;
      let last = 0;
      for (let rows = await cursor.nextRows(); rows; rows = await cursor.nextRows()) {
        total += rows.length;
        last = rows[rows.length - 1][0] as number;
      }
      expect(total).toBe(10000);
      expect(last).toBe(10000);
    });

    it('erneutes Ausführen bei offenem Cursor wird abgelehnt', async () => {
      const tx = await att.startTransaction();
      const st = await att.prepare(tx, NUMBERS);
      const cursor = await st.openCursor(tx);
      await expect(st.execute(tx)).rejects.toThrow(/offenen Cursor/);
      await cursor.close();
      expect((await st.execute(tx)).rows.length).toBe(10000);
      await st.close();
      await tx.commit();
    });

    it('Fehler mitten im Ergebnis kommt nach den Zeilen davor; Verbindung bleibt benutzbar', async () => {
      const sql = `WITH RECURSIVE R (N) AS (SELECT 1 FROM RDB$DATABASE UNION ALL SELECT N + 1 FROM R WHERE N < 1000)
        SELECT N, 1000 / (N - 700) AS Q FROM R`;
      const seen: number[] = [];
      const error = await (async () => {
        for await (const row of await att.openCursor<unknown[]>(sql, [], { rowMode: 'arrays', fetchSize: 64 })) seen.push(row[0] as number);
      })().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FirebirdError);
      expect((error as FirebirdError).sqlState).toBe('22012');
      expect(seen).toEqual(Array.from({ length: 699 }, (_, i) => i + 1));
      await expect(att.query(sql, [], { fetchSize: 64 })).rejects.toThrow(/divi/i);
      expect((await att.query('SELECT 2 AS X FROM RDB$DATABASE')).rows).toEqual([{ X: 2 }]);
    });

    it('löst BLOBs je Block auf; Anweisungen ohne Cursor liefern ihre eine Zeile', async () => {
      const tx = await att.startTransaction();
      const ins = await att.prepare(tx, 'INSERT INTO T (ID, TXT) VALUES (?, ?)');
      for (let i = 1; i <= 300; i++) await ins.execute(tx, [i, `Text ${i} ${'ä'.repeat(i)}`]);
      await ins.close();
      await tx.commit();
      let n = 0;
      for await (const row of await att.openCursor('SELECT ID, TXT FROM T ORDER BY ID', [], { fetchSize: 64 })) {
        n++;
        expect(row.TXT).toBe(`Text ${row.ID} ${'ä'.repeat(row.ID as number)}`);
      }
      expect(n).toBe(300);
      const one = await att.openCursor<unknown[]>("INSERT INTO T (ID, TXT) VALUES (1000, 'z') RETURNING ID, TXT", [], {
        rowMode: 'arrays',
      });
      expect(await one.nextRows()).toEqual([[1000, 'z']]);
      expect(await one.nextRows()).toBeUndefined();
      await att.query('DELETE FROM T');
    });

    it('interpretierender Decoder (codegen: false) liefert dieselben Werte', async () => {
      await att.query('INSERT INTO T (ID, TXT, D, TS, N) VALUES (?, ?, ?, ?, ?)', [
        1,
        'a',
        new Date(2024, 1, 29),
        new Date(2024, 2, 31, 2, 30),
        '-12.3456',
      ]);
      const sql = `SELECT ID, TXT, D, TS, N, CAST(N AS DOUBLE PRECISION) AS F, 'é' AS E, CAST('ab' AS CHAR(4)) AS C FROM T`;
      const slow = await connect({ ...options, database, codegen: false });
      try {
        for (const rowMode of ['objects', 'arrays'] as const) {
          expect((await slow.query(sql, [], { rowMode })).rows).toEqual((await att.query(sql, [], { rowMode })).rows);
          expect((await slow.query(NUMBERS, [], { rowMode })).rows).toEqual((await att.query(NUMBERS, [], { rowMode })).rows);
        }
      } finally {
        await slow.detach();
      }
      expect((await att.query(sql)).rows).toEqual([
        { ID: 1, TXT: 'a', D: new Date(2024, 1, 29), TS: new Date(2024, 2, 31, 2, 30), N: -12.3456, F: -12.3456, E: 'é', C: 'ab  ' },
      ]);
      await att.query('DELETE FROM T');
    });
  });
}
