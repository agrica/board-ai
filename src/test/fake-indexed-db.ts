import { vi } from 'vitest';

/** An IDBRequest stand-in: settles on a microtask, like the real one settles after the current task. */
class FakeRequest<T = unknown> extends EventTarget {
  result = undefined as T;
  error: unknown = null;
  settle(type: 'success' | 'error', result?: T) {
    if (result !== undefined) this.result = result;
    queueMicrotask(() => this.dispatchEvent(new Event(type)));
  }
}

type Stores = Map<string, Map<IDBValidKey, unknown>>;

function fakeDb(stores: Stores) {
  return {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore(name: string) {
      stores.set(name, new Map());
    },
    transaction(name: string) {
      const store = stores.get(name);
      if (!store) throw new DOMException(`No store ${name}`, 'NotFoundError');
      return {
        objectStore: () => ({
          put(value: unknown, key: IDBValidKey) {
            const request = new FakeRequest();
            store.set(key, structuredClone(value));
            request.settle('success', key);
            return request;
          },
          get(key: IDBValidKey) {
            const request = new FakeRequest();
            request.settle('success', structuredClone(store.get(key)));
            return request;
          },
        }),
      };
    },
    close: vi.fn<() => void>(),
  };
}

/**
 * Minimal in-memory IndexedDB: open (with upgradeneeded on creation), one transaction per call, put and get.
 * `failOpen` makes every open fail, as a browser refusing storage does.
 */
export function installFakeIndexedDB({ failOpen = false }: { failOpen?: boolean } = {}) {
  const databases = new Map<string, Stores>();
  const indexedDB = {
    open: vi.fn<(name: string) => FakeRequest<ReturnType<typeof fakeDb>>>((name: string) => {
      const request = new FakeRequest<ReturnType<typeof fakeDb>>();
      queueMicrotask(() => {
        if (failOpen) {
          request.dispatchEvent(new Event('error'));
          return;
        }
        let stores = databases.get(name);
        const isNew = !stores;
        stores ??= new Map();
        databases.set(name, stores);
        request.result = fakeDb(stores);
        if (isNew) request.dispatchEvent(new Event('upgradeneeded'));
        request.dispatchEvent(new Event('success'));
      });
      return request;
    }),
  };
  vi.stubGlobal('indexedDB', indexedDB);
  return { databases, indexedDB };
}
