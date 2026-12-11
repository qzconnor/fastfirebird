# Benchmarks

Ergebnisse von `npm run bench`. Methodik, Szenarien und Akzeptanzkriterien: [HANDOVER.md](HANDOVER.md), Abschnitte „Benchmarks“ und „Akzeptanzkriterien“.

Der Teil zwischen den AUTO-Markierungen wird vom Runner erzeugt. Zeiten sind Mediane über 5 Messdurchläufe nach 2 Aufwärmdurchläufen, „Verhältnis“ ist Median des Node-Clients geteilt durch den .NET-Median (kleiner ist besser).

<!-- AUTO:BEGIN -->

## Aktueller Stand

### Windows: 11.12.2026 22:51, Commit `c3cba01`

Windows_NT 10.0.26300, AMD Ryzen 9 7950X 16-Core Processor (32 logische Kerne, 47 GB), Node v24.22.1, .NET SDK 10.0.401 (FirebirdClient mit PacketSize 32767); Server firebirdsql/firebird:5.0.4 (4 CPUs, 4 GB, Forced Writes aus, Datenbank durch Halteverbindung offen). TCP-Verbindungsaufbau zum Server: Median 0,99 ms. Rohdaten: [`20261211-2251-c3cba01-windows.json`](bench/results/20261211-2251-c3cba01-windows.json)

| Szenario | Modus | .NET | fastfirebird | Verhältnis | Ziel | Ziel erreicht? |
|---|---|---:|---:|---:|---:|:---:|
| B1 Verbindung aufbauen + trennen (ohne Pool) | connect | 1.052 ms | 939,6 ms | ×0,89 | ≤ 1,00 | ✅ |
| B2 SELECT 1 FROM RDB$DATABASE, vorbereitet | arrays | 16.943 ms | 4.393 ms | ×0,26 | ≤ 1,00 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | cursor | 5.635 ms | 2.170 ms | ×0,39 | ≤ 1,00 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | arrays | 5.635 ms | 2.118 ms | ×0,38 | ≤ 1,30 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | objects | 5.635 ms | 2.287 ms | ×0,41 | – | nur Doku |
| B4 100.000 Zeilen x 50 Spalten | cursor | 1.581 ms | 805,2 ms | ×0,51 | ≤ 1,00 | ✅ |
| B4 100.000 Zeilen x 50 Spalten | arrays | 1.581 ms | 884,9 ms | ×0,56 | ≤ 1,30 | ✅ |
| B5 100.000 Zeilen einfügen (Batch-API) | batch | 2.186 ms | noch nicht | – | ≤ 1,00 | – |
| B6w BLOB 100 MiB schreiben | stream | 4.052 ms | noch nicht | – | ≤ 1,00 | – |
| B6r BLOB 100 MiB lesen | stream | 2.803 ms | noch nicht | – | ≤ 1,00 | – |
| B7 1.000 kleine Queries parallel über Pool (Größe 10) | arrays | 520,5 ms | noch nicht | – | ≤ 1,00 | – |
| B8 B3 mit Wire Encryption (Arc4) | cursor | 5.947 ms | noch nicht | – | ≤ 1,00 | – |

<details><summary>Alle Clients mit p95, Speicher und Prüfsummen</summary>

| Szenario | Client | Modus | Median | p95 | Verhältnis zu .NET | Spitzen-RSS | Prüfsumme | Hinweise |
|---|---|---|---:|---:|---:|---:|:---:|---|
| B1 | .NET FirebirdClient 10.3.4.0 | connect | 1.052 ms | 1.087 ms | – | 74 MB | Referenz |  |
| B1 | fastfirebird 0.0.0 | connect | 939,6 ms | 945,3 ms | ×0,89 | 142 MB | ✅ |  |
| B1 | node-firebird 2.25.0 | connect | 1.309 ms | 1.335 ms | ×1,24 | 148 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B1 | node-firebird-driver-native 3.7.1 | connect | 1.318 ms | 1.324 ms | ×1,25 | 133 MB | ✅ |  |
| B2 | .NET FirebirdClient 10.3.4.0 | arrays | 16.943 ms | 17.071 ms | – | 69 MB | Referenz |  |
| B2 | fastfirebird 0.0.0 | arrays | 4.393 ms | 4.438 ms | ×0,26 | 141 MB | ✅ |  |
| B2 | node-firebird 2.25.0 | arrays | 8.643 ms | 8.689 ms | ×0,51 | 141 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B2 | node-firebird-driver-native 3.7.1 | arrays | 5.581 ms | 5.644 ms | ×0,33 | 138 MB | ✅ |  |
| B3 | .NET FirebirdClient 10.3.4.0 | cursor | 5.635 ms | 5.766 ms | – | 75 MB | Referenz |  |
| B3 | fastfirebird 0.0.0 | cursor | 2.170 ms | 2.251 ms | ×0,39 | 146 MB | ✅ |  |
| B3 | fastfirebird 0.0.0 | arrays | 2.118 ms | 2.193 ms | ×0,38 | 750 MB | ✅ |  |
| B3 | fastfirebird 0.0.0 | objects | 2.287 ms | 2.352 ms | ×0,41 | 718 MB | ✅ |  |
| B3 | node-firebird 2.25.0 | cursor | 4.649 ms | 4.750 ms | ×0,83 | 151 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | arrays | 4.906 ms | 4.976 ms | ×0,87 | 730 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird 2.25.0 | objects | 5.150 ms | 5.193 ms | ×0,91 | 729 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B3 | node-firebird-driver-native 3.7.1 | cursor | 19.866 ms | 21.722 ms | ×3,53 | 728 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | arrays | 17.852 ms | 18.402 ms | ×3,17 | 746 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | objects | 20.899 ms | 21.559 ms | ×3,71 | 920 MB | ✅ | ⚠ 7,5 % langsamer als zuvor (19.446 ms) |
| B4 | .NET FirebirdClient 10.3.4.0 | cursor | 1.581 ms | 1.650 ms | – | 75 MB | Referenz |  |
| B4 | fastfirebird 0.0.0 | cursor | 805,2 ms | 833,0 ms | ×0,51 | 146 MB | ✅ |  |
| B4 | fastfirebird 0.0.0 | arrays | 884,9 ms | 924,8 ms | ×0,56 | 461 MB | ✅ |  |
| B4 | node-firebird 2.25.0 | cursor | 1.784 ms | 2.049 ms | ×1,13 | 154 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird 2.25.0 | arrays | 1.908 ms | 2.190 ms | ×1,21 | 462 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird-driver-native 3.7.1 | cursor | 3.732 ms | 4.701 ms | ×2,36 | 459 MB | ✅ |  |
| B4 | node-firebird-driver-native 3.7.1 | arrays | 3.388 ms | 3.848 ms | ×2,14 | 462 MB | ✅ |  |
| B5 | .NET FirebirdClient 10.3.4.0 | batch | 2.186 ms | 2.194 ms | – | 213 MB | Referenz |  |
| B5 | node-firebird 2.25.0 | batch | 1.452 ms | 1.597 ms | ×0,66 | 307 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B5 | node-firebird-driver-native 3.7.1 | batch | – | – | – | – | – | nicht unterstützt: keine Batch-API im Treiber |
| B6w | .NET FirebirdClient 10.3.4.0 | stream | 4.052 ms | 4.127 ms | – | 468 MB | Referenz |  |
| B6w | node-firebird 2.25.0 | stream | 72.359 ms | 72.486 ms | ×17,86 | 264 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6w | node-firebird-driver-native 3.7.1 | stream | 72.307 ms | 72.373 ms | ×17,84 | 233 MB | ✅ |  |
| B6r | .NET FirebirdClient 10.3.4.0 | stream | 2.803 ms | 2.880 ms | – | 465 MB | Referenz |  |
| B6r | node-firebird 2.25.0 | stream | 1.170 ms | 1.181 ms | ×0,42 | 291 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6r | node-firebird-driver-native 3.7.1 | stream | 1.037 ms | 1.086 ms | ×0,37 | 234 MB | ✅ |  |
| B7 | .NET FirebirdClient 10.3.4.0 | arrays | 520,5 ms | 522,9 ms | – | 87 MB | Referenz |  |
| B7 | node-firebird 2.25.0 | arrays | 320,4 ms | 330,7 ms | ×0,62 | 158 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B7 | node-firebird-driver-native 3.7.1 | arrays | 8.105 ms | 8.197 ms | ×15,57 | 162 MB | ✅ | Pool im Adapter (Treiber hat keinen) |
| B8 | .NET FirebirdClient 10.3.4.0 | cursor | 5.947 ms | 6.085 ms | – | 74 MB | Referenz |  |
| B8 | node-firebird 2.25.0 | cursor | 5.426 ms | 5.562 ms | ×0,91 | 150 MB | ✅ |  |
| B8 | node-firebird-driver-native 3.7.1 | cursor | 22.205 ms | 22.819 ms | ×3,73 | 725 MB | ✅ |  |

</details>

### Linux (WSL2): 12.12.2026 00:12, Commit `d6e1954`

Linux 6.6.87.2-microsoft-standard-WSL2, AMD Ryzen 9 7950X 16-Core Processor (32 logische Kerne, 23 GB), Node v24.22.1, .NET SDK 10.0.401 (FirebirdClient mit PacketSize 32767); Server firebirdsql/firebird:5.0.4 (4 CPUs, 4 GB, Forced Writes aus, Datenbank durch Halteverbindung offen). TCP-Verbindungsaufbau zum Server: Median 0,29 ms. Rohdaten: [`20261212-0012-d6e1954-wsl2.json`](bench/results/20261212-0012-d6e1954-wsl2.json)

| Szenario | Modus | .NET | fastfirebird | Verhältnis | Ziel | Ziel erreicht? |
|---|---|---:|---:|---:|---:|:---:|
| B1 Verbindung aufbauen + trennen (ohne Pool) | connect | 876,9 ms | 833,2 ms | ×0,95 | ≤ 1,00 | ✅ |
| B2 SELECT 1 FROM RDB$DATABASE, vorbereitet | arrays | 8.173 ms | 3.214 ms | ×0,39 | ≤ 1,00 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | cursor | 3.622 ms | 2.210 ms | ×0,61 | ≤ 1,00 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | arrays | 3.622 ms | 2.525 ms | ×0,70 | ≤ 1,30 | ✅ |
| B3 1 Mio. Zeilen x 10 gemischte Spalten | objects | 3.622 ms | 2.631 ms | ×0,73 | – | nur Doku |
| B4 100.000 Zeilen x 50 Spalten | cursor | 1.291 ms | 598,6 ms | ×0,46 | ≤ 1,00 | ✅ |
| B4 100.000 Zeilen x 50 Spalten | arrays | 1.291 ms | 674,5 ms | ×0,52 | ≤ 1,30 | ✅ |
| B5 100.000 Zeilen einfügen (Batch-API) | batch | 9.680 ms | noch nicht | – | ≤ 1,00 | – |
| B6w BLOB 100 MiB schreiben | stream | 3.063 ms | noch nicht | – | ≤ 1,00 | – |
| B6r BLOB 100 MiB lesen | stream | 1.398 ms | noch nicht | – | ≤ 1,00 | – |
| B7 1.000 kleine Queries parallel über Pool (Größe 10) | arrays | 374,9 ms | noch nicht | – | ≤ 1,00 | – |
| B8 B3 mit Wire Encryption (Arc4) | cursor | 4.135 ms | noch nicht | – | ≤ 1,00 | – |

<details><summary>Alle Clients mit p95, Speicher und Prüfsummen</summary>

| Szenario | Client | Modus | Median | p95 | Verhältnis zu .NET | Spitzen-RSS | Prüfsumme | Hinweise |
|---|---|---|---:|---:|---:|---:|:---:|---|
| B1 | .NET FirebirdClient 10.3.4.0 | connect | 876,9 ms | 898,6 ms | – | 96 MB | Referenz |  |
| B1 | fastfirebird 0.0.0 | connect | 833,2 ms | 851,8 ms | ×0,95 | 107 MB | ✅ |  |
| B1 | node-firebird 2.25.0 | connect | 1.180 ms | 1.229 ms | ×1,35 | 99 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B1 | node-firebird-driver-native 3.7.1 | connect | 813,7 ms | 897,7 ms | ×0,93 | 90 MB | ✅ |  |
| B2 | .NET FirebirdClient 10.3.4.0 | arrays | 8.173 ms | 8.254 ms | – | 90 MB | Referenz | ⚠ 6,0 % langsamer als zuvor (7.710 ms) |
| B2 | fastfirebird 0.0.0 | arrays | 3.214 ms | 3.362 ms | ×0,39 | 102 MB | ✅ |  |
| B2 | node-firebird 2.25.0 | arrays | 6.464 ms | 6.515 ms | ×0,79 | 93 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B2 | node-firebird-driver-native 3.7.1 | arrays | 6.928 ms | 6.968 ms | ×0,85 | 93 MB | ✅ |  |
| B3 | .NET FirebirdClient 10.3.4.0 | cursor | 3.622 ms | 3.629 ms | – | 94 MB | Referenz |  |
| B3 | fastfirebird 0.0.0 | cursor | 2.210 ms | 2.237 ms | ×0,61 | 106 MB | ✅ |  |
| B3 | fastfirebird 0.0.0 | arrays | 2.525 ms | 2.558 ms | ×0,70 | 704 MB | ✅ |  |
| B3 | fastfirebird 0.0.0 | objects | 2.631 ms | 2.634 ms | ×0,73 | 677 MB | ✅ |  |
| B3 | node-firebird 2.25.0 | cursor | 3.977 ms | 3.996 ms | ×1,10 | 109 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 7,1 % langsamer als zuvor (3.713 ms) |
| B3 | node-firebird 2.25.0 | arrays | 4.116 ms | 4.286 ms | ×1,14 | 688 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 11,7 % langsamer als zuvor (3.685 ms) |
| B3 | node-firebird 2.25.0 | objects | 4.378 ms | 4.514 ms | ×1,21 | 694 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt; ⚠ 13,6 % langsamer als zuvor (3.854 ms) |
| B3 | node-firebird-driver-native 3.7.1 | cursor | 64.886 ms | 67.049 ms | ×17,91 | 677 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | arrays | 65.437 ms | 68.181 ms | ×18,06 | 701 MB | ✅ |  |
| B3 | node-firebird-driver-native 3.7.1 | objects | 68.708 ms | 72.390 ms | ×18,97 | 878 MB | ✅ |  |
| B4 | .NET FirebirdClient 10.3.4.0 | cursor | 1.291 ms | 1.342 ms | – | 96 MB | Referenz |  |
| B4 | fastfirebird 0.0.0 | cursor | 598,6 ms | 610,2 ms | ×0,46 | 107 MB | ✅ |  |
| B4 | fastfirebird 0.0.0 | arrays | 674,5 ms | 676,1 ms | ×0,52 | 436 MB | ✅ |  |
| B4 | node-firebird 2.25.0 | cursor | 801,8 ms | 818,4 ms | ×0,62 | 113 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird 2.25.0 | arrays | 898,3 ms | 904,0 ms | ×0,70 | 428 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B4 | node-firebird-driver-native 3.7.1 | cursor | 6.111 ms | 6.346 ms | ×4,73 | 415 MB | ✅ |  |
| B4 | node-firebird-driver-native 3.7.1 | arrays | 6.006 ms | 6.161 ms | ×4,65 | 415 MB | ✅ |  |
| B5 | .NET FirebirdClient 10.3.4.0 | batch | 9.680 ms | 9.703 ms | – | 234 MB | Referenz |  |
| B5 | node-firebird 2.25.0 | batch | 1.080 ms | 1.092 ms | ×0,11 | 286 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B5 | node-firebird-driver-native 3.7.1 | batch | – | – | – | – | – | nicht unterstützt: keine Batch-API im Treiber |
| B6w | .NET FirebirdClient 10.3.4.0 | stream | 3.063 ms | 3.098 ms | – | 490 MB | Referenz |  |
| B6w | node-firebird 2.25.0 | stream | 2.142 ms | 2.166 ms | ×0,70 | 248 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6w | node-firebird-driver-native 3.7.1 | stream | 2.250 ms | 2.500 ms | ×0,73 | 193 MB | ✅ |  |
| B6r | .NET FirebirdClient 10.3.4.0 | stream | 1.398 ms | 1.411 ms | – | 489 MB | Referenz |  |
| B6r | node-firebird 2.25.0 | stream | 676,4 ms | 683,9 ms | ×0,48 | 250 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B6r | node-firebird-driver-native 3.7.1 | stream | 607,0 ms | 613,3 ms | ×0,43 | 191 MB | ✅ |  |
| B7 | .NET FirebirdClient 10.3.4.0 | arrays | 374,9 ms | 376,3 ms | – | 98 MB | Referenz |  |
| B7 | node-firebird 2.25.0 | arrays | 203,4 ms | 205,1 ms | ×0,54 | 118 MB | ✅ | Verbindung verschlüsselt (ChaCha64), erwartet unverschlüsselt |
| B7 | node-firebird-driver-native 3.7.1 | arrays | 423,5 ms | 425,7 ms | ×1,13 | 115 MB | ✅ | Pool im Adapter (Treiber hat keinen) |
| B8 | .NET FirebirdClient 10.3.4.0 | cursor | 4.135 ms | 4.396 ms | – | 94 MB | Referenz |  |
| B8 | node-firebird 2.25.0 | cursor | 3.331 ms | 3.334 ms | ×0,81 | 113 MB | ✅ |  |
| B8 | node-firebird-driver-native 3.7.1 | cursor | 65.005 ms | 65.104 ms | ×15,72 | 678 MB | ✅ |  |

</details>

## Verlauf

| Datum | Commit | Host | Datei |
|---|---|---|---|
| 12.12.2026 00:12 | `d6e1954` | Linux (WSL2) | [20261212-0012-d6e1954-wsl2.json](bench/results/20261212-0012-d6e1954-wsl2.json) |
| 11.12.2026 23:35 | `c3cba01` | Linux (WSL2) | [20261211-2335-c3cba01-wsl2.json](bench/results/20261211-2335-c3cba01-wsl2.json) |
| 11.12.2026 22:51 | `c3cba01` | Windows | [20261211-2251-c3cba01-windows.json](bench/results/20261211-2251-c3cba01-windows.json) |
| 11.12.2026 21:29 | `6dcdde9` | Linux (WSL2) | [20261211-2129-6dcdde9-wsl2.json](bench/results/20261211-2129-6dcdde9-wsl2.json) |
| 11.12.2026 21:12 | `6dcdde9` | Windows | [20261211-2112-6dcdde9-windows.json](bench/results/20261211-2112-6dcdde9-windows.json) |
| 11.12.2026 17:18 | `0efcbaf` | Linux (WSL2) | [20261211-1718-0efcbaf-wsl2.json](bench/results/20261211-1718-0efcbaf-wsl2.json) |
| 11.12.2026 17:17 | `0efcbaf` | Windows | [20261211-1717-0efcbaf-windows.json](bench/results/20261211-1717-0efcbaf-windows.json) |
| 11.12.2026 16:33 | `7e5901e` | Linux (WSL2) | [20261211-1633-7e5901e-wsl2.json](bench/results/20261211-1633-7e5901e-wsl2.json) |
| 11.12.2026 15:52 | `7e5901e` | Windows | [20261211-1552-7e5901e-windows.json](bench/results/20261211-1552-7e5901e-windows.json) |

<!-- AUTO:END -->

## Notizen

_Analysen, Profile und Ursachen für verfehlte Ziele (bleibt beim Neuerzeugen erhalten)._

### M3, 11.12.2026: Codegen, Vorausabruf, Cursor- und Spaltenmodus (B2–B4)

**Ergebnis:** Alle Ziele für B2 bis B4 sind auf beiden Hosts erreicht, ebenso B1. Die Prüfsummen stimmen überall mit .NET überein. Gemessen wurde die komplette Suite (B1–B8, .NET und Node) auf beiden Hosts mit Commit `c3cba01`. Verhältnis zu .NET (Median, kleiner ist besser):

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
- **node-firebird-driver-native unter WSL2:** Das native Addon braucht `build-essential`, `libfbclient.so` aus dem Firebird-5-Paket zusätzlich `libtommath.so.1` vom System (`sudo apt install libtommath1`; der Adapter und `bench/setup/wsl.sh` melden, wenn sie fehlt). Mit beidem wurde die komplette Suite unter WSL2 mit Commit `d6e1954` wiederholt (Treiber und Szenarien unverändert gegenüber `c3cba01`; Werte von fastfirebird und .NET im Rahmen des Rauschens, B4 cursor diesmal ×0,46). Der Treiber läuft dort, ist aber beim Lesen vieler Zeilen sehr langsam: B3 cursor 64,9 s (×17,9 zu .NET; unter Windows 19,9 s, ×3,5), B4 cursor 6,1 s (×4,7), B8 65,0 s. B1, B2 und die BLOB-Szenarien liegen im üblichen Bereich. Ursache nicht untersucht (der Treiber ist nur Vergleichswert).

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
