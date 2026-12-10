/**
 * board claude-hook: turns Claude Code hook events into a session board.
 *   PostToolUse of TodoWrite  -> kanban "plan" and progress "plan-avancement"
 *   Stop / SubagentStop       -> one event appended to the timeline "journal"
 * It reads the hook JSON on stdin and must never get in Claude's way: the caller exits 0 whatever
 * happens and gives up after 3 s. The parser accepts missing or unexpected fields.
 */

export const DEFAULT_BOARD = 'session';
export const HOOK_TIMEOUT_MS = 3000;
const JOURNAL_KEEP = 200;
const SOURCE = 'Claude Code (hook)';
const COLUMNS = [
  { id: 'a-faire', label: 'À faire' },
  { id: 'en-cours', label: 'En cours', status: 'info' },
  { id: 'fait', label: 'Fait', status: 'ok' },
];
const COLUMN_OF = { pending: 'a-faire', in_progress: 'en-cours', completed: 'fait' };

const text = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);

/** Card ids listed by a board_get summary (its text is a headline, then the board as JSON). */
export function cardIds(summary) {
  try {
    const board = JSON.parse(summary.split('\n').slice(1).join('\n'));
    return Array.isArray(board?.cards) ? board.cards.map((c) => c.id) : [];
  } catch {
    return [];
  }
}

/** The parts of a hook payload this command uses, or null when it is not JSON at all. */
export function parseHookInput(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const todos = Array.isArray(data.tool_input?.todos) ? data.tool_input.todos.filter((t) => t && typeof t === 'object') : undefined;
  return {
    event: typeof data.hook_event_name === 'string' ? data.hook_event_name : undefined,
    tool: typeof data.tool_name === 'string' ? data.tool_name : undefined,
    todos,
    cwd: typeof data.cwd === 'string' ? data.cwd : undefined,
    message: text(data.last_assistant_message, 300),
  };
}

/** The kanban of the plan and its progress bar. */
export function planCards(todos) {
  const items = todos.slice(0, 200).map((t) => {
    const column = COLUMN_OF[t.status] ?? 'a-faire';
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

export function journalEvent(input, now) {
  const sub = input.event === 'SubagentStop';
  return { time: now.toISOString(), label: sub ? 'Sous-agent terminé' : 'Réponse terminée', status: 'ok', ...(input.message && { description: input.message }) };
}

/** Applies one hook event to the board. Returns what it did, for tests and --verbose runs. */
export async function claudeHook({ raw, board = DEFAULT_BOARD, client, now = new Date() }) {
  const input = parseHookInput(raw);
  if (!input) return 'ignored: not JSON';
  const isPlan = input.tool === 'TodoWrite' && input.todos !== undefined;
  const isStop = input.event === 'Stop' || input.event === 'SubagentStop';
  if (!isPlan && !isStop) return 'ignored: nothing to show';

  const { text: summary } = await client.callTool('board_get', { board });
  if (summary.includes('(version 0)')) {
    const project = input.cwd ? input.cwd.split(/[\\/]/).filter(Boolean).pop() : undefined;
    await client.callTool('board_configure', { board, title: (project ? `Session Claude Code · ${project}` : 'Session Claude Code').slice(0, 120) });
  }
  if (isPlan) {
    await client.callTool('board_put_cards', { board, cards: planCards(input.todos) });
    return 'plan updated';
  }
  const event = journalEvent(input, now);
  const hasJournal = cardIds(summary).includes('journal');
  if (hasJournal) {
    await client.callTool('board_patch_cards', { board, patches: [{ card: 'journal', ops: [{ op: 'append', path: 'events', values: [event], keep: JOURNAL_KEEP }] }] });
  } else {
    await client.callTool('board_put_cards', { board, cards: [{ id: 'journal', title: 'Journal', span: 12, source: SOURCE, content: { type: 'timeline', events: [event] } }] });
  }
  return 'journal updated';
}

/** The settings.json block the user adds to Claude Code (never written by this command). */
const slash = (p) => p.replaceAll('\\', '/');

/**
 * prefix: the words that start the CLI ([node, cli], or [npx, "--yes", release URL] when the CLI
 * runs from npm's npx cache, which npm may clear); node and cli build [node, cli] when it is absent.
 */
export function hookSettings({ node, cli, prefix = [node, cli], board = DEFAULT_BOARD }) {
  const command = `${prefix.map((word) => `"${slash(word)}"`).join(' ')} claude-hook --board ${board}`;
  const hook = { type: 'command', command, timeout: 5 };
  return { hooks: { PostToolUse: [{ matcher: 'TodoWrite', hooks: [hook] }], Stop: [{ hooks: [hook] }], SubagentStop: [{ hooks: [hook] }] } };
}
