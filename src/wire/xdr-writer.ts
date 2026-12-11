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

  /** xdr_quad / xdr_hyper: 64 Bit, höherwertiges Langwort zuerst. */
  int64(value: bigint): this {
    this.ensure(8);
    this.buf.writeBigInt64BE(value, this.pos);
    this.pos += 8;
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
