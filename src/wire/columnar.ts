// Spaltenmodus (HANDOVER.md „Ausgabemodi“): alle Zeilen eines Ergebnisses spaltenweise in Typed Arrays, ohne
// Objekt je Zeile oder Wert. Zeichenketten bleiben Bytes (ein Puffer je Spalte mit Positionen) und werden erst
// beim Zugriff dekodiert.
//
// Darstellung je Typ:
//   SMALLINT, INTEGER                  int32     Int32Array
//   BIGINT                             int64     BigInt64Array
//   FLOAT, DOUBLE PRECISION            float64   Float64Array
//   NUMERIC/DECIMAL (bis BIGINT)       float64   Float64Array, wie ValueOptions.numeric 'number'
//   BOOLEAN                            boolean   Uint8Array (0/1)
//   DATE, TIMESTAMP                    date, timestamp   Float64Array, Millisekunden seit 1970 (Wandzeit als UTC,
//                                      wie ValueOptions.dateTime 'epoch'); getDate(i) liefert ein lokales Date
//   CHAR, VARCHAR (außer OCTETS)       string    Bytes + Positionen
//   alle anderen                       value     Array mit Werten wie im Zeilenmodus (ValueOptions gelten)
// NULL: `nulls[i] === 1`; `nulls` fehlt, wenn die Spalte keine NULLs enthält.

import { type Charset, CS_OCTETS, charsetById, textDecoder } from '../types/charsets.ts';
import { MJD_UNIX_EPOCH, timestampToLocalDate } from '../types/datetime.ts';
import type { ColumnDescriptor } from './describe.ts';
import type { RowStore } from './fetch.ts';
import { type FieldReader, fieldReader, multiByteChar, numericOf, type ValueOptions } from './message.ts';
import { SqlType } from './protocol.ts';
import { NEED_MORE, type XdrReader } from './xdr-reader.ts';

abstract class VectorBase {
  readonly length: number;
  /** 1 = NULL; undefined, wenn die Spalte keine NULLs enthält. */
  readonly nulls: Uint8Array | undefined;

  constructor(length: number, nulls: Uint8Array | undefined) {
    this.length = length;
    this.nulls = nulls;
  }

  isNull(i: number): boolean {
    return this.nulls !== undefined && this.nulls[i] === 1;
  }
}

export class Int32Vector extends VectorBase {
  readonly type = 'int32';
  readonly values: Int32Array;
  constructor(values: Int32Array, nulls: Uint8Array | undefined) {
    super(values.length, nulls);
    this.values = values;
  }
  get(i: number): number | null {
    return this.isNull(i) ? null : this.values[i];
  }
}

export class Int64Vector extends VectorBase {
  readonly type = 'int64';
  readonly values: BigInt64Array;
  constructor(values: BigInt64Array, nulls: Uint8Array | undefined) {
    super(values.length, nulls);
    this.values = values;
  }
  get(i: number): bigint | null {
    return this.isNull(i) ? null : this.values[i];
  }
}

export class Float64Vector extends VectorBase {
  readonly type = 'float64';
  readonly values: Float64Array;
  constructor(values: Float64Array, nulls: Uint8Array | undefined) {
    super(values.length, nulls);
    this.values = values;
  }
  get(i: number): number | null {
    return this.isNull(i) ? null : this.values[i];
  }
}

export class BooleanVector extends VectorBase {
  readonly type = 'boolean';
  /** 0 oder 1. */
  readonly values: Uint8Array;
  constructor(values: Uint8Array, nulls: Uint8Array | undefined) {
    super(values.length, nulls);
    this.values = values;
  }
  get(i: number): boolean | null {
    return this.isNull(i) ? null : this.values[i] === 1;
  }
}

/** DATE bzw. TIMESTAMP als Millisekunden seit 1970-01-01 (Wandzeit als UTC gelesen). */
export class EpochVector extends VectorBase {
  readonly type: 'date' | 'timestamp';
  readonly values: Float64Array;
  constructor(type: 'date' | 'timestamp', values: Float64Array, nulls: Uint8Array | undefined) {
    super(values.length, nulls);
    this.type = type;
    this.values = values;
  }
  get(i: number): number | null {
    return this.isNull(i) ? null : this.values[i];
  }
  /** Als lokales Date mit derselben Wandzeit (wie die Zeilenmodi mit dateTime 'date'). */
  getDate(i: number): Date | null {
    if (this.isNull(i)) return null;
    const ms = this.values[i];
    const days = Math.floor(ms / 86400000);
    return timestampToLocalDate(days + MJD_UNIX_EPOCH, Math.round((ms - days * 86400000) * 10));
  }
}

export class StringVector extends VectorBase {
  readonly type = 'string';
  /** Bytes aller Werte hintereinander; Wert i liegt in [offsets[i], offsets[i + 1]). */
  readonly data: Buffer;
  readonly offsets: Int32Array;
  private readonly decode: (buf: Buffer, start: number, end: number) => string;
  constructor(
    data: Buffer,
    offsets: Int32Array,
    nulls: Uint8Array | undefined,
    decode: (buf: Buffer, start: number, end: number) => string,
  ) {
    super(offsets.length - 1, nulls);
    this.data = data;
    this.offsets = offsets;
    this.decode = decode;
  }
  get(i: number): string | null {
    return this.isNull(i) ? null : this.decode(this.data, this.offsets[i], this.offsets[i + 1]);
  }
}

/** Übrige Typen: Werte wie im Zeilenmodus. */
export class ValueVector extends VectorBase {
  readonly type = 'value';
  readonly values: unknown[];
  constructor(values: unknown[], nulls: Uint8Array | undefined) {
    super(values.length, nulls);
    this.values = values;
  }
  get(i: number): unknown {
    return this.isNull(i) ? null : this.values[i];
  }
}

export type ColumnVector = Int32Vector | Int64Vector | Float64Vector | BooleanVector | EpochVector | StringVector | ValueVector;

export interface ColumnarData {
  rowCount: number;
  vectors: ColumnVector[];
}

// --- Aufbau beim Empfang ----------------------------------------------------------------------------------------

const C_VALUE = 0;
const C_INT32 = 1;
const C_INT64 = 2;
const C_NUM32 = 3;
const C_NUM64 = 4;
const C_DOUBLE = 5;
const C_FLOAT = 6;
const C_BOOL = 7;
const C_DATE = 8;
const C_TIMESTAMP = 9;
const C_VARYING = 10;
const C_TEXT = 11;

/** Typed Arrays liegen in Host-Byte-Reihenfolge; BIGINT wird auf Little-Endian-Hosts ohne BigInt geschrieben. */
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const FITS = (h: number, l: number) => h >= -2097152 && (h < 2097152 || (h === 2097152 && l === 0));

/** Spalte im Aufbau. Alle Felder in jeder Instanz (eine Form für V8). */
class Builder {
  readonly kind: number;
  /** Teiler bei NUMERIC (10^-scale). */
  readonly div: number;
  /** CHAR: Bytes auf der Leitung (aufgefüllt) und ohne Auffüllung. */
  readonly size: number;
  readonly length: number;
  readonly reader: FieldReader | undefined;
  readonly slow: ((hi: number, lo: number) => unknown) | undefined;
  readonly decode: ((buf: Buffer, start: number, end: number) => string) | undefined;
  i32: Int32Array | undefined;
  f64: Float64Array | undefined;
  u8: Uint8Array | undefined;
  values: unknown[] | undefined;
  data: Buffer | undefined;
  offsets: Int32Array | undefined;
  nulls: Uint8Array | undefined;

  constructor(c: ColumnDescriptor, o: ValueOptions, charset: Charset) {
    const plain = c.scale === 0 && c.subType === 0;
    let kind = C_VALUE;
    let div = 1;
    let decode: Builder['decode'];
    let slow: Builder['slow'];
    switch (c.type) {
      case SqlType.short:
      case SqlType.long:
        if (plain) kind = C_INT32;
        else if (o.numeric === 'number') kind = C_NUM32;
        break;
      case SqlType.int64:
        if (plain) kind = C_INT64;
        else if (o.numeric === 'number' && -c.scale <= 22) {
          kind = C_NUM64;
          const scale = c.scale;
          slow = (hi, lo) => numericOf((BigInt(hi) << 32n) | BigInt(lo), scale, o);
        }
        break;
      case SqlType.double:
      case SqlType.dFloat:
        kind = C_DOUBLE;
        break;
      case SqlType.float:
        kind = C_FLOAT;
        break;
      case SqlType.boolean:
        kind = C_BOOL;
        break;
      case SqlType.date:
        kind = C_DATE;
        break;
      case SqlType.timestamp:
        kind = C_TIMESTAMP;
        break;
      case SqlType.varying:
      case SqlType.text: {
        const cs = charsetById(c.charset);
        if (cs.id === CS_OCTETS) break;
        const text = textDecoder(cs, charset);
        if (c.type === SqlType.varying) {
          kind = C_VARYING;
          decode = text;
        } else {
          kind = C_TEXT;
          const length = c.length;
          const chars = Math.floor(length / cs.bytesPerChar);
          decode = cs.bytesPerChar === 1 ? text : (buf, start) => multiByteChar(text, buf, start, length, chars);
        }
        break;
      }
    }
    if (kind === C_NUM32 || kind === C_NUM64) div = 10 ** -c.scale;
    this.kind = kind;
    this.div = div;
    this.size = (c.length + 3) & ~3;
    this.length = c.length;
    this.reader = kind === C_VALUE ? fieldReader(c, o, charset) : undefined;
    this.slow = slow;
    this.decode = decode;
    this.i32 = undefined;
    this.f64 = undefined;
    this.u8 = undefined;
    this.values = undefined;
    this.data = undefined;
    this.offsets = undefined;
    this.nulls = undefined;
  }

  /** Platz für `capacity` Zeilen (die ersten `count` bleiben erhalten). */
  reserve(capacity: number, count: number): void {
    switch (this.kind) {
      case C_INT32:
        this.i32 = resize(this.i32, Int32Array, capacity, count);
        break;
      case C_INT64:
        // zwei Int32 je Wert; daraus wird am Ende ein BigInt64Array über denselben Speicher
        this.i32 = resize(this.i32, Int32Array, capacity * 2, count * 2);
        break;
      case C_NUM32:
      case C_NUM64:
      case C_DOUBLE:
      case C_FLOAT:
      case C_DATE:
      case C_TIMESTAMP:
        this.f64 = resize(this.f64, Float64Array, capacity, count);
        break;
      case C_BOOL:
        this.u8 = resize(this.u8, Uint8Array, capacity, count);
        break;
      case C_VARYING:
      case C_TEXT:
        this.offsets = resize(this.offsets, Int32Array, capacity + 1, count + 1);
        this.data ??= Buffer.allocUnsafeSlow(4096);
        break;
      default:
        this.values ??= [];
    }
    if (this.nulls) this.nulls = resize(this.nulls, Uint8Array, capacity, count);
  }

  /** Bytes [start, end) aus `src` als Wert der Zeile `row` anhängen. */
  append(row: number, src: Buffer, start: number, end: number): void {
    const offsets = this.offsets as Int32Array;
    let data = this.data as Buffer;
    const at = offsets[row];
    const next = at + (end - start);
    if (next > data.length) {
      const bigger = Buffer.allocUnsafeSlow(Math.max(data.length * 2, next));
      data.copy(bigger, 0, 0, at);
      this.data = data = bigger;
    }
    src.copy(data, at, start, end);
    offsets[row + 1] = next;
  }

  vector(count: number): ColumnVector {
    const nulls = this.nulls?.subarray(0, count);
    switch (this.kind) {
      case C_INT32:
        return new Int32Vector((this.i32 as Int32Array).subarray(0, count), nulls);
      case C_INT64: {
        const i32 = this.i32 as Int32Array;
        return new Int64Vector(new BigInt64Array(i32.buffer, i32.byteOffset, count), nulls);
      }
      case C_NUM32:
      case C_NUM64:
      case C_DOUBLE:
      case C_FLOAT:
        return new Float64Vector((this.f64 as Float64Array).subarray(0, count), nulls);
      case C_DATE:
        return new EpochVector('date', (this.f64 as Float64Array).subarray(0, count), nulls);
      case C_TIMESTAMP:
        return new EpochVector('timestamp', (this.f64 as Float64Array).subarray(0, count), nulls);
      case C_BOOL:
        return new BooleanVector((this.u8 as Uint8Array).subarray(0, count), nulls);
      case C_VARYING:
      case C_TEXT: {
        const offsets = (this.offsets as Int32Array).subarray(0, count + 1);
        const data = (this.data as Buffer).subarray(0, offsets[count]);
        return new StringVector(data, offsets, nulls, this.decode as (buf: Buffer, start: number, end: number) => string);
      }
      default: {
        const values = this.values as unknown[];
        values.length = count;
        return new ValueVector(values, nulls);
      }
    }
  }
}

function resize<A extends Int32Array | Float64Array | Uint8Array>(
  a: A | undefined,
  Type: { new (n: number): A },
  length: number,
  keep: number,
): A {
  const next = new Type(length);
  if (a) next.set(a.subarray(0, keep) as never);
  return next;
}

const INITIAL_ROWS = 1024;

/** Ablage für den Spaltenmodus: dekodiert jede Zeile direkt in die Spalten. take() liefert alle Zeilen. */
export class ColumnStore implements RowStore<ColumnarData> {
  count = 0;
  private capacity = 0;
  private readonly builders: Builder[];
  private readonly bitmapBytes: number;
  private readonly columns: readonly ColumnDescriptor[];
  private readonly options: ValueOptions;
  private readonly charset: Charset;

  constructor(columns: readonly ColumnDescriptor[], options: ValueOptions, charset: Charset) {
    this.columns = columns;
    this.options = options;
    this.charset = charset;
    this.builders = columns.map((c) => new Builder(c, options, charset));
    this.bitmapBytes = (((columns.length + 7) >> 3) + 3) & ~3;
  }

  add(r: XdrReader): void {
    const buf = r.buf;
    const end = r.end;
    const start = r.pos;
    const builders = this.builders;
    if (end - start < this.bitmapBytes) throw NEED_MORE;
    const row = this.count;
    if (row === this.capacity) this.grow();
    let p = start + this.bitmapBytes;
    // Wird NEED_MORE geworfen, ist die Zeile nicht gezählt; der nächste Versuch schreibt dieselben Stellen neu
    for (let i = 0; i < builders.length; i++) {
      const b = builders[i];
      if ((buf[start + (i >> 3)] & (1 << (i & 7))) !== 0) {
        if (b.nulls === undefined) b.nulls = new Uint8Array(this.capacity);
        b.nulls[row] = 1;
        if (b.offsets !== undefined) b.offsets[row + 1] = b.offsets[row];
        else if (b.values !== undefined) b.values[row] = null;
        continue;
      }
      switch (b.kind) {
        case C_INT32:
          if (end - p < 4) throw NEED_MORE;
          (b.i32 as Int32Array)[row] = buf.readInt32BE(p);
          p += 4;
          break;
        case C_INT64: {
          if (end - p < 8) throw NEED_MORE;
          if (LITTLE_ENDIAN) {
            const i32 = b.i32 as Int32Array;
            i32[2 * row] = buf.readInt32BE(p + 4);
            i32[2 * row + 1] = buf.readInt32BE(p);
          } else {
            const i32 = b.i32 as Int32Array;
            i32[2 * row] = buf.readInt32BE(p);
            i32[2 * row + 1] = buf.readInt32BE(p + 4);
          }
          p += 8;
          break;
        }
        case C_NUM32:
          if (end - p < 4) throw NEED_MORE;
          (b.f64 as Float64Array)[row] = buf.readInt32BE(p) / b.div;
          p += 4;
          break;
        case C_NUM64: {
          if (end - p < 8) throw NEED_MORE;
          const h = buf.readInt32BE(p);
          const l = buf.readUInt32BE(p + 4);
          (b.f64 as Float64Array)[row] = FITS(h, l) ? (h * 4294967296 + l) / b.div : (b.slow as (hi: number, lo: number) => number)(h, l);
          p += 8;
          break;
        }
        case C_DOUBLE:
          if (end - p < 8) throw NEED_MORE;
          (b.f64 as Float64Array)[row] = buf.readDoubleBE(p);
          p += 8;
          break;
        case C_FLOAT:
          if (end - p < 4) throw NEED_MORE;
          (b.f64 as Float64Array)[row] = buf.readFloatBE(p);
          p += 4;
          break;
        case C_BOOL:
          if (end - p < 4) throw NEED_MORE;
          (b.u8 as Uint8Array)[row] = buf[p] !== 0 ? 1 : 0;
          p += 4;
          break;
        case C_DATE:
          if (end - p < 4) throw NEED_MORE;
          (b.f64 as Float64Array)[row] = (buf.readInt32BE(p) - MJD_UNIX_EPOCH) * 86400000;
          p += 4;
          break;
        case C_TIMESTAMP:
          if (end - p < 8) throw NEED_MORE;
          (b.f64 as Float64Array)[row] = (buf.readInt32BE(p) - MJD_UNIX_EPOCH) * 86400000 + buf.readUInt32BE(p + 4) / 10;
          p += 8;
          break;
        case C_VARYING: {
          if (end - p < 4) throw NEED_MORE;
          const len = buf.readUInt32BE(p);
          const q = p + 4;
          p = q + ((len + 3) & ~3);
          if (p > end) throw NEED_MORE;
          b.append(row, buf, q, q + len);
          break;
        }
        case C_TEXT:
          if (end - p < b.size) throw NEED_MORE;
          b.append(row, buf, p, p + b.length);
          p += b.size;
          break;
        default:
          r.pos = p;
          (b.values as unknown[])[row] = (b.reader as FieldReader)(r);
          p = r.pos;
      }
    }
    r.pos = p;
    this.count++;
  }

  take(): ColumnarData {
    const count = this.count;
    // ohne Zeilen: leere Arrays
    if (this.capacity === 0) for (const b of this.builders) b.reserve(0, 0);
    const vectors = this.builders.map((b) => b.vector(count));
    this.builders.splice(0, this.builders.length, ...this.columns.map((c) => new Builder(c, this.options, this.charset)));
    this.count = 0;
    this.capacity = 0;
    return { rowCount: count, vectors };
  }

  clear(): void {
    this.count = 0;
  }

  private grow(): void {
    const capacity = this.capacity === 0 ? INITIAL_ROWS : this.capacity * 2;
    for (const b of this.builders) b.reserve(capacity, this.count);
    this.capacity = capacity;
  }
}
