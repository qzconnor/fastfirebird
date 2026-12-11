// XDR-Dekodierung (Gegenstück zu xdr-writer.ts).
//
// Firebird-Pakete tragen keine Gesamtlänge. Ein Paket wird deshalb dekodiert, sobald Daten da sind; reichen
// sie nicht, wirft der Leser `NEED_MORE`, der Aufrufer setzt die Position zurück und versucht es mit mehr
// Daten erneut. `NEED_MORE` ist ein einmal erzeugtes Objekt: Werfen kostet so keinen Stack-Trace.

/** Signalisiert: Paket unvollständig, auf weitere Daten warten. */
export class NeedMoreData extends Error {
  constructor() {
    super('XDR: Paket unvollständig');
    this.name = 'NeedMoreData';
  }
}

export const NEED_MORE = new NeedMoreData();

/** Liest XDR-Werte aus einem Pufferausschnitt [pos, end). */
export class XdrReader {
  buf: Buffer;
  pos: number;
  end: number;

  constructor(buf: Buffer = Buffer.alloc(0), pos = 0, end = buf.length) {
    this.buf = buf;
    this.pos = pos;
    this.end = end;
  }

  /** Setzt den Leser auf einen neuen Ausschnitt. */
  reset(buf: Buffer, pos: number, end: number): this {
    this.buf = buf;
    this.pos = pos;
    this.end = end;
    return this;
  }

  get remaining(): number {
    return this.end - this.pos;
  }

  private need(n: number): void {
    if (this.end - this.pos < n) throw NEED_MORE;
  }

  int32(): number {
    this.need(4);
    const v = this.buf.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }

  uint32(): number {
    this.need(4);
    const v = this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }

  /** xdr_quad / xdr_hyper: 64 Bit, höherwertiges Langwort zuerst. */
  int64(): bigint {
    this.need(8);
    const v = this.buf.readBigInt64BE(this.pos);
    this.pos += 8;
    return v;
  }

  /** Länge einer Byte-Kette lesen und prüfen, dass Daten samt Auffüllung vorliegen. Liefert den Datenanfang. */
  private opaqueStart(): { start: number; length: number } {
    this.need(4);
    const length = this.buf.readUInt32BE(this.pos);
    const padded = (length + 3) & ~3;
    this.need(4 + padded);
    const start = this.pos + 4;
    this.pos = start + padded;
    return { start, length };
  }

  /** Byte-Kette mit Länge als Kopie. */
  opaque(): Buffer {
    const { start, length } = this.opaqueStart();
    return Buffer.from(this.buf.subarray(start, start + length));
  }

  /** Byte-Kette mit Länge als Sicht in den Empfangspuffer; nur bis zum nächsten Lesevorgang gültig. */
  opaqueView(): Buffer {
    const { start, length } = this.opaqueStart();
    return this.buf.subarray(start, start + length);
  }

  /** Byte-Kette mit Länge als UTF-8-Zeichenkette. */
  string(): string {
    const { start, length } = this.opaqueStart();
    return this.buf.toString('utf8', start, start + length);
  }

  /** Byte-Kette mit Länge überspringen. */
  skipOpaque(): void {
    this.opaqueStart();
  }

  skip(n: number): void {
    this.need(n);
    this.pos += n;
  }
}
