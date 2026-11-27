import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // No sharp (LGPL-3.0, excluded in pnpm-workspace.yaml): images are served as uploaded.
  images: { unoptimized: true },
  // Workspace packages ship TypeScript sources.
  transpilePackages: ['@lavin/ui', '@lavin/i18n'],
  // Linting runs repo-wide (`pnpm lint`), not inside the Next build.
  eslint: { ignoreDuringBuilds: true },
};

export default config;
