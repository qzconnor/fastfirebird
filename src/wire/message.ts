// Nachrichten für Parameter und Ergebniszeilen.
//
// Beschreibung als BLR (Aufbau wie src/remote/client/BlrFromMessage.cpp: je Feld Typ plus blr_short für den
// NULL-Indikator; vom Server gelesen in src/remote/parser.cpp: parse_format).
// Daten ab Protokoll 13 gepackt (src/remote/protocol.cpp: xdr_packed_message): NULL-Bitmap mit einem Bit je
// Feld (auf 4 Byte aufgefüllt), danach nur die Nicht-NULL-Werte im XDR-Format (src/common/xdr.cpp: xdr_datum):
// SMALLINT/INTEGER/DATE/TIME je 4 Byte, BIGINT 8, INT128 16 (höherwertige Hälfte zuerst), FLOAT/DOUBLE IEEE
// big-endian, DECFLOAT als Bitmuster big-endian, CHAR feste Länge, VARCHAR Länge + Bytes, BOOLEAN 1 Byte,
// TIMESTAMP Datum + Zeit, Zeitzonentypen zusätzlich Zonenkennung (und bei *_EX den Abstand in Minuten),
// BLOB-ID als xdr_quad. Kurze Werte und Byte-Ketten jeweils auf 4 Byte aufgefüllt.

import { type Charset, CS_OCTETS, CS_UTF8, charsetById, textDecoder } from '../types/charsets.ts';
import {
  dateToMjd,
  dateToTimeUnits,
  formatDate,
  formatTime,
  formatTimestamp,
  MJD_UNIX_EPOCH,
  timestampToEpochMs,
  timestampToLocalDate,
  timestampToUtcDate,
  timeZoneName,
  utcDateToMjd,
  utcDateToTimeUnits,
} from '../types/datetime.ts';
import { DECIMAL64, DECIMAL128, decFloatToString, decodeDecFloat } from '../types/decfloat.ts';
import type { ColumnDescriptor } from './describe.ts';
import {
  blr_begin,
  blr_blob2,
  blr_bool,
  blr_d_float,
  blr_dec64,
  blr_dec128,
  blr_double,
  blr_end,
  blr_eoc,
  blr_ex_time_tz,
  blr_ex_timestamp_tz,
  blr_float,
  blr_int64,
  blr_int128,
  blr_long,
  blr_message,
  blr_quad,
  blr_short,
  blr_sql_date,
  blr_sql_time,
  blr_sql_time_tz,
  blr_text,
  blr_text2,
  blr_timestamp,
  blr_timestamp_tz,
  blr_varying2,
  blr_version5,
  SqlType,
} from './protocol.ts';
import type { XdrReader } from './xdr-reader.ts';
import type { XdrWriter } from './xdr-writer.ts';

// --- Darstellung der Werte ---------------------------------------------------------------------------------

export interface ValueOptions {
  /** BIGINT: 'auto' = number bis einschließlich ±2^53, darüber bigint; 'bigint' immer; 'string' als Dezimaltext. */
  bigint: 'auto' | 'bigint' | 'string';
  /** INT128 ohne Skala. */
  int128: 'string' | 'bigint';
  /** NUMERIC/DECIMAL: 'number' (gerundet), 'string' (genau `scale` Nachkommastellen) oder { value, scale }. */
  numeric: 'number' | 'string' | 'scaled';
  /** DECFLOAT: Text nach to-scientific-string (verlustfrei) oder Objekt mit Vorzeichen, Koeffizient, Exponent. */
  decfloat: 'string' | 'object';
  /**
   * DATE, TIME, TIMESTAMP und Zeitzonentypen:
   * 'date': DATE/TIMESTAMP als Date (Wandzeit lokal gelesen), TIME als Text;
   * 'epoch': Millisekunden (Wandzeit als UTC gelesen; TIME seit Mitternacht), Bruchteile als Nachkommastellen;
   * 'string': "YYYY-MM-DD", "HH:MM:SS.ffff", "YYYY-MM-DDTHH:MM:SS.ffff" mit voller Auflösung (100 µs).
   * Zeitzonentypen immer als { utc, timeZone } mit `utc` in der gewählten Form (bei 'date' ein Date als Zeitpunkt).
   */
  dateTime: 'date' | 'epoch' | 'string';
  /**
   * BLOB-Spalten: 'content' lädt den Inhalt nach dem Fetch (Text-BLOB als string, sonst Buffer); 'id' liefert eine
   * BlobId, deren Inhalt sich mit Attachment.openBlob als Datenstrom lesen lässt.
   */
  blob?: 'content' | 'id';
}

export const DEFAULT_VALUE_OPTIONS: Readonly<ValueOptions> = Object.freeze({
  bigint: 'auto',
  int128: 'string',
  numeric: 'number',
  decfloat: 'string',
  dateTime: 'date',
  blob: 'content',
});

/** Wert mit Zeitzone: Zeitpunkt in UTC und Zone (Region oder "+hh:mm"). */
export interface ZonedValue<T = Date | number | string> {
  utc: T;
  timeZone: string;
}

/** Skalierter Ganzzahlwert (NUMERIC/DECIMAL mit numeric: 'scaled'). */
export interface ScaledInteger {
  value: bigint;
  scale: number;
}

/** BLOB-Kennung in einer Ergebniszeile; der Inhalt wird nach dem Fetch nachgeladen. */
export class BlobId {
  readonly id: bigint;
  readonly subType: number;
  readonly charset: number;
  constructor(id: bigint, subType: number, charset: number) {
    this.id = id;
    this.subType = subType;
    this.charset = charset;
  }
}

// --- BLR ------------------------------------------------------------------------------------------------------

/** Typangaben eines Felds in der Nachricht (aus der Beschreibung oder für Parameter selbst gewählt). */
export interface MessageField {
  type: number;
  scale: number;
  /** Bytes bei CHAR/VARCHAR. */
  length: number;
  /** Zeichensatz mit Sortierfolge (Text) bzw. Zeichensatz (BLOB). */
  charset: number;
  /** BLOB-Subtyp. */
  subType: number;
}

/** BLR-Beschreibung einer Nachricht (Nummer 0) mit Wert und NULL-Indikator je Feld. */
export function buildBlr(fields: readonly MessageField[]): Buffer {
  if (fields.length === 0) return Buffer.alloc(0);
  const out: number[] = [blr_version5, blr_begin, blr_message, 0];
  const count = fields.length * 2;
  out.push(count & 0xff, count >> 8);
  const u16 = (n: number) => out.push(n & 0xff, (n >> 8) & 0xff);
  for (const f of fields) {
    switch (f.type) {
      case SqlType.varying:
        out.push(blr_varying2);
        u16(f.charset);
        u16(f.length);
        break;
      case SqlType.text:
        out.push(blr_text2);
        u16(f.charset);
        u16(f.length);
        break;
      case SqlType.dec16:
        out.push(blr_dec64);
        break;
      case SqlType.dec34:
        out.push(blr_dec128);
        break;
      case SqlType.int128:
        out.push(blr_int128, f.scale & 0xff);
        break;
      case SqlType.double:
        out.push(blr_double);
        break;
      case SqlType.float:
        out.push(blr_float);
        break;
      case SqlType.dFloat:
        out.push(blr_d_float);
        break;
      case SqlType.date:
        out.push(blr_sql_date);
        break;
      case SqlType.time:
        out.push(blr_sql_time);
        break;
      case SqlType.timeTz:
        out.push(blr_sql_time_tz);
        break;
      case SqlType.timeTzEx:
        out.push(blr_ex_time_tz);
        break;
      case SqlType.timestamp:
        out.push(blr_timestamp);
        break;
      case SqlType.timestampTz:
        out.push(blr_timestamp_tz);
        break;
      case SqlType.timestampTzEx:
        out.push(blr_ex_timestamp_tz);
        break;
      case SqlType.blob:
        out.push(blr_blob2);
        u16(f.subType);
        u16(f.charset);
        break;
      case SqlType.array:
        out.push(blr_quad, 0);
        break;
      case SqlType.long:
        out.push(blr_long, f.scale & 0xff);
        break;
      case SqlType.short:
        out.push(blr_short, f.scale & 0xff);
        break;
      case SqlType.int64:
        out.push(blr_int64, f.scale & 0xff);
        break;
      case SqlType.quad:
        out.push(blr_quad, f.scale & 0xff);
        break;
      case SqlType.boolean:
        out.push(blr_bool);
        break;
      case SqlType.null:
        out.push(blr_text);
        u16(f.length);
        break;
      default:
        throw new TypeError(`Datentyp ${f.type} wird nicht unterstützt`);
    }
    out.push(blr_short, 0);
  }
  out.push(blr_end, blr_eoc);
  return Buffer.from(out);
}

/** Größe und Ausrichtung eines Felds im Nachrichtenpuffer des Servers (dsc.h: type_alignments, Typgrößen). */
function fieldLayout(f: MessageField): [size: number, align: number] {
  switch (f.type) {
    case SqlType.varying:
      return [f.length + 2, 2];
    case SqlType.text:
    case SqlType.null:
      return [f.length, 1];
    case SqlType.short:
      return [2, 2];
    case SqlType.long:
    case SqlType.float:
    case SqlType.date:
    case SqlType.time:
      return [4, 4];
    case SqlType.int64:
    case SqlType.double:
    case SqlType.dFloat:
    case SqlType.dec16:
      return [8, 8];
    case SqlType.int128:
    case SqlType.dec34:
      return [16, 8];
    case SqlType.timestamp:
    case SqlType.blob:
    case SqlType.array:
    case SqlType.quad:
    case SqlType.timeTz:
    case SqlType.timeTzEx:
      return [8, 4];
    case SqlType.timestampTz:
    case SqlType.timestampTzEx:
      return [12, 4];
    case SqlType.boolean:
      return [1, 1];
    default:
      throw new TypeError(`Datentyp ${f.type} wird nicht unterstützt`);
  }
}

/**
 * Länge der Nachricht zur BLR aus buildBlr, wie der Server sie berechnet (MsgMetadata::makeOffsets,
 * fb_utils::sqlTypeToDsc): je Feld Wert (ausgerichtet) und NULL-Indikator (2 Byte, ausgerichtet). op_batch_create
 * verlangt sie genau (InternalMessageBuffer: "Invalid message length"). `aligned`: auf 8 Byte aufgerundet, so legt
 * der Server die Nachrichten im Batch-Puffer ab (protocol.cpp: rsr_batch_size, FB_ALIGNMENT).
 */
export function messageLength(fields: readonly MessageField[]): { length: number; aligned: number } {
  let offset = 0;
  for (const f of fields) {
    const [size, align] = fieldLayout(f);
    offset = (offset + align - 1) & ~(align - 1);
    offset += size;
    offset = (offset + 1) & ~1;
    offset += 2;
  }
  return { length: offset, aligned: (offset + 7) & ~7 };
}

// --- Zeilen dekodieren ------------------------------------------------------------------------------------------

export type FieldReader = (r: XdrReader) => unknown;

/** Skalierte Ganzzahl als Dezimaltext mit genau -scale Nachkommastellen. */
export function scaledToString(value: number | bigint, scale: number): string {
  if (scale >= 0) {
    const s = value.toString();
    return scale === 0 || (typeof value === 'bigint' ? value === 0n : value === 0) ? s : s + '0'.repeat(scale);
  }
  const negative = value < 0;
  let digits = (negative ? -value : value).toString();
  const n = -scale;
  if (digits.length <= n) digits = '0'.repeat(n - digits.length + 1) + digits;
  return `${negative ? '-' : ''}${digits.slice(0, digits.length - n)}.${digits.slice(digits.length - n)}`;
}

const POW10 = Array.from({ length: 23 }, (_, i) => 10 ** i);

export function numericOf(value: bigint | number, scale: number, o: ValueOptions): unknown {
  switch (o.numeric) {
    case 'string':
      return scaledToString(value, scale);
    case 'scaled':
      return { value: BigInt(value), scale } satisfies ScaledInteger;
    default:
      if (typeof value === 'number' && Number.isSafeInteger(value) && -scale < POW10.length) {
        return scale < 0 ? value / POW10[-scale] : value * POW10[scale];
      }
      return Number(scaledToString(value, scale));
  }
}

/** hi·2^32 + lo liegt in [-2^53, 2^53] und ist damit als number exakt. */
const fitsNumber = (hi: number, lo: number) => hi >= -0x200000 && (hi < 0x200000 || (hi === 0x200000 && lo === 0));

export function bigintOf(hi: number, lo: number, o: ValueOptions): unknown {
  if (o.bigint === 'auto' && fitsNumber(hi, lo)) return hi * 4294967296 + lo;
  const v = (BigInt(hi) << 32n) | BigInt(lo);
  return o.bigint === 'string' ? v.toString() : v;
}

function readInt128(r: XdrReader): bigint {
  r.need(16);
  const hi = r.buf.readBigInt64BE(r.pos);
  const lo = r.buf.readBigUInt64BE(r.pos + 8);
  r.pos += 16;
  return (hi << 64n) | lo;
}

function readBits(r: XdrReader, bytes: 8 | 16): bigint {
  r.need(bytes);
  let v = r.buf.readBigUInt64BE(r.pos);
  if (bytes === 16) v = (v << 64n) | r.buf.readBigUInt64BE(r.pos + 8);
  r.pos += bytes;
  return v;
}

function zoned<T>(utc: T, zone: number): ZonedValue<T> {
  return { utc, timeZone: timeZoneName(zone) };
}

function timeValue(units: number, o: ValueOptions): unknown {
  return o.dateTime === 'epoch' ? units / 10 : formatTime(units);
}

function timestampValue(mjd: number, units: number, o: ValueOptions): unknown {
  switch (o.dateTime) {
    case 'string':
      return formatTimestamp(mjd, units);
    case 'epoch':
      return timestampToEpochMs(mjd, units);
    default:
      return timestampToLocalDate(mjd, units);
  }
}

function utcTimestampValue(mjd: number, units: number, o: ValueOptions): unknown {
  switch (o.dateTime) {
    case 'string':
      return formatTimestamp(mjd, units);
    case 'epoch':
      return timestampToEpochMs(mjd, units);
    default:
      return timestampToUtcDate(mjd, units);
  }
}

/**
 * CHAR(n) in einem Mehrbyte-Zeichensatz kommt mit n × Höchstbytes je Zeichen; aufgefüllt wird mit Leerzeichen.
 * Ergebnis wie bei Einbyte-Sätzen: genau n Zeichen (Codepoints), also überzählige Füllzeichen entfernen.
 */
export function multiByteChar(
  decode: (b: Buffer, s: number, e: number) => string,
  buf: Buffer,
  start: number,
  length: number,
  chars: number,
): string {
  let end = start + length;
  while (end > start && buf[end - 1] === 0x20) end--;
  const s = decode(buf, start, end);
  let n = s.length;
  // Nur Mehrbytezeichen können Ersatzpaare sein; bei reinem ASCII ist die Länge gleich der Byte-Zahl.
  if (n !== end - start) {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) n--;
    }
  }
  return n < chars ? s + ' '.repeat(chars - n) : s;
}

function fixedCharReader(decode: (b: Buffer, s: number, e: number) => string, length: number, cs: Charset): FieldReader {
  if (cs.bytesPerChar === 1) {
    return (r) => {
      const start = r.fixed(length);
      return decode(r.buf, start, start + length);
    };
  }
  const chars = Math.floor(length / cs.bytesPerChar);
  return (r) => {
    const start = r.fixed(length);
    return multiByteChar(decode, r.buf, start, length, chars);
  };
}

/** Leser für ein Feld nach seiner Beschreibung. */
export function fieldReader(c: ColumnDescriptor, o: ValueOptions, connectionCharset: Charset): FieldReader {
  const scale = c.scale;
  // NUMERIC/DECIMAL erkennt man am Subtyp (1 bzw. 2), auch bei Skala 0 (z. B. NUMERIC(9,0))
  const plain = scale === 0 && c.subType === 0;
  switch (c.type) {
    case SqlType.short:
    case SqlType.long:
      if (plain) return (r) => r.int32();
      return (r) => numericOf(r.int32(), scale, o);
    case SqlType.int64:
      if (plain) return (r) => bigintOf(r.int32(), r.uint32(), o);
      return (r) => {
        const hi = r.int32();
        const lo = r.uint32();
        return numericOf(fitsNumber(hi, lo) ? hi * 4294967296 + lo : (BigInt(hi) << 32n) | BigInt(lo), scale, o);
      };
    case SqlType.int128:
      if (plain) return o.int128 === 'bigint' ? (r) => readInt128(r) : (r) => readInt128(r).toString();
      return (r) => numericOf(readInt128(r), scale, o);
    case SqlType.float:
      return (r) => r.float();
    case SqlType.double:
    case SqlType.dFloat:
      return (r) => r.double();
    case SqlType.dec16:
    case SqlType.dec34: {
      const f = c.type === SqlType.dec16 ? DECIMAL64 : DECIMAL128;
      const bytes = c.type === SqlType.dec16 ? 8 : 16;
      if (o.decfloat === 'object') return (r) => decodeDecFloat(readBits(r, bytes), f);
      return (r) => decFloatToString(decodeDecFloat(readBits(r, bytes), f));
    }
    case SqlType.boolean:
      return (r) => r.buf[r.fixed(1)] !== 0;
    case SqlType.text: {
      const cs = charsetById(c.charset);
      const length = c.length;
      if (cs.id === CS_OCTETS)
        return (r) => {
          const start = r.fixed(length);
          return Buffer.from(r.buf.subarray(start, start + length));
        };
      return fixedCharReader(textDecoder(cs, connectionCharset), length, cs);
    }
    case SqlType.varying: {
      const cs = charsetById(c.charset);
      if (cs.id === CS_OCTETS)
        return (r) => {
          const n = r.int32();
          const start = r.fixed(n);
          return Buffer.from(r.buf.subarray(start, start + n));
        };
      const decode = textDecoder(cs, connectionCharset);
      return (r) => {
        const n = r.int32();
        const start = r.fixed(n);
        return decode(r.buf, start, start + n);
      };
    }
    case SqlType.date:
      if (o.dateTime === 'string') return (r) => formatDate(r.int32());
      if (o.dateTime === 'epoch') return (r) => (r.int32() - MJD_UNIX_EPOCH) * 86400000;
      return (r) => timestampToLocalDate(r.int32(), 0);
    case SqlType.time:
      return (r) => timeValue(r.uint32(), o);
    case SqlType.timestamp:
      return (r) => timestampValue(r.int32(), r.uint32(), o);
    case SqlType.timeTz:
      return (r) => {
        const t = r.uint32();
        return zoned(timeValue(t, o), r.int32() & 0xffff);
      };
    case SqlType.timeTzEx:
      return (r) => {
        const t = r.uint32();
        const zone = r.int32() & 0xffff;
        r.int32(); // Abstand in Minuten; die Zone genügt
        return zoned(timeValue(t, o), zone);
      };
    case SqlType.timestampTz:
      return (r) => {
        const d = r.int32();
        const t = r.uint32();
        return zoned(utcTimestampValue(d, t, o), r.int32() & 0xffff);
      };
    case SqlType.timestampTzEx:
      return (r) => {
        const d = r.int32();
        const t = r.uint32();
        const zone = r.int32() & 0xffff;
        r.int32();
        return zoned(utcTimestampValue(d, t, o), zone);
      };
    case SqlType.blob: {
      const { subType, charset } = c;
      return (r) => new BlobId(r.int64(), subType, charset);
    }
    case SqlType.array:
    case SqlType.quad:
      return (r) => r.int64();
    case SqlType.null:
      return (r) => {
        r.fixed(c.length);
        return null;
      };
    default:
      throw new TypeError(`Datentyp ${c.type} wird nicht unterstützt`);
  }
}

/** Dekodiert eine gepackte Zeile zu einem Array von Werten. */
export function createRowDecoder(
  columns: readonly ColumnDescriptor[],
  o: ValueOptions,
  connectionCharset: Charset,
): (r: XdrReader) => unknown[] {
  const readers = columns.map((c) => fieldReader(c, o, connectionCharset));
  const count = columns.length;
  const bitmapBytes = (count + 7) >> 3;
  return (r) => {
    const bitmap = r.fixed(bitmapBytes);
    const buf = r.buf;
    const row = new Array<unknown>(count);
    for (let i = 0; i < count; i++) {
      row[i] = buf[bitmap + (i >> 3)] & (1 << (i & 7)) ? null : readers[i](r);
    }
    return row;
  };
}

// --- Parameter binden -----------------------------------------------------------------------------------------

/** Parameterwert mit gewähltem Nachrichtenfeld. `upload`: Inhalt für einen neuen BLOB, dessen ID `value` wird. */
export interface BoundParameter {
  field: MessageField;
  value: unknown;
  upload?: Buffer | AsyncIterable<Uint8Array>;
}

const isAsyncIterable = (v: unknown): v is AsyncIterable<Uint8Array> =>
  typeof v === 'object' && v !== null && typeof (v as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function';

const MAX_VARCHAR = 32765;

const fieldOf = (c: ColumnDescriptor): MessageField => ({
  type: c.type,
  scale: c.scale,
  length: c.length,
  charset: c.charset,
  subType: c.subType,
});

function textField(bytes: Buffer, charset: number): BoundParameter {
  if (bytes.length > MAX_VARCHAR) throw new RangeError(`Parameter zu lang (${bytes.length} Bytes, höchstens ${MAX_VARCHAR})`);
  return { field: { type: SqlType.varying, scale: 0, length: Math.max(bytes.length, 1), charset, subType: 0 }, value: bytes };
}

const asText = (s: string) => textField(Buffer.from(s, 'utf8'), CS_UTF8);

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

const isExactType = (t: number) => t === SqlType.short || t === SqlType.long || t === SqlType.int64 || t === SqlType.int128;

function integerField(v: bigint, scale: number, int128: boolean): BoundParameter {
  if (v >= INT32_MIN && v <= INT32_MAX)
    return { field: { type: SqlType.long, scale, length: 4, charset: 0, subType: 0 }, value: Number(v) };
  if (v >= INT64_MIN && v <= INT64_MAX) return { field: { type: SqlType.int64, scale, length: 8, charset: 0, subType: 0 }, value: v };
  if (int128) return { field: { type: SqlType.int128, scale, length: 16, charset: 0, subType: 0 }, value: v };
  return asText(scaledToString(v, scale));
}

/** Gemeinsame Feldbeschreibungen für Ganzzahlen je Typ und Skala (werden nie verändert). */
const integerFields = new Map<number, MessageField>();
function sharedIntegerField(type: number, scale: number): MessageField {
  const key = type * 256 + scale + 128;
  let f = integerFields.get(key);
  if (!f) {
    f = { type, scale, length: type === SqlType.long ? 4 : 8, charset: 0, subType: 0 };
    integerFields.set(key, f);
  }
  return f;
}

/** Sichere Ganzzahl (Number.isSafeInteger) als LONG oder INT64 mit Skala, ohne Umweg über bigint. */
function safeIntegerField(v: number, scale: number): BoundParameter {
  return { field: sharedIntegerField(v >= INT32_MIN && v <= INT32_MAX ? SqlType.long : SqlType.int64, scale), value: v };
}

/**
 * Bis hierhin trifft Math.round(v · 10^k) sicher die skalierte Ganzzahl m (siehe decimalToScaled): v weicht um
 * höchstens ulp(v)/2 ≤ |v|·2^-53 von m/10^k ab, mal 10^k also um ≤ |m|·2^-53 ≤ 1/8, dazu die Rundung des Produkts
 * (≤ ulp(2^50)/2 = 1/8); zusammen sicher unter 1/2.
 */
const FAST_SCALED_LIMIT = 2 ** 50;

const dateField = (type: number, value: unknown): BoundParameter => ({
  field: { type, scale: 0, length: 0, charset: 0, subType: 0 },
  value,
});

/**
 * Zahl als skalierte Ganzzahl, wenn ihre kürzeste Dezimalform (String(v), so ginge sie sonst als Text an den Server)
 * höchstens -scale Nachkommastellen hat; sonst undefined.
 */
function decimalToScaled(v: number, scale: number): bigint | number | undefined {
  // Schnellweg ohne Text: m = round(v · 10^k) mit m / 10^k === v heißt, v ist die nächste Gleitkommazahl zu
  // m / 10^k; dann hat auch String(v) (kürzeste Form, die wieder v ergibt) höchstens k Nachkommastellen. Umgekehrt
  // trifft round(v · 10^k) bei |m| < 2^50 sicher m. Exponentenform (z. B. 1e-7) geht hier ebenfalls genau.
  const k = -scale;
  if (k < POW10.length) {
    const m = Math.round(v * POW10[k]);
    if (Math.abs(m) < FAST_SCALED_LIMIT) return m / POW10[k] === v ? m : undefined;
  }
  const str = String(v);
  if (str.includes('e')) return undefined;
  const dot = str.indexOf('.');
  const fraction = dot < 0 ? 0 : str.length - dot - 1;
  if (fraction > -scale) return undefined;
  const digits = dot < 0 ? str : str.slice(0, dot) + str.slice(dot + 1);
  return BigInt(digits) * 10n ** BigInt(-scale - fraction);
}

/** UTC-Zone für Date-Werte bei Zeitzonentypen (src/include/firebird/TimeZones.h: fb_tzid_utc). */
const ZONE_UTC = 64909;

/**
 * JS-Werte den beschriebenen Parametern zuordnen. Wo der Wert nicht verlustfrei in den beschriebenen Typ passt
 * (z. B. Dezimalbruch für NUMERIC, Text für DATE), geht er als Text und der Server wandelt ihn um.
 */
export function bindParameters(inputs: readonly ColumnDescriptor[], values: readonly unknown[], supportsInt128: boolean): BoundParameter[] {
  if (values.length !== inputs.length) throw new RangeError(`Anweisung erwartet ${inputs.length} Parameter, übergeben: ${values.length}`);
  return inputs.map((c, i) => bindOne(c, values[i], supportsInt128, i + 1));
}

function bindOne(c: ColumnDescriptor, v: unknown, int128: boolean, position: number): BoundParameter {
  if (v === null || v === undefined) {
    const field = fieldOf(c);
    if (c.type === SqlType.null) field.length = 0;
    return { field, value: null };
  }
  const t = c.type;
  if (t === SqlType.blob && (typeof v === 'string' || v instanceof Uint8Array)) {
    const data = typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    return { field: fieldOf(c), value: 0n, upload: data };
  }
  if (t === SqlType.blob && v instanceof BlobId) return { field: fieldOf(c), value: v.id };
  // Datenstrom (z. B. Readable) als neuer BLOB, ohne ihn ganz im Speicher zu halten
  if (t === SqlType.blob && isAsyncIterable(v)) return { field: fieldOf(c), value: 0n, upload: v };
  switch (typeof v) {
    case 'number': {
      if (t === SqlType.double || t === SqlType.float || t === SqlType.dFloat) return { field: fieldOf(c), value: v };
      const textual = t === SqlType.text || t === SqlType.varying || t === SqlType.dec16 || t === SqlType.dec34;
      if (Number.isSafeInteger(v)) {
        // Ganzzahl in einen Ganzzahltyp mit Skala: genau skalieren
        if (isExactType(t)) {
          const k = 0 - c.scale; // nicht -c.scale: -0 als Index wäre ein langsamer Zugriff
          const scaled = k < POW10.length ? v * POW10[k] : Number.NaN;
          if (Number.isSafeInteger(scaled)) return safeIntegerField(scaled, c.scale);
          return integerField(BigInt(v) * 10n ** BigInt(-c.scale), c.scale, int128);
        }
        if (textual) return asText(String(v));
        return safeIntegerField(v, 0);
      }
      // Dezimalbruch, dessen kürzeste Dezimalform in die Skala passt (z. B. 12.5 → NUMERIC(18,4)): genau skaliert
      if (isExactType(t) && c.scale < 0 && Number.isFinite(v)) {
        const scaled = decimalToScaled(v, c.scale);
        if (typeof scaled === 'number') return safeIntegerField(scaled, c.scale);
        if (scaled !== undefined) return integerField(scaled, c.scale, int128);
      }
      // sonst als Text, damit der Server genau rundet (z. B. 1.005 → NUMERIC(9,2))
      if (Number.isFinite(v) && (textual || isExactType(t))) return asText(String(v));
      return { field: { type: SqlType.double, scale: 0, length: 8, charset: 0, subType: 0 }, value: v };
    }
    case 'bigint':
      if (isExactType(t)) {
        const scaled = c.scale < 0 ? v * 10n ** BigInt(-c.scale) : v;
        return integerField(scaled, c.scale, int128);
      }
      if (t === SqlType.text || t === SqlType.varying || t === SqlType.dec16 || t === SqlType.dec34) return asText(v.toString());
      return integerField(v, 0, int128);
    case 'string':
      return asText(v);
    case 'boolean':
      return { field: { type: SqlType.boolean, scale: 0, length: 1, charset: 0, subType: 0 }, value: v };
    case 'object':
      if (v instanceof Date) {
        if (Number.isNaN(v.getTime())) throw new RangeError(`Parameter ${position}: ungültiges Datum`);
        switch (t) {
          case SqlType.date:
            return dateField(SqlType.date, dateToMjd(v));
          case SqlType.time:
            return dateField(SqlType.time, dateToTimeUnits(v));
          case SqlType.timeTz:
          case SqlType.timeTzEx:
            return dateField(SqlType.timeTz, [utcDateToTimeUnits(v), ZONE_UTC]);
          case SqlType.timestampTz:
          case SqlType.timestampTzEx:
            return dateField(SqlType.timestampTz, [utcDateToMjd(v), utcDateToTimeUnits(v), ZONE_UTC]);
          default:
            return dateField(SqlType.timestamp, [dateToMjd(v), dateToTimeUnits(v)]);
        }
      }
      if (v instanceof Uint8Array) return textField(Buffer.from(v.buffer, v.byteOffset, v.byteLength), CS_OCTETS);
      break;
  }
  throw new TypeError(
    `Parameter ${position}: Wert vom Typ ${typeof v === 'object' ? v.constructor?.name : typeof v} wird nicht unterstützt`,
  );
}

/**
 * Gepackte Nachricht aus gebundenen Parametern schreiben (NULL-Bitmap, dann Werte). `fields`: abweichende Felder
 * (Batch: ein Format für alle Zeilen), sonst das Feld je Parameter.
 */
export function writeMessage(w: XdrWriter, params: readonly BoundParameter[], fields?: readonly MessageField[]): void {
  const bitmap = Buffer.alloc((params.length + 7) >> 3);
  for (let i = 0; i < params.length; i++) if (params[i].value === null) bitmap[i >> 3] |= 1 << (i & 7);
  w.fixed(bitmap);
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p.value !== null) writeValue(w, fields ? fields[i] : p.field, p.value);
  }
}

const TRUE = Buffer.from([1]);
const FALSE = Buffer.from([0]);

function writeValue(w: XdrWriter, f: MessageField, v: unknown): void {
  switch (f.type) {
    case SqlType.short:
    case SqlType.long:
      w.int32(v as number);
      return;
    case SqlType.int64:
      w.int64(v as bigint | number);
      return;
    case SqlType.int128: {
      const b = Buffer.allocUnsafe(16);
      const x = BigInt(v as bigint | number);
      b.writeBigInt64BE(BigInt.asIntN(64, x >> 64n), 0);
      b.writeBigUInt64BE(BigInt.asUintN(64, x), 8);
      w.raw(b);
      return;
    }
    case SqlType.float:
      w.float(v as number);
      return;
    case SqlType.double:
    case SqlType.dFloat:
      w.double(v as number);
      return;
    case SqlType.boolean:
      w.fixed(v ? TRUE : FALSE);
      return;
    case SqlType.varying: {
      const b = v as Buffer;
      w.int32(b.length);
      w.fixed(b);
      return;
    }
    case SqlType.text:
      w.fixed(v as Buffer, f.length, 0x20);
      return;
    case SqlType.date:
    case SqlType.time:
      w.int32(v as number);
      return;
    case SqlType.timestamp:
    case SqlType.timeTz:
    case SqlType.timestampTz:
      for (const n of v as number[]) w.int32(n);
      return;
    case SqlType.blob:
    case SqlType.quad:
    case SqlType.array:
      w.int64(v as bigint);
      return;
    case SqlType.dec16:
    case SqlType.dec34: {
      const bytes = f.type === SqlType.dec16 ? 8 : 16;
      const b = Buffer.allocUnsafe(bytes);
      const x = v as bigint;
      if (bytes === 8) b.writeBigUInt64BE(x, 0);
      else {
        b.writeBigUInt64BE(x >> 64n, 0);
        b.writeBigUInt64BE(BigInt.asUintN(64, x), 8);
      }
      w.raw(b);
      return;
    }
    default:
      throw new TypeError(`Datentyp ${f.type} als Parameter wird nicht unterstützt`);
  }
}
