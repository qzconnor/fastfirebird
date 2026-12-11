// Zeilenansicht für Attachment.openReader(): ein Objekt für alle Zeilen, Werte werden erst beim Zugriff aus den
// rohen Zeilendaten dekodiert (raw.ts). Keine Allokation je Zeile; Zeichenketten und Date nur, wenn sie gelesen
// werden.

import { type Charset, CS_OCTETS, charsetById, textDecoder } from '../types/charsets.ts';
import { timestampToLocalDate, timestampToUtcDate } from '../types/datetime.ts';
import { rowObject } from '../wire/decoder.ts';
import type { ColumnDescriptor } from '../wire/describe.ts';
import { type FieldReader, fieldReader, multiByteChar, type ValueOptions } from '../wire/message.ts';
import { SqlType } from '../wire/protocol.ts';
import type { RawBatch } from '../wire/raw.ts';
import { XdrReader } from '../wire/xdr-reader.ts';

/** Schnelle Wege der typisierten Getter. */
const K_OTHER = 0;
const K_INT32 = 1;
const K_INT64 = 2;
const K_INT128 = 3;
const K_DOUBLE = 4;
const K_FLOAT = 5;
const K_BOOL = 6;
const K_TEXT = 7;
const K_DATE = 8;
const K_TIMESTAMP = 9;
const K_TIMESTAMP_TZ = 10;
const K_BLOB = 11;

/** Textform für Umwandlungen in getString/getNumber/getBigInt (unabhängig von den Wertoptionen). */
const TEXT_VALUES: ValueOptions = { bigint: 'string', int128: 'string', numeric: 'string', decfloat: 'string', dateTime: 'string' };

const NO_OFFSETS = new Int32Array(0);
const INTEGER = /^-?\d+$/;

function kindOf(c: ColumnDescriptor): number {
  switch (c.type) {
    case SqlType.short:
    case SqlType.long:
      return K_INT32;
    case SqlType.int64:
      return K_INT64;
    case SqlType.int128:
      return K_INT128;
    case SqlType.double:
    case SqlType.dFloat:
      return K_DOUBLE;
    case SqlType.float:
      return K_FLOAT;
    case SqlType.boolean:
      return K_BOOL;
    case SqlType.text:
    case SqlType.varying:
      return charsetById(c.charset).id === CS_OCTETS ? K_OTHER : K_TEXT;
    case SqlType.date:
      return K_DATE;
    case SqlType.timestamp:
      return K_TIMESTAMP;
    case SqlType.timestampTz:
    case SqlType.timestampTzEx:
      return K_TIMESTAMP_TZ;
    case SqlType.blob:
      return K_BLOB;
    default:
      return K_OTHER;
  }
}

type TextAt = (buf: Buffer, at: number) => string;

/** Text einer CHAR-/VARCHAR-Spalte ab Position `at` (wie die Leser in message.ts, ohne XdrReader). */
function textAt(c: ColumnDescriptor, charset: Charset): TextAt | undefined {
  const cs = charsetById(c.charset);
  if (cs.id === CS_OCTETS || (c.type !== SqlType.varying && c.type !== SqlType.text)) return undefined;
  const decode = textDecoder(cs, charset);
  if (c.type === SqlType.varying) return (buf, at) => decode(buf, at + 4, at + 4 + buf.readInt32BE(at));
  const length = c.length;
  if (cs.bytesPerChar === 1) return (buf, at) => decode(buf, at, at + length);
  const chars = Math.floor(length / cs.bytesPerChar);
  return (buf, at) => multiByteChar(decode, buf, at, length, chars);
}

/** Beschreibung einer Spalte, soweit RowView sie braucht (Name für Fehlermeldungen und toObject). */
interface ViewColumn {
  name: string;
}

/**
 * Aktuelle Zeile eines RowReader. Dasselbe Objekt für alle Zeilen: Werte sind nur gültig, bis der Reader zur
 * nächsten Zeile geht. Getter nehmen den Spaltenindex (0 …); indexOf() findet ihn zum Namen. Typisierte Getter
 * werfen bei NULL (vorher isNull prüfen) und bei unpassendem Typ einen TypeError.
 */
export class RowView {
  readonly columns: readonly ViewColumn[];
  private buf: Buffer = Buffer.alloc(0);
  private offsets: Int32Array = NO_OFFSETS;
  private blobs: unknown[] | undefined;
  private rows = 0;
  private row = -1;
  private base = 0;
  private readonly n: number;
  private readonly kinds: Uint8Array;
  /** 10^-scale bei NUMERIC/DECIMAL, sonst 1. */
  private readonly divisors: Float64Array;
  /** Spalte ohne Skala und Subtyp (Ganzzahl, kein NUMERIC). */
  private readonly plain: Uint8Array;
  private readonly readers: FieldReader[];
  private readonly texts: Array<TextAt | undefined>;
  private textReaders: FieldReader[] | undefined;
  private readonly descriptors: readonly ColumnDescriptor[];
  private readonly charset: Charset;
  private readonly reader = new XdrReader();
  private readonly names: string[];

  /** @internal */
  constructor(columns: readonly ViewColumn[], descriptors: readonly ColumnDescriptor[], values: ValueOptions, charset: Charset) {
    this.columns = columns;
    this.descriptors = descriptors;
    this.charset = charset;
    this.n = descriptors.length;
    this.kinds = Uint8Array.from(descriptors, kindOf);
    this.divisors = Float64Array.from(descriptors, (c) => (c.scale < 0 ? 10 ** -c.scale : 1));
    this.plain = Uint8Array.from(descriptors, (c) => (c.scale === 0 && c.subType === 0 ? 1 : 0));
    this.readers = descriptors.map((c) => fieldReader(c, values, charset));
    this.texts = descriptors.map((c) => textAt(c, charset));
    this.names = columns.map((c) => c.name);
  }

  /** @internal Nächsten Block einsetzen; die Ansicht steht vor dessen erster Zeile. */
  load(batch: RawBatch): void {
    this.buf = batch.buf;
    this.offsets = batch.offsets;
    this.blobs = batch.blobs;
    this.rows = batch.rows;
    this.row = -1;
    this.base = -this.n;
    this.reader.reset(batch.buf, 0, batch.end);
  }

  /** Zur nächsten Zeile des aktuellen Blocks (RowReader.batches()); false am Ende des Blocks. */
  next(): boolean {
    if (this.row + 1 >= this.rows) return false;
    this.row++;
    this.base += this.n;
    return true;
  }

  /** Index der Spalte mit diesem Namen (bei doppelten Namen die erste), -1 wenn es keine gibt. */
  indexOf(name: string): number {
    return this.names.indexOf(name);
  }

  isNull(i: number): boolean {
    return this.offset(i) < 0;
  }

  /** Wert wie im Zeilenmodus (Wertoptionen des Aufrufs); BLOBs mit Inhalt. */
  getValue(i: number): unknown {
    const o = this.offset(i);
    if (o < 0) return null;
    if (this.blobs !== undefined && this.kinds[i] === K_BLOB) return this.blobs[this.base + i];
    this.reader.pos = o;
    return this.readers[i](this.reader);
  }

  /** Zahl: Ganzzahl- und Gleitkommatypen, NUMERIC/DECIMAL, DECFLOAT (über |2^53| gerundet). Text wird nicht umgewandelt. */
  getNumber(i: number): number {
    const o = this.valueOffset(i);
    const buf = this.buf;
    switch (this.kinds[i]) {
      case K_INT32:
        return buf.readInt32BE(o) / this.divisors[i];
      case K_INT64:
        return (buf.readInt32BE(o) * 4294967296 + buf.readUInt32BE(o + 4)) / this.divisors[i];
      case K_INT128:
        return Number(this.int128(o)) / this.divisors[i];
      case K_DOUBLE:
        return buf.readDoubleBE(o);
      case K_FLOAT:
        return buf.readFloatBE(o);
      default: {
        // nur DECFLOAT und übrige Zahlentypen über ihre Textform, nicht Text, BOOLEAN oder Datum
        if (this.kinds[i] !== K_OTHER) throw this.typeError(i, 'Zahl');
        const text = this.text(i, o);
        const n = typeof text === 'string' && text.trim() !== '' ? Number(text) : Number.NaN;
        if (Number.isNaN(n) && text !== 'NaN') throw this.typeError(i, 'Zahl');
        return n;
      }
    }
  }

  /** Ganzzahl als bigint (SMALLINT bis INT128, ohne Skala). */
  getBigInt(i: number): bigint {
    const o = this.valueOffset(i);
    if (this.plain[i] === 1) {
      switch (this.kinds[i]) {
        case K_INT32:
          return BigInt(this.buf.readInt32BE(o));
        case K_INT64:
          return this.buf.readBigInt64BE(o);
        case K_INT128:
          return this.int128(o);
      }
    }
    const kind = this.kinds[i];
    if (kind !== K_INT32 && kind !== K_INT64 && kind !== K_INT128 && kind !== K_OTHER) throw this.typeError(i, 'Ganzzahl');
    const text = this.text(i, o);
    if (typeof text !== 'string' || !INTEGER.test(text)) throw this.typeError(i, 'Ganzzahl');
    return BigInt(text);
  }

  /** Text: CHAR, VARCHAR, Text-BLOB; andere Typen in ihrer Textform (z. B. DATE als 2024-02-29). */
  getString(i: number): string {
    const o = this.valueOffset(i);
    const kind = this.kinds[i];
    if (kind === K_TEXT) return (this.texts[i] as TextAt)(this.buf, o);
    const v = kind === K_BLOB ? this.getValue(i) : this.text(i, o);
    if (typeof v === 'string') return v;
    if (typeof v === 'boolean') return String(v);
    throw this.typeError(i, 'Text');
  }

  getBoolean(i: number): boolean {
    const o = this.valueOffset(i);
    if (this.kinds[i] !== K_BOOL) throw this.typeError(i, 'BOOLEAN');
    return this.buf[o] !== 0;
  }

  /** DATE und TIMESTAMP als lokales Date mit derselben Wandzeit; TIMESTAMP WITH TIME ZONE als Zeitpunkt (UTC). */
  getDate(i: number): Date {
    const o = this.valueOffset(i);
    const buf = this.buf;
    switch (this.kinds[i]) {
      case K_DATE:
        return timestampToLocalDate(buf.readInt32BE(o), 0);
      case K_TIMESTAMP:
        return timestampToLocalDate(buf.readInt32BE(o), buf.readUInt32BE(o + 4));
      case K_TIMESTAMP_TZ:
        return timestampToUtcDate(buf.readInt32BE(o), buf.readUInt32BE(o + 4));
      default:
        throw this.typeError(i, 'Datum');
    }
  }

  /** Alle Werte der Zeile als Array (wie rowMode 'arrays'). */
  toArray(): unknown[] {
    const row = new Array<unknown>(this.n);
    for (let i = 0; i < this.n; i++) row[i] = this.getValue(i);
    return row;
  }

  /** Alle Werte der Zeile als Objekt (wie rowMode 'objects'). */
  toObject(): Record<string, unknown> {
    return rowObject(this.names, this.toArray());
  }

  private offset(i: number): number {
    if (this.row < 0 || i >>> 0 !== i || i >= this.n) {
      if (this.row < 0) throw new Error('Keine aktuelle Zeile');
      throw new RangeError(`Spaltenindex ${i} außerhalb von 0 … ${this.n - 1}`);
    }
    return this.offsets[this.base + i];
  }

  /** Position des Werts; wirft bei NULL. */
  private valueOffset(i: number): number {
    const o = this.offset(i);
    if (o < 0) throw new TypeError(`Spalte ${this.names[i]} ist NULL (vorher isNull prüfen)`);
    return o;
  }

  private int128(o: number): bigint {
    return (this.buf.readBigInt64BE(o) << 64n) | this.buf.readBigUInt64BE(o + 8);
  }

  /** Wert in Textform (TEXT_VALUES). */
  private text(i: number, o: number): unknown {
    this.textReaders ??= this.descriptors.map((c) => fieldReader(c, TEXT_VALUES, this.charset));
    this.reader.pos = o;
    return this.textReaders[i](this.reader);
  }

  private typeError(i: number, expected: string): TypeError {
    return new TypeError(`Spalte ${this.names[i]}: ${expected} erwartet`);
  }
}
