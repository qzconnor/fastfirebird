// Batch-Ausführung: alle Zeilen in einem Nachrichtenformat (op_batch_create legt es für den ganzen Batch fest),
// Ergebnis und Fehler je Zeile.

import { FirebirdError } from '../errors.ts';
import { CS_UTF8 } from '../types/charsets.ts';
import type { ColumnDescriptor } from '../wire/describe.ts';
import { type BoundParameter, bindParameters, type MessageField, scaledToString } from '../wire/message.ts';
import {
  BATCH_BLOB_ID_USER,
  BATCH_TAG_BLOB_POLICY,
  BATCH_TAG_DETAILED_ERRORS,
  BATCH_TAG_MULTIERROR,
  BATCH_TAG_RECORD_COUNTS,
  BATCH_VERSION1,
  SqlType,
} from '../wire/protocol.ts';

export interface BatchOptions {
  /**
   * Nach einer gescheiterten Zeile weitermachen (TAG_MULTIERROR) und die Fehler im Ergebnis melden. Standard false:
   * Der Server hört bei der ersten gescheiterten Zeile auf, executeBatch wirft BatchError; Zeilen davor sind
   * ausgeführt (in der Transaktion, nicht festgeschrieben).
   */
  continueOnError?: boolean;
  /** Fehler, für die der Server den vollständigen Statusvektor liefert (Standard 64, höchstens 256). */
  detailedErrors?: number;
}

export interface BatchRowError {
  /** Index der Zeile im übergebenen Array. */
  index: number;
  /** Fehler der Zeile; undefined, wenn der Server nur die Position meldet (mehr als detailedErrors Fehler). */
  error: FirebirdError | undefined;
}

export interface BatchResult {
  /** Ausgeführte Zeilen (bei Abbruch nach einem Fehler weniger als übergeben). */
  rowCount: number;
  /** Je Zeile die geänderten Datensätze; -1 = gescheitert, -2 = keine Angabe. */
  rowsAffected: number[];
  errors: BatchRowError[];
}

/** Batch mit gescheiterten Zeilen (ohne continueOnError). `result` enthält, was der Server gemeldet hat. */
export class BatchError extends FirebirdError {
  readonly result: BatchResult;
  /** Index der ersten gescheiterten Zeile. */
  readonly index: number;

  constructor(first: BatchRowError, result: BatchResult) {
    super(first.error?.status ?? []);
    this.name = 'BatchError';
    this.message = `Batch-Zeile ${first.index + 1}: ${this.message}`;
    this.result = result;
    this.index = first.index;
  }
}

const RANK: Record<number, number> = { [SqlType.short]: 1, [SqlType.long]: 2, [SqlType.int64]: 3, [SqlType.int128]: 4 };

/**
 * Zeilen binden und je Spalte ein gemeinsames Feld wählen: gleicher Typ (Text mit der größten Länge), Ganzzahlen
 * gleicher Skala im breitesten Typ, Ganzzahlen gemischt mit Text als Text (der Server wandelt wie bei execute).
 */
export function bindBatch(
  inputs: readonly ColumnDescriptor[],
  rows: readonly (readonly unknown[])[],
  supportsInt128: boolean,
): { fields: MessageField[]; rows: BoundParameter[][] } {
  const bound = rows.map((r) => bindParameters(inputs, r, supportsInt128));
  const fields: MessageField[] = [];
  for (let c = 0; c < inputs.length; c++) {
    let field: MessageField | undefined;
    let asText = false;
    for (let r = 0; r < bound.length; r++) {
      const p = bound[r][c];
      if (p.value === null) continue;
      const f = p.field;
      if (!field) {
        field = { ...f };
        continue;
      }
      if (f.type === field.type && f.scale === field.scale && f.charset === field.charset && f.subType === field.subType) {
        if (f.length > field.length) field.length = f.length;
      } else if (RANK[f.type] && RANK[field.type] && f.scale === field.scale) {
        if (RANK[f.type] > RANK[field.type]) field = { ...f };
      } else if ((RANK[f.type] || isUtf8Text(f)) && (RANK[field.type] || isUtf8Text(field))) {
        asText = true;
      } else {
        throw new TypeError(`Batch: Parameter ${c + 1} hat in Zeile ${r + 1} einen anderen Typ als in den Zeilen davor`);
      }
    }
    if (asText) field = textColumn(bound, c);
    // nur NULL: Feld aus der Beschreibung
    fields.push(field ?? bound[0]?.[c]?.field ?? { type: SqlType.null, scale: 0, length: 0, charset: 0, subType: 0 });
  }
  return { fields, rows: bound };
}

const isUtf8Text = (f: MessageField) => f.type === SqlType.varying && f.charset === CS_UTF8;

/** Spalte vollständig als UTF-8-Text: Ganzzahlen (mit Skala) in ihre Dezimalform. */
function textColumn(bound: BoundParameter[][], c: number): MessageField {
  let length = 1;
  for (const row of bound) {
    const p = row[c];
    if (p.value === null) continue;
    if (RANK[p.field.type]) {
      p.value = Buffer.from(scaledToString(p.value as number | bigint, p.field.scale), 'latin1');
    }
    const n = (p.value as Buffer).length;
    if (n > length) length = n;
  }
  return { type: SqlType.varying, scale: 0, length, charset: CS_UTF8, subType: 0 };
}

/** Parameterblock für op_batch_create (WideTagged: Tag, 4 Byte Länge LE, Wert). */
export function batchParameters(options: BatchOptions, blobs: boolean): Buffer {
  const items: Array<[number, number]> = [
    [BATCH_TAG_MULTIERROR, options.continueOnError ? 1 : 0],
    [BATCH_TAG_RECORD_COUNTS, 1],
  ];
  if (blobs) items.push([BATCH_TAG_BLOB_POLICY, BATCH_BLOB_ID_USER]);
  if (options.detailedErrors !== undefined) items.push([BATCH_TAG_DETAILED_ERRORS, options.detailedErrors]);
  const out = Buffer.alloc(1 + items.length * 9);
  out[0] = BATCH_VERSION1;
  let p = 1;
  for (const [tag, value] of items) {
    out[p] = tag;
    out.writeUInt32LE(4, p + 1);
    out.writeInt32LE(value, p + 5);
    p += 9;
  }
  return out;
}
