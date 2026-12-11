// Client-Auth-Plugins mit gemeinsamer Schnittstelle (Vorbild: IClient::authenticate in fbclient).
//
// Ablauf je Plugin: Der erste Aufruf von `authenticate` liefert die Daten der ersten Nachricht (Srp: A,
// Legacy_Auth: Passwort-Hash). Folgeaufrufe verarbeiten Serverdaten (Srp: Salz und B -> Beweis M).

import { legacyAuthData } from './des-crypt.ts';
import { parseSrpServerData, SRP_PLUGINS, SrpClient } from './srp.ts';

export interface AuthResult {
  data: Buffer;
  /** true: das Plugin ist fertig (kein weiterer Aufruf nötig). */
  done: boolean;
}

export interface ClientAuthPlugin {
  readonly name: string;
  authenticate(serverData: Buffer): AuthResult;
  /** Sitzungsschlüssel für die Leitungsverschlüsselung, falls das Plugin einen erzeugt. */
  readonly sessionKey: Buffer | undefined;
}

export interface Credentials {
  /** Benutzername nach dpbItemUpper (login.ts). */
  login: string;
  password: string;
}

class SrpPlugin implements ClientAuthPlugin {
  private client: SrpClient | undefined;
  sessionKey: Buffer | undefined;

  readonly name: string;
  private readonly credentials: Credentials;

  constructor(name: string, credentials: Credentials) {
    this.name = name;
    this.credentials = credentials;
  }

  authenticate(serverData: Buffer): AuthResult {
    if (this.sessionKey) throw new Error(`${this.name}: Anmeldung bereits abgeschlossen`);
    if (!this.client) {
      this.client = new SrpClient();
      return { data: Buffer.from(this.client.publicKeyHex, 'latin1'), done: false };
    }
    const hash = SRP_PLUGINS[this.name];
    const { login, password } = this.credentials;
    const { proof, sessionKey } = this.client.proof(hash, login, password, parseSrpServerData(serverData));
    this.sessionKey = sessionKey;
    return { data: Buffer.from(proof, 'latin1'), done: true };
  }
}

class LegacyPlugin implements ClientAuthPlugin {
  readonly name = 'Legacy_Auth';
  readonly sessionKey = undefined;

  private readonly credentials: Credentials;

  constructor(credentials: Credentials) {
    this.credentials = credentials;
  }

  authenticate(): AuthResult {
    return { data: legacyAuthData(this.credentials.password), done: true };
  }
}

/** Unterstützte Plugins in der Standardreihenfolge (wie AuthClient in firebird.conf, ohne Win_Sspi). */
export const DEFAULT_AUTH_PLUGINS = ['Srp256', 'Srp', 'Legacy_Auth'] as const;

export function isSupportedPlugin(name: string): boolean {
  return name in SRP_PLUGINS || name === 'Legacy_Auth';
}

export function createAuthPlugin(name: string, credentials: Credentials): ClientAuthPlugin {
  if (name in SRP_PLUGINS) return new SrpPlugin(name, credentials);
  if (name === 'Legacy_Auth') return new LegacyPlugin(credentials);
  throw new Error(`Auth-Plugin ${name} wird nicht unterstützt`);
}
