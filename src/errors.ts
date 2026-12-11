// Statusvektor -> FirebirdError.
// Aufbau des Vektors: src/remote/protocol.cpp (xdr_status_vector). Meldungstext wie fb_interpret/safe_interpret,
// SQLSTATE wie fb_sqlstate, SQLCODE wie gds__sqlcode (src/yvalve/gds.cpp).

import { MESSAGE_ENTRIES, type MessageEntry } from './errors/messages.ts';
import {
  isc_arg_cstring,
  isc_arg_end,
  isc_arg_gds,
  isc_arg_interpreted,
  isc_arg_number,
  isc_arg_sql_state,
  isc_arg_string,
  isc_arg_unix,
  isc_arg_warning,
  isc_arg_win32,
} from './wire/protocol.ts';

/** Ein Eintrag des Statusvektors: Argumenttyp (isc_arg_*) und Wert. */
export interface StatusItem {
  type: number;
  value: number | string;
}

let byCode: Map<number, MessageEntry> | undefined;
let bySymbol: Map<string, number> | undefined;

function entry(code: number): MessageEntry | undefined {
  byCode ??= new Map(MESSAGE_ENTRIES.map((e) => [e[0], e]));
  return byCode.get(code);
}

/** Fehlercode zu einem Symbol, z. B. gdsCode('login') = 335544472. */
export function gdsCode(symbol: string): number | undefined {
  bySymbol ??= new Map(MESSAGE_ENTRIES.filter((e) => e[1]).map((e) => [e[1], e[0]]));
  return bySymbol.get(symbol.startsWith('isc_') ? symbol.slice(4) : symbol);
}

const GENERIC_SQLCODE = -999;

/** Meldung mit Platzhaltern @1 ... @9 füllen (MsgFormat::MsgPrint). */
function format(template: string, args: (string | number)[]): string {
  return template.replace(/@(\d)/g, (m, n: string) => {
    const arg = args[Number(n) - 1];
    return arg === undefined ? m : String(arg);
  });
}

interface Part {
  head: StatusItem;
  args: (string | number)[];
}

/** Vektor in Meldungsteile zerlegen: ein Kopf (Code, Text, Systemfehler) mit seinen Argumenten. */
function parts(items: StatusItem[]): Part[] {
  const out: Part[] = [];
  for (const item of items) {
    switch (item.type) {
      case isc_arg_string:
      case isc_arg_cstring:
      case isc_arg_number:
        out.at(-1)?.args.push(item.value);
        break;
      case isc_arg_sql_state:
      case isc_arg_end:
        break;
      default:
        out.push({ head: item, args: [] });
    }
  }
  return out;
}

function partText(p: Part): string {
  const { type, value } = p.head;
  switch (type) {
    case isc_arg_gds:
    case isc_arg_warning: {
      const e = entry(value as number);
      return e ? format(e[4], p.args) : `unknown ISC error ${value}`;
    }
    case isc_arg_interpreted:
      return String(value);
    case isc_arg_unix:
      return `Unix-Fehler ${value}`;
    case isc_arg_win32:
      return `Windows-Fehler ${value}`;
    default:
      return `Systemfehler ${value} (Typ ${type})`;
  }
}

/** SQLSTATE wie fb_sqlstate: aus dem Vektor, sonst aus der Tabelle, sonst HY000. */
function sqlStateOf(items: StatusItem[]): string {
  for (const i of items) if (i.type === isc_arg_sql_state) return String(i.value);
  const skip = [gdsCode('random'), gdsCode('sqlerr')];
  let state = 'HY000';
  for (const i of items) {
    if (i.type !== isc_arg_gds || i.value === 0 || skip.includes(i.value as number)) continue;
    const s = entry(i.value as number)?.[3];
    if (!s || s === '00000') continue;
    state = s;
    if (s !== '22000' && s !== '42000' && s !== 'HY000') break;
  }
  return state;
}

/** SQLCODE wie gds__sqlcode: Wert nach isc_sqlerr, sonst SQLCODE des ersten Fehlercodes, sonst -999. */
function sqlCodeOf(items: StatusItem[]): number {
  const sqlerr = gdsCode('sqlerr');
  for (let i = 0; i < items.length; i++) {
    if (items[i].type === isc_arg_gds && items[i].value === sqlerr && items[i + 1]?.type === isc_arg_number) {
      return items[i + 1].value as number;
    }
  }
  const first = items[0];
  if (!first || first.type !== isc_arg_gds) return GENERIC_SQLCODE;
  if (first.value === 0) return 0;
  return entry(first.value as number)?.[2] ?? GENERIC_SQLCODE;
}

export class FirebirdError extends Error {
  /** Erster Fehlercode (isc_arg_gds), z. B. 335544472 für isc_login. */
  readonly gdscode: number;
  /** Alle Fehlercodes in Reihenfolge. */
  readonly gdscodes: number[];
  /** Symbol des ersten Fehlercodes ohne "isc_", z. B. "login"; leer, wenn unbekannt. */
  readonly symbol: string;
  readonly sqlState: string;
  readonly sqlCode: number;
  /** Argumente aller Fehlercodes in Reihenfolge. */
  readonly args: (string | number)[];
  /** Warnungen, die mit dem Fehler kamen. */
  readonly warnings: string[];
  /** Vollständiger Statusvektor. */
  readonly status: StatusItem[];

  constructor(status: StatusItem[]) {
    const firstWarning = status.findIndex((i) => i.type === isc_arg_warning);
    const errorPart = firstWarning < 0 ? status : status.slice(0, firstWarning);
    const all = parts(status);
    const lines = all.filter((p) => p.head.type !== isc_arg_warning).map(partText);
    super(lines.join('\n') || 'unbekannter Firebird-Fehler');
    this.name = 'FirebirdError';
    this.status = status;
    this.gdscodes = errorPart.filter((i) => i.type === isc_arg_gds).map((i) => i.value as number);
    this.gdscode = this.gdscodes[0] ?? 0;
    this.symbol = entry(this.gdscode)?.[1] ?? '';
    this.args = parts(errorPart).flatMap((p) => p.args);
    this.warnings = all.filter((p) => p.head.type === isc_arg_warning).map(partText);
    this.sqlState = sqlStateOf(errorPart);
    this.sqlCode = sqlCodeOf(errorPart);
  }
}

/** Ist der Vektor ein Fehler? (Erster Code ungleich 0; reine Warnungen beginnen mit isc_arg_gds, 0.) */
export function isError(status: StatusItem[]): boolean {
  const first = status[0];
  if (!first || first.type === isc_arg_end) return false;
  return !(first.type === isc_arg_gds && first.value === 0);
}

/** Meldungen der Warnungen eines erfolgreichen Vektors. */
export function warningsOf(status: StatusItem[]): string[] {
  return parts(status)
    .filter((p) => p.head.type === isc_arg_warning)
    .map(partText);
}

/** Verletzung des Protokolls oder unerwartete Antwort des Servers. */
export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProtocolError';
  }
}
