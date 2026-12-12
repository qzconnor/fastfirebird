// Viele Zeilen auf einmal: Batch-API ab Firebird 4 (ein Roundtrip je Block), Fehler je Zeile.
import { BatchError, connect } from '../src/index.ts';
import { target } from './env.ts';

const db = await connect(target);
try {
  await db.query('RECREATE TABLE MESSWERT (ID INTEGER NOT NULL PRIMARY KEY, WERT DOUBLE PRECISION, AM TIMESTAMP)');
  const rows = Array.from({ length: 100_000 }, (_, i) => [i + 1, Math.random(), new Date(Date.now() - i * 1000)]);
  const result = await db.executeBatch('INSERT INTO MESSWERT VALUES (?, ?, ?)', rows);
  console.log(result.rowCount, 'Zeilen eingefügt');

  // Doppelte Schlüssel: ohne continueOnError bricht der Batch bei der ersten Zeile ab (BatchError) …
  try {
    await db.executeBatch('INSERT INTO MESSWERT VALUES (?, ?, ?)', [[1, 0, null], [2, 0, null]]);
  } catch (e) {
    if (e instanceof BatchError) console.log('Zeile', e.index, e.symbol);
  }
  // … mit continueOnError laufen die übrigen Zeilen weiter, Fehler stehen im Ergebnis
  const partial = await db.executeBatch('INSERT INTO MESSWERT VALUES (?, ?, ?)', [[100_001, 1, null], [1, 0, null]], { continueOnError: true });
  console.log(partial.rowsAffected, partial.errors.map((x) => [x.index, x.error?.symbol]));
} finally {
  await db.detach();
}
