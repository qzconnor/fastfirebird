# Beispiele

[English](README.en.md)

Lauffähig gegen einen eigenen Server, z. B. den Testserver aus `docker-compose.yml`:

```sh
FB_HOST=localhost FB_PORT=3055 FB_DATABASE=/var/lib/firebird/data/test.fdb ISC_USER=SYSDBA ISC_PASSWORD=masterkey \
  node examples/01-abfragen.ts
```

In Git Bash unter Windows zusätzlich `MSYS2_ENV_CONV_EXCL=FB_DATABASE` setzen, sonst wird der Datenbankpfad in einen
Windows-Pfad umgeschrieben. In eigenen Projekten heißt der Import `fastfirebird` statt `../src/index.ts`.

| Datei | Inhalt |
|---|---|
| `01-abfragen.ts` | Verbinden, Parameter, Transaktionen, Wertdarstellung |
| `02-cursor.ts` | Große Ergebnisse mit Cursor, RowReader und Spaltenmodus |
| `03-blobs.ts` | BLOBs als Datenstrom lesen und schreiben |
| `04-batch.ts` | Viele Zeilen über die Batch-API, Fehler je Zeile |
| `05-pool.ts` | Verbindungspool, Abbruch und Zeitgrenzen |
