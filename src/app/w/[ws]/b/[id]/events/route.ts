import { workspaceBoardEvents } from '@/lib/workspaces/pages';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ ws: string; id: string }> }) {
  const { ws, id } = await params;
  return workspaceBoardEvents(request, ws, id);
}
