// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from './register-sw';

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
