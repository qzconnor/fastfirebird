# Benchmarks

Ergebnisse von `npm run bench`. Methodik, Szenarien und Akzeptanzkriterien: [HANDOVER.md](HANDOVER.md), Abschnitte „Benchmarks“ und „Akzeptanzkriterien“.

Der Teil zwischen den AUTO-Markierungen wird vom Runner erzeugt. Zeiten sind Mediane über 5 Messdurchläufe nach 2 Aufwärmdurchläufen, „Verhältnis“ ist Median des Node-Clients geteilt durch den .NET-Median (kleiner ist besser).

<!-- AUTO:BEGIN -->

## Aktueller Stand

### Windows: 11.12.2026 17:17, Commit `0efcbaf`

Szenarien, die dieser Lauf nicht enthält: B2, B3, B4, B5, B6w, B6r, B7, B8 aus dem Lauf vom 11.12.2026 15:52, Commit `7e5901e` ([`20261211-1552-7e5901e-windows.json`](bench/results/20261211-1552-7e5901e-windows.json)).

Windows_NT 10.0.26300, AMD Ryzen 9 7950X 16-Core Processor (32 logische Kerne, 47 GB), Node v24.22.1, .NET SDK 10.0.401 (FirebirdClient mit PacketSize 32767); Server firebirdsql/firebird:5.0.4 (4 CPUs, 4 GB, Forced Writes aus, Datenbank durch Halteverbindung offen). TCP-Verbindungsaufbau zum Server: Median 0,58 ms. Rohdaten: [`20261211-1717-0efcbaf-windows.json`](bench/results/20261211-1717-0efcbaf-windows.json)

| Szenario | Modus | .NET | fastfirebird | Verhältnis | Ziel | Ziel erreicht? |
|---|---|---:|---:|---:|---:|:---:|
| B1 Verbindung aufbauen + trennen (ohne Pool) | connect | 845,0 ms | 737,2 ms | ×0,87 | ≤ 1,00 | ✅ |
| B2 SELECT 1 FROM RDB$DATABASE, vorbereitet | arrays | 17.310 ms | noch nicht | – | ≤ 1,00 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | cursor | 6.203 ms | noch nicht | – | ≤ 1,00 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | arrays | 6.203 ms | noch nicht | – | ≤ 1,30 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | objects | 6.203 ms | noch nicht | – | – | nur Doku |
| B4 100.000 Zeilen x 50 Spalten | cursor | 1.847 ms | noch nicht | – | ≤ 1,00 | – |
| B4 100.000 Zeilen x 50 Spalten | arrays | 1.847 ms | noch nicht | – | ≤ 1,30 | – |
| B5 100.000 Zeilen einfügen (Batch-API) | batch | 2.413 ms | noch nicht | – | ≤ 1,00 | – |
| B6w BLOB 100 MiB schreiben | stream | 4.500 ms | noch nicht | – | ≤ 1,00 | – |
| B6r BLOB 100 MiB lesen | stream | 2.958 ms | noch nicht | – | ≤ 1,00 | – |
| B7 1.000 kleine Queries parallel über Pool (Größe 10) | arrays | 534,3 ms | noch nicht | – | ≤ 1,00 | – |
| B8 B3 mit Wire Encryption (Arc4) | cursor | 6.395 ms | noch nicht | – | ≤ 1,00 | – |

<details><summary>Alle Clients mit p95, Speicher und Prüfsummen</summary>

| Szenario | Client | Modus | Median | p95 | Verhältnis zu .NET | Spitzen-RSS | Prüfsumme | Hinweise |
|---|---|---|---:|---:|---:|---:|:---:|---|
| B1 | .NET FirebirdClient 10.3.4.0 | connect | 845,0 ms | 887,3 ms | – | 74 MB | Referenz |  |
| B1 | fastfirebird 0.0.0 | connect | 737,2 ms | 802,2 ms | ×0,87 | 91 MB | ✅ |  |
| B1 | node-firebird 2.25.0 | connect | 1.063 ms | 1.073 ms | ×1,26 | 98 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B1 | node-firebird-driver-native 3.7.1 | connect | 1.067 ms | 1.146 ms | ×1,26 | 82 MB | ✅ |  |
| B2 | .NET FirebirdClient 10.3.4.0 | arrays | 17.310 ms | 17.661 ms | – | 69 MB | Referenz |  |
| B2 | node-firebird 2.25.0 | arrays | 9.091 ms | 9.143 ms | ×0,53 | 82 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B2 | node-firebird-driver-native 3.7.1 | arrays | 5.686 ms | 5.999 ms | ×0,33 | 80 MB | ✅ |  |
| B3 | .NET FirebirdClient 10.3.4.0 | cursor | 6.203 ms | 6.282 ms | – | 74 MB | Referenz |  |
| B3 | node-firebird 2.25.0 | cursor | 5.132 ms | 5.199 ms | ×0,83 | 93 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | arrays | 5.191 ms | 5.233 ms | ×0,84 | 669 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | objects | 5.383 ms | 5.460 ms | ×0,87 | 671 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird-driver-native 3.7.1 | cursor | 21.440 ms | 22.800 ms | ×3,46 | 668 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | arrays | 19.720 ms | 19.927 ms | ×3,18 | 689 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | objects | 20.559 ms | 20.720 ms | ×3,31 | 857 MB | ✅ |  |
| B4 | .NET FirebirdClient 10.3.4.0 | cursor | 1.847 ms | 1.951 ms | – | 74 MB | Referenz |  |
| B4 | node-firebird 2.25.0 | cursor | 1.815 ms | 2.251 ms | ×0,98 | 96 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird 2.25.0 | arrays | 1.509 ms | 2.364 ms | ×0,82 | 408 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird-driver-native 3.7.1 | cursor | 3.600 ms | 3.882 ms | ×1,95 | 401 MB | ✅ |  |
| B4 | node-firebird-driver-native 3.7.1 | arrays | 4.232 ms | 4.776 ms | ×2,29 | 404 MB | ✅ |  |
| B5 | .NET FirebirdClient 10.3.4.0 | batch | 2.413 ms | 2.501 ms | – | 212 MB | Referenz |  |
| B5 | node-firebird 2.25.0 | batch | 1.399 ms | 1.423 ms | ×0,58 | 250 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B5 | node-firebird-driver-native 3.7.1 | batch | – | – | – | – | – | nicht unterstützt: keine Batch-API im Treiber |
| B6w | .NET FirebirdClient 10.3.4.0 | stream | 4.500 ms | 4.567 ms | – | 468 MB | Referenz |  |
| B6w | node-firebird 2.25.0 | stream | 72.188 ms | 72.253 ms | ×16,04 | 205 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6w | node-firebird-driver-native 3.7.1 | stream | 72.137 ms | 72.248 ms | ×16,03 | 175 MB | ✅ |  |
| B6r | .NET FirebirdClient 10.3.4.0 | stream | 2.958 ms | 3.066 ms | – | 464 MB | Referenz |  |
| B6r | node-firebird 2.25.0 | stream | 1.078 ms | 1.096 ms | ×0,36 | 233 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6r | node-firebird-driver-native 3.7.1 | stream | 895,6 ms | 902,2 ms | ×0,30 | 176 MB | ✅ |  |
| B7 | .NET FirebirdClient 10.3.4.0 | arrays | 534,3 ms | 538,4 ms | – | 86 MB | Referenz |  |
| B7 | node-firebird 2.25.0 | arrays | 279,3 ms | 290,3 ms | ×0,52 | 100 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B7 | node-firebird-driver-native 3.7.1 | arrays | 7.965 ms | 8.623 ms | ×14,91 | 105 MB | ✅ | Pool im Adapter (Treiber hat keinen) |
| B8 | .NET FirebirdClient 10.3.4.0 | cursor | 6.395 ms | 6.750 ms | – | 74 MB | Referenz |  |
| B8 | node-firebird 2.25.0 | cursor | 4.283 ms | 4.325 ms | ×0,67 | 93 MB | ✅ |  |
| B8 | node-firebird-driver-native 3.7.1 | cursor | 15.915 ms | 16.667 ms | ×2,49 | 667 MB | ✅ |  |

</details>

### Linux (WSL2): 11.12.2026 17:18, Commit `0efcbaf`

Szenarien, die dieser Lauf nicht enthält: B2, B3, B4, B5, B6w, B6r, B7, B8 aus dem Lauf vom 11.12.2026 16:33, Commit `7e5901e` ([`20261211-1633-7e5901e-wsl2.json`](bench/results/20261211-1633-7e5901e-wsl2.json)).

Linux 6.6.87.2-microsoft-standard-WSL2, AMD Ryzen 9 7950X 16-Core Processor (32 logische Kerne, 23 GB), Node v24.22.1, .NET SDK 10.0.401 (FirebirdClient mit PacketSize 32767); Server firebirdsql/firebird:5.0.4 (4 CPUs, 4 GB, Forced Writes aus, Datenbank durch Halteverbindung offen). TCP-Verbindungsaufbau zum Server: Median 0,27 ms. Rohdaten: [`20261211-1718-0efcbaf-wsl2.json`](bench/results/20261211-1718-0efcbaf-wsl2.json)

| Szenario | Modus | .NET | fastfirebird | Verhältnis | Ziel | Ziel erreicht? |
|---|---|---:|---:|---:|---:|:---:|
| B1 Verbindung aufbauen + trennen (ohne Pool) | connect | 641,3 ms | 547,0 ms | ×0,85 | ≤ 1,00 | ✅ |
| B2 SELECT 1 FROM RDB$DATABASE, vorbereitet | arrays | 7.272 ms | noch nicht | – | ≤ 1,00 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | cursor | 3.031 ms | noch nicht | – | ≤ 1,00 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | arrays | 3.031 ms | noch nicht | – | ≤ 1,30 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | objects | 3.031 ms | noch nicht | – | – | nur Doku |
| B4 100.000 Zeilen x 50 Spalten | cursor | 986,1 ms | noch nicht | – | ≤ 1,00 | – |
| B4 100.000 Zeilen x 50 Spalten | arrays | 986,1 ms | noch nicht | – | ≤ 1,30 | – |
| B5 100.000 Zeilen einfügen (Batch-API) | batch | 9.454 ms | noch nicht | – | ≤ 1,00 | – |
| B6w BLOB 100 MiB schreiben | stream | 2.702 ms | noch nicht | – | ≤ 1,00 | – |
| B6r BLOB 100 MiB lesen | stream | 1.217 ms | noch nicht | – | ≤ 1,00 | – |
| B7 1.000 kleine Queries parallel über Pool (Größe 10) | arrays | 337,7 ms | noch nicht | – | ≤ 1,00 | – |
| B8 B3 mit Wire Encryption (Arc4) | cursor | 3.537 ms | noch nicht | – | ≤ 1,00 | – |

<details><summary>Alle Clients mit p95, Speicher und Prüfsummen</summary>

| Szenario | Client | Modus | Median | p95 | Verhältnis zu .NET | Spitzen-RSS | Prüfsumme | Hinweise |
|---|---|---|---:|---:|---:|---:|:---:|---|
| B1 | .NET FirebirdClient 10.3.4.0 | connect | 641,3 ms | 674,1 ms | – | 94 MB | Referenz |  |
| B1 | fastfirebird 0.0.0 | connect | 547,0 ms | 564,7 ms | ×0,85 | 106 MB | ✅ |  |
| B1 | node-firebird 2.25.0 | connect | 911,0 ms | 929,9 ms | ×1,42 | 98 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B1 | node-firebird-driver-native 3.7.1 | connect | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B2 | .NET FirebirdClient 10.3.4.0 | arrays | 7.272 ms | 7.342 ms | – | 90 MB | Referenz |  |
| B2 | node-firebird 2.25.0 | arrays | 5.552 ms | 5.758 ms | ×0,76 | 93 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B2 | node-firebird-driver-native 3.7.1 | arrays | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B3 | .NET FirebirdClient 10.3.4.0 | cursor | 3.031 ms | 3.046 ms | – | 95 MB | Referenz |  |
| B3 | node-firebird 2.25.0 | cursor | 3.399 ms | 3.455 ms | ×1,12 | 113 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | arrays | 3.468 ms | 3.497 ms | ×1,14 | 694 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | objects | 3.635 ms | 3.912 ms | ×1,20 | 694 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird-driver-native 3.7.1 | cursor | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B3 | node-firebird-driver-native 3.7.1 | arrays | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B3 | node-firebird-driver-native 3.7.1 | objects | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B4 | .NET FirebirdClient 10.3.4.0 | cursor | 986,1 ms | 991,5 ms | – | 95 MB | Referenz |  |
| B4 | node-firebird 2.25.0 | cursor | 825,8 ms | 879,6 ms | ×0,84 | 129 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird 2.25.0 | arrays | 974,7 ms | 985,6 ms | ×0,99 | 425 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird-driver-native 3.7.1 | cursor | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B4 | node-firebird-driver-native 3.7.1 | arrays | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B5 | .NET FirebirdClient 10.3.4.0 | batch | 9.454 ms | 9.511 ms | – | 234 MB | Referenz |  |
| B5 | node-firebird 2.25.0 | batch | 1.091 ms | 1.147 ms | ×0,12 | 290 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B5 | node-firebird-driver-native 3.7.1 | batch | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B6w | .NET FirebirdClient 10.3.4.0 | stream | 2.702 ms | 2.756 ms | – | 490 MB | Referenz |  |
| B6w | node-firebird 2.25.0 | stream | 2.263 ms | 2.312 ms | ×0,84 | 248 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6w | node-firebird-driver-native 3.7.1 | stream | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B6r | .NET FirebirdClient 10.3.4.0 | stream | 1.217 ms | 1.310 ms | – | 488 MB | Referenz |  |
| B6r | node-firebird 2.25.0 | stream | 717,6 ms | 762,1 ms | ×0,59 | 245 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6r | node-firebird-driver-native 3.7.1 | stream | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B7 | .NET FirebirdClient 10.3.4.0 | arrays | 337,7 ms | 345,9 ms | – | 99 MB | Referenz |  |
| B7 | node-firebird 2.25.0 | arrays | 232,5 ms | 242,1 ms | ×0,69 | 119 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B7 | node-firebird-driver-native 3.7.1 | arrays | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |
| B8 | .NET FirebirdClient 10.3.4.0 | cursor | 3.537 ms | 3.689 ms | – | 94 MB | Referenz |  |
| B8 | node-firebird 2.25.0 | cursor | 3.617 ms | 3.679 ms | ×1,02 | 110 MB | ✅ |  |
| B8 | node-firebird-driver-native 3.7.1 | cursor | – | – | – | – | – | nicht unterstützt: natives Addon node-firebird-native-api nicht gebaut (C++-Compiler fehlt auf dem Host) |

</details>

## Verlauf

| Datum | Commit | Host | Datei |
|---|---|---|---|
| 11.12.2026 17:18 | `0efcbaf` | Linux (WSL2) | [20261211-1718-0efcbaf-wsl2.json](bench/results/20261211-1718-0efcbaf-wsl2.json) |
| 11.12.2026 17:17 | `0efcbaf` | Windows | [20261211-1717-0efcbaf-windows.json](bench/results/20261211-1717-0efcbaf-windows.json) |
| 11.12.2026 16:33 | `7e5901e` | Linux (WSL2) | [20261211-1633-7e5901e-wsl2.json](bench/results/20261211-1633-7e5901e-wsl2.json) |
| 11.12.2026 15:52 | `7e5901e` | Windows | [20261211-1552-7e5901e-windows.json](bench/results/20261211-1552-7e5901e-windows.json) |

<!-- AUTO:END -->

## Notizen

_Analysen, Profile und Ursachen für verfehlte Ziele (bleibt beim Neuerzeugen erhalten)._

### M1, 11.12.2026: Verbindungsaufbau (B1)

**Ergebnis:** B1 erreicht das Ziel auf beiden Hosts. Windows: .NET 845 ms, fastfirebird 737 ms (×0,87). WSL2: .NET 641 ms, fastfirebird 547 ms (×0,85). Die anderen Szenarien folgen mit M2 bis M6; ihre Werte im Stand oben stammen aus dem M0-Lauf.

**Wohin die Zeit geht** (Windows, je Verbindung, Median über 200 Verbindungen mit Halteverbindung):

| Schritt | erste Fassung | mit OpenSSL-modPow |
|---|---:|---:|
| TCP-Aufbau (danach: inklusive A = gᵃ, parallel zum Aufbau) | 0,88 ms | 1,10 ms |
| A = gᵃ mod N (Client-CPU) | 0,98 ms | (0,52 ms, in der Zeile darüber) |
| `op_connect` → `op_accept_data` (Server rechnet B) | 1,41 ms | 1,97 ms |
| SRP-Beweis M (Client-CPU) | 1,39 ms | 0,65 ms |
| `op_attach` → `op_response` (Server prüft M, öffnet die Verbindung) | 2,60 ms | 2,39 ms |
| `op_detach` → `op_response` | 0,47 ms | 0,44 ms |
| **gesamt** | **8,60 ms** | **7,12 ms** |

- Die modulare Potenzierung (1024 Bit) kostet mit BigInt ~1,1 ms, über OpenSSL ~0,44 ms. node:crypto bietet sie nur als Diffie-Hellman an. `createDiffieHellman` prüft dabei die Primzahl und kostet einmalig ~24 ms. Selbst kodierte DH-Schlüssel (DER, PKCS#8/SPKI) mit `crypto.diffieHellman` vermeiden das. Randwerte, die OpenSSL ablehnt, rechnet BigInt.
- A wird berechnet, während der TCP-Aufbau läuft. Dass `op_connect` danach länger auf Antwort wartet, liegt am Server: Er hatte vorher die Rechenzeit des Clients als Vorlauf. In der Summe bleibt ein Gewinn.
- Was übrig ist, sind drei Server-Rundläufe (~4,8 ms) und ~0,6 ms JavaScript außerhalb von SRP. Weniger Rundläufe gehen nicht: Ohne Verschlüsselung steckt der SRP-Beweis schon im `op_attach`.
- node-firebird verbindet in B1 weiterhin verschlüsselt (ChaCha64, siehe M0). Sein Wert ist deshalb als „nicht wie erwartet“ markiert.

### M0, 11.12.2026: Ausgangslage und Befunde aus dem Messaufbau

**Entscheidungen zum Messaufbau** (Begründungen in HANDOVER.md, „Festlegungen“):

- Der Runner hält die Benchmark-Datenbank mit einer untätigen Verbindung offen. Ohne sie öffnet Firebird die Datenbank bei jedem Verbindungsaufbau neu: B1 mit node-firebird 64 ms statt 15 ms je Verbindung.
- FirebirdClient läuft mit `PacketSize=32767` statt 8192. Bei 10 MiB: B6w 1,02 s → 0,45 s, B6r 1,28 s → 0,31 s, B3 (100.000 Zeilen) 680 ms → 630 ms.
- Forced Writes sind für die Benchmark-Datenbank aus. Sonst misst B6w vor allem das `fsync` des Docker-Volumes (.NET 4,4 s statt 1,3 s für 10 MiB).

**Stand nach dem vollen Lauf:** Alle Prüfsummen beider Hosts stimmen mit .NET überein. Schon node-firebird ist in mehreren Szenarien schneller als .NET (B2, B5, B6r, B7 auf beiden Hosts). .NET liegt vorn bei B1 (beide Hosts) sowie in WSL bei B3 und B8; dort liegt die eigentliche Arbeit für fastfirebird.

**Vergleichstreiber**

- `node-firebird` 2.25.0 kann ohne Verschlüsselung nicht verbinden: Mit `wireCrypt: DISABLE` schickt es nach `op_accept_data` in `op_cont_auth` erneut den öffentlichen SRP-Schlüssel statt des Beweises, und der Server antwortet „Unavailable database“. B1–B7 laufen deshalb mit ChaCha64; seine Werte sind dort leicht pessimistisch.
- `node-firebird-driver-native` 3.7.1 hat keine Batch-API (B5 n/a) und keinen Pool (B7 über einen minimalen Pool im Adapter). In WSL fehlt es, solange dort kein C++-Compiler installiert ist (`sudo apt install build-essential`, danach `bench/setup/wsl.sh`).

**B6w unter Windows: 44 ms je BLOB-Segment über 16 KiB**

Beide Node-Treiber brauchen unter Windows für 100 MiB rund 72 s, .NET 4,5 s; in WSL braucht node-firebird 2,3 s. Mit node-firebird eingegrenzt (2 MiB, beste von 2 Läufen):

| Segmentgröße | ms je Segment |
|---:|---:|
| 4.096 – 12.288 | 0,5 – 0,7 |
| 16.000 / 16.365 | 0,9 |
| 16.368 und größer | 44 |

Die Schwelle liegt genau bei 16.384 Byte je Nachricht inklusive `op_put_segment`-Kopf: Was nicht in 16 KiB passt, wartet ~44 ms, typisch für Nagle plus Delayed ACK auf einer Strecke, die bei 16 KiB teilt. node-firebird setzt `TCP_NODELAY` bereits; vermutlich teilt der Port-Proxy von Docker Desktop. fbclient (node-firebird-driver-native) stockt bei jeder ~16 KiB großen Übertragung, unabhängig von der Größe der einzelnen Schreibaufrufe; 65.535 ist dort schon die beste Wahl. **In WSL tritt der Effekt nicht auf** (node-firebird: 245 ms für 10 MiB). .NET ist auch unter Windows nicht betroffen, obwohl es 32-KiB-Pakete schickt; vermutlich wartet es nicht nach jedem Segment auf die Antwort.

Folgerung für fastfirebird: Beim Schreiben von BLOBs nicht nach jedem Segment auf die Antwort warten (Antworten sammeln bzw. `op_batch_segments`) oder Nachrichten ≤ 16 KiB halten. Vor dem Entwurf der BLOB-API mit einem Paketmitschnitt klären, was .NET anders macht.

**.NET B5 unter Linux: langsamer nach dem Aufwärmen**

Im Quick-Lauf (10.000 Zeilen) brauchen in WSL die beiden Aufwärmläufe ~360 ms, alle Messläufe danach ~965 ms (zweimal reproduziert); unter Windows ~230 ms. Im vollen Lauf (100.000 Zeilen): WSL 9,45 s, Windows 2,41 s, node-firebird in WSL 1,09 s. Das passt zu Linux, das zu Beginn einer Verbindung sofort bestätigt (Quickack) und später ACKs verzögert. Bei einem Sender, der auf ACKs wartet (Nagle), kostet das je ~40 ms. Folgerung für fastfirebird: `TCP_NODELAY` setzen und eine Batch-Nachricht mit einem einzigen `write` senden.

**.NET B2: mehrere Roundtrips je Ausführung**

`ExecuteScalar` auf einem vorbereiteten Befehl kostet unter Windows ~1,73 ms (WSL 0,73 ms), die Node-Treiber 0,57–0,91 ms (WSL 0,56 ms). FirebirdClient braucht also mehr Roundtrips je Ausführung (Ausführen, Holen, Schließen einzeln). Für fastfirebird ist das Ziel in B2 damit eher über einen einzigen Roundtrip je Ausführung erreichbar (`op_execute` und `op_fetch` zusammen senden), nicht über schnelleres Dekodieren.
