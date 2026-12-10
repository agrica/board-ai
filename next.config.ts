import type { NextConfig } from 'next';

const EXPORT_CSS = ['./node_modules/@astryxdesign/core/src/reset.css', './node_modules/@astryxdesign/core/dist/astryx.css', './node_modules/@astryxdesign/theme-neutral/dist/theme.css'];

const nextConfig: NextConfig = {
  // Self-contained server bundle (.next/standalone) for the release archive.
  output: 'standalone',
  // The MCP SDK reads the skills folder from disk at runtime: keep it a plain Node dependency.
  serverExternalPackages: ['@modelcontextprotocol/server'],
  // The HTML export (and the LAN mirror, which renders the same page) reads the Astryx stylesheets
  // from node_modules at runtime to inline them: see src/lib/board/export-css.ts.
  outputFileTracingIncludes: {
    '/api/mcp': ['./skills/**/*'],
    '/api/boards/\\[id\\]/export': EXPORT_CSS,
    '/*': EXPORT_CSS,
  },
  // Local board data, reports and tooling folders never ship in a build. scripts/package-release.mjs
  // deletes the same folders from the release: change both lists together.
  outputFileTracingExcludes: { '*': ['./data/**', './coverage/**', './.tmp/**', './graft/**', './.claude/**'] },
  devIndicators: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          // The board has no login: another page must not be able to frame it and disguise it or
          // trick clicks on it (clickjacking). XFO for old browsers; current ones follow CSP
          // frame-ancestors, part of the full policy src/proxy.ts sets with a per-request nonce.
          // No CSP here: a second header would be enforced too and could only make it stricter.
          { key: 'X-Frame-Options', value: 'DENY' },
          // Board content is user data: never let a browser reinterpret a JSON or text response as HTML/script.
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // Board URLs name local boards; links in cards must not leak them to outside sites.
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ];
  },
};

export default nextConfig;
