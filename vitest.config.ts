import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': here('./src'),
      // 'server-only' throws outside React Server Components; tests import server modules directly.
      'server-only': here('./src/test/server-only.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    unstubEnvs: true,
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      // The CLI lives outside src/ but is tested in-process (src/lib/cli/board.test.ts), so it counts too.
      include: ['src/**/*.{ts,tsx}', 'scripts/board.mjs'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/app/**/*.tsx', 'src/app/**/*.css'],
      reporter: ['text', 'lcov', 'json-summary'],
      thresholds: { lines: 90, functions: 90, branches: 80, statements: 90 },
    },
  },
});
