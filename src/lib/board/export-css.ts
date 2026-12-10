import 'server-only';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The Astryx stylesheet an HTML export inlines: the reset, the token defaults (the ":root" rules of
 * astryx.css, without its 300 KB of component classes the export does not use) and the neutral
 * theme the app uses. Read from node_modules at runtime; next.config.ts traces these files into
 * the release. The theme's web fonts are left out (the file would need them base64-inlined), so
 * an export uses the system fallback fonts of the theme's font stacks.
 */

const FILES = {
  reset: ['@astryxdesign', 'core', 'src', 'reset.css'],
  astryx: ['@astryxdesign', 'core', 'dist', 'astryx.css'],
  theme: ['@astryxdesign', 'theme-neutral', 'dist', 'theme.css'],
} as const;

/** The custom property rules of astryx.css (lines like ":root, .x1kvdh9l{--spacing-4:1rem;...}"), in its base layer. */
export function tokenRules(astryx: string): string {
  const rules = astryx.split('\n').filter((line) => /^\s*:root\b[^{]*\{\s*--/.test(line));
  return '@layer astryx-base {\n' + rules.join('\n') + '\n}';
}

let cached: string | undefined;

/** The inlined stylesheet; an unreadable file is left out (the export stays readable, only plainer). */
export function exportCss(modules?: string): string {
  if (cached !== undefined && modules === undefined) return cached;
  const root = modules ?? path.join(/*turbopackIgnore: true*/ process.cwd(), 'node_modules');
  const read = (parts: readonly string[]) => {
    try {
      return readFileSync(path.join(/*turbopackIgnore: true*/ root, ...parts), 'utf8');
    } catch (error) {
      console.error('[board] export stylesheet unavailable:', (error as Error).message);
      return '';
    }
  };
  const css = ['@layer reset, astryx-base, astryx-theme;', read(FILES.reset), tokenRules(read(FILES.astryx)), read(FILES.theme)].join('\n');
  if (modules === undefined) cached = css;
  return css;
}
