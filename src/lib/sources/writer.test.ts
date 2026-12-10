import { describe, expect, it } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import type { ResolvedFile, SystemSourceT } from './config';
import type { JunitSummary } from './files';
import type { MetricReading } from './system';
import { DEFAULT_KEEP, filePatch, metricPatch } from './writer';

const card = (content: Record<string, unknown>, over: Partial<CardT> = {}) => ({ id: 'c', title: 'C', updatedAt: 'x', content, ...over }) as CardT;
const source = (over: Partial<SystemSourceT> = {}): SystemSourceT => ({ board: 'b', card: 'c', metric: 'cpu', every: 5, ...over });
const file = (over: Partial<ResolvedFile> = {}): ResolvedFile => ({ board: 'b', card: 'c', file: 'f', parse: 'text', path: '/r/f', root: '/r', display: 'f', ...over });
const AT = '2026-12-10T00:00:00.000Z';
const cpu: MetricReading = { label: 'Processeur', value: 42, numeric: 42, unit: '%', status: 'warning' };
const disks: MetricReading = {
  label: 'Disques',
  value: 80,
  numeric: 80,
  unit: '%',
  status: 'error',
  disks: [
    { path: '/', total: 2 * 1024 ** 3, free: 1024 ** 3, usedPct: 80, status: 'error' },
    { path: '/data', total: 1024 ** 3, free: 1024 ** 3, usedPct: 0 },
  ],
};

describe('metricPatch', () => {
  it('sets a kpi value and appends to its sparkline', () => {
    expect(metricPatch(card({ type: 'kpi', value: 1 }), cpu, source({ keep: 10 }), AT)).toEqual({
      tone: 'warning',
      content: { value: 42, unit: '%', caption: null, status: 'warning' },
      ops: [{ op: 'append', path: 'sparkline', values: [42], keep: 10 }],
    });
    const uptime = metricPatch(card({ type: 'kpi', value: 1 }), { label: 'U', value: '3 j', caption: 'depuis' }, source({ metric: 'uptime' }), AT);
    expect(uptime).toEqual({ content: { value: '3 j', unit: null, caption: 'depuis', status: null } });
    expect(metricPatch(card({ type: 'kpi', value: 1 }), { ...cpu, status: 'ok' }, source(), AT)).toMatchObject({ tone: null, ops: [{ keep: DEFAULT_KEEP }] });
    expect(metricPatch(card({ type: 'kpi', value: 1 }), { ...cpu, status: 'error' }, source(), AT).tone).toBe('error');
  });

  it('updates the first gauge item, creating it with thresholds when missing', () => {
    const existing = card({ type: 'gauge', items: [{ label: 'CPU', value: 1, max: 200 }, { label: 'other', value: 5 }] });
    expect(metricPatch(existing, cpu, source(), AT).content).toEqual({ items: [{ label: 'CPU', value: 42, max: 200 }, { label: 'other', value: 5 }] });
    expect(metricPatch(card({ type: 'gauge', items: [] }), cpu, source({ warnAt: 70, errorAt: 90 }), AT).content).toEqual({
      items: [{ label: 'Processeur', value: 42, unit: '%', thresholds: [{ at: 0, status: 'ok' }, { at: 70, status: 'warning' }, { at: 90, status: 'error' }] }],
    });
    expect(metricPatch(card({ type: 'gauge', items: [] }), { label: 'Charge', value: 1, numeric: 1 }, source({ metric: 'load', errorAt: 0 }), AT).content).toEqual({
      items: [{ label: 'Charge', value: 1, thresholds: [{ at: 0, status: 'error' }] }],
    });
    expect(metricPatch(card({ type: 'gauge', items: [] }), disks, source({ metric: 'disks' }), AT).content).toEqual({
      items: [
        { label: '/', value: 80, unit: '%' },
        { label: '/data', value: 0, unit: '%' },
      ],
    });
    expect(() => metricPatch(card({ type: 'gauge', items: [] }), { label: 'U', value: '3 j' }, source({ metric: 'uptime' }), AT)).toThrow('cannot show the "uptime" metric');
  });

  it('fills a table or a status list', () => {
    const table = metricPatch(card({ type: 'table', columns: [{ key: 'a', header: 'A' }], rows: [] }), disks, source({ metric: 'disks' }), AT);
    expect((table.content as { rows: unknown[] }).rows[0]).toEqual({ path: '/', used: 0.8, free: '1 Gio', total: '2 Gio', status: 'error' });
    expect((table.content as { rows: { status: string }[] }).rows[1]?.status).toBe('ok');
    const single = metricPatch(card({ type: 'table', columns: [{ key: 'a', header: 'A' }], rows: [] }), cpu, source(), AT);
    expect((single.content as { rows: unknown[] }).rows).toEqual([{ label: 'Processeur', value: '42 %' }]);
    const noUnit = metricPatch(card({ type: 'table', columns: [{ key: 'a', header: 'A' }], rows: [] }), { label: 'L', value: 1 }, source(), AT);
    expect((noUnit.content as { rows: unknown[] }).rows).toEqual([{ label: 'L', value: '1' }]);

    expect(metricPatch(card({ type: 'status', items: [] }), disks, source(), AT).content).toEqual({
      items: [
        { label: '/', status: 'error', detail: '80 % utilisé, 1 Gio libres', updatedAt: AT },
        { label: '/data', status: 'ok', detail: '0 % utilisé, 1 Gio libres', updatedAt: AT },
      ],
    });
    expect(metricPatch(card({ type: 'status', items: [] }), { label: 'L', value: 2 }, source(), AT).content).toEqual({ items: [{ label: 'L', status: 'ok', detail: '2', updatedAt: AT }] });
    expect(metricPatch(card({ type: 'status', items: [] }), cpu, source(), AT).content).toMatchObject({ items: [{ detail: '42 %', status: 'warning' }] });
  });

  it('names the card types a metric can feed', () => {
    expect(() => metricPatch(card({ type: 'markdown', markdown: '' }), cpu, source(), AT)).toThrow('card "c" is a markdown card, which cannot show the "cpu" metric (use kpi, gauge, table or status)');
  });
});

const summary = (over: Partial<JunitSummary> = {}): JunitSummary => ({ tests: 3, passed: 3, failures: 0, errors: 0, skipped: 0, failed: [], ...over });
const failing = summary({ passed: 1, failures: 1, errors: 1, failed: [{ name: 'a', classname: 'k', message: 'boom' }, { name: 'b' }] });

describe('filePatch', () => {
  it('puts a value into the main field of the card type, or into "into"', () => {
    expect(filePatch(card({ type: 'kpi', value: 0 }), { kind: 'json', value: 96.5 }, file())).toEqual({ content: { value: 96.5 } });
    expect(filePatch(card({ type: 'kpi', value: 0 }), { kind: 'text', value: ' 12\n' }, file())).toEqual({ content: { value: 12 } });
    expect(filePatch(card({ type: 'kpi', value: 0 }), { kind: 'text', value: 'vert\n' }, file())).toEqual({ content: { value: 'vert' } });
    expect(filePatch(card({ type: 'kpi', value: 0 }), { kind: 'json', value: 'x' }, file({ into: 'caption' }))).toEqual({ content: { caption: 'x' } });
    expect(() => filePatch(card({ type: 'kpi', value: 0 }), { kind: 'json', value: { a: 1 } }, file())).toThrow('a kpi value must be a number or a string, got object');
    expect(() => filePatch(card({ type: 'kpi', value: 0 }), { kind: 'json', value: [1] }, file())).toThrow('got an array');
    expect(filePatch(card({ type: 'markdown', markdown: '' }), { kind: 'text', value: '# T' }, file())).toEqual({ content: { markdown: '# T' } });
    expect(filePatch(card({ type: 'table', columns: [], rows: [] }), { kind: 'json', value: [{ a: 1 }] }, file())).toEqual({ content: { rows: [{ a: 1 }] } });
  });

  it('turns lines into log lines with a guessed level, list items or one string', () => {
    const lines = ['started', 'WARN slow', 'Error: boom'];
    expect(filePatch(card({ type: 'log', lines: [] }), { kind: 'tail', lines }, file())).toEqual({
      content: { lines: [{ text: 'started' }, { text: 'WARN slow', level: 'warn' }, { text: 'Error: boom', level: 'error' }] },
    });
    expect(filePatch(card({ type: 'log', lines: [] }), { kind: 'text', value: 'a\nb\n' }, file())).toEqual({ content: { lines: [{ text: 'a' }, { text: 'b' }] } });
    expect(filePatch(card({ type: 'code', code: '' }), { kind: 'tail', lines: ['a', 'b'] }, file())).toEqual({ content: { code: 'a\nb' } });
    expect(filePatch(card({ type: 'list', items: [] }), { kind: 'tail', lines: ['a'] }, file())).toEqual({ content: { items: [{ label: 'a' }] } });
    expect(filePatch(card({ type: 'status', items: [] }), { kind: 'tail', lines: ['a'] }, file())).toEqual({ content: { items: [{ label: 'a', status: 'info' }] } });
  });

  it('refuses a card type without a default field, and the type field itself', () => {
    expect(() => filePatch(card({ type: 'unknown' }), { kind: 'text', value: '' }, file())).toThrow('cannot show a file value without "into"');
    expect(() => filePatch(card({ type: 'kpi', value: 0 }), { kind: 'text', value: '' }, file({ into: 'type' }))).toThrow('"into" cannot be "type"');
  });

  it('shows a JUnit report on a kpi, status, table or progress card', () => {
    expect(filePatch(card({ type: 'kpi', value: 0 }), { kind: 'junit', summary: failing }, file())).toEqual({
      tone: 'error',
      content: { value: 1, unit: '/ 3', caption: '2 en échec · 0 ignoré(s)', status: 'error' },
    });
    expect(filePatch(card({ type: 'kpi', value: 0 }), { kind: 'junit', summary: summary() }, file()).tone).toBe('success');
    expect(filePatch(card({ type: 'status', items: [] }), { kind: 'junit', summary: failing }, file()).content).toEqual({
      items: [
        { label: 'a', status: 'error', detail: 'boom' },
        { label: 'b', status: 'error' },
      ],
    });
    expect(filePatch(card({ type: 'status', items: [] }), { kind: 'junit', summary: summary() }, file()).content).toEqual({
      items: [{ label: 'Tous les tests passent', status: 'ok', detail: '3 test(s), 0 ignoré(s)' }],
    });
    expect((filePatch(card({ type: 'table', columns: [], rows: [] }), { kind: 'junit', summary: failing }, file()).content as { rows: unknown[] }).rows).toEqual([
      { test: 'a', suite: 'k', message: 'boom' },
      { test: 'b', suite: null, message: null },
    ]);
    expect(filePatch(card({ type: 'progress', items: [] }), { kind: 'junit', summary: summary({ tests: 0, passed: 0 }) }, file()).content).toEqual({
      items: [{ label: 'Tests réussis', value: 0, max: 1, status: 'ok', valueLabel: '0 / 0' }],
    });
    expect(() => filePatch(card({ type: 'markdown', markdown: '' }), { kind: 'junit', summary: failing }, file())).toThrow('a JUnit report');
  });
});
