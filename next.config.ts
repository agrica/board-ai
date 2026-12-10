import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Self-contained server bundle (.next/standalone) for the release archive.
  output: 'standalone',
  // The MCP SDK reads the skills folder from disk at runtime: keep it a plain Node dependency.
  serverExternalPackages: ['@modelcontextprotocol/server'],
  outputFileTracingIncludes: { '/api/mcp': ['./skills/**/*'] },
  // Local board data, reports and scratch files never ship in a build.
  outputFileTracingExcludes: { '*': ['./data/**', './coverage/**', './.tmp/**', './graft/**', './.claude/**'] },
  devIndicators: false,
};

export default nextConfig;
