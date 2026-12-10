'use client';

import { useId } from 'react';
import countries from './geo-countries.json';

/** Natural Earth 1:110m countries, vendored: rings are flat [lon, lat, lon, lat, …] arrays rounded to 0.01°. */
type Country = { iso: string; name: string; polygons: number[][][] };
const COUNTRIES = (countries as { countries: Country[] }).countries;
const BY_ISO = new Map(COUNTRIES.map((c) => [c.iso, c]));

type Region = { iso: string; color: string; label?: string };
type Plot = { x: number; y: number; width: number; height: number };

function pathOf(country: Country, X: (lon: number) => number, Y: (lat: number) => number): string {
  let d = '';
  for (const polygon of country.polygons) {
    for (const ring of polygon) {
      for (let i = 0; i < ring.length; i += 2) d += `${i === 0 ? 'M' : 'L'}${X(ring[i]!).toFixed(1)},${Y(ring[i + 1]!).toFixed(1)}`;
      d += 'Z';
    }
  }
  return d;
}

/** Where a country's label goes: the center of the bounding box of its largest polygon (mainland, not islands). */
export function labelPoint(country: Country): [number, number] {
  let best: [number, number] = [0, 0];
  let bestArea = -1;
  for (const polygon of country.polygons) {
    const ring = polygon[0]!;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < ring.length; i += 2) {
      x0 = Math.min(x0, ring[i]!);
      x1 = Math.max(x1, ring[i]!);
      y0 = Math.min(y0, ring[i + 1]!);
      y1 = Math.max(y1, ring[i + 1]!);
    }
    const area = (x1 - x0) * (y1 - y0);
    if (area > bestArea) {
      bestArea = area;
      best = [(x0 + x1) / 2, (y0 + y1) / 2];
    }
  }
  return best;
}

/**
 * Country outlines under a figure's shapes, clipped to the plot, with "region" shapes filled. A code the map does not
 * know draws nothing rather than failing: the schema only checks the format of the code.
 */
export function GeoLayer({ X, Y, plot, regions }: { X: (lon: number) => number; Y: (lat: number) => number; plot: Plot; regions: Region[] }) {
  const clip = useId();
  const fills = new Map(regions.map((r) => [r.iso, r]));
  return (
    <g clipPath={`url(#${clip})`} data-geo="countries">
      <clipPath id={clip}>
        <rect x={plot.x} y={plot.y} width={plot.width} height={plot.height} />
      </clipPath>
      {COUNTRIES.map((country) => {
        const region = fills.get(country.iso);
        return (
          <path
            key={country.iso}
            d={pathOf(country, X, Y)}
            fill={region ? region.color : 'var(--color-background-muted)'}
            fillOpacity={region ? 0.55 : 1}
            fillRule="evenodd"
            stroke="var(--color-border)"
            strokeWidth={0.5}
            data-iso={country.iso}
          >
            <title>{region?.label ? `${country.name} : ${region.label}` : country.name}</title>
          </path>
        );
      })}
      {regions.map((region) => {
        const country = BY_ISO.get(region.iso);
        if (!country || !region.label) return null;
        const [lon, lat] = labelPoint(country);
        return (
          <text key={`l${region.iso}`} x={X(lon)} y={Y(lat)} fill="var(--color-text-primary)" fontSize={11} textAnchor="middle" dominantBaseline="middle">
            {region.label}
          </text>
        );
      })}
    </g>
  );
}
