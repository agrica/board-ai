import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  type ClientCapabilities,
  type InputRequiredResult,
  type McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server';
import * as z from 'zod';
import { currentWorkspace } from '@/lib/board/workspace';

/**
 * Confirmation of destructive calls through multi-round-trip elicitation (MCP 2026-07-28): the tool
 * returns input_required with a yes/no form and a signed requestState; the client asks the user and
 * calls again with the answer. Clients that do not declare elicitation never see this: the call runs
 * as before, guarded by the model's own judgment and the tool descriptions.
 *
 * requestState comes back through the client, so it is HMAC-signed (key generated per process, kept
 * across dev hot reloads), expires after ten minutes, and names the tool, the workspace, the board, the exact
 * arguments and the board version the user saw: a confirmation cannot be replayed on another call,
 * and a board that changed in between is asked about again.
 */

export interface ConfirmState {
  tool: string;
  /** Workspace of the endpoint that asked ('' for the default one): the key is shared by every /api/mcp endpoint. */
  workspace: string;
  board: string;
  version: number;
  args: string;
}

const KEY = Symbol.for('board-ai.confirm-key');
const g = globalThis as typeof globalThis & { [KEY]?: Uint8Array };
const codec = createRequestStateCodec<ConfirmState>({
  key: (g[KEY] ??= randomBytes(32)),
  ttlSeconds: 600,
  bind: (ctx) => ctx.mcpReq.method,
});

/** The ServerOptions.requestState.verify hook: rejects state this process did not mint. */
export const verifyRequestState = (state: string, ctx: ServerContext) => codec.verify(state, ctx);

const Confirm = z.object({ confirm: z.boolean().describe('Yes to go ahead.') });

/** Key-order independent digest of the call's arguments. */
export function digest(value: unknown): string {
  const canonical = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canonical)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, x]) => [k, canonical(x)]),
          )
        : v;
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('base64url');
}

/** Whether the client of this request can show a form: elicitation declared, form mode included. */
export function canElicit(server: McpServer, ctx: ServerContext): boolean {
  const fromEnvelope = (ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
  const elicitation = (fromEnvelope ?? server.server.getClientCapabilities())?.elicitation as { form?: unknown; url?: unknown } | undefined;
  if (!elicitation) return false;
  // An empty object means form mode (the original elicitation); a client declaring only url mode cannot show a form.
  return elicitation.form !== undefined || elicitation.url === undefined;
}

export type Confirmation =
  /** No elicitation support: run as before. */
  | { status: 'skip' }
  /** The user said yes for this board version: write with expectedVersion = version. */
  | { status: 'confirmed'; version: number }
  | { status: 'declined' }
  | { status: 'ask'; result: InputRequiredResult };

export interface ConfirmRequest {
  tool: string;
  board: string;
  /** Current version of the board, bound into the state. */
  version: number;
  args: unknown;
  /** The question shown to the user. */
  message: string;
}

const workspaceName = () => currentWorkspace()?.name ?? '';

async function ask(request: ConfirmRequest, ctx: ServerContext, message = request.message): Promise<Confirmation> {
  const state: ConfirmState = { tool: request.tool, workspace: workspaceName(), board: request.board, version: request.version, args: digest(request.args) };
  return {
    status: 'ask',
    result: inputRequired({
      inputRequests: { confirm: inputRequired.elicit({ message, requestedSchema: Confirm }) },
      requestState: await codec.mint(state, ctx),
    }),
  };
}

/** Asks for (or reads back) the user's confirmation of a destructive call. */
export async function confirmDestructive(server: McpServer, ctx: ServerContext, request: ConfirmRequest): Promise<Confirmation> {
  if (!canElicit(server, ctx)) return { status: 'skip' };
  // Already verified by verifyRequestState before the handler runs; undefined on the first round.
  const state = ctx.mcpReq.requestState<ConfirmState>();
  if (!state || typeof state !== 'object') return ask(request, ctx);
  // A confirmation given on another workspace's endpoint names another board, even with the same id.
  if (state.tool !== request.tool || state.workspace !== workspaceName() || state.board !== request.board || state.args !== digest(request.args)) return ask(request, ctx);
  if (state.version !== request.version) {
    return ask(request, ctx, 'The board "' + request.board + '" changed while you were asked. ' + request.message);
  }
  const answer = acceptedContent(ctx.mcpReq.inputResponses, 'confirm', Confirm);
  return answer?.confirm === true ? { status: 'confirmed', version: state.version } : { status: 'declined' };
}
