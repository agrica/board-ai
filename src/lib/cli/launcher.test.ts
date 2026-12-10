import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

type Async = (...args: unknown[]) => Promise<unknown>;
type Sync = (...args: unknown[]) => unknown;
import type { LaunchDeps } from '../../../scripts/lib/launcher.mjs';
import {
  acquireLock,
  dataEnv,
  launch,
  nodeSupported,
  openCommand,
  parseLauncherArgs,
  pidAlive,
  portBusyMessage,
  portFree,
  parseLock,
  probeBoard,
  stuckMessage,
  userDataDir,
  waitForBoard,
  waitForServer,
} from '../../../scripts/lib/launcher.mjs';

const refused = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
const board = { ok: true, status: 200, json: async () => ({ name: 'Board AI' }) };
const notBoard = { ok: true, status: 200, json: async () => ({ name: 'Something else' }) };

describe('launcher helpers', () => {
  it('checks the Node.js version', () => {
    expect(nodeSupported('24.0.0')).toBe(true);
    expect(nodeSupported('23.11.0')).toBe(false);
    expect(nodeSupported('26.1.0')).toBe(true);
    expect(nodeSupported('22.13.0')).toBe(false);
    expect(nodeSupported()).toBe(true);
  });

  it('picks a stable per-user data folder', () => {
    expect(userDataDir({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u')).toBe(path.join('C:\\Users\\u\\AppData\\Local', 'board-ai'));
    expect(userDataDir({}, 'win32', '/h')).toBe(path.join('/h', 'AppData', 'Local', 'board-ai'));
    expect(userDataDir({}, 'linux', '/home/u')).toBe(path.join('/home/u', '.local', 'share', 'board-ai'));
    expect(userDataDir({ XDG_DATA_HOME: '/x' }, 'darwin', '/home/u')).toBe(path.join('/x', 'board-ai'));
    expect(userDataDir({ BOARD_HOME: '/custom' }, 'linux', '/home/u')).toBe(path.resolve('/custom'));
  });

  it('fills in only the data variables the user left unset', () => {
    const env = dataEnv({ BOARD_DATA_DIR: '/mine' }, '/d');
    expect(env).not.toHaveProperty('BOARD_DATA_DIR');
    expect(env.BOARD_HISTORY_DB).toBe(path.join('/d', 'history.sqlite'));
    expect(env.BOARD_SOURCES).toBe(path.join('/d', 'sources.json'));
    expect(env.BOARD_MIRROR).toBe(path.join('/d', 'mirror.json'));
  });

  it('parses start options and forwards other commands', () => {
    expect(parseLauncherArgs([])).toEqual({ command: 'start', port: undefined, open: true });
    expect(parseLauncherArgs(['start', '--port', '4000', '--no-open'])).toEqual({ command: 'start', port: '4000', open: false });
    expect(parseLauncherArgs(['--port=4001'])).toMatchObject({ port: '4001' });
    expect(parseLauncherArgs(['start', '--help'])).toEqual({ command: 'help' });
    expect(parseLauncherArgs(['help'])).toEqual({ command: 'help' });
    expect(parseLauncherArgs(['data-dir'])).toEqual({ command: 'data-dir' });
    expect(parseLauncherArgs(['help-cli'])).toEqual({ command: 'cli', argv: ['help'] });
    expect(parseLauncherArgs(['get', 'b'])).toEqual({ command: 'cli', argv: ['get', 'b'] });
    expect(() => parseLauncherArgs(['--bind', '0.0.0.0'])).toThrow(/Unknown option/);
    expect(() => parseLauncherArgs(['--port', 'x'])).toThrow(/number/);
    expect(() => parseLauncherArgs(['--port', '70000'])).toThrow(/between/);
  });

  it('opens the browser without a shell', () => {
    expect(openCommand('http://127.0.0.1:1/', 'win32')).toEqual(['cmd', ['/c', 'start', '""', 'http://127.0.0.1:1/']]);
    expect(openCommand('u', 'darwin')).toEqual(['open', ['u']]);
    expect(openCommand('u', 'linux')).toEqual(['xdg-open', ['u']]);
  });

  it('waits for the server to answer', async () => {
    const fetch = vi.fn<Async>().mockRejectedValueOnce(new Error('down')).mockResolvedValue({ status: 200 });
    expect(await waitForServer('u', { fetch, sleep: async () => {} })).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await waitForServer('u', { fetch: vi.fn<Async>().mockRejectedValue(new Error('down')), timeoutMs: 0, sleep: async () => {} })).toBe(false);
  });
});

function deps(overrides: Record<string, unknown> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  // Nothing listens until startServer runs; then a board-ai answers.
  let up = false;
  const d = {
    env: {} as Record<string, string>,
    out: (t: string) => out.push(t),
    err: (t: string) => err.push(t),
    exec: vi.fn<Sync>(),
    fetch: vi.fn<Async>(async () => {
      if (!up) throw refused();
      return board;
    }),
    startServer: vi.fn<Async>(async () => {
      up = true;
    }),
    acquireLock: vi.fn<NonNullable<LaunchDeps['acquireLock']>>().mockResolvedValue({ held: true, release: vi.fn<() => void>() }),
    portFree: vi.fn<NonNullable<LaunchDeps['portFree']>>().mockResolvedValue(true),
    onExit: vi.fn<Sync>(),
    sleep: async () => {},
    runCli: vi.fn<LaunchDeps['runCli']>().mockResolvedValue(3),
    platform: 'linux',
    home: '/home/u',
    nodeVersion: '26.0.0',
    ...overrides,
  };
  return { d, out, err };
}

describe('launch', () => {
  it('starts the server on loopback with the user data folder and opens the browser', async () => {
    const { d, out } = deps({ env: { HOSTNAME: '0.0.0.0' } });
    expect(await launch([], d)).toBe(0);
    expect(d.env.HOSTNAME).toBe('127.0.0.1');
    expect(d.env.PORT).toBe('3333');
    expect(d.env.BOARD_DATA_DIR).toBe(path.join('/home/u', '.local', 'share', 'board-ai', 'boards'));
    expect(d.startServer).toHaveBeenCalled();
    expect(d.exec).toHaveBeenCalledWith('xdg-open', ['http://127.0.0.1:3333/'], expect.any(Function));
    expect(out.join('')).toContain('http://127.0.0.1:3333/');
  });

  it('reports an opener failure and a server that never answers', async () => {
    const { d, err } = deps({ exec: vi.fn<Sync>((_c, _a, cb) => (cb as (e: Error) => void)(new Error('no xdg-open'))) });
    await launch(['--port', '4010'], d);
    expect(d.env.PORT).toBe('4010');
    expect(err.join('')).toContain('no xdg-open');
    const slow = deps({ fetch: vi.fn<Async>().mockRejectedValue(refused()), timeoutMs: 0 });
    await launch([], slow.d);
    expect(slow.err.join('')).toContain('did not answer');
  });

  it('keeps the browser closed on request', async () => {
    const { d } = deps();
    await launch(['--no-open'], d);
    const quiet = deps({ env: { BOARD_NO_OPEN: '1' } });
    await launch([], quiet.d);
    expect(d.exec).not.toHaveBeenCalled();
    expect(quiet.d.exec).not.toHaveBeenCalled();
  });

  it('forwards CLI commands with the data variables set', async () => {
    const { d } = deps();
    expect(await launch(['backup', '--with-history'], d)).toBe(3);
    expect(d.runCli).toHaveBeenCalledWith(['backup', '--with-history']);
    expect(d.env.BOARD_HISTORY_DB).toContain('history.sqlite');
    expect(d.startServer).not.toHaveBeenCalled();
  });

  it('tells the CLI it runs through npx, so hooks it writes call npx back', async () => {
    const viaNpx = deps({ env: { npm_command: 'exec' } });
    await launch(['hook', 'install'], viaNpx.d);
    expect(viaNpx.d.env.BOARD_VIA_NPX).toBe('1');
    const unpacked = deps();
    await launch(['hook', 'install'], unpacked.d);
    expect(unpacked.d.env.BOARD_VIA_NPX).toBeUndefined();
    const kept = deps({ env: { npm_command: 'exec', BOARD_VIA_NPX: '0' } });
    await launch(['hook', 'install'], kept.d);
    expect(kept.d.env.BOARD_VIA_NPX).toBe('0');
  });

  it('prints help, the data folder, and refuses old Node.js or bad options', async () => {
    const help = deps();
    expect(await launch(['help'], help.d)).toBe(0);
    expect(help.out.join('')).toContain('releases/latest/download/board-ai.tgz');
    const dir = deps();
    expect(await launch(['data-dir'], dir.d)).toBe(0);
    expect(dir.out.join('')).toContain(path.join('.local', 'share', 'board-ai'));
    const old = deps({ nodeVersion: '20.0.0' });
    expect(await launch([], old.d)).toBe(1);
    expect(old.err.join('')).toContain('24.0');
    const bad = deps();
    expect(await launch(['--wat'], bad.d)).toBe(2);
  });
});

describe('single instance', () => {
  it('recognises a board-ai, a free port and another program', async () => {
    expect(await probeBoard('http://127.0.0.1:1/', { fetch: vi.fn<Async>().mockResolvedValue(board) })).toBe('board');
    expect(await probeBoard('http://127.0.0.1:1/', { fetch: vi.fn<Async>().mockRejectedValue(refused()) })).toBe('free');
    expect(await probeBoard('http://127.0.0.1:1/', { fetch: vi.fn<Async>().mockRejectedValue(new Error('timeout')) })).toBe('other');
    expect(await probeBoard('http://127.0.0.1:1/', { fetch: vi.fn<Async>().mockResolvedValue(notBoard) })).toBe('other');
    expect(await probeBoard('http://127.0.0.1:1/', { fetch: vi.fn<Async>().mockResolvedValue({ ok: true, json: async () => { throw new Error('html'); } }) })).toBe('other');
    expect(await probeBoard('http://127.0.0.1:1/', { fetch: vi.fn<Async>().mockResolvedValue({ ok: false, json: async () => ({ name: 'Board AI' }) }) })).toBe('other');
    const fetch = vi.fn<Async>().mockResolvedValue(board);
    await probeBoard('http://127.0.0.1:4321/', { fetch });
    expect(fetch.mock.calls[0]?.[0]).toBe('http://127.0.0.1:4321/manifest.webmanifest');
  });

  it('waits for a board-ai to come up', async () => {
    const fetch = vi.fn<Async>().mockRejectedValueOnce(refused()).mockResolvedValue(board);
    expect(await waitForBoard('http://127.0.0.1:1/', { fetch, sleep: async () => {} })).toBe(true);
    expect(await waitForBoard('http://127.0.0.1:1/', { fetch: vi.fn<Async>().mockRejectedValue(refused()), timeoutMs: 0, sleep: async () => {} })).toBe(false);
  });

  it('tells live processes from gone ones', () => {
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(2 ** 30)).toBe(false);
  });

  it('takes the start lock once, waits on a live owner and takes over a stale one', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'board-lock-'));
    try {
      const file = path.join(dir, 'sub', 'launcher-1.lock');
      const first = await acquireLock(file, { pid: 111, port: 1, now: () => 1000, alive: () => true });
      expect(first.held).toBe(true);
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ pid: 111, startedAt: 1000, port: 1 });
      expect(await acquireLock(file, { pid: 222, alive: () => true })).toEqual({ held: false, owner: 111, startedAt: 1000 });
      const stale = await acquireLock(file, { pid: 333, alive: () => false });
      expect(stale.held).toBe(true);
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ pid: 333 });
      if (stale.held) {
        stale.release();
        stale.release();
      }
      await expect(readFile(file, 'utf8')).rejects.toThrow(/ENOENT/);
      await writeFile(file, 'garbage');
      expect((await acquireLock(file, { pid: 444, alive: () => true })).held).toBe(true);
      // Our own pid in the file (a lock left by this same process) is ours to take back.
      await rm(file);
      await writeFile(file, '555');
      expect((await acquireLock(file, { pid: 555, alive: () => true })).held).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reads JSON and bare-pid locks', () => {
    expect(parseLock('42')).toEqual({ pid: 42 });
    expect(parseLock(' 42\n')).toEqual({ pid: 42 });
    expect(parseLock('0')).toBeNull();
    expect(parseLock('{"pid":7,"startedAt":5,"port":3333}')).toEqual({ pid: 7, startedAt: 5, port: 3333 });
    expect(parseLock('{"pid":7,"startedAt":"x"}')).toEqual({ pid: 7 });
    expect(parseLock('{"pid":-1}')).toBeNull();
    expect(parseLock('[1]')).toBeNull();
    expect(parseLock('garbage')).toBeNull();
  });

  it('dates a bare-pid lock by its file, takes over only the owner it was given, and releases only its own lock', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'board-lock-'));
    try {
      const file = path.join(dir, 'launcher-2.lock');
      await writeFile(file, '777');
      const legacy = await acquireLock(file, { pid: 1, alive: () => true });
      expect(legacy).toMatchObject({ held: false, owner: 777, startedAt: expect.any(Number) });
      const startedAt = legacy.held ? 0 : legacy.startedAt;
      // Another owner than the one given: left alone.
      expect((await acquireLock(file, { pid: 1, alive: () => true, takeOver: { pid: 778, startedAt } })).held).toBe(false);
      expect((await acquireLock(file, { pid: 1, alive: () => true, takeOver: { pid: 777, startedAt: 1 } })).held).toBe(false);
      const taken = await acquireLock(file, { pid: 1, now: () => 50, alive: () => true, takeOver: { pid: 777, startedAt } });
      expect(taken.held).toBe(true);
      // Taken over in turn by another launch: our release must not delete its lock.
      const next = await acquireLock(file, { pid: 2, now: () => 60, alive: () => true, takeOver: { pid: 1, startedAt: 50 } });
      expect(next.held).toBe(true);
      if (taken.held) taken.release();
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ pid: 2 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('checks whether a port is free', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      expect(await portFree(port)).toBe(false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    expect(await portFree(port)).toBe(true);
  });

  it('names the busy port and how to pick another, in French and English', () => {
    const text = portBusyMessage('3333');
    expect(text).toContain('Le port 3333');
    expect(text).toContain('Port 3333');
    expect(text).toContain('--port 3334');
    expect(portBusyMessage('65535')).toContain('--port 65534');
  });
});

describe('launch: one board per port', () => {
  it('reuses a running board-ai: opens it and exits without starting a server', async () => {
    const { d, out } = deps({ fetch: vi.fn<Async>().mockResolvedValue(board) });
    expect(await launch([], d)).toBe(0);
    expect(d.startServer).not.toHaveBeenCalled();
    expect(d.acquireLock).not.toHaveBeenCalled();
    expect(d.exec).toHaveBeenCalledWith('xdg-open', ['http://127.0.0.1:3333/'], expect.any(Function));
    expect(out.join('')).toContain('already running: http://127.0.0.1:3333/');
  });

  it('only prints the URL of the running board with --no-open', async () => {
    const { d, out } = deps({ fetch: vi.fn<Async>().mockResolvedValue(board) });
    expect(await launch(['--no-open'], d)).toBe(0);
    expect(d.exec).not.toHaveBeenCalled();
    expect(out.join('')).toContain('http://127.0.0.1:3333/');
  });

  it('refuses a port held by another program', async () => {
    const { d, err } = deps({ fetch: vi.fn<Async>().mockResolvedValue(notBoard) });
    expect(await launch(['--port', '4020'], d)).toBe(1);
    expect(d.startServer).not.toHaveBeenCalled();
    expect(err.join('')).toContain('--port 4021');
  });

  it('takes the lock, registers its release and keeps it per port in the data folder', async () => {
    const release = vi.fn<() => void>();
    const { d } = deps({ acquireLock: vi.fn<Async>().mockResolvedValue({ held: true, release }) });
    expect(await launch(['--port', '4030', '--no-open'], d)).toBe(0);
    expect(d.acquireLock).toHaveBeenCalledWith(path.join('/home/u', '.local', 'share', 'board-ai', 'launcher-4030.lock'), { port: 4030 });
    expect(d.onExit).toHaveBeenCalledWith(release);
    expect(d.startServer).toHaveBeenCalled();
  });

  it('waits for a concurrent launch instead of starting a second server', async () => {
    const fetch = vi.fn<Async>().mockRejectedValueOnce(refused()).mockRejectedValueOnce(refused()).mockResolvedValue(board);
    const { d, out } = deps({ fetch, acquireLock: vi.fn<Async>().mockResolvedValue({ held: false, owner: 42, startedAt: Date.now() }) });
    expect(await launch([], d)).toBe(0);
    expect(d.startServer).not.toHaveBeenCalled();
    expect(out.join('')).toContain('already running');
    // Neither this lock nor the one a racing launch took over brings a board up: stop, saying how.
    const stuck = deps({ acquireLock: vi.fn<Async>().mockResolvedValue({ held: false, owner: 42 }), timeoutMs: 0 });
    expect(await launch([], stuck.d)).toBe(1);
    expect(stuck.err.join('')).toContain('pid 42');
    expect(stuck.err.join('')).toContain('Stop-Process -Id 42');
    expect(stuck.err.join('')).toContain('kill 42');
    expect(stuck.err.join('')).toContain('launcher-3333.lock');
    const unknown = deps({ acquireLock: vi.fn<Async>().mockResolvedValue({ held: false }), timeoutMs: 0 });
    expect(await launch([], unknown.d)).toBe(1);
    expect(unknown.err.join('')).toContain('pid ?');
  });

  it('re-probes when the port got taken between the probe and the bind', async () => {
    const release = vi.fn<() => void>();
    const fetch = vi.fn<Async>().mockRejectedValueOnce(refused()).mockResolvedValue(board);
    const raced = deps({ fetch, portFree: vi.fn<Async>().mockResolvedValue(false), acquireLock: vi.fn<Async>().mockResolvedValue({ held: true, release }) });
    expect(await launch([], raced.d)).toBe(0);
    expect(release).toHaveBeenCalled();
    expect(raced.d.startServer).not.toHaveBeenCalled();
    const taken = deps({ fetch: vi.fn<Async>().mockRejectedValueOnce(refused()).mockResolvedValue(notBoard), portFree: vi.fn<Async>().mockResolvedValue(false) });
    expect(await launch([], taken.d)).toBe(1);
    expect(taken.err.join('')).toContain('Port 3333');
  });
});

/** A temporary BOARD_HOME and the path of its port-3333 start lock. */
async function withHome(run: (home: string, lockFile: string) => Promise<void>) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'board-home-'));
  try {
    await run(home, path.join(home, 'launcher-3333.lock'));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

describe('launch: abandoned start locks', () => {
  // A live process other than this one: the test runner's parent.
  const livePid = process.ppid;

  it('takes over the lock of a live process whose board never answers, after the wait, and starts the server', async () => {
    await withHome(async (home, lockFile) => {
      await writeFile(lockFile, JSON.stringify({ pid: livePid, startedAt: Date.now(), port: 3333 }));
      const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
      const { d, err } = deps({ env: { BOARD_HOME: home }, acquireLock: undefined, timeoutMs: 0, sleep });
      expect(await launch(['--no-open'], d)).toBe(0);
      expect(d.startServer).toHaveBeenCalledTimes(1);
      expect(err.join('')).toContain(`process ${livePid}`);
      expect(JSON.parse(await readFile(lockFile, 'utf8'))).toMatchObject({ pid: process.pid, port: 3333 });
      // The release registered for the server removes the lock.
      const release = (d.onExit.mock.calls[0] as [() => void])[0];
      release();
      await expect(readFile(lockFile, 'utf8')).rejects.toThrow(/ENOENT/);
    });
  });

  it('takes over an old lock at once when its port does not answer (no wait)', async () => {
    await withHome(async (home, lockFile) => {
      await writeFile(lockFile, JSON.stringify({ pid: livePid, startedAt: Date.now() - 10 * 60_000, port: 3333 }));
      const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
      const { d } = deps({ env: { BOARD_HOME: home }, acquireLock: undefined, sleep });
      expect(await launch(['--no-open'], d)).toBe(0);
      expect(sleep).not.toHaveBeenCalled();
      expect(d.startServer).toHaveBeenCalledTimes(1);
    });
  });

  it('reuses the board of a live lock holder once it answers, without a second start', async () => {
    await withHome(async (home, lockFile) => {
      const lock = JSON.stringify({ pid: livePid, startedAt: Date.now(), port: 3333 });
      await writeFile(lockFile, lock);
      const fetch = vi.fn<Async>().mockRejectedValueOnce(refused()).mockRejectedValueOnce(refused()).mockResolvedValue(board);
      const { d, out } = deps({ env: { BOARD_HOME: home }, acquireLock: undefined, fetch });
      expect(await launch(['--no-open'], d)).toBe(0);
      expect(d.startServer).not.toHaveBeenCalled();
      expect(out.join('')).toContain('already running');
      expect(await readFile(lockFile, 'utf8')).toBe(lock);
    });
  });

  it('says how to stop a lock holder that keeps the port without serving the board', async () => {
    const release = vi.fn<() => void>();
    const acquire = vi.fn<Async>().mockResolvedValueOnce({ held: false, owner: 4242 }).mockResolvedValue({ held: true, release });
    const { d, err } = deps({ acquireLock: acquire, portFree: vi.fn<Async>().mockResolvedValue(false) });
    expect(await launch([], d)).toBe(1);
    expect(acquire).toHaveBeenLastCalledWith(expect.stringContaining('launcher-3333.lock'), { port: 3333, takeOver: { pid: 4242, startedAt: undefined } });
    expect(release).toHaveBeenCalled();
    expect(err.join('')).toContain('Stop-Process -Id 4242');
    expect(d.startServer).not.toHaveBeenCalled();
  });

  it('writes the stop commands for every system', () => {
    const text = stuckMessage(9, 'http://127.0.0.1:1/', '/d/launcher-1.lock');
    expect(text).toContain('Stop-Process -Id 9 -Force');
    expect(text).toContain('taskkill /PID 9 /F');
    expect(text).toContain('kill 9');
    expect(text).toContain('/d/launcher-1.lock');
    expect(stuckMessage(undefined, 'u', 'f')).toContain('Stop-Process -Id <pid>');
  });
});
