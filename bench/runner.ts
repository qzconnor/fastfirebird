// Benchmark-Runner (HANDOVER.md, "Benchmarks"):
//   1. Server starten und Benchmark-Daten sicherstellen (nur mit Docker-Zugriff, sonst --no-server)
//   2. .NET-Suite (BenchmarkDotNet), dann Node-Suite (je Kombination ein eigener Kindprozess)
//   3. Median/p95 einheitlich aus den Einzelzeiten, Prüfsummen und Wire-Status prüfen, Regressionen markieren
//   4. bench/results/<datum>-<commit>-<host>[-quick].json schreiben und BENCHMARKS.md neu erzeugen
//
// Aufruf: node bench/runner.ts [--quick] [--only B1,B3] [--drivers node-firebird,...]
//                              [--skip-dotnet] [--skip-node] [--no-server] [--host <name>]
//                              [--results-dir <dir>] [--no-report] [--all-hosts]

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { cpus, release, totalmem, type } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Checksum } from './node/checksum.ts';
import {
  dataOf,
  dotnetReference,
  expectedWire,
  type Mode,
  repoRoot,
  SCENARIO_ORDER,
  type ScenarioId,
  scenarios,
  server,
  TARGETS,
} from './node/config.ts';
import { envFor } from './node/drivers/driver-native.ts';
import { DRIVERS, type RunResult } from './node/run-one.ts';
import { percentile } from './node/stats.ts';
import { writeReport } from './report.ts';
import { ensureData, serverConfig } from './setup/data.ts';
import { ensureFbClient } from './setup/fbclient.ts';
import { holdDatabaseOpen } from './setup/keeper.ts';

export interface Stats {
  medianMs: number;
  p95Ms: number;
  minMs: number;
  maxMs: number;
  timesMs: number[];
  warmupMs?: number[];
}

export interface ClientResult {
  client: 'dotnet' | 'node';
  driver: string;
  driverVersion?: string;
  mode: Mode;
  stats?: Stats;
  checksum?: Checksum;
  checksumConsistent?: boolean;
  checksumMatchesDotnet?: boolean;
  wire?: { encrypted: string | null; plugin: string | null; compressed: string | null; engine: string | null };
  wireAsExpected?: boolean;
  peakRssBytes?: number;
  note?: string;
  unsupported?: string;
  error?: string;
  regression?: { previousMedianMs: number; changePct: number };
}

export interface ScenarioResult {
  id: ScenarioId;
  title: string;
  results: ClientResult[];
}

export interface BenchRun {
  date: string;
  commit: string;
  dirty: boolean;
  host: string;
  quick: boolean;
  environment: Record<string, string | number>;
  tcpConnectMedianMs: number;
  /** firebird.conf ohne Kommentare; fehlt bei Läufen ohne Docker-Zugriff (--no-server). */
  serverConfig?: string[];
  scenarios: ScenarioResult[];
}

// ------------------------------------------------------------------ Hilfsfunktionen

function stats(timesMs: number[], warmupMs?: number[]): Stats {
  return {
    medianMs: percentile(timesMs, 0.5),
    p95Ms: percentile(timesMs, 0.95),
    minMs: Math.min(...timesMs),
    maxMs: Math.max(...timesMs),
    timesMs,
    warmupMs,
  };
}

function detectHost(): string {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'linux') {
    try {
      if (/microsoft/i.test(readFileSync('/proc/version', 'utf8'))) return 'wsl2';
    } catch {}
    return 'linux';
  }
  return process.platform;
}

function git(...args: string[]): string {
  const r = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
  return (r.stdout ?? '').trim();
}

const QUICK_LABEL: Record<string, (v: number) => string> = {
  connects: (v) => `${v.toLocaleString('de-DE')} Verbindungen`,
  executions: (v) => `${v.toLocaleString('de-DE')} Ausführungen`,
  rows: (v) => `${v.toLocaleString('de-DE')} Zeilen`,
  bytes: (v) => `${v / 2 ** 20} MiB`,
  queries: (v) => `${v.toLocaleString('de-DE')} Queries`,
};

/** Titel aus scenarios.json; im Quick-Modus mit den tatsächlich verwendeten Mengen. */
function title(id: ScenarioId, quick: boolean): string {
  const base = id === 'B6w' ? 'BLOB 100 MiB schreiben' : id === 'B6r' ? 'BLOB 100 MiB lesen' : scenarios.scenarios[id].title;
  if (!quick) return base;
  const key = id.startsWith('B6') ? 'B6' : dataOf(id);
  const q: Record<string, number> = scenarios.scenarios[key].quick ?? {};
  const parts = Object.entries(q)
    .filter(([k]) => QUICK_LABEL[k])
    .map(([k, v]) => QUICK_LABEL[k](v));
  return parts.length > 0 ? `${base} (Quick: ${parts.join(', ')})` : base;
}

async function tcpConnectMedian(count = 30): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < count; i++) {
    const t0 = performance.now();
    await new Promise<void>((resolve, reject) => {
      const s = connect({ host: server.host, port: server.port }, () => {
        s.destroy();
        resolve();
      });
      s.on('error', reject);
    });
    times.push(performance.now() - t0);
  }
  return percentile(times, 0.5);
}

function log(msg: string) {
  process.stdout.write(`[bench] ${msg}\n`);
}

function wireOk(id: ScenarioId, wire: ClientResult['wire']): boolean | undefined {
  if (!wire) return undefined;
  const e = expectedWire(id);
  return wire.encrypted === e.encrypted && (e.plugin === null || wire.plugin === e.plugin);
}

// ------------------------------------------------------------------ .NET-Suite

/** Einzelmessung im JSON-Export von BenchmarkDotNet (JsonExporter.Full). */
interface BdnMeasurement {
  IterationMode: string;
  IterationStage: string;
  Operations: number;
  Nanoseconds: number;
}

interface DotnetOut {
  checksum?: Checksum;
  checksumConsistent?: boolean;
  wire?: ClientResult['wire'];
  peakRssBytes?: number;
  note?: string | null;
  driver?: string;
}

async function runDotnet(ids: ScenarioId[], quick: boolean, tmp: string): Promise<Map<ScenarioId, ClientResult>> {
  const artifacts = join(tmp, 'dotnet-artifacts');
  const out = join(tmp, 'dotnet');
  rmSync(artifacts, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const logFile = join(tmp, 'dotnet.log');
  const args = [
    'run',
    '-c',
    'Release',
    '--project',
    join(repoRoot, 'bench', 'dotnet'),
    '--',
    'bench',
    '--only',
    ids.join(','),
    '--artifacts',
    artifacts,
  ];
  if (quick) args.push('--quick');
  log(`.NET-Suite: ${ids.join(', ')} (Log: ${logFile})`);
  const code = await new Promise<number>((resolve) => {
    const p = spawn('dotnet', args, { cwd: repoRoot, env: { ...process.env, TZ: 'UTC', FFB_OUT: out, FFB_ROOT: repoRoot } });
    const chunks: Buffer[] = [];
    const onData = (d: Buffer) => {
      chunks.push(d);
      for (const line of d.toString().split('\n')) {
        if (
          /^\/\/ (Benchmark|\*\*\*\*\* Found|Validating)|Benchmark Process Exited|^\/\/ \*\*\*\*\* BenchmarkRunner: (Start|Finish)/.test(
            line.trim(),
          )
        )
          log(`  .NET ${line.trim()}`);
      }
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('close', (c) => {
      writeFileSync(logFile, Buffer.concat(chunks));
      resolve(c ?? 1);
    });
  });
  if (code !== 0) log(`.NET-Suite beendet mit Code ${code}, Details in ${logFile}`);

  const results = new Map<ScenarioId, ClientResult>();
  const reportDir = join(artifacts, 'results');
  const reports = existsSync(reportDir) ? readdirSync(reportDir).filter((f) => f.endsWith('-report-full.json')) : [];
  const times = new Map<string, { actual: number[]; warmup: number[] }>();
  for (const f of reports) {
    const j = JSON.parse(readFileSync(join(reportDir, f), 'utf8'));
    for (const b of j.Benchmarks as { Type: string; Measurements: BdnMeasurement[] }[]) {
      const ms = (stage: string) =>
        b.Measurements.filter((m) => m.IterationMode === 'Workload' && m.IterationStage === stage).map(
          (m) => m.Nanoseconds / m.Operations / 1e6,
        );
      times.set(b.Type, { actual: ms('Result'), warmup: ms('Warmup') });
    }
  }
  for (const id of ids) {
    const r: ClientResult = { client: 'dotnet', driver: 'FirebirdClient', mode: Object.keys(TARGETS[id])[0] as Mode };
    const t = times.get(id);
    const outFile = join(out, `${id}.json`);
    if (existsSync(outFile)) {
      const o: DotnetOut = JSON.parse(readFileSync(outFile, 'utf8'));
      r.driverVersion = o.driver?.replace('FirebirdSql.Data.FirebirdClient ', '');
      r.checksum = o.checksum;
      r.checksumConsistent = o.checksumConsistent;
      r.wire = o.wire;
      r.peakRssBytes = o.peakRssBytes;
      r.note = o.note ?? undefined;
    }
    if (t && t.actual.length > 0) r.stats = stats(t.actual, t.warmup);
    else r.error = `keine Messwerte (siehe ${logFile})`;
    r.wireAsExpected = wireOk(id, r.wire);
    results.set(id, r);
  }
  return results;
}

// ------------------------------------------------------------------ Node-Suite

async function runNodeOne(driver: string, id: ScenarioId, mode: Mode, quick: boolean): Promise<RunResult> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), TZ: 'UTC', FFB_QUICK: quick ? '1' : '0' };
  if (driver === 'node-firebird-driver-native') Object.assign(env, envFor(id));
  const args = ['--expose-gc', join(repoRoot, 'bench', 'node', 'run-one.ts'), '--driver', driver, '--scenario', id, '--mode', mode];
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd: repoRoot, env });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => {
      stdout += d;
    });
    p.stderr.on('data', (d) => {
      stderr += d;
    });
    p.on('close', () => {
      const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
      if (!line) {
        resolve({ scenario: id, driver, mode, node: process.version, quick, error: `kein Ergebnis: ${(stderr || stdout).slice(-1500)}` });
        return;
      }
      resolve({ scenario: id, driver, mode, node: process.version, quick, ...JSON.parse(line.slice(7)) });
    });
  });
}

async function runNode(ids: ScenarioId[], drivers: string[], quick: boolean): Promise<Map<ScenarioId, ClientResult[]>> {
  const results = new Map<ScenarioId, ClientResult[]>();
  for (const id of ids) {
    const list: ClientResult[] = [];
    for (const name of drivers) {
      const driver = await DRIVERS[name]();
      const modes = driver.modes[id] ?? [];
      // z. B. WSL ohne C++-Compiler: das native Addon von node-firebird-driver-native fehlt
      const unavailable = driver.unavailable?.();
      for (const mode of modes) {
        if (unavailable) {
          list.push({ client: 'node', driver: name, driverVersion: driver.version, mode, unsupported: unavailable });
          log(`  Node ${id} ${name} ${mode}: n/a (${unavailable})`);
          continue;
        }
        const t0 = performance.now();
        const r = await runNodeOne(name, id, mode, quick);
        const secs = ((performance.now() - t0) / 1000).toFixed(1);
        const c: ClientResult = {
          client: 'node',
          driver: name,
          driverVersion: r.driverVersion ?? driver.version,
          mode,
          checksum: r.checksum,
          checksumConsistent: r.checksumConsistent,
          wire: r.wire as ClientResult['wire'],
          peakRssBytes: r.peakRssBytes,
          note: r.note,
          unsupported: r.unsupported,
          error: r.error,
        };
        if (r.timesMs && r.timesMs.length > 0) c.stats = stats(r.timesMs, r.warmupMs);
        c.wireAsExpected = wireOk(id, c.wire);
        list.push(c);
        const status = c.unsupported
          ? `n/a (${c.unsupported})`
          : c.error
            ? `FEHLER ${c.error.split('\n')[0]}`
            : `Median ${c.stats?.medianMs.toFixed(1)} ms`;
        log(`  Node ${id} ${name} ${mode}: ${status} [${secs} s]`);
      }
    }
    results.set(id, list);
  }
  return results;
}

// ------------------------------------------------------------------ Ablauf

function previousRun(dir: string, host: string, quick: boolean, exclude: string): BenchRun | undefined {
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== exclude)
    .sort();
  for (let i = files.length - 1; i >= 0; i--) {
    const run: BenchRun = JSON.parse(readFileSync(join(dir, files[i]), 'utf8'));
    if (run.host === host && run.quick === quick) return run;
  }
  return undefined;
}

function markRegressions(run: BenchRun, prev: BenchRun | undefined) {
  if (!prev) return;
  for (const s of run.scenarios) {
    const ps = prev.scenarios.find((x) => x.id === s.id);
    if (!ps) continue;
    for (const r of s.results) {
      const pr = ps.results.find((x) => x.client === r.client && x.driver === r.driver && x.mode === r.mode);
      if (!pr?.stats || !r.stats) continue;
      const changePct = (r.stats.medianMs / pr.stats.medianMs - 1) * 100;
      if (changePct > 5) r.regression = { previousMedianMs: pr.stats.medianMs, changePct };
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      quick: { type: 'boolean', default: false },
      only: { type: 'string' },
      drivers: { type: 'string' },
      'skip-dotnet': { type: 'boolean', default: false },
      'skip-node': { type: 'boolean', default: false },
      'no-server': { type: 'boolean', default: false },
      host: { type: 'string' },
      'results-dir': { type: 'string' },
      'no-report': { type: 'boolean', default: false },
      'all-hosts': { type: 'boolean', default: false },
    },
  });
  const quick = values.quick ?? false;
  const host = values.host ?? detectHost();
  const resultsDir = values['results-dir'] ?? join(repoRoot, 'bench', 'results');
  const tmp = join(repoRoot, 'bench', 'results', 'tmp', `${host}${quick ? '-quick' : ''}`);
  mkdirSync(tmp, { recursive: true });
  const only = values.only?.split(',').map((s) => s.trim().toUpperCase());
  const ids = SCENARIO_ORDER.filter((id) => !only || only.includes(id.toUpperCase()) || (only.includes('B6') && id.startsWith('B6')));
  const drivers = values.drivers?.split(',').map((s) => s.trim()) ?? Object.keys(DRIVERS);

  // Stand zu Beginn festhalten: gemessen wird der Code, der beim Start ausgecheckt ist
  const started = new Date().toISOString();
  const commit = git('rev-parse', '--short', 'HEAD') || 'ohne-commit';
  const dirty = git('status', '--porcelain').length > 0;

  log(`Host ${host}, ${quick ? 'Quick-Modus' : 'volle Größe'}, Szenarien ${ids.join(', ')}`);
  if (!values['no-server']) {
    log('Server fb5 starten');
    const up = spawnSync('docker', ['compose', 'up', '-d', '--wait', 'fb5'], { cwd: repoRoot, encoding: 'utf8' });
    if (up.status !== 0) throw new Error(`docker compose up fehlgeschlagen:\n${up.stderr}`);
    log('Benchmark-Daten prüfen');
    const d = ensureData();
    log(d.generated ? `Daten erzeugt in ${d.seconds.toFixed(0)} s (${d.fingerprint})` : `Daten aktuell (${d.fingerprint})`);
  }
  if (drivers.includes('node-firebird-driver-native')) await ensureFbClient();

  // Datenbank während des ganzen Laufs offen halten (Begründung in bench/setup/keeper.ts)
  const closeKeeper = await holdDatabaseOpen();
  try {
    await measureAll();
  } finally {
    await closeKeeper();
  }

  async function measureAll() {
    const tcp = await tcpConnectMedian();
    log(`TCP-Verbindungsaufbau zum Server: Median ${tcp.toFixed(3)} ms`);

    // Szenarien nur für Node (B8c) laufen auf .NET-Seite nicht; verglichen wird mit ihrem Referenzszenario.
    const dotnetIds = ids.filter((id) => !dotnetReference(id));
    const dotnet = values['skip-dotnet'] ? new Map<ScenarioId, ClientResult>() : await runDotnet(dotnetIds, quick, tmp);
    const node = values['skip-node'] ? new Map<ScenarioId, ClientResult[]>() : await runNode(ids, drivers, quick);

    const dotnetVersion = spawnSync('dotnet', ['--version'], { encoding: 'utf8' }).stdout?.trim() ?? '?';
    const run: BenchRun = {
      date: started,
      commit,
      dirty,
      host,
      quick,
      environment: {
        os: `${type()} ${release()}`,
        cpu: cpus()[0]?.model.replace(/\s+/g, ' ').trim() ?? '?',
        logicalCpus: cpus().length,
        memoryGb: Math.round(totalmem() / 2 ** 30),
        node: process.version,
        dotnetSdk: dotnetVersion,
        server: 'firebirdsql/firebird:5.0.4 (4 CPUs, 4 GB, Forced Writes aus, Datenbank durch Halteverbindung offen)',
        dotnetPacketSize: scenarios.dotnet.packetSize,
      },
      tcpConnectMedianMs: tcp,
      serverConfig: values['no-server'] ? undefined : serverConfig(),
      scenarios: ids.map((id) => {
        const d = dotnet.get(id);
        const ref = d ?? dotnet.get(dotnetReference(id) as ScenarioId);
        const n = node.get(id) ?? [];
        for (const r of n) {
          if (r.checksum && ref?.checksum) r.checksumMatchesDotnet = JSON.stringify(r.checksum) === JSON.stringify(ref.checksum);
        }
        return { id, title: title(id, quick), results: [...(d ? [d] : []), ...n] };
      }),
    };

    // Zeitstempel im Dateinamen in deutscher Zeit, wie in BENCHMARKS.md angezeigt
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('de-DE', {
        timeZone: 'Europe/Berlin',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(new Date(run.date))
        .map((x) => [x.type, x.value]),
    );
    const stamp = `${p.year}${p.month}${p.day}-${p.hour}${p.minute}`;
    const file = `${stamp}-${commit}${dirty ? '-dirty' : ''}-${host}${quick ? '-quick' : ''}.json`;
    markRegressions(run, previousRun(resultsDir, host, quick, file));
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(join(resultsDir, file), `${JSON.stringify(run, null, 2)}\n`);
    log(`Ergebnis: ${join(resultsDir, file)}`);

    const problems = run.scenarios.flatMap((s) =>
      s.results.flatMap((r) => {
        const who = `${s.id} ${r.driver} ${r.mode}`;
        const p: string[] = [];
        if (r.error) p.push(`${who}: Fehler`);
        if (r.checksumMatchesDotnet === false) p.push(`${who}: Prüfsumme weicht von .NET ab`);
        if (r.checksumConsistent === false) p.push(`${who}: Prüfsumme über Iterationen nicht konstant`);
        if (r.regression) p.push(`${who}: ${r.regression.changePct.toFixed(1)} % langsamer als im letzten Lauf`);
        return p;
      }),
    );
    for (const p of problems) log(`ACHTUNG ${p}`);

    if (values['all-hosts'] && host === 'windows') runWsl(quick, values.only);
    if (!values['no-report']) {
      writeReport();
      log('BENCHMARKS.md aktualisiert');
    }
  }
}

/** Startet denselben Lauf in der WSL2-Arbeitskopie (siehe bench/setup/wsl.sh). */
function runWsl(quick: boolean, only?: string) {
  const winRepo = repoRoot.replace(/\\/g, '/');
  const wslRepo = `/mnt/${winRepo[0].toLowerCase()}${winRepo.slice(2)}`;
  const flags = [quick ? '--quick' : '', only ? `--only ${only}` : ''].join(' ');
  // wsl.sh ist idempotent: holt den Stand per git, installiert nur bei Bedarf neu, baut .NET inkrementell
  const script = [
    'set -e',
    `bash "${wslRepo}/bench/setup/wsl.sh"`,
    'export PATH="$HOME/.local/node/bin:$HOME/.dotnet:$PATH" DOTNET_ROOT="$HOME/.dotnet" DOTNET_CLI_TELEMETRY_OPTOUT=1',
    'cd "$HOME/fastfirebird"',
    `node bench/runner.ts --no-server --no-report --results-dir "${wslRepo}/bench/results" ${flags}`,
  ].join(' && ');
  log('WSL2-Lauf starten');
  const r = spawnSync('wsl.exe', ['-d', 'Ubuntu', '--', 'bash', '-lc', script], {
    stdio: 'inherit',
    env: { ...process.env, MSYS_NO_PATHCONV: '1' },
  });
  if (r.status !== 0) log(`WSL2-Lauf beendet mit Code ${r.status}`);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
