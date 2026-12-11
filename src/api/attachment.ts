// Öffentliche API für Verbindungen (M1: verbinden, anlegen, trennen, löschen).

import { normalizeLogin } from '../auth/login.ts';
import { DEFAULT_AUTH_PLUGINS } from '../auth/plugins.ts';
import { Dpb } from '../wire/clumplets.ts';
import { WireConnection } from '../wire/connection.ts';
import { parseInfo, parseStringList } from '../wire/info.ts';
import {
  isc_dpb_client_version,
  isc_dpb_force_write,
  isc_dpb_lc_ctype,
  isc_dpb_page_size,
  isc_dpb_process_id,
  isc_dpb_process_name,
  isc_dpb_set_db_charset,
  isc_dpb_sql_dialect,
  isc_dpb_sql_role_name,
  isc_dpb_user_name,
  isc_dpb_utf8_filename,
  isc_info_end,
  isc_info_firebird_version,
  Op,
} from '../wire/protocol.ts';

export const VERSION = '0.0.0';

export interface ConnectOptions {
  /** Server; Standard "localhost". */
  host?: string;
  /** Port; Standard 3050. */
  port?: number;
  /** Datenbankpfad oder Alias auf dem Server. */
  database: string;
  /** Benutzer; Standard: Umgebungsvariable ISC_USER. */
  user?: string;
  /** Passwort; Standard: Umgebungsvariable ISC_PASSWORD. */
  password?: string;
  role?: string;
  /** Zeichensatz der Verbindung; Standard UTF8. */
  charset?: string;
  /** Auth-Plugins in gewünschter Reihenfolge; Standard Srp256, Srp, Legacy_Auth. */
  authPlugins?: readonly string[];
  /** Zeit für den TCP-Verbindungsaufbau in ms; Standard ohne Grenze. */
  connectTimeout?: number;
}

export interface CreateDatabaseOptions extends ConnectOptions {
  /** Seitengröße in Bytes (4096 ... 32768); Standard des Servers. */
  pageSize?: number;
  /** Standardzeichensatz der neuen Datenbank. */
  defaultCharset?: string;
  /** Forced Writes; Standard des Servers (an). */
  forcedWrites?: boolean;
}

const SQL_DIALECT = 3;

function credentialsOf(o: ConnectOptions) {
  const user = o.user ?? process.env.ISC_USER;
  const password = o.password ?? process.env.ISC_PASSWORD;
  if (!user) throw new TypeError('Benutzer fehlt (Option user oder Umgebungsvariable ISC_USER)');
  if (password === undefined) throw new TypeError('Passwort fehlt (Option password oder Umgebungsvariable ISC_PASSWORD)');
  return { user, credentials: { login: normalizeLogin(user), password } };
}

function baseDpb(o: ConnectOptions, user: string): Dpb {
  const dpb = new Dpb()
    .flag(isc_dpb_utf8_filename)
    .string(isc_dpb_user_name, user)
    .string(isc_dpb_lc_ctype, o.charset ?? 'UTF8')
    .int(isc_dpb_sql_dialect, SQL_DIALECT)
    .int(isc_dpb_process_id, process.pid)
    .string(isc_dpb_process_name, process.argv[1] ?? process.execPath)
    .string(isc_dpb_client_version, `fastfirebird ${VERSION}`);
  if (o.role) dpb.string(isc_dpb_sql_role_name, o.role);
  return dpb;
}

async function open(o: ConnectOptions, op: typeof Op.attach | typeof Op.create, extend?: (dpb: Dpb) => void): Promise<Attachment> {
  const { user, credentials } = credentialsOf(o);
  const wire = await WireConnection.open({
    host: o.host ?? 'localhost',
    port: o.port ?? 3050,
    database: o.database,
    user,
    credentials,
    plugins: o.authPlugins ?? DEFAULT_AUTH_PLUGINS,
    connectTimeout: o.connectTimeout,
  });
  try {
    const dpb = baseDpb(o, user);
    extend?.(dpb);
    await wire.attach(op, dpb);
    return new Attachment(wire);
  } catch (e) {
    wire.close();
    throw e;
  }
}

/** Mit einer bestehenden Datenbank verbinden. */
export function connect(options: ConnectOptions): Promise<Attachment> {
  return open(options, Op.attach);
}

/** Datenbank anlegen und mit ihr verbunden bleiben. */
export function createDatabase(options: CreateDatabaseOptions): Promise<Attachment> {
  return open(options, Op.create, (dpb) => {
    if (options.pageSize) dpb.int(isc_dpb_page_size, options.pageSize);
    if (options.defaultCharset) dpb.string(isc_dpb_set_db_charset, options.defaultCharset);
    if (options.forcedWrites !== undefined) dpb.int(isc_dpb_force_write, options.forcedWrites ? 1 : 0);
  });
}

export class Attachment {
  private readonly wire: WireConnection;

  /** @internal */
  constructor(wire: WireConnection) {
    this.wire = wire;
  }

  /** Ausgehandelte Protokollversion, z. B. 18. */
  get protocolVersion(): number {
    return this.wire.protocolVersion;
  }

  /** Auth-Plugin der Anmeldung, z. B. "Srp256". */
  get authPlugin(): string {
    return this.wire.authPlugin;
  }

  get closed(): boolean {
    return this.wire.closed;
  }

  /**
   * Informationsabfrage zur Datenbank (op_info_database) mit Kennungen aus inf_pub.h (isc_info_*, fb_info_*).
   * Liefert je Kennung die rohen Daten der Antwort.
   */
  async databaseInfo(items: readonly number[], bufferLength = 1024): Promise<Map<number, Buffer>> {
    return parseInfo(await this.wire.infoDatabase(Buffer.from([...items, isc_info_end]), bufferLength));
  }

  /** Versionstexte des Servers (isc_info_firebird_version), z. B. ["LI-V5.0.4.1812 Firebird 5.0", ...]. */
  async serverVersions(): Promise<string[]> {
    const data = (await this.databaseInfo([isc_info_firebird_version])).get(isc_info_firebird_version);
    return data ? parseStringList(data) : [];
  }

  /** Verbindung zur Datenbank trennen. */
  async detach(): Promise<void> {
    await this.wire.detach();
  }

  /** Angemeldete Datenbank löschen; die Verbindung endet damit. */
  async dropDatabase(): Promise<void> {
    await this.wire.dropDatabase();
  }
}
