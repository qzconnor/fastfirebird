// Erzeugt den automatischen Teil von BENCHMARKS.md aus bench/results/*.json.
// Text außerhalb von <!-- AUTO:BEGIN --> ... <!-- AUTO:END --> (z. B. Notizen, Analysen) bleibt erhalten.
//
// Aufruf: node bench/report.ts

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot, TARGETS } from './node/config.ts';
import type { BenchRun, ClientResult, ScenarioResult } from './runner.ts';

const OWN_DRIVER = 'fastfirebird';
const BEGIN = '<!-- AUTO:BEGIN -->';
const END = '<!-- AUTO:END -->';

const nf = (digits: number) => new Intl.NumberFormat('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function ms(v: number | undefined): string {
  if (v === undefined || Number.isNaN(v)) return '–';
  if (v < 10) return `${nf(2).format(v)} ms`;
  if (v < 1000) return `${nf(1).format(v)} ms`;
  return `${nf(0).format(v)} ms`;
}

function ratio(r: number | undefined): string {
  return r === undefined || !Number.isFinite(r) ? '–' : `×${nf(2).format(r)}`;
}

function mb(bytes: number | undefined): string {
  return bytes === undefined ? '–' : `${nf(0).format(bytes / 2 ** 20)} MB`;
}

function date(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' })} ${d.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' })}`;
}

const HOST_LABEL: Record<string, string> = { windows: 'Windows', wsl2: 'Linux (WSL2)', linux: 'Linux' };

function dotnetOf(s: ScenarioResult): ClientResult | undefined {
  return s.results.find((r) => r.client === 'dotnet');
}

function hints(id: string, r: ClientResult): string {
  const h: string[] = [];
  if (r.unsupported) h.push(`nicht unterstützt: ${r.unsupported}`);
  if (r.error) h.push(`Fehler: ${r.error.split('\n')[0].slice(0, 120)}`);
  if (r.checksumMatchesDotnet === false) h.push('**Prüfsumme weicht von .NET ab, Lauf ungültig**');
  if (r.checksumConsistent === false) h.push('**Prüfsumme über Iterationen nicht konstant**');
  if (r.wireAsExpected === false) {
    const w = r.wire;
    h.push(
      `Verbindung ${w?.encrypted === 'TRUE' ? `verschlüsselt (${w.plugin})` : 'unverschlüsselt'}${id === 'B8' ? ', erwartet Arc4' : ', erwartet unverschlüsselt'}`,
    );
  }
  if (r.regression) h.push(`⚠ ${nf(1).format(r.regression.changePct)} % langsamer als zuvor (${ms(r.regression.previousMedianMs)})`);
  if (r.note && !(r.wireAsExpected === false && /verschlüsselt/.test(r.note))) h.push(r.note);
  return h.join('; ');
}

function overview(run: BenchRun): string[] {
  const lines = [`| Szenario | Modus | .NET | ${OWN_DRIVER} | Verhältnis | Ziel | Ziel erreicht? |`, '|---|---|---:|---:|---:|---:|:---:|'];
  for (const s of run.scenarios) {
    const d = dotnetOf(s);
    for (const [mode, target] of Object.entries(TARGETS[s.id] ?? {})) {
      const own = s.results.find((r) => r.driver === OWN_DRIVER && r.mode === mode);
      const q = own?.stats && d?.stats ? own.stats.medianMs / d.stats.medianMs : undefined;
      const valid = own && own.checksumMatchesDotnet !== false && own.checksumConsistent !== false && !own.error;
      const reached = target === null ? 'nur Doku' : q === undefined ? '–' : valid && q <= target ? '✅' : '❌';
      lines.push(
        `| ${s.id} ${s.title} | ${mode} | ${ms(d?.stats?.medianMs)} | ${own ? ms(own.stats?.medianMs) : 'noch nicht'} | ${ratio(q)} | ${target === null ? '–' : `≤ ${nf(2).format(target)}`} | ${reached} |`,
      );
    }
  }
  return lines;
}

function details(run: BenchRun): string[] {
  const lines = [
    '| Szenario | Client | Modus | Median | p95 | Verhältnis zu .NET | Spitzen-RSS | Prüfsumme | Hinweise |',
    '|---|---|---|---:|---:|---:|---:|:---:|---|',
  ];
  for (const s of run.scenarios) {
    const d = dotnetOf(s);
    for (const r of s.results) {
      const client =
        r.client === 'dotnet' ? `.NET FirebirdClient ${r.driverVersion ?? ''}`.trim() : `${r.driver} ${r.driverVersion ?? ''}`.trim();
      const q = r.client !== 'dotnet' && r.stats && d?.stats ? r.stats.medianMs / d.stats.medianMs : undefined;
      const sum =
        r.client === 'dotnet'
          ? r.checksum
            ? 'Referenz'
            : '–'
          : r.checksumMatchesDotnet === undefined
            ? '–'
            : r.checksumMatchesDotnet
              ? '✅'
              : '❌';
      lines.push(
        `| ${s.id} | ${client} | ${r.mode} | ${ms(r.stats?.medianMs)} | ${ms(r.stats?.p95Ms)} | ${ratio(q)} | ${mb(r.peakRssBytes)} | ${sum} | ${hints(s.id, r)} |`,
      );
    }
  }
  return lines;
}

function section(run: BenchRun, file: string): string[] {
  const env = run.environment;
  return [
    `### ${HOST_LABEL[run.host] ?? run.host}: ${date(run.date)}, Commit \`${run.commit}\`${run.dirty ? ' (mit lokalen Änderungen)' : ''}${run.quick ? ', **Quick-Modus**' : ''}`,
    '',
    `${env.os}, ${env.cpu} (${env.logicalCpus} logische Kerne, ${env.memoryGb} GB), Node ${env.node}, .NET SDK ${env.dotnetSdk}${env.dotnetPacketSize ? ` (FirebirdClient mit PacketSize ${env.dotnetPacketSize})` : ''}; Server ${env.server}. TCP-Verbindungsaufbau zum Server: Median ${ms(run.tcpConnectMedianMs)}. Rohdaten: [\`${file}\`](bench/results/${file})`,
    '',
    ...overview(run),
    '',
    '<details><summary>Alle Clients mit p95, Speicher und Prüfsummen</summary>',
    '',
    ...details(run),
    '',
    '</details>',
    '',
  ];
}

export function writeReport(): void {
  const dir = join(repoRoot, 'bench', 'results');
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
    : [];
  const runs = files.map((f) => ({ file: f, run: JSON.parse(readFileSync(join(dir, f), 'utf8')) as BenchRun }));

  const auto: string[] = [BEGIN, '', '## Aktueller Stand', ''];
  const hosts = [...new Set(runs.map((r) => r.run.host))].sort();
  if (hosts.length === 0) auto.push('_Noch keine Läufe._', '');
  for (const host of hosts) {
    const ofHost = runs.filter((r) => r.run.host === host);
    const latest = [...ofHost].reverse().find((r) => !r.run.quick) ?? ofHost[ofHost.length - 1];
    auto.push(...section(latest.run, latest.file));
  }
  // Quick-Läufe werden nicht eingecheckt (.gitignore) und erscheinen daher nicht im Verlauf
  const history = runs.filter((r) => !r.run.quick).reverse();
  auto.push('## Verlauf', '');
  if (history.length === 0) auto.push('_Noch keine vollen Läufe._');
  else auto.push('| Datum | Commit | Host | Datei |', '|---|---|---|---|');
  for (const { file, run } of history) {
    auto.push(
      `| ${date(run.date)} | \`${run.commit}\`${run.dirty ? '*' : ''} | ${HOST_LABEL[run.host] ?? run.host} | [${file}](bench/results/${file}) |`,
    );
  }
  auto.push('', END);

  const target = join(repoRoot, 'BENCHMARKS.md');
  const intro = [
    '# Benchmarks',
    '',
    'Ergebnisse von `npm run bench`. Methodik, Szenarien und Akzeptanzkriterien: [HANDOVER.md](HANDOVER.md), Abschnitte „Benchmarks“ und „Akzeptanzkriterien“.',
    '',
    'Der Teil zwischen den AUTO-Markierungen wird vom Runner erzeugt. Zeiten sind Mediane über 5 Messdurchläufe nach 2 Aufwärmdurchläufen, „Verhältnis“ ist Median des Node-Clients geteilt durch den .NET-Median (kleiner ist besser).',
    '',
  ].join('\n');
  const notes = '\n## Notizen\n\n_Analysen, Profile und Ursachen für verfehlte Ziele hier eintragen (bleibt beim Neuerzeugen erhalten)._\n';
  let doc = existsSync(target) ? readFileSync(target, 'utf8') : `${intro}\n${BEGIN}\n${END}\n${notes}`;
  if (!doc.includes(BEGIN) || !doc.includes(END)) doc = `${intro}\n${BEGIN}\n${END}\n${notes}`;
  doc = doc.slice(0, doc.indexOf(BEGIN)) + auto.join('\n') + doc.slice(doc.indexOf(END) + END.length);
  writeFileSync(target, doc);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  writeReport();
  console.log('BENCHMARKS.md aktualisiert');
}
