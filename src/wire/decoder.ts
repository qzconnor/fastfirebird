// Zeilendecoder (HANDOVER.md, „Dekodieren“). Nach dem Vorbereiten entsteht je Anweisung und Darstellung eine
// Funktion per Codegen (`new Function`): ohne Schleife über die Spalten und ohne `switch` auf Typen; häufige Typen
// werden direkt aus dem Empfangspuffer gelesen, seltene über die Leser aus message.ts. Ohne Codegen (Option
// `codegen: false`, oder wenn eine Content-Security-Policy `new Function` verbietet) dekodiert message.ts
// interpretierend; beide Wege liefern dieselben Werte (Test: test/unit/decoder.test.ts).
//
// Aufbau einer Zeile siehe message.ts: NULL-Bitmap (auf 4 Byte aufgefüllt), danach die Nicht-NULL-Werte.
// Reichen die Daten nicht, wirft der Decoder NEED_MORE; r.pos ist dann unbestimmt (der Empfänger setzt den Leser
// mit mehr Daten neu auf, siehe socket.ts).

import { type Charset, CS_OCTETS, charsetById, textDecoder } from '../types/charsets.ts';
import { checkLocalTimeZone, MJD_UNIX_EPOCH, timestampToLocalDate } from '../types/datetime.ts';
import type { ColumnDescriptor } from './describe.ts';
import { BlobId, bigintOf, createRowDecoder, fieldReader, multiByteChar, numericOf, type ValueOptions } from './message.ts';
import { SqlType } from './protocol.ts';
import { NEED_MORE, type XdrReader } from './xdr-reader.ts';

export type RowShape = 'array' | 'object';
export type RowDecoder<T = unknown> = (r: XdrReader) => T;

export interface DecoderSpec {
  columns: readonly ColumnDescriptor[];
  values: ValueOptions;
  /** Zeichensatz der Verbindung (für Spalten mit NONE). */
  charset: Charset;
  shape: RowShape;
  /** Schlüssel bei shape 'object' (Spaltennamen; doppelte: der letzte gewinnt). */
  names?: readonly string[];
  /** false: interpretierender Decoder statt Codegen. */
  codegen?: boolean;
}

/** Buffer#utf8Slice/latin1Slice sind die internen Wege von toString, ohne dessen Argumentprüfung. */
const fastSlices =
  typeof (Buffer.prototype as unknown as { utf8Slice?: unknown }).utf8Slice === 'function' &&
  typeof (Buffer.prototype as unknown as { latin1Slice?: unknown }).latin1Slice === 'function';

/** false, sobald `new Function` einmal verweigert wurde (CSP); dann nur noch interpretierend. */
let codegenAllowed = true;

/** Decoder für eine Ergebniszeile in der gewünschten Form. */
export function createDecoder(spec: DecoderSpec): RowDecoder {
  if (usesLocalDates(spec)) checkLocalTimeZone();
  if (spec.codegen !== false && codegenAllowed) {
    try {
      return compile(spec);
    } catch (e) {
      if (!(e instanceof EvalError)) throw e;
      codegenAllowed = false;
    }
  }
  return interpret(spec);
}

/** Werden lokale Date-Werte erzeugt? Dann vor dem Dekodieren den Zeitzonen-Cache prüfen. */
export function usesLocalDates(spec: { columns: readonly ColumnDescriptor[]; values: ValueOptions }): boolean {
  return spec.values.dateTime === 'date' && spec.columns.some((c) => c.type === SqlType.date || c.type === SqlType.timestamp);
}

function interpret(spec: DecoderSpec): RowDecoder {
  const decode = createRowDecoder(spec.columns, spec.values, spec.charset);
  if (spec.shape === 'array') return decode;
  const names = spec.names ?? spec.columns.map((c) => c.alias || c.field);
  return (r) => rowObject(names, decode(r));
}

/** Zeile als Objekt; "__proto__" wird eigene Eigenschaft (eine Zuweisung setzte den Prototyp). */
export function rowObject(names: readonly string[], row: readonly unknown[]): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (let i = 0; i < row.length; i++) {
    if (names[i] === '__proto__')
      Object.defineProperty(o, '__proto__', { value: row[i], enumerable: true, writable: true, configurable: true });
    else o[names[i]] = row[i];
  }
  return o;
}

// --- Codegen --------------------------------------------------------------------------------------------------

const INT32 = (at: string) => `((buf[${at}] << 24) | (buf[${at} + 1] << 16) | (buf[${at} + 2] << 8) | buf[${at} + 3])`;
const UINT32 = (at: string) => `(${INT32(at)} >>> 0)`;
const NEED = (n: number | string) => `if (end - p < ${n}) throw NM;`;
/** hi·2^32 + lo liegt in [-2^53, 2^53] (wie fitsNumber in message.ts). */
const FITS = 'h >= -2097152 && (h < 2097152 || (h === 2097152 && l === 0))';

/** Schlüssel im Objektliteral; "__proto__" als berechneter Schlüssel, sonst setzte er den Prototyp. */
const key = (name: string) => (name === '__proto__' ? '["__proto__"]' : JSON.stringify(name));

interface Helpers {
  NM: typeof NEED_MORE;
  R: Array<(r: XdrReader) => unknown>;
  X: unknown[];
  BlobId: typeof BlobId;
  tsLocal: typeof timestampToLocalDate;
}

function compile(spec: DecoderSpec): RowDecoder {
  const { columns, values: o, charset } = spec;
  const n = columns.length;
  const bitmapBytes = (n + 7) >> 3;
  const H: Helpers = { NM: NEED_MORE, R: [], X: [], BlobId, tsLocal: timestampToLocalDate };
  /** Hilfswert ablegen, liefert den Ausdruck dafür. */
  const extra = (v: unknown) => `X[${H.X.push(v) - 1}]`;
  const lines: string[] = ['const buf = r.buf, end = r.end;', 'let p = r.pos;', NEED((bitmapBytes + 3) & ~3)];
  for (let b = 0; b < bitmapBytes; b++) lines.push(`const n${b} = buf[p + ${b}];`);
  lines.push(`p += ${(bitmapBytes + 3) & ~3};`);
  for (let i = 0; i < n; i++) {
    lines.push(`let v${i} = null;`, `if ((n${i >> 3} & ${1 << (i & 7)}) === 0) {`);
    const inline = fieldCode(columns[i], o, charset, extra);
    if (inline !== undefined) {
      lines.push(inline.replaceAll('$v', `v${i}`));
    } else {
      // seltener Typ: Leser aus message.ts (prüft selbst auf fehlende Daten)
      H.R[i] = fieldReader(columns[i], o, charset);
      lines.push(`r.pos = p; v${i} = R[${i}](r); p = r.pos;`);
    }
    lines.push('}');
  }
  lines.push('r.pos = p;');
  if (spec.shape === 'array') {
    lines.push(`return [${Array.from({ length: n }, (_, i) => `v${i}`).join(', ')}];`);
  } else {
    const names = spec.names ?? columns.map((c) => c.alias || c.field);
    lines.push(`return {${names.map((name, i) => `${key(name)}: v${i}`).join(', ')}};`);
  }
  const source = `"use strict";\nconst { NM, R, X, BlobId, tsLocal } = H;\nreturn function decodeRow(r) {\n${lines.join('\n')}\n};`;
  return new Function('H', source)(H) as RowDecoder;
}

/** Code für ein Nicht-NULL-Feld, der `$v` setzt und p weiterschiebt; undefined = über den Leser aus message.ts. */
function fieldCode(c: ColumnDescriptor, o: ValueOptions, connectionCharset: Charset, extra: (v: unknown) => string): string | undefined {
  const scale = c.scale;
  const plain = scale === 0 && c.subType === 0;
  switch (c.type) {
    case SqlType.short:
    case SqlType.long:
      if (plain) return `${NEED(4)} $v = ${INT32('p')}; p += 4;`;
      if (o.numeric === 'number' && scale < 0) return `${NEED(4)} $v = ${INT32('p')} / ${10 ** -scale}; p += 4;`;
      return undefined;
    case SqlType.int64: {
      const read = `${NEED(8)} const h = ${INT32('p')}, l = ${UINT32('p + 4')}; p += 8;`;
      if (plain) {
        if (o.bigint !== 'auto') return undefined;
        return `${read} $v = ${FITS} ? h * 4294967296 + l : ${extra((hi: number, lo: number) => bigintOf(hi, lo, o))}(h, l);`;
      }
      if (o.numeric !== 'number' || scale >= 0 || -scale > 22) return undefined;
      const slow = extra((hi: number, lo: number) => numericOf((BigInt(hi) << 32n) | BigInt(lo), scale, o));
      return `${read} $v = ${FITS} ? (h * 4294967296 + l) / ${10 ** -scale} : ${slow}(h, l);`;
    }
    case SqlType.double:
    case SqlType.dFloat:
      return `${NEED(8)} $v = buf.readDoubleBE(p); p += 8;`;
    case SqlType.float:
      return `${NEED(4)} $v = buf.readFloatBE(p); p += 4;`;
    case SqlType.boolean:
      return `${NEED(4)} $v = buf[p] !== 0; p += 4;`;
    case SqlType.varying: {
      const slice = sliceMethod(c.charset, connectionCharset);
      if (!slice) return undefined;
      return `${NEED(4)} const len = ${INT32('p')}; const q = p + 4; p = q + ((len + 3) & -4); if (p > end) throw NM; $v = buf.${slice}(q, q + len);`;
    }
    case SqlType.text: {
      const slice = sliceMethod(c.charset, connectionCharset);
      const length = c.length;
      const padded = (length + 3) & ~3;
      const cs = charsetById(c.charset);
      if (!slice) return undefined;
      if (cs.bytesPerChar === 1) return `${NEED(padded)} $v = buf.${slice}(p, p + ${length}); p += ${padded};`;
      const chars = Math.floor(length / cs.bytesPerChar);
      const decode = textDecoder(cs, connectionCharset);
      const f = extra((buf: Buffer, start: number) => multiByteChar(decode, buf, start, length, chars));
      return `${NEED(padded)} $v = ${f}(buf, p); p += ${padded};`;
    }
    case SqlType.date:
      if (o.dateTime === 'date') return `${NEED(4)} $v = tsLocal(${INT32('p')}, 0); p += 4;`;
      if (o.dateTime === 'epoch') return `${NEED(4)} $v = (${INT32('p')} - ${MJD_UNIX_EPOCH}) * 86400000; p += 4;`;
      return undefined;
    case SqlType.timestamp:
      if (o.dateTime === 'date') return `${NEED(8)} $v = tsLocal(${INT32('p')}, ${UINT32('p + 4')}); p += 8;`;
      if (o.dateTime === 'epoch')
        return `${NEED(8)} $v = (${INT32('p')} - ${MJD_UNIX_EPOCH}) * 86400000 + ${UINT32('p + 4')} / 10; p += 8;`;
      return undefined;
    case SqlType.blob:
      return `${NEED(8)} $v = new BlobId(buf.readBigInt64BE(p), ${c.subType}, ${c.charset}); p += 8;`;
    default:
      return undefined;
  }
}

/** Buffer-Methode für Text im Zeichensatz `id` (NONE über die Verbindung); undefined = anderer Decoder nötig. */
function sliceMethod(id: number, connectionCharset: Charset): string | undefined {
  const cs = charsetById(id);
  if (cs.id === CS_OCTETS) return undefined;
  const kind = cs.decoder ?? connectionCharset.decoder;
  if (kind === 'utf8') return fastSlices ? 'utf8Slice' : undefined;
  if (kind === 'latin1' || kind === 'binary' || kind === undefined) return fastSlices ? 'latin1Slice' : undefined;
  return undefined;
}
