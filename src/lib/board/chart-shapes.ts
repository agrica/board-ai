/**
 * Kinds of chart and the data shapes some of them need, shared by the schema (validation), the card renderer and
 * the HTML export. Plain functions, no React or recharts.
 */

export const CHART_KINDS = ['line', 'area', 'bar', 'composed', 'scatter', 'radar', 'radialBar', 'pie', 'funnel', 'treemap', 'sunburst', 'sankey'] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

/** Kinds with a category x axis and a value y axis: annotations, yDomain, stacking and the range slider apply. */
export const CARTESIAN_KINDS: readonly ChartKind[] = ['line', 'area', 'bar', 'composed'];
/** Kinds that draw one value per row, so exactly one series. */
export const SINGLE_SERIES_KINDS: readonly ChartKind[] = ['pie', 'funnel', 'radialBar', 'treemap', 'sunburst', 'sankey'];

export const isCartesian = (kind: ChartKind) => CARTESIAN_KINDS.includes(kind);
export const isSingleSeries = (kind: ChartKind) => SINGLE_SERIES_KINDS.includes(kind);
/** Kinds whose axes take annotations and a fixed y range (a scatter plot has numeric axes too). */
export const hasValueAxes = (kind: ChartKind) => isCartesian(kind) || kind === 'scatter';

/** The data fields a chart reads, in table order: name, then link/parent/size field, then the series. */
export function chartColumns(c: { x: string; series: readonly { key: string; label?: string }[]; targetKey?: string; parentKey?: string; sizeKey?: string }): { key: string; label: string }[] {
  const extra = [c.targetKey, c.parentKey, c.sizeKey].filter((k): k is string => k !== undefined).map((key) => ({ key, label: key }));
  return [{ key: c.x, label: c.x }, ...extra, ...c.series.map((s) => ({ key: s.key, label: s.label ?? s.key }))];
}

type Cell = string | number | null | undefined;
type Row = Record<string, Cell>;

const num = (v: Cell): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const name = (v: Cell): string => (v === null || v === undefined ? '' : String(v));

export interface TreeNode {
  name: string;
  value: number;
  children?: TreeNode[];
}

/**
 * The hierarchy of a treemap or sunburst: one node per row, named by `x`, sized by `valueKey`, under the row whose
 * name is in `parentKey` (empty or missing: a top-level node). A parent's size is the sum of its children's.
 * Throws an Error naming the first problem (duplicate name, unknown parent, cycle).
 */
export function chartTree(data: readonly Row[], x: string, valueKey: string, parentKey?: string): TreeNode[] {
  const nodes = new Map<string, TreeNode & { parent: string }>();
  for (const row of data) {
    const n = name(row[x]);
    if (!n) throw new Error(`A row has no name in "${x}".`);
    if (nodes.has(n)) throw new Error(`The name "${n}" appears twice in "${x}": each node needs its own name.`);
    nodes.set(n, { name: n, value: Math.max(0, num(row[valueKey]) ?? 0), parent: parentKey ? name(row[parentKey]) : '' });
  }
  const roots: TreeNode[] = [];
  for (const node of nodes.values()) {
    if (!node.parent) {
      roots.push(node);
      continue;
    }
    const parent = nodes.get(node.parent);
    if (!parent) throw new Error(`"${node.name}" names the parent "${node.parent}", which is not a row of "${x}".`);
    (parent.children ??= []).push(node);
  }
  let reached = 0;
  const sum = (node: TreeNode): number => {
    reached++;
    if (node.children) node.value = node.children.reduce((total, child) => total + sum(child), 0);
    return node.value;
  };
  roots.forEach(sum);
  if (reached !== nodes.size) throw new Error('The parents form a cycle: every chain of parents must end at a top-level row.');
  const strip = (node: TreeNode): TreeNode => ({ name: node.name, value: node.value, ...(node.children ? { children: node.children.map(strip) } : {}) });
  return roots.map(strip);
}

export interface SankeyGraph {
  nodes: { name: string }[];
  links: { source: number; target: number; value: number }[];
}

/**
 * The flows of a sankey diagram: one link per row from `x` to `targetKey`, `valueKey` wide; nodes in order of
 * appearance. Throws on a self link, a non-positive value or a cycle (a sankey flows one way).
 */
export function sankeyGraph(data: readonly Row[], x: string, targetKey: string, valueKey: string): SankeyGraph {
  const index = new Map<string, number>();
  const nodes: { name: string }[] = [];
  const at = (n: string) => {
    let i = index.get(n);
    if (i === undefined) {
      i = nodes.length;
      index.set(n, i);
      nodes.push({ name: n });
    }
    return i;
  };
  const links = data.map((row, r) => {
    const from = name(row[x]);
    const to = name(row[targetKey]);
    const value = num(row[valueKey]);
    if (!from || !to) throw new Error(`Row ${r + 1} needs a source in "${x}" and a target in "${targetKey}".`);
    if (from === to) throw new Error(`Row ${r + 1} links "${from}" to itself.`);
    if (value === null || value <= 0) throw new Error(`Row ${r + 1} needs a positive "${valueKey}".`);
    return { source: at(from), target: at(to), value };
  });
  const next = nodes.map(() => [] as number[]);
  for (const l of links) next[l.source]!.push(l.target);
  // 0 unseen, 1 on the current path, 2 done: meeting a node of the current path closes a cycle.
  const state = nodes.map(() => 0);
  const visit = (i: number): boolean => {
    state[i] = 1;
    for (const j of next[i]!) if (state[j] === 1 || (state[j] === 0 && visit(j))) return true;
    state[i] = 2;
    return false;
  };
  for (let i = 0; i < nodes.length; i++) {
    if (state[i] === 0 && visit(i)) throw new Error('The flows form a cycle: a sankey diagram flows one way.');
  }
  return { nodes, links };
}
