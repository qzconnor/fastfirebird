import { describe, expect, it } from 'vitest';
import { charsetById, charsetByName, textDecoder } from '../../src/types/charsets.ts';
import {
  checkLocalTimeZone,
  civilFromEpochDays,
  epochDaysFromCivil,
  formatDate,
  formatTime,
  formatTimestamp,
  MJD_UNIX_EPOCH,
  timestampToEpochMs,
  timestampToLocalDate,
  timeZoneId,
  timeZoneName,
} from '../../src/types/datetime.ts';
import {
  DECIMAL64,
  DECIMAL128,
  type DecFloat,
  decFloatToString,
  decodeDecFloat,
  encodeDecFloat,
  parseDecFloat,
} from '../../src/types/decfloat.ts';

describe('Datum und Zeit', () => {
  it('rechnet Kalenderdaten wie Date.UTC, auch vor 1582 und um Schaltjahre', () => {
    const start = epochDaysFromCivil(1, 1, 1);
    const end = epochDaysFromCivil(9999, 12, 31);
    for (let days = start; days <= end; days += 97) {
      const [y, m, d] = civilFromEpochDays(days);
      const date = new Date(0);
      date.setUTCFullYear(y, m - 1, d);
      expect(Math.round(date.getTime() / 86400000)).toBe(days);
      expect(epochDaysFromCivil(y, m, d)).toBe(days);
    }
    expect(civilFromEpochDays(epochDaysFromCivil(2024, 2, 29))).toEqual([2024, 2, 29]);
    expect(civilFromEpochDays(epochDaysFromCivil(1900, 3, 1) - 1)).toEqual([1900, 2, 28]);
    expect(civilFromEpochDays(epochDaysFromCivil(2000, 3, 1) - 1)).toEqual([2000, 2, 29]);
  });

  it('formatiert DATE (Tage seit 1858-11-17), TIME (1/10000 s) und TIMESTAMP', () => {
    expect(formatDate(0)).toBe('1858-11-17');
    expect(formatDate(MJD_UNIX_EPOCH)).toBe('1970-01-01');
    expect(formatDate(epochDaysFromCivil(1, 1, 1) + MJD_UNIX_EPOCH)).toBe('0001-01-01');
    expect(formatTime(0)).toBe('00:00:00.0000');
    expect(formatTime(863999999)).toBe('23:59:59.9999');
    expect(formatTime(1)).toBe('00:00:00.0001');
    expect(formatTimestamp(MJD_UNIX_EPOCH - 1, 863999999)).toBe('1969-12-31T23:59:59.9999');
    expect(timestampToEpochMs(MJD_UNIX_EPOCH, 5)).toBe(0.5);
  });

  it('liest Wandzeit als lokales Date wie new Date(y, m, d, ...), auch an Tagen mit Zeitumstellung', () => {
    const reference = (days: number, ms: number) => {
      const [y, m, d] = civilFromEpochDays(days);
      if (y >= 100) return new Date(y, m - 1, d, 0, 0, 0, ms).getTime();
      const date = new Date(2000, 0, 1);
      date.setFullYear(y, m - 1, d);
      date.setHours(0, 0, 0, ms);
      return date.getTime();
    };
    const zones = [
      'Europe/Berlin',
      'America/New_York',
      'Australia/Lord_Howe', // Sommerzeit mit 30 Minuten
      'America/Sao_Paulo', // Umstellung um Mitternacht (bis 2019)
      'Pacific/Apia', // 2011-12-30 übersprungen
      'Asia/Kolkata',
      'America/St_Johns',
      'Europe/Amsterdam', // vor 1937 Abstand mit Sekunden
    ];
    const saved = process.env.TZ;
    try {
      for (const zone of zones) {
        process.env.TZ = zone;
        checkLocalTimeZone();
        expect(new Date(2011, 0, 1).getTimezoneOffset(), `TZ=${zone} wirkt`).not.toBe(0);
        const days: number[] = [];
        for (let d = epochDaysFromCivil(2010, 1, 1); d <= epochDaysFromCivil(2012, 12, 31); d++) days.push(d);
        for (let d = epochDaysFromCivil(1, 1, 1); d <= epochDaysFromCivil(9999, 12, 31); d += 31) days.push(d);
        for (const day of days) {
          const dense = day >= epochDaysFromCivil(2010, 1, 1) && day <= epochDaysFromCivil(2012, 12, 31);
          const times = dense ? Array.from({ length: 97 }, (_, i) => Math.min(i * 900000, 86399999)) : [0, 9000000, 86399999];
          // zweimal: einmal über den genauen Weg (Cache leer), einmal aus dem Cache
          for (let round = 0; round < 2; round++) {
            for (const ms of times) {
              const got = timestampToLocalDate(day + MJD_UNIX_EPOCH, ms * 10).getTime();
              if (got !== reference(day, ms)) {
                expect.fail(`${zone} ${formatDate(day + MJD_UNIX_EPOCH)} +${ms} ms: ${got} statt ${reference(day, ms)}`);
              }
            }
          }
        }
      }
    } finally {
      process.env.TZ = saved;
      checkLocalTimeZone();
    }
  });

  it('kennt Zonen mit festem Abstand und Regionen', () => {
    expect(timeZoneName(1439)).toBe('+00:00');
    expect(timeZoneName(1439 + 330)).toBe('+05:30');
    expect(timeZoneName(1439 - 840)).toBe('-14:00');
    expect(timeZoneName(65535)).toBe('GMT');
    expect(timeZoneName(64909)).toBe('UTC');
    expect(timeZoneId('Europe/Berlin')).toBeDefined();
    expect(timeZoneName(timeZoneId('europe/berlin') as number)).toBe('Europe/Berlin');
    expect(timeZoneId('-03:00')).toBe(1439 - 180);
    expect(timeZoneId('Mars/Olympus')).toBeUndefined();
    expect(() => timeZoneName(60000)).toThrow(RangeError);
  });
});

describe('DECFLOAT', () => {
  const bits64 = (hex: string) => BigInt(`0x${hex}`);

  it('dekodiert bekannte decimal64-Muster (DPD)', () => {
    // 1 = 0x2238000000000001: Exponent 398 - 398 = 0, Koeffizient 1
    expect(decodeDecFloat(bits64('2238000000000001'), DECIMAL64)).toEqual({ sign: 0, coefficient: '1', exponent: 0 });
    // -0 mit Exponent 0
    expect(decodeDecFloat(bits64('a238000000000000'), DECIMAL64)).toEqual({ sign: 1, coefficient: '0', exponent: 0 });
    expect(decodeDecFloat(bits64('7800000000000000'), DECIMAL64).special).toBe('Infinity');
    expect(decodeDecFloat(bits64('7c00000000000000'), DECIMAL64).special).toBe('NaN');
    expect(decodeDecFloat(bits64('7e00000000000000'), DECIMAL64).special).toBe('sNaN');
  });

  it('kodiert und dekodiert alle Deklets und Grenzwerte verlustfrei', () => {
    for (let n = 0; n < 1000; n++) {
      const d: DecFloat = { sign: 0, coefficient: String(n), exponent: 0 };
      expect(decodeDecFloat(encodeDecFloat(d, DECIMAL64), DECIMAL64)).toEqual(d);
    }
    const cases: Array<[DecFloat, typeof DECIMAL64]> = [
      [{ sign: 0, coefficient: '9999999999999999', exponent: 369 }, DECIMAL64],
      [{ sign: 0, coefficient: '1', exponent: -398 }, DECIMAL64],
      [{ sign: 1, coefficient: '8888888888888888', exponent: -17 }, DECIMAL64],
      [{ sign: 0, coefficient: '9999999999999999999999999999999999', exponent: 6111 }, DECIMAL128],
      [{ sign: 0, coefficient: '1', exponent: -6176 }, DECIMAL128],
      [{ sign: 1, coefficient: '1234567890123456789012345678901234', exponent: 0 }, DECIMAL128],
    ];
    for (const [d, f] of cases) expect(decodeDecFloat(encodeDecFloat(d, f), f)).toEqual(d);
    expect(() => encodeDecFloat({ sign: 0, coefficient: '1'.repeat(17), exponent: 0 }, DECIMAL64)).toThrow(RangeError);
    expect(() => encodeDecFloat({ sign: 0, coefficient: '1', exponent: 400 }, DECIMAL64)).toThrow(RangeError);
  });

  it('schreibt Text nach to-scientific-string und liest ihn zurück', () => {
    const t = (coefficient: string, exponent: number, sign: 0 | 1 = 0) => decFloatToString({ sign, coefficient, exponent });
    expect(t('10', -1)).toBe('1.0');
    expect(t('100', -2)).toBe('1.00');
    expect(t('0', 0, 1)).toBe('-0');
    expect(t('0', -3)).toBe('0.000');
    expect(t('123456', -3, 1)).toBe('-123.456');
    expect(t('9999999999999999', 369)).toBe('9.999999999999999E+384');
    expect(t('1', -398)).toBe('1E-398');
    expect(t('1', -6)).toBe('0.000001');
    expect(t('1', -7)).toBe('1E-7');
    expect(t('12', 3)).toBe('1.2E+4');
    for (const s of ['1.0', '1.00', '-0', '0.000', '-123.456', '9.999999999999999E+384', '1E-398', '0.000001', '1.2E+4']) {
      expect(decFloatToString(parseDecFloat(s))).toBe(s);
    }
    expect(parseDecFloat('-Inf')).toMatchObject({ sign: 1, special: 'Infinity' });
    expect(parseDecFloat('snan').special).toBe('sNaN');
    expect(() => parseDecFloat('abc')).toThrow(RangeError);
  });
});

describe('Zeichensätze', () => {
  it('findet Sätze nach Kennung (mit Sortierfolge im oberen Byte) und Namen', () => {
    expect(charsetById(4).name).toBe('UTF8');
    expect(charsetById(4 | (1 << 8)).name).toBe('UTF8');
    expect(charsetById(3).bytesPerChar).toBe(3);
    expect(charsetByName('win1252')?.id).toBe(53);
    expect(charsetByName('UTF_8')?.id).toBe(4);
    expect(charsetById(200).decoder).toBeUndefined();
  });

  it('dekodiert UTF8, ISO8859_1 (echtes Latin-1) und WIN1252', () => {
    const utf8 = charsetById(4);
    const buf = Buffer.from([0x80, 0xe4, 0x93]);
    expect(textDecoder(charsetById(21), utf8)(buf, 0, 3)).toBe('\u0080ä\u0093');
    expect(textDecoder(charsetById(53), utf8)(buf, 0, 3)).toBe('€ä“');
    expect(textDecoder(utf8, utf8)(Buffer.from('😀x'), 0, 5)).toBe('😀x');
    // NONE: wie der Zeichensatz der Verbindung
    expect(textDecoder(charsetById(0), utf8)(Buffer.from('ä'), 0, 2)).toBe('ä');
  });
});
