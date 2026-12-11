// M3: RowReader (openReader) und Spaltenmodus (queryColumnar) gegen FB 3, 4 und 5, verglichen mit query().

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Attachment, createDatabase, FirebirdError, type ValueOptions } from '../../src/index.ts';
import { AVAILABLE, SERVERS, scratchDatabase } from './servers.ts';

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`RowReader und Spaltenmodus ${s.name} (Firebird ${s.version})`, () => {
    let att: Attachment;
    const options = { host: s.host, port: s.port, user: s.user, password: s.password };
    const database = scratchDatabase(s, 'views');
    const fb4 = s.version >= 4;
    const SELECT = 'SELECT * FROM V ORDER BY ID';

    beforeAll(async () => {
      att = await createDatabase({ ...options, database, defaultCharset: 'UTF8' });
      const extra = fb4 ? ', I128 INT128, DF DECFLOAT(16), TSZ TIMESTAMP WITH TIME ZONE' : '';
      await att.query(`CREATE TABLE V (ID INTEGER NOT NULL, SI SMALLINT, BI BIGINT, DBL DOUBLE PRECISION, FL FLOAT,
        NUM NUMERIC(18,4), NUM9 NUMERIC(9,2), B BOOLEAN, D DATE, TS TIMESTAMP, T TIME, VC VARCHAR(50), CH CHAR(5),
        OCT VARCHAR(10) CHARACTER SET OCTETS, TXT BLOB SUB_TYPE TEXT, BIN BLOB SUB_TYPE BINARY${extra})`);
      const extraCols = fb4 ? ', I128, DF, TSZ' : '';
      const extraValues = fb4
        ? `, IIF(MOD(N, 8) = 0, NULL, CAST(N AS INT128) * 170141183460469231731687303715884),
           IIF(MOD(N, 9) = 1, NULL, CAST(N AS DECFLOAT(16)) / 3),
           DATEADD(N HOUR TO TIMESTAMP '2024-03-30 12:00:00 Europe/Berlin')`
        : '';
      await att.query(`INSERT INTO V (ID, SI, BI, DBL, FL, NUM, NUM9, B, D, TS, T, VC, CH, OCT, TXT, BIN${extraCols})
        WITH RECURSIVE R (N) AS (SELECT 1 FROM RDB$DATABASE UNION ALL SELECT N + 1 FROM R WHERE N < 1000)
        SELECT N, IIF(MOD(N, 7) = 0, NULL, MOD(N * 37, 60000) - 30000),
          IIF(MOD(N, 11) = 0, NULL, CAST(N AS BIGINT) * 92233720368547 * IIF(MOD(N, 2) = 0, 1, -1)),
          IIF(MOD(N, 13) = 0, NULL, N / 7.0e0), CAST(N / 3.0 AS FLOAT), N * 1234.5678, N * 1.25,
          IIF(MOD(N, 5) = 0, NULL, MOD(N, 2) = 0), DATEADD(N DAY TO DATE '1999-12-25'),
          DATEADD(N * 3607 SECOND TO TIMESTAMP '2024-03-30 22:00:00'), DATEADD(N * 61 SECOND TO TIME '00:00:00'),
          IIF(MOD(N, 3) = 0, NULL, SUBSTRING('äxäxäxäxäxäxäxäxäxäxäxäxäxäxäxäxäxäxäxäx' FROM 1 FOR MOD(N, 40))), IIF(MOD(N, 4) = 0, NULL, SUBSTRING('äöüßé€' FROM MOD(N, 6) + 1 FOR 2)),
          IIF(MOD(N, 9) = 0, NULL, CAST('o' || N AS VARCHAR(10) CHARACTER SET OCTETS)),
          IIF(MOD(N, 25) = 1, 'Text ' || N || ' ' || SUBSTRING('üüüüüüüüüüüüüüüüüüüüüüüüüüüüüü' FROM 1 FOR MOD(N, 30)), NULL),
          IIF(MOD(N, 100) = 3, CAST('bin' || N AS BLOB SUB_TYPE BINARY), NULL)${extraValues}
        FROM R`);
    });

    afterAll(async () => {
      await att?.dropDatabase();
    });

    it('openReader liefert dieselben Werte wie query (Blockgrößen, Wertoptionen)', async () => {
      const variants: Array<{ fetchSize: number; values?: Partial<ValueOptions> }> = [
        { fetchSize: 7 },
        { fetchSize: 400 },
        { fetchSize: 128, values: { bigint: 'string', numeric: 'scaled', dateTime: 'epoch', int128: 'bigint', decfloat: 'object' } },
      ];
      for (const { fetchSize, values } of variants) {
        const want = (await att.query<unknown[]>(SELECT, [], { rowMode: 'arrays', values })).rows;
        const got: unknown[][] = [];
        for await (const row of await att.openReader(SELECT, [], { fetchSize, values })) got.push(row.toArray());
        expect(got).toEqual(want);
      }
    });

    it('batches() mit typisierten Gettern', async () => {
      const want = (await att.query<Record<string, unknown>>(SELECT)).rows;
      const reader = await att.openReader(SELECT, [], { fetchSize: 100, maxBuffered: 150 });
      let r = 0;
      for await (const row of reader.batches()) {
        const [ID, BI, NUM, B, D, TS, VC, CH, TXT] = ['ID', 'BI', 'NUM', 'B', 'D', 'TS', 'VC', 'CH', 'TXT'].map((n) => row.indexOf(n));
        while (row.next()) {
          const w = want[r++];
          expect(row.getNumber(ID)).toBe(w.ID);
          expect(row.isNull(BI) ? null : row.getBigInt(BI)).toBe(w.BI === null ? null : BigInt(w.BI as number | bigint));
          expect(row.getNumber(NUM)).toBe(w.NUM);
          expect(row.isNull(B) ? null : row.getBoolean(B)).toBe(w.B);
          expect(row.getDate(D)).toEqual(w.D);
          expect(row.getDate(TS)).toEqual(w.TS);
          expect(row.isNull(VC) ? null : row.getString(VC)).toBe(w.VC);
          expect(row.isNull(CH) ? null : row.getString(CH)).toBe(w.CH);
          expect(row.isNull(TXT) ? null : row.getString(TXT)).toBe(w.TXT);
        }
      }
      expect(r).toBe(1000);
    });

    it('queryColumnar liefert je Spalte dieselben Werte wie query', async () => {
      const values: Partial<ValueOptions> = { bigint: 'bigint', dateTime: 'epoch' };
      const want = (await att.query<unknown[]>(SELECT, [], { rowMode: 'arrays', values })).rows;
      const table = await att.queryColumnar(SELECT, [], { values, fetchSize: 300 });
      expect(table.rowCount).toBe(1000);
      const types = Object.fromEntries(table.columns.map((c, i) => [c.name, table.vectors[i].type]));
      expect(types).toMatchObject({
        ID: 'int32',
        SI: 'int32',
        BI: 'int64',
        DBL: 'float64',
        FL: 'float64',
        NUM: 'float64',
        NUM9: 'float64',
        B: 'boolean',
        D: 'date',
        TS: 'timestamp',
        T: 'value',
        VC: 'string',
        CH: 'string',
        OCT: 'value',
        TXT: 'value',
        BIN: 'value',
      });
      table.vectors.forEach((v, i) => {
        for (let r = 0; r < table.rowCount; r++) expect(v.get(r), `${table.columns[i].name} Zeile ${r}`).toEqual(want[r][i]);
      });
      const empty = await att.queryColumnar('SELECT ID, VC FROM V WHERE ID < 0');
      expect(empty.rowCount).toBe(0);
      expect(empty.vectors.map((v) => v.length)).toEqual([0, 0]);
    });

    it('Abbruch, Fehler mitten im Ergebnis und Anweisungen ohne Cursor', async () => {
      let n = 0;
      for await (const row of await att.openReader(SELECT, [], { fetchSize: 50 })) {
        expect(row.getNumber(0)).toBe(++n);
        if (n === 120) break;
      }
      const sql = 'SELECT ID, 100 / (ID - 700) AS Q FROM V ORDER BY ID';
      const seen: number[] = [];
      const error = await (async () => {
        for await (const row of await att.openReader(sql, [], { fetchSize: 64 })) seen.push(row.getNumber(0));
      })().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FirebirdError);
      expect(seen.length).toBe(699);
      const tx = await att.startTransaction();
      const one = await att.openReader("UPDATE V SET VC = 'neu' WHERE ID = 2 RETURNING ID, VC", [], { transaction: tx });
      const rows: unknown[][] = [];
      for await (const row of one) rows.push(row.toArray());
      expect(rows).toEqual([[2, 'neu']]);
      const columnar = await att.queryColumnar('UPDATE V SET VC = ? WHERE ID = 3 RETURNING VC', ['x'], { transaction: tx });
      expect(columnar.vectors[0].get(0)).toBe('x');
      await tx.rollback();
      expect((await att.query('SELECT COUNT(*) AS N FROM V')).rows).toEqual([{ N: 1000 }]);
    });
  });
}
