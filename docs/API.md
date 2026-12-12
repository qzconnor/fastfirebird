# API-Referenz

**Deutsch** · [English](API.en.md)

Alle öffentlichen Funktionen, Klassen und Typen von `fastfirebird` (Stand M7). Einführung mit Beispielen:
[README](../README.md) (Abschnitt „Verwendung“), lauffähige Programme: [examples/](../examples/). Alle Exporte kommen aus
dem Paket selbst:

```ts
import { connect, createPool, FirebirdError, type ConnectOptions } from 'fastfirebird';
```

**Inhalt:** [Verbinden](#verbinden) · [Attachment](#attachment) · [Transaction](#transaction) ·
[Statement](#statement) · [Optionen der Ausführung](#optionen-der-ausführung) · [Ergebnisse](#ergebnisse) ·
[Cursor](#cursor) · [RowReader und RowView](#rowreader-und-rowview) · [Spaltenmodus](#spaltenmodus) ·
[Werte und Parameter](#werte-und-parameter) · [BLOBs](#blobs) · [Batch](#batch) · [Pool](#pool) ·
[Abbruch und Zeitgrenzen](#abbruch-und-zeitgrenzen) · [Fehler](#fehler)

Konventionen: Alle I/O-Methoden liefern Promises. Eine Verbindung bearbeitet eine Anfrage nach der anderen;
gleichzeitige Aufrufe auf derselben Verbindung werden der Reihe nach ausgeführt. Für echte Parallelität mehrere
Verbindungen bzw. einen [Pool](#pool) benutzen.

---

## Verbinden

### `connect(options: ConnectOptions): Promise<Attachment>`

Verbindet mit einer bestehenden Datenbank.

### `createDatabase(options: CreateDatabaseOptions): Promise<Attachment>`

Legt eine Datenbank an und bleibt mit ihr verbunden.

### `ConnectOptions`

| Option | Typ | Standard | Bedeutung |
|---|---|---|---|
| `database` | `string` | – (Pflicht) | Datenbankpfad oder Alias auf dem Server |
| `host` | `string` | `'localhost'` | Server |
| `port` | `number` | `3050` | Port |
| `user` | `string` | `ISC_USER` | Benutzer (sonst Umgebungsvariable) |
| `password` | `string` | `ISC_PASSWORD` | Passwort (sonst Umgebungsvariable) |
| `role` | `string` | – | SQL-Rolle |
| `charset` | `string` | `'UTF8'` | Zeichensatz der Verbindung |
| `authPlugins` | `readonly string[]` | `['Srp256', 'Srp', 'Legacy_Auth']` | Auth-Plugins in gewünschter Reihenfolge |
| `connectTimeout` | `number` (ms) | ohne Grenze | Zeit für den TCP-Verbindungsaufbau |
| `wireCrypt` | `WireCryptMode` | `'enabled'` | Leitungsverschlüsselung wie `WireCrypt` in firebird.conf |
| `wireCryptPlugins` | `readonly string[]` | `DEFAULT_WIRE_CRYPT_PLUGINS` | Verschlüsselungs-Plugins in gewünschter Reihenfolge |
| `wireCompression` | `boolean` | `false` | zlib-Kompression der Leitung |
| `values` | `Partial<ValueOptions>` | `DEFAULT_VALUE_OPTIONS` | Darstellung der Werte (siehe [ValueOptions](#valueoptions)) |
| `codegen` | `boolean` | `true` | Zeilendecoder per `new Function`; `false` für Umgebungen mit strenger Content-Security-Policy (wird sonst beim ersten Versuch erkannt) |
| `statementCache` | `number` | `0` (aus) | Vorbereitete Anweisungen je Verbindung für `query`, `queryColumnar`, `openCursor`, `openReader` (LRU nach SQL-Text) |
| `statementTimeout` | `number` (ms) | `0` (keine) | Zeitgrenze je Ausführung (ab Firebird 4), überschreibbar mit `ExecuteOptions.timeout` |

`statementCache`: Eine vorbereitete Anweisung hält in Firebird Existenzsperren auf ihre Tabellen. `DROP TABLE` über
eine andere Verbindung wartet dann, bis sie freigegeben ist (`attachment.clearStatementCache()`). Vor DDL auf
derselben Verbindung leert der Treiber den Cache selbst.

### `CreateDatabaseOptions extends ConnectOptions`

| Option | Typ | Standard | Bedeutung |
|---|---|---|---|
| `pageSize` | `number` | Standard des Servers | Seitengröße in Bytes (4096 … 32768) |
| `defaultCharset` | `string` | – | Standardzeichensatz der neuen Datenbank |
| `forcedWrites` | `boolean` | Standard des Servers (an) | Forced Writes |

### `WireCryptMode = 'disabled' | 'enabled' | 'required'`

- `'enabled'`: verschlüsselt, wenn der Server es erlaubt. Legacy_Auth liefert keinen Schlüssel, die Leitung bleibt
  dann offen.
- `'required'`: nur verschlüsselt, sonst scheitert die Verbindung.
- `'disabled'`: nie; scheitert an Servern mit `WireCrypt = Required` (Voreinstellung von Firebird).

### Konstanten

- `DEFAULT_WIRE_CRYPT_PLUGINS`: `['ChaCha64', 'ChaCha', 'Arc4']` (Firebird 3 kann nur Arc4).
- `VERSION`: Version des Treibers.

---

## Attachment

Eine Verbindung zu einer Datenbank, von `connect` oder `createDatabase`.

### Eigenschaften

| Eigenschaft | Typ | Bedeutung |
|---|---|---|
| `protocolVersion` | `number` | Ausgehandelte Protokollversion (FB 3: 15, FB 4: 17, FB 5: 18) |
| `authPlugin` | `string` | Auth-Plugin der Anmeldung, z. B. `'Srp256'` |
| `wireCryptPlugin` | `string \| undefined` | Verschlüsselungs-Plugin, z. B. `'ChaCha64'`; `undefined` = unverschlüsselt |
| `wireCompression` | `boolean` | Läuft die Verbindung komprimiert? |
| `closed` | `boolean` | Verbindung getrennt? |

### Abfragen

Ohne `options.transaction` laufen diese Methoden in einer eigenen Transaktion, die bei Erfolg festgeschrieben und
bei Fehlern zurückgerollt wird (bei Cursorn beim Schließen).

| Methode | Ergebnis | Bedeutung |
|---|---|---|
| `query<R>(sql, params?, options?: QueryOptions)` | `Promise<QueryResult<R>>` | Vorbereiten, ausführen, alle Zeilen holen, freigeben |
| `queryColumnar(sql, params?, options?: QueryOptions)` | `Promise<ColumnarResult>` | Wie `query`, Ergebnis spaltenweise in Typed Arrays |
| `openCursor<R>(sql, params?, options?: CursorOptions & { transaction? })` | `Promise<Cursor<R>>` | Zeilen blockweise mit Vorausabruf und Gegendruck |
| `openReader(sql, params?, options?: ReaderOptions & { transaction? })` | `Promise<RowReader>` | Wie `openCursor`, aber ohne Objekt je Zeile ([RowView](#rowreader-und-rowview)) |
| `executeBatch(sql, rows, options?: BatchOptions & { transaction? })` | `Promise<BatchResult>` | Eine Anweisung für viele Parameterzeilen ([Batch](#batch)) |

`params` ist ein Array in der Reihenfolge der `?` im SQL (siehe [Parameter](#parameter)).

### Transaktionen und Anweisungen

| Methode | Ergebnis | Bedeutung |
|---|---|---|
| `startTransaction(options?: TransactionOptions)` | `Promise<Transaction>` | Transaktion starten (Standard: READ COMMITTED, lesen und schreiben, warten) |
| `prepare(transaction, sql)` | `Promise<Statement>` | Anweisung vorbereiten; nach Gebrauch mit `statement.close()` freigeben |
| `clearStatementCache()` | `Promise<void>` | Alle Anweisungen im Statement-Cache freigeben |

### BLOB-Methoden

| Methode | Ergebnis | Bedeutung |
|---|---|---|
| `openBlob(transaction, blob: BlobId \| bigint)` | `Promise<BlobReader>` | BLOB als Datenstrom öffnen (BlobId aus einer Abfrage mit `values: { blob: 'id' }`) |
| `readBlob(transaction, blob: BlobId \| bigint)` | `Promise<Buffer>` | BLOB vollständig lesen |
| `createBlob(transaction)` | `Promise<BlobWriter>` | Neuen BLOB stückweise schreiben |

Die Transaktion muss bis zum Ende des Lesens bzw. bis zur Verwendung der BlobId offen bleiben.

### Sonstiges

| Methode | Ergebnis | Bedeutung |
|---|---|---|
| `serverVersions()` | `Promise<string[]>` | Versionstexte des Servers, z. B. `['LI-V5.0.4.1812 Firebird 5.0', …]` |
| `databaseInfo(items: number[], bufferLength = 1024)` | `Promise<Map<number, Buffer>>` | Informationsabfrage (`isc_info_*`, `fb_info_*` aus inf_pub.h); rohe Antwort je Kennung |
| `cancelOperation()` | `boolean` | Laufende Operation abbrechen (siehe [Abbruch](#abbruch-und-zeitgrenzen)); `false`, wenn nichts läuft |
| `detach()` | `Promise<void>` | Verbindung trennen |
| `destroy()` | `void` | Verbindung sofort schließen, ohne den Server zu benachrichtigen |
| `dropDatabase()` | `Promise<void>` | Angemeldete Datenbank löschen; die Verbindung endet damit |

### `QueryOptions extends ExecuteOptions`

| Option | Typ | Bedeutung |
|---|---|---|
| `transaction` | `Transaction` | Bestehende Transaktion; ohne Angabe eigene Transaktion je Aufruf |

---

## Transaction

| Mitglied | Ergebnis | Bedeutung |
|---|---|---|
| `active` | `boolean` | `false` nach `commit()` oder `rollback()` |
| `commit()` | `Promise<void>` | Festschreiben und beenden |
| `rollback()` | `Promise<void>` | Zurückrollen und beenden |
| `commitRetaining()` | `Promise<void>` | Festschreiben; die Transaktion bleibt mit neuem Stand offen |
| `rollbackRetaining()` | `Promise<void>` | Zurückrollen; die Transaktion bleibt offen |

### `TransactionOptions`

| Option | Typ | Standard | Bedeutung |
|---|---|---|---|
| `isolation` | `IsolationLevel` | `'read-committed'` | Isolationsstufe |
| `readOnly` | `boolean` | `false` | Nur lesen |
| `wait` | `boolean` | `true` | Bei Sperrkonflikten warten oder sofort mit Fehler abbrechen |
| `lockTimeout` | `number` (s) | – | Höchste Wartezeit bei Sperrkonflikten (setzt `wait` voraus) |
| `autoUndo` | `boolean` | `true` | Undo-Log führen; `false` beschleunigt große Massenänderungen |

### `IsolationLevel`

| Wert | SQL | Bedeutung |
|---|---|---|
| `'read-committed'` | READ COMMITTED RECORD_VERSION | Sieht festgeschriebene Änderungen, liest die jeweils letzte Version |
| `'read-committed-no-record-version'` | READ COMMITTED NO RECORD_VERSION | Wartet auf nicht festgeschriebene Versionen |
| `'read-committed-read-consistency'` | READ COMMITTED READ CONSISTENCY | Ab FB 4: jede Anweisung sieht einen festen Stand |
| `'snapshot'` | SNAPSHOT (concurrency) | Fester Stand ab Transaktionsbeginn |
| `'snapshot-table-stability'` | SNAPSHOT TABLE STABILITY (consistency) | Sperrt gelesene Tabellen |

---

## Statement

Vorbereitete Anweisung von `attachment.prepare(transaction, sql)`. Lässt sich mehrfach ausführen, auch in anderen
Transaktionen derselben Verbindung.

| Mitglied | Typ / Ergebnis | Bedeutung |
|---|---|---|
| `sql` | `string` | SQL-Text |
| `kind` | `StatementKind` | Art der Anweisung |
| `columns` | `readonly ColumnInfo[]` | Ergebnisspalten |
| `parameters` | `readonly ColumnInfo[]` | Parameter (`?`) |
| `closed` | `boolean` | Freigegeben? |
| `execute<R>(transaction, params?, options?: ExecuteOptions)` | `Promise<QueryResult<R>>` | Ausführen und alle Zeilen holen |
| `executeColumnar(transaction, params?, options?: ExecuteOptions)` | `Promise<ColumnarResult>` | Ausführen, alle Zeilen spaltenweise |
| `openCursor<R>(transaction, params?, options?: CursorOptions)` | `Promise<Cursor<R>>` | Ausführen und Cursor öffnen; bis zu dessen Schließen nicht erneut ausführbar |
| `openReader(transaction, params?, options?: ReaderOptions)` | `Promise<RowReader>` | Ausführen und RowReader öffnen |
| `executeBatch(transaction, rows, options?: BatchOptions)` | `Promise<BatchResult>` | Für viele Parameterzeilen ausführen ([Batch](#batch)) |
| `close()` | `Promise<void>` | Auf dem Server freigeben (ein offener Cursor wird geschlossen) |

### `StatementKind`

`'select'`, `'insert'`, `'update'`, `'delete'`, `'ddl'`, `'get-segment'`, `'put-segment'`, `'execute-procedure'`,
`'start-transaction'`, `'commit'`, `'rollback'`, `'select-for-update'`, `'set-generator'`, `'savepoint'`, `'unknown'`.

---

## Optionen der Ausführung

### `ExecuteOptions`

| Option | Typ | Standard | Bedeutung |
|---|---|---|---|
| `rowMode` | `'objects' \| 'arrays'` | `'objects'` | Zeilen als Objekte mit Spaltennamen oder als Arrays |
| `fetchSize` | `number` | adaptiv | Zeilen je `op_fetch`: so viele, wie in 1 MiB passen, höchstens 1.000, mindestens 10 (wie fbclient) |
| `values` | `Partial<ValueOptions>` | Verbindung | Abweichende Darstellung der Werte für diesen Aufruf |
| `timeout` | `number` (ms) | `statementTimeout` | Zeitgrenze der Ausführung (ab Firebird 4); `0` = keine |
| `signal` | `AbortSignal` | – | Abbruch von außen; bei Cursorn bis zum Schließen |

### `CursorOptions extends ExecuteOptions`

| Option | Typ | Standard | Bedeutung |
|---|---|---|---|
| `maxBuffered` | `number` | `2 × fetchSize` | Höchstzahl ungelesener Zeilen im Speicher, bevor nachgefordert wird |

### `ReaderOptions = Omit<CursorOptions, 'rowMode'>`

---

## Ergebnisse

### `QueryResult<R = Record<string, unknown>>`

| Feld | Typ | Bedeutung |
|---|---|---|
| `columns` | `ColumnInfo[]` | Ergebnisspalten |
| `rows` | `R[]` | Zeilen (Objekte oder Arrays je nach `rowMode`) |
| `rowsAffected` | `number \| undefined` | Geänderte Zeilen bei INSERT, UPDATE, DELETE, MERGE, UPDATE OR INSERT; sonst `undefined` |

Mit `RETURNING` liefert `rows` die zurückgegebenen Werte.

### `ColumnInfo`

Beschreibung einer Ergebnisspalte oder eines Parameters.

| Feld | Typ | Bedeutung |
|---|---|---|
| `name` | `string` | Spaltenname im Ergebnis (Alias, sonst Feldname) |
| `field` | `string` | Feldname in der Tabelle (leer bei Ausdrücken) |
| `relation` | `string` | Tabelle |
| `owner` | `string` | Eigentümer der Tabelle |
| `type` | `string` | SQL-Typ als Text, z. B. `'VARCHAR'`, `'NUMERIC'`, `'TIMESTAMP WITH TIME ZONE'` |
| `sqlType` | `number` | SQL-Typnummer (`SQL_*` aus sqlda_pub.h, ohne Nullbit) |
| `nullable` | `boolean` | Darf NULL sein |
| `scale` | `number` | Skala (≤ 0) bei NUMERIC/DECIMAL |
| `length` | `number` | Länge in Bytes |
| `subType` | `number` | BLOB-Subtyp |
| `charset` | `string \| undefined` | Zeichensatz bei Text und Text-BLOB, z. B. `'UTF8'` |

---

## Cursor

`Cursor<R>` von `openCursor`: Zeilen kommen blockweise, der nächste Block wird vorausgeholt, höchstens `maxBuffered`
Zeilen liegen ungelesen im Speicher. Der Speicherbedarf hängt nicht von der Zahl der Zeilen ab.

| Mitglied | Ergebnis | Bedeutung |
|---|---|---|
| `columns` | `readonly ColumnInfo[]` | Ergebnisspalten |
| `for await (const row of cursor)` | `R` | Zeile für Zeile |
| `batches()` | `AsyncIterable<R[]>` | Blöcke von Zeilen (Stream mit Gegendruck) |
| `nextRows()` | `Promise<R[] \| undefined>` | Alle bereits empfangenen Zeilen (mindestens eine); `undefined` am Ende |
| `close()` | `Promise<void>` | Schließen; ungelesene Zeilen werden verworfen |

Am Ende, bei `break` in `for await` und nach einem Fehler schließt sich der Cursor selbst. Über
`attachment.openCursor` geöffnet, gibt er dabei auch die Anweisung frei und beendet die eigene Transaktion
(Commit; nach einem Fehler beim Lesen Rollback).

---

## RowReader und RowView

`RowReader` von `openReader`: wie ein Cursor, aber ohne Objekt je Zeile. Die Zeilen bleiben roh im Speicher, eine
einzige `RowView` dekodiert die Werte erst beim Zugriff. Der schnellste Weg, große Ergebnisse zu lesen.

```ts
for await (const row of await db.openReader('SELECT id, name FROM kunden')) {
  const id = row.getNumber(0);
  const name = row.isNull(1) ? null : row.getString(1);
}
// oder blockweise: for await (const view of reader.batches()) while (view.next()) { … }
```

| `RowReader` | Ergebnis | Bedeutung |
|---|---|---|
| `columns` | `readonly ColumnInfo[]` | Ergebnisspalten |
| `for await (const row of reader)` | `RowView` | Dieselbe RowView, jeweils auf der nächsten Zeile |
| `batches()` | `AsyncIterable<RowView>` | Je Block dieselbe RowView vor der ersten Zeile; mit `view.next()` weiter |
| `close()` | `Promise<void>` | Schließen |

### `RowView`

Werte sind nur gültig, bis der Reader zur nächsten Zeile geht. Getter nehmen den Spaltenindex (ab 0). Typisierte
Getter werfen bei NULL (vorher `isNull` prüfen) und wandeln Text nicht in Zahlen um.

| Methode | Ergebnis | Bedeutung |
|---|---|---|
| `columns` | `readonly { name: string, … }[]` | Spalten |
| `next()` | `boolean` | Zur nächsten Zeile des aktuellen Blocks (nur bei `batches()`); `false` am Ende des Blocks |
| `indexOf(name)` | `number` | Index der Spalte (bei doppelten Namen die erste), `-1` wenn es keine gibt |
| `isNull(i)` | `boolean` | Wert ist NULL |
| `getNumber(i)` | `number` | Ganzzahl- und Gleitkommatypen, NUMERIC/DECIMAL, DECFLOAT (über 2^53 gerundet) |
| `getBigInt(i)` | `bigint` | Ganzzahl (SMALLINT bis INT128, ohne Skala) |
| `getString(i)` | `string` | CHAR, VARCHAR, Text-BLOB; andere Typen in ihrer Textform |
| `getBoolean(i)` | `boolean` | BOOLEAN |
| `getDate(i)` | `Date` | DATE, TIMESTAMP (lokale Wandzeit); WITH TIME ZONE als Zeitpunkt |
| `getValue(i)` | `unknown` | Wert wie im Zeilenmodus (Wertoptionen des Aufrufs), BLOBs mit Inhalt |
| `toArray()` | `unknown[]` | Ganze Zeile wie `rowMode: 'arrays'` |
| `toObject()` | `Record<string, unknown>` | Ganze Zeile wie `rowMode: 'objects'` |

---

## Spaltenmodus

`queryColumnar` bzw. `statement.executeColumnar` liefern `ColumnarResult`:

| Feld | Typ | Bedeutung |
|---|---|---|
| `columns` | `ColumnInfo[]` | Ergebnisspalten |
| `rowCount` | `number` | Anzahl der Zeilen |
| `vectors` | `ColumnVector[]` | Je Spalte ein Vektor mit `rowCount` Werten |

Alle Vektoren haben `length`, `nulls: Uint8Array | undefined` (1 = NULL; `undefined`, wenn die Spalte keine NULLs
enthält), `isNull(i)` und `get(i)` (Wert oder `null`).

| Klasse | `type` | Werte | SQL-Typen |
|---|---|---|---|
| `Int32Vector` | `'int32'` | `values: Int32Array` | SMALLINT, INTEGER (ohne Skala) |
| `Int64Vector` | `'int64'` | `values: BigInt64Array` | BIGINT (ohne Skala) |
| `Float64Vector` | `'float64'` | `values: Float64Array` | FLOAT, DOUBLE PRECISION; NUMERIC/DECIMAL bei `numeric: 'number'` (Standard) |
| `BooleanVector` | `'boolean'` | `values: Uint8Array` (0/1) | BOOLEAN |
| `EpochVector` | `'date' \| 'timestamp'` | `values: Float64Array` (ms seit 1970, Wandzeit als UTC); `getDate(i)` als lokales Date | DATE, TIMESTAMP |
| `StringVector` | `'string'` | `data: Buffer`, `offsets: Int32Array`; Wert i in `[offsets[i], offsets[i + 1])` | CHAR, VARCHAR (außer OCTETS) |
| `ValueVector` | `'value'` | `values: unknown[]` (wie im Zeilenmodus) | übrige Typen |

`ColumnVector` ist die Vereinigung dieser Klassen; mit `vector.type` unterscheiden.

---

## Werte und Parameter

### `ValueOptions`

Darstellung der Werte in Ergebnissen; bei `connect` (`values`) oder je Aufruf (`ExecuteOptions.values`).

| Option | Werte | Standard | Bedeutung |
|---|---|---|---|
| `bigint` | `'auto' \| 'bigint' \| 'string'` | `'auto'` | BIGINT: `'auto'` = `number` bis ±2^53, darüber `bigint` |
| `int128` | `'string' \| 'bigint'` | `'string'` | INT128 ohne Skala |
| `numeric` | `'number' \| 'string' \| 'scaled'` | `'number'` | NUMERIC/DECIMAL: gerundet, genau als Text mit `scale` Nachkommastellen, oder `ScaledInteger` |
| `decfloat` | `'string' \| 'object'` | `'string'` | DECFLOAT: verlustfreier Text (z. B. `'1.00'`) oder `DecFloat` |
| `dateTime` | `'date' \| 'epoch' \| 'string'` | `'date'` | DATE/TIMESTAMP als `Date` (lokale Wandzeit), Millisekunden (Wandzeit als UTC) oder Text mit 100 µs Auflösung; TIME bei `'date'` als Text |
| `blob` | `'content' \| 'id'` | `'content'` | BLOB-Inhalt laden (Text-BLOB als `string`, sonst `Buffer`) oder `BlobId` liefern |

`DEFAULT_VALUE_OPTIONS` enthält die Standardwerte. Zeitzonentypen kommen immer als `ZonedValue` mit `utc` in der
gewählten Form. Vollständige Tabelle aller SQL-Typen: [README](../README.md), Abschnitt „Darstellung der Werte“.

### Werttypen

| Typ | Felder | Bedeutung |
|---|---|---|
| `BlobId` | `id: bigint`, `subType: number`, `charset: number` | Verweis auf einen BLOB (mit `values: { blob: 'id' }` oder von `BlobWriter.close()`) |
| `ScaledInteger` | `value: bigint`, `scale: number` | NUMERIC genau: Wert = `value × 10^scale` |
| `ZonedValue<T>` | `utc: T`, `timeZone: string` | Wert WITH TIME ZONE: Zeitpunkt und Zone (z. B. `'Europe/Berlin'`) |
| `DecFloat` | `sign: 0 \| 1`, `coefficient: string`, `exponent: number`, `special?: 'NaN' \| 'sNaN' \| 'Infinity'` | DECFLOAT als Objekt |

### Parameter

Erlaubte JS-Werte: `number`, `bigint`, `string`, `boolean`, `Date`, `Buffer`/`Uint8Array`, `BlobId`, `null`, und für
BLOB-Spalten ein `Readable` bzw. `AsyncIterable<Uint8Array>` (wird gestreamt).

- Passt ein Wert genau in den beschriebenen Typ, geht er in diesem Typ (z. B. `12.5` für NUMERIC(18,4) als
  skalierte Ganzzahl, wenn seine Dezimalform in die Skala passt).
- Sonst geht er als Text und der Server wandelt um (z. B. `1.005` für NUMERIC(9,2) oder ein Text für DATE).
- Texte und Buffer für BLOB-Spalten werden vor der Ausführung als BLOB angelegt.

---

## BLOBs

### `BlobReader`

Von `attachment.openBlob`. Liefert Stücke von bis zu 64 KiB; bis zu 8 Leseanfragen sind gleichzeitig unterwegs.

| Mitglied | Ergebnis | Bedeutung |
|---|---|---|
| `for await (const chunk of reader)` | `Buffer` | Stück für Stück; am Ende oder bei `break` schließt er sich selbst |
| `read()` | `Promise<Buffer \| undefined>` | Nächstes Stück; `undefined` am Ende |
| `readAll()` | `Promise<Buffer>` | Den ganzen Rest lesen |
| `stream()` | `Readable` | Als Node-Readable mit Gegendruck |
| `close()` | `Promise<void>` | Schließen; ungelesene Daten werden verworfen |

### `BlobWriter`

Von `attachment.createBlob`. Schreibt in Paketen von 256 KiB, höchstens 2 MiB unbestätigt unterwegs.

| Methode | Ergebnis | Bedeutung |
|---|---|---|
| `write(data: Uint8Array \| string)` | `Promise<void>` | Daten anhängen (Text als UTF-8) |
| `close()` | `Promise<BlobId>` | Alles senden und schließen; die BlobId ist als Parameter verwendbar (in derselben Transaktion) |
| `cancel()` | `Promise<void>` | BLOB verwerfen |

---

## Batch

`attachment.executeBatch(sql, rows, options)` bzw. `statement.executeBatch(transaction, rows, options)`: eine
Anweisung (INSERT, UPDATE, DELETE, EXECUTE PROCEDURE ohne Ausgabe) für viele Parameterzeilen. Ab Firebird 4 über die
Batch-API des Servers (wenige Roundtrips, bis 16 MiB je Ausführung, größere Batches werden geteilt); unter
Firebird 3 Zeile für Zeile mit demselben Ergebnis. Anweisungen mit Ergebnis (SELECT, RETURNING) sind nicht erlaubt.

### `BatchOptions`

| Option | Typ | Standard | Bedeutung |
|---|---|---|---|
| `continueOnError` | `boolean` | `false` | Nach gescheiterten Zeilen weitermachen und die Fehler im Ergebnis melden; sonst `BatchError` bei der ersten (Zeilen davor sind ausgeführt, nicht festgeschrieben) |
| `detailedErrors` | `number` | `64` (höchstens 256) | Fehler, für die der Server den vollständigen Statusvektor liefert |

### `BatchResult`

| Feld | Typ | Bedeutung |
|---|---|---|
| `rowCount` | `number` | Ausgeführte Zeilen (nach einem Abbruch weniger als übergeben) |
| `rowsAffected` | `number[]` | Je Zeile die geänderten Datensätze; `-1` = gescheitert, `-2` = keine Angabe |
| `errors` | `BatchRowError[]` | Gescheiterte Zeilen |

### `BatchRowError`

| Feld | Typ | Bedeutung |
|---|---|---|
| `index` | `number` | Index der Zeile im übergebenen Array |
| `error` | `FirebirdError \| undefined` | Fehler; `undefined`, wenn der Server nur die Position meldet (mehr als `detailedErrors` Fehler) |

---

## Pool

### `createPool(options: PoolOptions): Pool`

Verbindungen entstehen bei Bedarf. Ist `max` erreicht, warten weitere Anfragen der Reihe nach.

### `PoolOptions extends ConnectOptions`

| Option | Typ | Standard | Bedeutung |
|---|---|---|---|
| `max` | `number` | `10` | Höchstzahl der Verbindungen |
| `min` | `number` | `0` | Verbindungen, die auch im Leerlauf offen bleiben |
| `idleTimeout` | `number` (ms) | `30000` | Freie Verbindungen über `min` werden danach getrennt; `0` = nie |
| `acquireTimeout` | `number` (ms) | `0` (unbegrenzt) | Höchste Wartezeit auf eine freie Verbindung |

### `Pool`

| Methode | Ergebnis | Bedeutung |
|---|---|---|
| `withConnection(fn: (db: Attachment) => Promise<T>)` | `Promise<T>` | `fn` mit einer geliehenen Verbindung; Rückgabe danach, auch bei Fehlern |
| `query<R>(sql, params?, options?)` | `Promise<QueryResult<R>>` | Abfrage auf einer geliehenen Verbindung (eigene Transaktion) |
| `executeBatch(sql, rows, options?: BatchOptions)` | `Promise<BatchResult>` | Batch auf einer geliehenen Verbindung |
| `transaction(fn: (db, tx) => Promise<T>, options?: TransactionOptions)` | `Promise<T>` | `fn` in einer Transaktion: Commit bei Erfolg, sonst Rollback |
| `acquire()` | `Promise<Attachment>` | Verbindung ausleihen; mit `release()` zurückgeben |
| `release(db)` | `Promise<void>` | Verbindung zurückgeben |
| `stats` | `{ total, idle, waiting }` | Verbindungen insgesamt, freie, wartende Anfragen |
| `close()` | `Promise<void>` | Wartende scheitern, freie Verbindungen werden getrennt, verliehene bei Rückgabe |

Bei der Rückgabe rollt der Pool offene Transaktionen der Verbindung zurück. Getrennte oder gestörte Verbindungen
verwirft er. Vorbereitete Anweisungen (`statementCache`) bleiben mit ihrer Verbindung erhalten.

---

## Abbruch und Zeitgrenzen

- **`signal: AbortSignal`** (in `ExecuteOptions`): Beim Signal schickt der Treiber `op_cancel`; die Anweisung endet
  mit `FirebirdError`, `symbol === 'cancelled'`. Ein offener Cursor endet zusätzlich beim nächsten Lesen.
  Beispiel: `{ signal: AbortSignal.timeout(5000) }`.
- **`attachment.cancelOperation()`**: bricht die laufende Operation der Verbindung ab; `false`, wenn nichts läuft.
- **`timeout`** (ms, in `ExecuteOptions`) bzw. **`statementTimeout`** (bei `connect`): Zeitgrenze, die der Server
  durchsetzt (ab Firebird 4), Fehler `req_stmt_timeout`. Unter Firebird 3 wirft der Treiber, statt die Grenze still
  zu ignorieren.

---

## Fehler

### `FirebirdError extends Error`

Fehler, den der Server meldet.

| Feld | Typ | Bedeutung |
|---|---|---|
| `message` | `string` | Lesbarer Text aus den Meldungen des Servers |
| `gdscode` | `number` | Erster Fehlercode, z. B. `335544472` |
| `gdscodes` | `number[]` | Alle Fehlercodes in Reihenfolge |
| `symbol` | `string` | Symbol des ersten Codes ohne `isc_`, z. B. `'login'`, `'unique_key_violation'`; leer, wenn unbekannt |
| `sqlState` | `string` | SQLSTATE, z. B. `'42S02'` |
| `sqlCode` | `number` | SQLCODE |
| `args` | `(string \| number)[]` | Argumente aller Fehlercodes |
| `warnings` | `string[]` | Warnungen, die mit dem Fehler kamen |
| `status` | `StatusItem[]` | Vollständiger Statusvektor (`{ type, value }` je Eintrag) |

### Weitere Fehlerklassen

| Klasse | Wann |
|---|---|
| `BatchError extends FirebirdError` | `executeBatch` ohne `continueOnError` mit gescheiterter Zeile; `index` = erste gescheiterte Zeile, `result` = `BatchResult` |
| `ConnectionError extends Error` | Netzwerkfehler: Verbindungsaufbau, Abbruch der Verbindung, Zeitüberschreitung (`cause` mit dem Ursprungsfehler) |
| `ProtocolError extends Error` | Unerwartete Antwort des Servers (Fehler im Treiber oder im Protokoll) |
| `TypeError`, `RangeError` | Falsche Argumente, z. B. fehlender Benutzer, falsche Parameterzahl, nicht unterstützter Parametertyp |

### `gdsCode(symbol: string): number | undefined`

Fehlercode zu einem Symbol, z. B. `gdsCode('unique_key_violation')`, zum Vergleich mit `error.gdscode`.
