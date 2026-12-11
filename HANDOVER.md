# HANDOVER: Firebird-Treiber für Node.js/TypeScript (reines Wire-Protokoll)

## Ziel

Baue einen **Firebird-Client für Node.js in TypeScript**, der das Firebird-Netzwerkprotokoll direkt über TCP spricht (keine `fbclient`-Bibliothek, keine nativen Addons) und in Benchmarks **gleich schnell oder schneller** ist als der .NET-Treiber `FirebirdSql.Data.FirebirdClient` (aktuelle Version von NuGet).

"Gleich schnell" ist messbar definiert (siehe Abschnitt *Akzeptanzkriterien*). Korrektheit geht immer vor Tempo.

### Nicht-Ziele (vorerst)
- Kein Embedded-Modus, keine Unterstützung für Firebird < 3.0.
- Kein ORM, kein Query-Builder.
- Services-API (Backup/Restore) und Events erst nach Erreichen der Performance-Ziele.

---

## Arbeitsregeln für Claude Code

1. **Messen vor Optimieren.** Jede Performance-Änderung braucht einen Vorher/Nachher-Lauf. Ergebnisse in `BENCHMARKS.md` eintragen (Datum, Commit, Szenario, Median, p95, Speicher).
2. **Keine Laufzeit-Abhängigkeiten.** Nur Node-Bordmittel (`node:net`, `node:tls`, `node:crypto`, `node:zlib`). Dev-Abhängigkeiten sind erlaubt.
3. **Keinen Code aus Referenzprojekten kopieren.** Der .NET-Treiber, Jaybird und andere Treiber dürfen nur zum *Verstehen* des Protokolls gelesen werden (Lizenzen: IDPL, LGPL usw.). Eigene Implementierung schreiben.
4. **Protokollkonstanten nicht raten.** Opcodes, Protokollversionen, `ptype_*`, DPB/TPB/Info-Item-Codes immer aus den Firebird-Quellen übernehmen (`src/remote/protocol.h`, `src/include/firebird/impl/consts_pub.h`, `inf_pub.h`) und mit Quellverweis kommentieren.
5. **Tests zuerst** für jede Protokollfunktion; Integrationstests laufen gegen echte Server in Docker (FB 3, 4 und 5).
6. **Ergebnisgleichheit mit .NET** wird automatisch geprüft (siehe *Korrektheits-Oracle*).
7. Bei Unklarheiten im Protokoll: Netzwerkverkehr des .NET-Treibers mitschneiden (tcpdump/Wireshark, `WIRE_CRYPT = Disabled` im Testserver) und mit dem eigenen vergleichen.
8. Kleine, nachvollziehbare Commits; jeder Meilenstein endet mit grünen Tests und aktualisierter `BENCHMARKS.md`.

---

## Technische Rahmenbedingungen

- Node.js ≥ 22, getestet auf 22 und 24.
- TypeScript `strict`, Ausgabe ESM + CJS (z. B. via `tsup`), Typdeklarationen inklusive.
- Tests: `vitest`. Lint/Format: `eslint` + `prettier` oder `biome`.
- Docker Compose mit `firebirdsql/firebird` in den Versionen 3, 4 und 5, jeweils mit fester CPU-Zuteilung für reproduzierbare Benchmarks.

### Projektstruktur (Vorschlag)

```
src/
  wire/
    xdr-reader.ts        # liest aus wachsendem Empfangspuffer, ohne Kopien
    xdr-writer.ts        # schreibt in wiederverwendeten Sendepuffer
    socket.ts            # Framing, Backpressure, Kompression, Verschlüsselung
    protocol.ts          # Konstanten mit Quellverweis
    ops/                 # connect, attach, transaction, statement, fetch, blob, batch
  auth/                  # Srp256, Srp, Legacy_Auth
  crypt/                 # ChaCha, Arc4
  types/                 # Typ-Mapping, Datum/Zeit, NUMERIC, INT128, DECFLOAT
  decode/
    codegen.ts           # erzeugt Zeilendecoder pro Statement
    modes.ts             # objects | arrays | cursor | columnar
  api/                   # Client, Attachment, Transaction, Statement, ResultSet, Pool
  errors.ts              # Statusvektor -> FirebirdError (gdscode, sqlstate, message)
test/
  unit/  integration/  oracle/
bench/
  scenarios.json         # gemeinsame Szenarien und SQL-Texte für beide Suiten
  node/                  # Benchmarks: eigener Treiber + node-firebird + node-firebird-driver-native
  dotnet/                # C#-Konsolenprojekt mit BenchmarkDotNet (FirebirdClient) + Oracle-Modus
  results/               # JSON-Ergebnisse je Lauf
  runner.ts              # führt beide Suiten aus, prüft Prüfsummen, schreibt Tabelle in BENCHMARKS.md
docker-compose.yml
BENCHMARKS.md
```

---

## Protokoll: was umgesetzt werden muss

Alle Details in den Firebird-Quellen verifizieren.

**Verbindung**
- `op_connect` mit Liste unterstützter Protokollversionen (mindestens 13 bis zur höchsten, die `protocol.h` für FB 5 nennt). Antwort `op_accept` / `op_accept_data` / `op_cond_accept`.
- Auth-Plugins: Srp256 (Standard), Srp, Legacy_Auth; Fortsetzung über `op_cont_auth`.
- `op_crypt`: Wire Encryption mit ChaCha (via `node:crypto`) und Arc4. Prüfen, ob RC4 in der vorhandenen OpenSSL-Version verfügbar ist; sonst eigene kleine Implementierung.
- Wire Compression (zlib) optional, standardmäßig **aus**.
- `op_attach`, `op_create`, `op_detach`, `op_drop_database`; DPB-Aufbau (Benutzer, Rolle, Zeichensatz, Session-Zeitzone usw.).

**Statements und Transaktionen**
- `op_transaction` mit TPB, `op_commit`, `op_commit_retaining`, `op_rollback`.
- `op_allocate_statement`, `op_prepare_statement` (mit Info-Items für die Spaltenbeschreibung), `op_execute`, `op_execute2`, `op_fetch`, `op_free_statement`.
- **Lazy Send / deferred packets** (`ptype_lazy_send`): allocate + prepare + execute gebündelt senden, Antworten gesammelt lesen.
- Statement-Timeout (ab Protokoll 16), Abbruch (`op_cancel`).

**Zeilenformat (Protokoll ≥ 13)**
- Jede Zeile in der Fetch-Antwort: Kopf (`op_fetch_response`, Status, Anzahl), Null-Bitmap (auf 4 Bytes aufgefüllt), danach nur die Nicht-NULL-Werte im XDR-Format, jeweils auf 4 Bytes ausgerichtet. Genauen Ablauf am Mitschnitt prüfen.
- Datentypen: SMALLINT, INTEGER, BIGINT, INT128, FLOAT, DOUBLE, DECFLOAT(16/34), NUMERIC/DECIMAL (Skala), CHAR, VARCHAR, BOOLEAN, DATE (Tage seit 17.11.1858), TIME (1/10000 s seit Mitternacht), TIMESTAMP, TIME/TIMESTAMP WITH TIME ZONE, BLOB-ID, OCTETS als `Buffer`. Encoding von DECFLOAT und den Zeitzonentypen aus den Quellen übernehmen.
- Zeichensätze: Spaltenzeichensatz aus dem Subtype; schnelle Pfade für NONE/ASCII/WIN1252 (Latin-1) und UTF8.

**Weiteres**
- BLOBs: `op_create_blob2`, `op_open_blob2`, `op_get_segment`, `op_put_segment`, `op_close_blob`, `op_seek_blob`; Streaming-API.
- Batch-API (Protokoll ≥ 16): `op_batch_create`, `op_batch_msg`, `op_batch_exec`, `op_batch_rls`, inkl. Fehler pro Zeile.
- Fehler: Statusvektor vollständig parsen (gdscode, Argumente, SQLSTATE), Meldungstext lesbar zusammensetzen.

---

## Performance-Design (Pflicht)

**Netzwerk**
- Ein wiederverwendeter Empfangspuffer (Ringpuffer oder wachsender Puffer); kein `Buffer.concat` pro Paket.
- Sendepuffer wiederverwenden; mehrere Operationen in einem `socket.write` bündeln. `setNoDelay(true)`.
- **Prefetch**: nächstes `op_fetch` senden, sobald ein Block eintrifft, nicht erst nach dessen Verarbeitung. Fetch-Size konfigurierbar (Standard: etwa 400 Zeilen oder adaptiv nach Zeilengröße).
- Lazy Send für prepare+execute (siehe oben).
- Statement-Cache pro Verbindung (LRU, nach SQL-Text).

**Dekodieren**
- Nach `prepare` einen **Decoder per Codegen** (`new Function`) erzeugen: eine Funktion pro Statement, ohne Schleife über Spalten und ohne `switch` auf Typen. Fallback auf einen interpretierenden Decoder, falls `new Function` per Option deaktiviert ist (CSP-Umgebungen).
- Direkt mit `buf.readInt32BE` usw. lesen; keine Zwischenobjekte, keine `slice`-Kopien pro Wert.
- Strings: `latin1Slice`/`utf8Slice`; im Cursor- und Spaltenmodus Strings erst beim Zugriff dekodieren.
- BIGINT: als `number`, solange |Wert| ≤ 2^53, sonst `bigint` oder `string` (konfigurierbar). INT128 und DECFLOAT standardmäßig als `string`.
- DATE/TIMESTAMP: standardmäßig `Date`, per Option Epoch-Millisekunden als `number` (schneller).
- NUMERIC: Optionen `number` | `string` | `{ value: bigint, scale }`.

**Ausgabemodi**
```ts
stmt.query(sql, params, { rowMode: 'objects' })   // Komfort
stmt.query(sql, params, { rowMode: 'arrays' })    // schneller
for await (const row of stmt.cursor(sql)) {       // keine Allokation pro Zeile
  row.getInt32(0); row.getString(1); row.isNull(2);
}
const cols = await stmt.columnar(sql)             // Int32Array, Float64Array, String-Offsets ...
for await (const batch of stmt.stream(sql)) {}    // Async-Iterator mit Backpressure
```

**Optional, erst nach den Basiszielen**
- Spaltenmodus in Worker Threads oder WASM, Übergabe der Typed Arrays ohne Kopie.

---

## Benchmarks

### Pflicht: Beide Seiten werden gebenchmarkt

Ohne Vergleich ist das Ziel nicht überprüfbar. Darum gilt:

1. **Es gibt zwei vollständige Benchmark-Suiten**, die exakt dieselben Szenarien abdecken:
   - `bench/node/`: der eigene Node-Treiber
   - `bench/dotnet/`: `FirebirdSql.Data.FirebirdClient` (C#, BenchmarkDotNet)
2. **Gleiche Bedingungen:** gleicher Server, gleiche Datenbank, gleiche Testdaten (gleicher Seed), gleiche SQL-Texte, gleicher Host, gleiche Server-Konfiguration (Verschlüsselung, Kompression, Page-Cache). SQL-Texte und Szenarioparameter liegen zentral in `bench/scenarios.json` und werden von beiden Suiten gelesen, damit sie nicht auseinanderlaufen.
3. **Gleiche Arbeit:** Beide Seiten müssen jeden Wert wirklich lesen (z. B. Summe/Prüfsumme über alle Spalten bilden und am Ende ausgeben), damit kein Client durch Weglassen gewinnt. Die Prüfsummen beider Seiten müssen übereinstimmen, sonst ist der Lauf ungültig.
4. **Ein Befehl für alles:** `npm run bench` startet die Server, erzeugt die Daten, führt erst die .NET-Suite, dann die Node-Suite aus und schreibt eine gemeinsame Tabelle (Szenario | .NET | Node | Verhältnis | Ziel erreicht?) in `BENCHMARKS.md` und als JSON in `bench/results/<datum>-<commit>.json`.
5. **Zusätzliche Vergleichswerte:** Die Node-Suite misst dieselben Szenarien auch mit `node-firebird` (reines JS) und `node-firebird-driver-native` (fbclient), soweit diese das Szenario unterstützen. So ist sichtbar, wo der neue Treiber gegenüber bestehenden Node-Treibern steht.
6. **Vor jedem Meilenstein-Abschluss** (ab M3) wird die komplette Suite für beide Seiten neu ausgeführt; .NET-Werte werden nicht aus alten Läufen übernommen.
7. **Regressionen:** Ist ein Szenario mehr als 5 % langsamer als im letzten gespeicherten Lauf, wird das in `BENCHMARKS.md` markiert und vor weiterer Arbeit untersucht.
8. Optional in CI: verkleinerte Suite (z. B. 100.000 statt 1 Mio. Zeilen) bei jedem Push, die volle Suite manuell.

### Aufbau
- Server in Docker, feste CPU/RAM-Grenzen, `WIRE_CRYPT` je Lauf explizit gesetzt, Kompression aus (zusätzlich ein Lauf mit Verschlüsselung an).
- Beide Clients laufen nacheinander auf demselben Host gegen denselben Server und dieselbe Datenbank.
- .NET: Konsolenprojekt in `bench/dotnet` mit BenchmarkDotNet, Release-Build, aktueller .NET-LTS.
- Node: eigener Runner mit Aufwärmphase; 5 Durchläufe, Median und p95; Spitzen-RSS messen.
- Testdaten per Skript erzeugen (deterministischer Seed).

### Szenarien

| ID | Szenario | Node-Modus | .NET-Gegenstück |
|---|---|---|---|
| B1 | Verbindung aufbauen + trennen (ohne Pool) | – | `FbConnection.Open/Close`, Pooling aus |
| B2 | `SELECT 1 FROM RDB$DATABASE`, 10.000× vorbereitet | arrays | `FbCommand` vorbereitet, `ExecuteScalar` |
| B3 | 1 Mio. Zeilen × 10 gemischte Spalten (INT, BIGINT, DOUBLE, VARCHAR(50) UTF8, TIMESTAMP, NUMERIC(18,4), BOOLEAN, DATE, CHAR(10), nullable INT) | cursor, arrays, objects | `FbDataReader` mit typisierten Gettern |
| B4 | 100.000 Zeilen × 50 Spalten | cursor, arrays | `FbDataReader` |
| B5 | 100.000 Zeilen einfügen | Batch-API | `FbBatchCommand` |
| B6 | BLOB 100 MB schreiben und lesen | Stream | `FbDataReader.GetStream` bzw. Bytes |
| B7 | 1.000 kleine Queries parallel über Pool (Größe 10) | arrays | `Task.WhenAll` mit Pooling |
| B8 | B3 mit Wire Encryption | cursor | dasselbe |

---

## Akzeptanzkriterien

Gemessen als Verhältnis Node-Median / .NET-Median (≤ 1,00 = gleich schnell oder schneller):

- **B1, B2, B5, B6, B7, B8: ≤ 1,00**
- **B3, B4 im Cursor-Modus: ≤ 1,00**
- B3, B4 im Array-Modus: ≤ 1,30
- Objekt-Modus: nur dokumentieren, kein Grenzwert
- Spitzen-RSS bei B3 im Stream-/Cursor-Modus: konstant, unabhängig von der Zeilenzahl
- Alle Oracle-Tests grün auf FB 3, 4 und 5

Wenn ein Ziel nicht erreicht wird: Profil erstellen (`node --cpu-prof`, `--prof`, ggf. `0x`), Ursache in `BENCHMARKS.md` beschreiben, gezielt optimieren, erneut messen. Kein Ziel durch Weglassen von Korrektheit erreichen.

---

## Korrektheits-Oracle

- `bench/dotnet` bekommt einen zweiten Modus: führt eine Liste von Test-Queries aus (alle Datentypen, NULLs, Grenzwerte, Unicode, leere Strings, maximale Längen, negative NUMERICs, Zeitzonen) und schreibt die Ergebnisse als normalisiertes JSON.
- Der Node-Treiber führt dieselben Queries aus; ein Test vergleicht beide JSON-Ausgaben Feld für Feld.
- Zusätzlich Property-/Fuzz-Tests für den Decoder: zufällige Zeilen erzeugen, per Writer kodieren, per Codegen-Decoder lesen, vergleichen.

---

## Meilensteine

| # | Inhalt | Fertig, wenn |
|---|---|---|
| M0 | Repo-Gerüst, Docker Compose (FB 3/4/5), `bench/scenarios.json`, .NET-Benchmark- und Oracle-Projekt, Node-Benchmark-Suite (zunächst mit `node-firebird` und `node-firebird-driver-native`), Benchmark-Runner | Beide Suiten laufen mit `npm run bench`; .NET- und bestehende Node-Werte für B1–B8 stehen in `BENCHMARKS.md` |
| M1 | XDR Reader/Writer, `op_connect`, Srp256/Srp/Legacy, attach/detach/create/drop, Fehler-Parsing | B1 läuft, Tests grün |
| M2 | Transaktionen, prepare/execute/fetch, alle Datentypen, Parameter-Binding, Info-Parsing | Oracle-Tests grün |
| M3 | Codegen-Decoder, alle Ausgabemodi, Prefetch, Lazy Send, Statement-Cache | B2–B4 gemessen |
| M4 | Wire Encryption (ChaCha, Arc4), Kompression | B8 gemessen, FB-Standardkonfiguration funktioniert |
| M5 | BLOBs (Streaming), Batch-API, Abbruch, Statement-Timeout | B5, B6 gemessen |
| M6 | Pool, saubere öffentliche API, Doku, Beispiele | B7 gemessen |
| M7 | Tuning-Schleife bis alle Akzeptanzkriterien erfüllt sind | Kriterien erfüllt, Ergebnis-Tabelle in `BENCHMARKS.md` |

Nach M7 optional: Events (`op_que_events`), Services-API, Worker/WASM-Spaltenmodus.

---

## Referenzen (nur lesen, nicht kopieren)

- Firebird-Quellcode: `src/remote/protocol.h`, `src/remote/protocol.cpp`, `src/remote/client/interface.cpp`, `src/include/firebird/impl/*.h`
- .NET-Treiber: `FirebirdSql.Data.FirebirdClient` (GitHub `FirebirdSQL/NETProvider`), insbesondere die Managed-Client-Implementierung
- Jaybird (Java, `FirebirdSQL/jaybird`), Wire-Protokoll-Implementierung
- `nakagami/firebirdsql` (Go) und `nakagami/pyfirebirdsql` (Python): kompakte Implementierungen
- Bestehende Node-Treiber zum Vergleich: `node-firebird` (reines JS), `node-firebird-driver-native` (fbclient)
- Muster für schnelle JS-Treiber: `postgres.js`, `mysql2` (Codegen-Parser)

---

## Erster Schritt

Mit **M0** beginnen: Docker Compose aufsetzen, Testdatenbank und Testdaten erzeugen, **beide** Benchmark-Suiten (.NET und Node) plus Runner bauen und die Basiswerte für B1–B8 in `BENCHMARKS.md` eintragen. Erst dann mit dem Protokoll anfangen. Der eigene Treiber wird in die Node-Suite aufgenommen, sobald er das jeweilige Szenario beherrscht.
