/**
 * board mcp-bridge: a stdio MCP server that relays every message to the board's Streamable HTTP
 * endpoint, for clients that only start local commands (Claude Desktop's config file). One
 * JSON-RPC message per line on stdin; replies, whether the server answers in JSON or as an SSE
 * stream, go to stdout one per line as they arrive. Nothing else is ever written to stdout.
 */
import { createInterface } from 'node:readline';
import { errorCause, errorCode, errorMessage, isObject } from './errors.mjs';

/** @typedef {(url: string, init: RequestInit) => Promise<Response>} FetchLike */

const UNREACHABLE = -32000;

/**
 * A message field (id, method, result...): undefined when the message is not an object.
 * @param {unknown} message
 * @param {string} name
 */
const field = (message, name) => (isObject(message) ? message[name] : undefined);

/**
 * Splits an SSE stream into the JSON messages of its events, as chunks arrive.
 * @param {(message: unknown) => void} onMessage
 */
export function sseSplitter(onMessage) {
  let buffer = '';
  /** @param {string} block */
  const flush = (block) => {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) return;
    try {
      onMessage(JSON.parse(data));
    } catch {
      // An event that is not JSON (a comment, a keep-alive) carries no message.
    }
  };
  return {
    /** @param {string} text */
    push(text) {
      buffer += text;
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) flush(block);
    },
    end() {
      if (buffer) flush(buffer);
      buffer = '';
    },
  };
}

/**
 * Creates the relay. send(line) handles one line from the client; close() waits for pending
 * requests, then ends the HTTP session. Messages wait for the initialize exchange, whose answer
 * carries the session id and protocol version every later request needs.
 */
/**
 * @param {{ url: string, fetch?: FetchLike, write: (text: string) => unknown, log?: (text: string) => unknown, timeoutMs?: number }} options
 */
export function createBridge({ url, fetch = globalThis.fetch, write, log = () => {}, timeoutMs = 330_000 }) {
  /** @type {string | undefined} */
  let session;
  /** @type {string | undefined} */
  let protocol;
  /** @type {Promise<unknown>} */
  let initializing = Promise.resolve();
  /** @type {Set<Promise<unknown>>} */
  const pending = new Set();
  /** @param {unknown} message */
  const emit = (message) => write(`${JSON.stringify(message)}\n`);
  /**
   * @param {unknown} id
   * @param {string} message
   */
  const fail = (id, message) => {
    if (id !== undefined && id !== null) emit({ jsonrpc: '2.0', id, error: { code: UNREACHABLE, message } });
  };

  /** @param {unknown} message one parsed JSON-RPC message (or batch), relayed as is */
  async function forward(message) {
    /** @type {Record<string, string>} */
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (session) headers['mcp-session-id'] = session;
    if (protocol) headers['mcp-protocol-version'] = protocol;
    let response;
    try {
      response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(message), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      log(`board server unreachable: ${errorCode(errorCause(error)) ?? errorMessage(error)}`);
      return fail(field(message, 'id'), `Cannot reach the board server at ${url}. Is it running?`);
    }
    session = response.headers.get('mcp-session-id') ?? session;
    const type = response.headers.get('content-type') ?? '';
    /** @param {unknown} reply */
    const onMessage = (reply) => {
      if (field(message, 'method') === 'initialize' && field(reply, 'id') === field(message, 'id')) {
        const version = field(field(reply, 'result'), 'protocolVersion');
        if (typeof version === 'string' && version) protocol = version;
      }
      emit(reply);
    };
    if (type.includes('text/event-stream') && response.body) {
      const splitter = sseSplitter(onMessage);
      const decoder = new TextDecoder();
      for await (const chunk of response.body) splitter.push(decoder.decode(chunk, { stream: true }));
      splitter.end();
      return undefined;
    }
    const text = await response.text();
    if (!text.trim()) {
      if (!response.ok) fail(field(message, 'id'), `The board server answered HTTP ${response.status}.`);
      return undefined;
    }
    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return fail(field(message, 'id'), `The board server answered HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    for (const reply of Array.isArray(parsed) ? parsed : [parsed]) onMessage(reply);
    return undefined;
  }

  return {
    /**
     * @param {string} line
     * @returns {Promise<unknown>}
     */
    send(line) {
      if (!line.trim()) return Promise.resolve();
      /** @type {unknown} */
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        emit({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return Promise.resolve();
      }
      const run = initializing.then(() => forward(message));
      if (field(message, 'method') === 'initialize') initializing = run.catch(() => {});
      const task = run.catch((error) => fail(field(message, 'id'), `Relay error: ${errorMessage(error)}`));
      pending.add(task);
      void task.finally(() => pending.delete(task));
      return task;
    },
    async close() {
      await Promise.allSettled(pending);
      if (!session) return;
      // Ends the server-side session; the server forgets it on its own if this fails.
      await fetch(url, { method: 'DELETE', headers: { 'mcp-session-id': session, ...(protocol && { 'mcp-protocol-version': protocol }) }, signal: AbortSignal.timeout(3000) }).catch(() => {});
    },
  };
}

/**
 * Wires the relay to the process streams.
 * @param {{ url: string, fetch?: FetchLike, input?: NodeJS.ReadableStream, write?: (text: string) => unknown, log?: (text: string) => unknown }} options
 */
export async function runBridge({ url, fetch, input = process.stdin, write = (text) => process.stdout.write(text), log = (text) => process.stderr.write(`[board mcp-bridge] ${text}\n`) }) {
  const bridge = createBridge({ url, fetch, write, log });
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) void bridge.send(line);
  await bridge.close();
}
