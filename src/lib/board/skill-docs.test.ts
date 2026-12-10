import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERSONAS, recipeSection } from '@/lib/mcp/prompts';
import { SourcesConfig } from '@/lib/sources/config';
import { issues } from '@/lib/zod-issues';
import { Board, CardContent, CardInput } from './schema';

/**
 * The skill's reference pages are what agents copy from: every JSON example that looks like a card,
 * a board or a sources.json block must be accepted by the server, or agents learn invalid calls.
 */

const REFERENCES = path.join(process.cwd(), 'skills/board-display/references');
const DOCS = ['recipes.md', 'integrations.md'] as const;
const read = (name: string) => readFile(path.join(REFERENCES, name), 'utf8');

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const SOURCE_KEYS = new Set(['system', 'files', 'roots', 'http', 'backup']);
/** board_apply / board_configure arguments that are not board settings. */
const CALL_ONLY = ['board', 'prune', 'expectedVersion', 'as', 'force', 'confirm'];

export function jsonBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]!.trim());
}

/** What a documented JSON value is, or null for a value no schema covers (tool arguments, report calls). */
export function kindOf(value: Json): 'card' | 'content' | 'board' | 'sources' | null {
  if (Array.isArray(value.cards)) return 'board';
  if (isObject(value.content) && typeof value.id === 'string') return 'card';
  if (typeof value.type === 'string') return 'content';
  const keys = Object.keys(value);
  if (keys.length && keys.every((k) => SOURCE_KEYS.has(k))) return 'sources';
  return null;
}

/** The problems of one documented value, as readable messages (empty when valid). */
export function problems(value: Json): string[] {
  const now = new Date(0).toISOString();
  switch (kindOf(value)) {
    case 'card': {
      const parsed = CardInput.safeParse(value);
      return parsed.success ? [] : [`card "${String(value.id)}": ${issues(parsed.error)}`];
    }
    case 'content': {
      const parsed = CardContent.safeParse(value);
      return parsed.success ? [] : [`content "${String(value.type)}": ${issues(parsed.error)}`];
    }
    case 'sources': {
      const parsed = SourcesConfig.safeParse(value);
      return parsed.success ? [] : [`sources.json: ${issues(parsed.error)}`];
    }
    case 'board': {
      const settings = Object.fromEntries(Object.entries(value).filter(([k]) => !CALL_ONLY.includes(k)));
      const cards = (value.cards as unknown[]).map((c) => (isObject(c) ? { ...c, updatedAt: now } : c));
      const board = { columns: 12, sections: [], ...settings, cards, id: String(value.board ?? 'doc'), createdAt: now, updatedAt: now, version: 1 };
      const parsed = Board.safeParse(board);
      if (!parsed.success) return [`board "${board.id}": ${issues(parsed.error)}`];
      const sections = new Set(parsed.data.sections.map((s) => s.id));
      return parsed.data.cards.filter((c) => c.section !== undefined && !sections.has(c.section)).map((c) => `board "${board.id}": card "${c.id}" uses unknown section "${c.section}"`);
    }
    default:
      return [];
  }
}

describe('skill reference examples', () => {
  it.each(DOCS)('every json block of %s parses and every card, board or sources block validates', async (name) => {
    const blocks = jsonBlocks(await read(name));
    expect(blocks.length).toBeGreaterThan(0);
    const found: string[] = [];
    let checked = 0;
    for (const block of blocks) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(block);
      } catch (error) {
        found.push(`not JSON (${(error as Error).message}): ${block.slice(0, 80)}`);
        continue;
      }
      for (const value of Array.isArray(parsed) ? parsed : [parsed]) {
        if (!isObject(value)) continue;
        if (kindOf(value)) checked++;
        found.push(...problems(value));
      }
    }
    expect(found).toEqual([]);
    expect(checked).toBeGreaterThan(0);
  });

  it('integrations.md shows a card, a sources.json block and the mcp: source convention', async () => {
    const doc = await read('integrations.md');
    const kinds = jsonBlocks(doc).flatMap((b) => [JSON.parse(b) as unknown].flat()).filter(isObject).map(kindOf);
    expect(kinds).toContain('card');
    expect(kinds).toContain('sources');
    expect(doc).toMatch(/"source": "mcp:[a-z-]+\/[a-z_]+"/);
  });

  it('every persona prompt finds its own section in recipes.md instead of a fallback', async () => {
    const recipes = await read('recipes.md');
    for (const [name, persona] of Object.entries(PERSONAS)) {
      const section = recipeSection(recipes, persona.headings.slice(0, 1));
      expect(section, `${name} → ## ${persona.headings[0]}`).not.toBeNull();
    }
  });

  it("every persona's recipe builds the persona's own board", async () => {
    const recipes = await read('recipes.md');
    for (const [name, persona] of Object.entries(PERSONAS)) {
      const section = recipeSection(recipes, persona.headings) ?? '';
      const ids = [...section.matchAll(/"board":\s*"([^"]+)"|[Bb]oard `([^`]+)`/g)].map((m) => m[1] ?? m[2]!);
      const foreign = ids.filter((id) => id !== persona.board && !persona.perItem?.test(id));
      expect(foreign, `${name} (board "${persona.board}")`).toEqual([]);
    }
  });
});

describe('the documented-example checker', () => {
  it('tells cards, contents, boards and sources apart', () => {
    expect(kindOf({ id: 'a', content: { type: 'kpi' } })).toBe('card');
    expect(kindOf({ type: 'kpi' })).toBe('content');
    expect(kindOf({ board: 'b', cards: [] })).toBe('board');
    expect(kindOf({ roots: [] })).toBe('sources');
    expect(kindOf({ board: 'b', agent: 'x' })).toBeNull();
    expect(kindOf({})).toBeNull();
    expect(problems({ board: 'b', agent: 'x' })).toEqual([]);
  });

  it('reports invalid examples', () => {
    expect(problems({ id: 'a', title: 'A', content: { type: 'kpi' } })[0]).toMatch(/^card "a"/);
    expect(problems({ type: 'gauge', items: 'x' })[0]).toMatch(/^content "gauge"/);
    expect(problems({ system: [{ board: 'b' }] })[0]).toMatch(/^sources\.json/);
    expect(problems({ board: 'b', title: 'B', cards: [{ id: 'k', title: 'K', content: { type: 'kpi' } }] })).toEqual([expect.stringMatching(/^board "b"/)]);
    expect(problems({ board: 'b', title: 'B', cards: [{ id: 'k', title: 'K', section: 'nope', content: { type: 'kpi', value: 1 } }] })).toEqual([
      'board "b": card "k" uses unknown section "nope"',
    ]);
    expect(problems({ title: 'B', present: { section: 'x' }, cards: [] })[0]).toMatch(/Unknown section "x"/);
  });

  it('accepts a valid board with its sections', () => {
    expect(problems({ board: 'b', prune: true, title: 'B', sections: [{ id: 's', title: 'S' }], cards: [{ id: 'k', title: 'K', section: 's', content: { type: 'kpi', value: 1 } }] })).toEqual([]);
  });
});
