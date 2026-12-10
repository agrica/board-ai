// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import { ExportMenu, exportUrl } from './export-menu';

afterEach(cleanup);

const cards = [
  { id: 't', title: 'Tableau', updatedAt: '', content: { type: 'table', columns: [{ key: 'a', header: 'A' }], rows: [] } },
  { id: 'm', title: 'Texte', updatedAt: '', content: { type: 'markdown', markdown: 'x' } },
] as CardT[];

describe('exportUrl', () => {
  it('builds the export route address', () => {
    expect(exportUrl('b', 'html')).toBe('/api/boards/b/export?format=html');
    expect(exportUrl('b', 'csv', 't')).toBe('/api/boards/b/export?format=csv&card=t');
  });
});

describe('ExportMenu', () => {
  it('offers Markdown, HTML and CSV of the cards that hold records', async () => {
    const download = vi.fn<(url: string) => void>();
    render(<ExportMenu board="b" cards={cards} download={download} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Exporter/ }));
    });
    expect(screen.queryByText('Texte')).toBeNull();
    fireEvent.click(await screen.findByText('Page HTML (.html)'));
    expect(download).toHaveBeenLastCalledWith('/api/boards/b/export?format=html');
  });

  it('downloads the chosen card as CSV', async () => {
    const download = vi.fn<(url: string) => void>();
    render(<ExportMenu board="b" cards={cards} download={download} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Exporter/ }));
    });
    fireEvent.click(await screen.findByText('Tableau'));
    expect(download).toHaveBeenLastCalledWith('/api/boards/b/export?format=csv&card=t');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Exporter/ }));
    });
    fireEvent.click(await screen.findByText('Markdown (.md)'));
    expect(download).toHaveBeenLastCalledWith('/api/boards/b/export?format=md');
  });
});
