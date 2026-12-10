import { mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listTemplates, loadTemplate, templatesDir } from '../../../scripts/lib/templates.mjs';
import { CardInput } from '@/lib/board/schema';
import { cliHarness } from './harness';

const DIR = path.resolve('templates');
const EXPECTED = ['budget', 'health', 'home', 'homelab', 'incident', 'lesson', 'pr-review', 'session', 'sprint'];

let h: Awaited<ReturnType<typeof cliHarness>>;
beforeEach(async () => {
  h = await cliHarness();
});
afterEach(async () => {
  await h.ctx.cleanup();
});

describe('templates', () => {
  it('ships every skeleton, each marked "À remplir" and valid for board_apply', async () => {
    const files = (await readdir(DIR)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).toSorted();
    expect(files).toEqual(EXPECTED);
    for (const name of files) {
      const raw = JSON.parse(await readFile(path.join(DIR, `${name}.json`), 'utf8'));
      expect({ name, description: typeof raw.description }).toEqual({ name, description: 'string' });
      const input = await loadTemplate(name, DIR);
      expect({ name, first: input.cards[0] }).toMatchObject({ name, first: { content: { type: 'alert', status: 'info', message: 'À remplir' } } });
      for (const card of input.cards) expect({ card: `${name}/${card.id}`, ok: CardInput.safeParse(card).success }).toEqual({ card: `${name}/${card.id}`, ok: true });
      // The store runs the full board validation (sections, ids, limits).
      await expect(h.ctx.store.applyBoard(`t-${name}`, input)).resolves.toBeTruthy();
    }
  });

  it('lists them and creates a board from one, never over an existing board', async () => {
    expect(await h.run(['templates'], { templatesDir: DIR })).toBe(0);
    expect(h.io.out.split('\n').filter(Boolean)).toHaveLength(EXPECTED.length);
    expect(h.io.out).toContain('incident');

    expect(await h.run(['new', 'incident', 'panne-api'], { templatesDir: DIR })).toBe(0);
    const board = await h.ctx.store.getBoard('panne-api');
    expect(board).toMatchObject({ title: 'Incident', version: 1 });
    expect(board?.cards[0]?.id).toBe('a-remplir');

    h.reset();
    expect(await h.run(['new', 'sprint', 'panne-api'], { templatesDir: DIR })).toBe(1);
    expect(h.io.err).toContain('already exists: "board new" never overwrites a board');
    expect((await h.ctx.store.getBoard('panne-api'))?.title).toBe('Incident');
  });

  it('refuses unknown templates, bad names and bad board ids', async () => {
    expect(await h.run(['new', 'nope', 'x'], { templatesDir: DIR })).toBe(2);
    expect(h.io.err).toContain('Unknown template "nope"');
    expect(await h.run(['new', '../etc', 'x'], { templatesDir: DIR })).toBe(2);
    expect(h.io.err).toContain('Invalid template name');
    expect(await h.run(['new', 'sprint', 'Bad Id'], { templatesDir: DIR })).toBe(2);
    expect(await h.run(['new', 'sprint'])).toBe(2);
    // Any other read error is passed through as is.
    await mkdir(path.join(h.work, 'x.json'));
    await expect(loadTemplate('x', h.work)).rejects.toThrow(/EISDIR/);
  });

  it('finds the folder next to a release or at the repository root', () => {
    expect(templatesDir()).toBe(DIR);
    expect(templatesDir(['/does/not/exist', DIR])).toBe(DIR);
    // Names no machine has: on a GitHub Windows runner "/a" is D:\a, the workspace root, and exists.
    const none = (n: number) => path.join(DIR, 'missing-' + n);
    expect(templatesDir([none(1), none(2)])).toBe(none(2));
  });

  it('uses the ids of the recipe each persona prompt follows', async () => {
    // A persona prompt sees the board "board new" created and patches it following its recipe in the
    // skill: a template id the recipe does not name would make those patches miss.
    const recipes = await readFile(path.resolve('skills/board-display/references/recipes.md'), 'utf8');
    const section = (heading: string) => {
      const start = recipes.indexOf(`\n## ${heading}`);
      expect({ heading, found: start >= 0 }).toEqual({ heading, found: true });
      const end = recipes.indexOf('\n## ', start + 1);
      return recipes.slice(start, end < 0 ? undefined : end);
    };
    // The health board's live cards (tests, coverage) are named in the sources.json example of "This machine".
    const RECIPE: Record<string, string[]> = {
      budget: ['Budget'],
      health: ['Project health', 'This machine'],
      homelab: ['Homelab'],
      incident: ['Incident'],
      lesson: ['Explain a lesson'],
      'pr-review': ['Pull request review'],
      session: ['Session with Claude Code hooks'],
      sprint: ['Sprint'],
    };
    for (const [name, headings] of Object.entries(RECIPE)) {
      const text = headings.map(section).join('\n');
      const input = await loadTemplate(name, DIR);
      const ids = [...input.sections.map((s: { id: string }) => s.id), ...input.cards.map((c: { id: string }) => c.id).filter((id: string) => id !== 'a-remplir')];
      const missing = ids.filter((id) => !text.includes(`\`${id}\``) && !text.includes(`"${id}"`));
      expect({ name, missing }).toEqual({ name, missing: [] });
    }
  });

  it('lists with titles and descriptions', async () => {
    const list = await listTemplates(DIR);
    expect(list.find((t) => t.name === 'home')).toMatchObject({ title: 'Maison', description: expect.stringContaining('Maison') });
  });
});
