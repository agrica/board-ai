import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/smoke.sh is run on CI against a real release; these tests feed it a fake release folder
// (a start.mjs that never serves the board) to check its guards against a server that is not ours.
const script = path.resolve('scripts/smoke.sh');
// On Windows, a bare "bash" may be WSL's, which cannot see this file system the same way.
const gitBash = 'C:/Program Files/Git/bin/bash.exe';
const bash = process.platform === 'win32' && existsSync(gitBash) ? gitBash : 'bash';
const posix = (p: string) => p.replaceAll('\\', '/');

function runSmoke(dir: string, port: number) {
  return new Promise<{ code: number; stderr: string }>((resolve) => {
    execFile(
      bash,
      [posix(script), posix(dir)],
      { env: { ...process.env, SMOKE_PORT: String(port) }, timeout: 20_000 },
      (error, _stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, stderr }),
    );
  });
}

function listen(server: Server, port = 0) {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'board-ai-smoke-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('scripts/smoke.sh', () => {
  it('never defaults to the dev server port (3333) nor the e2e one (3399)', async () => {
    const source = await readFile(script, 'utf8');
    const fallback = /port="\$\{SMOKE_PORT:-(\d+)\}"/.exec(source)?.[1];
    expect(fallback).toBeDefined();
    expect(['3333', '3399']).not.toContain(fallback);
  });

  it('refuses a port that already answers, before starting the release', async () => {
    const foreign = createServer((_req, res) => res.end('not the release'));
    const port = await listen(foreign);
    try {
      await writeFile(path.join(dir, 'start.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync('started', '');");
      const result = await runSmoke(dir, port);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('already answers');
      expect(existsSync(path.join(dir, 'started'))).toBe(false);
    } finally {
      await new Promise((resolve) => foreign.close(resolve));
    }
  });

  it('fails when the release server exits during startup', async () => {
    await writeFile(path.join(dir, 'start.mjs'), 'process.exit(1);');
    const result = await runSmoke(dir, await freePort());
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('server exited during startup');
  });

  it('does not accept an answer from another process once the release server is gone', async () => {
    // start.mjs hands the port to a detached process and exits, as a release that died while a
    // foreign server took the port would look: the port answers, the launched pid is gone.
    const pidFile = path.join(dir, 'foreign.pid');
    await writeFile(
      path.join(dir, 'foreign.mjs'),
      `import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
const server = createServer((_req, res) => res.end('foreign'));
server.listen(Number(process.env.PORT), '127.0.0.1', () => writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)));
setTimeout(() => process.exit(0), 20_000).unref();
server.on('close', () => process.exit(0));`,
    );
    await writeFile(
      path.join(dir, 'start.mjs'),
      `import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
spawn(process.execPath, ['foreign.mjs'], { detached: true, stdio: 'ignore' }).unref();
const wait = () => (existsSync(${JSON.stringify(pidFile)}) ? process.exit(0) : setTimeout(wait, 20));
wait();`,
    );
    try {
      const result = await runSmoke(dir, await freePort());
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('release server is not running');
    } finally {
      if (existsSync(pidFile)) {
        try {
          process.kill(Number(await readFile(pidFile, 'utf8')));
        } catch {
          // already gone
        }
      }
    }
  });
});
