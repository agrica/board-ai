// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { TreeContent } from '@/lib/board/schema';
import { indexTree, TreeBody, worst } from './tree';

afterEach(cleanup);

type Tree = z.infer<typeof TreeContent>;
const nodes: Tree['nodes'] = [
  { id: 'src', label: 'src', meta: '128 fichiers' },
  { id: 'lib', parent: 'src', label: 'lib', status: 'ok' },
  { id: 'api', parent: 'src', label: 'api', status: 'ok' },
  { id: 'auth', parent: 'api', label: 'auth.ts', status: 'error', href: 'card:failures' },
  { id: 'users', parent: 'api', label: 'users.ts', status: 'warning' },
  { id: 'docs', label: 'docs', isOpen: false },
];
const tree = (list = nodes): Tree => ({ type: 'tree', nodes: list });
// A node's name starts with its status when it has one ("OK lib"): match the label as a word.
const item = (name: RegExp) => screen.getByRole('treeitem', { name: new RegExp(name.source.replace(/^\^/, '(^|\\s)')) });

describe('worst and indexTree', () => {
  it('ranks statuses and finds the worst one below each node', () => {
    expect(worst('ok', 'warning')).toBe('warning');
    expect(worst('error', 'info')).toBe('error');
    expect(worst(undefined, 'ok')).toBe('ok');
    expect(worst('unknown', undefined)).toBe('unknown');
    const { children, below } = indexTree(nodes);
    expect(children.get(undefined)?.map((n) => n.id)).toEqual(['src', 'docs']);
    expect(below.get('src')).toBe('error');
    expect(below.get('api')).toBe('error');
    expect(below.get('auth')).toBeUndefined();
  });

  it('survives an unknown parent and a cycle the schema would reject', () => {
    const { children } = indexTree([{ id: 'a', parent: 'zz', label: 'A' }, { id: 'b', parent: 'c', label: 'B' }, { id: 'c', parent: 'b', label: 'C', status: 'error' }]);
    expect(children.get(undefined)?.map((n) => n.id)).toEqual(['a']);
  });
});

describe('TreeBody', () => {
  it('is a named tree with roots open and deeper nodes closed, showing the worst status below a closed node', () => {
    render(<TreeBody content={tree()} size="md" label="Dépôt" />);
    expect(screen.getByRole('tree', { name: 'Dépôt' })).toBeTruthy();
    expect(item(/^src/).getAttribute('aria-expanded')).toBe('true');
    expect(item(/^api/).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('treeitem', { name: /auth/ })).toBeNull();
    // Named by its own row: status, label, meta and what lies below a closed node.
    expect(screen.getByRole('treeitem', { name: 'OK api En dessous : Erreur' })).toBe(item(/api/));
    expect(screen.getByRole('treeitem', { name: 'src 128 fichiers' })).toBe(item(/^src/));
    // The open root's name does not take in its children, which are its siblings in the DOM.
    expect(item(/^src/).textContent).not.toContain('lib');
    expect(within(item(/^api/)).getByText('En dessous : Erreur')).toBeTruthy();
    expect(item(/^lib/).getAttribute('aria-expanded')).toBeNull();
    expect(item(/^src/).getAttribute('aria-level')).toBe('1');
    expect(item(/^api/).getAttribute('aria-level')).toBe('2');
  });

  it('opens a node on click, links a card by id, and keeps the choice across live patches', () => {
    const { rerender } = render(<TreeBody content={tree()} size="md" label="Dépôt" />);
    act(() => fireEvent.click(within(item(/^api/)).getByText('api')));
    expect(item(/^api/).getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByText('En dessous : Erreur')).toBeNull();
    expect(screen.getByRole('link', { name: 'auth.ts' }).getAttribute('href')).toBe('#card-failures');
    // A linked node is named by its link text too.
    expect(item(/^auth\.ts/).getAttribute('aria-level')).toBe('3');
    rerender(<TreeBody content={tree([...nodes, { id: 'new', parent: 'api', label: 'new.ts' }])} size="md" label="Dépôt" />);
    expect(item(/^api/).getAttribute('aria-expanded')).toBe('true');
    expect(item(/^new\.ts/)).toBeTruthy();
    // A click on a leaf does nothing.
    act(() => fireEvent.click(within(item(/^lib/)).getByText('lib')));
    expect(item(/^lib/).getAttribute('aria-expanded')).toBeNull();
  });

  it('follows the WAI-ARIA keyboard model', () => {
    render(<TreeBody content={tree()} size="md" label="Dépôt" />);
    const root = screen.getByRole('tree');
    const src = item(/^src/);
    expect(src.getAttribute('tabindex')).toBe('0');
    src.focus();
    act(() => fireEvent.keyDown(root, { key: 'ArrowLeft' }));
    expect(item(/^src/).getAttribute('aria-expanded')).toBe('false');
    act(() => fireEvent.keyDown(root, { key: 'ArrowRight' }));
    expect(item(/^src/).getAttribute('aria-expanded')).toBe('true');
    act(() => fireEvent.keyDown(root, { key: 'ArrowDown' }));
    act(() => fireEvent.keyDown(root, { key: 'ArrowDown' }));
    expect(document.activeElement).toBe(item(/^api/));
    act(() => fireEvent.keyDown(root, { key: 'Enter' }));
    expect(item(/^api/).getAttribute('aria-expanded')).toBe('true');
  });

  it('follows a node link on Enter', () => {
    render(<TreeBody content={tree([{ id: 'a', label: 'A', href: 'board:ops' }])} size="md" label="Liens" />);
    const link = screen.getByRole('link', { name: 'A' });
    let followed = '';
    link.addEventListener('click', (e) => {
      e.preventDefault();
      followed = link.getAttribute('href') ?? '';
    });
    item(/^A/).focus();
    act(() => fireEvent.keyDown(screen.getByRole('tree'), { key: 'Enter' }));
    expect(followed).toBe('/b/ops');
  });

  it('says when the tree is empty', () => {
    render(<TreeBody content={tree([])} size="md" label="Vide" />);
    expect(screen.getByText('Arbre vide.')).toBeTruthy();
  });
});
