'use client';

import { useTreeFocus } from '@astryxdesign/core/hooks';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { useMemo, useState, type ReactNode } from 'react';
import type { z } from 'zod';
import type { StatusT, TreeContent } from '@/lib/board/schema';
import { useMessages } from '@/lib/i18n/react';
import { resolveOptionalHref } from './links';
import { SCROLL_HEIGHT, STATUS_DOT } from './status';

type Tree = z.infer<typeof TreeContent>;
type Node = Tree['nodes'][number];

/** How bad a status is, so a collapsed branch can surface the worst one hidden below it. */
const SEVERITY: Record<StatusT, number> = { ok: 0, info: 1, unknown: 2, warning: 3, error: 4 };

/** Keeps leaf rows aligned with the parents' chevrons. */
const BLANK = String.fromCharCode(160);

export function worst(a: StatusT | undefined, b: StatusT | undefined): StatusT | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return SEVERITY[b] > SEVERITY[a] ? b : a;
}

/** Children by parent id (siblings in the order given) and, per node, the worst status among its descendants. */
export function indexTree(nodes: readonly Node[]) {
  const children = new Map<string | undefined, Node[]>();
  const known = new Set(nodes.map((n) => n.id));
  for (const node of nodes) {
    // A parent the schema would reject still renders, as a root, rather than vanishing.
    const parent = node.parent !== undefined && known.has(node.parent) ? node.parent : undefined;
    children.set(parent, [...(children.get(parent) ?? []), node]);
  }
  const below = new Map<string, StatusT | undefined>();
  const visit = (node: Node): StatusT | undefined => {
    if (below.has(node.id)) return worst(node.status, below.get(node.id));
    // Marked before the walk down, so a cycle the schema missed ends instead of recursing forever.
    below.set(node.id, undefined);
    let w: StatusT | undefined;
    for (const child of children.get(node.id) ?? []) w = worst(w, visit(child));
    below.set(node.id, w);
    return worst(node.status, w);
  };
  for (const node of nodes) visit(node);
  return { children, below };
}

export function TreeBody({ content, size, label }: { content: Tree; size: keyof typeof SCROLL_HEIGHT; label: string }) {
  const t = useMessages().card;
  const { children, below } = useMemo(() => indexTree(content.nodes), [content.nodes]);
  // The user's own expand/collapse choices, by node id: a live patch keeps them; untouched nodes follow isOpen.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const levels = useMemo(() => {
    const out = new Map<string, number>();
    const walk = (parent: string | undefined, level: number) => {
      for (const node of children.get(parent) ?? []) {
        if (out.has(node.id)) continue;
        out.set(node.id, level);
        walk(node.id, level + 1);
      }
    };
    walk(undefined, 1);
    return out;
  }, [children]);
  const byId = useMemo(() => new Map(content.nodes.map((n) => [n.id, n])), [content.nodes]);
  // Roots start open so the first level shows; deeper nodes start closed unless the card says otherwise.
  const isOpen = (node: Node) => overrides[node.id] ?? node.isOpen ?? levels.get(node.id) === 1;
  const toggle = (id: string) => {
    const node = byId.get(id);
    if (!node || !children.get(id)?.length) return;
    const open = isOpen(node);
    setOverrides((prev) => ({ ...prev, [id]: !open }));
  };
  const { treeRef, handleKeyDown, handleFocus } = useTreeFocus({
    hasRovingTabIndex: true,
    onToggleExpand: toggle,
    // A node with a link follows it on Enter, as a click on its label would.
    onActivate: (item) => {
      const link = item.querySelector<HTMLAnchorElement>('a');
      if (!link) return false;
      link.click();
      return true;
    },
  });

  // The tree is flat in the DOM (aria-level/setsize/posinset carry the structure), so each treeitem is
  // named by its own row only (status, label, meta, what lies below) and never by its open children's text.
  const render = (node: Node, level: number, index: number, count: number, first: boolean): ReactNode[] => {
    const kids = children.get(node.id) ?? [];
    const open = kids.length > 0 && isOpen(node);
    const hidden = kids.length > 0 && !open ? below.get(node.id) : undefined;
    const shown = hidden && hidden !== 'ok' ? hidden : undefined;
    const href = resolveOptionalHref(node.href);
    const row = (
      <HStack
        key={node.id}
        role="treeitem"
        aria-level={level}
        aria-setsize={count}
        aria-posinset={index + 1}
        aria-expanded={kids.length ? open : undefined}
        data-tree-id={node.id}
        tabIndex={first ? 0 : -1}
        gap={2}
        align="center"
        paddingBlock={0.5}
        style={{ paddingInlineStart: `calc(var(--spacing-4) * ${level - 1})`, cursor: kids.length ? 'pointer' : undefined }}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('a')) return;
          toggle(node.id);
        }}
      >
        <Text type="code" color="secondary" aria-hidden="true">
          {kids.length ? (open ? '▾' : '▸') : BLANK}
        </Text>
        {node.status ? <StatusDot variant={STATUS_DOT[node.status]} label={t.status[node.status]} /> : null}
        {href ? (
          <Link href={href} tabIndex={-1} maxLines={1}>
            {node.label}
          </Link>
        ) : (
          <Text maxLines={1}>
            {node.label}
          </Text>
        )}
        {node.meta ? (
          <Text type="supporting" color="secondary" maxLines={1}>
            {node.meta}
          </Text>
        ) : null}
        {shown ? (
          <HStack gap={1} align="center">
            <HStack aria-hidden="true">
              <StatusDot variant={STATUS_DOT[shown]} label={t.status[shown]} />
            </HStack>
            <Text type="supporting" color="secondary">{t.treeBelow(t.status[shown])}</Text>
          </HStack>
        ) : null}
      </HStack>
    );
    return [row, ...(open ? kids.flatMap((kid, i) => render(kid, level + 1, i, kids.length, false)) : [])];
  };

  const roots = children.get(undefined) ?? [];
  if (roots.length === 0) {
    return (
      <Text type="supporting" color="secondary">
        {t.treeEmpty}
      </Text>
    );
  }
  return (
    <VStack ref={treeRef} role="tree" aria-label={label} isScrollable style={{ maxHeight: SCROLL_HEIGHT[size] }} onKeyDown={handleKeyDown} onFocus={handleFocus}>
      {roots.flatMap((root, i) => render(root, 1, i, roots.length, i === 0))}
    </VStack>
  );
}
