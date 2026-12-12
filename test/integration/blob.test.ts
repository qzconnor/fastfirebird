// M5: BLOBs als Datenstrom (Vorausabruf beim Lesen, op_batch_segments beim Schreiben) gegen FB 3, 4 und 5.

import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Attachment, BlobId, connect, createDatabase, FirebirdError } from '../../src/index.ts';
import { AVAILABLE, SERVERS, scratchDatabase } from './servers.ts';

/** Deterministische Bytes (kein Muster, das zufällig mit Segmentgrenzen zusammenfällt). */
function bytes(n: number, seed = 1): Buffer {
  const b = Buffer.allocUnsafe(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 48271) % 2147483647;
    b[i] = x & 0xff;
  }
  return b;
}

for (const s of SERVERS) {
  describe.skipIf(!AVAILABLE.has(s.name))(`BLOB ${s.name} (Firebird ${s.version})`, () => {
    let att: Attachment;
    const options = { host: s.host, port: s.port, user: s.user, password: s.password };
    const database = scratchDatabase(s, 'blob');

    beforeAll(async () => {
      att = await createDatabase({ ...options, database, defaultCharset: 'UTF8' });
      await att.query('CREATE TABLE B (ID INTEGER NOT NULL PRIMARY KEY, DATA BLOB SUB_TYPE BINARY, TXT BLOB SUB_TYPE TEXT)');
    });

    afterAll(async () => {
      await att?.dropDatabase();
    }, 60_000);

    it('schreibt große BLOBs als Parameter und liest sie als Strom und am Stück', async () => {
      const tx = await att.startTransaction();
      // ungerade Länge: letztes Segment und letztes Paket sind kurz
      const data = bytes(5 * 1024 * 1024 + 12345);
      await att.query('INSERT INTO B (ID, DATA) VALUES (1, ?)', [data], { transaction: tx });
      const { rows } = await att.query<unknown[]>('SELECT DATA, OCTET_LENGTH(DATA) FROM B WHERE ID = 1', [], {
        transaction: tx,
        rowMode: 'arrays',
        values: { blob: 'id' },
      });
      const [id, length] = rows[0];
      expect(id).toBeInstanceOf(BlobId);
      expect(length).toBe(data.length);
      let crc = 0;
      let total = 0;
      for await (const chunk of await att.openBlob(tx, id as BlobId)) {
        expect(chunk.length).toBeLessThanOrEqual(65535);
        crc = crc32(chunk, crc);
        total += chunk.length;
      }
      expect(total).toBe(data.length);
      expect(crc).toBe(crc32(data));
      expect((await att.readBlob(tx, id as BlobId)).equals(data)).toBe(true);
      // Inhalt beim Fetch (Standard)
      const content = await att.query<unknown[]>('SELECT DATA FROM B WHERE ID = 1', [], { transaction: tx, rowMode: 'arrays' });
      expect((content.rows[0][0] as Buffer).equals(data)).toBe(true);
      await tx.commit();
    }, 60_000);

    it('BlobWriter: kleine und große Stücke, Text, Readable als Parameter', async () => {
      const tx = await att.startTransaction();
      const parts = [bytes(1, 2), bytes(70_000, 3), bytes(3, 4), bytes(300_000, 5), bytes(65535, 6), bytes(65536, 7)];
      const writer = await att.createBlob(tx);
      for (const p of parts) await writer.write(p);
      const id = await writer.close();
      await att.query('INSERT INTO B (ID, DATA) VALUES (2, ?)', [id], { transaction: tx });

      const text = 'äöü €𝄞 '.repeat(20_000);
      const textWriter = await att.createBlob(tx);
      await textWriter.write(text);
      await att.query('INSERT INTO B (ID, TXT) VALUES (3, ?)', [await textWriter.close()], { transaction: tx });

      const streamed = bytes(1_000_000, 8);
      const source = Readable.from(
        (function* () {
          for (let p = 0; p < streamed.length; p += 4096) yield streamed.subarray(p, p + 4096);
        })(),
      );
      await att.query('INSERT INTO B (ID, DATA) VALUES (4, ?)', [source], { transaction: tx });

      const { rows } = await att.query<unknown[]>('SELECT ID, DATA, TXT FROM B WHERE ID IN (2, 3, 4) ORDER BY ID', [], {
        transaction: tx,
        rowMode: 'arrays',
      });
      expect((rows[0][1] as Buffer).equals(Buffer.concat(parts))).toBe(true);
      expect(rows[1][2]).toBe(text);
      expect((rows[2][1] as Buffer).equals(streamed)).toBe(true);
      await tx.commit();
    }, 60_000);

    it('leere BLOBs, vorzeitiges Schließen, verworfener BLOB', async () => {
      const tx = await att.startTransaction();
      await att.query('INSERT INTO B (ID, DATA) VALUES (5, ?)', [Buffer.alloc(0)], { transaction: tx });
      const empty = await att.query<unknown[]>('SELECT DATA FROM B WHERE ID = 5', [], {
        transaction: tx,
        rowMode: 'arrays',
        values: { blob: 'id' },
      });
      const reader = await att.openBlob(tx, empty.rows[0][0] as BlobId);
      expect(await reader.read()).toBeUndefined();

      // nach dem ersten Stück abbrechen: ausstehende Antworten werden abgeholt, die Verbindung bleibt benutzbar
      const big = await att.query<unknown[]>('SELECT DATA FROM B WHERE ID = 1', [], {
        transaction: tx,
        rowMode: 'arrays',
        values: { blob: 'id' },
      });
      for await (const chunk of await att.openBlob(tx, big.rows[0][0] as BlobId)) {
        expect(chunk.length).toBeGreaterThan(0);
        break;
      }
      const stream = (await att.openBlob(tx, big.rows[0][0] as BlobId)).stream();
      let streamed = 0;
      for await (const chunk of stream) streamed += (chunk as Buffer).length;
      expect(streamed).toBe(5 * 1024 * 1024 + 12345);

      const writer = await att.createBlob(tx);
      await writer.write(bytes(500_000, 9));
      await writer.cancel();
      expect((await att.query('SELECT COUNT(*) AS N FROM B', [], { transaction: tx })).rows).toEqual([{ N: 5 }]);
      await tx.commit();
    }, 60_000);

    it('Fehler beim Öffnen lassen die Verbindung benutzbar', async () => {
      const tx = await att.startTransaction();
      await expect(att.openBlob(tx, 0x7fff_0000_0000_0001n)).rejects.toBeInstanceOf(FirebirdError);
      expect((await att.query('SELECT 1 AS X FROM RDB$DATABASE', [], { transaction: tx })).rows).toEqual([{ X: 1 }]);
      await tx.commit();
    }, 60_000);

    it('verschlüsselt und komprimiert', async () => {
      const crypt = await connect({ ...options, database, wireCrypt: 'required', wireCompression: s.version >= 4 });
      const tx = await crypt.startTransaction();
      const data = bytes(2_000_000, 10);
      await crypt.query('INSERT INTO B (ID, DATA) VALUES (6, ?)', [data], { transaction: tx });
      const { rows } = await crypt.query<unknown[]>('SELECT DATA FROM B WHERE ID = 6', [], { transaction: tx, rowMode: 'arrays' });
      expect((rows[0][0] as Buffer).equals(data)).toBe(true);
      await tx.rollback();
      await crypt.detach();
    }, 60_000);
  });
}
