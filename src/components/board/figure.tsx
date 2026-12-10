'use client';

import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';
import type { z } from 'zod';
import type { FigureContent } from '@/lib/board/schema';
import { figureBounds } from '@/lib/board/schema-plain';
import { useFormatters, useMessages } from '@/lib/i18n/react';
import { projectLat } from './geo';
import { HEIGHT, markColor } from './status';

/** The country outlines weigh about 140 KB: only a figure with view.geo fetches them. */
const GeoLayer = dynamic(() => import('./figure-geo').then((m) => m.GeoLayer), { loading: () => null });

type Figure = z.infer<typeof FigureContent>;
type Shape = Figure['shapes'][number];
type XY = readonly [number, number];

/**
 * The SVG draws in a fixed 400-unit-wide user space, not in data units: strokes, dots and labels keep one size
 * whatever the view's range, and only positions are mapped from data to screen.
 */
const WIDTH = 400;
const PAD = 8;
const FONT = 12;
const DOT = 3.5;
/** Room for a y tick label left of an axis on the view's left edge: about five characters at the tick font size. */
const LABEL_WIDTH = 4 * FONT;

/** A round step (1, 2 or 5 times a power of ten) giving about `target` intervals across the range. */
export function niceStep(range: number, target = 8): number {
  const raw = range / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit < 1.5 ? 1 : unit < 3.5 ? 2 : unit < 7.5 ? 5 : 10) * power;
}

function ticks(min: number, max: number): number[] {
  const step = niceStep(max - min);
  const out: number[] = [];
  // Bounded loop: niceStep gives about 8 intervals, the cap only guards against float drift.
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9 && out.length < 50; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

/** maxHeight: the drawing's largest height (a desktop widget gives the room it has; the size's height elsewhere). */
export function FigureView({ content, size, label, maxHeight }: { content: Figure; size: keyof typeof HEIGHT; label: string; maxHeight?: number }) {
  const t = useMessages().card;
  const f = useFormatters();
  const formatNumber = (v: number) => f.number.format(v);
  const { grid, axes, geo } = content.view;
  const { xMin, xMax, yMin, yMax } = figureBounds(content.view);
  // On a map, y is a latitude drawn through the projection, and the drawing keeps the map's proportions.
  const py = (y: number) => (geo ? projectLat(y, geo.projection) : y);
  const equalAspect = content.view.equalAspect || geo !== undefined;
  const w = xMax - xMin;
  const h = py(yMax) - py(yMin);
  // Axes sit at 0, clamped into the view; tick labels go below the x axis and left of the y axis, so an axis on the
  // bottom or left edge (any first-quadrant view) needs room outside the plot or its labels are clipped.
  const ax = Math.min(Math.max(0, xMin), xMax);
  const ay = Math.min(Math.max(0, yMin), yMax);
  const left = PAD + (axes && ax === xMin ? LABEL_WIDTH : 0);
  const bottom = PAD + (axes && ay === yMin ? FONT + 4 : 0);
  // Room for half of the last x label, centered on the right edge.
  const right = PAD + (axes ? FONT : 0);
  const innerW = WIDTH - left - right;
  // Equal aspect sizes the drawing from the data's proportions, capped so a very flat or tall view stays legible;
  // when capped, one scale for both axes centers the drawing instead of stretching it.
  const innerH = equalAspect ? Math.min(Math.max((innerW * h) / w, 40), WIDTH * 2) : (WIDTH * HEIGHT[size]) / 460 - PAD - bottom;
  const height = innerH + PAD + bottom;
  const uniform = Math.min(innerW / w, innerH / h);
  const sx = equalAspect ? uniform : innerW / w;
  const sy = equalAspect ? uniform : innerH / h;
  const ox = left + (innerW - w * sx) / 2;
  const oy = bottom + (innerH - h * sy) / 2;
  const X = (x: number) => ox + (x - xMin) * sx;
  const Y = (y: number) => height - oy - (py(y) - py(yMin)) * sy;
  const P = ([x, y]: XY) => `${X(x)},${Y(y)}`;

  const background: ReactNode[] = [];
  if (grid) {
    for (const x of ticks(xMin, xMax)) background.push(<line key={`gx${x}`} x1={X(x)} x2={X(x)} y1={Y(yMin)} y2={Y(yMax)} stroke="var(--color-border)" strokeWidth={0.5} />);
    for (const y of ticks(yMin, yMax)) background.push(<line key={`gy${y}`} x1={X(xMin)} x2={X(xMax)} y1={Y(y)} y2={Y(y)} stroke="var(--color-border)" strokeWidth={0.5} />);
  }
  if (axes) {
    const tick = { fill: 'var(--color-text-secondary)', fontSize: FONT - 2 };
    background.push(
      <line key="ax" x1={X(xMin)} x2={X(xMax)} y1={Y(ay)} y2={Y(ay)} stroke="var(--color-text-secondary)" strokeWidth={1} />,
      <line key="ay" x1={X(ax)} x2={X(ax)} y1={Y(yMin)} y2={Y(yMax)} stroke="var(--color-text-secondary)" strokeWidth={1} />,
    );
    for (const x of ticks(xMin, xMax)) {
      if (x !== ax) background.push(<text key={`tx${x}`} x={X(x)} y={Y(ay) + FONT} textAnchor="middle" {...tick}>{formatNumber(x)}</text>);
    }
    for (const y of ticks(yMin, yMax)) {
      if (y !== ay) background.push(<text key={`ty${y}`} x={X(ax) - 4} y={Y(y) + 4} textAnchor="end" {...tick}>{formatNumber(y)}</text>);
    }
  }

  const caption = (x: number, y: number, text: string | undefined, color: string, key: string) =>
    text ? (
      <text key={key} x={X(x) + 6} y={Y(y) - 6} fill={color} fontSize={FONT}>
        {text}
      </text>
    ) : null;

  const draw = (shape: Shape, i: number): ReactNode => {
    const color = markColor(shape.color);
    const stroke = { stroke: color, strokeWidth: 2, fill: 'none' } as const;
    switch (shape.kind) {
      case 'point':
        return (
          <g key={i}>
            <circle cx={X(shape.x)} cy={Y(shape.y)} r={DOT} fill={color} />
            {caption(shape.x, shape.y, shape.label, color, 'l')}
          </g>
        );
      case 'segment':
        return (
          <g key={i}>
            <line x1={X(shape.from[0])} y1={Y(shape.from[1])} x2={X(shape.to[0])} y2={Y(shape.to[1])} {...stroke} strokeDasharray={shape.dashed ? '6 4' : undefined} />
            {caption((shape.from[0] + shape.to[0]) / 2, (shape.from[1] + shape.to[1]) / 2, shape.label, color, 'l')}
          </g>
        );
      case 'vector': {
        const [x1, y1, x2, y2] = [X(shape.from[0]), Y(shape.from[1]), X(shape.to[0]), Y(shape.to[1])];
        // The arrowhead is computed in screen space so it keeps its size and shape on a stretched view.
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const head = (a: number) => `${x2 - 10 * Math.cos(angle + a)},${y2 - 10 * Math.sin(angle + a)}`;
        return (
          <g key={i}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} {...stroke} />
            <polygon points={`${x2},${y2} ${head(0.4)} ${head(-0.4)}`} fill={color} />
            {caption((shape.from[0] + shape.to[0]) / 2, (shape.from[1] + shape.to[1]) / 2, shape.label, color, 'l')}
          </g>
        );
      }
      case 'line': {
        const [[x1, y1], [x2, y2]] = shape.through;
        // Extended far past the view on both sides; the SVG viewport clips it to the visible part.
        const k = (Math.abs(w) + Math.abs(h)) * 10 / Math.hypot(x2 - x1, y2 - y1);
        const a: XY = [x1 - (x2 - x1) * k, y1 - (y2 - y1) * k];
        const b: XY = [x2 + (x2 - x1) * k, y2 + (y2 - y1) * k];
        return (
          <g key={i}>
            <line x1={X(a[0])} y1={Y(a[1])} x2={X(b[0])} y2={Y(b[1])} {...stroke} strokeDasharray={shape.dashed ? '6 4' : undefined} />
            {caption(x2, y2, shape.label, color, 'l')}
          </g>
        );
      }
      case 'circle':
        return (
          <g key={i}>
            <ellipse
              cx={X(shape.center[0])}
              cy={Y(shape.center[1])}
              rx={shape.r * sx}
              ry={shape.r * sy}
              {...stroke}
              fill={shape.fill ? color : 'none'}
              fillOpacity={shape.fill ? 0.15 : undefined}
            />
            {caption(shape.center[0] + shape.r * Math.SQRT1_2, shape.center[1] + shape.r * Math.SQRT1_2, shape.label, color, 'l')}
          </g>
        );
      case 'polygon':
        return (
          <g key={i}>
            <polygon points={shape.points.map(P).join(' ')} {...stroke} fill={shape.fill ? color : 'none'} fillOpacity={shape.fill ? 0.15 : undefined} strokeLinejoin="round" />
            {caption(shape.points[0]![0], shape.points[0]![1], shape.label, color, 'l')}
          </g>
        );
      case 'polyline':
        return (
          <g key={i}>
            <polyline points={shape.points.map(P).join(' ')} {...stroke} strokeLinejoin="round" strokeLinecap="round" />
            {caption(shape.points.at(-1)![0], shape.points.at(-1)![1], shape.label, color, 'l')}
          </g>
        );
      case 'region':
        // Filled by the map layer, which holds the country outlines.
        return null;
      case 'text':
        return (
          <text key={i} x={X(shape.x)} y={Y(shape.y)} fill={shape.color === undefined ? 'var(--color-text-primary)' : color} fontSize={FONT} textAnchor="middle" dominantBaseline="middle">
            {shape.text}
          </text>
        );
      default: {
        const unreachable: never = shape;
        return unreachable;
      }
    }
  };

  const regions = content.shapes.filter((s): s is Extract<Shape, { kind: 'region' }> => s.kind === 'region');
  const named = regions.map((r) => r.label).filter(Boolean);
  const summary =
    content.description ??
    (geo
      ? t.figureMap(formatNumber(xMin), formatNumber(xMax), formatNumber(yMin), formatNumber(yMax), regions.length, named.join(', '))
      : t.figure(content.shapes.length, formatNumber(xMin), formatNumber(xMax), formatNumber(yMin), formatNumber(yMax)));
  const plot = { x: X(xMin), y: Y(yMax), width: X(xMax) - X(xMin), height: Y(yMin) - Y(yMax) };
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${height}`}
      width="100%"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`${label} : ${summary}`}
      style={{ maxHeight: maxHeight ?? HEIGHT[size] * (equalAspect ? 1.5 : 1), display: 'block', overflow: 'hidden' }}
    >
      {geo ? <GeoLayer X={X} Y={Y} plot={plot} regions={regions.map((r) => ({ iso: r.iso, color: markColor(r.color), label: r.label }))} /> : null}
      {background}
      {content.shapes.map(draw)}
    </svg>
  );
}
