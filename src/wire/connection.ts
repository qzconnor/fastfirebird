// Eine Verbindung zum Server: op_connect, Anmeldung, Attach/Create, Detach/Drop.
// Ablauf wie fbclient (src/remote/inet.cpp: INET_analyze; src/remote/client/interface.cpp: init,
// authFillParametersBlock, authReceiveResponse; src/remote/remote.cpp: ClntAuthBlock), aber eigene Umsetzung.

import { hostname, userInfo } from 'node:os';
import { type ClientAuthPlugin, type Credentials, createAuthPlugin, isSupportedPlugin } from '../auth/plugins.ts';
import { chooseCrypt, DEFAULT_WIRE_CRYPT_PLUGINS, type ServerKey, SYMMETRIC_KEY } from '../crypt/cipher.ts';
import { FirebirdError, isError, ProtocolError } from '../errors.ts';
import { BLOB_PACKET_BYTES, SegmentReader, SegmentWriter } from './blob.ts';
import { ConnectUserId, type Dpb } from './clumplets.ts';
import type { RowFetcher } from './fetch.ts';
import {
  type BatchCompletion,
  readBatchExecReply,
  writeBatchCreate,
  writeBatchExec,
  writeBatchMessages,
  writeBatchRegblob,
  writeBatchRelease,
} from './ops/batch.ts';
import { protocolOffers, readConnectReply, writeConnect } from './ops/connect.ts';
import { readServerKeys, writeCrypt } from './ops/crypt.ts';
import { readAuthReply, writeAttach, writeContAuth, writeInfoDatabase, writeRelease } from './ops/database.ts';
import { type Response, readResponse } from './ops/response.ts';
import {
  Execute2Parser,
  type ExecuteRequest,
  writeBatchSegments,
  writeCreateBlob,
  writeExecute,
  writeFetch,
  writeFreeStatement,
  writeGetSegment,
  writeInfoSql,
  writeObjectOp,
  writeOpenBlob,
  writePrepare,
  writeStartTransaction,
} from './ops/statement.ts';
import {
  BATCH_MSG_BYTES,
  CNCT_client_crypt,
  CNCT_host,
  CNCT_login,
  CNCT_plugin_list,
  CNCT_plugin_name,
  CNCT_user,
  CNCT_user_verification,
  DSQL_drop,
  fb_cancel_raise,
  INVALID_OBJECT,
  isc_dpb_auth_plugin_list,
  isc_dpb_auth_plugin_name,
  isc_dpb_specific_auth_data,
  Op,
  PFLAG_COMPRESS,
  PROTOCOL_VERSION13,
  PROTOCOL_VERSION14,
  PROTOCOL_VERSION15,
  PROTOCOL_VERSION16,
  PROTOCOL_VERSION17,
  PROTOCOL_VERSION18,
  PTYPE_LAZY_SEND,
  PTYPE_MASK,
  WireCrypt,
} from './protocol.ts';
import { ConnectionError, type Parser, WireSocket } from './socket.ts';
import type { XdrReader } from './xdr-reader.ts';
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

/** Angeforderte Bytes je op_get_segment (Pufferlänge ist USHORT, server.cpp: get_segment). */
const BLOB_SEGMENT_REQUEST = 65535;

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
  /** Leitungsverschlüsselung (CNCT_client_crypt); Standard 'enabled' wie fbclient. */
  wireCrypt?: WireCryptMode;
  /** Plugins der Leitungsverschlüsselung in gewünschter Reihenfolge; Standard ChaCha64, ChaCha, Arc4. */
  wireCryptPlugins?: readonly string[];
  /** zlib-Kompression anbieten (pflag_compress); Standard false. */
  wireCompression?: boolean;
}

/**
 * Wunsch des Clients zur Leitungsverschlüsselung (firebird.conf: WireCrypt). Zusammen mit der Einstellung des
 * Servers ergibt sich (remote.cpp: wcCompatible): beide 'enabled' oder einer 'required' = verschlüsselt; einer
 * 'disabled' = unverschlüsselt; 'disabled' gegen 'required' = Verbindung abgelehnt.
 */
export type WireCryptMode = 'disabled' | 'enabled' | 'required';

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
  /** Plugin der Leitungsverschlüsselung, z. B. "ChaCha64"; undefined = unverschlüsselt. */
  get wireCryptPlugin(): string | undefined {
    return this.cryptPlugin;
  }
  /** Verbindung mit zlib-Kompression? */
  get wireCompression(): boolean {
    return this.socket.compressed;
  }

  private readonly writer = new XdrWriter();
  private plugin: ClientAuthPlugin;
  private authComplete: boolean;
  /** Serverdaten für das aktuelle Plugin, die mit dem Attach beantwortet werden (op_accept_data). */
  private pendingData: Buffer | undefined;
  /** Pluginliste nur beim ersten Mal mitschicken (ClntAuthBlock::firstTime). */
  private firstTime = true;
  /** Vom Server angebotene Schlüsseltypen und Plugins (rem_port::port_known_server_keys). */
  private readonly serverKeys: ServerKey[] = [];
  private cryptPlugin: string | undefined;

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
        .int(CNCT_client_crypt, WireCrypt[options.wireCrypt ?? 'enabled'])
        .string(CNCT_user, osUser)
        .string(CNCT_host, host)
        .flag(CNCT_user_verification);
      const w = new XdrWriter(512);
      writeConnect(w, options.database, userId.toBuffer(), protocolOffers(OFFERED_VERSIONS, options.wireCompression ?? false));
      socket.send(w.finish());

      const reply = await socket.receive(readConnectReply);
      if (reply.op === Op.reject) throw new ProtocolError('Der Server lehnt die Verbindung ab (keine gemeinsame Protokollversion)');
      if (reply.op === Op.response) throw new FirebirdError(reply.response.status);
      if ((reply.version & 0x7fff) < 13)
        throw new ProtocolError(`Server wählt Protokollversion ${reply.version & 0x7fff}, nötig ist mindestens 13`);
      // Ab hier komprimiert, falls der Server zustimmt (inet.cpp: INET_analyze; server.cpp: accept_connection).
      if (reply.type & PFLAG_COMPRESS) socket.startCompression();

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
      if (reply.op !== Op.accept) readServerKeys(reply.keys, conn.serverKeys);
      if (reply.op === Op.condAccept) {
        // Nur mit Leitungsverschlüsselung (server.cpp: ConnectAuth): Anmeldung vor dem Attach abschließen, dann
        // op_crypt (interface.cpp: secureAuthentication, authReceiveResponse).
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
    // 'required' sichert der Client selbst zu: kein Attach über eine unverschlüsselte Leitung (der Server lehnt ihn
    // dann ohnehin mit isc_miss_wirecrypt ab, server.cpp: attach_database).
    if (this.options.wireCrypt === 'required' && !this.cryptPlugin) {
      throw new ProtocolError(
        this.authComplete
          ? `Leitungsverschlüsselung verlangt, aber nicht zustande gekommen (Auth-Plugin ${this.plugin.name}, Verschlüsselung angeboten vom Server: ${this.describeServerKeys()})`
          : 'Leitungsverschlüsselung verlangt, der Server hat sie nicht vor dem Attach angeboten',
      );
    }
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
        // Schlüssel stehen dann in p_resp_data (REMOTE_check_response mit checkKeys).
        readServerKeys(reply.response.data, this.serverKeys);
        await this.startCrypt();
        return reply.response;
      }
      readServerKeys(reply.keys, this.serverKeys);
      if (reply.name && reply.name !== this.plugin.name) {
        if (!this.options.plugins.includes(reply.name)) {
          throw new ProtocolError(`Server verlangt das Auth-Plugin ${reply.name}, angeboten waren ${this.options.plugins.join(', ')}`);
        }
        this.plugin = createAuthPlugin(reply.name, this.options.credentials);
      }
      this.sendContAuth(this.plugin.authenticate(reply.data).data);
    }
  }

  /**
   * Verschlüsselung starten, sobald die Anmeldung einen Sitzungsschlüssel geliefert hat und der Server ein
   * passendes Plugin anbietet (remote.cpp: tryNewKey, tryKeyType): op_crypt geht unverschlüsselt hinaus, die
   * Antwort kommt schon verschlüsselt, danach wird auch gesendet verschlüsselt.
   */
  private async startCrypt(): Promise<void> {
    if (this.cryptPlugin || this.options.wireCrypt === 'disabled') return;
    const sessionKey = this.plugin.sessionKey;
    if (!sessionKey || this.serverKeys.length === 0) return;
    const choice = chooseCrypt(this.serverKeys, SYMMETRIC_KEY, sessionKey, this.options.wireCryptPlugins ?? DEFAULT_WIRE_CRYPT_PLUGINS);
    if (!choice) return;
    this.send((w) => writeCrypt(w, choice.plugin, choice.keyType));
    this.socket.startDecryption(choice.decrypt);
    let response: Response;
    try {
      response = await this.socket.receive(readResponse);
    } catch (e) {
      // Bei Fehlern trennt der Server ohne Antwort (server.cpp: start_crypt).
      if (e instanceof ConnectionError)
        throw new ConnectionError(`Server hat die Verschlüsselung mit ${choice.plugin} abgelehnt`, { cause: e });
      throw e;
    }
    if (isError(response.status)) throw new FirebirdError(response.status);
    this.socket.startEncryption(choice.encrypt);
    this.cryptPlugin = choice.plugin;
  }

  private describeServerKeys(): string {
    if (this.serverKeys.length === 0) return 'nichts';
    return this.serverKeys.map((k) => `${k.type}: ${k.plugins.join(' ')}`).join('; ');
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

  /**
   * op_cancel ohne Antwort (interface.cpp: Attachment::cancelOperation). Geht sofort hinaus, auch während auf eine
   * Antwort gewartet wird; der Server bearbeitet es asynchron, wenn es am Anfang eines Netzwerkpakets steht
   * (server.cpp: asyncReceive), sonst in der Reihe.
   */
  cancel(kind = fb_cancel_raise): void {
    if (this.socket.closed) return;
    const w = new XdrWriter(8).int32(Op.cancel).int32(kind);
    this.socket.send(w.toBuffer());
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

  // --- Transaktionen ---------------------------------------------------------------------------------------

  /** op_transaction mit TPB; liefert das Handle der Transaktion. */
  async startTransaction(tpb: Uint8Array): Promise<number> {
    this.send((w) => writeStartTransaction(w, this.database, tpb));
    return (await this.receiveOk()).object;
  }

  /** op_commit, op_rollback, op_commit_retaining oder op_rollback_retaining. */
  async transactionOp(op: number, transaction: number): Promise<void> {
    this.send((w) => writeObjectOp(w, op, transaction));
    await this.receiveOk();
  }

  // --- Anweisungen ------------------------------------------------------------------------------------------

  /**
   * op_allocate_statement und op_prepare_statement. Mit ptype_lazy_send gehen beide in einem Paket; die
   * Vorbereitung bezieht sich dann über INVALID_OBJECT auf die eben angelegte Anweisung (interface.cpp:
   * Attachment::prepare). Liefert Handle, Info-Antwort und STMT_*-Flags.
   */
  async prepare(
    transaction: number,
    sql: string,
    dialect: number,
    items: Uint8Array,
    bufferLength: number,
  ): Promise<{ statement: number; info: Buffer; flags: number }> {
    if (this.packetType === PTYPE_LAZY_SEND) {
      this.send((w) => {
        writeObjectOp(w, Op.allocateStatement, this.database);
        writePrepare(w, transaction, INVALID_OBJECT, dialect, sql, items, bufferLength);
      });
      const [allocated, prepared] = await this.receiveInOrder(2);
      if (isError(allocated.status)) throw new FirebirdError(allocated.status);
      if (isError(prepared.status)) {
        // Anweisung bleibt angelegt; freigeben, damit kein Handle verloren geht.
        await this.freeStatement(allocated.object, DSQL_drop).catch(() => {});
        throw new FirebirdError(prepared.status);
      }
      return { statement: allocated.object, info: prepared.data, flags: prepared.object };
    }
    this.send((w) => writeObjectOp(w, Op.allocateStatement, this.database));
    const statement = (await this.receiveOk()).object;
    this.send((w) => writePrepare(w, transaction, statement, dialect, sql, items, bufferLength));
    const prepared = await this.socket.receive(readResponse);
    if (isError(prepared.status)) {
      await this.freeStatement(statement, DSQL_drop).catch(() => {});
      throw new FirebirdError(prepared.status);
    }
    return { statement, info: prepared.data, flags: prepared.object };
  }

  /** op_info_sql. */
  async infoSql(statement: number, items: Uint8Array, bufferLength: number): Promise<Buffer> {
    this.send((w) => writeInfoSql(w, statement, items, bufferLength));
    return (await this.receiveOk()).data;
  }

  /**
   * op_free_statement (DSQL_close, DSQL_drop, DSQL_unprepare). Mit ptype_lazy_send hält der Server die Antwort
   * zurück und schickt sie erst vor der nächsten regulären Antwort (server.cpp: end_statement mit defer_flag,
   * send_response → send_partial). Dann wird nicht gewartet: Die Antwort wird gelesen, sobald sie kommt;
   * Fehler beim Freigeben gehen verloren wie bei fbclient (interface.cpp: defer_packet).
   */
  async freeStatement(statement: number, option: number): Promise<void> {
    this.send((w) => writeFreeStatement(w, statement, option));
    if (this.packetType === PTYPE_LAZY_SEND) {
      this.socket.receive(readResponse).catch(() => {});
      return;
    }
    await this.receiveOk();
  }

  /**
   * op_execute bzw. op_execute2 (mit `decodeRow` für die Ausgabezeile). `before` schreibt ein Paket, das im
   * selben Netzwerkpaket vorausgeht (z. B. das Schließen des vorigen Cursors), `after` eines, das folgt (z. B.
   * op_info_sql). Mit `fetch` geht der erste op_fetch im selben Netzwerkpaket mit (ein Roundtrip für execute und
   * die ersten Zeilen); schlägt execute fehl, beantwortet der Server ihn mit einem Fehler, den der Aufrufer
   * übergeht. Liefert alle Antworten ungeprüft; der Aufrufer entscheidet über Fehler.
   */
  async execute<T>(
    req: ExecuteRequest,
    extra: {
      before?: (w: XdrWriter) => void;
      after?: (w: XdrWriter) => void;
      decodeRow?: (r: XdrReader) => T;
      fetch?: { fetcher: RowFetcher<unknown>; outBlr: Uint8Array; count: number };
    } = {},
  ): Promise<{ before?: Response; row?: T; execute: Response; after?: Response }> {
    const { fetch } = extra;
    this.send((w) => {
      extra.before?.(w);
      writeExecute(w, this.protocolVersion, req);
      extra.after?.(w);
      if (fetch) writeFetch(w, req.statement, fetch.outBlr, fetch.count);
    });
    // Leser in Sendereihenfolge sofort anmelden (siehe receiveInOrder)
    const before = extra.before ? this.socket.receive(readResponse) : undefined;
    const execute =
      req.outBlr && extra.decodeRow ? this.socket.receive(new Execute2Parser(extra.decodeRow).parse) : this.socket.receive(readResponse);
    const after = extra.after ? this.socket.receive(readResponse) : undefined;
    if (fetch) fetch.fetcher.watch(this.socket.receive(fetch.fetcher.firstBatch()));
    const [b, e, a] = await Promise.all([before, execute, after]);
    return 'row' in e ? { before: b, row: e.row, execute: e.response, after: a } : { before: b, execute: e, after: a };
  }

  /** op_fetch senden und den Leser sofort anmelden (FetchChannel für RowFetcher). */
  sendFetch(statement: number, outBlr: Uint8Array, count: number, parse: Parser<void>): Promise<void> {
    this.send((w) => writeFetch(w, statement, outBlr, count));
    return this.socket.receive(parse);
  }

  // --- Batch (Protokoll ≥ 16) -------------------------------------------------------------------------------

  /**
   * Ein Teil eines Batches: beim ersten Teil op_batch_create und op_batch_regblob (BLOBs: vorhandene ID, ID im
   * Batch), dann die Nachrichten 0 … count-1 als op_batch_msg in Paketen von etwa BATCH_MSG_BYTES und
   * op_batch_exec, alles in einem Schreibvorgang. Fehler von create, regblob und msg werden geworfen; das Ergebnis
   * von op_batch_exec (op_batch_cs oder op_response) geht ungeprüft zurück.
   */
  async batchExecute(
    statement: number,
    transaction: number,
    create: { blr: Uint8Array; messageLength: number; pb: Uint8Array; blobs: Array<[bigint, bigint]> } | undefined,
    count: number,
    writeMessage: (w: XdrWriter, index: number) => void,
  ): Promise<BatchCompletion | Response> {
    let before = 0;
    this.send((w) => {
      if (create) {
        writeBatchCreate(w, statement, create.blr, create.messageLength, create.pb);
        for (const [existing, id] of create.blobs) writeBatchRegblob(w, statement, existing, id);
        before += 1 + create.blobs.length;
      }
      before += writeBatchMessages(w, statement, count, writeMessage, BATCH_MSG_BYTES);
      writeBatchExec(w, statement, transaction);
    });
    const preceding = this.receiveInOrder(before);
    const exec = this.socket.receive(readBatchExecReply);
    const [responses, reply] = await Promise.all([preceding, exec]);
    for (const r of responses) if (isError(r.status)) throw new FirebirdError(r.status);
    return reply;
  }

  /** op_batch_rls; mit ptype_lazy_send ohne Warten (Antwort zurückgestellt wie bei op_free_statement). */
  async batchRelease(statement: number): Promise<void> {
    this.send((w) => writeBatchRelease(w, statement));
    if (this.packetType === PTYPE_LAZY_SEND) {
      this.socket.receive(readResponse).catch(() => {});
      return;
    }
    await this.receiveOk();
  }

  // --- BLOBs ------------------------------------------------------------------------------------------------

  /** op_open_blob2: BLOB zum Lesen öffnen; liefert das Handle. */
  async openBlob(transaction: number, id: bigint): Promise<number> {
    this.send((w) => writeOpenBlob(w, transaction, id));
    return (await this.receiveOk()).object;
  }

  /** `count` op_get_segment in einem Schreibvorgang; die Leser sind sofort angemeldet (Antworten ungeprüft). */
  requestSegments(blob: number, count: number): Promise<Response>[] {
    this.send((w) => {
      for (let i = 0; i < count; i++) writeGetSegment(w, blob, BLOB_SEGMENT_REQUEST);
    });
    return Array.from({ length: count }, () => this.socket.receive(readResponse));
  }

  /** op_close_blob, mit `cancel` op_cancel_blob (verwirft einen neuen BLOB). */
  async closeBlob(blob: number, cancel = false): Promise<void> {
    this.send((w) => writeObjectOp(w, cancel ? Op.cancelBlob : Op.closeBlob, blob));
    await this.receiveOk();
  }

  /** op_create_blob2: neuen BLOB anlegen; liefert Handle und ID. */
  async createBlob(transaction: number): Promise<{ handle: number; id: bigint }> {
    this.send((w) => writeCreateBlob(w, transaction));
    const r = await this.receiveOk();
    return { handle: r.object, id: r.blobId };
  }

  /** Daten als op_batch_segments-Pakete (je höchstens BLOB_PACKET_BYTES) senden; liefert die Antworten ungeprüft. */
  putSegments(blob: number, data: Uint8Array): Promise<Response[]> {
    let packets = 0;
    this.send((w) => {
      for (let p = 0; p < data.length; p += BLOB_PACKET_BYTES) {
        writeBatchSegments(w, blob, data.subarray(p, Math.min(p + BLOB_PACKET_BYTES, data.length)));
        packets++;
      }
    });
    return this.receiveInOrder(packets);
  }

  /** BLOB vollständig lesen (mit Vorausabruf, siehe SegmentReader). */
  async readBlob(transaction: number, id: bigint): Promise<Buffer> {
    const blob = await this.openBlob(transaction, id);
    const reader = new SegmentReader((n) => this.requestSegments(blob, n));
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for (let next = await reader.next(); next; next = await reader.next()) {
        for (const c of next) {
          chunks.push(c);
          total += c.length;
        }
      }
    } finally {
      await reader.drain();
      await this.closeBlob(blob);
    }
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
  }

  /** Neuen BLOB mit Inhalt anlegen; liefert die BLOB-ID. */
  async writeBlob(transaction: number, data: Uint8Array | AsyncIterable<Uint8Array>): Promise<bigint> {
    const { handle, id } = await this.createBlob(transaction);
    const writer = new SegmentWriter((d) => this.putSegments(handle, d));
    try {
      if (data instanceof Uint8Array) await writer.write(data);
      else for await (const chunk of data) await writer.write(chunk);
      await writer.finish();
    } catch (e) {
      await writer.abandon();
      await this.closeBlob(handle, true).catch(() => {});
      throw e;
    }
    await this.closeBlob(handle);
    return id;
  }

  /** Nächste Antwort lesen; Fehler im Statusvektor werfen. */
  private async receiveOk(): Promise<Response> {
    const r = await this.socket.receive(readResponse);
    if (isError(r.status)) throw new FirebirdError(r.status);
    return r;
  }

  /**
   * Leser für `count` op_response auf einmal anmelden. Regel für alle Anfragen mit mehreren Paketen: Die Leser
   * werden sofort nach dem Senden angemeldet, nicht erst nach der vorigen Antwort. Ein Cursor kann jederzeit einen
   * op_fetch nachschieben (fetch.ts); sein Leser muss hinter allen Antworten auf früher gesendete Pakete stehen.
   */
  private receiveInOrder(count: number): Promise<Response[]> {
    return Promise.all(Array.from({ length: count }, () => this.socket.receive(readResponse)));
  }

  private send(write: (w: XdrWriter) => void): void {
    write(this.writer.reset());
    // Kopie: Node kann den Puffer bis zum Senden halten, der Writer wird wiederverwendet.
    this.socket.send(this.writer.toBuffer());
  }
}
