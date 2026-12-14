// M5: Batch-API (op_batch_*, ab FB 4) und Zeile-für-Zeile-Ersatz (FB 3) gegen FB 3, 4 und 5.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Attachment, BatchError, createDatabase } from '../../src/index.ts';
import { AVAILABLE, SERVERS, scratchDatabase } from './servers.ts';

const TYPES = `ID INTEGER NOT NULL PRIMARY KEY, SI SMALLINT, BI BIGINT, DBL DOUBLE PRECISION, VC VARCHAR(50) CHARACTER SET UTF8,
  TS TIMESTAMP, NUM NUMERIC(18,4), B BOOLEAN, D DATE, CH CHAR(10) CHARACTER SET UTF8, NI INTEGER`;

function row(i: number): unknown[] {
  return [
    i,
    (i % 60000) - 30000,
    i % 3 === 0 ? 2 ** 40 + i : i, // INTEGER und BIGINT gemischt
    i / 7,
    i % 5 === 0 ? '' : `Zeile ${i} äöü €𝄞`,
    new Date(Date.UTC(2020, 0, 1) + i * 1000),
    i % 4 === 0 ? i / 8 : i, // Ganzzahl und Bruch gemischt: Spalte geht als Text
    i % 2 === 0,
    new Date(Date.UTC(2021, 5, 1 + (i % 28))),
    `c${i % 1000}`,
    i % 10 === 0 ? null : i * 3,
  ];
}

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`Batch ${s.name} (Firebird ${s.version})`, () => {
    let att: Attachment;
    const options = { host: s.host, port: s.port, user: s.user, password: s.password };
    const database = scratchDatabase(s, 'batch');

    beforeAll(async () => {
      att = await createDatabase({ ...options, database, defaultCharset: 'UTF8' });
      await att.query(`CREATE TABLE T (${TYPES})`);
      await att.query('CREATE TABLE U (ID INTEGER NOT NULL PRIMARY KEY, TXT BLOB SUB_TYPE TEXT, BIN BLOB SUB_TYPE BINARY)');
      await att.query('CREATE TABLE W (ID INTEGER NOT NULL PRIMARY KEY, V VARCHAR(8000) CHARACTER SET OCTETS)');
    }, 30_000);

    afterAll(async () => {
      await att?.dropDatabase();
    });

    it('fügt viele Zeilen mit allen gängigen Typen ein; Werte wie bei Einzelausführung', async () => {
      const n = s.version >= 4 ? 20_000 : 500;
      const rows = Array.from({ length: n }, (_, i) => row(i + 1));
      const tx = await att.startTransaction();
      const st = await att.prepare(tx, 'INSERT INTO T VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const result = await st.executeBatch(tx, rows);
      expect(result.rowCount).toBe(n);
      expect(result.errors).toEqual([]);
      expect(result.rowsAffected.every((c) => c === 1)).toBe(true);
      // Vergleich: dieselben Werte einzeln eingefügt (ID + 1 000 000)
      for (const r of rows.slice(0, 50)) await st.execute(tx, [(r[0] as number) + 1_000_000, ...r.slice(1)]);
      await st.close();
      const { rows: diff } = await att.query<unknown[]>(
        `SELECT COUNT(*) FROM T A JOIN T B ON B.ID = A.ID + 1000000 WHERE A.ID <= 50
           AND A.SI = B.SI AND A.BI = B.BI AND A.DBL = B.DBL AND A.VC = B.VC AND A.TS = B.TS AND A.NUM = B.NUM
           AND A.B = B.B AND A.D = B.D AND A.CH = B.CH AND A.NI IS NOT DISTINCT FROM B.NI`,
        [],
        { transaction: tx, rowMode: 'arrays' },
      );
      expect(diff).toEqual([[50]]);
      const { rows: check } = await att.query<unknown[]>('SELECT ID, BI, NUM, VC, NI FROM T WHERE ID IN (4, 5, 10) ORDER BY ID', [], {
        transaction: tx,
        rowMode: 'arrays',
      });
      expect(check).toEqual([
        [4, 4, 0.5, 'Zeile 4 äöü €𝄞', 12],
        [5, 5, 5, '', 15],
        [10, 10, 10, '', null],
      ]);
      await tx.rollback();
    }, 60_000);

    it('meldet die erste gescheiterte Zeile (BatchError) oder alle mit continueOnError', async () => {
      const tx = await att.startTransaction();
      const sql = 'INSERT INTO T (ID, VC) VALUES (?, ?)';
      const e = await att
        .executeBatch(
          sql,
          [
            [1, 'a'],
            [2, 'b'],
            [1, 'doppelt'],
            [3, 'c'],
          ],
          { transaction: tx },
        )
        .catch((x) => x);
      expect(e).toBeInstanceOf(BatchError);
      expect(e.index).toBe(2);
      expect(e.symbol).toBe('unique_key_violation');
      expect(e.result.rowsAffected.slice(0, 3)).toEqual([1, 1, -1]);
      // Zeilen vor dem Fehler sind in der Transaktion
      expect((await att.query('SELECT COUNT(*) AS N FROM T', [], { transaction: tx })).rows).toEqual([{ N: 2 }]);

      const result = await att.executeBatch(
        sql,
        [
          [10, 'x'],
          [1, 'doppelt'],
          [11, 'y'],
          [2, 'doppelt'],
          [12, 'z'],
        ],
        {
          transaction: tx,
          continueOnError: true,
        },
      );
      expect(result.rowCount).toBe(5);
      expect(result.rowsAffected).toEqual([1, -1, 1, -1, 1]);
      expect(result.errors.map((x) => x.index)).toEqual([1, 3]);
      expect(result.errors[0].error?.symbol).toBe('unique_key_violation');
      expect((await att.query('SELECT COUNT(*) AS N FROM T', [], { transaction: tx })).rows).toEqual([{ N: 5 }]);
      await tx.rollback();
    }, 60_000);

    it('BLOBs im Batch: Buffer, Text, BlobId, Strom, NULL', async () => {
      const tx = await att.startTransaction();
      const writer = await att.createBlob(tx);
      await writer.write(Buffer.alloc(200_000, 7));
      const id = await writer.close();
      const big = Buffer.alloc(300_000, 3);
      const result = await att.executeBatch(
        'INSERT INTO U (ID, TXT, BIN) VALUES (?, ?, ?)',
        [
          [1, 'äöü'.repeat(1000), big],
          [2, null, id],
          [3, 'kurz', null],
        ],
        { transaction: tx },
      );
      expect(result.rowsAffected).toEqual([1, 1, 1]);
      const { rows } = await att.query<unknown[]>('SELECT ID, TXT, BIN FROM U ORDER BY ID', [], { transaction: tx, rowMode: 'arrays' });
      expect(rows[0][1]).toBe('äöü'.repeat(1000));
      expect((rows[0][2] as Buffer).equals(big)).toBe(true);
      expect(rows[1][1]).toBeNull();
      expect((rows[1][2] as Buffer).equals(Buffer.alloc(200_000, 7))).toBe(true);
      expect(rows[2]).toEqual([3, 'kurz', null]);
      await tx.rollback();
    }, 60_000);

    it('teilt Batches über 16 MiB auf und lässt sich wiederholt ausführen', async () => {
      const n = s.version >= 4 ? 2400 : 200;
      const rows = Array.from({ length: n }, (_, i) => [i + 1, Buffer.alloc(8000, i & 0xff)]);
      const tx = await att.startTransaction();
      const st = await att.prepare(tx, 'INSERT INTO W (ID, V) VALUES (?, ?)');
      expect((await st.executeBatch(tx, rows)).rowCount).toBe(n);
      expect((await st.executeBatch(tx, [[n + 1, Buffer.alloc(1)]])).rowsAffected).toEqual([1]);
      expect((await st.executeBatch(tx, [])).rowCount).toBe(0);
      await st.close();
      const { rows: check } = await att.query<unknown[]>('SELECT COUNT(*), SUM(OCTET_LENGTH(V)) FROM W', [], {
        transaction: tx,
        rowMode: 'arrays',
      });
      expect(check).toEqual([[n + 1, n * 8000 + 1]]);
      await tx.rollback();
    }, 60_000);

    it('Fehlerpositionen stimmen über mehrere op_batch_msg-Pakete hinweg', async () => {
      // 2 KB je Zeile: rund 32 Zeilen je Paket (BATCH_MSG_BYTES 64 KiB), 300 Zeilen also in etwa 10 Paketen
      const rows = Array.from({ length: 300 }, (_, i) => [i + 1, Buffer.alloc(2000, i & 0xff)]);
      rows[3] = [1, Buffer.alloc(2000)]; // doppelt mit Zeile 0
      rows[250] = [2, Buffer.alloc(2000)]; // doppelt mit Zeile 1
      const sql = 'INSERT INTO W (ID, V) VALUES (?, ?)';
      const tx = await att.startTransaction();
      const result = await att.executeBatch(sql, rows, { transaction: tx, continueOnError: true });
      expect(result.rowCount).toBe(300);
      expect(result.errors.map((x) => x.index)).toEqual([3, 250]);
      expect(result.rowsAffected.filter((c) => c === 1)).toHaveLength(298);
      await tx.rollback();

      const tx2 = await att.startTransaction();
      const e = await att
        .executeBatch(
          sql,
          rows.filter((_, i) => i !== 3),
          { transaction: tx2 },
        )
        .catch((x) => x);
      expect(e).toBeInstanceOf(BatchError);
      expect(e.index).toBe(249);
      const { rows: count } = await att.query<unknown[]>('SELECT COUNT(*) FROM W', [], { transaction: tx2, rowMode: 'arrays' });
      expect(count).toEqual([[249]]);
      await tx2.rollback();
    }, 60_000);

    it('lehnt Anweisungen mit Ergebnis ab; Typkonflikte werden gemeldet', async () => {
      const tx = await att.startTransaction();
      const st = await att.prepare(tx, 'SELECT ID FROM T WHERE ID = ?');
      await expect(st.executeBatch(tx, [[1]])).rejects.toThrow(/Ergebnis/);
      await st.close();
      await expect(
        att.executeBatch(
          'INSERT INTO T (ID, B) VALUES (?, ?)',
          [
            [1, true],
            [2, 'ja'],
          ],
          { transaction: tx },
        ),
      ).rejects.toThrow(s.version >= 4 ? /anderen Typ/ : /./);
      await tx.rollback();
    });
  });
}
