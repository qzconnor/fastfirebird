// Verbinden, Abfragen mit Parametern, eigene Transaktionen und die Darstellung der Werte.
import { connect, FirebirdError } from '../src/index.ts';
import { target } from './env.ts';

const db = await connect(target);
try {
  console.log(await db.serverVersions(), db.protocolVersion, db.wireCryptPlugin);

  // Ohne Transaktion: eigene Transaktion je Aufruf, festgeschrieben bei Erfolg
  const { rows } = await db.query('SELECT RDB$RELATION_NAME AS NAME FROM RDB$RELATIONS WHERE RDB$SYSTEM_FLAG = ? ROWS 3', [1]);
  console.log(rows); // [{ NAME: 'RDB$PAGES  …' }, …]

  // Mehrere Anweisungen in einer Transaktion
  const tx = await db.startTransaction({ isolation: 'snapshot' });
  try {
    await db.query('RECREATE GLOBAL TEMPORARY TABLE BEISPIEL (ID INTEGER, BETRAG NUMERIC(18,2), AM TIMESTAMP)', [], { transaction: tx });
    await tx.commitRetaining();
    await db.query('INSERT INTO BEISPIEL VALUES (?, ?, ?)', [1, 12.5, new Date()], { transaction: tx });
    // NUMERIC genau als Text, BIGINT immer als bigint
    const r = await db.query('SELECT BETRAG, CAST(ID AS BIGINT) AS ID FROM BEISPIEL', [], {
      transaction: tx,
      values: { numeric: 'string', bigint: 'bigint' },
    });
    console.log(r.rows); // [{ BETRAG: '12.50', ID: 1n }]
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }

  // Fehler des Servers: Code, Symbol, SQLSTATE und lesbarer Text
  try {
    await db.query('SELECT * FROM GIBT_ES_NICHT');
  } catch (e) {
    if (e instanceof FirebirdError) console.log(e.symbol, e.sqlState, e.message);
  }
} finally {
  await db.detach();
}
