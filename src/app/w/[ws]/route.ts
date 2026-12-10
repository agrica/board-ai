import { workspaceHome } from '@/lib/workspaces/pages';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ ws: string }> }) {
  return workspaceHome((await params).ws);
}
