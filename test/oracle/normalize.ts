// JSON-Normalform des Korrektheits-Oracles (HANDOVER.md, Abschnitt Korrektheits-Oracle) aus Werten des
// Treibers mit verlustfreien Optionen (ORACLE_VALUES).

import type { ColumnInfo, ValueOptions, ZonedValue } from '../../src/index.ts';
import { parseDecFloat } from '../../src/types/decfloat.ts';

/** Verlustfreie Darstellung: große Ganzzahlen und NUMERIC als Text, Zeitwerte mit 100 µs Auflösung. */
export const ORACLE_VALUES: ValueOptions = {
  bigint: 'string',
  int128: 'string',
  numeric: 'string',
  decfloat: 'string',
  dateTime: 'string',
};

const hex = (buf: Buffer) => buf.toString('hex');

function floatBits(v: number, bytes: 4 | 8): string {
  const b = Buffer.alloc(bytes);
  if (bytes === 4) b.writeFloatBE(v);
  else b.writeDoubleBE(v);
  return `0x${b.toString('hex')}`;
}

function decfloat(text: string): unknown {
  const d = parseDecFloat(text);
  if (d.special === 'Infinity') return d.sign ? '-Infinity' : 'Infinity';
  if (d.special) return d.special;
  return { sign: d.sign, coeff: d.coefficient, exp: d.exponent };
}

export function normalizeValue(c: ColumnInfo, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return hex(v);
  switch (c.type) {
    case 'FLOAT':
      return floatBits(v as number, 4);
    case 'DOUBLE PRECISION':
      return floatBits(v as number, 8);
    case 'DECFLOAT(16)':
    case 'DECFLOAT(34)':
      return decfloat(v as string);
    case 'TIME WITH TIME ZONE':
    case 'TIMESTAMP WITH TIME ZONE': {
      const z = v as ZonedValue<string>;
      return { utc: z.utc, tz: z.timeZone };
    }
    default:
      return v;
  }
}
