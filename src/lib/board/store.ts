import 'server-only';

/**
 * Local, file-backed board store (facade).
 *
 * Each board is one JSON file in BOARD_DATA_DIR (default ./data/boards), so the data never leaves
 * the machine and can be read, diffed or edited by hand: a hand edit is picked up by the watcher
 * and pushed live like any other change. Writes are serialized per board and atomic.
 *
 * The implementation lives in ./store/: io (shared state, files), watch (cache, watcher,
 * subscriptions), mutate (the single write path) and ops (public reads and writes). Importers keep
 * using this module; the shared state sits on globalThis so every module sees the same one.
 */

export type { BoardPatch } from './diff';
export type { ArrayOpT, CardPatch, CardPatchOp } from './card-patch';
export type { HistoryEntry } from './history';
export { BoardError, DATA_DIR, VersionConflictError } from './store/io';
export { listenerCount, subscribe, subscribeAll, subscribeList } from './store/watch';
export { CardConflictError, changesOf, OwnerError, type WriteChanges, type WriteOptions } from './store/mutate';
export {
  AGENT_STATES,
  AGENTS_CARDS,
  AGENTS_JOURNAL_KEEP,
  AGENTS_SECTION,
  AnswerError,
  answerPrompt,
  applyBoard,
  boardHistory,
  clearBoard,
  configureBoard,
  deleteBoard,
  disposeStore,
  getBoard,
  listBoards,
  moveCards,
  patchCard,
  patchCards,
  prunedCards,
  putCards,
  removeCards,
  reportAgent,
  restoreBoard,
  type AgentReport,
  type AgentState,
  type ApplyInput,
  type BoardConfig,
  type DeleteOptions,
} from './store/ops';
