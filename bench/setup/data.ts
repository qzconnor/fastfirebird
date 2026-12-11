// Legt die Benchmark-Datenbank auf dem fb5-Container an und füllt sie (HANDOVER.md, "Testdaten").
// Die Daten entstehen vollständig auf dem Server (PSQL); kein Treiber ist beteiligt.
// Neu erzeugt wird nur, wenn der Fingerabdruck (Hash über das erzeugte SQL) nicht passt.
//
// Aufruf: node bench/setup/data.ts [--force]

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface Column {
  name: string;
  sql: string;
  type: string;
  length?: number;
  scale?: number;
  nullable?: boolean;
}

const scenarios = JSON.parse(readFileSync(join(root, 'bench', 'scenarios.json'), 'utf8'));

const DDL_TYPE: Record<string, (c: Column) => string> = {
  int: () => 'INTEGER',
  bigint: () => 'BIGINT',
  double: () => 'DOUBLE PRECISION',
  varchar: (c) => `VARCHAR(${c.length}) CHARACTER SET UTF8`,
  timestamp: () => 'TIMESTAMP',
  numeric: (c) => `NUMERIC(18,${c.scale})`,
  boolean: () => 'BOOLEAN',
  date: () => 'DATE',
  char: (c) => `CHAR(${c.length}) CHARACTER SET UTF8`,
};

/** Wert einer B3-artigen Spalte aus den Zufallszahlen r1..r13 der Spaltengruppe (wie in generate.sql für B3). */
function valueExpr(c: Column, firstInGroup: boolean, groupIndex: number): string {
  switch (c.type) {
    case 'int':
      if (c.nullable) return 'IIF(MOD(:r12, 10) = 0, NULL, :r12 - 1073741824)';
      return groupIndex === 0 && firstInGroup ? ':i' : ':r13 - 1073741824';
    case 'bigint':
      return '(:r1 - 1073741824) * 4194304 + MOD(:r2, 4194304)';
    case 'double':
      return 'CAST(:r3 - 1073741824 AS DOUBLE PRECISION) / 7919';
    case 'varchar':
      return '(SELECT s FROM str_pool WHERE id = MOD(:r4, 4093))';
    case 'timestamp':
      return "DATEADD(MOD(:r5, 86400000) MILLISECOND TO DATEADD(MOD(:r6, 10957) DAY TO TIMESTAMP '2000-01-01 00:00:00'))";
    case 'numeric':
      return 'CAST((MOD(:r7, 1000000000) - 500000000) * 10000 + MOD(:r8, 10000) AS NUMERIC(18,4)) / 10000';
    case 'boolean':
      return 'MOD(:r9, 2) = 1';
    case 'date':
      return "DATEADD(MOD(:r10, 10957) DAY TO DATE '2000-01-01')";
    case 'char':
      return '(SELECT s FROM chr_pool WHERE id = MOD(:r11, 1009))';
    default:
      throw new Error(`Unbekannter Spaltentyp ${c.type}`);
  }
}

function b4Sql(columns: Column[], rows: number, seed: number): { ddl: string; fill: string } {
  const defs = columns.map((c, i) => {
    const nn = c.nullable ? '' : ' NOT NULL';
    const pk = i === 0 ? ' PRIMARY KEY' : '';
    return `  ${c.sql} ${DDL_TYPE[c.type](c)}${nn}${pk}`;
  });
  const ddl = `CREATE TABLE b4 (\n${defs.join(',\n')}\n);`;

  const decl = columns.map((c) => `  DECLARE v_${c.sql} ${DDL_TYPE[c.type](c)};`).join('\n');
  const groups: string[] = [];
  for (let g = 0; g * 10 < columns.length; g++) {
    const draws = Array.from({ length: 13 }, (_, k) => `    x = MOD(x * 48271, 2147483647); r${k + 1} = x;`);
    const assigns = columns.slice(g * 10, g * 10 + 10).map((c, t) => `    v_${c.sql} = ${valueExpr(c, t === 0, g)};`);
    groups.push([`    -- Gruppe ${g + 1}`, ...draws, ...assigns].join('\n'));
  }
  const fill = `EXECUTE BLOCK AS
  DECLARE x BIGINT = ${seed};
  DECLARE i INTEGER = 1;
${Array.from({ length: 13 }, (_, k) => `  DECLARE r${k + 1} BIGINT;`).join('\n')}
${decl}
BEGIN
  WHILE (i <= ${rows}) DO
  BEGIN
${groups.join('\n')}
    INSERT INTO b4 (${columns.map((c) => c.sql).join(', ')})
    VALUES (${columns.map((c) => `:v_${c.sql}`).join(', ')});
    i = i + 1;
  END
END^`;
  return { ddl, fill };
}

export function buildGenerateSql(): { sql: string; fingerprint: string } {
  const { seed, generatorVersion, data, server } = scenarios;
  const b4 = b4Sql(scenarios.scenarios.B4.columns, data.b4Rows, seed + 2);
  let sql = readFileSync(join(root, 'bench', 'sql', 'generate.sql'), 'utf8')
    .replaceAll('{{DATABASE}}', server.database)
    .replaceAll('{{SEED}}', String(seed))
    .replaceAll('{{SEED_B3}}', String(seed + 1))
    .replaceAll('{{B3_ROWS}}', String(data.b3Rows))
    .replace('{{B4_DDL}}', b4.ddl)
    .replace('{{B4_FILL}}', b4.fill);
  const fingerprint = `v${generatorVersion}-${createHash('sha256').update(sql).digest('hex').slice(0, 16)}`;
  sql = sql.replace('{{FINGERPRINT}}', fingerprint);
  return { sql, fingerprint };
}

function isql(args: string[], input: string): { out: string; code: number } {
  const r = spawnSync(
    'docker',
    ['compose', 'exec', '-T', 'fb5', '/opt/firebird/bin/isql', '-q', '-ch', 'UTF8', ...args, '-i', '/dev/stdin'],
    { cwd: root, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return { out: `${r.stdout ?? ''}${r.stderr ?? ''}`, code: r.status ?? 1 };
}

function connectArgs(): string[] {
  const s = scenarios.server;
  return ['-user', s.user, '-password', s.password, `localhost:${s.database}`];
}

export function currentFingerprint(): string | undefined {
  const r = isql(connectArgs(), "SET LIST ON;\nSELECT v FROM bench_meta WHERE k = 'fingerprint';\n");
  const m = /^V\s+(\S+)/m.exec(r.out);
  return m?.[1];
}

/**
 * Forced Writes aus: Gemessen werden Treiber und Netzwerk, nicht das fsync des Docker-Volumes
 * (HANDOVER.md, "Server-Konfiguration für die Benchmarks"). Idempotent, läuft bei jedem ensureData.
 */
function disableForcedWrites(): void {
  const s = scenarios.server;
  const r = spawnSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'fb5',
      '/opt/firebird/bin/gfix',
      '-write',
      'async',
      '-user',
      s.user,
      '-password',
      s.password,
      `localhost:${s.database}`,
    ],
    { cwd: root, encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`gfix -write async fehlgeschlagen:\n${r.stdout}${r.stderr}`);
}

export function ensureData(force = false): { generated: boolean; fingerprint: string; seconds: number } {
  const { sql, fingerprint } = buildGenerateSql();
  const existing = currentFingerprint();
  if (!force && existing === fingerprint) {
    disableForcedWrites();
    return { generated: false, fingerprint, seconds: 0 };
  }

  if (existing !== undefined || force) {
    // Datenbank existiert (veraltet oder --force): löschen.
    const drop = isql(connectArgs(), 'DROP DATABASE;\n');
    if (drop.code !== 0 && !/No such file|I\/O error/i.test(drop.out)) {
      throw new Error(`DROP DATABASE fehlgeschlagen:\n${drop.out}`);
    }
  }
  const t0 = performance.now();
  const r = isql([], sql);
  if (r.code !== 0 || /Statement failed|SQLSTATE|error/i.test(r.out)) {
    throw new Error(`Datenerzeugung fehlgeschlagen:\n${r.out}`);
  }
  const check = currentFingerprint();
  if (check !== fingerprint) throw new Error(`Fingerabdruck nach Erzeugung falsch: ${check} statt ${fingerprint}`);
  disableForcedWrites();
  return { generated: true, fingerprint, seconds: (performance.now() - t0) / 1000 };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const force = process.argv.includes('--force');
  const res = ensureData(force);
  console.log(
    res.generated
      ? `Benchmark-Daten erzeugt (${res.fingerprint}) in ${res.seconds.toFixed(1)} s`
      : `Benchmark-Daten aktuell (${res.fingerprint})`,
  );
}

/** Wirksame Server-Konfiguration (firebird.conf ohne Kommentare, inkl. FIREBIRD_CONF_*-Einträge). */
export function serverConfig(): string[] | undefined {
  const r = spawnSync('docker', ['compose', 'exec', '-T', 'fb5', 'cat', '/opt/firebird/firebird.conf'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MSYS_NO_PATHCONV: '1' },
  });
  if (r.status !== 0) return undefined;
  return r.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
}
