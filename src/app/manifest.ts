import type { MetadataRoute } from 'next';

/**
 * Lets the board be installed as a standalone window (a wall screen, a pinned dashboard). Colors are left to the
 * browser: the theme decides them, and a fixed value here would clash with a dark system theme.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Board AI',
    short_name: 'Board AI',
    description: "Tableau d'affichage local piloté par MCP",
    lang: 'fr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  };
}
