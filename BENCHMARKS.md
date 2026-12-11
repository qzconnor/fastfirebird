# Benchmarks

Ergebnisse von `npm run bench`. Methodik, Szenarien und Akzeptanzkriterien: [HANDOVER.md](HANDOVER.md), Abschnitte „Benchmarks“ und „Akzeptanzkriterien“.

Der Teil zwischen den AUTO-Markierungen wird vom Runner erzeugt. Zeiten sind Mediane über 5 Messdurchläufe nach 2 Aufwärmdurchläufen, „Verhältnis“ ist Median des Node-Clients geteilt durch den .NET-Median (kleiner ist besser).

<!-- AUTO:BEGIN -->

## Aktueller Stand

### Windows: 11.12.2026 15:33, Commit `624b59f` (mit lokalen Änderungen), **Quick-Modus**

Windows_NT 10.0.26300, AMD Ryzen 9 7950X 16-Core Processor (32 logische Kerne, 47 GB), Node v24.22.1, .NET SDK 10.0.401 (FirebirdClient mit PacketSize 32767); Server firebirdsql/firebird:5.0.4 (4 CPUs, 4 GB, Forced Writes aus, Datenbank durch Halteverbindung offen). TCP-Verbindungsaufbau zum Server: Median 0,73 ms. Rohdaten: [`20261211-1533-624b59f-dirty-windows-quick.json`](bench/results/20261211-1533-624b59f-dirty-windows-quick.json)

| Szenario | Modus | .NET | fastfirebird | Verhältnis | Ziel | Ziel erreicht? |
|---|---|---:|---:|---:|---:|:---:|
| B1 Verbindung aufbauen + trennen (ohne Pool) (Quick: 20 Verbindungen) | connect | 227,6 ms | noch nicht | – | ≤ 1,00 | – |
| B2 SELECT 1 FROM RDB$DATABASE, vorbereitet (Quick: 1.000 Ausführungen) | arrays | 1.758 ms | noch nicht | – | ≤ 1,00 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten (Quick: 100.000 Zeilen) | cursor | 603,2 ms | noch nicht | – | ≤ 1,00 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten (Quick: 100.000 Zeilen) | arrays | 603,2 ms | noch nicht | – | ≤ 1,30 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten (Quick: 100.000 Zeilen) | objects | 603,2 ms | noch nicht | – | – | nur Doku |
| B4 100.000 Zeilen x 50 Spalten (Quick: 10.000 Zeilen) | cursor | 160,8 ms | noch nicht | – | ≤ 1,00 | – |
| B4 100.000 Zeilen x 50 Spalten (Quick: 10.000 Zeilen) | arrays | 160,8 ms | noch nicht | – | ≤ 1,30 | – |
| B5 100.000 Zeilen einfügen (Batch-API) (Quick: 10.000 Zeilen) | batch | 232,9 ms | noch nicht | – | ≤ 1,00 | – |
| B6w BLOB 100 MiB schreiben (Quick: 10 MiB) | stream | 433,9 ms | noch nicht | – | ≤ 1,00 | – |
| B6r BLOB 100 MiB lesen (Quick: 10 MiB) | stream | 314,2 ms | noch nicht | – | ≤ 1,00 | – |
| B7 1.000 kleine Queries parallel über Pool (Größe 10) (Quick: 200 Queries) | arrays | 109,0 ms | noch nicht | – | ≤ 1,00 | – |
| B8 B3 mit Wire Encryption (Arc4) (Quick: 100.000 Zeilen) | cursor | 633,6 ms | noch nicht | – | ≤ 1,00 | – |

<details><summary>Alle Clients mit p95, Speicher und Prüfsummen</summary>

| Szenario | Client | Modus | Median | p95 | Verhältnis zu .NET | Spitzen-RSS | Prüfsumme | Hinweise |
|---|---|---|---:|---:|---:|---:|:---:|---|
| B1 | .NET FirebirdClient 10.3.4.0 | connect | 227,6 ms | 231,1 ms | – | 57 MB | Referenz |  |
| B1 | node-firebird 2.25.0 | connect | 276,3 ms | 300,5 ms | ×1,21 | 80 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B1 | node-firebird-driver-native 3.7.1 | connect | 265,3 ms | 270,1 ms | ×1,17 | 74 MB | ✅ |  |
| B2 | .NET FirebirdClient 10.3.4.0 | arrays | 1.758 ms | 1.895 ms | – | 51 MB | Referenz |  |
| B2 | node-firebird 2.25.0 | arrays | 908,5 ms | 928,8 ms | ×0,52 | 82 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B2 | node-firebird-driver-native 3.7.1 | arrays | 625,5 ms | 661,1 ms | ×0,36 | 76 MB | ✅ |  |
| B3 | .NET FirebirdClient 10.3.4.0 | cursor | 603,2 ms | 646,5 ms | – | 70 MB | Referenz |  |
| B3 | node-firebird 2.25.0 | cursor | 535,7 ms | 547,5 ms | ×0,89 | 85 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | arrays | 552,7 ms | 584,0 ms | ×0,92 | 242 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | objects | 611,4 ms | 621,5 ms | ×1,01 | 260 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird-driver-native 3.7.1 | cursor | 2.133 ms | 2.294 ms | ×3,54 | 240 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | arrays | 2.121 ms | 2.171 ms | ×3,52 | 245 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | objects | 2.177 ms | 2.346 ms | ×3,61 | 248 MB | ✅ |  |
| B4 | .NET FirebirdClient 10.3.4.0 | cursor | 160,8 ms | 164,4 ms | – | 72 MB | Referenz |  |
| B4 | node-firebird 2.25.0 | cursor | 170,4 ms | 407,7 ms | ×1,06 | 95 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird 2.25.0 | arrays | 179,1 ms | 427,5 ms | ×1,11 | 191 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird-driver-native 3.7.1 | cursor | 345,9 ms | 386,2 ms | ×2,15 | 209 MB | ✅ |  |
| B4 | node-firebird-driver-native 3.7.1 | arrays | 393,5 ms | 658,4 ms | ×2,45 | 209 MB | ✅ |  |
| B5 | .NET FirebirdClient 10.3.4.0 | batch | 232,9 ms | 328,8 ms | – | 103 MB | Referenz |  |
| B5 | node-firebird 2.25.0 | batch | 141,9 ms | 173,4 ms | ×0,61 | 116 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B5 | node-firebird-driver-native 3.7.1 | batch | – | – | – | – | – | nicht unterstützt: keine Batch-API im Treiber |
| B6w | .NET FirebirdClient 10.3.4.0 | stream | 433,9 ms | 466,0 ms | – | 102 MB | Referenz |  |
| B6w | node-firebird 2.25.0 | stream | 7.241 ms | 7.245 ms | ×16,69 | 97 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6w | node-firebird-driver-native 3.7.1 | stream | 7.276 ms | 7.286 ms | ×16,77 | 86 MB | ✅ |  |
| B6r | .NET FirebirdClient 10.3.4.0 | stream | 314,2 ms | 333,2 ms | – | 94 MB | Referenz |  |
| B6r | node-firebird 2.25.0 | stream | 123,4 ms | 140,6 ms | ×0,39 | 107 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6r | node-firebird-driver-native 3.7.1 | stream | 137,2 ms | 138,3 ms | ×0,44 | 86 MB | ✅ |  |
| B7 | .NET FirebirdClient 10.3.4.0 | arrays | 109,0 ms | 111,4 ms | – | 70 MB | Referenz |  |
| B7 | node-firebird 2.25.0 | arrays | 62,6 ms | 64,4 ms | ×0,57 | 85 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B7 | node-firebird-driver-native 3.7.1 | arrays | 1.610 ms | 1.803 ms | ×14,77 | 80 MB | ✅ | Pool im Adapter (Treiber hat keinen) |
| B8 | .NET FirebirdClient 10.3.4.0 | cursor | 633,6 ms | 665,8 ms | – | 70 MB | Referenz |  |
| B8 | node-firebird 2.25.0 | cursor | 533,2 ms | 551,9 ms | ×0,84 | 84 MB | ✅ |  |
| B8 | node-firebird-driver-native 3.7.1 | cursor | 2.118 ms | 2.302 ms | ×3,34 | 244 MB | ✅ |  |

</details>

### Linux (WSL2): 11.12.2026 15:49, Commit `d8d30dc`, **Quick-Modus**

Linux 6.6.87.2-microsoft-standard-WSL2, AMD Ryzen 9 7950X 16-Core Processor (32 logische Kerne, 23 GB), Node v24.22.1, .NET SDK 10.0.401 (FirebirdClient mit PacketSize 32767); Server firebirdsql/firebird:5.0.4 (4 CPUs, 4 GB, Forced Writes aus, Datenbank durch Halteverbindung offen). TCP-Verbindungsaufbau zum Server: Median 0,30 ms. Rohdaten: [`20261211-1549-d8d30dc-wsl2-quick.json`](bench/results/20261211-1549-d8d30dc-wsl2-quick.json)

| Szenario | Modus | .NET | fastfirebird | Verhältnis | Ziel | Ziel erreicht? |
|---|---|---:|---:|---:|---:|:---:|
| B1 Verbindung aufbauen + trennen (ohne Pool) (Quick: 20 Verbindungen) | connect | 167,7 ms | noch nicht | – | ≤ 1,00 | – |
| B2 SELECT 1 FROM RDB$DATABASE, vorbereitet (Quick: 1.000 Ausführungen) | arrays | 753,8 ms | noch nicht | – | ≤ 1,00 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten (Quick: 100.000 Zeilen) | cursor | 322,2 ms | noch nicht | – | ≤ 1,00 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten (Quick: 100.000 Zeilen) | arrays | 322,2 ms | noch nicht | – | ≤ 1,30 | – |
| B3 1 Mio. Zeilen x 10 gemischte Spalten (Quick: 100.000 Zeilen) | objects | 322,2 ms | noch nicht | – | – | nur Doku |
| B4 100.000 Zeilen x 50 Spalten (Quick: 10.000 Zeilen) | cursor | 113,8 ms | noch nicht | – | ≤ 1,00 | – |
| B4 100.000 Zeilen x 50 Spalten (Quick: 10.000 Zeilen) | arrays | 113,8 ms | noch nicht | – | ≤ 1,30 | – |
| B5 100.000 Zeilen einfügen (Batch-API) (Quick: 10.000 Zeilen) | batch | 955,5 ms | noch nicht | – | ≤ 1,00 | – |
| B6w BLOB 100 MiB schreiben (Quick: 10 MiB) | stream | 294,3 ms | noch nicht | – | ≤ 1,00 | – |
| B6r BLOB 100 MiB lesen (Quick: 10 MiB) | stream | 151,9 ms | noch nicht | – | ≤ 1,00 | – |
| B7 1.000 kleine Queries parallel über Pool (Größe 10) (Quick: 200 Queries) | arrays | 80,3 ms | noch nicht | – | ≤ 1,00 | – |
| B8 B3 mit Wire Encryption (Arc4) (Quick: 100.000 Zeilen) | cursor | 404,3 ms | noch nicht | – | ≤ 1,00 | – |

<details><summary>Alle Clients mit p95, Speicher und Prüfsummen</summary>

| Szenario | Client | Modus | Median | p95 | Verhältnis zu .NET | Spitzen-RSS | Prüfsumme | Hinweise |
|---|---|---|---:|---:|---:|---:|:---:|---|
| B1 | .NET FirebirdClient 10.3.4.0 | connect | 167,7 ms | 179,7 ms | – | 76 MB | Referenz |  |
| B1 | node-firebird 2.25.0 | connect | 240,4 ms | 245,1 ms | ×1,43 | 91 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B1 | node-firebird-driver-native 3.7.1 | connect | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B2 | .NET FirebirdClient 10.3.4.0 | arrays | 753,8 ms | 767,6 ms | – | 72 MB | Referenz |  |
| B2 | node-firebird 2.25.0 | arrays | 681,6 ms | 690,4 ms | ×0,90 | 92 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B2 | node-firebird-driver-native 3.7.1 | arrays | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B3 | .NET FirebirdClient 10.3.4.0 | cursor | 322,2 ms | 332,0 ms | – | 91 MB | Referenz |  |
| B3 | node-firebird 2.25.0 | cursor | 419,1 ms | 424,3 ms | ×1,30 | 105 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | arrays | 403,2 ms | 410,7 ms | ×1,25 | 272 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | objects | 419,9 ms | 429,0 ms | ×1,30 | 269 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird-driver-native 3.7.1 | cursor | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B3 | node-firebird-driver-native 3.7.1 | arrays | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B3 | node-firebird-driver-native 3.7.1 | objects | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B4 | .NET FirebirdClient 10.3.4.0 | cursor | 113,8 ms | 116,2 ms | – | 95 MB | Referenz |  |
| B4 | node-firebird 2.25.0 | cursor | 120,2 ms | 126,2 ms | ×1,06 | 112 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird 2.25.0 | arrays | 131,9 ms | 137,0 ms | ×1,16 | 234 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird-driver-native 3.7.1 | cursor | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B4 | node-firebird-driver-native 3.7.1 | arrays | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B5 | .NET FirebirdClient 10.3.4.0 | batch | 955,5 ms | 1.011 ms | – | 123 MB | Referenz |  |
| B5 | node-firebird 2.25.0 | batch | 127,3 ms | 135,9 ms | ×0,13 | 131 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B5 | node-firebird-driver-native 3.7.1 | batch | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B6w | .NET FirebirdClient 10.3.4.0 | stream | 294,3 ms | 308,1 ms | – | 124 MB | Referenz |  |
| B6w | node-firebird 2.25.0 | stream | 244,5 ms | 257,7 ms | ×0,83 | 113 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6w | node-firebird-driver-native 3.7.1 | stream | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B6r | .NET FirebirdClient 10.3.4.0 | stream | 151,9 ms | 154,2 ms | – | 113 MB | Referenz |  |
| B6r | node-firebird 2.25.0 | stream | 81,8 ms | 85,3 ms | ×0,54 | 127 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6r | node-firebird-driver-native 3.7.1 | stream | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B7 | .NET FirebirdClient 10.3.4.0 | arrays | 80,3 ms | 81,4 ms | – | 84 MB | Referenz |  |
| B7 | node-firebird 2.25.0 | arrays | 49,8 ms | 55,1 ms | ×0,62 | 93 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B7 | node-firebird-driver-native 3.7.1 | arrays | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |
| B8 | .NET FirebirdClient 10.3.4.0 | cursor | 404,3 ms | 413,4 ms | – | 91 MB | Referenz |  |
| B8 | node-firebird 2.25.0 | cursor | 405,1 ms | 408,0 ms | ×1,00 | 104 MB | ✅ |  |
| B8 | node-firebird-driver-native 3.7.1 | cursor | – | – | – | – | – | nicht unterstützt: natives Addon nicht ladbar (Could not locate the bindings file. Tried:) |

</details>

## Verlauf

_Noch keine vollen Läufe._

<!-- AUTO:END -->

## Notizen

_Analysen, Profile und Ursachen für verfehlte Ziele hier eintragen (bleibt beim Neuerzeugen erhalten)._
