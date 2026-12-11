// Zeichensätze nach Kennung (src/intl/charsets.h: CS_*) mit der Höchstzahl Bytes je Zeichen
// (RDB$CHARACTER_SETS.RDB$BYTES_PER_CHARACTER) und dem Dekoder in Node.
//
// Schnelle Pfade: UTF8/UNICODE_FSS und ASCII/ISO8859_1 direkt über Buffer#toString. Übrige
// Einbyte- und ostasiatische Sätze über TextDecoder (Node mit ICU). DOS-Codepages außer 866 kennt
// TextDecoder nicht; Spalten in diesen Sätzen liefert der Server bei einer UTF8-Verbindung ohnehin als UTF8.

import { TextDecoder } from 'node:util';

export interface Charset {
  id: number;
  name: string;
  bytesPerChar: number;
  /** 'utf8' und 'latin1' über Buffer, 'binary' für OCTETS, sonst Kennung für TextDecoder; undefined = nicht dekodierbar. */
  decoder: 'utf8' | 'latin1' | 'binary' | string | undefined;
}

export const CS_NONE = 0;
export const CS_OCTETS = 1;
export const CS_ASCII = 2;
export const CS_UNICODE_FSS = 3;
export const CS_UTF8 = 4;

const LIST: Array<[number, string, number, Charset['decoder']]> = [
  [0, 'NONE', 1, undefined],
  [1, 'OCTETS', 1, 'binary'],
  [2, 'ASCII', 1, 'latin1'],
  [3, 'UNICODE_FSS', 3, 'utf8'],
  [4, 'UTF8', 4, 'utf8'],
  [5, 'SJIS_0208', 2, 'shift_jis'],
  [6, 'EUCJ_0208', 2, 'euc-jp'],
  [9, 'DOS737', 1, undefined],
  [10, 'DOS437', 1, undefined],
  [11, 'DOS850', 1, undefined],
  [12, 'DOS865', 1, undefined],
  [13, 'DOS860', 1, undefined],
  [14, 'DOS863', 1, undefined],
  [15, 'DOS775', 1, undefined],
  [16, 'DOS858', 1, undefined],
  [17, 'DOS862', 1, undefined],
  [18, 'DOS864', 1, undefined],
  [19, 'NEXT', 1, undefined],
  [21, 'ISO8859_1', 1, 'latin1'],
  [22, 'ISO8859_2', 1, 'iso-8859-2'],
  [23, 'ISO8859_3', 1, 'iso-8859-3'],
  [34, 'ISO8859_4', 1, 'iso-8859-4'],
  [35, 'ISO8859_5', 1, 'iso-8859-5'],
  [36, 'ISO8859_6', 1, 'iso-8859-6'],
  [37, 'ISO8859_7', 1, 'iso-8859-7'],
  [38, 'ISO8859_8', 1, 'iso-8859-8'],
  [39, 'ISO8859_9', 1, 'windows-1254'],
  [40, 'ISO8859_13', 1, 'iso-8859-13'],
  [44, 'KSC_5601', 2, 'euc-kr'],
  [45, 'DOS852', 1, undefined],
  [46, 'DOS857', 1, undefined],
  [47, 'DOS861', 1, undefined],
  [48, 'DOS866', 1, 'ibm866'],
  [49, 'DOS869', 1, undefined],
  [50, 'CYRL', 1, undefined],
  [51, 'WIN1250', 1, 'windows-1250'],
  [52, 'WIN1251', 1, 'windows-1251'],
  [53, 'WIN1252', 1, 'windows-1252'],
  [54, 'WIN1253', 1, 'windows-1253'],
  [55, 'WIN1254', 1, 'windows-1254'],
  [56, 'BIG_5', 2, 'big5'],
  [57, 'GB_2312', 2, 'gbk'],
  [58, 'WIN1255', 1, 'windows-1255'],
  [59, 'WIN1256', 1, 'windows-1256'],
  [60, 'WIN1257', 1, 'windows-1257'],
  [63, 'KOI8R', 1, 'koi8-r'],
  [64, 'KOI8U', 1, 'koi8-u'],
  [65, 'WIN1258', 1, 'windows-1258'],
  [66, 'TIS620', 1, 'windows-874'],
  [67, 'GBK', 2, 'gbk'],
  [68, 'CP943C', 2, 'shift_jis'],
  [69, 'GB18030', 4, 'gb18030'],
];

const BY_ID = new Map<number, Charset>();
const BY_NAME = new Map<string, Charset>();
for (const [id, name, bytesPerChar, decoder] of LIST) {
  const cs = { id, name, bytesPerChar, decoder };
  BY_ID.set(id, cs);
  BY_NAME.set(name, cs);
}
// Gängige Aliasnamen aus RDB$TYPES (RDB$CHARACTER_SET_NAME)
for (const [alias, name] of [
  ['UTF_8', 'UTF8'],
  ['BINARY', 'OCTETS'],
  ['ISO88591', 'ISO8859_1'],
  ['LATIN1', 'ISO8859_1'],
  ['WIN_1252', 'WIN1252'],
  ['WIN_1251', 'WIN1251'],
  ['WIN_1250', 'WIN1250'],
] as const) {
  const cs = BY_NAME.get(name);
  if (cs) BY_NAME.set(alias, cs);
}

/** Zeichensatz zur Kennung (unterstes Byte des Subtyps; das obere ist die Sortierfolge). */
export function charsetById(id: number): Charset {
  const cs = BY_ID.get(id & 0xff);
  if (cs) return cs;
  return { id: id & 0xff, name: `CS_${id & 0xff}`, bytesPerChar: 1, decoder: undefined };
}

export function charsetByName(name: string): Charset | undefined {
  return BY_NAME.get(name.toUpperCase());
}

const decoders = new Map<string, TextDecoder>();

type Slice = (start: number, end: number) => string;
const proto = Buffer.prototype as unknown as { utf8Slice?: Slice; latin1Slice?: Slice };
// Buffer#utf8Slice/latin1Slice sind die internen Wege von toString, ohne dessen Argumentprüfung (gemessen: ein
// Drittel weniger Zeit je kurzer Zeichenkette). Je Kodierung eine gemeinsame Funktion: Aufrufstellen bleiben
// monomorph.
const UTF8_DECODE: (buf: Buffer, start: number, end: number) => string =
  typeof proto.utf8Slice === 'function'
    ? (buf, start, end) => (buf as unknown as { utf8Slice: Slice }).utf8Slice(start, end)
    : (buf, start, end) => buf.toString('utf8', start, end);
const LATIN1_DECODE: (buf: Buffer, start: number, end: number) => string =
  typeof proto.latin1Slice === 'function'
    ? (buf, start, end) => (buf as unknown as { latin1Slice: Slice }).latin1Slice(start, end)
    : (buf, start, end) => buf.toString('latin1', start, end);

/** Dekodierfunktion für einen Zeichensatz; NONE und unbekannte Sätze über `fallback`. */
export function textDecoder(cs: Charset, fallback: Charset): (buf: Buffer, start: number, end: number) => string {
  const kind = cs.decoder ?? fallback.decoder;
  switch (kind) {
    case 'utf8':
      return UTF8_DECODE;
    case 'latin1':
    case 'binary':
    case undefined:
      return LATIN1_DECODE;
    default: {
      let d = decoders.get(kind);
      if (!d) {
        d = new TextDecoder(kind);
        decoders.set(kind, d);
      }
      const dec = d;
      return (buf, start, end) => dec.decode(buf.subarray(start, end));
    }
  }
}
