// Rohe Zeilen für RowView (Cursor ohne Allokation je Zeile, HANDOVER.md „Ausgabemodi“): Die Bytes eines Blocks
// werden in einen gemeinsamen Puffer kopiert (der Empfangspuffer wird wiederverwendet), dazu je Zeile und Spalte die
// Position des Werts. Dekodiert wird erst beim Zugriff.
//
// Aufbau einer Zeile siehe message.ts: NULL-Bitmap (auf 4 Byte aufgefüllt), danach die Nicht-NULL-Werte, jeder auf
// 4 Byte aufgefüllt; VARCHAR mit vorangestellter Länge.

import type { ColumnDescriptor } from './describe.ts';
import type { RowStore } from './fetch.ts';
import { SqlType } from './protocol.ts';
import { NEED_MORE, type XdrReader } from './xdr-reader.ts';

/** Zeilen eines oder mehrerer Blöcke, roh. */
export interface RawBatch {
  /** Kopie der Zeilendaten; gültig bis `end`. */
  buf: Buffer;
  end: number;
  /** Je Zeile und Spalte (Index Zeile × Spalten + Spalte) die Position des Werts in buf; -1 = NULL. */
  offsets: Int32Array;
  rows: number;
  /** Nachgeladene BLOB-Inhalte, Index wie offsets (nur bei BLOB-Spalten). */
  blobs?: unknown[];
}

/** Größe eines Nicht-NULL-Werts auf der Leitung in Bytes (aufgefüllt); -1 bei VARCHAR (Länge steht davor). */
export function wireSize(c: ColumnDescriptor): number {
  switch (c.type) {
    case SqlType.short:
    case SqlType.long:
    case SqlType.float:
    case SqlType.boolean:
    case SqlType.date:
    case SqlType.time:
      return 4;
    case SqlType.int64:
    case SqlType.double:
    case SqlType.dFloat:
    case SqlType.dec16:
    case SqlType.timestamp:
    case SqlType.timeTz:
    case SqlType.blob:
    case SqlType.array:
    case SqlType.quad:
      return 8;
    case SqlType.timeTzEx:
    case SqlType.timestampTz:
      return 12;
    case SqlType.int128:
    case SqlType.dec34:
    case SqlType.timestampTzEx:
      return 16;
    case SqlType.text:
    case SqlType.null:
      return (c.length + 3) & ~3;
    case SqlType.varying:
      return -1;
    default:
      throw new TypeError(`Datentyp ${c.type} wird nicht unterstützt`);
  }
}

const INITIAL_BYTES = 64 * 1024;

/**
 * Kopiert nicht jede Zeile einzeln (Buffer#copy kostet je Aufruf mehr als die Bytes einer kurzen Zeile), sondern
 * je Parser-Aufruf den Bereich aller Zeilen am Stück, samt der Paketköpfe dazwischen. Positionen werden schon beim
 * Lesen auf den Zielpuffer umgerechnet; flush() kopiert, bevor der Empfangspuffer weiterverwendet wird (BatchParser
 * ruft es am Ende jedes Aufrufs, take() vorher).
 */
export class RawStore implements RowStore<RawBatch> {
  count = 0;
  private readonly columns: number;
  private readonly sizes: Int32Array;
  private readonly bitmapBytes: number;
  private buf: Buffer;
  /** Bis hier ist buf gefüllt (ohne den noch nicht kopierten Bereich). */
  private used = 0;
  private offsets: Int32Array;
  /** Noch nicht kopierter Bereich [pendingStart, pendingEnd) in pendingSrc; landet ab `used`. */
  private pendingSrc: Buffer | undefined;
  private pendingStart = 0;
  private pendingEnd = 0;

  constructor(columns: readonly ColumnDescriptor[]) {
    this.columns = columns.length;
    this.sizes = Int32Array.from(columns, wireSize);
    this.bitmapBytes = (((columns.length + 7) >> 3) + 3) & ~3;
    this.buf = Buffer.allocUnsafeSlow(INITIAL_BYTES);
    this.offsets = new Int32Array(256 * Math.max(1, columns.length));
  }

  add(r: XdrReader): void {
    const src = r.buf;
    const start = r.pos;
    const end = r.end;
    const n = this.columns;
    const sizes = this.sizes;
    if (end - start < this.bitmapBytes) throw NEED_MORE;
    if (src !== this.pendingSrc || start < this.pendingEnd) {
      this.flush();
      this.pendingSrc = src;
      this.pendingStart = start;
      this.pendingEnd = start;
    }
    const base = this.count * n;
    if (base + n > this.offsets.length) this.offsets = grow(this.offsets, base + n);
    const offsets = this.offsets;
    // Positionen im Zielpuffer: der Bereich ab pendingStart landet ab `used`
    const shift = this.used - this.pendingStart;
    let p = start + this.bitmapBytes;
    for (let i = 0; i < n; i++) {
      if ((src[start + (i >> 3)] & (1 << (i & 7))) !== 0) {
        offsets[base + i] = -1;
        continue;
      }
      offsets[base + i] = p + shift;
      const size = sizes[i];
      if (size >= 0) {
        p += size;
      } else {
        if (end - p < 4) throw NEED_MORE;
        p += 4 + ((src.readUInt32BE(p) + 3) & ~3);
      }
    }
    if (p > end) throw NEED_MORE;
    this.pendingEnd = p;
    this.count++;
    r.pos = p;
  }

  /** Den noch nicht kopierten Bereich übernehmen. */
  flush(): void {
    const src = this.pendingSrc;
    if (src === undefined) return;
    this.pendingSrc = undefined;
    const bytes = this.pendingEnd - this.pendingStart;
    if (bytes === 0) return;
    if (this.used + bytes > this.buf.length) {
      const next = Buffer.allocUnsafeSlow(Math.max(this.buf.length * 2, this.used + bytes));
      this.buf.copy(next, 0, 0, this.used);
      this.buf = next;
    }
    src.copy(this.buf, this.used, this.pendingStart, this.pendingEnd);
    this.used += bytes;
  }

  take(): RawBatch {
    this.flush();
    const batch: RawBatch = { buf: this.buf, end: this.used, offsets: this.offsets, rows: this.count };
    // Neue Puffer in der zuletzt gebrauchten Größe; die alten gehören jetzt dem Verbraucher
    this.buf = Buffer.allocUnsafeSlow(Math.max(INITIAL_BYTES, this.used));
    this.offsets = new Int32Array(Math.max(256, this.count) * Math.max(1, this.columns));
    this.used = 0;
    this.count = 0;
    return batch;
  }

  clear(): void {
    this.pendingSrc = undefined;
    this.used = 0;
    this.count = 0;
  }
}

function grow(a: Int32Array, min: number): Int32Array {
  const next = new Int32Array(Math.max(a.length * 2, min));
  next.set(a);
  return next;
}
