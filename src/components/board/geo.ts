/** Map projections for figure cards with view.geo; positions in degrees in, "projected degrees" out. */
export type Projection = 'equirect' | 'mercator';

const RAD = Math.PI / 180;
/** Web maps stop at about 85° where Mercator runs to infinity; clamping keeps polar rings finite. */
const MERCATOR_LIMIT = 85.0511;

/** Projected y of a latitude: identity for equirectangular, Mercator scaled so the equator keeps 1° = 1 unit. */
export function projectLat(lat: number, projection: Projection): number {
  if (projection === 'equirect') return lat;
  const phi = Math.max(-MERCATOR_LIMIT, Math.min(MERCATOR_LIMIT, lat)) * RAD;
  return Math.log(Math.tan(Math.PI / 4 + phi / 2)) / RAD;
}
