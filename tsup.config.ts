import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: false, // Typen bündelt scripts/build-dts.ts (tsup braucht die Compiler-API, die TypeScript 7 nicht hat)
  sourcemap: true,
  clean: true,
  target: 'node22',
  platform: 'node',
});
