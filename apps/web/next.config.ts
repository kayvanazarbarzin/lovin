import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  // Browser tests run a second dev server beside the style guide one, each with its own build dir.
  distDir: process.env['NEXT_DIST_DIR'] ?? '.next',
  reactStrictMode: true,
  // No sharp (LGPL-3.0, excluded in pnpm-workspace.yaml): images are served as uploaded.
  images: { unoptimized: true },
  // One Node instance for every layer: the BFF caches its OIDC configuration on globalThis, and
  // openid-client checks it with instanceof, so a page-layer copy must equal the route-layer copy.
  serverExternalPackages: ['openid-client', 'jose', 'ioredis', '@opentelemetry/sdk-node'],
  // Workspace packages ship TypeScript sources.
  transpilePackages: ['@lavin/ui', '@lavin/i18n'],
  // Linting runs repo-wide (`pnpm lint`), not inside the Next build.
  eslint: { ignoreDuringBuilds: true },
};

export default config;
