// Verbindungsdaten aus der Umgebung (siehe README.md); Benutzer und Passwort über ISC_USER/ISC_PASSWORD.
import type { ConnectOptions } from '../src/index.ts';

export const target: ConnectOptions = {
  host: process.env.FB_HOST ?? 'localhost',
  port: Number(process.env.FB_PORT ?? 3050),
  database: process.env.FB_DATABASE ?? 'employee',
};
