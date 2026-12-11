// M2: Transaktionen, prepare/execute/fetch, Parameter, BLOBs und Fehler gegen FB 3, 4 und 5.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Attachment, createDatabase, FirebirdError } from '../../src/index.ts';
import { AVAILABLE, SERVERS, scratchDatabase } from './servers.ts';

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`SQL ${s.name} (Firebird ${s.version})`, () => {
    let att: Attachment;

    beforeAll(async () => {
      att = await createDatabase({
        host: s.host,
        port: s.port,
        database: scratchDatabase(s, 'sql'),
        user: s.user,
        password: s.password,
        defaultCharset: 'UTF8',
      });
      await att.query(`CREATE TABLE T (
        ID INTEGER NOT NULL PRIMARY KEY,
        S VARCHAR(50),
        C CHAR(10),
        N NUMERIC(18,4),
        D DATE,
        TS TIMESTAMP,
        B BOOLEAN,
        DBL DOUBLE PRECISION,
        BIG BIGINT,
        TXT BLOB SUB_TYPE TEXT,
        BIN BLOB SUB_TYPE BINARY)`);
      await att.query(`CREATE PROCEDURE ADD_ONE (X INTEGER) RETURNS (Y INTEGER) AS BEGIN Y = X + 1; END`);
    });

    afterAll(async () => {
      await att?.dropDatabase();
    });

    it('fügt mit Parametern ein und liest dieselben Werte zurück', async () => {
      const ts = new Date(2024, 2, 31, 2, 30, 15, 250);
      const values = [1, 'Grüße 😀', 'abc', 12.5, new Date(2024, 1, 29), ts, true, 0.1, 2 ** 53, 'Text', Buffer.from([0, 1, 2, 255])];
      const ins = await att.query(
        'INSERT INTO T (ID, S, C, N, D, TS, B, DBL, BIG, TXT, BIN) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        values,
      );
      expect(ins.rowsAffected).toBe(1);
      expect(ins.rows).toEqual([]);
      const { rows, columns } = await att.query('SELECT ID, S, C, N, D, TS, B, DBL, BIG, TXT, BIN FROM T WHERE ID = ?', [1]);
      expect(columns.map((c) => c.type)).toEqual([
        'INTEGER',
        'VARCHAR',
        'CHAR',
        'NUMERIC',
        'DATE',
        'TIMESTAMP',
        'BOOLEAN',
        'DOUBLE PRECISION',
        'BIGINT',
        'BLOB',
        'BLOB',
      ]);
      expect(rows).toEqual([
        {
          ID: 1,
          S: 'Grüße 😀',
          C: 'abc       ',
          N: 12.5,
          D: new Date(2024, 1, 29),
          TS: ts,
          B: true,
          DBL: 0.1,
          BIG: 2 ** 53,
          TXT: 'Text',
          BIN: Buffer.from([0, 1, 2, 255]),
        },
      ]);
      const big = await att.query('SELECT BIG FROM T WHERE ID = 1', [], { values: { bigint: 'bigint' }, rowMode: 'arrays' });
      expect(big.rows).toEqual([[2n ** 53n]]);
      await att.query('DELETE FROM T');
    });

    it('NULL-Parameter und NULL-Werte', async () => {
      await att.query('INSERT INTO T (ID, S, N, TXT) VALUES (?, ?, ?, ?)', [2, null, undefined, null]);
      const { rows } = await att.query<unknown[]>('SELECT S, N, TXT, D FROM T WHERE ID = 2', [], { rowMode: 'arrays' });
      expect(rows).toEqual([[null, null, null, null]]);
      await att.query('DELETE FROM T');
    });

    it('Transaktionen: Rollback verwirft, Commit schreibt fest, Retaining bleibt offen', async () => {
      const tx = await att.startTransaction({ isolation: 'snapshot' });
      await att.query('INSERT INTO T (ID) VALUES (10)', [], { transaction: tx });
      await tx.rollback();
      expect(tx.active).toBe(false);
      await expect(tx.commit()).rejects.toThrow(/beendet/);
      expect((await att.query('SELECT COUNT(*) AS N FROM T')).rows[0].N).toBe(0);

      const tx2 = await att.startTransaction();
      await att.query('INSERT INTO T (ID) VALUES (11)', [], { transaction: tx2 });
      await tx2.commitRetaining();
      await att.query('INSERT INTO T (ID) VALUES (12)', [], { transaction: tx2 });
      await tx2.rollbackRetaining();
      expect(tx2.active).toBe(true);
      await tx2.commit();
      expect((await att.query<unknown[]>('SELECT ID FROM T ORDER BY ID', [], { rowMode: 'arrays' })).rows).toEqual([[11]]);

      const ro = await att.startTransaction({ readOnly: true });
      const e = await att.query('INSERT INTO T (ID) VALUES (13)', [], { transaction: ro }).catch((err: unknown) => err);
      expect(e).toBeInstanceOf(FirebirdError);
      expect((e as FirebirdError).symbol).toBe('read_only_trans');
      await ro.rollback();
      await att.query('DELETE FROM T');
    });

    it('führt eine vorbereitete Anweisung mehrfach aus, auch nach Commit (Cursor serverseitig geschlossen)', async () => {
      const tx = await att.startTransaction();
      const st = await att.prepare(tx, 'SELECT CAST(? AS INTEGER) * 2 AS X FROM RDB$DATABASE');
      expect(st.kind).toBe('select');
      expect(st.parameters.map((p) => p.type)).toEqual(['INTEGER']);
      for (const n of [1, 2, 3]) expect((await st.execute(tx, [n])).rows).toEqual([{ X: n * 2 }]);
      await tx.commit();
      const tx2 = await att.startTransaction();
      expect((await st.execute(tx2, [21])).rows).toEqual([{ X: 42 }]);
      await st.close();
      await expect(st.execute(tx2, [1])).rejects.toThrow(/geschlossen/);
      await tx2.commit();
    });

    it('holt viele Zeilen in mehreren Blöcken und über viele TCP-Pakete', async () => {
      const sql = `WITH RECURSIVE R (N) AS (SELECT 1 FROM RDB$DATABASE UNION ALL SELECT N + 1 FROM R WHERE N < 1000)
        SELECT N, RPAD('', 1000, 'é') AS S FROM R`;
      const small = await att.query<unknown[]>(sql, [], { fetchSize: 7, rowMode: 'arrays' });
      expect(small.rows.length).toBe(1000);
      expect(small.rows[999]).toEqual([1000, 'é'.repeat(1000)]);
      const large = await att.query<unknown[]>(sql, [], { fetchSize: 1000, rowMode: 'arrays' });
      expect(large.rows.map((r) => r[0])).toEqual(small.rows.map((r) => r[0]));
    });

    it('EXECUTE PROCEDURE und INSERT ... RETURNING liefern eine Zeile (op_execute2)', async () => {
      expect((await att.query('EXECUTE PROCEDURE ADD_ONE(?)', [41])).rows).toEqual([{ Y: 42 }]);
      const r = await att.query('INSERT INTO T (ID, S) VALUES (?, ?) RETURNING ID, S', [20, 'x']);
      expect(r.rows).toEqual([{ ID: 20, S: 'x' }]);
      expect((await att.query('UPDATE T SET S = ? WHERE ID >= ?', ['y', 0])).rowsAffected).toBe(1);
      expect((await att.query('DELETE FROM T')).rowsAffected).toBe(1);
    });

    it('große BLOBs (mehrere Segmente) schreiben und lesen', async () => {
      const text = 'äöü😀'.repeat(30000); // 330 000 Bytes UTF-8
      const bin = Buffer.alloc(200000);
      for (let i = 0; i < bin.length; i++) bin[i] = (i * 7) & 0xff;
      await att.query('INSERT INTO T (ID, TXT, BIN) VALUES (?, ?, ?)', [30, text, bin]);
      const { rows } = await att.query('SELECT TXT, BIN, OCTET_LENGTH(BIN) AS L FROM T WHERE ID = 30');
      expect(rows[0].TXT).toBe(text);
      expect(rows[0].L).toBe(bin.length);
      expect((rows[0].BIN as Buffer).equals(bin)).toBe(true);
      await att.query('DELETE FROM T');
    });

    it('Fehler beim Ausführen lassen Transaktion und Verbindung benutzbar', async () => {
      const tx = await att.startTransaction();
      await att.query('INSERT INTO T (ID) VALUES (40)', [], { transaction: tx });
      const e = await att.query('INSERT INTO T (ID) VALUES (40)', [], { transaction: tx }).catch((err: unknown) => err);
      expect(e).toBeInstanceOf(FirebirdError);
      expect((e as FirebirdError).symbol).toBe('unique_key_violation');
      expect((e as FirebirdError).sqlState).toBe('23000');
      await att.query('INSERT INTO T (ID) VALUES (41)', [], { transaction: tx });
      await tx.commit();
      expect((await att.query('SELECT COUNT(*) AS N FROM T')).rows[0].N).toBe(2);
      await expect(att.query('SELECT * FROM NICHT_DA')).rejects.toThrow(/Table unknown/);
      await expect(att.query('SELECT CAST(? AS INTEGER) FROM RDB$DATABASE', ['x'])).rejects.toBeInstanceOf(FirebirdError);
      await expect(att.query('SELECT CAST(? AS INTEGER) FROM RDB$DATABASE', [])).rejects.toThrow(RangeError);
      await att.query('DELETE FROM T');
    });

    it('serialisiert gleichzeitige Abfragen auf einer Verbindung', async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          att.query<unknown[]>('SELECT CAST(? AS INTEGER) FROM RDB$DATABASE', [i], { rowMode: 'arrays' }),
        ),
      );
      expect(results.map((r) => r.rows[0][0])).toEqual(Array.from({ length: 20 }, (_, i) => i));
    });

    it('beschreibt sehr breite Ergebnisse (Nachfrage mit isc_info_sql_sqlda_start)', async () => {
      const n = 1200;
      const cols = Array.from({ length: n }, (_, i) => `${i} AS A_LONG_COLUMN_NAME_${i}`).join(', ');
      const { rows, columns } = await att.query<unknown[]>(`SELECT ${cols} FROM RDB$DATABASE`, [], { rowMode: 'arrays' });
      expect(columns.length).toBe(n);
      expect(columns[n - 1].name).toBe(`A_LONG_COLUMN_NAME_${n - 1}`);
      expect(rows[0][n - 1]).toBe(n - 1);
    });

    it('Parameter für NUMERIC, Zeichensätze und Gleitkomma', async () => {
      const r = await att.query<unknown[]>(
        `SELECT CAST(? AS NUMERIC(9,2)), CAST(? AS NUMERIC(18,4)), CAST(? AS VARCHAR(10) CHARACTER SET WIN1252),
                CAST(? AS DOUBLE PRECISION), CAST(? AS FLOAT), CAST(? AS VARCHAR(5) CHARACTER SET OCTETS)
         FROM RDB$DATABASE`,
        [1.005, '-922337203685477.5808', '„x“€', '2.5', 1.5, Buffer.from('ab')],
        { rowMode: 'arrays', values: { numeric: 'string' } },
      );
      expect(r.rows).toEqual([['1.01', '-922337203685477.5808', '„x“€', 2.5, 1.5, Buffer.from('ab')]]);
    });

    it.skipIf(s.version < 4)('Parameter für INT128, DECFLOAT und Zeitzonentypen (ab FB 4)', async () => {
      const when = new Date(Date.UTC(2024, 5, 1, 12, 0, 0, 5));
      const r = await att.query<unknown[]>(
        `SELECT CAST(? AS INT128), CAST(? AS DECFLOAT(34)), CAST(? AS DECFLOAT(16)), CAST(? AS TIMESTAMP WITH TIME ZONE),
                CAST(? AS TIMESTAMP WITH TIME ZONE), CAST(? AS NUMERIC(38,2))
         FROM RDB$DATABASE`,
        [-(2n ** 100n), '1.230E+5', 0.1, when, '2024-03-31 01:30:00 Europe/Berlin', 2n ** 80n],
        { rowMode: 'arrays', values: { numeric: 'string', dateTime: 'string' } },
      );
      expect(r.rows).toEqual([
        [
          (-(2n ** 100n)).toString(),
          '1.230E+5',
          '0.1',
          { utc: '2024-06-01T12:00:00.0050', timeZone: 'UTC' },
          { utc: '2024-03-31T00:30:00.0000', timeZone: 'Europe/Berlin' },
          `${2n ** 80n}.00`,
        ],
      ]);
    });
  });
}
