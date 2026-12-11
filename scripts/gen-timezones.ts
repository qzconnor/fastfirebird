// Erzeugt src/types/timezones.ts aus der Zeitzonenliste der Firebird-Quellen.
//
//   node scripts/gen-timezones.ts [Pfad zu firebird-src]
//
// Standardpfad: .tools/firebird-src-5.0.4 (gitignored, siehe Kopf von scripts/gen-messages.ts).
// Eingabe: src/include/firebird/TimeZones.h mit Zeilen der Form
//   #define fb_tzid_europe_berlin    65xxx /* Europe/Berlin */
// Die Kennungen zählen von 65535 (GMT) abwärts und bleiben über Versionen stabil; neue Zonen kommen hinten
// dazu (src/common/TimeZoneUtil.cpp: Kennung = MAX_USHORT - Index).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const src = process.argv[2] ?? join(root, '.tools', 'firebird-src-5.0.4');
const file = join(src, 'src', 'include', 'firebird', 'TimeZones.h');
if (!existsSync(file)) {
  console.error(`Firebird-Quellen nicht gefunden: ${file}\nSiehe Kopf von scripts/gen-messages.ts.`);
  process.exit(1);
}

const names: string[] = [];
for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
  const m = /^#define fb_tzid_\w+\s+(\d+)\s+\/\* (.+?) \*\/$/.exec(line);
  if (!m) continue;
  const id = Number(m[1]);
  if (id !== 65535 - names.length) throw new Error(`Lücke in der Zonenliste bei ${id} (${m[2]})`);
  names.push(m[2]);
}
if (names[0] !== 'GMT') throw new Error('Erste Zone muss GMT sein');

const out = `// Erzeugt von scripts/gen-timezones.ts aus src/include/firebird/TimeZones.h (Firebird v5.0.4). Nicht von Hand ändern.
// Zonenname zur Kennung 65535 - Index.

export const TIME_ZONE_NAMES: readonly string[] = [
${names.map((n) => `  '${n}',`).join('\n')}
];
`;
writeFileSync(join(root, 'src', 'types', 'timezones.ts'), out);
console.log(`${names.length} Zeitzonen geschrieben.`);
