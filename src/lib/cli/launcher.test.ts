import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

type Async = (...args: unknown[]) => Promise<unknown>;
type Sync = (...args: unknown[]) => unknown;
import { dataEnv, launch, nodeSupported, openCommand, parseLauncherArgs, userDataDir, waitForServer } from '../../../scripts/lib/launcher.mjs';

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
  const d = {
    env: {} as Record<string, string>,
    out: (t: string) => out.push(t),
    err: (t: string) => err.push(t),
    exec: vi.fn<Sync>(),
    fetch: vi.fn<Async>().mockResolvedValue({ status: 200 }),
    startServer: vi.fn<Async>().mockResolvedValue(undefined),
    runCli: vi.fn<Async>().mockResolvedValue(3),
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
    const slow = deps({ fetch: vi.fn<Async>().mockRejectedValue(new Error('down')), timeoutMs: 0 });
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
