# Benchmarks

Ergebnisse von `npm run bench`. Methodik, Szenarien und Akzeptanzkriterien: [HANDOVER.md](HANDOVER.md), Abschnitte „Benchmarks“ und „Akzeptanzkriterien“.

Der Teil zwischen den AUTO-Markierungen wird vom Runner erzeugt. Zeiten sind Mediane über 5 Messdurchläufe nach 2 Aufwärmdurchläufen, „Verhältnis“ ist Median des Node-Clients geteilt durch den .NET-Median (kleiner ist besser).

<!-- AUTO:BEGIN -->

## Aktueller Stand

### Windows: 12.12.2026 17:01, Commit `f9b98c0`

Windows_NT 10.0.26300, AMD Ryzen 9 7950X 16-Core Processor (32 logische Kerne, 47 GB), Node v24.22.1, .NET SDK 10.0.401 (FirebirdClient mit PacketSize 32767); Server firebirdsql/firebird:5.0.4 (4 CPUs, 4 GB, Forced Writes aus, Datenbank durch Halteverbindung offen). TCP-Verbindungsaufbau zum Server: Median 0,70 ms. Rohdaten: [`20261212-1701-f9b98c0-windows.json`](bench/results/20261212-1701-f9b98c0-windows.json)

| Szenario | Modus | .NET | fastfirebird | Verhältnis | Ziel | Ziel erreicht? |
|---|---|---:|---:|---:|---:|:---:|
| B1 Verbindung aufbauen + trennen (ohne Pool) | connect | 934,9 ms | 799,0 ms | ×0,85 | ≤ 1,00 | ✅ |
| B2 SELECT 1 FROM RDB$DATABASE, vorbereitet | arrays | 14.454 ms | 3.903 ms | ×0,27 | ≤ 1,00 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | cursor | 5.009 ms | 1.826 ms | ×0,36 | ≤ 1,00 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | arrays | 5.009 ms | 1.934 ms | ×0,39 | ≤ 1,30 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | objects | 5.009 ms | 1.987 ms | ×0,40 | – | nur Doku |
| B4 100.000 Zeilen x 50 Spalten | cursor | 1.545 ms | 618,1 ms | ×0,40 | ≤ 1,00 | ✅ |
| B4 100.000 Zeilen x 50 Spalten | arrays | 1.545 ms | 701,1 ms | ×0,45 | ≤ 1,30 | ✅ |
| B5 100.000 Zeilen einfügen (Batch-API) | batch | 2.145 ms | 1.580 ms | ×0,74 | ≤ 1,00 | ✅ |
| B6w BLOB 100 MiB schreiben | stream | 3.567 ms | 1.659 ms | ×0,47 | ≤ 1,00 | ✅ |
| B6r BLOB 100 MiB lesen | stream | 2.427 ms | 266,3 ms | ×0,11 | ≤ 1,00 | ✅ |
| B7 1.000 kleine Queries parallel über Pool (Größe 10) | arrays | 462,8 ms | 206,0 ms | ×0,45 | ≤ 1,00 | ✅ |
| B8 B3 mit Wire Encryption (Arc4) | cursor | 5.130 ms | 2.134 ms | ×0,42 | ≤ 1,00 | ✅ |
| B8c B8 mit ChaCha64 (nur Node, zur Information; .NET-Wert von B8 mit Arc4) | cursor | 5.130 ms | 2.050 ms | ×0,40 | – | nur Doku |

<details><summary>Alle Clients mit p95, Speicher und Prüfsummen</summary>

| Szenario | Client | Modus | Median | p95 | Verhältnis zu .NET | Spitzen-RSS | Prüfsumme | Hinweise |
|---|---|---|---:|---:|---:|---:|:---:|---|
| B1 | .NET FirebirdClient 10.3.4.0 | connect | 934,9 ms | 962,9 ms | – | 75 MB | Referenz |  |
| B1 | fastfirebird 0.0.0 | connect | 799,0 ms | 823,7 ms | ×0,85 | 90 MB | ✅ |  |
| B1 | node-firebird 2.25.0 | connect | 1.177 ms | 1.207 ms | ×1,26 | 95 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B1 | node-firebird-driver-native 3.7.1 | connect | 1.185 ms | 1.186 ms | ×1,27 | 80 MB | ✅ |  |
| B2 | .NET FirebirdClient 10.3.4.0 | arrays | 14.454 ms | 14.519 ms | – | 69 MB | Referenz |  |
| B2 | fastfirebird 0.0.0 | arrays | 3.903 ms | 3.931 ms | ×0,27 | 89 MB | ✅ |  |
| B2 | node-firebird 2.25.0 | arrays | 7.673 ms | 7.725 ms | ×0,53 | 88 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B2 | node-firebird-driver-native 3.7.1 | arrays | 4.780 ms | 4.822 ms | ×0,33 | 85 MB | ✅ |  |
| B3 | .NET FirebirdClient 10.3.4.0 | cursor | 5.009 ms | 5.036 ms | – | 74 MB | Referenz |  |
| B3 | fastfirebird 0.0.0 | cursor | 1.826 ms | 1.833 ms | ×0,36 | 94 MB | ✅ |  |
| B3 | fastfirebird 0.0.0 | arrays | 1.934 ms | 1.956 ms | ×0,39 | 692 MB | ✅ |  |
| B3 | fastfirebird 0.0.0 | objects | 1.987 ms | 2.010 ms | ×0,40 | 664 MB | ✅ |  |
| B3 | node-firebird 2.25.0 | cursor | 4.185 ms | 4.279 ms | ×0,84 | 98 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 8,2 % langsamer als zuvor (3.868 ms) |
| B3 | node-firebird 2.25.0 | arrays | 4.417 ms | 4.506 ms | ×0,88 | 681 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 10,1 % langsamer als zuvor (4.012 ms) |
| B3 | node-firebird 2.25.0 | objects | 4.663 ms | 4.744 ms | ×0,93 | 675 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 9,1 % langsamer als zuvor (4.274 ms) |
| B3 | node-firebird-driver-native 3.7.1 | cursor | 15.941 ms | 16.023 ms | ×3,18 | 675 MB | ✅ | ⚠ 13,5 % langsamer als zuvor (14.051 ms) |
| B3 | node-firebird-driver-native 3.7.1 | arrays | 16.013 ms | 16.128 ms | ×3,20 | 693 MB | ✅ | ⚠ 18,6 % langsamer als zuvor (13.503 ms) |
| B3 | node-firebird-driver-native 3.7.1 | objects | 16.844 ms | 17.048 ms | ×3,36 | 870 MB | ✅ | ⚠ 15,6 % langsamer als zuvor (14.569 ms) |
| B4 | .NET FirebirdClient 10.3.4.0 | cursor | 1.545 ms | 1.621 ms | – | 74 MB | Referenz |  |
| B4 | fastfirebird 0.0.0 | cursor | 618,1 ms | 642,6 ms | ×0,40 | 95 MB | ✅ |  |
| B4 | fastfirebird 0.0.0 | arrays | 701,1 ms | 735,6 ms | ×0,45 | 408 MB | ✅ | ⚠ 7,3 % langsamer als zuvor (653,1 ms) |
| B4 | node-firebird 2.25.0 | cursor | 1.403 ms | 1.741 ms | ×0,91 | 112 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 47,4 % langsamer als zuvor (951,6 ms) |
| B4 | node-firebird 2.25.0 | arrays | 1.447 ms | 1.806 ms | ×0,94 | 414 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 12,5 % langsamer als zuvor (1.287 ms) |
| B4 | node-firebird-driver-native 3.7.1 | cursor | 3.821 ms | 4.074 ms | ×2,47 | 406 MB | ✅ | ⚠ 8,3 % langsamer als zuvor (3.529 ms) |
| B4 | node-firebird-driver-native 3.7.1 | arrays | 4.108 ms | 4.371 ms | ×2,66 | 410 MB | ✅ | ⚠ 42,6 % langsamer als zuvor (2.881 ms) |
| B5 | .NET FirebirdClient 10.3.4.0 | batch | 2.145 ms | 2.153 ms | – | 212 MB | Referenz |  |
| B5 | fastfirebird 0.0.0 | batch | 1.580 ms | 1.615 ms | ×0,74 | 275 MB | ✅ |  |
| B5 | node-firebird 2.25.0 | batch | 1.351 ms | 1.436 ms | ×0,63 | 255 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 5,5 % langsamer als zuvor (1.281 ms) |
| B5 | node-firebird-driver-native 3.7.1 | batch | – | – | – | – | – | nicht unterstützt: keine Batch-API im Treiber |
| B6w | .NET FirebirdClient 10.3.4.0 | stream | 3.567 ms | 3.641 ms | – | 468 MB | Referenz |  |
| B6w | fastfirebird 0.0.0 | stream | 1.659 ms | 1.673 ms | ×0,47 | 218 MB | ✅ |  |
| B6w | node-firebird 2.25.0 | stream | 72.066 ms | 72.121 ms | ×20,20 | 211 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6w | node-firebird-driver-native 3.7.1 | stream | 72.092 ms | 72.189 ms | ×20,21 | 180 MB | ✅ |  |
| B6r | .NET FirebirdClient 10.3.4.0 | stream | 2.427 ms | 2.578 ms | – | 464 MB | Referenz |  |
| B6r | fastfirebird 0.0.0 | stream | 266,3 ms | 319,3 ms | ×0,11 | 231 MB | ✅ | ⚠ 8,5 % langsamer als zuvor (245,5 ms) |
| B6r | node-firebird 2.25.0 | stream | 961,3 ms | 1.000 ms | ×0,40 | 238 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6r | node-firebird-driver-native 3.7.1 | stream | 820,3 ms | 829,2 ms | ×0,34 | 181 MB | ✅ |  |
| B7 | .NET FirebirdClient 10.3.4.0 | arrays | 462,8 ms | 465,4 ms | – | 87 MB | Referenz |  |
| B7 | fastfirebird 0.0.0 | arrays | 206,0 ms | 213,5 ms | ×0,45 | 110 MB | ✅ |  |
| B7 | node-firebird 2.25.0 | arrays | 266,5 ms | 267,0 ms | ×0,58 | 105 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B7 | node-firebird-driver-native 3.7.1 | arrays | 8.242 ms | 8.609 ms | ×17,81 | 96 MB | ✅ | Pool im Adapter (Treiber hat keinen) |
| B8 | .NET FirebirdClient 10.3.4.0 | cursor | 5.130 ms | 5.176 ms | – | 74 MB | Referenz |  |
| B8 | fastfirebird 0.0.0 | cursor | 2.134 ms | 2.141 ms | ×0,42 | 94 MB | ✅ |  |
| B8 | node-firebird 2.25.0 | cursor | 4.132 ms | 4.176 ms | ×0,81 | 97 MB | ✅ |  |
| B8 | node-firebird-driver-native 3.7.1 | cursor | 14.495 ms | 15.552 ms | ×2,83 | 675 MB | ✅ |  |
| B8c | fastfirebird 0.0.0 | cursor | 2.050 ms | 2.057 ms | ×0,40 | 95 MB | ✅ |  |

</details>

### Linux (WSL2): 12.12.2026 16:14, Commit `925f237`

Linux 6.6.87.2-microsoft-standard-WSL2, AMD Ryzen 9 7950X 16-Core Processor (32 logische Kerne, 23 GB), Node v24.22.1, .NET SDK 10.0.401 (FirebirdClient mit PacketSize 32767); Server firebirdsql/firebird:5.0.4 (4 CPUs, 4 GB, Forced Writes aus, Datenbank durch Halteverbindung offen). TCP-Verbindungsaufbau zum Server: Median 0,24 ms. Rohdaten: [`20261212-1614-925f237-wsl2.json`](bench/results/20261212-1614-925f237-wsl2.json)

| Szenario | Modus | .NET | fastfirebird | Verhältnis | Ziel | Ziel erreicht? |
|---|---|---:|---:|---:|---:|:---:|
| B1 Verbindung aufbauen + trennen (ohne Pool) | connect | 689,1 ms | 614,3 ms | ×0,89 | ≤ 1,00 | ✅ |
| B2 SELECT 1 FROM RDB$DATABASE, vorbereitet | arrays | 6.375 ms | 2.561 ms | ×0,40 | ≤ 1,00 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | cursor | 2.873 ms | 1.761 ms | ×0,61 | ≤ 1,00 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | arrays | 2.873 ms | 1.897 ms | ×0,66 | ≤ 1,30 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | objects | 2.873 ms | 1.942 ms | ×0,68 | – | nur Doku |
| B4 100.000 Zeilen x 50 Spalten | cursor | 1.010 ms | 604,5 ms | ×0,60 | ≤ 1,00 | ✅ |
| B4 100.000 Zeilen x 50 Spalten | arrays | 1.010 ms | 679,4 ms | ×0,67 | ≤ 1,30 | ✅ |
| B5 100.000 Zeilen einfügen (Batch-API) | batch | 9.368 ms | 1.542 ms | ×0,16 | ≤ 1,00 | ✅ |
| B6w BLOB 100 MiB schreiben | stream | 2.411 ms | 1.594 ms | ×0,66 | ≤ 1,00 | ✅ |
| B6r BLOB 100 MiB lesen | stream | 1.131 ms | 178,2 ms | ×0,16 | ≤ 1,00 | ✅ |
| B7 1.000 kleine Queries parallel über Pool (Größe 10) | arrays | 311,2 ms | 170,0 ms | ×0,55 | ≤ 1,00 | ✅ |
| B8 B3 mit Wire Encryption (Arc4) | cursor | 3.322 ms | 2.148 ms | ×0,65 | ≤ 1,00 | ✅ |
| B8c B8 mit ChaCha64 (nur Node, zur Information; .NET-Wert von B8 mit Arc4) | cursor | 3.322 ms | 2.064 ms | ×0,62 | – | nur Doku |

<details><summary>Alle Clients mit p95, Speicher und Prüfsummen</summary>

| Szenario | Client | Modus | Median | p95 | Verhältnis zu .NET | Spitzen-RSS | Prüfsumme | Hinweise |
|---|---|---|---:|---:|---:|---:|:---:|---|
| B1 | .NET FirebirdClient 10.3.4.0 | connect | 689,1 ms | 725,8 ms | – | 94 MB | Referenz | ⚠ 13,9 % langsamer als zuvor (604,9 ms) |
| B1 | fastfirebird 0.0.0 | connect | 614,3 ms | 636,3 ms | ×0,89 | 108 MB | ✅ | ⚠ 10,0 % langsamer als zuvor (558,6 ms) |
| B1 | node-firebird 2.25.0 | connect | 979,6 ms | 996,5 ms | ×1,42 | 101 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 9,5 % langsamer als zuvor (894,3 ms) |
| B1 | node-firebird-driver-native 3.7.1 | connect | 598,1 ms | 629,5 ms | ×0,87 | 90 MB | ✅ | ⚠ 9,4 % langsamer als zuvor (546,6 ms) |
| B2 | .NET FirebirdClient 10.3.4.0 | arrays | 6.375 ms | 6.459 ms | – | 90 MB | Referenz |  |
| B2 | fastfirebird 0.0.0 | arrays | 2.561 ms | 2.618 ms | ×0,40 | 105 MB | ✅ |  |
| B2 | node-firebird 2.25.0 | arrays | 5.056 ms | 5.094 ms | ×0,79 | 95 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B2 | node-firebird-driver-native 3.7.1 | arrays | 5.467 ms | 5.583 ms | ×0,86 | 96 MB | ✅ |  |
| B3 | .NET FirebirdClient 10.3.4.0 | cursor | 2.873 ms | 2.971 ms | – | 95 MB | Referenz |  |
| B3 | fastfirebird 0.0.0 | cursor | 1.761 ms | 1.787 ms | ×0,61 | 109 MB | ✅ |  |
| B3 | fastfirebird 0.0.0 | arrays | 1.897 ms | 1.919 ms | ×0,66 | 701 MB | ✅ |  |
| B3 | fastfirebird 0.0.0 | objects | 1.942 ms | 1.957 ms | ×0,68 | 677 MB | ✅ |  |
| B3 | node-firebird 2.25.0 | cursor | 3.047 ms | 3.105 ms | ×1,06 | 113 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | arrays | 3.257 ms | 3.279 ms | ×1,13 | 689 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | objects | 3.424 ms | 3.451 ms | ×1,19 | 691 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird-driver-native 3.7.1 | cursor | 63.423 ms | 67.356 ms | ×22,07 | 675 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | arrays | 65.988 ms | 67.354 ms | ×22,97 | 696 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | objects | 66.328 ms | 66.580 ms | ×23,09 | 880 MB | ✅ | ⚠ 7,0 % langsamer als zuvor (61.994 ms) |
| B4 | .NET FirebirdClient 10.3.4.0 | cursor | 1.010 ms | 1.108 ms | – | 95 MB | Referenz | ⚠ 8,2 % langsamer als zuvor (933,3 ms) |
| B4 | fastfirebird 0.0.0 | cursor | 604,5 ms | 616,2 ms | ×0,60 | 108 MB | ✅ |  |
| B4 | fastfirebird 0.0.0 | arrays | 679,4 ms | 693,9 ms | ×0,67 | 431 MB | ✅ |  |
| B4 | node-firebird 2.25.0 | cursor | 838,3 ms | 866,3 ms | ×0,83 | 116 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 10,8 % langsamer als zuvor (756,3 ms) |
| B4 | node-firebird 2.25.0 | arrays | 872,6 ms | 913,6 ms | ×0,86 | 428 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird-driver-native 3.7.1 | cursor | 5.868 ms | 5.947 ms | ×5,81 | 414 MB | ✅ |  |
| B4 | node-firebird-driver-native 3.7.1 | arrays | 5.982 ms | 6.033 ms | ×5,92 | 412 MB | ✅ | ⚠ 5,3 % langsamer als zuvor (5.681 ms) |
| B5 | .NET FirebirdClient 10.3.4.0 | batch | 9.368 ms | 9.397 ms | – | 233 MB | Referenz |  |
| B5 | fastfirebird 0.0.0 | batch | 1.542 ms | 1.552 ms | ×0,16 | 278 MB | ✅ |  |
| B5 | node-firebird 2.25.0 | batch | 1.058 ms | 1.075 ms | ×0,11 | 287 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B5 | node-firebird-driver-native 3.7.1 | batch | – | – | – | – | – | nicht unterstützt: keine Batch-API im Treiber |
| B6w | .NET FirebirdClient 10.3.4.0 | stream | 2.411 ms | 2.448 ms | – | 489 MB | Referenz |  |
| B6w | fastfirebird 0.0.0 | stream | 1.594 ms | 1.603 ms | ×0,66 | 233 MB | ✅ |  |
| B6w | node-firebird 2.25.0 | stream | 2.133 ms | 2.142 ms | ×0,88 | 248 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6w | node-firebird-driver-native 3.7.1 | stream | 1.965 ms | 1.972 ms | ×0,81 | 190 MB | ✅ |  |
| B6r | .NET FirebirdClient 10.3.4.0 | stream | 1.131 ms | 1.149 ms | – | 485 MB | Referenz |  |
| B6r | fastfirebird 0.0.0 | stream | 178,2 ms | 190,0 ms | ×0,16 | 245 MB | ✅ |  |
| B6r | node-firebird 2.25.0 | stream | 682,2 ms | 688,5 ms | ×0,60 | 247 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6r | node-firebird-driver-native 3.7.1 | stream | 602,0 ms | 631,2 ms | ×0,53 | 191 MB | ✅ |  |
| B7 | .NET FirebirdClient 10.3.4.0 | arrays | 311,2 ms | 314,3 ms | – | 95 MB | Referenz |  |
| B7 | fastfirebird 0.0.0 | arrays | 170,0 ms | 170,6 ms | ×0,55 | 125 MB | ✅ |  |
| B7 | node-firebird 2.25.0 | arrays | 203,2 ms | 207,9 ms | ×0,65 | 119 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B7 | node-firebird-driver-native 3.7.1 | arrays | 422,2 ms | 428,1 ms | ×1,36 | 117 MB | ✅ | Pool im Adapter (Treiber hat keinen) |
| B8 | .NET FirebirdClient 10.3.4.0 | cursor | 3.322 ms | 3.339 ms | – | 95 MB | Referenz |  |
| B8 | fastfirebird 0.0.0 | cursor | 2.148 ms | 2.158 ms | ×0,65 | 108 MB | ✅ |  |
| B8 | node-firebird 2.25.0 | cursor | 3.322 ms | 3.399 ms | ×1,00 | 111 MB | ✅ |  |
| B8 | node-firebird-driver-native 3.7.1 | cursor | 65.525 ms | 68.866 ms | ×19,73 | 677 MB | ✅ | ⚠ 5,2 % langsamer als zuvor (62.292 ms) |
| B8c | fastfirebird 0.0.0 | cursor | 2.064 ms | 2.082 ms | ×0,62 | 124 MB | ✅ |  |

</details>

## Verlauf

| Datum | Commit | Host | Datei |
|---|---|---|---|
| 12.12.2026 17:01 | `f9b98c0` | Windows | [20261212-1701-f9b98c0-windows.json](bench/results/20261212-1701-f9b98c0-windows.json) |
| 12.12.2026 16:14 | `925f237` | Linux (WSL2) | [20261212-1614-925f237-wsl2.json](bench/results/20261212-1614-925f237-wsl2.json) |
| 12.12.2026 15:35 | `925f237` | Windows | [20261212-1535-925f237-windows.json](bench/results/20261212-1535-925f237-windows.json) |
| 12.12.2026 04:52 | `83327a1` | Linux (WSL2) | [20261212-0452-83327a1-wsl2.json](bench/results/20261212-0452-83327a1-wsl2.json) |
| 12.12.2026 04:12 | `83327a1` | Windows | [20261212-0412-83327a1-windows.json](bench/results/20261212-0412-83327a1-windows.json) |
| 12.12.2026 03:18 | `ad58ff1` | Linux (WSL2) | [20261212-0318-ad58ff1-wsl2.json](bench/results/20261212-0318-ad58ff1-wsl2.json) |
| 12.12.2026 02:38 | `ad58ff1` | Windows | [20261212-0238-ad58ff1-windows.json](bench/results/20261212-0238-ad58ff1-windows.json) |
| 12.12.2026 01:39 | `a26209e` | Linux (WSL2) | [20261212-0139-a26209e-wsl2.json](bench/results/20261212-0139-a26209e-wsl2.json) |
| 12.12.2026 00:59 | `a26209e` | Windows | [20261212-0059-a26209e-windows.json](bench/results/20261212-0059-a26209e-windows.json) |
| 12.12.2026 00:12 | `33c0a3f` | Linux (WSL2) | [20261212-0012-33c0a3f-wsl2.json](bench/results/20261212-0012-33c0a3f-wsl2.json) |
| 11.12.2026 23:35 | `a054515` | Linux (WSL2) | [20261211-2335-a054515-wsl2.json](bench/results/20261211-2335-a054515-wsl2.json) |
| 11.12.2026 22:51 | `a054515` | Windows | [20261211-2251-a054515-windows.json](bench/results/20261211-2251-a054515-windows.json) |
| 11.12.2026 21:29 | `b664094` | Linux (WSL2) | [20261211-2129-b664094-wsl2.json](bench/results/20261211-2129-b664094-wsl2.json) |
| 11.12.2026 21:12 | `b664094` | Windows | [20261211-2112-b664094-windows.json](bench/results/20261211-2112-b664094-windows.json) |
| 11.12.2026 17:18 | `2800d8b` | Linux (WSL2) | [20261211-1718-2800d8b-wsl2.json](bench/results/20261211-1718-2800d8b-wsl2.json) |
| 11.12.2026 17:17 | `2800d8b` | Windows | [20261211-1717-2800d8b-windows.json](bench/results/20261211-1717-2800d8b-windows.json) |
| 11.12.2026 16:33 | `a876e15` | Linux (WSL2) | [20261211-1633-a876e15-wsl2.json](bench/results/20261211-1633-a876e15-wsl2.json) |
| 11.12.2026 15:52 | `a876e15` | Windows | [20261211-1552-a876e15-windows.json](bench/results/20261211-1552-a876e15-windows.json) |

<!-- AUTO:END -->

## Notizen

_Analysen, Profile und Ursachen für verfehlte Ziele (bleibt beim Neuerzeugen erhalten)._

### 14.12.2026: Batch in Paketen von 64 KiB (B5)

- **Befund:** node-firebird war bei B5 als einziger Treiber schneller als fastfirebird (Windows 1.351 gegen 1.580 ms, WSL2 1.058 gegen 1.542 ms). Gemessen mit CPU-Zeit je Lauf (eigener Prozess über `process.cpuUsage`, Firebird-Prozess über `/proc/<pid>/stat` im Container): fastfirebird 190 ms Client- und **1.310 ms Server-CPU**, node-firebird 640 ms Client- und 470 ms Server-CPU. Die Lücke lag also beim Server.
- **Ausgeschlossen:** Nachrichtenformat (VARCHAR mit beschriebener Länge 200 statt 82 Byte: unverändert; CHAR als CHAR in 40 Byte: Server-CPU 1.450 ms, schlechter), Transaktionsoptionen (beide mit Auto-Undo), Puffer des Servers (DsqlBatch legt den Puffer je Paket in einem Stück an).
- **Ursache:** Der Server dekodiert ein Paket, das noch nicht vollständig angekommen ist, beim Eintreffen weiterer Daten wieder von vorn (server.cpp: bei `op_partial` wird der Empfangszustand zurückgesetzt). fastfirebird schickte die 10.000 Zeilen eines Blocks in einem `op_batch_msg` (rund 1 MB), der Aufwand wuchs mit dem Quadrat der Paketgröße. node-firebird schickt 500 Zeilen je Paket.
- **Änderung** (Commit `29876e4`): `op_batch_msg` in Paketen von etwa 64 KiB (`BATCH_MSG_BYTES`), weiter alle in einem Schreibvorgang. Messreihe (Windows, Median aus 5): ein Paket 1.555 ms / Server-CPU 1.270 ms, 16 KiB 981 / 370, 32 KiB 1.058 / 380, 64 KiB 987 / 380, 128 KiB 967 / 370, 256 KiB 1.020 / 440.
- **Ergebnis** (`--only B5`, nicht im Verlauf oben): Windows **1.138 ms** gegen .NET 2.358 ms (×0,48) und node-firebird 1.503 ms; WSL2 **636 ms** gegen .NET 9.324 ms und node-firebird 1.017 ms. Spitzenspeicher 331 bzw. 335 MB (zuletzt 275 bzw. 278 MB, in früheren Läufen derselben Batch-Logik 269 bis 400 MB; der Wert schwankt mit dem Zeitpunkt der Speicherbereinigung).
- BLOB-Schreiben (`op_batch_segments`, 256 KiB je Paket) war schon in M5 vermessen: 64 KiB brachten dort nichts.

### M7, 12.12.2026: Tuning (Blockgröße je Fetch, Binden, Speicher)

- **Blockgröße je `op_fetch` wie fbclient** (so viele Zeilen, wie in 1 MiB passen, höchstens 1.000, mindestens 10; vorher fest 400): Windows B3 cursor 1.838 statt 3.174 ms (×0,37 statt ×0,69), B8 2.134 statt 2.893 ms, B8c 2.070 statt 4.302 ms. WSL2 praktisch unverändert (B3 cursor 1.761 statt 1.792 ms): Dort ist die Latenz zum Server klein (TCP-Aufbau 0,24 ms), die Roundtrips waren nie der Engpass.
- **Binden ohne Umweg über `bigint`** (und ohne `-0` als Array-Index): B5 Windows 1.530 statt 1.665 ms (×0,73), WSL2 1.542 statt 1.607 ms (×0,16). node-firebird bleibt bei B5 schneller (1.281 bzw. 1.058 ms); die Zeit liegt überwiegend beim Server.
- **Spitzen-RSS im Cursor-Modus** wieder ~90 MB (Windows) bzw. ~115 MB (WSL2) statt 177 bzw. 144 MB, seit der Bench-Adapter node-firebird nicht mehr mitlädt (siehe M6).
- **B1 unter Windows im Gesamtlauf ×1,01 (Ziel ≤ 1,00 knapp verfehlt), WSL2 ×0,89.** Erster Lauf nach einem Neustart des Rechners: B1 war für alle Treiber langsamer als im M6-Lauf (.NET +17 %, fastfirebird +39 %, node-firebird +23 %, native +15 %). Nachgemessen mit `bench/runner.ts --only B1`: der Stand von M6 (`a202a82`) und von M7 im Wechsel, je drei Läufe, 808 bis 862 ms gegen 809 bis 842 ms, also kein Unterschied im Code. .NET und fastfirebird direkt nacheinander in drei Runden: 947/879, 947/858 und 960/879 ms (×0,93, ×0,91, ×0,92). Im Gesamtlauf misst .NET B1 als erstes Szenario, fastfirebird erst nach allen .NET-Szenarien (rund 5 Minuten später, nach den Schreibszenarien B5 und B6w); unter diesen Bedingungen schwankt B1 offenbar stärker als der Abstand zu .NET. **Kontrolllauf** mit demselben Code (Commit `f9b98c0`, 17:01, oben unter „Aktueller Stand“): B1 935 gegen 799 ms (×0,85), alle Kriterien auf Windows erfüllt; mit dem WSL2-Lauf von `925f237` ist M7 auf beiden Hosts abgeschlossen.

### M6, 12.12.2026: Pool (B7)

- **B7 (1.000 Abfragen parallel über einen Pool der Größe 10):** Windows 203 gegen 452 ms (×0,45), WSL2 171 gegen 309 ms (×0,55). Je Abfrage eigene Transaktion (Start, Ausführen mit Fetch, Commit: drei Roundtrips, wie FbCommand ohne Transaktion), vorbereitete Anweisung aus dem Statement-Cache der Verbindung (`statementCache: 16`). Ein Bündeln der Roundtrips war nicht nötig.
- Alle Akzeptanzkriterien sind auf beiden Hosts erfüllt (Tabellen oben).
- **B3 cursor unter Windows weiter langsamer als in M4** (3.174 ms, M4: 2.264 ms; WSL2 1.792 ms wie in M4). Nachgemessen nach diesem Lauf: Der Cursor ist bei 400 Zeilen je `op_fetch` an die Roundtrips gebunden. Der Server antwortet auf jeden Fetch und wartet dann eine Latenz lang auf den nächsten; mit 800 bis 3.200 Zeilen je Fetch dauert dieselbe Abfrage im selben Zustand 1,8 s statt 3,4 bis 3,6 s (Client-CPU unverändert ~1 s). Die Schwankung zwischen den Läufen ist die Latenz zur Docker-VM, nicht der Treiber. Abhilfe in M7: Blockgröße wie fbclient (`remote.cpp`: `REMOTE_compute_batch_size`, höchstens 1.000 Zeilen und 1 MiB je Block).
- **Spitzen-RSS im Cursor-Modus seit M5 ~175 MB statt ~100 MB:** Ursache ist der Bench-Adapter, der seit M5 `swap32` aus `node-firebird.ts` importierte und damit das Paket node-firebird mitlud; V8 vergrößert dann die junge Generation. Ohne den Import wieder ~110 MB (gemessen mit `bench/node/run-one.ts`); die Hilfsfunktion liegt ab M7 in `bench/node/checksum.ts`. RSS bleibt in jedem Fall unabhängig von der Zeilenzahl.

### M5, 12.12.2026: BLOB-Streams, Batch-API, Abbruch und Zeitgrenzen (B5, B6)

- **B5 (Batch-API, 100.000 Zeilen in Blöcken zu 10.000):** Windows 1.677 ms gegen 2.015 ms (×0,83), WSL2 1.674 gegen 9.370 ms (×0,18). Je Block gehen `op_batch_create` (nur beim ersten), `op_batch_msg` und `op_batch_exec` in einem Schreibvorgang; die Zeit liegt zu ~75 % beim Server. node-firebird (ebenfalls Batch-API) ist mit 1.357 bzw. 1.081 ms schneller; Client-CPU je Lauf bei uns 0,3 bis 0,55 s. Ein Versuch, Text im beschriebenen Format zu schicken (CHAR(10) UTF8 als 40 Byte, VARCHAR in voller Länge), machte den Server langsamer (1.690 statt 1.530 ms) und wurde verworfen. Der Schnellweg beim Binden folgt in M7.
- **B6w (100 MiB schreiben):** Windows 1.612 gegen 3.458 ms (×0,47), WSL2 1.631 gegen 2.471 ms (×0,66). `op_batch_segments` mit 256 KiB je Paket und höchstens 2 MiB unbestätigt; Paketgröße und Fenster ändern wenig (Messreihe im Kopf von `src/wire/blob.ts`), der Server begrenzt.
- **B6r (100 MiB lesen):** Windows 299 gegen 2.307 ms (×0,13), WSL2 186 gegen 1.136 ms (×0,16). Bis zu 8 `op_get_segment` unterwegs; ohne Vorausabruf 734 ms (Windows).
- **B3 langsamer als im M4-Lauf** (Windows cursor +28 %, WSL2 alle Modi +10 bis 15 %), B4 und B8 unverändert. Ein A/B-Vergleich derselben Abfrage gegen den Stand von M4 (`a26209e`), M5 (`ad58ff1`) und den Arbeitsstand, abwechselnd je 5 Durchläufe, ergab keinen Unterschied: alle 3,3 bis 3,8 s Wandzeit bei 0,7 bis 1,4 s Client-CPU, also eine Schwankung des Servers bzw. der Docker-VM (vermutlich der Seitencache nach den großen BLOB-Szenarien). Das Ziel bleibt deutlich erfüllt (Windows ×0,63, WSL2 ×0,68).
- **Hinweis zum Windows-Lauf:** Er trägt Commit `ad58ff1`, die Node-Seite lief aber schon mit den damals noch nicht committeten Änderungen von M6 (Pool, Liste offener Transaktionen); daher enthält er bereits B7 für fastfirebird (202 ms gegen 459 ms, ×0,44). Der WSL2-Lauf holt den Commit selbst und misst `ad58ff1` genau. Der vollständige M6-Lauf misst B7 auf beiden Hosts.
- **Abbruch:** `op_cancel` ohne Antwort, sofort als eigener Schreibvorgang; gemessen an FB 4 verpufft ein Abbruch zwischen zwei Fetches, deshalb beendet ein `AbortSignal` den Cursor zusätzlich im Client. Zeitgrenzen über `op_execute` (ab Protokoll 16). Kein Szenario.

### M4, 12.12.2026: Leitungsverschlüsselung und Kompression (B8)

- **B8 (Arc4, wie .NET):** Windows 3.066 ms gegen 4.979 ms (×0,62), WSL2 2.177 gegen 3.320 ms (×0,66). Beide Seiten laufen nachweislich mit Arc4 (`RDB$GET_CONTEXT('SYSTEM', 'WIRE_CRYPT_PLUGIN')`, Spalte Hinweise). Arc4 ist eine eigene Umsetzung (Node 24 bietet RC4 nicht mehr an), Zustand als `Uint8Array`: ~640 MiB/s auf diesem Rechner (`Int32Array`: ~615 MiB/s). Der Aufschlag gegenüber B3 cursor (Windows +0,8 s, WSL2 +0,35 s) liegt überwiegend beim Server; die Client-CPU steigt beim Lesen von 1 Mio. Zeilen um ~0,3 bis 0,6 s.
- **B8c (ChaCha64, nur Node):** WSL2 2.100 ms, so schnell wie Arc4. Unter Windows 4.394 ms (B8: 3.066 ms); eine Nachmessung derselben Abfrage (1 Mio. Zeilen, je 3 Durchläufe) ergab dort für beide Plugins ~3,8 bis 4,5 s Wandzeit bei 0,7 bis 0,8 s Client-CPU (unverschlüsselt 2,7 s / 0,4 s). Der Unterschied im Lauf ist also Schwankung des Servers bzw. der Docker-VM, nicht der Client. `chacha20` aus `node:crypto` schafft ~1,9 GiB/s.
- **Standardkonfiguration:** `fb5-stock` (Port 3056) läuft mit unveränderter `firebird.conf` (`WireCrypt = Required`, `AuthServer = Srp256`); Verbinden ohne Optionen verschlüsselt dort mit ChaCha64. Die Benchmarks setzen für alle anderen Szenarien `wireCrypt: 'disabled'`, wie die Serverkonfiguration der Suite (`WireCrypt = Enabled`) es erlaubt.
- **Kompression:** umgesetzt und getestet, aber nicht gemessen (kein Szenario). Unter Firebird 3.0.14 bricht der Server bei gleichzeitigen komprimierten Verbindungen gelegentlich andere Verbindungen beim Aufbau ab, auch mit fbclient (Einzelheiten in HANDOVER.md).
- Alle übrigen Szenarien unverändert gegenüber M3 im Rahmen der Schwankung; in diesem Lauf war unter Windows das ganze System (auch .NET) 10 bis 15 % schneller als im M3-Lauf.

### M3, 11.12.2026: Codegen, Vorausabruf, Cursor- und Spaltenmodus (B2–B4)

**Ergebnis:** Alle Ziele für B2 bis B4 sind auf beiden Hosts erreicht, ebenso B1. Die Prüfsummen stimmen überall mit .NET überein. Gemessen wurde die komplette Suite (B1–B8, .NET und Node) auf beiden Hosts mit Commit `a054515`. Verhältnis zu .NET (Median, kleiner ist besser):

| Szenario | Modus | Windows | WSL2 | Ziel |
|---|---|---:|---:|---:|
| B1 | connect | ×0,89 | ×0,95 | ≤ 1,00 |
| B2 | arrays | ×0,26 | ×0,41 | ≤ 1,00 |
| B3 | cursor | ×0,39 | ×0,61 | ≤ 1,00 |
| B3 | arrays | ×0,38 | ×0,68 | ≤ 1,30 |
| B3 | objects | ×0,41 | ×0,70 | nur Doku |
| B4 | cursor | ×0,51 | ×0,53 | ≤ 1,00 |
| B4 | arrays | ×0,56 | ×0,68 | ≤ 1,30 |

- **B2:** `op_execute` und der erste `op_fetch` gehen in einem Schreibvorgang, also ein Roundtrip je Ausführung. Je Ausführung braucht fastfirebird jetzt 0,44 ms (Windows) bzw. 0,32 ms (WSL2), in M2 waren es 0,85 bzw. 0,55 ms. .NET braucht 1,69 bzw. 0,77 ms.
- **B3, B4 Decoder:** Der Zeilendecoder wird je Anweisung per `new Function` erzeugt, ohne Schleife über die Spalten. Lokale `Date`-Werte kommen über einen Cache des Zeitzonenabstands je Tag (vorher 13,6 % der CPU-Zeit in B3). Text wird über `utf8Slice`/`latin1Slice` gelesen. B3 arrays unter Windows: 2.730 → 2.118 ms.
- **B4 unter Windows (M2: ×1,43 ❌):** Die Vermutung aus M2 (Speicher bzw. GC) war falsch; die CPU-Zeit des Clients blieb gleich, er wartete. Der Server beendet einen Block bei B4 (~600 Byte je Zeile) schon nach ~210 von 400 Zeilen, weil er nach 16 Netzwerkpaketen abschließt (`remote.h`: `MAX_PACKETS_PER_BATCH`). In M2 kostete jeder dieser Blöcke einen vollen Roundtrip. Ein Vorausabruf, der erst bei Zeile 200 hinausging, also kurz vor diesem Ende, machte B4 sogar langsamer (1,9 s; ab Zeile 1–100: 0,63 s). Ein sehr früher Vorausabruf bremste dafür B3 (2,5 statt 2,07 s). Jetzt geht der nächste `op_fetch` hinaus, sobald der laufende Block die halbe Zeilenzahl **oder 32 KB** erreicht hat; das passt zu beiden (Messreihe im Kopf von `src/wire/fetch.ts`). B4 arrays unter Windows: 2.497 → 885 ms.
- **Cursor-Modus:** `Attachment.openReader` mit typisierten Gettern je Spalte, wie `FbDataReader` in bench/dotnet. Zeilen bleiben roh im Speicher, Werte werden erst beim Zugriff dekodiert. Zum Vergleich: `openCursor` mit einem Array je Zeile und `for await` war in Einzelmessungen etwa gleich schnell (B3 ~1,9–2,0 s, B4 ~0,65 s); wenn ohnehin alle Spalten gelesen werden, spart die Zeilenansicht keine Arbeit.
- **Spitzen-RSS B3 im Cursor-Modus:** 85 MB bei 100.000 Zeilen, 85 bis 147 MB bei 1 Mio. Zeilen je nach Lauf (dieser Lauf: 146 MB unter Windows, 107 MB unter WSL2). arrays hält alle Zeilen (750 MB). Der lebende Heap bleibt über 2 × 1 Mio. Zeilen bei ~12 MB (nach `gc()` alle 100.000 Zeilen); die Schwankung kommt von der Größe, auf die V8 den Heap wachsen lässt, nicht von gehaltenen Zeilen. Damit ist der Speicher unabhängig von der Zeilenzahl.
- **Blockgröße:** Standard 400 Zeilen. In B3 sind 800 bis 3.200 Zeilen je Block unter Windows 5 bis 10 % schneller (weniger `op_fetch`-Schreibvorgänge, je ~34 µs), B4 bleibt gleich. Eine Blockgröße nach gemessener Zeilengröße ist ein Kandidat für M7.
- **Statement-Cache:** vorhanden, aber standardmäßig aus (Existenzsperren, siehe HANDOVER.md) und in B2–B4 ohne Wirkung; B2 benutzt ohnehin eine vorbereitete Anweisung. Er ist für B7 (M6) gedacht.
- **Schwankung zwischen den Läufen:** Unter WSL2 waren in diesem Lauf alle Clients einschließlich .NET 12 bis 17 % langsamer als im M2-Lauf (z. B. .NET B3 3.191 → 3.583 ms). Die ⚠-Hinweise in der Tabelle kommen daher, die Verhältnisse bleiben vergleichbar. Unter Windows liegt der Spitzen-RSS aller Node-Clients um ~50 MB höher als im M2-Lauf, auch bei Treibern, die sich nicht geändert haben (node-firebird B1: 98 → 148 MB). Die Ursache ist nicht untersucht.
- **node-firebird-driver-native unter WSL2:** Das native Addon braucht `build-essential`, `libfbclient.so` aus dem Firebird-5-Paket zusätzlich `libtommath.so.1` vom System (`sudo apt install libtommath1`; der Adapter und `bench/setup/wsl.sh` melden, wenn sie fehlt). Mit beidem wurde die komplette Suite unter WSL2 mit Commit `33c0a3f` wiederholt (Treiber und Szenarien unverändert gegenüber `a054515`; Werte von fastfirebird und .NET im Rahmen des Rauschens, B4 cursor diesmal ×0,46). Der Treiber läuft dort, ist aber beim Lesen vieler Zeilen sehr langsam: B3 cursor 64,9 s (×17,9 zu .NET; unter Windows 19,9 s, ×3,5), B4 cursor 6,1 s (×4,7), B8 65,0 s. B1, B2 und die BLOB-Szenarien liegen im üblichen Bereich. Ursache nicht untersucht (der Treiber ist nur Vergleichswert).

### M2, 11.12.2026: SQL (B2–B4), Stand vor jeder Optimierung

**Ergebnis:** fastfirebird läuft in B2, B3 (arrays, objects) und B4 (arrays). Die Prüfsummen stimmen überall mit .NET überein. Verhältnis zu .NET (Median, kleiner ist besser):

| Szenario | Modus | Windows | WSL2 | Ziel |
|---|---|---:|---:|---:|
| B2 | arrays | ×0,51 | ×0,82 | ≤ 1,00 |
| B3 | arrays | ×0,47 | ×0,68 | ≤ 1,30 |
| B3 | objects | ×0,52 | ×0,75 | ≤ 1,30 |
| B4 | arrays | ×1,43 ❌ | ×0,66 | ≤ 1,30 |

- Der Treiber ist noch im Zustand von M2. Der Decoder interpretiert die Zeilen: eine Lesefunktion pro Spalte und eine Schleife über die Spalten. Prefetch und Statement-Cache fehlen. Jede Ausführung braucht zwei Server-Roundtrips (`op_execute`, dann `op_fetch`). Nur `DSQL_close` für den vorigen Cursor ist schon aufgeschoben und geht mit dem nächsten `op_execute` in einem Schreibvorgang. Cursor- und Spaltenmodus fehlen noch („noch nicht“ in den Tabellen). All das kommt in M3.
- B2 ist durch die Roundtrips bestimmt. Pro Ausführung braucht fastfirebird 0,85 ms (Windows) bzw. 0,55 ms (WSL2), .NET 1,66 ms bzw. 0,67 ms. In M3 sollen execute und fetch in einem Schreibvorgang gehen, also mit einem Roundtrip.
- B4 auf Windows streut stark: fastfirebird 2.460–3.394 ms, Aufwärmlauf 1.847 ms; node-firebird arrays 1.334–2.234 ms. .NET (Cursor, hält keine Zeilen) bleibt bei 1.686–1.785 ms, unter WSL2 sind alle Treiber stabil (fastfirebird 733–763 ms). **Vermutung, noch nicht geprüft:** Speicher bzw. GC unter Windows, weil der Arrays-Modus alle 5 Mio. Werte hält (RSS ~400 MB), nicht das Protokoll. Für M3: Lauf mit `--trace-gc` und Vergleich mit dem Cursor-Modus (Ziel dort ≤ 1,00), der keine Zeilen hält.
- Speicher: In B3 halten arrays/objects alle 1 Mio. Zeilen (RSS 676/861 MB unter Windows; .NET im Cursor-Modus 74 MB). Das ist für diese Modi erwartet; ein sparsamer Pfad kommt mit dem Cursor-Modus in M3.
- node-firebird-driver-native fehlt unter WSL2 weiterhin, weil das native Addon ohne C++-Compiler nicht gebaut wird (`sudo apt install build-essential`, siehe M0).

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
