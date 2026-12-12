// Balkendiagramm "wie oft schneller als der .NET-Treiber" je Szenario, als SVG, aus dem neuesten
// vollständigen Lauf eines Hosts unter bench/results/.
//
//   node scripts/perf-chart.ts [windows|wsl2]   → docs/img/performance-<host>.svg
//
// Ohne Abhängigkeiten; Werte sind die Mediane aus bench/results/*.json (keine eigenen Messungen).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Result {
  client: string;
  driver: string;
  driverVersion?: string;
  mode: string;
  stats?: { medianMs: number };
}
interface Run {
  commit: string;
  environment: { cpu: string; node: string; server: string };
  scenarios: { id: string; results: Result[] }[];
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const host = process.argv[2] ?? 'windows';
const resultsDir = join(root, 'bench', 'results');
const file = readdirSync(resultsDir)
  .filter((f) => f.endsWith(`-${host}.json`))
  .sort()
  .at(-1);
if (!file) throw new Error(`Kein Ergebnis für Host ${host} in bench/results`);
const run = JSON.parse(readFileSync(join(resultsDir, file), 'utf8')) as Run;

const LABELS: Record<string, [string, string]> = {
  B1: ['Verbinden + trennen', '(100×, ohne Pool)'],
  B2: ['SELECT 1, vorbereitet', '(10.000 Ausführungen)'],
  B3: ['1 Mio. Zeilen lesen', '(10 Spalten, Cursor)'],
  B4: ['100.000 Zeilen lesen', '(50 Spalten, Cursor)'],
  B5: ['100.000 Zeilen einfügen', '(Batch-API)'],
  B6w: ['BLOB schreiben', '(100 MiB)'],
  B6r: ['BLOB lesen', '(100 MiB)'],
  B7: ['1.000 Abfragen parallel', '(Pool, 10 Verbindungen)'],
  B8: ['1 Mio. Zeilen lesen', '(verschlüsselt, Arc4)'],
};

// Je Szenario: .NET-Median geteilt durch fastfirebird-Median im selben Modus
const rows: { id: string; factor: number }[] = [];
let dotnetVersion = '';
for (const s of run.scenarios) {
  const dotnet = s.results.find((r) => r.client === 'dotnet' && r.stats);
  if (!dotnet?.stats || !LABELS[s.id]) continue;
  dotnetVersion ||= dotnet.driverVersion ?? '';
  const ffb =
    s.results.find((r) => r.driver === 'fastfirebird' && r.mode === dotnet.mode && r.stats) ??
    s.results.find((r) => r.driver === 'fastfirebird' && r.stats);
  if (!ffb?.stats) continue;
  rows.push({ id: s.id, factor: dotnet.stats.medianMs / ffb.stats.medianMs });
}
rows.sort((a, b) => b.factor - a.factor);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (f: number) => `${f.toFixed(f < 1.1 ? 2 : 1).replace('.', ',')}×`;

// Aufbau wie eine Präsentationsfolie: Titel, Untertitel, waagerechte Balken, Wert am Balkenende
const W = 1000;
const top = 128;
const pitch = 54;
const barH = 34;
const x0 = 300;
const maxW = W - x0 - 110;
const scale = maxW / Math.max(...rows.map((r) => r.factor));
const plotBottom = top + rows.length * pitch;
const H = plotBottom + 78;

const BG = '#1b1b1b';
const BAR = '#ece81a';
const FG = '#ffffff';
const MUTED = '#8f8f8f';
const FONT = "'Barlow','Segoe UI','Helvetica Neue',Arial,sans-serif";

const bars = rows
  .map((r, i) => {
    const y = top + i * pitch + (pitch - barH) / 2;
    const w = Math.max(2, r.factor * scale);
    const [name, detail] = LABELS[r.id] as [string, string];
    const cy = y + barH / 2;
    return [
      `<text x="${x0 - 16}" y="${cy - 3}" text-anchor="end" font-size="15" fill="${FG}">${esc(name)}</text>`,
      `<text x="${x0 - 16}" y="${cy + 15}" text-anchor="end" font-size="13" fill="${MUTED}">${esc(detail)}</text>`,
      `<rect x="${x0}" y="${y}" width="${w.toFixed(1)}" height="${barH}" fill="${BAR}"><title>${esc(`${name} ${detail}: ${fmt(r.factor)}`)}</title></rect>`,
      `<text x="${(x0 + w + 12).toFixed(1)}" y="${cy + 5}" font-size="15" fill="${FG}">${fmt(r.factor)}</text>`,
    ].join('\n  ');
  })
  .join('\n  ');

const one = x0 + scale; // 1× = gleich schnell
const footer = `${host === 'wsl2' ? 'WSL2' : 'Windows'} · ${run.environment.cpu.replace(/ \d+-Core Processor$/, '')} · Node ${run.environment.node.replace(/^v/, '')} · ${run.environment.server.replace(/ \(.*$/, '').replace('firebirdsql/firebird:', 'Firebird ')} · .NET FirebirdClient ${dotnetVersion.replace(/\.0$/, '')} · Median aus 5 Läufen · Commit ${run.commit}`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT}" role="img" aria-labelledby="t d">
  <title id="t">Performance: fastfirebird gegenüber dem .NET-Treiber</title>
  <desc id="d">${esc(rows.map((r) => `${(LABELS[r.id] as [string, string]).join(' ')}: ${fmt(r.factor)}`).join('; '))}</desc>
  <rect width="100%" height="100%" fill="${BG}"/>
  <text x="${W / 2}" y="56" text-anchor="middle" font-size="30" font-weight="800" letter-spacing="1.5" fill="${FG}">PERFORMANCE</text>
  <text x="${W / 2}" y="88" text-anchor="middle" font-size="17" fill="${FG}">fastfirebird gegenüber dem .NET-Treiber: wie oft schneller</text>
  <line x1="${one.toFixed(1)}" y1="${top}" x2="${one.toFixed(1)}" y2="${plotBottom}" stroke="${MUTED}" stroke-width="1" stroke-dasharray="3 4"/>
  <text x="${one.toFixed(1)}" y="${plotBottom + 20}" text-anchor="middle" font-size="12" fill="${MUTED}">1× = gleich schnell</text>
  ${bars}
  <line x1="${x0}" y1="${top - 6}" x2="${x0}" y2="${plotBottom + 6}" stroke="${FG}" stroke-width="2"/>
  <text x="${W / 2}" y="${H - 22}" text-anchor="middle" font-size="12" fill="${MUTED}">${esc(footer)}</text>
</svg>
`;

const out = join(root, 'docs', 'img', `performance-${host}.svg`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, svg);
console.log(`${relative(root, out)} aus ${file}: ${rows.map((r) => `${r.id} ${fmt(r.factor)}`).join(', ')}`);
