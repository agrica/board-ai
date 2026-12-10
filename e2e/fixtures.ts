import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { test as base, expect, type Page } from '@playwright/test';

type ToolResult = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
export type Call = (name: string, args?: Record<string, unknown>) => Promise<ToolResult>;

/** Folder of the board JSON files the test server reads (set by playwright.config.ts). */
export function boardsDir(): string {
  const root = process.env.BOARD_E2E_DIR;
  if (!root) throw new Error('BOARD_E2E_DIR is not set: run the suite through playwright.config.ts');
  return path.join(root, 'boards');
}

/** Board ids are slugs of the test title; the retry index keeps a retried test off the first try's board. */
function slug(title: string, retry: number): string {
  const stem = title
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50);
  return `e2e-${stem}-r${retry}`;
}

export const test = base.extend<{ board: string; sse: () => Promise<string[]> }, { mcp: Call }>({
  // One MCP session per worker, as an agent would hold one: tests only differ by board id.
  mcp: [
    async ({}, use, workerInfo) => {
      const baseURL = workerInfo.project.use.baseURL;
      if (!baseURL) throw new Error('baseURL is not configured');
      const client = new Client({ name: 'board-e2e', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
      await client.connect(new StreamableHTTPClientTransport(new URL('/api/mcp', baseURL)));
      // A tool error would otherwise surface as a confusing UI timeout far from its cause.
      const call: Call = async (name, args = {}) => {
        const result = (await client.callTool({ name, arguments: args })) as ToolResult;
        if (result.isError) throw new Error(`${name} failed: ${result.content.map((c) => c.text ?? '').join('\n')}`);
        return result;
      };
      await use(call);
      await client.close();
    },
    { scope: 'worker' },
  ],
  board: async ({}, use, testInfo) => {
    await use(slug(testInfo.title, testInfo.retry));
  },
  // Records the stream events the page receives, to tell an incremental patch from a snapshot.
  sse: async ({ page }, use) => {
    await page.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { boardSse: string[] }).boardSse = seen;
      const add = EventSource.prototype.addEventListener;
      EventSource.prototype.addEventListener = function (this: EventSource, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
        const record = (event: Event) => {
          seen.push(event.type);
          if (typeof listener === 'function') listener.call(this, event);
          else listener.handleEvent(event);
        };
        add.call(this, type, record, options);
      } as typeof EventSource.prototype.addEventListener;
    });
    await use(() => page.evaluate(() => (window as unknown as { boardSse: string[] }).boardSse.slice()));
  },
  page: async ({ page }, use) => {
    // An uncaught error in the page is a bug even when every assertion still passes.
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await use(page);
    expect(errors, 'uncaught errors in the page').toEqual([]);
  },
});

export { expect };

/** Opens a board and waits until its stream is connected, so later writes reach it live. */
export async function openBoard(page: Page, board: string, query = ''): Promise<void> {
  await page.goto(`/b/${board}${query}`);
  await expect(page.getByText('En direct', { exact: true })).toBeVisible();
}

/** Marks the document so a later check can prove the page was updated in place, not reloaded. */
export async function markDocument(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { boardMark?: number }).boardMark = 1;
  });
}

export async function isSameDocument(page: Page): Promise<boolean> {
  return page.evaluate(() => (window as unknown as { boardMark?: number }).boardMark === 1);
}

export const heading = (page: Page, name: string) => page.getByRole('heading', { level: 3, name, exact: true });
