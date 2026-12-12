// Erzeugt src/errors/messages.ts aus den Meldungstabellen der Firebird-Quellen.
//
//   node scripts/gen-messages.ts [Pfad zu firebird-src]
//
// Standardpfad: .tools/firebird-src-5.0.4 (gitignored). Holen mit:
//   git clone --filter=blob:none --no-checkout --depth 1 --branch v5.0.4 https://github.com/FirebirdSQL/firebird .tools/firebird-src-5.0.4
//   git -C .tools/firebird-src-5.0.4 sparse-checkout set --no-cone src/include
//   git -C .tools/firebird-src-5.0.4 checkout
//
// Eingabe: src/include/firebird/impl/msg/*.h mit den Makros
//   FB_IMPL_MSG(Facility, Nummer, Symbol, SQLCODE, "Klasse", "Unterklasse", "Text")
//   FB_IMPL_MSG_SYMBOL(Facility, Nummer, Symbol, "Text")
//   FB_IMPL_MSG_NO_SYMBOL(Facility, Nummer, "Text")
// Kodierung des Fehlercodes: FB_IMPL_MSG_ENCODE in src/include/firebird/impl/msg_helper.h.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const src = process.argv[2] ?? join(root, '.tools', 'firebird-src-5.0.4');
const msgDir = join(src, 'src', 'include', 'firebird', 'impl', 'msg');
if (!existsSync(msgDir)) {
  console.error(`Firebird-Quellen nicht gefunden: ${msgDir}\nSiehe Kopf von scripts/gen-messages.ts.`);
  process.exit(1);
}

/** Für den Client relevante Bereiche (msg_helper.h: FB_IMPL_MSG_FACILITY_*). */
const FACILITIES: Record<string, { file: string; number: number }> = {
  JRD: { file: 'jrd.h', number: 0 },
  GFIX: { file: 'gfix.h', number: 3 },
  DSQL: { file: 'dsql.h', number: 7 },
  DYN: { file: 'dyn.h', number: 8 },
  SQLERR: { file: 'sqlerr.h', number: 13 },
  SQLWARN: { file: 'sqlwarn.h', number: 14 },
  JRD_BUGCHK: { file: 'jrd_bugchk.h', number: 15 },
};

/** msg_helper.h: FB_IMPL_MSG_ENCODE(code, facility) */
const encode = (code: number, facility: number) => (((facility & 0x1f) << 16) | (code & 0x3fff) | 0x14000000) >>> 0;

const C_STRING = '"((?:[^"\\\\]|\\\\.)*)"';
const PATTERNS = [
  new RegExp(`^FB_IMPL_MSG\\((\\w+), (\\d+), ([\\w$]+), (-?\\d+), ${C_STRING}, ${C_STRING}, ${C_STRING}\\)$`),
  new RegExp(`^FB_IMPL_MSG_SYMBOL\\((\\w+), (\\d+), ([\\w$]+), ${C_STRING}\\)$`),
  new RegExp(`^FB_IMPL_MSG_NO_SYMBOL\\((\\w+), (\\d+), ${C_STRING}\\)$`),
];

function unescapeC(s: string): string {
  return s.replace(/\\(.)/g, (_, c: string) => ({ n: '\n', t: '\t', r: '\r' })[c] ?? c);
}

type Entry = [code: number, symbol: string, sqlCode: number | null, sqlState: string | null, text: string];
const entries: Entry[] = [];

for (const [name, { file, number }] of Object.entries(FACILITIES)) {
  for (const line of readFileSync(join(msgDir, file), 'utf8').split(/\r?\n/)) {
    if (!line.startsWith('FB_IMPL_MSG')) continue;
    const [full, symbol, plain] = PATTERNS.map((p) => p.exec(line));
    const m = full ?? symbol ?? plain;
    if (!m) throw new Error(`${name}: Zeile nicht erkannt: ${line}`);
    if (m[1] !== name) throw new Error(`${file}: Bereich ${m[1]} statt ${name}`);
    if (full) entries.push([encode(+m[2], number), m[3], +m[4], unescapeC(m[5]) + unescapeC(m[6]), unescapeC(m[7])]);
    else if (symbol) entries.push([encode(+m[2], number), m[3], null, null, unescapeC(m[4])]);
    else entries.push([encode(+m[2], number), '', null, null, unescapeC(m[3])]);
  }
}
entries.sort((a, b) => a[0] - b[0]);

const version = /firebird-src-([\d.]+)/.exec(src)?.[1] ?? 'unbekannt';
const lines = entries.map((e) => `  [${e.map((v) => JSON.stringify(v)).join(', ')}],`);
const out = `// Erzeugt von scripts/gen-messages.ts, nicht von Hand ändern.
// Quelle: Firebird v${version}, src/include/firebird/impl/msg/{${Object.values(FACILITIES)
  .map((f) => f.file.replace('.h', ''))
  .join(',')}}.h
/*!
 * Firebird error messages (texts, symbols, SQLCODEs, SQLSTATEs) taken from the Firebird project,
 * https://github.com/FirebirdSQL/firebird, src/include/firebird/impl/msg/*.h (v${version}).
 * Those files carry no license header; Firebird is released under the InterBase Public License 1.0
 * and the Initial Developer's Public License 1.0. See NOTICE in the fastfirebird package.
 */

/** [gdscode, Symbol (ohne isc_), SQLCODE, SQLSTATE, Text]; null = in der Quelle nicht angegeben. */
export type MessageEntry = readonly [number, string, number | null, string | null, string];

export const MESSAGE_SOURCE = 'Firebird v${version}';

export const MESSAGE_ENTRIES: readonly MessageEntry[] = [
${lines.join('\n')}
];
`;
writeFileSync(join(root, 'src', 'errors', 'messages.ts'), out);
console.log(`${entries.length} Meldungen geschrieben (${(out.length / 1024).toFixed(0)} KB).`);
