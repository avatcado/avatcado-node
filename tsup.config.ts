import { defineConfig } from 'tsup';
import { readFileSync } from 'fs';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));

export default defineConfig({
  entry: ['src/index.ts', 'src/testing.ts'],
  format: ['cjs', 'esm'],
  // tsup 8 injects baseUrl into its declaration build. Only that legacy
  // compiler pass needs the TypeScript 6 deprecation setting.
  dts: { compilerOptions: { ignoreDeprecations: '6.0' } },
  clean: true,
  target: 'node20',
  define: {
    __VERSION__: JSON.stringify(pkg.version),
  },
});
