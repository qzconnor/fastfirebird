// BLOBs als Datenstrom: Datei hinein (ohne sie ganz zu laden), stückweise wieder heraus.
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { type BlobId, connect } from '../src/index.ts';
import { target } from './env.ts';

const [, , input = import.meta.filename, output = 'kopie.bin'] = process.argv;
const db = await connect(target);
try {
  await db.query('RECREATE TABLE DOKUMENT (ID INTEGER NOT NULL PRIMARY KEY, DATA BLOB SUB_TYPE BINARY)');
  const tx = await db.startTransaction();
  // Readable als Parameter: der Treiber streamt ihn in einen neuen BLOB
  await db.query('INSERT INTO DOKUMENT VALUES (1, ?)', [createReadStream(input)], { transaction: tx });

  // Oder selbst schreiben: BlobWriter
  const writer = await db.createBlob(tx);
  for (let i = 0; i < 10; i++) await writer.write(`Teil ${i}\n`);
  await db.query('INSERT INTO DOKUMENT VALUES (2, ?)', [await writer.close()], { transaction: tx });

  // values.blob = 'id': BlobId statt Inhalt, dann als Strom lesen
  const { rows } = await db.query<{ DATA: BlobId }>('SELECT DATA FROM DOKUMENT WHERE ID = 1', [], { transaction: tx, values: { blob: 'id' } });
  const reader = await db.openBlob(tx, rows[0].DATA);
  await pipeline(reader.stream(), createWriteStream(output));
  await tx.commit();
  console.log(`${input} → BLOB → ${output}`);
} finally {
  await db.detach();
}
