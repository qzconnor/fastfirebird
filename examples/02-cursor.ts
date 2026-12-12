// Große Ergebnisse: Cursor mit Vorausabruf (konstanter Speicher), RowReader ohne Objekt je Zeile, Spaltenmodus.
import { connect } from '../src/index.ts';
import { target } from './env.ts';

const NUMBERS = `WITH RECURSIVE R (N) AS (SELECT 1 FROM RDB$DATABASE UNION ALL SELECT N + 1 FROM R WHERE N < 1000)
  SELECT A.N * 1000 + B.N AS ID, 'Zeile ' || A.N AS TXT FROM R A CROSS JOIN R B`;

const db = await connect(target);
try {
  // Zeile für Zeile; break schließt den Cursor
  let sum = 0;
  for await (const row of await db.openCursor<{ ID: number; TXT: string }>(NUMBERS, [], { fetchSize: 1000 })) sum += row.ID;
  console.log('Summe', sum);

  // Typisierte Getter auf einer wiederverwendeten Zeilenansicht (am schnellsten)
  const reader = await db.openReader(NUMBERS);
  let chars = 0;
  for await (const block of reader.batches()) while (block.next()) chars += block.getString(1).length;
  console.log('Zeichen', chars);

  // Spaltenweise: Typed Arrays für Zahlen
  const { vectors, rowCount } = await db.queryColumnar('SELECT RDB$RELATION_ID FROM RDB$RELATIONS');
  console.log(rowCount, vectors[0]);
} finally {
  await db.detach();
}
