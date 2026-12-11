// Eine Verbindung zum Server: op_connect, Anmeldung, Attach/Create, Detach/Drop.
// Ablauf wie fbclient (src/remote/inet.cpp: INET_analyze; src/remote/client/interface.cpp: init,
// authFillParametersBlock, authReceiveResponse; src/remote/remote.cpp: ClntAuthBlock), aber eigene Umsetzung.

import { hostname, userInfo } from 'node:os';
import { type ClientAuthPlugin, type Credentials, createAuthPlugin, isSupportedPlugin } from '../auth/plugins.ts';
import { FirebirdError, isError, ProtocolError } from '../errors.ts';
import { ConnectUserId, type Dpb } from './clumplets.ts';
import { protocolOffers, readConnectReply, writeConnect } from './ops/connect.ts';
import { readAuthReply, writeAttach, writeContAuth, writeInfoDatabase, writeRelease } from './ops/database.ts';
import { type Response, readResponse } from './ops/response.ts';
import {
  CNCT_client_crypt,
  CNCT_host,
  CNCT_login,
  CNCT_plugin_list,
  CNCT_plugin_name,
  CNCT_user,
  CNCT_user_verification,
  isc_dpb_auth_plugin_list,
  isc_dpb_auth_plugin_name,
  isc_dpb_specific_auth_data,
  Op,
  PROTOCOL_VERSION13,
  PROTOCOL_VERSION14,
  PROTOCOL_VERSION15,
  PROTOCOL_VERSION16,
  PROTOCOL_VERSION17,
  PROTOCOL_VERSION18,
  PTYPE_MASK,
  WireCrypt,
} from './protocol.ts';
import { WireSocket } from './socket.ts';
import { XdrWriter } from './xdr-writer.ts';

/**
 * Angebotene Protokollversionen. 19 (op_inline_blob) folgt mit den BLOBs in M5: ab 19 schickt der Server
 * BLOB-Inhalte unaufgefordert mit (server.cpp), das muss der Client dann verstehen.
 */
const OFFERED_VERSIONS = [
  PROTOCOL_VERSION13,
  PROTOCOL_VERSION14,
  PROTOCOL_VERSION15,
  PROTOCOL_VERSION16,
  PROTOCOL_VERSION17,
  PROTOCOL_VERSION18,
];

const EMPTY = Buffer.alloc(0);

export interface WireConnectOptions {
  host: string;
  port: number;
  /** Datenbankpfad oder Alias auf dem Server. */
  database: string;
  /** Benutzername wie angegeben (CNCT_login, isc_dpb_user_name). */
  user: string;
  credentials: Credentials;
  /** Auth-Plugins in gewünschter Reihenfolge. */
  plugins: readonly string[];
  connectTimeout?: number;
}

let identity: { osUser: string; host: string } | undefined;

/** Name des Betriebssystem-Benutzers und Rechners für den Server (MON$ATTACHMENTS), wie inet.cpp kleingeschrieben. */
function clientIdentity(): { osUser: string; host: string } {
  if (identity) return identity;
  let osUser = '';
  try {
    osUser = userInfo().username;
  } catch {
    // ohne Benutzerkonto (z. B. Container mit fremder UID)
  }
  identity = { osUser: osUser.toLowerCase(), host: hostname().toLowerCase() };
  return identity;
}

export class WireConnection {
  /** Protokollversion ohne FB_PROTOCOL_FLAG, z. B. 18. */
  readonly protocolVersion: number;
  /** Vom Server gewählter Pakettyp (ptype_*). */
  readonly packetType: number;
  /** Plugin, mit dem die Anmeldung läuft bzw. lief. */
  get authPlugin(): string {
    return this.plugin.name;
  }
  /** Datenbank-Handle nach Attach/Create. */
  database = -1;

  private readonly writer = new XdrWriter();
  private plugin: ClientAuthPlugin;
  private authComplete: boolean;
  /** Serverdaten für das aktuelle Plugin, die mit dem Attach beantwortet werden (op_accept_data). */
  private pendingData: Buffer | undefined;
  /** Pluginliste nur beim ersten Mal mitschicken (ClntAuthBlock::firstTime). */
  private firstTime = true;

  private readonly socket: WireSocket;
  private readonly options: WireConnectOptions;

  private constructor(
    socket: WireSocket,
    options: WireConnectOptions,
    state: { version: number; type: number; plugin: ClientAuthPlugin; authComplete: boolean; pendingData?: Buffer },
  ) {
    this.socket = socket;
    this.options = options;
    this.protocolVersion = state.version & 0x7fff;
    this.packetType = state.type & PTYPE_MASK;
    this.plugin = state.plugin;
    this.authComplete = state.authComplete;
    this.pendingData = state.pendingData;
  }

  /** TCP-Verbindung aufbauen und op_connect aushandeln (noch ohne Datenbank). */
  static async open(options: WireConnectOptions): Promise<WireConnection> {
    const plugins = options.plugins.filter(isSupportedPlugin);
    if (plugins.length === 0) throw new Error(`Keines der Auth-Plugins wird unterstützt: ${options.plugins.join(', ')}`);
    const connecting = WireSocket.connect({ host: options.host, port: options.port, connectTimeout: options.connectTimeout });
    // Erste Plugin-Daten (Srp: A = g^a, ~0,5 ms CPU) berechnen, während der TCP-Aufbau läuft.
    let plugin: ClientAuthPlugin;
    let first: { data: Buffer };
    try {
      plugin = createAuthPlugin(plugins[0], options.credentials);
      first = plugin.authenticate(EMPTY);
    } catch (e) {
      connecting.then(
        (s) => s.close(),
        () => {},
      );
      throw e;
    }
    const socket = await connecting;
    try {
      const { osUser, host } = clientIdentity();
      const userId = new ConnectUserId()
        .string(CNCT_login, options.user)
        .string(CNCT_plugin_name, plugin.name)
        .string(CNCT_plugin_list, plugins.join(', '))
        .specificData(first.data)
        .int(CNCT_client_crypt, WireCrypt.disabled)
        .string(CNCT_user, osUser)
        .string(CNCT_host, host)
        .flag(CNCT_user_verification);
      const w = new XdrWriter(512);
      writeConnect(w, options.database, userId.toBuffer(), protocolOffers(OFFERED_VERSIONS));
      socket.send(w.finish());

      const reply = await socket.receive(readConnectReply);
      if (reply.op === Op.reject) throw new ProtocolError('Der Server lehnt die Verbindung ab (keine gemeinsame Protokollversion)');
      if (reply.op === Op.response) throw new FirebirdError(reply.response.status);
      if ((reply.version & 0x7fff) < 13)
        throw new ProtocolError(`Server wählt Protokollversion ${reply.version & 0x7fff}, nötig ist mindestens 13`);

      let pendingData: Buffer | undefined;
      if (reply.op === Op.accept) {
        // Keine Plugin-Daten vom Server: Anmeldung beginnt im DPB von vorn (inet.cpp: resetClnt).
        plugin = createAuthPlugin(plugin.name, options.credentials);
      } else if (reply.plugin && reply.plugin !== plugin.name) {
        // Server nutzt ein anderes Plugin der Liste; es beginnt im DPB von vorn.
        if (!plugins.includes(reply.plugin))
          throw new ProtocolError(`Server verlangt das Auth-Plugin ${reply.plugin}, angeboten waren ${plugins.join(', ')}`);
        plugin = createAuthPlugin(reply.plugin, options.credentials);
      } else if (reply.data.length) {
        pendingData = reply.data;
      }

      const conn = new WireConnection(
        socket,
        { ...options, plugins },
        {
          version: reply.version,
          type: reply.type,
          plugin,
          authComplete: reply.op !== Op.accept && reply.authenticated,
          pendingData,
        },
      );
      if (reply.op === Op.condAccept) {
        // Nur mit Leitungsverschlüsselung (Server: ConnectAuth); hier vollständig, auch wenn M1 sie nicht anfordert.
        await conn.continueAuth(conn.plugin.authenticate(reply.data).data);
        conn.pendingData = undefined;
      }
      return conn;
    } catch (e) {
      socket.close();
      throw e;
    }
  }

  /**
   * op_attach oder op_create. Ist die Anmeldung noch offen, gehen die Plugin-Daten im DPB mit
   * (interface.cpp: authFillParametersBlock); weitere Runden laufen über op_cont_auth.
   */
  async attach(op: typeof Op.attach | typeof Op.create, dpb: Dpb): Promise<void> {
    if (!this.authComplete) {
      const result = this.plugin.authenticate(this.pendingData ?? EMPTY);
      this.pendingData = undefined;
      dpb.string(isc_dpb_auth_plugin_name, this.plugin.name);
      if (this.firstTime) {
        dpb.string(isc_dpb_auth_plugin_list, this.options.plugins.join(', '));
        this.firstTime = false;
      }
      dpb.bytes(isc_dpb_specific_auth_data, result.data);
    }
    this.send((w) => writeAttach(w, op, this.options.database, dpb.toBuffer()));
    const response = await this.authLoop();
    this.database = response.object;
  }

  /** Antworten der Anmeldung verarbeiten, bis op_response kommt (interface.cpp: authReceiveResponse). */
  private async authLoop(): Promise<Response> {
    for (;;) {
      const reply = await this.socket.receive(readAuthReply);
      if (reply.op === Op.response) {
        if (isError(reply.response.status)) throw new FirebirdError(reply.response.status);
        this.authComplete = true;
        return reply.response;
      }
      if (reply.name && reply.name !== this.plugin.name) {
        if (!this.options.plugins.includes(reply.name)) {
          throw new ProtocolError(`Server verlangt das Auth-Plugin ${reply.name}, angeboten waren ${this.options.plugins.join(', ')}`);
        }
        this.plugin = createAuthPlugin(reply.name, this.options.credentials);
      }
      this.sendContAuth(this.plugin.authenticate(reply.data).data);
    }
  }

  private sendContAuth(data: Buffer): void {
    const list = this.firstTime ? this.options.plugins.join(', ') : '';
    this.firstTime = false;
    this.send((w) => writeContAuth(w, { data, name: this.plugin.name, list }));
  }

  private async continueAuth(data: Buffer): Promise<void> {
    this.sendContAuth(data);
    await this.authLoop();
  }

  /** op_detach; danach op_disconnect und Verbindung schließen (interface.cpp: release_object, disconnect). */
  async detach(): Promise<void> {
    await this.release(Op.detach);
  }

  /** op_drop_database: löscht die angemeldete Datenbank und beendet die Verbindung. */
  async dropDatabase(): Promise<void> {
    await this.release(Op.dropDatabase);
  }

  private async release(op: typeof Op.detach | typeof Op.dropDatabase): Promise<void> {
    this.send((w) => writeRelease(w, op, this.database));
    const response = await this.socket.receive(readResponse);
    if (isError(response.status)) throw new FirebirdError(response.status);
    this.database = -1;
    this.disconnect();
  }

  /** op_disconnect senden und die TCP-Verbindung beenden. Keine Antwort. */
  disconnect(): void {
    if (this.socket.closed) return;
    const w = new XdrWriter(4).int32(Op.disconnect);
    this.socket.end(w.toBuffer());
  }

  /** Verbindung sofort schließen (z. B. nach Fehlern). */
  close(): void {
    this.socket.close();
  }

  get closed(): boolean {
    return this.socket.closed;
  }

  /** op_info_database: liefert den Antwortpuffer (Clumplets mit isc_info_end). */
  async infoDatabase(items: Uint8Array, bufferLength = 1024): Promise<Buffer> {
    this.send((w) => writeInfoDatabase(w, this.database, items, bufferLength));
    const response = await this.socket.receive(readResponse);
    if (isError(response.status)) throw new FirebirdError(response.status);
    return response.data;
  }

  private send(write: (w: XdrWriter) => void): void {
    write(this.writer.reset());
    // Kopie: Node kann den Puffer bis zum Senden halten, der Writer wird wiederverwendet.
    this.socket.send(this.writer.toBuffer());
  }
}
