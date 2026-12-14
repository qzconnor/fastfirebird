// Konstanten des Firebird-Wire-Protokolls.
// Quelle: Firebird v5.0.4 (Tag v5.0.4). Die Datei steht jeweils am Abschnitt.

// --- src/remote/protocol.h ---------------------------------------------------

/** Kennzeichnet Protokollversionen ab 10 (protocol.h: FB_PROTOCOL_FLAG). */
export const FB_PROTOCOL_FLAG = 0x8000;
export const FB_PROTOCOL_MASK = ~FB_PROTOCOL_FLAG & 0xffff;

/** Protokollversionen (protocol.h: PROTOCOL_VERSION10 ... PROTOCOL_VERSION19). */
export const PROTOCOL_VERSION10 = 10;
export const PROTOCOL_VERSION13 = FB_PROTOCOL_FLAG | 13; // Auth-Plugins, op_cont_auth, gepackte Nachrichten
export const PROTOCOL_VERSION14 = FB_PROTOCOL_FLAG | 14;
export const PROTOCOL_VERSION15 = FB_PROTOCOL_FLAG | 15;
export const PROTOCOL_VERSION16 = FB_PROTOCOL_FLAG | 16; // Statement-Timeout
export const PROTOCOL_VERSION17 = FB_PROTOCOL_FLAG | 17; // op_batch_sync, op_info_batch
export const PROTOCOL_VERSION18 = FB_PROTOCOL_FLAG | 18; // scrollbare Cursor
export const PROTOCOL_VERSION19 = FB_PROTOCOL_FLAG | 19; // op_inline_blob

/** Architektur (protocol.h: arch_generic). */
export const ARCH_GENERIC = 1;

/** Pakettypen und Flags (protocol.h: ptype_*, pflag_*). */
export const PTYPE_BATCH_SEND = 3;
export const PTYPE_OUT_OF_BAND = 4;
export const PTYPE_LAZY_SEND = 5;
export const PTYPE_MASK = 0xff;
export const PFLAG_COMPRESS = 0x100;
export const PFLAG_WIN_SSPI_NEGO = 0x200;

/** Version des op_connect-Pakets; ab 3 sind die Zeichenketten UTF-8 (protocol.h, server.cpp: CONNECT_VERSION3). */
export const CONNECT_VERSION3 = 3;

/** Operationen (protocol.h: enum P_OP). */
export const Op = {
  void: 0,
  connect: 1,
  exit: 2,
  accept: 3,
  reject: 4,
  disconnect: 6,
  response: 9,
  attach: 19,
  create: 20,
  detach: 21,
  transaction: 29,
  commit: 30,
  rollback: 31,
  createBlob: 34,
  openBlob: 35,
  getSegment: 36,
  putSegment: 37,
  cancelBlob: 38,
  closeBlob: 39,
  infoDatabase: 40,
  infoRequest: 41,
  infoTransaction: 42,
  infoBlob: 43,
  batchSegments: 44,
  commitRetaining: 50,
  openBlob2: 56,
  createBlob2: 57,
  seekBlob: 61,
  allocateStatement: 62,
  execute: 63,
  execImmediate: 64,
  fetch: 65,
  fetchResponse: 66,
  freeStatement: 67,
  prepareStatement: 68,
  setCursor: 69,
  infoSql: 70,
  execImmediate2: 75,
  execute2: 76,
  sqlResponse: 78,
  dropDatabase: 81,
  rollbackRetaining: 86,
  partial: 89,
  trustedAuth: 90,
  cancel: 91,
  contAuth: 92,
  ping: 93,
  acceptData: 94,
  abortAuxConnection: 95,
  crypt: 96,
  cryptKeyCallback: 97,
  condAccept: 98,
  batchCreate: 99,
  batchMsg: 100,
  batchExec: 101,
  batchRls: 102,
  batchCs: 103,
  batchRegblob: 104,
  batchBlobStream: 105,
  batchSetBpb: 106,
  batchCancel: 109,
  batchSync: 110,
  infoBatch: 111,
  dummy: 71,
  responsePiggyback: 72,
} as const;

/** Arten von op_cancel (consts_pub.h: fb_cancel_*). */
export const fb_cancel_disable = 1;
export const fb_cancel_enable = 2;
export const fb_cancel_raise = 3;
export const fb_cancel_abort = 4;

/**
 * Parameterblock von op_batch_create (FirebirdInterface.idl: interface Batch). WideTagged-Clumplets (Tag, 4 Byte
 * Länge LE, Wert), erstes Byte die Version.
 */
export const BATCH_VERSION1 = 1;
export const BATCH_TAG_MULTIERROR = 1;
export const BATCH_TAG_RECORD_COUNTS = 2;
export const BATCH_TAG_BUFFER_BYTES_SIZE = 3;
export const BATCH_TAG_BLOB_POLICY = 4;
export const BATCH_TAG_DETAILED_ERRORS = 5;
export const BATCH_BLOB_ID_USER = 2;
/** BatchCompletionState: Zeile gescheitert bzw. ohne Zählung (FirebirdInterface.idl). */
export const BATCH_EXECUTE_FAILED = -1;
export const BATCH_SUCCESS_NO_INFO = -2;
/** Puffergröße des Servers für die Nachrichten eines Batches (dsql/DsqlBatch.h: BUFFER_LIMIT). */
export const BATCH_BUFFER_LIMIT = 16 * 1024 * 1024;
/**
 * Richtgröße eines op_batch_msg auf der Leitung. Ein Paket, das noch nicht vollständig angekommen ist, dekodiert
 * der Server beim Eintreffen weiterer Daten wieder von vorn (server.cpp: bei op_partial wird der Empfangszustand
 * zurückgesetzt); der Aufwand wächst so mit dem Quadrat der Paketgröße. Mehrere kleine Pakete im selben
 * Schreibvorgang vermeiden das (B5: Server-CPU 1.310 statt 350 ms bei 100.000 Zeilen).
 */
export const BATCH_MSG_BYTES = 64 * 1024;

/** Gelesen werden höchstens 10 angebotene Versionen (protocol.h: p_cnct_versions[10]). */
export const MAX_OFFERED_VERSIONS = 10;

// --- src/remote/protocol.h: Kennungen im Benutzerblock von op_connect (CNCT_*) ---

export const CNCT_user = 1;
export const CNCT_passwd = 2;
export const CNCT_host = 4;
export const CNCT_group = 5;
export const CNCT_user_verification = 6;
export const CNCT_specific_data = 7;
export const CNCT_plugin_name = 8;
export const CNCT_login = 9;
export const CNCT_plugin_list = 10;
export const CNCT_client_crypt = 11;

/** Höchstlänge eines Teilstücks von CNCT_specific_data; das erste Byte jedes Stücks ist die Stücknummer (inet.cpp, remote.cpp). */
export const CNCT_SPECIFIC_DATA_PART = 254;

// --- src/remote/remote.h: Clumplets der Schlüsselliste vom Server ---

export const TAG_KEY_TYPE = 0;
export const TAG_KEY_PLUGINS = 1;
export const TAG_KNOWN_PLUGINS = 2;
export const TAG_PLUGIN_SPECIFIC = 3;

// --- src/common/config/config.h ---

/** Wunsch des Clients zur Leitungsverschlüsselung (config.h: WIRE_CRYPT_*). */
export const WireCrypt = {
  disabled: 0,
  enabled: 1,
  required: 2,
} as const;

// --- src/include/firebird/impl/consts_pub.h: Database Parameter Block ---

export const isc_dpb_version1 = 1;
export const isc_dpb_version2 = 2;
export const isc_dpb_page_size = 4;
export const isc_dpb_force_write = 24;
export const isc_dpb_user_name = 28;
export const isc_dpb_password = 29;
export const isc_dpb_lc_ctype = 48;
export const isc_dpb_overwrite = 54;
export const isc_dpb_connect_timeout = 57;
export const isc_dpb_sql_role_name = 60;
export const isc_dpb_sql_dialect = 63;
export const isc_dpb_set_db_sql_dialect = 65;
export const isc_dpb_set_db_charset = 68;
export const isc_dpb_process_id = 71;
export const isc_dpb_process_name = 74;
export const isc_dpb_utf8_filename = 77;
export const isc_dpb_client_version = 80;
export const isc_dpb_specific_auth_data = 84;
export const isc_dpb_auth_plugin_list = 85;
export const isc_dpb_auth_plugin_name = 86;
export const isc_dpb_session_time_zone = 91;

// --- src/include/firebird/impl/inf_pub.h: Informationsabfragen ---

export const isc_info_end = 1;
export const isc_info_truncated = 2;
export const isc_info_error = 3;
export const isc_info_firebird_version = 103;

// --- src/include/firebird/iberror.h: Argumenttypen im Statusvektor ---

export const isc_arg_end = 0;
export const isc_arg_gds = 1;
export const isc_arg_string = 2;
export const isc_arg_cstring = 3;
export const isc_arg_number = 4;
export const isc_arg_interpreted = 5;
export const isc_arg_vms = 6;
export const isc_arg_unix = 7;
export const isc_arg_domain = 8;
export const isc_arg_dos = 9;
export const isc_arg_mpexl = 10;
export const isc_arg_mpexl_ipc = 11;
export const isc_arg_next_mach = 15;
export const isc_arg_netware = 16;
export const isc_arg_win32 = 17;
export const isc_arg_warning = 18;
export const isc_arg_sql_state = 19;

// --- src/remote/protocol.h: Anweisungen ---

/** Kennung "letztes angelegtes Objekt" bei gebündelten Paketen (protocol.h: INVALID_OBJECT). */
export const INVALID_OBJECT = 0xffff;

/** Bits in p_resp_object der Antwort auf op_prepare_statement (protocol.h: STMT_NO_BATCH, STMT_DEFER_EXECUTE). */
export const STMT_NO_BATCH = 2;
export const STMT_DEFER_EXECUTE = 4;

// --- src/include/firebird/impl/sqlda_pub.h ---

/** Optionen für op_free_statement (DSQL_close, DSQL_drop, DSQL_unprepare). */
export const DSQL_close = 1;
export const DSQL_drop = 2;
export const DSQL_unprepare = 4;

/** SQL-Datentypen der Spaltenbeschreibung (SQL_*); Bit 0 kennzeichnet "NULL erlaubt". */
export const SqlType = {
  varying: 448,
  text: 452,
  double: 480,
  float: 482,
  long: 496,
  short: 500,
  timestamp: 510,
  blob: 520,
  dFloat: 530,
  array: 540,
  quad: 550,
  time: 560,
  date: 570,
  int64: 580,
  timestampTzEx: 32748,
  timeTzEx: 32750,
  int128: 32752,
  timestampTz: 32754,
  timeTz: 32756,
  dec16: 32760,
  dec34: 32762,
  boolean: 32764,
  null: 32766,
} as const;

// --- src/include/firebird/FirebirdInterface.idl: IStatement ---

/** Flags aus isc_info_sql_stmt_flags (IStatement::FLAG_HAS_CURSOR, FLAG_REPEAT_EXECUTE). */
export const STMT_FLAG_HAS_CURSOR = 0x01;
export const STMT_FLAG_REPEAT_EXECUTE = 0x02;

// --- src/include/firebird/impl/inf_pub.h: Anweisungs-Infos ---

export const isc_info_sql_select = 4;
export const isc_info_sql_bind = 5;
export const isc_info_sql_num_variables = 6;
export const isc_info_sql_describe_vars = 7;
export const isc_info_sql_describe_end = 8;
export const isc_info_sql_sqlda_seq = 9;
export const isc_info_sql_message_seq = 10;
export const isc_info_sql_type = 11;
export const isc_info_sql_sub_type = 12;
export const isc_info_sql_scale = 13;
export const isc_info_sql_length = 14;
export const isc_info_sql_null_ind = 15;
export const isc_info_sql_field = 16;
export const isc_info_sql_relation = 17;
export const isc_info_sql_owner = 18;
export const isc_info_sql_alias = 19;
export const isc_info_sql_sqlda_start = 20;
export const isc_info_sql_stmt_type = 21;
export const isc_info_sql_get_plan = 22;
export const isc_info_sql_records = 23;
export const isc_info_sql_batch_fetch = 24;
export const isc_info_sql_relation_alias = 25;
export const isc_info_sql_explain_plan = 26;
export const isc_info_sql_stmt_flags = 27;

/** Anweisungstypen (isc_info_sql_stmt_*). */
export const StatementType = {
  select: 1,
  insert: 2,
  update: 3,
  delete: 4,
  ddl: 5,
  getSegment: 6,
  putSegment: 7,
  execProcedure: 8,
  startTransaction: 9,
  commit: 10,
  rollback: 11,
  selectForUpdate: 12,
  setGenerator: 13,
  savepoint: 14,
} as const;

/** Zähler aus isc_info_sql_records (isc_info_req_*_count). */
export const isc_info_req_select_count = 13;
export const isc_info_req_insert_count = 14;
export const isc_info_req_update_count = 15;
export const isc_info_req_delete_count = 16;

// --- src/include/firebird/impl/consts_pub.h: Transaction Parameter Block ---

export const isc_tpb_version3 = 3;
export const isc_tpb_consistency = 1;
export const isc_tpb_concurrency = 2;
export const isc_tpb_wait = 6;
export const isc_tpb_nowait = 7;
export const isc_tpb_read = 8;
export const isc_tpb_write = 9;
export const isc_tpb_read_committed = 15;
export const isc_tpb_autocommit = 16;
export const isc_tpb_rec_version = 17;
export const isc_tpb_no_rec_version = 18;
export const isc_tpb_no_auto_undo = 20;
export const isc_tpb_lock_timeout = 21;
export const isc_tpb_read_consistency = 22;

// --- src/include/firebird/impl/consts_pub.h: BLOB Parameter Block ---

export const isc_bpb_version1 = 1;
export const isc_bpb_source_type = 1;
export const isc_bpb_target_type = 2;
export const isc_bpb_type = 3;
export const isc_bpb_source_interp = 4;
export const isc_bpb_target_interp = 5;

// --- src/include/firebird/impl/blr.h: Nachrichtenbeschreibung ---

export const blr_text = 14;
export const blr_text2 = 15;
export const blr_short = 7;
export const blr_long = 8;
export const blr_quad = 9;
export const blr_float = 10;
export const blr_double = 27;
export const blr_d_float = 11;
export const blr_timestamp = 35;
export const blr_varying = 37;
export const blr_varying2 = 38;
export const blr_cstring = 40;
export const blr_sql_date = 12;
export const blr_sql_time = 13;
export const blr_int64 = 16;
export const blr_blob2 = 17;
export const blr_bool = 23;
export const blr_dec64 = 24;
export const blr_dec128 = 25;
export const blr_int128 = 26;
export const blr_sql_time_tz = 28;
export const blr_timestamp_tz = 29;
export const blr_ex_time_tz = 30;
export const blr_ex_timestamp_tz = 31;
export const blr_version5 = 5;
export const blr_begin = 2;
export const blr_message = 4;
export const blr_end = 255;
export const blr_eoc = 76;
