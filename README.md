# fastfirebird

**Deutsch** · [English](README.en.md) · Website: [qzconnor.github.io/fastfirebird](https://qzconnor.github.io/fastfirebird/)

Firebird-Client für Node.js, der das Wire-Protokoll direkt spricht (kein fbclient, keine nativen Addons).
Ziel, Regeln und Meilensteine: [HANDOVER.md](HANDOVER.md). Messergebnisse: [BENCHMARKS.md](BENCHMARKS.md).

Stand: Meilenstein M7. Der Treiber verbindet sich (Srp256, Srp, Legacy_Auth), verschlüsselt die Leitung (ChaCha64,
ChaCha, Arc4) und komprimiert sie auf Wunsch (zlib), führt SQL mit Parametern in Transaktionen aus und liest alle
Datentypen von Firebird 3 bis 5: als Objekte, Arrays, über Cursor mit Vorausabruf, Zeilenansicht ohne Objekt je Zeile
oder spaltenweise in Typed Arrays. BLOBs lassen sich als Datenstrom lesen und schreiben, viele Parameterzeilen über
die Batch-API ausführen, laufende Anweisungen abbrechen und mit Zeitgrenzen versehen; für Server-Anwendungen gibt es
einen Verbindungspool. Er läuft gegen Server mit unveränderter firebird.conf (WireCrypt = Required). Das
Korrektheits-Oracle stimmt Feld für Feld mit dem .NET-Treiber überein. Lauffähige Beispiele: [examples/](examples/),
alle Funktionen und Optionen: [API-Referenz](docs/API.md).

## Installation

```sh
npm install fastfirebird
```

Node ab 22, keine Laufzeitabhängigkeiten, ESM und CommonJS mit Typen. Getestet gegen Firebird 3.0, 4.0 und 5.0.
Änderungen: [CHANGELOG.md](CHANGELOG.md).

## Voraussetzungen zum Entwickeln

- Node 24 (Tests auch auf Node 22), .NET SDK 10, Docker Desktop (unter Windows mit WSL2-Backend)
- `npm ci`

## Verwendung (Stand M7)

```ts
import { connect, FirebirdError } from 'fastfirebird';

const db = await connect({ host: 'localhost', port: 3050, database: '/data/test.fdb', user: 'SYSDBA', password: 'masterkey' });

// Eigene Transaktion je Aufruf (Commit bei Erfolg, Rollback bei Fehler)
const { rows } = await db.query('SELECT id, name FROM kunden WHERE ort = ?', ['Köln']); // [{ ID: 1, NAME: '...' }]
const { rowsAffected } = await db.query('UPDATE kunden SET aktiv = ? WHERE id = ?', [true, 1]);

// Explizite Transaktion, vorbereitete Anweisung, Zeilen als Arrays
const tx = await db.startTransaction({ isolation: 'snapshot' }); // Standard: 'read-committed'
const st = await db.prepare(tx, 'INSERT INTO log (zeit, text, daten) VALUES (?, ?, ?) RETURNING id');
const { rows: [[id]] } = await st.execute<unknown[]>(tx, [new Date(), 'Text', Buffer.from([1, 2])], { rowMode: 'arrays' });
await st.close();
await tx.commit();

try {
  await db.query('SELECT * FROM gibt_es_nicht');
} catch (e) {
  if (e instanceof FirebirdError) console.log(e.gdscode, e.symbol, e.sqlState, e.message); // 335544569 dsql_error 42S02 ...
}
await db.detach();
```

Große Ergebnisse: Cursor mit Vorausabruf und Gegendruck (höchstens `maxBuffered` ungelesene Zeilen, Standard
2 × `fetchSize`; `fetchSize` wie bei fbclient bis zu 1.000 Zeilen bzw. 1 MiB je Block), Zeilenansicht und Spaltenmodus:

```ts
// Cursor: Zeilen als Objekte oder Arrays, einzeln oder blockweise (cursor.batches(), cursor.nextRows())
for await (const row of await db.openCursor<unknown[]>('SELECT id, name FROM kunden', [], { rowMode: 'arrays' })) {
  if (row[0] === 42) break; // break schließt Cursor, Anweisung und eigene Transaktion
}

// Zeilenansicht: ein Objekt für alle Zeilen, Werte erst beim Zugriff dekodiert
const reader = await db.openReader('SELECT id, name, geburtstag FROM kunden');
for await (const row of reader.batches()) {
  while (row.next()) {
    const id = row.getNumber(0);
    const name = row.isNull(1) ? null : row.getString(1);
    const tag = row.isNull(2) ? null : row.getDate(2); // auch getBigInt, getBoolean, getValue, toArray, toObject
  }
}

// Spaltenmodus: je Spalte ein Typed Array (int32, int64, float64, boolean, date/timestamp als ms, string als Bytes)
const { rowCount, vectors } = await db.queryColumnar('SELECT id, betrag, name FROM buchungen');
const betrag = vectors[1]; // Float64Vector: betrag.values[i], betrag.isNull(i), betrag.get(i)
```

Optionen bei `connect`: `statementCache: n` bewahrt je Verbindung bis zu n vorbereitete Anweisungen für `query`,
`queryColumnar`, `openCursor` und `openReader` auf (LRU nach SQL-Text, Standard 0 = aus). Vorsicht: Vorbereitete
Anweisungen halten in Firebird Existenzsperren auf ihre Tabellen; `DROP TABLE` über eine andere Verbindung wartet,
bis sie freigegeben sind (`db.clearStatementCache()`). Vor DDL auf derselben Verbindung leert der Treiber den Cache
selbst. `codegen: false` schaltet die Zeilendecoder per `new Function` ab (Content-Security-Policy).

Leitungsverschlüsselung und Kompression wie `WireCrypt`, `WireCryptPlugin` und `WireCompression` in firebird.conf:

```ts
const db = await connect({
  ...ziel,
  wireCrypt: 'required',          // Standard 'enabled': verschlüsselt, wenn der Server es erlaubt; 'disabled': nie
  wireCryptPlugins: ['ChaCha64'], // Standard ChaCha64, ChaCha, Arc4 (FB 3 kann nur Arc4)
  wireCompression: true,          // Standard false
});
console.log(db.wireCryptPlugin, db.wireCompression); // 'ChaCha64' true
```

Verschlüsselt wird mit dem Sitzungsschlüssel der Srp-Anmeldung; Legacy_Auth liefert keinen, dann bleibt die Leitung
unverschlüsselt (mit `'required'` scheitert die Verbindung). `'disabled'` scheitert an Servern mit `WireCrypt =
Required`, der Voreinstellung von Firebird.

Darstellung der Werte (Option `values` bei `connect` oder je Aufruf):

| Typ | Standard | Alternativen |
|---|---|---|
| SMALLINT, INTEGER | `number` | |
| BIGINT | `number` bis ±2^53, darüber `bigint` | `bigint: 'bigint' \| 'string'` |
| INT128 | `string` | `int128: 'bigint'` |
| NUMERIC/DECIMAL | `number` | `numeric: 'string'` (genau `scale` Nachkommastellen) \| `'scaled'` (`{ value: bigint, scale }`) |
| DECFLOAT | `string` (verlustfrei, z. B. `"1.00"`, `"1E-398"`) | `decfloat: 'object'` |
| FLOAT, DOUBLE PRECISION | `number` | |
| BOOLEAN | `boolean` | |
| CHAR, VARCHAR, Text-BLOB | `string` (CHAR mit Füllzeichen) | |
| OCTETS, BINARY, binärer BLOB | `Buffer` | |
| DATE, TIMESTAMP | `Date` (Wandzeit lokal) | `dateTime: 'epoch'` (ms, Wandzeit als UTC) \| `'string'` (100 µs genau) |
| TIME | `"HH:MM:SS.ffff"` | `dateTime: 'epoch'` (ms seit Mitternacht) |
| … WITH TIME ZONE | `{ utc, timeZone }` mit `utc` wie oben, als Zeitpunkt | |

Parameter: `number`, `bigint`, `string`, `boolean`, `Date`, `Buffer`/`Uint8Array`, `null`. Passt ein Wert nicht genau in den
beschriebenen Typ (z. B. `1.005` für NUMERIC(9,2) oder ein Text für DATE), geht er als Text und der Server wandelt um.
Texte und Buffer für BLOB-Parameter werden als BLOB angelegt, ein `Readable` bzw. `AsyncIterable<Uint8Array>` wird
dabei gestreamt. NUMERIC-Werte wie `12.5` gehen genau als skalierte Ganzzahl, wenn ihre Dezimalform in die Skala
passt.

BLOBs als Datenstrom (mehrere Leseanfragen unterwegs, Schreiben in Paketen mit begrenztem Fenster):

```ts
const tx = await db.startTransaction();
const { rows } = await db.query('SELECT DATA FROM DOKUMENT WHERE ID = ?', [1], { transaction: tx, values: { blob: 'id' } });
for await (const chunk of await db.openBlob(tx, rows[0].DATA)) hash.update(chunk); // oder (await db.openBlob(…)).stream()

const writer = await db.createBlob(tx);
await writer.write(teil1);
await writer.write(teil2);
await db.query('INSERT INTO DOKUMENT (ID, DATA) VALUES (?, ?)', [2, await writer.close()], { transaction: tx });
await db.query('INSERT INTO DOKUMENT (ID, DATA) VALUES (?, ?)', [3, fs.createReadStream('datei.bin')], { transaction: tx });
await tx.commit();
```

Batch (ab Firebird 4 über `op_batch_*`, ein Roundtrip je Block; unter Firebird 3 Zeile für Zeile mit demselben
Ergebnis):

```ts
const result = await db.executeBatch('INSERT INTO T (ID, NAME) VALUES (?, ?)', zeilen, { continueOnError: true });
result.rowsAffected; // je Zeile 1, bzw. -1 bei Fehlern
result.errors;       // [{ index, error: FirebirdError }]
// ohne continueOnError: BatchError bei der ersten gescheiterten Zeile (error.index, error.result)
```

Abbruch und Zeitgrenzen:

```ts
await db.query(sql, [], { signal: AbortSignal.timeout(5000) }); // FirebirdError, symbol 'cancelled'
db.cancelOperation();                                           // bricht die laufende Operation ab
await db.query(sql, [], { timeout: 2000 });                      // ab FB 4: isc_req_stmt_timeout
const begrenzt = await connect({ ...ziel, statementTimeout: 30_000 }); // Vorgabe je Ausführung
```

Pool (Verbindungen entstehen bei Bedarf, höchstens `max`; weitere Anfragen warten der Reihe nach):

```ts
import { createPool } from 'fastfirebird';

const pool = createPool({ ...ziel, max: 10, idleTimeout: 30_000, acquireTimeout: 5_000, statementCache: 32 });
const { rows } = await pool.query('SELECT name FROM kunden WHERE id = ?', [1]);     // leiht, fragt, gibt zurück
await pool.executeBatch('INSERT INTO log (text) VALUES (?)', [['a'], ['b']]);
await pool.transaction(async (db, tx) => {                                          // Commit bei Erfolg, sonst Rollback
  await db.query('UPDATE konto SET saldo = saldo - ? WHERE id = ?', [10, 1], { transaction: tx });
  await db.query('UPDATE konto SET saldo = saldo + ? WHERE id = ?', [10, 2], { transaction: tx });
});
await pool.withConnection(async (db) => { /* beliebige Arbeit mit einer Verbindung */ });
await pool.close();
```

Bei der Rückgabe rollt der Pool offene Transaktionen der Verbindung zurück; getrennte oder gestörte Verbindungen
verwirft er und öffnet bei Bedarf neue. `min` Verbindungen bleiben auch im Leerlauf offen, die übrigen werden nach
`idleTimeout` getrennt. Vorbereitete Anweisungen (`statementCache`) bleiben mit ihrer Verbindung im Pool erhalten.

## Dokumentation als Website

```sh
npm run docs   # docs/site/index.html (deutsch) und docs/site/en/index.html (englisch) aus den READMEs, docs/ und examples/
```

Ohne Abhängigkeiten, die Seite funktioniert auch direkt aus dem Dateisystem. Auf GitHub veröffentlicht der Workflow
`.github/workflows/pages.yml` sie bei jedem Push auf `main` (einmalig: Settings → Pages → Source „GitHub Actions“).

## Tests

```sh
npm test                          # Unit- und Integrationstests; nicht erreichbare Testserver werden übersprungen
FFB_REQUIRE_SERVERS=1 npm test    # Integrationstests müssen laufen (Server vorher mit npm run db:up starten)
node scripts/gen-messages.ts      # src/errors/messages.ts aus den Firebird-Quellen neu erzeugen (siehe Dateikopf)
node scripts/gen-timezones.ts     # src/types/timezones.ts aus TimeZones.h neu erzeugen
```

## Server

```sh
npm run db:up      # Firebird 3.0.14 / 4.0.7 / 5.0.4 auf Port 3053 / 3054 / 3055, dazu 5.0.4 mit Werkseinstellungen auf 3056
npm run db:down
```

Die Server auf 3053 bis 3055 erlauben Verschlüsselung, verlangen sie aber nicht (`WireCrypt = Enabled`, so wählt der
Client wie bei den Benchmarks); der Server auf 3056 läuft mit unveränderter firebird.conf (`WireCrypt = Required`).

## Benchmarks

```sh
npm run bench:setup-tools   # Firebird-5-Clientbibliothek für node-firebird-driver-native nach .tools/
npm run bench:quick         # kleine Datenmengen, zum Prüfen der Infrastruktur
npm run bench               # voller Lauf auf diesem Host, aktualisiert BENCHMARKS.md
npm run bench:all           # zusätzlich derselbe Lauf in WSL2 (nur unter Windows)
npm run bench:report        # BENCHMARKS.md aus bench/results/*.json neu erzeugen
```

Der Runner legt die Benchmark-Datenbank beim ersten Lauf an (`bench/sql/generate.sql`, etwa 75 s) und
erzeugt sie neu, wenn sich Generator oder Szenarien ändern. Optionen stehen im
Kopf von [bench/runner.ts](bench/runner.ts).

### WSL2

Einmalig, ohne root: `npm run bench:setup-wsl` (bzw. in WSL `bash bench/setup/wsl.sh`). Das Skript
installiert Node und .NET im Home-Verzeichnis und legt die Arbeitskopie `~/fastfirebird` an, die den
**committeten** Stand dieses Repos per git holt. Der Vergleichstreiber node-firebird-driver-native braucht in WSL
`build-essential` (natives Addon) und `libtommath1` (von libfbclient benötigt): `sudo apt install build-essential
libtommath1`. Fehlt eines davon, erscheint er als n/a.

## Korrektheits-Oracle

```sh
npm run oracle:dotnet -- --server fb5 --out test/oracle/expected/fb5.json
```

Führt `test/oracle/queries.json` mit dem .NET-Treiber aus und schreibt die Normalform aus HANDOVER.md.
`test/oracle/oracle.test.ts` (Teil von `npm test`) führt dieselben Abfragen mit fastfirebird aus und vergleicht Feld
für Feld; Werte, die FirebirdClient nicht liefert (Zonen mit festem Abstand), stehen geprüft in `test/oracle/manual.json`.

## Lizenz

[MIT](LICENSE). Die Fehlermeldungstexte in `src/errors/messages.ts` stammen aus dem Firebird-Projekt; Herkunft und
Lizenzhinweise in [NOTICE](NOTICE).
