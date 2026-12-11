# fastfirebird

Firebird-Client für Node.js, der das Wire-Protokoll direkt spricht (kein fbclient, keine nativen Addons).
Ziel, Regeln und Meilensteine: [HANDOVER.md](HANDOVER.md). Messergebnisse: [BENCHMARKS.md](BENCHMARKS.md).

Stand: Meilenstein M1. Der Treiber verbindet sich, meldet sich an (Srp256, Srp, Legacy_Auth), legt Datenbanken an und löscht sie. SQL folgt mit M2.

## Voraussetzungen

- Node 24 (Tests auch auf Node 22), .NET SDK 10, Docker Desktop (unter Windows mit WSL2-Backend)
- `npm ci`

## Verwendung (Stand M1)

```ts
import { connect, createDatabase, FirebirdError } from 'fastfirebird';

const db = await connect({ host: 'localhost', port: 3050, database: '/data/test.fdb', user: 'SYSDBA', password: 'masterkey' });
console.log(db.protocolVersion, db.authPlugin, await db.serverVersions());
await db.detach();

try {
  await connect({ database: '/data/test.fdb', user: 'SYSDBA', password: 'falsch' });
} catch (e) {
  if (e instanceof FirebirdError) console.log(e.gdscode, e.symbol, e.sqlState, e.message); // 335544472 login 28000 ...
}
```

## Tests

```sh
npm test                          # Unit- und Integrationstests; nicht erreichbare Testserver werden übersprungen
FFB_REQUIRE_SERVERS=1 npm test    # Integrationstests müssen laufen (Server vorher mit npm run db:up starten)
node scripts/gen-messages.ts      # src/errors/messages.ts aus den Firebird-Quellen neu erzeugen (siehe Dateikopf)
```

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
