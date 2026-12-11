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
  infoDatabase: 40,
  dropDatabase: 81,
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
  dummy: 71,
  responsePiggyback: 72,
} as const;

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
