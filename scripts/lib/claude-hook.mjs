/**
 * board claude-hook: turns Claude Code hook events into a session board.
 *   PostToolUse of TodoWrite or of a Task tool (TaskCreate, TaskUpdate, TaskList, TaskGet)
 *                             -> kanban "plan" and progress "plan-avancement"
 *   Stop / SubagentStop       -> one event appended to the timeline "journal"
 * It reads the hook JSON on stdin and must never get in Claude's way: the settings run it with
 * "async": true (Claude Code does not wait for it), the caller exits 0 whatever happens and gives
 * up after HOOK_TIMEOUT_MS. The parser accepts missing or unexpected fields.
 *
 * Cost per event: one tools/call POST, without the MCP initialize handshake (the board endpoint
 * serves each request statelessly) and without reading the board first. Only the first write to a
 * board that did not exist adds a board_configure call (its title), and a journal append that
 * finds no journal card falls back to creating it.
 *
 * The Task tools change one task at a time, while the kanban and the progress bar show the whole
 * list: the hook keeps that list per session in a small JSON file (stateDir), updated under a lock
 * because async hooks of one tool batch run concurrently.
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { errorCode, errorMessage, isObject } from './errors.mjs';

/** @import { McpClient, ToolCallResult } from './types.d.mts' */
/**
 * A task of the Task tools' list, as kept in the state file.
 * @typedef {{ id: string, subject: string, status?: unknown, activeForm?: unknown }} Task
 */
/** @typedef {Record<PropertyKey, unknown>} JsonObject */
/** @typedef {{ content?: unknown, status?: unknown, activeForm?: unknown }} Todo */

export const DEFAULT_BOARD = 'session';
export const HOOK_TIMEOUT_MS = 3000;
/** The tools whose PostToolUse events update the plan. */
export const PLAN_TOOLS = ['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'];
const TASK_TOOLS = new Set(PLAN_TOOLS.slice(1));
const JOURNAL_KEEP = 200;
const MAX_TASKS = 200;
const SOURCE = 'Claude Code (hook)';
const COLUMNS = [
  { id: 'a-faire', label: 'À faire' },
  { id: 'en-cours', label: 'En cours', status: 'info' },
  { id: 'fait', label: 'Fait', status: 'ok' },
];
// A Map, not an object literal: a status such as "constructor" must not find Object.prototype members.
const COLUMN_OF = new Map([
  ['pending', 'a-faire'],
  ['in_progress', 'en-cours'],
  ['completed', 'fait'],
]);
const STATUSES = new Set(['pending', 'in_progress', 'completed']);

/**
 * @param {unknown} value
 * @param {number} max
 */
const text = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);
/**
 * @param {unknown} value
 * @returns {JsonObject | undefined}
 */
const obj = (value) => (isObject(value) && !Array.isArray(value) ? value : undefined);
/**
 * Task ids are strings in the docs; a number is accepted too.
 * @param {unknown} value
 */
const taskId = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : typeof value === 'number' ? String(value) : undefined);

/**
 * The parts of a hook payload this command uses, or null when it is not JSON at all.
 * @param {string} raw
 */
export function parseHookInput(raw) {
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(data)) return null;
  /** @type {JsonObject} */
  const toolInput = obj(data.tool_input) ?? {};
  /** @type {JsonObject} */
  const toolResponse = obj(data.tool_response) ?? {};
  const todos = Array.isArray(toolInput.todos) ? toolInput.todos.filter(isObject) : undefined;
  return {
    event: typeof data.hook_event_name === 'string' ? data.hook_event_name : undefined,
    tool: typeof data.tool_name === 'string' ? data.tool_name : undefined,
    session: text(data.session_id, 200),
    todos,
    toolInput,
    toolResponse,
    cwd: typeof data.cwd === 'string' ? data.cwd : undefined,
    message: text(data.last_assistant_message, 300),
  };
}

/**
 * The kanban of the plan and its progress bar, from TodoWrite-shaped items ({content, status, activeForm}).
 * @param {Todo[]} todos
 */
export function planCards(todos) {
  const items = todos.slice(0, MAX_TASKS).map((t) => {
    const column = (typeof t.status === 'string' && COLUMN_OF.get(t.status)) || 'a-faire';
    const label = text(t.content, 200) ?? text(t.activeForm, 200) ?? '(sans titre)';
    const doing = column === 'en-cours' ? text(t.activeForm, 1000) : undefined;
    return { label, column, ...(doing && doing !== label && { description: doing }) };
  });
  const done = items.filter((i) => i.column === 'fait').length;
  const total = items.length;
  return [
    { id: 'plan-avancement', title: 'Avancement', span: 4, source: SOURCE, content: { type: 'progress', items: [{ label: 'Tâches terminées', value: done, max: Math.max(1, total), valueLabel: `${done} / ${total}`, status: total && done === total ? 'ok' : 'info' }] } },
    { id: 'plan', title: 'Plan', span: 8, source: SOURCE, content: { type: 'kanban', columns: COLUMNS, items } },
  ];
}

/**
 * Applies one Task tool call to the task list ([{id, subject, status, activeForm?}]) and returns
 * the new list, or undefined when the call carries nothing usable. Shapes (Claude Code docs):
 *   TaskCreate input {subject, description, activeForm?}, response {task: {id, subject}}
 *   TaskUpdate input {taskId, status?: pending|in_progress|completed|deleted, subject?, activeForm?}
 *   TaskList   response {tasks: [{id, subject, status}]}: the whole list
 *   TaskGet    response {task: {id, subject, status} | null}
 */
/**
 * Copies the known fields of a Task tool input or task record onto a task of the list.
 * @param {Task} target
 * @param {JsonObject} from
 */
function merge(target, from) {
  const subject = text(from.subject, 200);
  const activeForm = text(from.activeForm, 1000);
  if (subject) target.subject = subject;
  if (activeForm) target.activeForm = activeForm;
  if (typeof from.status === 'string' && STATUSES.has(from.status)) target.status = from.status;
}

/**
 * @param {Task[]} tasks
 * @param {string | undefined} tool
 * @param {JsonObject} input
 * @param {JsonObject} response
 * @returns {Task[] | undefined}
 */
export function applyTaskTool(tasks, tool, input, response) {
  const list = tasks.map((t) => ({ ...t }));
  /** @param {string} id */
  const find = (id) => list.find((t) => t.id === id);
  /** @param {Task} task */
  const add = (task) => {
    list.push(task);
    return task;
  };
  if (tool === 'TaskCreate') {
    /** @type {JsonObject} */
    const created = obj(response.task) ?? {};
    const id = taskId(created.id) ?? `#${list.length + 1}`;
    const subject = text(created.subject, 200) ?? text(input.subject, 200);
    if (!subject) return undefined;
    const task = find(id) ?? add({ id, subject, status: 'pending' });
    merge(task, { ...input, subject, status: 'pending' });
    return list.slice(-MAX_TASKS);
  }
  if (tool === 'TaskUpdate') {
    const id = taskId(input.taskId);
    if (!id) return undefined;
    if (input.status === 'deleted') return list.filter((t) => t.id !== id);
    let task = find(id);
    if (!task) {
      task = { id, subject: text(input.subject, 200) ?? `Tâche ${id}`, status: 'pending' };
      list.push(task);
    }
    merge(task, input);
    return list.slice(-MAX_TASKS);
  }
  if (tool === 'TaskList') {
    if (!Array.isArray(response.tasks)) return undefined;
    // The snapshot is authoritative; activeForm, which it does not carry, is kept from before.
    return response.tasks.flatMap((raw) => {
      const t = obj(raw);
      const id = taskId(t?.id);
      if (!t || !id) return [];
      const activeForm = find(id)?.activeForm;
      /** @type {Task} */
      const task = { id, subject: text(t.subject, 200) ?? `Tâche ${id}`, status: 'pending', ...(activeForm ? { activeForm } : {}) };
      merge(task, { status: t.status });
      return [task];
    }).slice(0, MAX_TASKS);
  }
  if (tool === 'TaskGet') {
    const got = obj(response.task);
    const id = taskId(got?.id);
    if (!got || !id) return undefined;
    const task = find(id) ?? add({ id, subject: text(got.subject, 200) ?? `Tâche ${id}`, status: 'pending' });
    merge(task, got);
    return list.slice(-MAX_TASKS);
  }
  return undefined;
}

/** @param {Task[]} tasks */
export const tasksAsTodos = (tasks) => tasks.map((t) => ({ content: t.subject, status: t.status, activeForm: t.activeForm }));

/**
 * @param {{ event?: string, message?: string }} input
 * @param {Date} now
 */
export function journalEvent(input, now) {
  const sub = input.event === 'SubagentStop';
  return { time: now.toISOString(), label: sub ? 'Sous-agent terminé' : 'Réponse terminée', status: 'ok', ...(input.message && { description: input.message }) };
}

/** Where the Task tools' list of each session is kept between hook runs. */
export const defaultStateDir = () => path.join(os.tmpdir(), 'board-ai-claude-hook');

/**
 * @param {string} dir
 * @param {string} board
 * @param {string | undefined} session
 */
const stateFile = (dir, board, session) => path.join(dir, `${board}--${(session ?? 'default').replace(/[^\w.-]/g, '_').slice(0, 100)}.json`);

/**
 * Runs fn holding a lock file next to the state file: mkdir is atomic on every platform. A lock
 * older than staleMs (a crashed run) is broken; past waitMs the work runs anyway rather than lose
 * the event.
 */
const BUSY = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);
let tmpCount = 0;

/**
 * rename, retried while Windows (indexer, antivirus) briefly holds the target.
 * @param {string} from
 * @param {string} to
 */
async function renameRetry(from, to, tries = 10) {
  for (let i = 1; ; i++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (i >= tries || !BUSY.has(errorCode(error) ?? '')) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * i));
    }
  }
}

/**
 * @template T
 * @param {string} file
 * @param {() => Promise<T>} fn
 * @param {{ waitMs?: number, staleMs?: number, retryMs?: number }} [options]
 * @returns {Promise<T>}
 */
export async function withLock(file, fn, { waitMs = 1500, staleMs = 5000, retryMs = 15 } = {}) {
  const lock = `${file}.lock`;
  const start = Date.now();
  let held = false;
  while (!held) {
    try {
      await mkdir(lock);
      held = true;
    } catch (error) {
      // Windows reports a lock directory still being deleted as EPERM/EACCES: busy, not broken.
      if (!BUSY.has(errorCode(error) ?? '')) throw error;
      const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > staleMs) await rm(lock, { recursive: true, force: true });
      else if (Date.now() - start > waitMs) break;
      else await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
  try {
    return await fn();
  } finally {
    if (held) await rm(lock, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * @param {unknown} value
 * @returns {value is Task}
 */
const isTask = (value) => isObject(value) && typeof value.id === 'string' && typeof value.subject === 'string';

/**
 * @param {string} file
 * @returns {Promise<Task[]>}
 */
async function readTasks(file) {
  try {
    /** @type {unknown} */
    const data = JSON.parse(await readFile(file, 'utf8'));
    return isObject(data) && Array.isArray(data.tasks) ? data.tasks.filter(isTask) : [];
  } catch {
    return [];
  }
}

/**
 * @param {string} file
 * @param {Task[]} tasks
 */
async function writeTasks(file, tasks) {
  const tmp = `${file}.${process.pid}.${++tmpCount}.tmp`;
  await writeFile(tmp, JSON.stringify({ tasks }), 'utf8');
  await renameRetry(tmp, file);
}

/**
 * Title of a session board, from the project folder.
 * @param {{ cwd?: string }} input
 */
const sessionTitle = (input) => {
  const project = input.cwd ? input.cwd.split(/[\\/]/).filter(Boolean).pop() : undefined;
  return (project ? `Session Claude Code · ${project}` : 'Session Claude Code').slice(0, 120);
};

/**
 * A write that created the board (version 1) gets its title: the only extra call.
 * @param {McpClient} client
 * @param {string} board
 * @param {{ cwd?: string }} input
 * @param {ToolCallResult | undefined} reply
 */
async function titled(client, board, input, reply) {
  if (reply?.structured?.version === 1) await client.callTool('board_configure', { board, title: sessionTitle(input) });
}

/** @param {unknown} error */
const isMissing = (error) => /does not exist|is not on board/.test(errorMessage(error));

/**
 * Applies one hook event to the board. Returns what it did, for tests and --verbose runs.
 * @param {{ raw: string, board?: string, client: McpClient, now?: Date, stateDir?: string }} options
 * @returns {Promise<string>}
 */
export async function claudeHook({ raw, board = DEFAULT_BOARD, client, now = new Date(), stateDir = defaultStateDir() }) {
  const input = parseHookInput(raw);
  if (!input) return 'ignored: not JSON';
  const todos = input.tool === 'TodoWrite' ? input.todos : undefined;
  const isTaskTool = input.tool !== undefined && TASK_TOOLS.has(input.tool) && (input.event === undefined || input.event === 'PostToolUse');
  const isStop = input.event === 'Stop' || input.event === 'SubagentStop';

  if (todos) {
    await titled(client, board, input, await client.callTool('board_put_cards', { board, cards: planCards(todos) }));
    return 'plan updated';
  }
  if (isTaskTool) {
    await mkdir(stateDir, { recursive: true });
    const file = stateFile(stateDir, board, input.session);
    // The lock is held through the write, so the board always ends with the newest list.
    return withLock(file, async () => {
      const tasks = applyTaskTool(await readTasks(file), input.tool, input.toolInput, input.toolResponse);
      if (!tasks) return 'ignored: nothing to show';
      await writeTasks(file, tasks);
      await titled(client, board, input, await client.callTool('board_put_cards', { board, cards: planCards(tasksAsTodos(tasks)) }));
      return 'plan updated';
    });
  }
  if (!isStop) return 'ignored: nothing to show';

  const event = journalEvent(input, now);
  try {
    await client.callTool('board_patch_cards', { board, patches: [{ card: 'journal', ops: [{ op: 'append', path: 'events', values: [event], keep: JOURNAL_KEEP }] }] });
  } catch (error) {
    if (!isMissing(error)) throw error;
    const reply = await client.callTool('board_put_cards', { board, cards: [{ id: 'journal', title: 'Journal', span: 12, source: SOURCE, content: { type: 'timeline', events: [event] } }] });
    await titled(client, board, input, reply);
  }
  return 'journal updated';
}

/** @param {string} p */
const slash = (p) => p.replaceAll('\\', '/');

/**
 * The settings.json block the user adds to Claude Code (never written by this command).
 * prefix: the words that start the CLI ([node, cli], or [npx, "--yes", release URL] when the CLI
 * runs from npm's npx cache, which npm may clear); node and cli build [node, cli] when it is absent.
 * "async": true lets Claude go on without waiting for the hook (its timeout is then not enforced,
 * the CLI bounds itself to HOOK_TIMEOUT_MS).
 * @param {{ node: string, cli: string, prefix?: string[], board?: string }} options
 */
export function hookSettings({ node, cli, prefix = [node, cli], board = DEFAULT_BOARD }) {
  const command = `${prefix.map((word) => `"${slash(word)}"`).join(' ')} claude-hook --board ${board}`;
  const hook = { type: 'command', command, async: true, timeout: 10 };
  return { hooks: { PostToolUse: [{ matcher: PLAN_TOOLS.join('|'), hooks: [hook] }], Stop: [{ hooks: [hook] }], SubagentStop: [{ hooks: [hook] }] } };
}

/**
 * What is outdated in a Claude Code settings object's claude-hook entries: [] when they are current,
 * undefined when it runs no claude-hook at all. Older versions ran synchronously (Claude waited
 * for 4 or 5 HTTP requests on every turn) and only for TodoWrite.
 * @param {unknown} settings
 * @returns {string[] | undefined}
 */
export function hookConfigIssues(settings) {
  const hooks = obj(obj(settings)?.hooks);
  if (!hooks) return undefined;
  let found = false;
  /** @type {Set<string>} */
  const issues = new Set();
  /** @type {Set<string>} */
  const covered = new Set();
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      const handlers = Array.isArray(group?.hooks) ? group.hooks : [];
      for (const h of handlers) {
        if (typeof h?.command !== 'string' || !/\bclaude-hook\b/.test(h.command)) continue;
        found = true;
        if (h.async !== true) issues.add('runs synchronously (Claude waits for it)');
        if (event === 'PostToolUse') {
          /** @type {string} */
          const matcher = typeof group.matcher === 'string' ? group.matcher : '';
          for (const tool of PLAN_TOOLS) if (matcher === '' || matcher === '*' || matcher.split(/[|,]/).map((m) => m.trim()).includes(tool)) covered.add(tool);
        }
      }
    }
  }
  if (!found) return undefined;
  const missing = PLAN_TOOLS.filter((t) => !covered.has(t));
  if (missing.length) issues.add(`does not cover ${missing.join(', ')}`);
  return [...issues];
}
