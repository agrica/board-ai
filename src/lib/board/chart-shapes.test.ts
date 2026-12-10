import { describe, expect, it } from 'vitest';
import { chartColumns, chartTree, sankeyGraph } from './chart-shapes';

describe('chartTree', () => {
  it('nests rows under their parents and sums the parents', () => {
    const tree = chartTree(
      [
        { n: 'src', p: null },
        { n: 'lib', p: 'src', v: 3 },
        { n: 'ui', p: 'src', v: 2 },
        { n: 'docs', p: '', v: -1 },
      ],
      'n',
      'v',
      'p',
    );
    expect(tree).toEqual([
      { name: 'src', value: 5, children: [{ name: 'lib', value: 3 }, { name: 'ui', value: 2 }] },
      { name: 'docs', value: 0 },
    ]);
  });

  it('treats every row as top level without a parent field, and names the problems', () => {
    expect(chartTree([{ n: 'a', v: 1 }, { n: 'b', v: 2 }], 'n', 'v')).toHaveLength(2);
    expect(() => chartTree([{ v: 1 }], 'n', 'v')).toThrow('no name');
  });
});

describe('sankeyGraph', () => {
  it('builds nodes in order of appearance and links by index', () => {
    expect(sankeyGraph([{ f: 'A', t: 'B', v: 2 }, { f: 'B', t: 'C', v: 1 }, { f: 'A', t: 'C', v: 1 }], 'f', 't', 'v')).toEqual({
      nodes: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
      links: [
        { source: 0, target: 1, value: 2 },
        { source: 1, target: 2, value: 1 },
        { source: 0, target: 2, value: 1 },
      ],
    });
  });

  it('refuses a flow with no ends', () => {
    expect(() => sankeyGraph([{ f: 'A', v: 1 }], 'f', 't', 'v')).toThrow('needs a source');
  });
});

it('lists the fields a chart reads, extra fields after the name', () => {
  expect(chartColumns({ x: 'from', targetKey: 'to', series: [{ key: 'v', label: 'Valeur' }] })).toEqual([
    { key: 'from', label: 'from' },
    { key: 'to', label: 'to' },
    { key: 'v', label: 'Valeur' },
  ]);
});
