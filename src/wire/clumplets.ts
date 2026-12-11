// Parameterblöcke ("Clumplets", src/common/classes/ClumpletWriter.cpp).
//
// DPB Version 1 ("Tagged"): Kennung, 1 Byte Länge, Daten. Version 2 ("WideTagged"): Kennung, 4 Byte Länge
// (little-endian), Daten. Wie ClumpletWriter::upgradeVersion() wird Version 2 nur verwendet, wenn ein Eintrag
// länger als 255 Bytes ist. Ganzzahlen stehen little-endian im Block (ClumpletWriter::toVaxInteger).

import { CNCT_SPECIFIC_DATA_PART, CNCT_specific_data, isc_dpb_version1, isc_dpb_version2 } from './protocol.ts';

interface Item {
  tag: number;
  data: Buffer;
}

function int32le(value: number): Buffer {
  const b = Buffer.allocUnsafe(4);
  b.writeInt32LE(value | 0, 0);
  return b;
}

/** Database Parameter Block. */
export class Dpb {
  private items: Item[] = [];

  string(tag: number, value: string): this {
    return this.bytes(tag, Buffer.from(value, 'utf8'));
  }

  bytes(tag: number, data: Uint8Array): this {
    this.items.push({ tag, data: Buffer.from(data) });
    return this;
  }

  int(tag: number, value: number): this {
    this.items.push({ tag, data: int32le(value) });
    return this;
  }

  byte(tag: number, value: number): this {
    this.items.push({ tag, data: Buffer.from([value & 0xff]) });
    return this;
  }

  /** Eintrag ohne Daten (Länge 0). */
  flag(tag: number): this {
    this.items.push({ tag, data: Buffer.alloc(0) });
    return this;
  }

  remove(tag: number): this {
    this.items = this.items.filter((i) => i.tag !== tag);
    return this;
  }

  has(tag: number): boolean {
    return this.items.some((i) => i.tag === tag);
  }

  toBuffer(): Buffer {
    const wide = this.items.some((i) => i.data.length > 255);
    const lenSize = wide ? 4 : 1;
    let size = 1;
    for (const i of this.items) size += 1 + lenSize + i.data.length;
    const out = Buffer.allocUnsafe(size);
    out[0] = wide ? isc_dpb_version2 : isc_dpb_version1;
    let p = 1;
    for (const i of this.items) {
      out[p++] = i.tag;
      if (wide) {
        out.writeUInt32LE(i.data.length, p);
        p += 4;
      } else {
        out[p++] = i.data.length;
      }
      i.data.copy(out, p);
      p += i.data.length;
    }
    return out;
  }
}

/**
 * Benutzerblock von op_connect ("UnTagged": ohne Versionsbyte; Kennung, 1 Byte Länge, Daten).
 * Plugin-Daten (CNCT_specific_data) werden in Stücke zu höchstens 254 Byte geteilt, jedes mit der
 * Stücknummer als erstem Byte (Gegenstück: getMultiPartConnectParameter in src/remote/remote.cpp).
 */
export class ConnectUserId {
  private parts: Buffer[] = [];

  string(tag: number, value: string): this {
    return this.bytes(tag, Buffer.from(value, 'utf8'));
  }

  bytes(tag: number, data: Uint8Array): this {
    if (data.length > 255) throw new RangeError(`CNCT-Eintrag ${tag} zu lang (${data.length} Bytes)`);
    const b = Buffer.allocUnsafe(2 + data.length);
    b[0] = tag;
    b[1] = data.length;
    b.set(data, 2);
    this.parts.push(b);
    return this;
  }

  int(tag: number, value: number): this {
    return this.bytes(tag, int32le(value));
  }

  flag(tag: number): this {
    return this.bytes(tag, Buffer.alloc(0));
  }

  specificData(data: Uint8Array): this {
    let step = 0;
    for (let offset = 0; offset < data.length; offset += CNCT_SPECIFIC_DATA_PART) {
      const chunk = data.subarray(offset, offset + CNCT_SPECIFIC_DATA_PART);
      const b = Buffer.allocUnsafe(1 + chunk.length);
      b[0] = step++;
      b.set(chunk, 1);
      this.bytes(CNCT_specific_data, b);
    }
    return this;
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.parts);
  }
}
