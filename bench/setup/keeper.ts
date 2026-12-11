// Hält während eines Benchmark-Laufs eine Verbindung zur Benchmark-Datenbank offen.
//
// Ohne offene Verbindung öffnet Firebird die Datenbank bei jedem Verbindungsaufbau neu und schließt
// sie beim Trennen wieder: gemessen am 11.12.2026 etwa 50 ms zusätzlich je Verbindung in B1
// (64 ms statt 15 ms), dazu ein leerer Seitencache zu Beginn jedes Szenarios. Gemessen werden soll
// der Client, nicht das Öffnen der Datenbank; ein produktiver Server hat die Datenbank ebenfalls offen.
//
// Verwendet node-firebird (reines JS, Dev-Abhängigkeit), damit es auf jedem Host ohne Docker-Zugriff
// funktioniert. Die Verbindung ist untätig: keine Transaktion, keine Abfragen.

import { createRequire } from 'node:module';
import { server } from '../node/config.ts';

const require = createRequire(import.meta.url);

// biome-ignore lint/suspicious/noExplicitAny: node-firebird hat keine Typen
type Any = any;

/** Öffnet die Halteverbindung; das Ergebnis schließt sie wieder. */
export async function holdDatabaseOpen(): Promise<() => Promise<void>> {
  const Firebird = require('node-firebird');
  const options = {
    host: server.host,
    port: server.port,
    database: server.database,
    user: server.user,
    password: server.password,
  };
  const db: Any = await new Promise((resolve, reject) => {
    Firebird.attach(options, (err: Error | undefined, att: Any) => (err ? reject(err) : resolve(att)));
  });
  return () =>
    new Promise<void>((resolve) => {
      db.detach(() => resolve());
    });
}
