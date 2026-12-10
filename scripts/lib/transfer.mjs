/**
 * board export (GET /api/boards/<id>/export) and board import-csv (rows into a table or chart
 * card through board_patch_cards, so the server validates them like any write).
 */
import { readCsv } from './csv.mjs';
import { errorCause, errorCode, errorMessage } from './errors.mjs';

/** @typedef {(url: string, init: RequestInit) => Promise<Response>} FetchLike */

export const EXPORT_FORMATS = ['md', 'csv', 'html'];
/** The server takes at most this many values per op. */
const OP_VALUES = 2000;

/**
 * @param {string} base
 * @param {string} id
 * @param {{ format?: string, card?: string }} [options]
 */
export function exportUrl(base, id, { format = 'md', card } = {}) {
  const query = new URLSearchParams({ format });
  if (card) query.set('card', card);
  return `${base}/api/boards/${encodeURIComponent(id)}/export?${query}`;
}

/**
 * Downloads an export; an HTTP error carries the server's message when it sent one.
 * @param {{ url: string, fetch: FetchLike, timeoutMs?: number }} options
 * @returns {Promise<Buffer>}
 */
export async function fetchExport({ url, fetch, timeoutMs = 30_000 }) {
  let response;
  try {
    response = await fetch(url, { method: 'GET', headers: { accept: '*/*' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw Object.assign(new Error(`Cannot reach the board server (${errorCode(errorCause(error)) ?? errorMessage(error)}). Is it running?`), { unreachable: true });
  }
  const body = Buffer.from(await response.arrayBuffer());
  if (!response.ok) {
    let detail = body.toString('utf8').slice(0, 300);
    try {
      const parsed = JSON.parse(detail);
      detail = parsed.error ?? parsed.message ?? detail;
    } catch {
      // Plain text is shown as is.
    }
    throw new Error(`Export failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
  }
  return body;
}

/**
 * The content array a card type takes CSV rows into.
 * @param {string} type
 */
export function rowsPath(type) {
  if (type === 'table') return 'rows';
  if (type === 'chart') return 'data';
  return undefined;
}

/**
 * The patch that puts CSV rows on a card: the whole array replaced, or, with a key, each row
 * upserted (an existing row with the same key value is replaced, a new one appended).
 */
/**
 * @param {{ card: string, text: string, type: string, key?: string, delimiter?: string, decimal?: '.' | ',' }} options
 * @returns {{ patch: { card: string, content?: Record<string, unknown>, ops?: { op: string, path: string, key: string, values: Record<string, unknown>[] }[] }, count: number }}
 */
export function importPatch({ card, text, type, key, delimiter, decimal }) {
  const field = rowsPath(type);
  if (!field) throw new Error(`Card "${card}" is a ${type} card; import-csv fills a table or a chart card.`);
  const { columns, rows } = readCsv(text, { delimiter, decimal });
  if (key !== undefined && !columns.includes(key)) throw new Error(`--key "${key}" is not a column of the file (columns: ${columns.join(', ')}).`);
  if (key === undefined) return { patch: { card, content: { [field]: rows } }, count: rows.length };
  const ops = [];
  for (let i = 0; i < rows.length; i += OP_VALUES) ops.push({ op: 'upsert', path: field, key, values: rows.slice(i, i + OP_VALUES) });
  return { patch: { card, ops }, count: rows.length };
}
