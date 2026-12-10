// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followLaunches, launchTarget, registerServiceWorker } from './register-sw';

function stubWorkers(container: Partial<ServiceWorkerContainer> | undefined) {
  if (container === undefined) Reflect.deleteProperty(navigator, 'serviceWorker');
  else Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
}

afterEach(() => Reflect.deleteProperty(navigator, 'serviceWorker'));

describe('registerServiceWorker', () => {
  it('registers the worker in production, never caching sw.js itself', async () => {
    const register = vi.fn<ServiceWorkerContainer['register']>(async () => ({}) as ServiceWorkerRegistration);
    stubWorkers({ register });
    await registerServiceWorker(true);
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' });
  });

  it('removes leftover workers in development', async () => {
    const unregister = vi.fn<() => Promise<boolean>>(async () => true);
    const register = vi.fn<ServiceWorkerContainer['register']>();
    stubWorkers({ register, getRegistrations: async () => [{ unregister } as unknown as ServiceWorkerRegistration] });
    await registerServiceWorker(false);
    expect(unregister).toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it('survives a refusal and a browser without workers', async () => {
    stubWorkers({ register: () => Promise.reject(new Error('insecure')) });
    await expect(registerServiceWorker(true)).resolves.toBeUndefined();
    stubWorkers(undefined);
    await expect(registerServiceWorker()).resolves.toBeUndefined();
  });
});

describe('app launches', () => {
  const origin = 'http://127.0.0.1:3333';

  it('resolves where a launch lands, web+board: links included', () => {
    expect(launchTarget(`${origin}/b/main?wall=1#card-a`, origin)).toBe('/b/main?wall=1#card-a');
    expect(launchTarget(`${origin}/open?url=${encodeURIComponent('web+board://main#card-a')}`, origin)).toBe('/b/main#card-a');
    expect(launchTarget(`${origin}/open?url=${encodeURIComponent('web+board://../etc')}`, origin)).toBe('/');
    expect(launchTarget('https://example.com/b/main', origin)).toBeNull();
    expect(launchTarget('not a url', origin)).toBeNull();
    expect(launchTarget(undefined, origin)).toBeNull();
  });

  it('moves a focused window to a different launch URL only', () => {
    let consumer: ((params: { targetURL?: string }) => void) | undefined;
    const assign = vi.fn<(url: string) => void>();
    const win = {
      launchQueue: { setConsumer: (c: typeof consumer) => (consumer = c) },
      location: { origin, pathname: '/b/main', search: '', hash: '', assign },
    } as unknown as Window;
    followLaunches(win);
    consumer?.({ targetURL: `${origin}/open?url=web%2Bboard%3A%2F%2Fmain` });
    expect(assign).not.toHaveBeenCalled();
    consumer?.({ targetURL: `${origin}/` });
    expect(assign).toHaveBeenCalledWith('/');
    consumer?.({});
    expect(assign).toHaveBeenCalledTimes(1);
    expect(() => followLaunches({} as Window)).not.toThrow();
  });
});
