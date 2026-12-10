import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshStore } from '@/test/fresh-store';

let ctx: Awaited<ReturnType<typeof freshStore>>;
beforeEach(async () => {
  ctx = await freshStore();
  await ctx.store.applyBoard('b', {
    title: 'Export',
    cards: [
      { id: 'a', title: 'Alerte', content: { type: 'alert', status: 'error', message: 'Disque <plein>' } },
      { id: 'c', title: 'Courbe', content: { type: 'chart', kind: 'line', x: 'd', series: [{ key: 'v' }], data: [{ d: 'lun', v: 1 }, { d: 'mar', v: 3 }] } },
    ],
  });
});
afterEach(async () => {
  await ctx.cleanup();
});

async function exportBoard(query: string) {
  const { GET } = await import('./[id]/export/route');
  return GET(new Request('http://127.0.0.1:3333/api/boards/b/export' + query), { params: Promise.resolve({ id: 'b' }) });
}

describe('GET /api/boards/[id]/export?format=html', () => {
  it('downloads one self-contained page with the Astryx theme, SVG charts and no script', async () => {
    const response = await exportBoard('?format=html');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="b.html"');
    const html = await response.text();
    expect(html).toContain('--spacing-4');
    expect(html).toContain('Disque &lt;plein&gt;');
    expect(html).toContain('<svg class="chart"');
    expect(html).toContain('version 1');
    expect(html).not.toMatch(/<script/i);
  });

  it('exports one card with card=', async () => {
    const response = await exportBoard('?format=html&card=c');
    expect(response.headers.get('content-disposition')).toContain('b-c.html');
    const html = await response.text();
    expect(html).toContain('card-c');
    expect(html).not.toContain('card-a');
  });
});
