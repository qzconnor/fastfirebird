// Beschreibung einer vorbereiteten Anweisung aus der Info-Antwort von op_prepare_statement / op_info_sql
// (Aufbau wie src/common/StatementMetadata.cpp: buildInfoItems, parse, fetchParameters; eigene Umsetzung).
//
// Antwort: isc_info_sql_stmt_type und isc_info_sql_stmt_flags mit Länge und Zahl, dann isc_info_sql_bind
// bzw. isc_info_sql_select (ohne Länge), danach isc_info_sql_describe_vars (Anzahl) und je Variable
// sqlda_seq, type, sub_type, scale, length, field, relation, owner, alias, describe_end. Reicht der Puffer
// nicht, steht isc_info_truncated darin; dann ab der ersten fehlenden Variable mit isc_info_sql_sqlda_start
// weiterfragen.

import { ProtocolError } from '../errors.ts';
import {
  isc_info_end,
  isc_info_sql_alias,
  isc_info_sql_bind,
  isc_info_sql_describe_end,
  isc_info_sql_describe_vars,
  isc_info_sql_field,
  isc_info_sql_length,
  isc_info_sql_num_variables,
  isc_info_sql_owner,
  isc_info_sql_relation,
  isc_info_sql_scale,
  isc_info_sql_select,
  isc_info_sql_sqlda_seq,
  isc_info_sql_sqlda_start,
  isc_info_sql_stmt_flags,
  isc_info_sql_stmt_type,
  isc_info_sql_sub_type,
  isc_info_sql_type,
  isc_info_truncated,
  SqlType,
} from './protocol.ts';

/** Beschreibung einer Spalte oder eines Parameters. */
export interface ColumnDescriptor {
  /** SQL-Typ ohne Nullbit (SqlType.*). */
  type: number;
  nullable: boolean;
  /** BLOB: Subtyp (0 binär, 1 Text); NUMERIC/DECIMAL: 1 bzw. 2; sonst 0. */
  subType: number;
  /** Skala (≤ 0) bei Ganzzahltypen; 0 sonst. */
  scale: number;
  /** Länge in Bytes (bei Text im Zeichensatz der Spalte). */
  length: number;
  /** Zeichensatz-Kennung bei Text und Text-BLOB, mit Sortierfolge im oberen Byte. */
  charset: number;
  field: string;
  relation: string;
  owner: string;
  alias: string;
}

export interface StatementDescription {
  /** isc_info_sql_stmt_* */
  type: number;
  /** IStatement::FLAG_* (undefined, wenn der Server das Item nicht kennt). */
  flags: number | undefined;
  inputs: ColumnDescriptor[];
  outputs: ColumnDescriptor[];
}

const DESCRIBE_VARS = [
  isc_info_sql_describe_vars,
  isc_info_sql_sqlda_seq,
  isc_info_sql_type,
  isc_info_sql_sub_type,
  isc_info_sql_scale,
  isc_info_sql_length,
  isc_info_sql_field,
  isc_info_sql_relation,
  isc_info_sql_owner,
  isc_info_sql_alias,
  isc_info_sql_describe_end,
];

/** Info-Items für op_prepare_statement: Typ, Flags, Parameter und Spalten. */
export const PREPARE_INFO_ITEMS = Buffer.from([
  isc_info_sql_stmt_type,
  isc_info_sql_stmt_flags,
  isc_info_sql_bind,
  ...DESCRIBE_VARS,
  isc_info_sql_select,
  ...DESCRIBE_VARS,
]);

/** Info-Items, um eine Liste ab Variable `start` (1-basiert) weiterzulesen. */
export function continuationItems(which: typeof isc_info_sql_bind | typeof isc_info_sql_select, start: number): Buffer {
  return Buffer.from([isc_info_sql_sqlda_start, 2, start & 0xff, (start >> 8) & 0xff, which, ...DESCRIBE_VARS]);
}

function emptyColumn(): ColumnDescriptor {
  return { type: 0, nullable: false, subType: 0, scale: 0, length: 0, charset: 0, field: '', relation: '', owner: '', alias: '' };
}

/** Zustand der Beschreibung über mehrere Info-Antworten hinweg. */
export class DescriptionBuilder {
  type = 0;
  flags: number | undefined;
  private readonly lists = { [isc_info_sql_bind]: new VarList(), [isc_info_sql_select]: new VarList() };

  /** Info-Antwort einlesen. Liefert die Liste, die noch unvollständig ist (oder undefined, wenn fertig). */
  parse(buf: Buffer): typeof isc_info_sql_bind | typeof isc_info_sql_select | undefined {
    let p = 0;
    let list: VarList | undefined;
    const end = buf.length;
    const len = () => {
      if (p + 2 > end) throw new ProtocolError('Anweisungsbeschreibung unvollständig');
      const n = buf.readUInt16LE(p);
      p += 2;
      if (p + n > end) throw new ProtocolError('Anweisungsbeschreibung unvollständig');
      return n;
    };
    const int = () => {
      const n = len();
      const v = readVaxInteger(buf, p, n);
      p += n;
      return v;
    };
    const str = () => {
      const n = len();
      const s = buf.toString('utf8', p, p + n);
      p += n;
      return s;
    };
    while (p < end) {
      const item = buf[p++];
      switch (item) {
        case isc_info_end:
          return this.incomplete();
        case isc_info_truncated:
          return this.incomplete();
        case isc_info_sql_stmt_type:
          this.type = int();
          break;
        case isc_info_sql_stmt_flags:
          this.flags = int();
          break;
        case isc_info_sql_bind:
        case isc_info_sql_select:
          list = this.lists[item];
          break;
        case isc_info_sql_num_variables:
        case isc_info_sql_describe_vars: {
          if (!list) throw new ProtocolError('Anweisungsbeschreibung: Variablen ohne Liste');
          list.setCount(int());
          if (item === isc_info_sql_num_variables) break;
          // Variablen bis zum nächsten Listen- oder Endkennzeichen
          let current: ColumnDescriptor | undefined;
          for (;;) {
            if (p >= end) return this.incomplete();
            const sub = buf[p];
            if (sub === isc_info_truncated) return this.incomplete();
            if (
              sub !== isc_info_sql_sqlda_seq &&
              sub !== isc_info_sql_type &&
              sub !== isc_info_sql_sub_type &&
              sub !== isc_info_sql_scale &&
              sub !== isc_info_sql_length &&
              sub !== isc_info_sql_field &&
              sub !== isc_info_sql_relation &&
              sub !== isc_info_sql_owner &&
              sub !== isc_info_sql_alias &&
              sub !== isc_info_sql_describe_end
            )
              break;
            p++;
            switch (sub) {
              case isc_info_sql_sqlda_seq:
                current = list.at(int());
                break;
              case isc_info_sql_describe_end:
                if (current) list.finish(current);
                current = undefined;
                break;
              default: {
                if (!current) throw new ProtocolError('Anweisungsbeschreibung: Angabe ohne sqlda_seq');
                if (sub === isc_info_sql_type) {
                  const t = int();
                  current.type = t & ~1;
                  current.nullable = (t & 1) !== 0;
                } else if (sub === isc_info_sql_sub_type) current.subType = int();
                else if (sub === isc_info_sql_scale) current.scale = int();
                else if (sub === isc_info_sql_length) current.length = int();
                else if (sub === isc_info_sql_field) current.field = str();
                else if (sub === isc_info_sql_relation) current.relation = str();
                else if (sub === isc_info_sql_owner) current.owner = str();
                else current.alias = str();
              }
            }
          }
          break;
        }
        default:
          // Unbekanntes Item (z. B. isc_info_sql_stmt_flags auf alten Servern als isc_info_error)
          throw new ProtocolError(`Anweisungsbeschreibung: unerwartetes Item ${item}`);
      }
    }
    return this.incomplete();
  }

  private incomplete() {
    if (!this.lists[isc_info_sql_bind].complete) return isc_info_sql_bind;
    if (!this.lists[isc_info_sql_select].complete) return isc_info_sql_select;
    return undefined;
  }

  /** Erste fehlende Variable (1-basiert) einer Liste. */
  nextIndex(which: typeof isc_info_sql_bind | typeof isc_info_sql_select): number {
    return this.lists[which].nextIndex();
  }

  result(): StatementDescription {
    return {
      type: this.type,
      flags: this.flags,
      inputs: this.lists[isc_info_sql_bind].columns(),
      outputs: this.lists[isc_info_sql_select].columns(),
    };
  }
}

class VarList {
  private count = -1;
  private readonly items: ColumnDescriptor[] = [];
  private readonly done: boolean[] = [];

  setCount(n: number): void {
    this.count = n;
  }

  at(seq: number): ColumnDescriptor {
    if (seq < 1 || (this.count >= 0 && seq > this.count))
      throw new ProtocolError(`Anweisungsbeschreibung: Variable ${seq} außerhalb von 1..${this.count}`);
    let c = this.items[seq - 1];
    if (!c) {
      c = emptyColumn();
      this.items[seq - 1] = c;
    }
    return c;
  }

  finish(c: ColumnDescriptor): void {
    this.done[this.items.indexOf(c)] = true;
  }

  get complete(): boolean {
    if (this.count < 0) return false;
    for (let i = 0; i < this.count; i++) if (!this.done[i]) return false;
    return true;
  }

  nextIndex(): number {
    let i = 0;
    while (this.done[i]) i++;
    return i + 1;
  }

  columns(): ColumnDescriptor[] {
    const out: ColumnDescriptor[] = [];
    for (let i = 0; i < this.count; i++) {
      const c = { ...this.items[i] };
      // Zeichensatz: bei Text im Subtyp, bei BLOBs in der Skala (StatementMetadata.cpp: parse)
      if (c.type === SqlType.text || c.type === SqlType.varying) {
        c.charset = c.subType;
        c.subType = 0;
      } else if (c.type === SqlType.blob) {
        c.charset = c.scale;
        c.scale = 0;
      }
      out.push(c);
    }
    return out;
  }
}

/** Ganzzahl im VAX-Format (little-endian, vorzeichenbehaftet) mit 1, 2 oder 4 Byte (gds__vax_integer). */
export function readVaxInteger(buf: Buffer, p: number, n: number): number {
  switch (n) {
    case 0:
      return 0;
    case 1:
      return buf.readInt8(p);
    case 2:
      return buf.readInt16LE(p);
    case 4:
      return buf.readInt32LE(p);
    default: {
      let v = 0;
      for (let i = n - 1; i >= 0; i--) v = v * 256 + buf[p + i];
      return v;
    }
  }
}
