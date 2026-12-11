// Datum, Uhrzeit und Zeitzonen im Firebird-Format.
//
// DATE: Tage seit 1858-11-17 (Modified Julian Date), proleptischer gregorianischer Kalender.
// TIME: Zehntausendstelsekunden seit Mitternacht (0 ... 863 999 999).
// TIMESTAMP: DATE und TIME hintereinander.
// Mit Zeitzone (FB 4+): Werte in UTC plus Zonenkennung; Kennungen bis 2878 sind feste Abstände
// (Kennung - 1439 Minuten), darüber Regionen von 65535 abwärts (src/common/TimeZoneUtil.cpp:
// ONE_DAY, offsetZoneToDisplacement; src/include/firebird/TimeZones.h).

import { TIME_ZONE_NAMES } from './timezones.ts';

/** Tage von 1858-11-17 bis 1970-01-01. */
export const MJD_UNIX_EPOCH = 40587;
/** TIME-Einheiten je Sekunde und je Tag. */
export const TIME_UNITS_PER_SECOND = 10000;
export const TIME_UNITS_PER_DAY = 86400 * TIME_UNITS_PER_SECOND;

/** Größte Kennung einer Zone mit festem Abstand (TimeZoneUtil.cpp: ONE_DAY * 2 mit ONE_DAY = 24 * 60 - 1). */
const OFFSET_ZONE_MAX = 2 * (24 * 60 - 1);
const OFFSET_ZONE_ZERO = 24 * 60 - 1;

const MS_PER_DAY = 86400000;

/**
 * Kalenderdatum zu Tagen seit 1970-01-01 (gregorianisch, auch vor 1582).
 * Rechnung über Zyklen von 400 Jahren mit März als erstem Monat, damit der Schalttag am Jahresende liegt.
 */
export function epochDaysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const shiftedMonth = month > 2 ? month - 3 : month + 9;
  const dayOfYear = Math.floor((153 * shiftedMonth + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

/** Tage seit 1970-01-01 zu [Jahr, Monat 1-12, Tag 1-31]. Umkehrung von epochDaysFromCivil. */
export function civilFromEpochDays(days: number): [number, number, number] {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const dayOfEra = z - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365,
  );
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const shiftedMonth = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * shiftedMonth + 2) / 5) + 1;
  const month = shiftedMonth < 10 ? shiftedMonth + 3 : shiftedMonth - 9;
  return [month <= 2 ? yearOfEra + era * 400 + 1 : yearOfEra + era * 400, month, day];
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : `${n}`);

function pad4(n: number): string {
  if (n >= 1000) return `${n}`;
  if (n >= 100) return `0${n}`;
  if (n >= 10) return `00${n}`;
  return `000${n}`;
}

/** DATE als "YYYY-MM-DD". */
export function formatDate(mjd: number): string {
  const [y, m, d] = civilFromEpochDays(mjd - MJD_UNIX_EPOCH);
  return `${pad4(y)}-${pad2(m)}-${pad2(d)}`;
}

/** TIME als "HH:MM:SS.ffff". */
export function formatTime(units: number): string {
  const seconds = Math.floor(units / TIME_UNITS_PER_SECOND);
  const fraction = units - seconds * TIME_UNITS_PER_SECOND;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds - h * 3600) / 60);
  const s = seconds - h * 3600 - m * 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}.${pad4(fraction)}`;
}

/** TIMESTAMP als "YYYY-MM-DDTHH:MM:SS.ffff". */
export function formatTimestamp(mjd: number, units: number): string {
  return `${formatDate(mjd)}T${formatTime(units)}`;
}

/** Wandzeit als UTC gelesen, in Millisekunden seit 1970 (Bruchteile bleiben als Nachkommastellen). */
export function timestampToEpochMs(mjd: number, units: number): number {
  return (mjd - MJD_UNIX_EPOCH) * MS_PER_DAY + units / 10;
}

/**
 * Lokale Zeit `ms` Millisekunden nach Mitternacht des Tages `days` (seit 1970) als Date, genau wie
 * `new Date(y, m - 1, d, 0, 0, 0, ms)`. Jahre 0 bis 99 deutet der Konstruktor als 1900 bis 1999, deshalb dort
 * über setFullYear (danach setHours, damit die lokale Zeit mit dem richtigen Jahr bestimmt wird).
 */
function exactLocalDate(days: number, ms: number): Date {
  const [y, m, d] = civilFromEpochDays(days);
  if (y >= 100) return new Date(y, m - 1, d, 0, 0, 0, ms);
  const date = new Date(2000, 0, 1);
  date.setFullYear(y, m - 1, d);
  date.setHours(0, 0, 0, ms);
  return date;
}

// Abstand Wandzeit - UTC je Tag, direkt adressiert über die unteren Bits der Tagesnummer (16384 Tage, gut 44
// Jahre ohne Überschneidung; 128 KB, erst bei Bedarf angelegt). JS rechnet Abstände in ganzen Millisekunden, sie
// passen in Int32. Ein Tag kommt nur in den Cache, wenn der Abstand zu Beginn und am Ende gleich ist; Tage mit
// Zeitumstellung gehen immer den genauen Weg. (Zwei Umstellungen am selben Tag, die sich aufheben, sind nicht
// abgedeckt; das kommt in tzdata nicht vor.)
const DAY_CACHE_BITS = 14;
const DAY_CACHE_MASK = (1 << DAY_CACHE_BITS) - 1;
const NO_DAY = -0x80000000;
let cachedDay: Int32Array | undefined;
let cachedOffset: Int32Array | undefined;
let cachedTz: string | undefined = process.env.TZ;

/** Cache der lokalen Abstände leeren, falls sich process.env.TZ geändert hat (Aufruf je Ausführung, nicht je Wert). */
export function checkLocalTimeZone(): void {
  const tz = process.env.TZ;
  if (tz !== cachedTz) {
    cachedTz = tz;
    cachedDay?.fill(NO_DAY);
  }
}

function localDateSlow(days: number, ms: number): Date {
  const wall = days * MS_PER_DAY;
  const start = wall - exactLocalDate(days, 0).getTime();
  const end = wall + MS_PER_DAY - 1 - exactLocalDate(days, MS_PER_DAY - 1).getTime();
  if (start !== end) return exactLocalDate(days, ms);
  if (!cachedDay || !cachedOffset) {
    cachedDay = new Int32Array(DAY_CACHE_MASK + 1).fill(NO_DAY);
    cachedOffset = new Int32Array(DAY_CACHE_MASK + 1);
  }
  cachedDay[days & DAY_CACHE_MASK] = days;
  cachedOffset[days & DAY_CACHE_MASK] = start;
  return new Date(wall + ms - start);
}

/** Wandzeit als lokale Zeit (wie `new Date(y, m, d, ...)`); Bruchteile unter einer Millisekunde entfallen. */
export function timestampToLocalDate(mjd: number, units: number): Date {
  const days = mjd - MJD_UNIX_EPOCH;
  const ms = Math.floor(units / 10);
  if (cachedDay !== undefined && cachedDay[days & DAY_CACHE_MASK] === days) {
    return new Date(days * MS_PER_DAY + ms - (cachedOffset as Int32Array)[days & DAY_CACHE_MASK]);
  }
  return localDateSlow(days, ms);
}

/** Zeitpunkt (UTC) als Date; Bruchteile unter einer Millisekunde entfallen. */
export function timestampToUtcDate(mjd: number, units: number): Date {
  return new Date((mjd - MJD_UNIX_EPOCH) * MS_PER_DAY + Math.floor(units / 10));
}

/** Lokales Datum eines Date als Firebird-DATE. */
export function dateToMjd(date: Date): number {
  return epochDaysFromCivil(date.getFullYear(), date.getMonth() + 1, date.getDate()) + MJD_UNIX_EPOCH;
}

/** Lokale Uhrzeit eines Date als Firebird-TIME. */
export function dateToTimeUnits(date: Date): number {
  return ((date.getHours() * 60 + date.getMinutes()) * 60 + date.getSeconds()) * TIME_UNITS_PER_SECOND + date.getMilliseconds() * 10;
}

/** UTC-Datum eines Date als Firebird-DATE. */
export function utcDateToMjd(date: Date): number {
  return Math.floor(date.getTime() / MS_PER_DAY) + MJD_UNIX_EPOCH;
}

/** UTC-Uhrzeit eines Date als Firebird-TIME. */
export function utcDateToTimeUnits(date: Date): number {
  const ms = date.getTime();
  return (ms - Math.floor(ms / MS_PER_DAY) * MS_PER_DAY) * 10;
}

/** Zonenname zur Kennung: Region (z. B. "Europe/Berlin") oder fester Abstand ("+05:30", "-14:00"). */
export function timeZoneName(id: number): string {
  if (id <= OFFSET_ZONE_MAX) {
    const minutes = id - OFFSET_ZONE_ZERO;
    const abs = Math.abs(minutes);
    return `${minutes < 0 ? '-' : '+'}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
  }
  const name = TIME_ZONE_NAMES[65535 - id];
  if (name === undefined) throw new RangeError(`Unbekannte Zeitzonen-Kennung ${id}`);
  return name;
}

let zoneIds: Map<string, number> | undefined;

/** Kennung zu einem Zonennamen oder "+hh:mm"; Groß-/Kleinschreibung egal. undefined, wenn unbekannt. */
export function timeZoneId(name: string): number | undefined {
  const offset = /^([+-])(\d{1,2}):(\d{2})$/.exec(name);
  if (offset) {
    const minutes = Number(offset[2]) * 60 + Number(offset[3]);
    if (minutes > OFFSET_ZONE_ZERO) return undefined;
    return OFFSET_ZONE_ZERO + (offset[1] === '-' ? -minutes : minutes);
  }
  if (!zoneIds) {
    zoneIds = new Map();
    for (let i = 0; i < TIME_ZONE_NAMES.length; i++) zoneIds.set(TIME_ZONE_NAMES[i].toUpperCase(), 65535 - i);
  }
  return zoneIds.get(name.toUpperCase());
}
