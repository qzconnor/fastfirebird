// Bündelt die Typdeklarationen nach dist/index.d.ts (ESM) und dist/index.d.cts (CommonJS), aufgerufen von npm run build.
// tsup kann das mit TypeScript 7 nicht (es ruft die Compiler-API direkt auf, die TS 7 nicht mehr hat);
// rollup-plugin-dts greift dafür auf @typescript/typescript6 zurück. Nur zur Build-Zeit, keine Laufzeitabhängigkeit.

import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { rollup } from 'rollup';
import { dts } from 'rollup-plugin-dts';

const root = join(import.meta.dirname, '..');
const bundle = await rollup({
  input: join(root, 'src', 'index.ts'),
  external: [/^node:/],
  plugins: [dts({ tsconfig: join(root, 'tsconfig.json') })],
});
await bundle.write({ file: join(root, 'dist', 'index.d.ts'), format: 'es' });
await bundle.close();
copyFileSync(join(root, 'dist', 'index.d.ts'), join(root, 'dist', 'index.d.cts'));
console.log('dist/index.d.ts, dist/index.d.cts');
