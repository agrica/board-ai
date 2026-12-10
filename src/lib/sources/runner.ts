import { watch as fsWatch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { DATA_DIR, getBoard, patchCards, VersionConflictError, type CardPatchOp } from '@/lib/board/store';
import type { BoardT, CardT } from '@/lib/board/schema';
import { loadSources, sourcesFile, type LoadedSources, type ResolvedFile, type SystemSourceT } from './config';
import { readFileSource } from './files';
import { createMetricReader, nodeSystem, SourceError, type SystemReader } from './system';
import { filePatch, metricPatch } from './writer';

/**
 * Feeds cards from local sources declared in sources.json: system metrics on a timer and files
 * on change. It only reads (node:os, fs.statfs, files inside declared roots) and writes through
 * the store; it never runs a command.
 */

export interface RunnerDeps {
  getBoard: (id: string) => Promise<BoardT | null>;
  patchCards: typeof patchCards;
  system: SystemReader;
  watch: (dir: string, listener: (event: string, filename: string | Buffer | null) => void) => FSWatcher;
  log: (message: string) => void;
  now: () => Date;
}

const defaults: RunnerDeps = {
  getBoard,
  patchCards,
  system: nodeSystem,
  watch: (dir, listener) => fsWatch(dir, listener),
  log: (message) => console.error(`[board] sources: ${message}`),
  now: () => new Date(),
};

/** Coalesces the bursts of events an editor or a test runner fires for one save. */
export const DEBOUNCE_MS = 250;
/** A watched folder that does not exist yet (a build output) is looked for again this often. */
export const RETRY_MS = 30_000;
const SUBTITLE_MAX = 200;
/** How many times a write is tried while the board keeps changing under it (agent writes). */
export const WRITE_TRIES = 5;
const ERROR_PREFIX = 'Source en erreur : ';

type Build = (card: CardT) => Omit<CardPatchOp, 'card'>;

interface Job {
  board: string;
  card: string;
  /** Last error reported, so a failure repeating every tick is logged and shown once. */
  error?: string;
  /** The card's own tone and subtitle before an error replaced them, put back on recovery if the card still shows that error. */
  saved?: { tone: CardT['tone'] | null; subtitle: string | null };
  running?: Promise<void>;
  again?: boolean;
  /** Reads the source and returns how to patch the card with it. */
  read: () => Promise<Build>;
}

export interface SourcesRunner {
  config: LoadedSources;
  /** Reads every source once now (tests, and the first values at start). */
  refresh(): Promise<void>;
  stop(): Promise<void>;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sameName = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

export function createRunner(config: LoadedSources, overrides: Partial<RunnerDeps> = {}): SourcesRunner {
  const deps = { ...defaults, ...overrides };
  const timers = new Set<NodeJS.Timeout>();
  const watchers = new Map<string, FSWatcher>();
  const jobs: Job[] = [];
  const queues = new Map<string, Promise<void>>();
  let stopped = false;

  /**
   * Runs the runner's read-then-write steps one board at a time. Sources of one board start
   * together (refresh, aligned timers): without this, each would guard its write with the same
   * board version and all but the first would hit a conflict.
   */
  function serial<T>(board: string, step: () => Promise<T>): Promise<T> {
    const result = (queues.get(board) ?? Promise.resolve()).then(step);
    const tail = result.then(
      () => {},
      () => {},
    );
    queues.set(board, tail);
    void tail.then(() => {
      if (queues.get(board) === tail) queues.delete(board);
    });
    return result;
  }

  const later = (fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timer.unref();
    timers.add(timer);
    return timer;
  };
  const cancel = (timer: NodeJS.Timeout | undefined) => {
    if (!timer) return;
    clearTimeout(timer);
    timers.delete(timer);
  };

  function write(job: Job, build: Build) {
    // The board version read here guards the write: a gauge patch is built from the card's items,
    // which an agent may change in between, so a version conflict is retried with a fresh read.
    // history: false because ticks every few seconds would push agent versions out of the history.
    return serial(job.board, async () => {
      for (let attempt = 1; ; attempt++) {
        const board = await deps.getBoard(job.board);
        if (!board) throw new SourceError(`board "${job.board}" does not exist`);
        const card = board.cards.find((c) => c.id === job.card);
        if (!card) throw new SourceError(`card "${job.card}" is not on board "${job.board}"`);
        // Only undo the runner's own marking: an agent may have rewritten the card meanwhile.
        const marked = card.tone === 'error' && (card.subtitle ?? '').startsWith(ERROR_PREFIX);
        const restore = job.saved && marked ? { tone: job.saved.tone, subtitle: job.saved.subtitle } : {};
        const patch: CardPatchOp = { ...restore, ...build(card), card: job.card };
        try {
          await deps.patchCards(job.board, [patch], { expectedVersion: board.version, history: false });
          return;
        } catch (error) {
          if (attempt < WRITE_TRIES && error instanceof VersionConflictError) continue;
          throw error;
        }
      }
    });
  }

  async function fail(job: Job, error: unknown) {
    const text = message(error);
    if (text === job.error) return;
    job.error = text;
    deps.log(`${job.board}/${job.card}: ${text}`);
    try {
      await serial(job.board, async () => {
        const card = (await deps.getBoard(job.board))?.cards.find((c) => c.id === job.card);
        if (!card) return; // nowhere to show it: the log line is all there is
        job.saved ??= { tone: card.tone ?? null, subtitle: card.subtitle ?? null };
        const subtitle = `${ERROR_PREFIX}${text}`;
        await deps.patchCards(job.board, [{ card: job.card, tone: 'error', subtitle: subtitle.length > SUBTITLE_MAX ? `${subtitle.slice(0, SUBTITLE_MAX - 1)}…` : subtitle }], { history: false });
      });
    } catch (second) {
      deps.log(`${job.board}/${job.card}: could not mark the card as failing: ${message(second)}`);
    }
  }

  async function runOnce(job: Job) {
    try {
      await write(job, await job.read());
      if (job.error !== undefined) deps.log(`${job.board}/${job.card}: recovered`);
      job.error = undefined;
      job.saved = undefined;
    } catch (error) {
      await fail(job, error);
    }
  }

  /** One run at a time per job; a trigger during a run (a file saved again) runs it once more after. */
  function run(job: Job): Promise<void> {
    if (stopped) return Promise.resolve();
    if (job.running) {
      job.again = true;
      return job.running;
    }
    job.running = (async () => {
      for (;;) {
        job.again = false;
        await runOnce(job);
        // Both can change while runOnce awaits.
        if (!job.again || stopped) break;
      }
      job.running = undefined;
    })();
    return job.running;
  }

  function addSystem(source: SystemSourceT) {
    const read = createMetricReader(source, deps.system);
    const job: Job = {
      board: source.board,
      card: source.card,
      read: async () => {
        const reading = await read();
        const at = deps.now().toISOString();
        return (card) => metricPatch(card, reading, source, at);
      },
    };
    jobs.push(job);
    const tick = () => {
      void run(job).finally(() => {
        if (!stopped) later(tick, source.every * 1000);
      });
    };
    later(tick, source.every * 1000);
  }

  function addFile(source: ResolvedFile): Job {
    const job: Job = {
      board: source.board,
      card: source.card,
      read: async () => {
        const reading = await readFileSource(source);
        return (card) => filePatch(card, reading, source);
      },
    };
    jobs.push(job);
    return job;
  }

  /** One watcher per folder: watching the folder, not the file, survives editors that save by rename. */
  function watchFolder(dir: string, entries: { source: ResolvedFile; job: Job }[]) {
    if (stopped) return;
    const pending = new Map<Job, NodeJS.Timeout>();
    const trigger = (job: Job) => {
      cancel(pending.get(job));
      pending.set(
        job,
        later(() => {
          pending.delete(job);
          void run(job);
        }, DEBOUNCE_MS),
      );
    };
    try {
      const watcher = deps.watch(dir, (_event, filename) => {
        const name = filename?.toString();
        for (const entry of entries) if (!name || sameName(name, path.basename(entry.source.path))) trigger(entry.job);
      });
      watcher.on('error', (error) => {
        deps.log(`stopped watching ${entries[0]!.source.display}'s folder: ${error.message}`);
        watcher.close();
        watchers.delete(dir);
        later(() => watchFolder(dir, entries), RETRY_MS);
      });
      watcher.unref();
      watchers.set(dir, watcher);
    } catch (error) {
      // The folder may simply not exist yet: the read error is on the card, and the folder is looked for again.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') deps.log(`cannot watch ${entries[0]!.source.display}'s folder: ${message(error)}`);
      later(() => {
        watchFolder(dir, entries);
        if (watchers.has(dir)) for (const entry of entries) void run(entry.job);
      }, RETRY_MS);
    }
  }

  for (const rejected of config.rejected) deps.log(`ignored ${rejected}`);
  for (const source of config.system) addSystem(source);
  const byFolder = new Map<string, { source: ResolvedFile; job: Job }[]>();
  for (const source of config.files) {
    const dir = path.dirname(source.path);
    byFolder.set(dir, [...(byFolder.get(dir) ?? []), { source, job: addFile(source) }]);
  }
  for (const [dir, entries] of byFolder) watchFolder(dir, entries);

  return {
    config,
    refresh: async () => {
      await Promise.all(jobs.map(run));
    },
    stop: async () => {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      await Promise.allSettled(jobs.map((j) => j.running));
    },
  };
}

/**
 * Loads sources.json and starts the runner. Null when the file does not exist, or when it is
 * invalid (logged): a broken config must not take the board down with it.
 */
export async function startSources(options: { file?: string; deps?: Partial<RunnerDeps> } = {}): Promise<SourcesRunner | null> {
  const log = options.deps?.log ?? defaults.log;
  const file = options.file ?? sourcesFile();
  let config: LoadedSources | null;
  try {
    config = await loadSources(file, DATA_DIR);
  } catch (error) {
    log(`not started: ${message(error)}`);
    return null;
  }
  if (!config) return null;
  const runner = createRunner(config, options.deps);
  log(`started: ${config.system.length} system and ${config.files.length} file source(s) from ${path.basename(file)}`);
  // First values right away rather than one interval later; failures land on the cards.
  void runner.refresh();
  return runner;
}

// One runner per process, kept across dev hot reloads like the store.
const KEY = Symbol.for('board-ai.sources');
const g = globalThis as typeof globalThis & { [KEY]?: Promise<SourcesRunner | null> };

/** Starts the runner the first time it is called in this process; later calls return the same one. */
export function ensureSourcesStarted(options?: Parameters<typeof startSources>[0]): Promise<SourcesRunner | null> {
  g[KEY] ??= startSources(options);
  return g[KEY];
}

/** Stops the process-wide runner (tests, clean shutdown); the next ensureSourcesStarted starts afresh. */
export async function stopSources(): Promise<void> {
  const runner = await g[KEY];
  g[KEY] = undefined;
  await runner?.stop();
}
