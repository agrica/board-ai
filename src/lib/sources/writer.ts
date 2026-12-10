import type { CardPatchOp } from '@/lib/board/store';
import type { CardT, StatusT, ToneT } from '@/lib/board/schema';
import type { SystemSourceT } from './config';
import type { CsvTable } from './csv';
import type { FileReading, JunitSummary } from './files';
import { gib, SourceError, type MetricReading } from './system';

/**
 * Turns a reading into a card patch shaped for the card's current type. The store validates the
 * merged content, so a field the type does not accept fails the write instead of being dropped.
 */

export const DEFAULT_KEEP = 60;

type Patch = Omit<CardPatchOp, 'card'>;

const toneOf = (status: StatusT | undefined): ToneT | null | undefined =>
  status === undefined ? undefined : status === 'error' ? 'error' : status === 'warning' ? 'warning' : null;

function unsupported(card: CardT, what: string): never {
  throw new SourceError(`card "${card.id}" is a ${card.content.type} card, which cannot show ${what}`);
}

const DISK_COLUMNS = [
  { key: 'path', header: 'Disque' },
  { key: 'used', header: 'Utilisé', align: 'end', format: 'percent' },
  { key: 'free', header: 'Libre', align: 'end' },
  { key: 'total', header: 'Taille', align: 'end' },
  { key: 'status', header: 'État', format: 'status' },
] as const;

function gaugeThresholds({ warnAt, errorAt }: SystemSourceT) {
  const steps: { at: number; status: StatusT }[] = [];
  if (warnAt !== undefined) steps.push({ at: warnAt, status: 'warning' });
  if (errorAt !== undefined) steps.push({ at: errorAt, status: 'error' });
  // Below the first threshold the gauge reads ok, from its default floor of 0.
  if (steps[0] && steps[0].at > 0) steps.unshift({ at: 0, status: 'ok' });
  return steps.length ? steps : undefined;
}

export function metricPatch(card: CardT, reading: MetricReading, source: SystemSourceT, at: string): Patch {
  const tone = toneOf(reading.status);
  const envelope: Patch = tone === undefined ? {} : { tone };
  const content = card.content;
  switch (content.type) {
    case 'kpi': {
      const patch: Patch = {
        ...envelope,
        content: { value: reading.value, unit: reading.unit ?? null, caption: reading.caption ?? null, status: reading.status ?? null },
      };
      if (reading.numeric !== undefined) {
        patch.ops = [{ op: 'append', path: 'sparkline', values: [reading.numeric], keep: source.keep ?? DEFAULT_KEEP }];
      }
      return patch;
    }
    case 'gauge': {
      if (reading.numeric === undefined) unsupported(card, `the "${source.metric}" metric`);
      const thresholds = gaugeThresholds(source);
      // max is left to its default of 100, right for percentages; load has no natural maximum but gets the same scale.
      const fresh = (label: string, value: number) => ({ label, value, ...(reading.unit && { unit: reading.unit }), ...(thresholds && { thresholds }) });
      const items = reading.disks
        ? reading.disks.slice(0, 6).map((d, i) => ({ ...(content.items[i] ?? fresh(d.path, d.usedPct)), value: d.usedPct }))
        : [{ ...(content.items[0] ?? fresh(reading.label, reading.numeric)), value: reading.numeric }, ...content.items.slice(1)];
      return { ...envelope, content: { items } };
    }
    case 'table': {
      if (reading.disks) {
        const rows = reading.disks.map((d) => ({ path: d.path, used: d.usedPct / 100, free: gib(d.free), total: gib(d.total), status: d.status ?? 'ok' }));
        return { ...envelope, content: { columns: DISK_COLUMNS, rows } };
      }
      const columns = [
        { key: 'label', header: 'Mesure' },
        { key: 'value', header: 'Valeur', align: 'end' },
      ];
      return { ...envelope, content: { columns, rows: [{ label: reading.label, value: `${reading.value}${reading.unit ? ` ${reading.unit}` : ''}` }] } };
    }
    case 'status': {
      const items = reading.disks
        ? reading.disks.map((d) => ({ label: d.path, status: d.status ?? 'ok', detail: `${d.usedPct} % utilisé, ${gib(d.free)} libres`, updatedAt: at }))
        : [{ label: reading.label, status: reading.status ?? 'ok', detail: `${reading.value}${reading.unit ? ` ${reading.unit}` : ''}`, updatedAt: at }];
      return { ...envelope, content: { items } };
    }
    default:
      return unsupported(card, `the "${source.metric}" metric (use kpi, gauge, table or status)`);
  }
}

/** Where a value goes when the entry has no "into": the main field of each card type. */
const DEFAULT_INTO: Partial<Record<CardT['content']['type'], string>> = {
  kpi: 'value',
  markdown: 'markdown',
  code: 'code',
  table: 'rows',
  list: 'items',
  status: 'items',
  progress: 'items',
  chart: 'data',
  timeline: 'events',
  log: 'lines',
  gauge: 'items',
  metadata: 'items',
  alert: 'message',
  math: 'latex',
  kanban: 'items',
  figure: 'shapes',
};

const LEVEL = /\b(error|err|fatal|panic)\b/i;
const WARN = /\b(warn|warning)\b/i;
const logLine = (text: string) => ({ text: text.slice(0, 2000), ...(LEVEL.test(text) ? { level: 'error' } : WARN.test(text) ? { level: 'warn' } : {}) });

/** Adapts plain text or lines to the field it lands in, so a log card gets line objects, a code card one string. */
function adapt(card: CardT, into: string, value: unknown): unknown {
  const lines = typeof value === 'string' ? value.replace(/\r?\n$/, '').split(/\r?\n/) : Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : null;
  if (card.content.type === 'log' && into === 'lines' && lines) return lines.map(logLine);
  if ((card.content.type === 'list' || card.content.type === 'status') && into === 'items' && lines && typeof value !== 'string') {
    return lines.map((label) => (card.content.type === 'status' ? { label, status: 'info' } : { label }));
  }
  if (card.content.type === 'kpi' && into === 'value') {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      const text = value.trim();
      return text !== '' && Number.isFinite(Number(text)) ? Number(text) : text;
    }
    throw new SourceError(`a kpi value must be a number or a string, got ${Array.isArray(value) ? 'an array' : typeof value}`);
  }
  if (Array.isArray(value) && lines && typeof (card.content as Record<string, unknown>)[into] === 'string') return lines.join('\n');
  return value;
}

function junitPatch(card: CardT, s: JunitSummary): Patch {
  const failing = s.failures + s.errors;
  const status: StatusT = failing ? 'error' : 'ok';
  const tone: ToneT = failing ? 'error' : 'success';
  const caption = `${failing} en échec · ${s.skipped} ignoré(s)`;
  switch (card.content.type) {
    case 'kpi':
      return { tone, content: { value: s.passed, unit: `/ ${s.tests}`, caption, status } };
    case 'status':
      return {
        tone,
        content: {
          items: failing
            ? s.failed.slice(0, 200).map((c) => ({ label: c.name.slice(0, 200), status: 'error', ...(c.message && { detail: c.message.slice(0, 1000) }) }))
            : [{ label: 'Tous les tests passent', status: 'ok', detail: `${s.tests} test(s), ${s.skipped} ignoré(s)` }],
        },
      };
    case 'table':
      return {
        tone,
        content: {
          columns: [
            { key: 'test', header: 'Test' },
            { key: 'suite', header: 'Classe' },
            { key: 'message', header: 'Message' },
          ],
          rows: s.failed.slice(0, 1000).map((c) => ({ test: c.name.slice(0, 2000), suite: c.classname?.slice(0, 2000) ?? null, message: c.message?.slice(0, 2000) ?? null })),
        },
      };
    case 'progress':
      return { tone, content: { items: [{ label: 'Tests réussis', value: s.passed, max: Math.max(1, s.tests), status, valueLabel: `${s.passed} / ${s.tests}` }] } };
    default:
      return unsupported(card, 'a JUnit report (use kpi, status, table or progress)');
  }
}

/** CSV feeds the three card types it fits: a kpi (one value), a table (rows) and a chart (data rows). */
function csvPatch(card: CardT, table: CsvTable, column: string | undefined): Patch {
  switch (card.content.type) {
    case 'kpi': {
      const value = column === undefined ? undefined : table.rows.at(-1)?.[column];
      if (value === undefined || value === null) throw new SourceError(`no value in column "${column ?? ''}" of the last row`);
      return { content: { value } };
    }
    case 'table':
      return { content: { rows: table.rows.slice(-1000) } };
    case 'chart':
      return { content: { data: table.rows.slice(-2000) } };
    default:
      return unsupported(card, 'CSV rows (use kpi, table or chart)');
  }
}

/** Where a reading lands: only "into" matters here, so file and HTTP sources share this. */
export function filePatch(card: CardT, reading: FileReading, source: { into?: string }): Patch {
  if (reading.kind === 'junit') return junitPatch(card, reading.summary);
  if (reading.kind === 'csv') return csvPatch(card, reading.table, reading.column);
  const into = source.into ?? DEFAULT_INTO[card.content.type];
  if (!into) return unsupported(card, 'a file value without "into"');
  if (into === 'type') throw new SourceError('"into" cannot be "type": a source never changes the card type');
  const value = reading.kind === 'tail' ? reading.lines : reading.value;
  return { content: { [into]: adapt(card, into, value) } };
}
