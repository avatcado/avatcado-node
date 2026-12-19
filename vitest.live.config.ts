import { defineConfig } from 'vitest/config';
import offline from './vitest.config.js';

export default defineConfig({
  define: offline.define,
  test: { include: ['tests/live.test.ts'] },
});
