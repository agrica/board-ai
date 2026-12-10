import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RELEASE_URL } from '../../../scripts/lib/invocation.mjs';
import { mkdir, readdir, utimes } from 'node:fs/promises';
import path from 'node:path';
import { applyTaskTool, hookConfigIssues, hookSettings, parseHookInput, planCards, withLock } from '../../../scripts/lib/claude-hook.mjs';
import { cliHarness } from './harness';

let h: Awaited<ReturnType<typeof cliHarness>>;
beforeEach(async () => {
  h = await cliHarness();
});
afterEach(async () => {
  await h.ctx.cleanup();
});

const NOW = () => new Date('2026-12-10T10:00:00Z');
const todo = (todos: unknown[]) => JSON.stringify({ session_id: 's', cwd: '/home/me/projects/board-ai', hook_event_name: 'PostToolUse', tool_name: 'TodoWrite', tool_input: { todos }, tool_response: {} });
const stateDir = () => path.join(h.work, 'hook-state');
/** The real route, counting the HTTP requests each run makes. */
let posts: string[] = [];
const counting = async (url: string, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  posts.push(body.method === 'tools/call' ? body.params.name : body.method);
  return h.fetchRoute(url, init);
};
const hook = (stdin: string, extra: string[] = []) => {
  posts = [];
  return h.run(['claude-hook', ...extra], { stdin: async () => stdin, now: NOW, fetch: counting as never, hookStateDir: stateDir() });
};
const task = (tool: string, toolInput: unknown, toolResponse: unknown, session = 's') =>
  JSON.stringify({ session_id: session, cwd: '/home/me/projects/board-ai', hook_event_name: 'PostToolUse', tool_name: tool, tool_input: toolInput, tool_response: toolResponse });
const planOf = async () => {
  const board = await h.ctx.store.getBoard('session');
  const plan = board?.cards.find((c) => c.id === 'plan')?.content as { items: { label: string; column: string; description?: string }[] };
  const progress = board?.cards.find((c) => c.id === 'plan-avancement')?.content as { items: { value: number; max: number; valueLabel: string }[] };
  return { items: plan.items, progress: progress.items[0] };
};

const down = async () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
describe('claude-hook', () => {
  it('turns TodoWrite into the plan kanban and its progress', async () => {
    const todos = [
      { content: 'Lire le code', status: 'completed', activeForm: 'Lecture du code' },
      { content: 'Écrire les tests', status: 'in_progress', activeForm: 'Écriture des tests' },
      { content: 'Publier', status: 'pending' },
      { status: 'weird' },
    ];
    expect(await hook(todo(todos))).toBe(0);
    // A new board: one write, then its title.
    expect(posts).toEqual(['board_put_cards', 'board_configure']);
    const board = await h.ctx.store.getBoard('session');
    expect(board?.title).toBe('Session Claude Code · board-ai');
    expect(board?.cards.map((c) => c.id)).toEqual(['plan-avancement', 'plan']);
    expect(board?.cards[0]?.content).toMatchObject({ items: [{ value: 1, max: 4, valueLabel: '1 / 4', status: 'info' }] });
    expect(board?.cards[1]?.content).toMatchObject({
      items: [
        { label: 'Lire le code', column: 'fait' },
        { label: 'Écrire les tests', column: 'en-cours', description: 'Écriture des tests' },
        { label: 'Publier', column: 'a-faire' },
        { label: '(sans titre)', column: 'a-faire' },
      ],
    });
    expect(h.io.err).toBe('');
    // Afterwards: a single POST per event, no handshake and no read.
    expect(await hook(todo(todos.slice(0, 1)))).toBe(0);
    expect(posts).toEqual(['board_put_cards']);
    expect((await h.ctx.store.getBoard('session'))?.title).toBe('Session Claude Code · board-ai');
  });

  it('appends Stop and SubagentStop events to the journal', async () => {
    expect(await hook(JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: '  Fini.  ' }))).toBe(0);
    // No board yet: the append fails, the journal is created, then the board titled.
    expect(posts).toEqual(['board_patch_cards', 'board_put_cards', 'board_configure']);
    expect(await hook(JSON.stringify({ hook_event_name: 'SubagentStop' }), ['--verbose'])).toBe(0);
    expect(posts).toEqual(['board_patch_cards']);
    const board = await h.ctx.store.getBoard('session');
    expect(board?.title).toBe('Session Claude Code');
    expect(board?.cards[0]?.content).toEqual({
      type: 'timeline',
      events: [
        { time: '2026-12-10T10:00:00.000Z', label: 'Réponse terminée', status: 'ok', description: 'Fini.' },
        { time: '2026-12-10T10:00:00.000Z', label: 'Sous-agent terminé', status: 'ok' },
      ],
    });
    expect(h.io.err).toBe('board claude-hook: journal updated\n');

    // A board that exists without a journal (the plan came first): the card is added, no title change.
    await h.ctx.store.configureBoard('other', { title: 'Mine' });
    expect(await hook(JSON.stringify({ hook_event_name: 'Stop' }), ['--board', 'other'])).toBe(0);
    expect(posts).toEqual(['board_patch_cards', 'board_put_cards']);
    expect((await h.ctx.store.getBoard('other'))?.title).toBe('Mine');
  });

  it('maps the Task tools into the same plan, one POST per event', async () => {
    expect(await hook(task('TaskCreate', { subject: 'Lire', description: 'x', activeForm: 'Lecture' }, { task: { id: '1', subject: 'Lire' } }))).toBe(0);
    expect(posts).toEqual(['board_put_cards', 'board_configure']);
    expect(await hook(task('TaskCreate', { subject: 'Tester', description: 'y' }, { task: { id: '2', subject: 'Tester' } }))).toBe(0);
    expect(posts).toEqual(['board_put_cards']);
    expect(await hook(task('TaskUpdate', { taskId: '1', status: 'in_progress' }, { success: true }))).toBe(0);
    expect(await planOf()).toEqual({
      items: [
        { label: 'Lire', column: 'en-cours', description: 'Lecture' },
        { label: 'Tester', column: 'a-faire' },
      ],
      progress: expect.objectContaining({ value: 0, max: 2, valueLabel: '0 / 2' }),
    });
    expect(await hook(task('TaskUpdate', { taskId: '1', status: 'completed' }, {}))).toBe(0);
    expect(await hook(task('TaskUpdate', { taskId: '2', status: 'deleted' }, {}))).toBe(0);
    expect((await planOf()).progress).toMatchObject({ value: 1, max: 1, status: 'ok' });

    // TaskList is the whole list: it resyncs a hook that missed events.
    expect(await hook(task('TaskList', {}, { tasks: [{ id: '1', subject: 'Lire', status: 'completed', blockedBy: [] }, { id: '3', subject: 'Publier', status: 'pending', blockedBy: [] }] }))).toBe(0);
    expect((await planOf()).items.map((i) => i.label)).toEqual(['Lire', 'Publier']);
    expect(await hook(task('TaskGet', { taskId: '3' }, { task: { id: '3', subject: 'Publier', status: 'in_progress', description: '', blocks: [], blockedBy: [] } }))).toBe(0);
    expect((await planOf()).items[1]).toEqual({ label: 'Publier', column: 'en-cours' });

    // Another session keeps its own list; a call with nothing usable writes nothing.
    expect(await hook(task('TaskCreate', { subject: 'Autre' }, { task: { id: '1', subject: 'Autre' } }, 'other'))).toBe(0);
    expect((await planOf()).items.map((i) => i.label)).toEqual(['Autre']);
    expect(await hook(task('TaskGet', { taskId: '9' }, { task: null }), ['--verbose'])).toBe(0);
    expect(posts).toEqual([]);
    expect(h.io.err).toContain('ignored: nothing to show');
    expect((await readdir(stateDir())).toSorted()).toEqual(['session--other.json', 'session--s.json']);
  });

  it('keeps every task when several Task hooks run at once', async () => {
    const runs = ['a', 'b', 'c', 'd'].map((id) => h.run(['claude-hook'], { stdin: async () => task('TaskCreate', { subject: id }, { task: { id, subject: id } }), hookStateDir: stateDir() }));
    expect(await Promise.all(runs)).toEqual([0, 0, 0, 0]);
    expect((await planOf()).items.map((i) => i.label).toSorted()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('ignores other events and garbage, and always exits 0', async () => {
    expect(await hook('not json', ['--verbose'])).toBe(0);
    expect(await hook('null')).toBe(0);
    expect(await hook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash' }), ['--verbose'])).toBe(0);
    expect(h.io.err).toBe('board claude-hook: ignored: not JSON\nboard claude-hook: ignored: nothing to show\n');
    expect(await h.ctx.store.getBoard('session')).toBeNull();

    h.reset();
    expect(await h.run(['claude-hook'], { stdin: async () => todo([]), fetch: down as never })).toBe(0);
    expect(h.io.err).toContain('Cannot reach the board server');
    h.reset();
    expect(await h.run(['claude-hook'], { stdin: () => new Promise(() => {}), hookTimeoutMs: 20 })).toBe(0);
    expect(h.io.err).toBe('board claude-hook: gave up after 20 ms\n');
    expect(await h.run(['claude-hook', '--board', 'Bad Id'])).toBe(2);
  });

  it('prints the settings.json block for the user', async () => {
    expect(await h.run(['claude-hook', '--print-config', '--board', 'mine'], { node: 'C:\\node\\node.exe', cli: 'C:\\board-ai\\scripts\\board.mjs' })).toBe(0);
    const settings = JSON.parse(h.io.out);
    const command = '"C:/node/node.exe" "C:/board-ai/scripts/board.mjs" claude-hook --board mine';
    expect(settings.hooks.PostToolUse).toEqual([{ matcher: 'TodoWrite|TaskCreate|TaskUpdate|TaskList|TaskGet', hooks: [{ type: 'command', command, async: true, timeout: 10 }] }]);
    expect(hookConfigIssues(settings)).toEqual([]);
    expect(settings.hooks.Stop[0].hooks[0].command).toBe(command);
    expect(hookSettings({ node: '/n', cli: '/c' }).hooks.SubagentStop[0]?.hooks[0]?.command).toBe('"/n" "/c" claude-hook --board session');
  });

  it('prints an npx command when the CLI runs from the npx cache, which npm may clear', async () => {
    const cli = 'C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\0a1b\\node_modules\\board-ai\\board.mjs';
    expect(await h.run(['claude-hook', '--print-config'], { node: 'C:\\node\\node.exe', cli, npx: 'C:\\node\\npx' })).toBe(0);
    const command = `"C:/node/npx" "--yes" "${RELEASE_URL}" claude-hook --board session`;
    expect(JSON.parse(h.io.out).hooks.Stop[0].hooks[0].command).toBe(command);
  });
});

const entry = (extra: object) => ({ type: 'command', command: '"node" "board.mjs" claude-hook --board session', ...extra });
describe('hook helpers', () => {
  it('parses payloads tolerantly', () => {
    expect(parseHookInput('[1]')).toMatchObject({ event: undefined, todos: undefined });
    expect(parseHookInput(JSON.stringify({ tool_input: { todos: [null, { content: 'a' }] }, last_assistant_message: 42 }))).toMatchObject({ todos: [{ content: 'a' }], message: undefined });
    expect(planCards([{ content: 'a', status: 'completed' }])[0]?.content.items[0]).toMatchObject({ status: 'ok' });
    expect(planCards([])[0]?.content.items[0]).toMatchObject({ value: 0, max: 1, status: 'info' });
    // A status naming an Object.prototype member is no column either.
    expect(planCards([{ content: 'a', status: 'constructor' }])[1]?.content.items[0]).toMatchObject({ column: 'a-faire' });
    expect(parseHookInput(JSON.stringify({ tool_input: [1], tool_response: 'error text' }))).toMatchObject({ toolInput: {}, toolResponse: {} });
  });

  it('applies Task tool calls tolerantly', () => {
    const one = [{ id: '1', subject: 'a', status: 'pending' }];
    expect(applyTaskTool([], 'TaskCreate', { subject: 'x' }, {})).toEqual([{ id: '#1', subject: 'x', status: 'pending' }]);
    expect(applyTaskTool([], 'TaskCreate', {}, {})).toBeUndefined();
    expect(applyTaskTool(one, 'TaskUpdate', {}, {})).toBeUndefined();
    expect(applyTaskTool(one, 'TaskUpdate', { taskId: 7, status: 'weird', activeForm: 'Doing' }, {})).toEqual([...one, { id: '7', subject: 'Tâche 7', status: 'pending', activeForm: 'Doing' }]);
    expect(applyTaskTool(one, 'TaskList', {}, {})).toBeUndefined();
    expect(applyTaskTool(one, 'TaskList', {}, { tasks: [null, { subject: 'no id' }, { id: '2' }] })).toEqual([{ id: '2', subject: 'Tâche 2', status: 'pending' }]);
    expect(applyTaskTool(one, 'TaskGet', {}, { task: { id: '5', status: 'completed' } })).toEqual([...one, { id: '5', subject: 'Tâche 5', status: 'completed' }]);
    expect(applyTaskTool(one, 'Bash', {}, {})).toBeUndefined();
    // The input list is never changed in place.
    expect(one).toEqual([{ id: '1', subject: 'a', status: 'pending' }]);
  });

  it('flags an outdated settings entry', () => {
    expect(hookConfigIssues({ hooks: { PostToolUse: [{ matcher: 'TodoWrite', hooks: [entry({ timeout: 5 })] }], Stop: [{ hooks: [entry({ timeout: 5 })] }] } })).toEqual([
      'runs synchronously (Claude waits for it)',
      'does not cover TaskCreate, TaskUpdate, TaskList, TaskGet',
    ]);
    expect(hookConfigIssues({ hooks: { PostToolUse: [{ matcher: '*', hooks: [entry({ async: true })] }] } })).toEqual([]);
    expect(hookConfigIssues({ hooks: { Stop: [{ hooks: [entry({ async: true })] }] } })).toEqual(['does not cover TodoWrite, TaskCreate, TaskUpdate, TaskList, TaskGet']);
    expect(hookConfigIssues({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other' }, null] }], Bad: 'x' } })).toBeUndefined();
    expect(hookConfigIssues({})).toBeUndefined();
    expect(hookConfigIssues(null)).toBeUndefined();
  });

  it('breaks a stale lock and does not wait forever for a live one', async () => {
    const file = path.join(h.work, 'state.json');
    await mkdir(`${file}.lock`);
    const old = new Date(Date.now() - 60_000);
    await utimes(`${file}.lock`, old, old);
    expect(await withLock(file, async () => 'stale broken')).toBe('stale broken');
    await mkdir(`${file}.lock`);
    expect(await withLock(file, async () => 'ran anyway', { waitMs: 30 })).toBe('ran anyway');
  });
});
