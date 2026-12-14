// XDR-Kodierung (RFC 4506) in der Form, die Firebird verwendet (src/common/xdr.cpp, src/remote/protocol.cpp):
// alle Ganzzahlen big-endian in 4-Byte-Einheiten (auch xdr_short und xdr_enum), 64-Bit-Werte als zwei
// Langwörter (xdr_quad: high, low), Byte-Ketten als Länge + Daten + Auffüllung auf 4 Byte.

const PAD = Buffer.alloc(4);

/** Schreibt Pakete in einen wiederverwendeten, wachsenden Puffer. */
export class XdrWriter {
  private buf: Buffer;
  private pos = 0;

  constructor(initialSize = 8192) {
    this.buf = Buffer.allocUnsafe(initialSize);
  }

  get length(): number {
    return this.pos;
  }

  /** Beginnt ein neues Paket im selben Puffer. Vorher geholte Sichten aus `finish()` werden dabei ungültig. */
  reset(): this {
    this.pos = 0;
    return this;
  }

  /** Sicht auf die geschriebenen Bytes; gültig bis zum nächsten `reset()`. */
  finish(): Buffer {
    return this.buf.subarray(0, this.pos);
  }

  /** Kopie der geschriebenen Bytes. */
  toBuffer(): Buffer {
    return Buffer.from(this.buf.subarray(0, this.pos));
  }

  private ensure(n: number): void {
    const need = this.pos + n;
    if (need <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < need) size *= 2;
    const next = Buffer.allocUnsafe(size);
    this.buf.copy(next, 0, 0, this.pos);
    this.buf = next;
  }

  int32(value: number): this {
    this.ensure(4);
    this.buf.writeInt32BE(value | 0, this.pos);
    this.pos += 4;
    return this;
  }

  uint32(value: number): this {
    this.ensure(4);
    this.buf.writeUInt32BE(value >>> 0, this.pos);
    this.pos += 4;
    return this;
  }

  /** Bereits geschriebenes Langwort an `offset` überschreiben (Anzahl, die erst nach dem Inhalt feststeht). */
  patchUint32(offset: number, value: number): this {
    if (offset < 0 || offset + 4 > this.pos) throw new RangeError(`patchUint32: Offset ${offset} außerhalb des Pakets`);
    this.buf.writeUInt32BE(value >>> 0, offset);
    return this;
  }

  /** xdr_quad / xdr_hyper: 64 Bit, höherwertiges Langwort zuerst. */
  /** Ganzzahl mit Vorzeichen, 8 Byte; als number nur für sichere Ganzzahlen (Number.isSafeInteger). */
  int64(value: bigint | number): this {
    this.ensure(8);
    if (typeof value === 'number') {
      const high = Math.floor(value / 4294967296);
      this.buf.writeInt32BE(high, this.pos);
      this.buf.writeUInt32BE(value - high * 4294967296, this.pos + 4);
    } else this.buf.writeBigInt64BE(value, this.pos);
    this.pos += 8;
    return this;
  }

  /** IEEE-754 einfach (xdr_float). */
  float(value: number): this {
    this.ensure(4);
    this.buf.writeFloatBE(value, this.pos);
    this.pos += 4;
    return this;
  }

  /** IEEE-754 doppelt (xdr_double). */
  double(value: number): this {
    this.ensure(8);
    this.buf.writeDoubleBE(value, this.pos);
    this.pos += 8;
    return this;
  }

  /**
   * Byte-Kette fester Länge ohne Längenfeld (xdr_opaque mit bekannter Länge): `data`, mit `fill` bis `length`
   * aufgefüllt, dann mit Nullbytes auf 4 Byte.
   */
  fixed(data: Uint8Array, length = data.length, fill = 0): this {
    const padded = (length + 3) & ~3;
    this.ensure(padded);
    const n = Math.min(data.length, length);
    this.buf.set(n === data.length ? data : data.subarray(0, n), this.pos);
    if (n < length) this.buf.fill(fill, this.pos + n, this.pos + length);
    if (length < padded) this.buf.fill(0, this.pos + length, this.pos + padded);
    this.pos += padded;
    return this;
  }

  /** Byte-Kette mit Länge (xdr_cstring, xdr_opaque mit Länge). */
  opaque(data: Uint8Array): this {
    const n = data.length;
    this.ensure(4 + n + 3);
    this.buf.writeUInt32BE(n, this.pos);
    this.buf.set(data, this.pos + 4);
    this.pos += 4 + n;
    this.pad(n);
    return this;
  }

  /** Zeichenkette als UTF-8-Byte-Kette mit Länge. */
  string(value: string): this {
    const n = Buffer.byteLength(value, 'utf8');
    this.ensure(4 + n + 3);
    this.buf.writeUInt32BE(n, this.pos);
    this.buf.write(value, this.pos + 4, n, 'utf8');
    this.pos += 4 + n;
    this.pad(n);
    return this;
  }

  /** Rohe Bytes ohne Länge und ohne Auffüllung. */
  raw(data: Uint8Array): this {
    this.ensure(data.length);
    this.buf.set(data, this.pos);
    this.pos += data.length;
    return this;
  }

  private pad(n: number): void {
    const p = (4 - (n & 3)) & 3;
    if (p) {
      this.buf.set(PAD.subarray(0, p), this.pos);
      this.pos += p;
    }
  }
}
