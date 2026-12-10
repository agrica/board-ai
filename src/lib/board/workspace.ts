import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Workspaces: optional, user-declared groups of boards, each in its own folder (data/workspaces.json,
 * see src/lib/workspaces/config.ts). The workspace a request works in travels with the request
 * as async context, so the store, the history and the feedback pick their folder, cache and keys
 * from it without every function taking a parameter. No context means the default workspace:
 * BOARD_DATA_DIR, the boards at /b/<id> and the MCP endpoint /api/mcp, exactly as before.
 */

export interface Workspace {
  /** Name from workspaces.json; same rule as board ids, so it fits in URLs and history keys. */
  name: string;
  /** Absolute folder holding the workspace's board JSON files. */
  dataDir: string;
}

// One context store per process, kept across dev hot reloads like the store state.
const KEY = Symbol.for('board-ai.workspace');
const g = globalThis as typeof globalThis & { [KEY]?: AsyncLocalStorage<Workspace> };
const storage = (g[KEY] ??= new AsyncLocalStorage<Workspace>());

/** The workspace of the running request, or undefined for the default one. */
export function currentWorkspace(): Workspace | undefined {
  return storage.getStore();
}

/** Runs fn in a workspace (undefined: the default one), and everything it starts asynchronously too. */
export function inWorkspace<T>(workspace: Workspace | undefined, fn: () => T): T {
  return workspace ? storage.run(workspace, fn) : storage.exit(fn);
}

/**
 * The key a board is filed under in shared tables (history, feedback): "<workspace>/<id>" in a
 * workspace, the bare id in the default one. Ids cannot contain "/", so keys never collide.
 */
export function workspaceKey(id: string): string {
  const workspace = storage.getStore();
  return workspace ? workspace.name + '/' + id : id;
}

/** URL prefix of the current workspace's pages: "/w/<name>", or "" for the default workspace. */
export function workspacePrefix(): string {
  const workspace = storage.getStore();
  return workspace ? '/w/' + workspace.name : '';
}
