import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/** Never 3333: that is the developer's own board, and the suite must not write to it. */
const PORT = 3399;
const BASE_URL = `http://127.0.0.1:${PORT}`;

// Workers evaluate this file again: the runner creates the folder first and the workers inherit
// it through the environment, so specs and server agree on where the board files are.
if (!process.env.BOARD_E2E_DIR) {
  const created = mkdtempSync(path.join(os.tmpdir(), 'board-e2e-'));
  process.env.BOARD_E2E_DIR = created;
  // Not a globalTeardown: Playwright runs those before it stops the webServer, while the server
  // still holds history.sqlite open (EBUSY on Windows). At exit the server is gone.
  process.on('exit', () => {
    try {
      rmSync(created, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // A leftover temp folder is not worth failing the run over.
    }
  });
}
const dataRoot = process.env.BOARD_E2E_DIR;

const isCI = Boolean(process.env.CI);
// E2E_SKIP_BUILD=1 reuses the last build: handy while editing specs, wrong after editing the app.
const build = process.env.E2E_SKIP_BUILD ? '' : 'pnpm build && ';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  workers: isCI ? 2 : undefined,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: isCI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
    // Pulses and transitions would otherwise make text and layout assertions race the animation.
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `${build}node e2e/serve.mjs`,
    url: `${BASE_URL}/`,
    // A server already on the port would hold another data folder: the hand-edit spec would write
    // files it never reads. Always start our own.
    reuseExistingServer: false,
    timeout: 300_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PORT: String(PORT),
      HOSTNAME: '127.0.0.1',
      BOARD_DATA_DIR: path.join(dataRoot, 'boards'),
      BOARD_HISTORY_DB: path.join(dataRoot, 'history.sqlite'),
      // No sources.json in the temp folder, but name it explicitly so a developer's file never applies.
      BOARD_SOURCES: path.join(dataRoot, 'sources.json'),
      NEXT_TELEMETRY_DISABLED: '1',
    },
  },
});
