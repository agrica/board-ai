import type { MetadataRoute } from 'next';
import { PROTOCOL } from './open/protocol';
import { THEME_COLORS } from './theme-colors';

const png = (src: string, size: number, purpose: 'any' | 'maskable') => ({ src, sizes: `${size}x${size}`, type: 'image/png', purpose });

/**
 * Makes the board an installed Windows app (Edge or Chrome "Install app"): a Start menu entry and its own window.
 * public/icons/*.png are rendered from src/app/icon.svg (Windows wants raster icons for the Start menu, the taskbar
 * and notifications); the maskable ones keep the glyph inside the safe circle on a full-bleed background.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    // Stable identity: the browser keys the installed app on this, whatever start_url later becomes.
    id: '/',
    name: 'Board AI',
    short_name: 'Board AI',
    description: "Tableau d'affichage local piloté par MCP",
    lang: 'fr',
    dir: 'ltr',
    start_url: '/',
    scope: '/',
    // No window-controls-overlay: the top bars are Astryx TopNavs that do not reserve the title bar area.
    display: 'standalone',
    background_color: THEME_COLORS.light,
    theme_color: THEME_COLORS.light,
    categories: ['productivity', 'utilities'],
    icons: [
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
      png('/icons/icon-192.png', 192, 'any'),
      png('/icons/icon-512.png', 512, 'any'),
      png('/icons/maskable-192.png', 192, 'maskable'),
      png('/icons/maskable-512.png', 512, 'maskable'),
    ],
    // Opening the app again (Start menu, a web+board: link, a shortcut) focuses the window already open; the page
    // then follows the launch URL itself (launchQueue, see src/components/board/register-sw.ts).
    launch_handler: { client_mode: ['focus-existing', 'auto'] },
    // Static only: the boards change, the list of them does not move.
    shortcuts: [
      {
        name: 'Tous les tableaux',
        short_name: 'Tableaux',
        description: 'La liste des tableaux locaux',
        url: '/',
        icons: [png('/icons/icon-192.png', 192, 'any')],
      },
    ],
    // web+board://<board>[#<card>] links open the board in the app; /open checks the ids (src/app/open/route.ts).
    protocol_handlers: [{ protocol: PROTOCOL, url: '/open?url=%s' }],
  };
}
