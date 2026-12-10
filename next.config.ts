import type { NextConfig } from 'next';

const EXPORT_CSS = ['./node_modules/@astryxdesign/core/src/reset.css', './node_modules/@astryxdesign/core/dist/astryx.css', './node_modules/@astryxdesign/theme-neutral/dist/theme.css'];

// sharp and its platform binaries (@img/sharp-<os>-<cpu>, @img/sharp-libvips-*): see images below.
const SHARP = ['./node_modules/sharp/**', './node_modules/@img/**'];

const nextConfig: NextConfig = {
  // Self-contained server bundle (.next/standalone) for the release archive.
  output: 'standalone',
  // No serverExternalPackages: every server dependency is bundled. An external package makes Turbopack
  // import it under a hashed alias resolved through .next/node_modules symlinks, which npm pack drops
  // from the published package (0.1.3: every /api/mcp request failed with ERR_MODULE_NOT_FOUND).
  // The MCP SDK reads the skills folder from SKILLS_DIR (process.cwd()), which bundling does not change.
  // scripts/package-release.mjs and scripts/smoke-package.mjs fail the release if one comes back.
  // The HTML export (and the LAN mirror, which renders the same page) reads the Astryx stylesheets
  // from node_modules at runtime to inline them: see src/lib/board/export-css.ts.
  outputFileTracingIncludes: {
    '/api/mcp': ['./skills/**/*'],
    '/api/boards/\\[id\\]/export': EXPORT_CSS,
    '/*': EXPORT_CSS,
  },
  // Local board data, reports and tooling folders never ship in a build. scripts/package-release.mjs
  // deletes the same folders from the release: change both lists together.
  outputFileTracingExcludes: { '*': ['./data/**', './coverage/**', './.tmp/**', './graft/**', './.claude/**', ...SHARP] },
  // The board renders no next/image, so the image optimizer (the only user of sharp) stays off and
  // sharp is not traced: its native binary would be the build machine's (linux-x64 on CI) only,
  // dead weight on Windows and macOS.
  images: { unoptimized: true },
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
