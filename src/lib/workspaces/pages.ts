import 'server-only';
import { exportCss } from '@/lib/board/export-css';
import { toHtml } from '@/lib/board/export-html';
import { esc } from '@/lib/board/html-text';
import { Id } from '@/lib/board/schema';
import { getBoard, listBoards, subscribe } from '@/lib/board/store';
import { inWorkspace, type Workspace } from '@/lib/board/workspace';
import { sseResponse } from '@/lib/sse';
import { findWorkspace, listWorkspaces } from './config';

/**
 * Workspace pages, served by route handlers: /w/<ws> lists the workspace's boards and
 * /w/<ws>/b/<id> shows one board read-only, live (the HTML export markup with a small script that
 * reloads it on change, the same view as the LAN mirror). The interactive board UI (filters,
 * acknowledgements, prompt answers, presentation) stays on /b/<id> for the default workspace.
 */

const notFound = (message: string) => new Response(message, { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

const page = (html: string) => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });

/** proxy.ts stamps every request with a CSP nonce (x-nonce); the page's script must carry it. */
const nonceOf = (request: Request) => request.headers.get('x-nonce') ?? '';

function resolve(ws: string, id?: string): Workspace | Response {
  const workspace = findWorkspace(ws);
  if (!workspace) return notFound('Espace de travail inconnu.');
  if (id !== undefined && !Id.safeParse(id).success) return notFound('Tableau introuvable.');
  return workspace;
}

export async function workspaceBoardPage(request: Request, ws: string, id: string): Promise<Response> {
  const workspace = resolve(ws, id);
  if (workspace instanceof Response) return workspace;
  return inWorkspace(workspace, async () => {
    let board;
    try {
      board = await getBoard(id);
    } catch (error) {
      return new Response((error as Error).message, { status: 409, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    if (!board) return notFound('Tableau introuvable.');
    const html = toHtml(board, { css: exportCss(), live: { nonce: nonceOf(request), events: '/w/' + ws + '/b/' + id + '/events' } });
    return page(html.replace('Miroir en lecture seule', 'Espace « ' + esc(ws) + ' », lecture seule'));
  });
}

export async function workspaceBoardEvents(request: Request, ws: string, id: string): Promise<Response> {
  const workspace = resolve(ws, id);
  if (workspace instanceof Response) return workspace;
  // Subscribed inside the workspace, so the listener sits on that workspace's emitter.
  return inWorkspace(workspace, () =>
    sseResponse(request, (send) => subscribe(id, (board) => send('change', board?.version ?? 0)), { channel: 'w:' + ws + ':' + id }),
  );
}

/** /w/<ws>: the workspace's boards as links, plus the MCP endpoint to give Claude. */
export async function workspaceHome(ws: string): Promise<Response> {
  const workspace = resolve(ws);
  if (workspace instanceof Response) return workspace;
  const boards = await inWorkspace(workspace, () => listBoards());
  const items = boards.map((b) => '<li><a href="/w/' + esc(ws) + '/b/' + esc(b.id) + '">' + esc(b.title) + '</a> <small>' + esc(b.id) + ' · ' + b.cardCount + ' carte(s)</small></li>').join('');
  const html =
    '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + esc(ws) + ' · Board AI</title>' +
    '<style>' + exportCss() + '</style><style>body{font-family:var(--font-family-body);background:var(--color-background-body);color:var(--color-text-primary);margin:0}main{max-width:calc(var(--spacing-12)*20);margin:0 auto;padding:var(--spacing-6);display:flex;flex-direction:column;gap:var(--spacing-4)}ul{display:flex;flex-direction:column;gap:var(--spacing-2);padding:0;list-style:none}a{color:var(--color-accent)}small{color:var(--color-text-secondary)}code{font-family:var(--font-family-code)}</style></head>' +
    '<body data-astryx-theme="neutral"><main><p><a href="/">← Board AI</a></p><h1>Espace « ' + esc(ws) + ' »</h1>' +
    '<p>Serveur MCP de cet espace : <code>/api/mcp/' + esc(ws) + '</code></p>' +
    (items ? '<ul>' + items + '</ul>' : '<p><small>Aucun tableau dans cet espace.</small></p>') +
    '</main></body></html>';
  return page(html);
}

/** Names for the home page; [] when there is no workspaces.json. */
export const workspaceNames = () => listWorkspaces().map((w) => w.name);
