# fastfirebird

Firebird-Client für Node.js, der das Wire-Protokoll direkt spricht (kein fbclient, keine nativen Addons).
Ziel, Regeln und Meilensteine: [HANDOVER.md](HANDOVER.md). Messergebnisse: [BENCHMARKS.md](BENCHMARKS.md).

Stand: Meilenstein M0 (Benchmark-Infrastruktur), der Treiber selbst existiert noch nicht.

## Voraussetzungen

- Node 24 (Tests auch auf Node 22), .NET SDK 10, Docker Desktop (unter Windows mit WSL2-Backend)
- `npm ci`

## Server

```sh
npm run db:up      # Firebird 3.0.14 / 4.0.7 / 5.0.4 auf Port 3053 / 3054 / 3055
npm run db:down
```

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
**committeten** Stand dieses Repos per git holt. Ohne `build-essential` in WSL fehlt dort der
Vergleichstreiber node-firebird-driver-native (natives Addon); er erscheint dann als n/a.

## Korrektheits-Oracle

```sh
npm run oracle:dotnet -- --server fb5 --out test/oracle/expected/fb5.json
```

Führt `test/oracle/queries.json` mit dem .NET-Treiber aus und schreibt die Normalform aus HANDOVER.md.
