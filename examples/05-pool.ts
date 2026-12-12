// Verbindungspool für Server-Anwendungen; Abbruch per AbortSignal und Zeitgrenzen.
import { createPool, FirebirdError } from '../src/index.ts';
import { target } from './env.ts';

const pool = createPool({ ...target, max: 10, idleTimeout: 30_000, statementCache: 32, statementTimeout: 10_000 });
try {
  // Viele Anfragen gleichzeitig; höchstens 10 Verbindungen, die übrigen warten der Reihe nach
  const counts = await Promise.all(
    Array.from({ length: 100 }, (_, i) => pool.query<{ N: number }>('SELECT COUNT(*) AS N FROM RDB$FIELDS WHERE RDB$FIELD_TYPE = ?', [i % 40])),
  );
  console.log(counts.map((r) => r.rows[0].N).join(' '));

  // Transaktion auf einer geliehenen Verbindung: Festschreiben bei Erfolg, sonst Zurückrollen
  await pool.transaction(async (db, tx) => {
    await db.query('SELECT 1 FROM RDB$DATABASE', [], { transaction: tx });
  });

  // Abbruch nach 200 ms (FirebirdError mit symbol 'cancelled')
  try {
    await pool.query('SELECT COUNT(*) FROM RDB$FIELDS A, RDB$FIELDS B, RDB$FIELDS C', [], { signal: AbortSignal.timeout(200) });
  } catch (e) {
    if (e instanceof FirebirdError) console.log(e.symbol);
  }
} finally {
  await pool.close();
}
