import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RELEASE_URL } from '../../../scripts/lib/invocation.mjs';
import { cardIds, hookSettings, parseHookInput, planCards } from '../../../scripts/lib/claude-hook.mjs';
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
const hook = (stdin: string, extra: string[] = []) => h.run(['claude-hook', ...extra], { stdin: async () => stdin, now: NOW });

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
  });

  it('appends Stop and SubagentStop events to the journal', async () => {
    expect(await hook(JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: '  Fini.  ' }))).toBe(0);
    expect(await hook(JSON.stringify({ hook_event_name: 'SubagentStop' }), ['--verbose'])).toBe(0);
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
    expect(settings.hooks.PostToolUse).toEqual([{ matcher: 'TodoWrite', hooks: [{ type: 'command', command, timeout: 5 }] }]);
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

describe('hook helpers', () => {
  it('parses payloads tolerantly', () => {
    expect(parseHookInput('[1]')).toMatchObject({ event: undefined, todos: undefined });
    expect(parseHookInput(JSON.stringify({ tool_input: { todos: [null, { content: 'a' }] }, last_assistant_message: 42 }))).toMatchObject({ todos: [{ content: 'a' }], message: undefined });
    expect(planCards([{ content: 'a', status: 'completed' }])[0]?.content.items[0]).toMatchObject({ status: 'ok' });
    expect(planCards([])[0]?.content.items[0]).toMatchObject({ value: 0, max: 1, status: 'info' });
    expect(cardIds('Board x\n{"cards":[{"id":"a"}]}')).toEqual(['a']);
    expect(cardIds('Board x\n{"nope":1}')).toEqual([]);
    expect(cardIds('Board x (version 0)')).toEqual([]);
  });
});
