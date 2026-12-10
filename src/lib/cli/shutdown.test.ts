import { EventEmitter } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { closeServer, installShutdown, SHUTDOWN_HOOKS, SHUTDOWN_MESSAGE, shutdownHooks } from '../../../scripts/lib/shutdown.mjs';

/** A port free right now (bound then released). */
async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function fakeProcess(platform = 'linux', ipc = false) {
  const proc = Object.assign(new EventEmitter(), { platform }) as EventEmitter & { platform: string; send?: () => void; channel?: { unref: () => void } };
  if (ipc) {
    proc.send = () => {};
    proc.channel = { unref: vi.fn<() => void>() };
  }
  return proc;
}

/** installShutdown with fakes; the http module is a copy, so the real one stays unwrapped. */
async function setup(overrides: Partial<Parameters<typeof installShutdown>[0]> & { platform?: string; ipc?: boolean } = {}) {
  const port = await freePort();
  const proc = fakeProcess(overrides.platform, overrides.ipc);
  const httpModule = { createServer: http.createServer };
  const hooksTarget = {};
  const exited = Promise.withResolvers<number>();
  const exit = vi.fn<(code: number) => void>((code) => exited.resolve(code));
  const release = vi.fn<() => void>();
  const log = vi.fn<(text: string) => void>();
  const control = installShutdown({ port, release, exit, log, proc, httpModule, hooksTarget, drainMs: 50, guardMs: 2_000, ...overrides });
  return { port, proc, httpModule, hooksTarget, exit, exited: exited.promise, release, log, control };
}

/** An endless Server-Sent Events response, like a board page or an MCP client keeps open. */
function sseServer(httpModule: { createServer: typeof http.createServer }) {
  return httpModule.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': open\n\n');
  });
}

describe('shutdown', () => {
  it('closes the server despite an open SSE stream, runs the app hooks, releases the lock and exits 130 on SIGINT', async () => {
    const s = await setup();
    const server = sseServer(s.httpModule);
    // Another server on another port (the LAN mirror) is not the board's.
    const other = s.httpModule.createServer();
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => server.listen(s.port, '127.0.0.1', resolve));
    expect(s.control.server()).toBe(server);
    const hook = vi.fn<() => void>();
    shutdownHooks(s.hooksTarget).set('board', hook);
    const stream = await new Promise<http.IncomingMessage>((resolve) => http.get(`http://127.0.0.1:${s.port}/`, resolve));
    stream.on('error', () => {});
    stream.resume();
    s.proc.emit('SIGINT');
    expect(await s.exited).toBe(130);
    expect(server.listening).toBe(false);
    expect(hook).toHaveBeenCalled();
    expect(s.release).toHaveBeenCalled();
    other.close();
  });

  it('releases the lock as soon as the board server closes, whoever closes it', async () => {
    const s = await setup();
    const server = s.httpModule.createServer();
    await new Promise<void>((resolve) => server.listen(s.port, '127.0.0.1', resolve));
    await new Promise((resolve) => server.close(resolve));
    expect(s.release).toHaveBeenCalled();
    expect(s.exit).not.toHaveBeenCalled();
  });

  it('logs a failing hook and still exits; a second signal exits at once', async () => {
    const s = await setup();
    shutdownHooks(s.hooksTarget).set('broken', () => {
      throw new Error('boom');
    });
    s.proc.emit('SIGTERM');
    expect(await s.exited).toBe(143);
    expect(s.log.mock.calls.flat().join('')).toContain('cleanup "broken" failed: boom');
    s.proc.emit('SIGHUP');
    expect(s.exit).toHaveBeenCalledTimes(2);
    expect(s.exit).toHaveBeenLastCalledWith(143);
  });

  it('forces the exit when cleanup hangs past the guard', async () => {
    const s = await setup({ guardMs: 30 });
    shutdownHooks(s.hooksTarget).set('stuck', () => new Promise(() => {}));
    s.proc.emit('SIGHUP');
    expect(await s.exited).toBe(129);
    expect(s.log.mock.calls.flat().join('')).toContain('exiting anyway');
  });

  it('shuts down on the IPC message (Windows has no SIGINT to send) and handles SIGBREAK on Windows only', async () => {
    const s = await setup({ platform: 'win32', ipc: true });
    expect(s.proc.listenerCount('SIGBREAK')).toBe(1);
    expect(s.proc.channel?.unref).toHaveBeenCalled();
    s.proc.emit('message', 'something else');
    expect(s.exit).not.toHaveBeenCalled();
    s.proc.emit('message', SHUTDOWN_MESSAGE);
    expect(await s.exited).toBe(0);
    const posix = await setup();
    expect(posix.proc.listenerCount('SIGBREAK')).toBe(0);
    expect(posix.proc.listenerCount('SIGINT')).toBe(1);
    expect(posix.proc.listenerCount('message')).toBe(0);
  });

  it('keeps hooks on a shared symbol and closes a server that is not listening as a no-op', async () => {
    const target = {};
    expect(shutdownHooks(target)).toBe((target as Record<symbol, unknown>)[SHUTDOWN_HOOKS]);
    await closeServer(undefined, 10);
    await closeServer(http.createServer(), 10);
  });
});
