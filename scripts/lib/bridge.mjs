/**
 * board mcp-bridge: a stdio MCP server that relays every message to the board's Streamable HTTP
 * endpoint, for clients that only start local commands (Claude Desktop's config file). One
 * JSON-RPC message per line on stdin; replies, whether the server answers in JSON or as an SSE
 * stream, go to stdout one per line as they arrive. Nothing else is ever written to stdout.
 */
import { createInterface } from 'node:readline';

const UNREACHABLE = -32000;

/** Splits an SSE stream into the JSON messages of its events, as chunks arrive. */
export function sseSplitter(onMessage) {
  let buffer = '';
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
 * @param {{ url: string, fetch?: (url: string, init: RequestInit) => Promise<Response>, write: (text: string) => unknown, log?: (text: string) => unknown, timeoutMs?: number }} options
 */
export function createBridge({ url, fetch = globalThis.fetch, write, log = () => {}, timeoutMs = 330_000 }) {
  let session;
  let protocol;
  let initializing = Promise.resolve();
  const pending = new Set();
  const emit = (message) => write(`${JSON.stringify(message)}\n`);
  const fail = (id, message) => {
    if (id !== undefined && id !== null) emit({ jsonrpc: '2.0', id, error: { code: UNREACHABLE, message } });
  };

  async function forward(message) {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (session) headers['mcp-session-id'] = session;
    if (protocol) headers['mcp-protocol-version'] = protocol;
    let response;
    try {
      response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(message), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      log(`board server unreachable: ${error.cause?.code ?? error.message}`);
      return fail(message.id, `Cannot reach the board server at ${url}. Is it running?`);
    }
    session = response.headers.get('mcp-session-id') ?? session;
    const type = response.headers.get('content-type') ?? '';
    const onMessage = (reply) => {
      if (message.method === 'initialize' && reply?.id === message.id && reply.result?.protocolVersion) protocol = reply.result.protocolVersion;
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
      if (!response.ok) fail(message.id, `The board server answered HTTP ${response.status}.`);
      return undefined;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return fail(message.id, `The board server answered HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    for (const reply of Array.isArray(parsed) ? parsed : [parsed]) onMessage(reply);
    return undefined;
  }

  return {
    send(line) {
      if (!line.trim()) return Promise.resolve();
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        emit({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return Promise.resolve();
      }
      const run = initializing.then(() => forward(message));
      if (message?.method === 'initialize') initializing = run.catch(() => {});
      const task = run.catch((error) => fail(message?.id, `Relay error: ${error.message}`));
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

/** Wires the relay to the process streams. */
export async function runBridge({ url, fetch, input = process.stdin, write = (text) => process.stdout.write(text), log = (text) => process.stderr.write(`[board mcp-bridge] ${text}\n`) }) {
  const bridge = createBridge({ url, fetch, write, log });
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) void bridge.send(line);
  await bridge.close();
}
