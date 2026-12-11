// Führt genau eine Kombination aus Szenario, Treiber und Modus in diesem Prozess aus und schreibt
// das Ergebnis als JSON (eine Zeile mit Präfix "RESULT ") auf stdout. Wird vom Runner als eigener
// Kindprozess gestartet (node --expose-gc, TZ=UTC), damit Messungen sich nicht beeinflussen.
//
// Aufruf: node --expose-gc bench/node/run-one.ts --driver <name> --scenario <B1..B8> --mode <modus> [--quick]

import { parseArgs } from 'node:util';
import { type Checksum, sameChecksum } from './checksum.ts';
import { type Mode, measure, type ScenarioId } from './config.ts';
import type { Driver } from './drivers/types.ts';

export const DRIVERS: Record<string, () => Promise<Driver>> = {
  fastfirebird: async () => (await import('./drivers/fastfirebird.ts')).driver,
  'node-firebird': async () => (await import('./drivers/node-firebird.ts')).driver,
  'node-firebird-driver-native': async () => (await import('./drivers/driver-native.ts')).driver,
};

export interface RunResult {
  scenario: ScenarioId;
  driver: string;
  driverVersion?: string;
  mode: Mode;
  node: string;
  quick: boolean;
  unsupported?: string;
  error?: string;
  warmupMs?: number[];
  timesMs?: number[];
  checksum?: Checksum;
  checksumConsistent?: boolean;
  wire?: unknown;
  peakRssBytes?: number;
  note?: string;
}

async function main(): Promise<RunResult> {
  const { values } = parseArgs({
    options: {
      driver: { type: 'string' },
      scenario: { type: 'string' },
      mode: { type: 'string' },
      quick: { type: 'boolean', default: false },
    },
  });
  const id = values.scenario as ScenarioId;
  const mode = values.mode as Mode;
  const base: RunResult = {
    scenario: id,
    driver: values.driver ?? '?',
    mode,
    node: process.version,
    quick: process.env.FFB_QUICK === '1',
  };
  const load = DRIVERS[values.driver ?? ''];
  if (!load) return { ...base, error: `Unbekannter Treiber ${values.driver}` };
  const driver = await load();
  base.driverVersion = driver.version;

  const impl = driver.create(id, mode);
  if ('unsupported' in impl) return { ...base, unsupported: impl.unsupported };

  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {});
  const wire = await impl.setup();
  const warmupMs: number[] = [];
  const timesMs: number[] = [];
  let first: Checksum | undefined;
  let consistent = true;

  let failure: unknown;
  try {
    for (let i = 0; i < measure.warmup + measure.iterations; i++) {
      await impl.before?.();
      gc();
      const t0 = performance.now();
      const fromRun = await impl.run();
      const ms = performance.now() - t0;
      const fromAfter = await impl.after?.();
      const sum = fromAfter ?? fromRun;
      if (i < measure.warmup) warmupMs.push(ms);
      else timesMs.push(ms);
      if (!first) first = sum;
      else if (!sameChecksum(first, sum)) consistent = false;
    }
  } catch (e) {
    failure = e;
  }
  try {
    await impl.teardown();
  } catch (e) {
    // Ein Fehler beim Aufräumen darf den eigentlichen Fehler nicht verdecken.
    failure ??= e;
  }
  if (failure) throw failure;

  return {
    ...base,
    warmupMs,
    timesMs,
    checksum: first,
    checksumConsistent: consistent,
    wire,
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
    note: impl.note,
  };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main()
    .then((r) => {
      process.stdout.write(`RESULT ${JSON.stringify(r)}\n`);
      process.exit(0);
    })
    .catch((e: Error) => {
      process.stdout.write(`RESULT ${JSON.stringify({ error: e.stack ?? String(e) })}\n`);
      process.exit(1);
    });
}
