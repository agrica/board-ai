import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server bundle (.next/standalone) for the release archive.
  output: 'standalone',
  // The MCP SDK reads the skills folder from disk at runtime: keep it a plain Node dependency.
  serverExternalPackages: ['@modelcontextprotocol/server'],
  outputFileTracingIncludes: { '/api/mcp': ['./skills/**/*'] },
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
          // trick clicks on it (clickjacking). XFO for old browsers, CSP frame-ancestors for current ones.
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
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
