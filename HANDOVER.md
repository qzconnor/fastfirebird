# HANDOVER: Firebird-Treiber für Node.js/TypeScript (reines Wire-Protokoll)

## Ziel

Baue einen **Firebird-Client für Node.js in TypeScript**, der das Firebird-Netzwerkprotokoll direkt über TCP spricht (keine `fbclient`-Bibliothek, keine nativen Addons) und in Benchmarks **gleich schnell oder schneller** ist als der .NET-Treiber `FirebirdSql.Data.FirebirdClient` (Version siehe *Festlegungen*).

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

- Node.js ≥ 22, getestet auf 22 und 24; Benchmarks laufen auf Node 24 (LTS).
- TypeScript `strict`, Ausgabe ESM + CJS (z. B. via `tsup`), Typdeklarationen inklusive.
- Tests: `vitest`. Lint/Format: `eslint` + `prettier` oder `biome`.
- Docker Compose mit `firebirdsql/firebird` in den Versionen 3, 4 und 5 (feste Tags, siehe *Festlegungen*), jeweils mit fester CPU-/RAM-Zuteilung für reproduzierbare Benchmarks.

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

## Festlegungen (Stand 11.12.2026)

Versionen sind festgeschrieben und werden bei jedem Lauf in `BENCHMARKS.md` und im Ergebnis-JSON protokolliert. Ein Versionswechsel ist eine bewusste Änderung mit eigenem Commit und Neumessung beider Seiten.

| Komponente | Version | Bemerkung |
|---|---|---|
| Firebird-Server (Docker) | `firebirdsql/firebird:5.0.4` | **einzige** Server-Version für die Benchmarks B1–B8 |
| | `firebirdsql/firebird:4.0.7`, `:3.0.14` | nur Integrations- und Oracle-Tests. Für die Auth-Tests erlauben sie zusätzlich Srp und Legacy_Auth (fb3: `AuthServer = Srp, Legacy_Auth`, fb4: `Srp256, Srp, Legacy_Auth`, beide `UserManager = Srp, Legacy_UserManager`); fb5 bleibt beim Standard |
| .NET | .NET 10 (LTS), Release-Build | |
| `FirebirdSql.Data.FirebirdClient` | 10.3.4 | spricht höchstens Protokoll 16 und als Wire Encryption nur Arc4 (NETProvider: `Client/Managed/ProtocolsSupported.cs`, `Client/Managed/FirebirdNetworkHandlingWrapper.cs`). In den Benchmarks mit `PacketSize=32767` (Maximum, Standard 8192), siehe unten |
| BenchmarkDotNet | 0.15.8 | |
| Node.js | 24 (LTS) für Benchmarks, Tests zusätzlich auf 22 | |
| `node-firebird` | 2.25.0 | Vergleichswert |
| `node-firebird-driver-native` | 3.7.1 | Vergleichswert; braucht die Firebird-5-Client-Bibliothek (`fbclient.dll` bzw. `libfbclient.so`) auf dem Client-Host |

### Client-Hosts

Die Benchmarks laufen auf **zwei Hosts** gegen denselben Server-Container (Docker Desktop mit WSL2-Backend):

1. **Windows**, direkt auf dem Host.
2. **Linux in WSL2** (Ubuntu). Eigene Arbeitskopie im Linux-Dateisystem, nicht unter `/mnt/f/...`: Native Module müssen für Linux gebaut werden, und Dateizugriffe über `/mnt` sind langsam. Die Arbeitskopie holt per git genau den Commit, auf dem das Windows-Repo steht (`bench/setup/wsl.sh`); nicht committete Änderungen werden dort also nicht gemessen. Node 24, .NET-10-SDK und `libfbclient` werden dort separat installiert.

Jeder Host bekommt eine eigene Ergebnistabelle. Der Netzwerkweg zum Container unterscheidet sich zwischen den Hosts, deshalb misst der Runner je Host zusätzlich die Dauer eines reinen TCP-Verbindungsaufbaus zum Server-Port und gibt sie mit aus. Unterschiede zwischen den Tabellen bei B1, B2 und B7 sind zu erwarten und für sich kein Treiberproblem.

### Server-Konfiguration für die Benchmarks

- Am Server `WireCrypt = Enabled`; der **Client** entscheidet: B1–B7 ohne Verschlüsselung (.NET: `WireCrypt=Disabled`), B8 mit Pflicht-Verschlüsselung (`WireCrypt=Required`). So genügt ein Server-Container.
  - *Stand M4:* Der eigene Treiber verschlüsselt standardmäßig (`wireCrypt: 'enabled'` wie fbclient); der Bench-Adapter setzt deshalb für B1–B7 ausdrücklich `wireCrypt: 'disabled'`. Der Runner prüft die Verbindung jedes Szenarios über `RDB$GET_CONTEXT` (Erwartung aus `wireCrypt`/`wireCryptPlugin` in `bench/scenarios.json`). Für Tests mit Werkseinstellungen gibt es einen zweiten FB-5-Container `fb5-stock` (Port 3056, `firebird.conf` unverändert, also `WireCrypt = Required`); die Benchmarks nutzen ihn nicht.
- B8 läuft mit **Arc4**, weil der .NET-Treiber nur Arc4 kann; der eigene Treiber bietet in B8 deshalb nur Arc4 an. Zusätzlich gibt es die Info-Zeile **B8c** (Node mit ChaCha) ohne Akzeptanzkriterium.
  - *Stand M4:* B8c läuft mit ChaCha64 (erstes Plugin der Firebird-Voreinstellung; ChaCha und ChaCha64 rechnen gleich, nur der Zähler ist verschieden breit) und nur auf Node-Seite; Prüfsumme und Verhältnis beziehen sich auf .NET in B8 (`dotnetReference` in `bench/scenarios.json`).
- `WireCompression = false`; kein Szenario nutzt Kompression.
- Page-Cache so groß, dass die Tabellen von B3 und B4 vollständig hineinpassen; vor den Messungen läuft ein Aufwärmdurchgang. Gemessen werden Treiber und Netzwerk, nicht die Platte.
- Forced Writes sind für die Benchmark-Datenbank aus (`gfix -write async`). Sonst misst B6w vor allem das `fsync` des Docker-Volumes (gemessen: .NET 4,4 s statt 1,3 s für 10 MiB).
- Der Runner hält während des ganzen Laufs eine untätige Verbindung zur Benchmark-Datenbank offen (`bench/setup/keeper.ts`). Ohne sie öffnet Firebird die Datenbank bei jedem Verbindungsaufbau neu und schließt sie beim Trennen wieder: gemessen +50 ms je Verbindung in B1 (64 ms statt 15 ms), dazu ein leerer Seitencache zu Beginn jedes Szenarios. B1 soll den Client messen, nicht das Öffnen der Datenbank.
- Einstellungen über `FIREBIRD_CONF_<Schlüssel>` im Compose-File (vom Image unterstützt). Die wirksame `firebird.conf` landet pro Lauf im Ergebnis-JSON.
- Alle Benchmark- und Oracle-Prozesse laufen mit `TZ=UTC`.

### Einstellungen der Clients

- **.NET** mit `PacketSize=32767` (`bench/scenarios.json`, Schlüssel `dotnet`). Mit dem Standardwert 8192 holt FirebirdClient BLOBs in kleinen Segmenten und ist in B6 deutlich langsamer (gemessen bei 10 MiB: B6w 1,02 s statt 0,45 s, B6r 1,28 s statt 0,31 s; B3 680 ms statt 630 ms). Das Ziel soll gegen ein gut eingestelltes .NET gelten, nicht gegen dessen Standardwerte.
- Die Vergleichstreiber laufen mit den Einstellungen, die ihre Dokumentation für die jeweilige Aufgabe vorsieht (z. B. Segmentgröße 65535 für BLOBs bei `node-firebird`). Abweichungen vom Szenario stehen als Hinweis in der Ergebnistabelle.

---

## Protokoll: was umgesetzt werden muss

Alle Details in den Firebird-Quellen verifizieren.

**Verbindung**
- `op_connect` mit Liste unterstützter Protokollversionen: 13 bis 19. Laut `src/remote/protocol.h` im Zweig `v5.0-release` gilt 16 = `PROTOCOL_STMT_TOUT`, 18 = `PROTOCOL_FETCH_SCROLL`, 19 = `PROTOCOL_INLINE_BLOB`; welche Version 5.0.4 tatsächlich annimmt, zeigt `op_accept`. Antwort `op_accept` / `op_accept_data` / `op_cond_accept`.
  - *Stand M1:* angeboten werden 13 bis 18. 19 kommt erst zusammen mit Statements und BLOBs: Ab 19 haben `op_prepare_statement`, `op_execute` und `op_fetch` zusätzliche Felder für die Inline-Größe (`protocol.h`: `p_sqlst_inline_blob_size`, `p_sqldata_inline_blob_size`), und der Server schickt BLOB-Inhalte unaufgefordert als `op_inline_blob` (`server.cpp`, ab Zeile 6033). Ausgehandelt werden derzeit: FB 3.0.14 → 15, FB 4.0.7 → 17, FB 5.0.4 → 18.
  - *Stand M2:* weiterhin 13 bis 18. Protokoll 19 (Inline-BLOBs) gehört zu den BLOB-Streams in M5; bis dahin holt der Treiber BLOBs mit `op_open_blob2`/`op_get_segment`.
  - *Stand M1:* Ohne Leitungsverschlüsselung (`CNCT_client_crypt` = Disabled; fehlt der Eintrag, nimmt der Server Enabled an) schickt der Server Salz und B schon in `op_accept_data`; der SRP-Beweis geht dann im DPB von `op_attach` mit (`isc_dpb_specific_auth_data`). Wechselt der Server das Plugin (FB 3: Srp statt Srp256), beginnt das neue Plugin im DPB von vorn, weitere Runden über `op_cont_auth`. `op_cond_accept` kommt nur mit Verschlüsselung (M4). Lehnt der Server die Anmeldung aus anderen Gründen als einem falschen Passwort ab (z. B. kein gemeinsames Plugin), meldet er dem Client nur `isc_login_error`; den Grund schreibt er ins `firebird.log`.
- Auth-Plugins: Srp256 (Standard), Srp, Legacy_Auth; Fortsetzung über `op_cont_auth`.
- `op_crypt`: Wire Encryption mit ChaCha (via `node:crypto`) und Arc4. Geprüft am 11.12.2026: Node 24 (OpenSSL 3.5) hat kein RC4 (`ERR_OSSL_EVP_UNSUPPORTED`), Arc4 braucht also eine eigene Implementierung; `chacha20` ist verfügbar. Arc4 ist für B8 maßgeblich, weil der .NET-Treiber nur Arc4 kann.
  - *Stand M4:* Ablauf wie fbclient (`remote.cpp`: `tryKeyType`; `server.cpp`: `start_crypt`). Sind Client und Server nicht Disabled, antwortet der Server auf `op_connect` mit `op_cond_accept`, die Anmeldung (SRP-Beweis per `op_cont_auth`) endet vor dem Attach. Die Schlüsselliste kommt als Clumplets (Tag, 1 Byte Länge; `remote.h`: `TAG_KEY_TYPE`, `TAG_KEY_PLUGINS`, `TAG_PLUGIN_SPECIFIC`) in `p_acpt_keys`, `op_cont_auth.p_keys` oder in `p_resp_data` der abschließenden `op_response`: Typ "Symmetric", Plugins z. B. "ChaCha64 ChaCha Arc4", ab Protokoll 16 je ChaCha-Plugin der IV ("Plugin\0Daten"). Ist die ausgehandelte Stufe Disabled, schickt der Server keine Schlüssel (`remote.h`: `ONLY_CLEANUP`), deshalb ist `enabled` als Standard unbedenklich. Der Client wählt das erste Plugin seiner Liste, das der Server anbietet, und schickt `op_crypt` (Plugin, Schlüsseltyp) **unverschlüsselt**; der Server schaltet beide Richtungen sofort um, seine Antwort kommt schon verschlüsselt, danach verschlüsselt auch der Client. Lehnt der Server ab, trennt er ohne Antwort.
  - *Stand M4:* Schlüssel ist der SRP-Sitzungsschlüssel K = SHA-1(S) (20 Byte). Arc4 nimmt ihn unverändert, ChaCha SHA-256(K), 20 Runden; beide Richtungen mit demselben Schlüssel (bei ChaCha auch demselben IV), je eigener Zustand. "ChaCha": 12 Byte Nonce, 32-Bit-Zähler mit Startwert big-endian aus IV-Byte 12–15 (Server: 0), Abbruch beim Überlauf; "ChaCha64": 8 Byte Nonce, 64-Bit-Zähler. `node:crypto` (`chacha20`, IV = Zähler little-endian + 12 Byte Nonce) deckt beide ab, weil OpenSSL den Überlauf des Zählers ins nächste Wort trägt (Unit-Test gegen eine Referenz nach RFC 8439). FB 3 kennt nur Arc4. Legacy_Auth liefert keinen Schlüssel: mit `enabled` bleibt die Leitung dann offen. Der Server weist bei Stufe Required erst den Attach ab (`isc_miss_wirecrypt`); der Treiber prüft `required` schon vorher selbst und schickt keinen Attach über eine unverschlüsselte Leitung. `disabled` gegen einen Server mit Required scheitert mit `isc_wirecrypt_incompatible` (getestet gegen `fb5-stock`).
- Wire Compression (zlib) optional, standardmäßig **aus**.
  - *Stand M4:* Der Client setzt `pflag_compress` in `p_cnct_max_type`; der Server stimmt immer zu (seine eigene `WireCompression` gilt nur, wenn er selbst Client ist; `server.cpp`: `accept_connection`). Ab dem Paket nach `op_accept*` ist jede Richtung ein zlib-Strom (Standardkompression, `Z_SYNC_FLUSH` je Schreibvorgang, `remote.cpp`: `REMOTE_deflate`). Reihenfolge beim Senden: komprimieren, dann verschlüsseln; beim Empfangen umgekehrt (`inet.cpp`: `packet_send`, `packet_receive`). Umsetzung mit den zlib-Streams von Node (asynchron im Threadpool); nach `op_disconnect` folgt kein `Z_FINISH`-Block, wie bei fbclient. Nicht gemessen, kein Szenario nutzt Kompression.
  - *Stand M4:* **Serverfehler in FB 3.0.14:** Laufen komprimierte Verbindungen, scheitern andere, unkomprimierte Verbindungen gelegentlich schon beim Aufbau (Server schließt die Verbindung). Gemessen mit zwei Schleifen über je 20 s: eigener Treiber 8 bis 17 Abbrüche, fbclient (node-firebird-driver-native) 13 von 78 ("Error reading data from the connection"), sobald nebenher fbclient oder der eigene Treiber komprimiert; ohne komprimierte Verbindungen und mit FB 4.0.7 keine. Ursache im Server nicht weiter untersucht (Kandidat: die Behandlung von Ports mit restlichen komprimierten Daten in der Select-Schleife, `inet.cpp`: `slct_zport`; 3.0-Quellen liegen nicht vor). Die Integrationstests prüfen Kompression deshalb erst ab FB 4, weil die übrigen Testdateien parallel laufen.
- `op_attach`, `op_create`, `op_detach`, `op_drop_database`; DPB-Aufbau (Benutzer, Rolle, Zeichensatz, Session-Zeitzone usw.).

**Statements und Transaktionen**
- `op_transaction` mit TPB, `op_commit`, `op_commit_retaining`, `op_rollback`.
- `op_allocate_statement`, `op_prepare_statement` (mit Info-Items für die Spaltenbeschreibung), `op_execute`, `op_execute2`, `op_fetch`, `op_free_statement`.
- **Lazy Send / deferred packets** (`ptype_lazy_send`): allocate + prepare + execute gebündelt senden, Antworten gesammelt lesen.
- Statement-Timeout (ab Protokoll 16), Abbruch (`op_cancel`).
  - *Stand M5:* `op_cancel` (Art `fb_cancel_raise`) hat keine Antwort und geht sofort als eigener Schreibvorgang hinaus, auch während der Client auf eine Antwort wartet. Der Server bearbeitet es asynchron, wenn es am Anfang eines Netzwerkpakets steht und nichts anderes in seiner Warteschlange liegt (`server.cpp`: `asyncReceive`); das gilt auch bei Verschlüsselung und Kompression (getestet). Die laufende Anweisung endet mit `isc_cancelled`. Der Treiber schickt `op_cancel` nur, wenn auf der Verbindung etwas läuft oder ein Cursor offen ist, damit kein Abbruch liegen bleibt. Gemessen an FB 4: Kommt der Abbruch, während der Server zwischen zwei Fetches nichts tut, verpufft er und der Cursor liefe weiter; deshalb beendet ein `AbortSignal` den Cursor zusätzlich im Client (nächster Lesezugriff wirft `isc_cancelled`). API: `ExecuteOptions.signal`, `Attachment.cancelOperation()`.
  - *Stand M5:* Zeitgrenze je Ausführung über das Feld `timeout` von `op_execute` (ab Protokoll 16); Fehler `isc_req_stmt_timeout`. Firebird 5 hat keinen DPB-Eintrag für eine Vorgabe der Verbindung; `ConnectOptions.statementTimeout` setzt sie deshalb im Client für jede Ausführung (wie fbclient mit `IAttachment::setStatementTimeout`). Unter Firebird 3 lehnt der Treiber eine Zeitgrenze ab, statt sie still zu ignorieren.
  - *Stand M2:* `op_execute`/`op_execute2` haben ab Protokoll 16 ein Feld `timeout` (u32, ms) und ab 18 `cursor_flags` (u32) am Ende (`protocol.h`, `P_SQLDATA`). `op_execute2` liefert `op_sql_response` (Ausgabezeile) und danach `op_response`; das Ende von `op_fetch` ist eine `op_fetch_response` mit `messages = 0` und Status 100 (keine Zeilen mehr) bzw. 0 (Block voll), Fehler kommen als `op_response`.
  - *Stand M2:* Mit `ptype_lazy_send` (alle drei Server handeln es aus) stellt der Server die Antworten auf `op_allocate_statement` und `op_free_statement` zurück und schickt sie erst vor der nächsten regulären Antwort (`server.cpp`, `send_partial`). Der Client darf auf diese Antworten nicht warten, sonst hängt er; er liest sie der Reihe nach, wenn sie eintreffen. Der Treiber bündelt allocate + prepare (Statement-Handle `INVALID_OBJECT` 0xFFFF im prepare) und sendet free ohne Warten.
  - *Stand M2:* B2 braucht derzeit zwei Roundtrips pro Ausführung (`op_execute`, dann `op_fetch`). `DSQL_close` für den vorigen Cursor ist schon aufgeschoben und geht mit dem nächsten execute in einem Schreibvorgang. Für M3: execute + fetch in einem Schreibvorgang, Prefetch.
  - *Stand M3:* `DSQL_close` (falls nötig), `op_execute` und der erste `op_fetch` gehen in einem Schreibvorgang; B2 braucht damit einen Roundtrip. Regel im Treiber: Wer mehrere Pakete in einem Schreibvorgang schickt, meldet die Leser für alle Antworten sofort danach an (`receiveInOrder`), damit ein Cursor jederzeit weitere `op_fetch` schicken kann, auch aus einem Leser heraus.
  - *Stand M3:* Ein `op_fetch` auf einen Cursor, der schon am Ende ist, beantwortet der Server mit `op_response` und `isc_req_sync` (335544364), gemessen an FB 3, 4 und 5; die Verbindung bleibt brauchbar (schließen, erneut ausführen, andere Abfragen). Der Vorausabruf darf deshalb spekulativ sein; diese Antwort wird verworfen.
  - *Stand M3:* Der Server beendet einen Block nach `count` Zeilen oder vorzeitig nach 16 Netzwerkpaketen, sobald mindestens 10 Zeilen gesendet sind (`remote.h`: `MAX_PACKETS_PER_BATCH`, `MIN_ROWS_PER_BATCH`), bei B4 (~600 Byte je Zeile) also nach ~210 von 400 Zeilen; danach liest er selbst `count` Zeilen voraus (`server.cpp`, `rem_port::fetch`). Vorausabruf im Treiber: höchstens zwei `op_fetch` unterwegs, der nächste geht hinaus, sobald der laufende Block die halbe Zeilenzahl oder 32 KB erreicht hat (Messungen und Begründung im Kopf von `src/wire/fetch.ts`).

**Zeilenformat (Protokoll ≥ 13)**
- Jede Zeile in der Fetch-Antwort: Kopf (`op_fetch_response`, Status, Anzahl), Null-Bitmap (auf 4 Bytes aufgefüllt), danach nur die Nicht-NULL-Werte im XDR-Format, jeweils auf 4 Bytes ausgerichtet. Genauen Ablauf am Mitschnitt prüfen.
- Datentypen: SMALLINT, INTEGER, BIGINT, INT128, FLOAT, DOUBLE, DECFLOAT(16/34), NUMERIC/DECIMAL (Skala), CHAR, VARCHAR, BOOLEAN, DATE (Tage seit 17.11.1858), TIME (1/10000 s seit Mitternacht), TIMESTAMP, TIME/TIMESTAMP WITH TIME ZONE, BLOB-ID, OCTETS als `Buffer`. Encoding von DECFLOAT und den Zeitzonentypen aus den Quellen übernehmen.
- Zeichensätze: Spaltenzeichensatz aus dem Subtype; schnelle Pfade für NONE/ASCII/WIN1252 (Latin-1) und UTF8.
  - *Stand M2:* Mit Verbindungszeichensatz UTF8 beschreibt der Server alle Textspalten als UTF8 (er transliteriert selbst), außer NONE und OCTETS. CHAR(n) in einem Mehrbyte-Zeichensatz kommt als n × Bytes-pro-Zeichen Bytes mit Leerzeichen aufgefüllt; der Treiber kürzt auf n Zeichen (wie FirebirdClient). Zeichensatz der Spalte: bei Text der Subtype, bei BLOBs die Skala.
  - *Stand M2:* NUMERIC/DECIMAL erkennt der Treiber am Subtype (1 = NUMERIC, 2 = DECIMAL), auch bei Skala 0; nur Subtype 0 mit Skala 0 ist eine Ganzzahl.
  - *Stand M2:* Standarddarstellung (`DEFAULT_VALUE_OPTIONS`): BIGINT als `number` bis einschließlich ±2^53, darüber `bigint`; INT128 und DECFLOAT als `string`; NUMERIC als `number`; DATE/TIMESTAMP als `Date` (Wandzeit lokal), TIME als String; Zeitzonentypen als `{ utc, timeZone }`. Zeitzonen-IDs ≤ 2878 sind feste Abstände (ID − 1439 Minuten), sonst Regionen nach `TimeZones.h` (65535 − Index).
  - *Stand M2:* DECFLOAT ist IEEE 754 Decimal64/128 in DPD-Kodierung (Big Endian auf der Leitung); die Textform folgt to-scientific-string (`1.00`, `1E-398`, `-0`).

**Weiteres**
- BLOBs: `op_create_blob2`, `op_open_blob2`, `op_get_segment`, `op_put_segment`, `op_close_blob`, `op_seek_blob`; Streaming-API.
  - *Stand M5:* Lesen mit bis zu 8 ausstehenden `op_get_segment` (je höchstens 64 KiB, Pufferlänge USHORT). Nach dem Ende antwortet der Server auf weitere Anfragen mit Status 2 ohne Daten; die ausstehenden Antworten werden vor `op_close_blob` abgeholt. Schreiben mit `op_batch_segments` (mehrere Segmente zu je höchstens 64 KiB in einem Paket von 256 KiB, eine Antwort je Paket; `server.cpp`: `put_segment`) und höchstens 2 MiB unbestätigt unterwegs; kleine Stücke werden gesammelt. Messreihen im Kopf von `src/wire/blob.ts`: Lesen profitiert stark vom Vorausabruf (B6r 734 → 286 ms), Schreiben begrenzt der Server (Paketgröße ohne Einfluss). API: `Attachment.openBlob` (BlobReader: `for await`, `stream()`), `createBlob` (BlobWriter), `readBlob`; Wertoption `blob: 'id'` liefert BlobIds statt Inhalten; `Readable`/`AsyncIterable` als Parameter wird gestreamt. `op_seek_blob` und Stream-BLOBs (`isc_bpb_type_stream`) fehlen noch.
  - *Offen:* Protokoll 19 (`op_inline_blob`, FB 5.0.3+): kleine BLOBs kämen mit den Zeilen und sparten je BLOB einen Roundtrip. Der Treiber bietet weiter höchstens 18 an; mit 19 ändern sich `op_prepare_statement`, `op_execute` und `op_fetch` (Feld `inline_blob_size`), und die Antworten können `op_inline_blob` vor den Zeilen enthalten. Kandidat für M7 (kein Benchmark betroffen).
- Batch-API (Protokoll ≥ 16): `op_batch_create`, `op_batch_msg`, `op_batch_exec`, `op_batch_rls`, inkl. Fehler pro Zeile.
  - *Stand M5:* `op_batch_create` (BLR der Nachricht, Länge, Parameterblock), `op_batch_regblob` je BLOB, `op_batch_msg` mit allen Nachrichten (gepackt wie bei `op_execute`) und `op_batch_exec` gehen in einem Schreibvorgang; die Antworten auf create, regblob, msg und `op_batch_rls` stellt der Server mit `ptype_lazy_send` zurück, `op_batch_exec` antwortet mit `op_batch_cs` (Zähler je Zeile, Statusvektoren der ersten `TAG_DETAILED_ERRORS` Fehler, danach nur Positionen). Die Nachrichtenlänge prüft der Server genau (`InternalMessageBuffer`: "Invalid message length"); der Treiber rechnet sie wie `MsgMetadata::makeOffsets` (`messageLength` in `src/wire/message.ts`). Ein Format für alle Zeilen: je Spalte der gemeinsame Typ (Ganzzahlen im breitesten Typ, Ganzzahl gemischt mit Text als Text). Der Server puffert höchstens 16 MiB je Ausführung (`DsqlBatch.h`: `BUFFER_LIMIT`); größere Batches gehen in mehreren `op_batch_exec`. BLOBs: Richtlinie `BLOB_ID_USER` (der Server macht daraus immer `BLOB_STREAM`), BLOBs vorher anlegen und per `op_batch_regblob` unter einer laufenden Nummer anmelden. Ohne `continueOnError` hört der Server bei der ersten gescheiterten Zeile auf (Zeilen davor bleiben in der Transaktion), `executeBatch` wirft `BatchError`. Firebird 3: Zeile für Zeile mit demselben Ergebnis.
- Fehler: Statusvektor vollständig parsen (gdscode, Argumente, SQLSTATE), Meldungstext lesbar zusammensetzen.
  - *Stand M1:* Die Meldungstexte erzeugt `scripts/gen-messages.ts` aus `src/include/firebird/impl/msg/*.h` der Firebird-Quellen nach `src/errors/messages.ts` (1902 Meldungen, 170 KB). **Offen:** Die Texte stehen unter der IDPL; ob sie so im Paket mitgeliefert werden dürfen bzw. welcher Lizenzhinweis nötig ist, muss der Auftraggeber entscheiden. Ohne die Tabelle blieben nur Fehlercode und Argumente; Symbol, SQLCODE, SQLSTATE-Zuordnung und Text stammen aus derselben Quelle. *Entschieden (12.12.2026):* fastfirebird steht unter MIT. Die Quelldateien `msg/*.h` tragen keinen Lizenzkopf (laut `doc/license/README.license.usage.txt` der Firebird-Quellen gelten solche Dateien als frei); Herkunft und die Firebird-Lizenzen (IPL, IDPL) nennt trotzdem `NOTICE`, und der Kopf von `messages.ts` ist ein `/*! … */`-Kommentar, der im Bundle erhalten bleibt.
  - *Stand M2:* `sqlState` folgt `fb_sqlstate`: ein `isc_arg_sql_state` im Statusvektor gilt zuerst, sonst der SQLSTATE des ersten Codes, der keine allgemeine Klasse (22000, 42000, HY000) hat (z. B. 22012 bei Division durch 0, 42S02 bei unbekannter Tabelle). FirebirdClient nimmt den SQLSTATE des ersten Codes und meldet dort 22000 bzw. 42000; das Oracle erwartet in diesen Fällen den Wert von fbclient.

---

## Performance-Design (Pflicht)

**Netzwerk**
- Ein wiederverwendeter Empfangspuffer (Ringpuffer oder wachsender Puffer); kein `Buffer.concat` pro Paket.
- Sendepuffer wiederverwenden; mehrere Operationen in einem `socket.write` bündeln. `setNoDelay(true)`.
- **Prefetch**: nächstes `op_fetch` senden, sobald ein Block eintrifft, nicht erst nach dessen Verarbeitung. Fetch-Size konfigurierbar (Standard: etwa 400 Zeilen oder adaptiv nach Zeilengröße).
- Lazy Send für prepare+execute (siehe oben).
- Statement-Cache pro Verbindung (LRU, nach SQL-Text).
  - *Stand M3:* Option `statementCache` (Anzahl, **Standard 0 = aus**) für `query`, `queryColumnar`, `openCursor`, `openReader`. Grund für den Standard: Eine vorbereitete Anweisung hält Existenzsperren auf ihre Tabellen (`Statement.cpp`: `MET_post_existence`). `DROP TABLE` scheitert dann auf derselben Verbindung mit "object in use" und wartet auf anderen Verbindungen auf die exklusive Sperre (`dfw.epp`, `delete_relation`, Phase 2). Vor DDL auf derselben Verbindung leert der Treiber den Cache selbst (Test zeigt "object TABLE "D" is in use" ohne diesen Schritt); für DDL über andere Verbindungen gibt es `Attachment.clearStatementCache()`. Anweisungen sind während der Benutzung aus dem Cache entnommen; nach einem Fehler werden sie freigegeben statt zurückgelegt. B7 (M6) soll den Cache einschalten.
  - *Stand M3:* Fetch-Size Standard 400, nicht adaptiv. Gemessen (Windows, B3 Cursor): 800 bis 3200 Zeilen je Block sind 5 bis 10 % schneller (weniger `op_fetch`-Schreibvorgänge, je ~34 µs unter Windows), B4 unverändert (der Server kürzt die Blöcke ohnehin). Kandidat für M7: Blockgröße nach gemessener Zeilengröße.
  - *Stand M7:* Blockgröße wie fbclient (`remote.cpp`: `REMOTE_compute_batch_size`): so viele Zeilen, wie in 1 MiB Nachrichtenlänge passen, höchstens 1.000, mindestens 10 (`ExecuteOptions.fetchSize` überschreibt). Grund: Bei 400 Zeilen je Fetch ist der Cursor an die Roundtrips gebunden, wenn die Latenz zum Server steigt; gemessen (Windows, Docker-VM in schlechtem Zustand) B3 cursor 3,4 bis 3,6 s mit 400, 1,8 s mit 800 bis 3.200 Zeilen bei gleicher Client-CPU (~1 s). Die Unterschiede zwischen den Läufen von M4 bis M6 (B3 cursor 2,3 bis 3,2 s) waren diese Latenz. B4 unverändert, weil der Server dort ohnehin nach 16 Paketen kürzt.
  - *Stand M7:* Parameter binden: sichere Ganzzahlen ohne Umweg über `bigint` (`XdrWriter.int64` nimmt `number`), NUMERIC-Dezimalbrüche ohne Text skaliert (Schranke |m| < 2^50, im Kommentar begründet). Vorsicht mit `-0` als Array-Index (z. B. `POW10[-scale]` bei Skala 0): in V8 ein langsamer Zugriff, der das Binden halbierte.

**Pool**
- *Stand M6:* `createPool(options)` mit `max` (Standard 10), `min`, `idleTimeout` (Standard 30 s), `acquireTimeout` (Standard 0 = unbegrenzt) und allen `connect`-Optionen. Verbindungen entstehen bei Bedarf; ist `max` erreicht, warten Anfragen der Reihe nach (FIFO). Ausleihen: `withConnection(fn)` bzw. `acquire()`/`release()`, Abkürzungen `query`, `executeBatch`, `transaction(fn)` (Commit bei Erfolg, sonst Rollback). Bei der Rückgabe rollt der Pool offene Transaktionen der Verbindung zurück (die Sitzung führt eine Liste der offenen Transaktionen); getrennte oder gestörte Verbindungen werden verworfen und für Wartende neu geöffnet. Kein Prüf-Roundtrip bei der Ausgabe (wie FirebirdClient): eine vom Server getrennte Verbindung fällt erst beim nächsten Aufruf auf. Freie Verbindungen werden von hinten verliehen (zuletzt benutzt zuerst), damit die übrigen nach `idleTimeout` getrennt werden können. Vorbereitete Anweisungen (`statementCache`) bleiben mit ihrer Verbindung im Pool; B7 misst mit `statementCache: 16`.

**Dekodieren**
- Nach `prepare` einen **Decoder per Codegen** (`new Function`) erzeugen: eine Funktion pro Statement, ohne Schleife über Spalten und ohne `switch` auf Typen. Fallback auf einen interpretierenden Decoder, falls `new Function` per Option deaktiviert ist (CSP-Umgebungen).
- Direkt mit `buf.readInt32BE` usw. lesen; keine Zwischenobjekte, keine `slice`-Kopien pro Wert.
- Strings: `latin1Slice`/`utf8Slice`; im Cursor- und Spaltenmodus Strings erst beim Zugriff dekodieren.
  - *Stand M3:* Codegen-Decoder in `src/wire/decoder.ts`, je Anweisung und Darstellung (Form, Wertoptionen) einmal erzeugt; der interpretierende Decoder bleibt Fallback (`codegen: false` oder EvalError durch eine CSP) und liefert nachweislich dieselben Werte (Unit-Test über alle Typen und 108 Optionskombinationen). Lokale Date-Werte über einen Cache des UTC-Abstands je Tag (16384 Einträge; ein Tag wird nur zwischengespeichert, wenn der Abstand am Anfang und Ende gleich ist, sonst exakt gerechnet); er wird bei jeder Ausführung gegen `process.env.TZ` geprüft.
  - *Stand M3:* Ausgabemodi und Namen der API: `query` (Objekte/Arrays, alles auf einmal), `openCursor` (Objekte/Arrays mit Vorausabruf und Gegendruck; `batches()`/`nextRows()` sind der Stream-Modus), `openReader` (`RowView` mit `getNumber`, `getBigInt`, `getString`, `getBoolean`, `getDate`, `getValue`, `isNull`; rohe Zeilen, je Parser-Aufruf am Stück kopiert, Werte erst beim Zugriff), `queryColumnar` (Typed Arrays je Spalte, Text als Bytes mit Positionen). Typisierte Getter werfen bei NULL und wandeln Text nicht in Zahlen um. Der Bench-Modus "cursor" benutzt `openReader` mit typisierten Gettern (wie `FbDataReader` in bench/dotnet).
  - *Stand M3:* Peak-RSS im Cursor-Modus (B3, 2 × 1 Mio. Zeilen, Windows): mit `openReader` bleibt RSS flach bei 78 bis 85 MB (Spitze 86 MB), der lebende Heap bei ~12 MB, die rohen Blöcke bei ~21 bis 25 MB außerhalb des Heaps. Mit `openCursor` (ein Array je Zeile) bleibt der lebende Heap ebenso konstant, RSS wächst aber von ~85 auf ~125 MB, weil V8 die junge Generation vergrößert (mit `--max-semi-space-size=1` flach bei ~102 MB). Der Treiber hält in keinem Fall Speicher je Zeile.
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
4. **Ein Befehl für alles:** `npm run bench` startet die Server, erzeugt die Daten, führt erst die .NET-Suite, dann die Node-Suite aus und schreibt eine gemeinsame Tabelle (Szenario | .NET | Node | Verhältnis | Ziel erreicht?) in `BENCHMARKS.md` und als JSON in `bench/results/<datum>-<commit>-<host>.json`. `npm run bench` misst auf dem aktuellen Host; `npm run bench:all` startet von Windows aus zusätzlich den Lauf in der WSL2-Arbeitskopie (über `wsl.exe`).
5. **Zusätzliche Vergleichswerte:** Die Node-Suite misst dieselben Szenarien auch mit `node-firebird` (reines JS) und `node-firebird-driver-native` (fbclient), soweit diese das Szenario unterstützen. So ist sichtbar, wo der neue Treiber gegenüber bestehenden Node-Treibern steht.
6. **Vor jedem Meilenstein-Abschluss** (ab M3) wird die komplette Suite für beide Seiten neu ausgeführt; .NET-Werte werden nicht aus alten Läufen übernommen.
7. **Regressionen:** Ist ein Szenario mehr als 5 % langsamer als im letzten gespeicherten Lauf, wird das in `BENCHMARKS.md` markiert und vor weiterer Arbeit untersucht.
8. Optional in CI: verkleinerte Suite (z. B. 100.000 statt 1 Mio. Zeilen) bei jedem Push, die volle Suite manuell.

### Aufbau
- Server in Docker (FB 5.0.4), feste CPU/RAM-Grenzen; Verschlüsselung und Kompression wie unter *Festlegungen* beschrieben.
- Beide Clients laufen nacheinander auf demselben Host gegen denselben Server und dieselbe Datenbank.
- .NET: Konsolenprojekt in `bench/dotnet` mit BenchmarkDotNet, Release-Build, .NET 10. Job `RunStrategy.Monitoring` mit `launchCount: 1`, `warmupCount: 2`, `iterationCount: 5`; eine Iteration ist ein kompletter Szenariodurchlauf, wie im Node-Runner.
- Node: eigener Runner, je Kombination aus Szenario, Treiber und Modus ein eigener Kindprozess; 2 Aufwärm- und 5 Messdurchläufe.
- **Einheitliche Statistik:** Median und p95 berechnet der Runner selbst aus den Einzelzeiten beider Suiten (BenchmarkDotNet exportiert sie im JSON). Kennzahlen, die die beiden Werkzeuge unterschiedlich berechnen, werden nicht verglichen.
- Spitzen-RSS je Szenario im eigenen Prozess: Node `process.resourceUsage().maxRSS`, .NET `Process.PeakWorkingSet64`.
- Mess-Code (Prüfsumme) ist auf beiden Seiten Teil der gemessenen Zeit; Eingabedaten (B5-Parameter, B6-BLOB) werden **vor** der Messung erzeugt.

### Testdaten
- Erzeugung **auf dem Server** per PSQL (`EXECUTE BLOCK`), nicht über einen der Clients: deterministisch, schnell und unabhängig von beiden Treibern.
- Generator: MINSTD, `x = mod(x * 48271, 2147483647)`, Seed aus `bench/scenarios.json`. Derselbe Generator existiert in TS und C# für Daten, die der Client erzeugt (B5-Zeilen, B6-Bytes).
- Wertebereiche so, dass jeder Wert in der Node-Standarddarstellung exakt ist: BIGINT innerhalb ±2^53, NUMERIC(18,4) mit |Wert| < 10^9, TIMESTAMP in ganzen Millisekunden zwischen 2000 und 2030. Grenzwerte und verlustbehaftete Fälle prüft das Oracle, nicht die Benchmarks.
- VARCHAR(50) UTF8: Länge 0 bis 50 Zeichen; etwa 30 % der Werte enthalten Mehrbyte-Zeichen (2, 3 und 4 Byte UTF-8, also auch Surrogatpaare in UTF-16), der Rest ist reines ASCII. CHAR(10) enthält ASCII.
- Nullable INT: etwa 10 % NULL.
- B4: die 10 Spaltentypen von B3 fünfmal wiederholt (`c01` bis `c50`).
- Die Datenbank liegt in einem Docker-Volume. Eine Meta-Tabelle speichert Generator-Version und Seed; neu erzeugt wird nur bei Abweichung.

### Prüfsumme

Ergebnis je Lauf: Zeilenanzahl und je Spalte ein 32-Bit-Hash, ausgegeben als JSON (`{"rows": n, "cols": ["8 Hex-Ziffern", ...]}`). Der Runner vergleicht sie Feld für Feld mit dem .NET-Ergebnis. Die Zeilenreihenfolge legt `ORDER BY id` fest.

Hash je Spalte: Start `2166136261`, je 32-Bit-Wort `w`: `h = (h XOR w) * 16777619 mod 2^32` (Node: `Math.imul`, C#: `unchecked` mit `uint`). Jeder Wert liefert folgende Wörter:

| Typ | Wörter |
|---|---|
| SMALLINT, INTEGER, BOOLEAN (0/1) | 1: Wert als Zweierkomplement |
| BIGINT; NUMERIC(18,4) als skalierte Ganzzahl (Wert × 10^4) | 2: untere, dann obere 32 Bit |
| DOUBLE | 2: untere, dann obere 32 Bit des IEEE-754-Bitmusters |
| DATE | 1: Tage seit 1970-01-01 |
| TIMESTAMP | 2: Epoch-Millisekunden (Wandzeit als UTC gelesen), untere, dann obere 32 Bit |
| VARCHAR, CHAR | 3: Länge in UTF-16-Einheiten, erste und letzte UTF-16-Einheit (0 bei leerem String). CHAR ungekürzt, mit Füll-Leerzeichen; schneidet ein Vergleichstreiber ab, füllt dessen Adapter wieder auf. |
| NULL | 1: `0x9E3779B9` |

Strings müssen dafür als echter `string` vorliegen. So kann das verzögerte Dekodieren im Cursor-Modus nicht unfair gewinnen, denn .NET dekodiert immer.

Übrige Szenarien:
- **B1:** Anzahl erfolgreicher Verbindungen.
- **B2:** Summe aller Ergebnisse.
- **B5:** Die Zieltabelle wird vor jeder Iteration außerhalb der Messzeit neu angelegt; danach prüft eine für beide Seiten identische Abfrage auf dem Server Zeilenzahl und Summen.
- **B6:** Länge und CRC-32 (IEEE) über alle gelesenen Bytes (Node: `zlib.crc32`, .NET: `System.IO.Hashing.Crc32`). B6w prüft nach dem Schreiben mit `HASH(data USING CRC32)` auf dem Server; Firebird liefert diesen Wert mit umgekehrter Byte-Reihenfolge, er wird vor dem Vergleich gedreht.
- **B7:** Je Query werden die Spalten-Hashes wie oben berechnet und anschließend mit derselben Mischfunktion zu einem Wert gefaltet (Start `2166136261`, je Spalte `h = (h XOR spalte) * 16777619`). Die Query-Werte werden als Summe mod 2^32 kombiniert, weil die Reihenfolge der Antworten nicht feststeht.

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
| B8 | B3 mit Wire Encryption (Arc4) | cursor | dasselbe, `WireCrypt=Required` |
| B8c | wie B8, Node mit ChaCha (nur zur Information) | cursor | – |

---

## Akzeptanzkriterien

Gemessen als Verhältnis Node-Median / .NET-Median (≤ 1,00 = gleich schnell oder schneller), gegen FB 5.0.4. Die Kriterien gelten auf **beiden** Client-Hosts (Windows und WSL2):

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
- Die Queries liegen in `test/oracle/queries.json`, je Query mit der kleinsten FB-Version, die sie unterstützt (FB 3 kennt kein INT128, kein DECFLOAT und keine Zeitzonentypen). Das Oracle läuft gegen FB 3, 4 und 5.
- Der Node-Treiber läuft im Oracle mit verlustfreien Optionen (z. B. Zeitwerte mit 100-µs-Auflösung statt `Date`, NUMERIC als String), damit Unterschiede echte Fehler sind und nicht Darstellungsfragen.
- Zusätzlich Property-/Fuzz-Tests für den Decoder: zufällige Zeilen erzeugen, per Writer kodieren, per Codegen-Decoder lesen, vergleichen.

**JSON-Normalform** (beide Seiten schreiben exakt dieses Format):

| Typ | Darstellung |
|---|---|
| NULL | `null` |
| SMALLINT, INTEGER | Zahl |
| BIGINT, INT128 | String mit Dezimalzahl |
| FLOAT | String `"0x…"` mit 8 Hex-Ziffern des IEEE-754-Bitmusters (32 Bit) |
| DOUBLE | String `"0x…"` mit 16 Hex-Ziffern des IEEE-754-Bitmusters |
| NUMERIC/DECIMAL | String ohne Exponent mit genau `scale` Nachkommastellen, z. B. `"-0.0500"` |
| DECFLOAT(16/34) | `{"sign": 0\|1, "coeff": "Ziffern", "exp": n}` mit erhaltener Kohorte (1.0 ≠ 1.00); Sonderwerte als `"NaN"`, `"sNaN"`, `"Infinity"`, `"-Infinity"` |
| BOOLEAN | `true` / `false` |
| CHAR, VARCHAR, Text-BLOB | String, CHAR ungekürzt |
| OCTETS, binärer BLOB | String mit Kleinbuchstaben-Hex |
| DATE | `"YYYY-MM-DD"` |
| TIME | `"HH:MM:SS.ffff"` (4 Nachkommastellen) |
| TIMESTAMP | `"YYYY-MM-DDTHH:MM:SS.ffff"` |
| TIME/TIMESTAMP WITH TIME ZONE | `{"utc": "<Format wie oben>", "tz": "<Zonenname oder ±hh:mm>"}`, UTC-Wert wie vom Server gesendet |

---

## Meilensteine

| # | Inhalt | Fertig, wenn |
|---|---|---|
| M0 | Repo-Gerüst, Docker Compose (FB 3/4/5), `bench/scenarios.json`, .NET-Benchmark- und Oracle-Projekt, Node-Benchmark-Suite (zunächst mit `node-firebird` und `node-firebird-driver-native`), Benchmark-Runner | Beide Suiten laufen mit `npm run bench`; .NET- und bestehende Node-Werte für B1–B8 stehen in `BENCHMARKS.md`, je eine Tabelle für Windows und WSL2 |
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
