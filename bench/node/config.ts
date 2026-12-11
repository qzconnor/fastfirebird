// Liest bench/scenarios.json (gemeinsam mit bench/dotnet).

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export type Kind = 'int' | 'bigint' | 'double' | 'varchar' | 'timestamp' | 'numeric' | 'boolean' | 'date' | 'char';

export interface Column {
  name: string;
  sql: string;
  type: Kind;
  length?: number;
  scale?: number;
  nullable?: boolean;
}

export type ScenarioId = 'B1' | 'B2' | 'B3' | 'B4' | 'B5' | 'B6w' | 'B6r' | 'B7' | 'B8' | 'B8c';
export type Mode = 'connect' | 'cursor' | 'arrays' | 'objects' | 'batch' | 'stream';

export const SCENARIO_ORDER: ScenarioId[] = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6w', 'B6r', 'B7', 'B8', 'B8c'];

/**
 * Akzeptanzkriterien (HANDOVER.md): höchstes Verhältnis eigener Treiber / .NET je Szenario und Modus;
 * null = nur dokumentieren. Der erste Modus je Szenario ist zugleich der Modus des .NET-Gegenstücks.
 */
export const TARGETS: Record<ScenarioId, Partial<Record<Mode, number | null>>> = {
  B1: { connect: 1.0 },
  B2: { arrays: 1.0 },
  B3: { cursor: 1.0, arrays: 1.3, objects: null },
  B4: { cursor: 1.0, arrays: 1.3 },
  B5: { batch: 1.0 },
  B6w: { stream: 1.0 },
  B6r: { stream: 1.0 },
  B7: { arrays: 1.0 },
  B8: { cursor: 1.0 },
  B8c: { cursor: null },
};

export interface ServerConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  charset: string;
}

// biome-ignore lint/suspicious/noExplicitAny: JSON-Konfiguration
export const scenarios: any = JSON.parse(readFileSync(join(repoRoot, 'bench', 'scenarios.json'), 'utf8'));

export const quick = process.env.FFB_QUICK === '1';
export const seed: number = scenarios.seed;
export const server: ServerConfig = scenarios.server;

/** Konfigurationsschlüssel des Szenarios (B6w/B6r -> B6, B8/B8c -> eigener Eintrag, Daten von B3). */
function entry(id: string) {
  const key = id.startsWith('B6') ? 'B6' : id;
  return scenarios.scenarios[key];
}

/** Szenario, dessen Daten und SQL genutzt werden (B8/B8c: B3). */
export function dataOf(id: ScenarioId): ScenarioId {
  return (entry(id).basedOn as ScenarioId | undefined) ?? id;
}

/**
 * Szenarien nur für Node: .NET-Szenario, mit dessen Prüfsumme und Zeit verglichen wird (B8c: ChaCha64 gegen .NET
 * B8 mit Arc4, weil der .NET-Treiber kein ChaCha kann).
 */
export function dotnetReference(id: ScenarioId): ScenarioId | undefined {
  return entry(id).dotnetReference;
}

/** Erwartete Leitungsverschlüsselung je Szenario (aus wireCrypt/wireCryptPlugin; sonst unverschlüsselt). */
export function expectedWire(id: ScenarioId): { encrypted: 'TRUE' | 'FALSE'; plugin: string | null } {
  const e = entry(id);
  return e.wireCrypt === 'Required' ? { encrypted: 'TRUE', plugin: e.wireCryptPlugin ?? null } : { encrypted: 'FALSE', plugin: null };
}

/** Parameter eines Szenarios; im Quick-Modus gilt der Wert aus "quick", falls vorhanden. */
export function param(id: string, key: string): number {
  const s = entry(id);
  if (quick && s.quick && s.quick[key] !== undefined) return s.quick[key];
  return s[key];
}

export function text(id: string, key: string): string {
  return entry(id)[key];
}

/** SQL mit eingesetztem {rows}. */
export function sql(id: string, key = 'sql', rowsFrom?: string): string {
  let s: string = entry(id)[key];
  if (s.includes('{rows}')) s = s.replace('{rows}', String(param(rowsFrom ?? id, 'rows')));
  return s;
}

export function columns(id: string): Column[] {
  return entry(id).columns;
}

/** Messparameter wie BenchmarkDotNet (RunStrategy.Monitoring): Aufwärm- und Messdurchläufe, keine weiteren. */
export const measure: { warmup: number; iterations: number } = {
  warmup: scenarios.measure.warmup,
  iterations: scenarios.measure.iterations,
};

/** MINSTD wie in der Datenerzeugung: x = x * 48271 mod 2147483647 (exakt in double, da x * 48271 < 2^53). */
export class Minstd {
  private x: number;
  constructor(s: number) {
    this.x = s;
  }
  next(): number {
    this.x = (this.x * 48271) % 2147483647;
    return this.x;
  }
}

/** B6: deterministische Bytes, je 4 Byte ein MINSTD-Wert (Little Endian). */
export function blobBytes(count: number): Buffer {
  const buf = Buffer.allocUnsafe(count);
  const g = new Minstd(seed + 4);
  let i = 0;
  for (; i + 3 < count; i += 4) buf.writeUInt32LE(g.next(), i);
  buf.fill(0, i);
  return buf;
}

/** B7: Query-IDs, wie in bench/dotnet. */
export function b7Ids(): number[] {
  const n = param('B7', 'queries');
  const rows: number = scenarios.data.b3Rows;
  const g = new Minstd(seed + 3);
  return Array.from({ length: n }, () => (g.next() % rows) + 1);
}
