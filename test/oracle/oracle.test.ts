// Korrektheits-Oracle: dieselben Abfragen wie bench/dotnet (Oracle-Modus), Ergebnis Feld für Feld gegen
// test/oracle/expected/<server>.json (FirebirdClient 10.3.4). Einträge ohne .NET-Wert (clientError) prüft
// test/oracle/manual.json.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Attachment, connect, FirebirdError } from '../../src/index.ts';
import { AVAILABLE, SERVERS } from '../integration/servers.ts';
import { normalizeValue, ORACLE_VALUES } from './normalize.ts';

interface Query {
  id: string;
  minVersion: number;
  sql: string;
}

interface Expected {
  id: string;
  columns?: string[];
  rows?: unknown[][];
  error?: { gdscode: number; sqlstate: string; message: string };
  clientError?: string;
}

const dir = import.meta.dirname;
const queries: Query[] = JSON.parse(readFileSync(join(dir, 'queries.json'), 'utf8')).queries;
const manual: Expected[] = JSON.parse(readFileSync(join(dir, 'manual.json'), 'utf8')).results;

/**
 * SQLSTATE: Firebird schickt bei diesen Fehlern keinen SQLSTATE mit. fbclient (fb_sqlstate) nimmt dann den
 * ersten spezifischen Eintrag der Meldungstabelle und überspringt allgemeine Klassen wie 22000/42000; das tun
 * wir auch (isql zeigt dasselbe). FirebirdClient nimmt den Eintrag des ersten Fehlercodes (hier 22000 bzw.
 * 42000). Für diese Fälle wird deshalb der fbclient-Wert erwartet; alle übrigen Felder kommen aus expected/.
 */
const SQLSTATE_FBCLIENT: Record<string, string> = {
  'error-division-by-zero': '22012',
  'error-unknown-table': '42S02',
};

for (const s of SERVERS) {
  const expectedFile: { results: Expected[] } = JSON.parse(readFileSync(join(dir, 'expected', `${s.name}.json`), 'utf8'));
  const expected = new Map(expectedFile.results.map((r) => [r.id, r]));
  for (const m of manual) if (s.version >= (m as Expected & { minVersion: number }).minVersion) expected.set(m.id, m);

  describe.skipIf(!AVAILABLE.has(s.name))(`Oracle ${s.name}`, () => {
    let att: Attachment;
    beforeAll(async () => {
      att = await connect({ host: s.host, port: s.port, database: s.database, user: s.user, password: s.password, values: ORACLE_VALUES });
    });
    afterAll(async () => {
      await att?.detach();
    });

    for (const q of queries.filter((q) => q.minVersion <= s.version)) {
      it(q.id, async () => {
        const exp = expected.get(q.id);
        expect(exp, `kein Erwartungswert für ${q.id}`).toBeDefined();
        if (!exp) return;
        expect(exp.clientError, 'clientError ohne Eintrag in manual.json').toBeUndefined();
        // wie bench/dotnet (Config.Tx("read")): READ COMMITTED, RECORD_VERSION, nur lesen, warten
        const tx = await att.startTransaction({ isolation: 'read-committed', readOnly: true, wait: true });
        try {
          if (exp.error) {
            const e = await att.query(q.sql, [], { transaction: tx }).then(
              () => undefined,
              (err: unknown) => err,
            );
            expect(e).toBeInstanceOf(FirebirdError);
            const fe = e as FirebirdError;
            expect(fe.gdscode).toBe(exp.error.gdscode);
            expect(fe.message).toBe(exp.error.message.replaceAll('\r\n', '\n'));
            expect(fe.sqlState).toBe(SQLSTATE_FBCLIENT[q.id] ?? exp.error.sqlstate);
            return;
          }
          const result = await att.query<unknown[]>(q.sql, [], { transaction: tx, rowMode: 'arrays' });
          expect(result.columns.map((c) => c.name)).toEqual(exp.columns);
          const rows = result.rows.map((row) => row.map((v, i) => normalizeValue(result.columns[i], v)));
          expect(rows).toEqual(exp.rows);
        } finally {
          await tx.commit();
        }
      });
    }
  });
}
