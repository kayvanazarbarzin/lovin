import type { NextConfig } from 'next';

// Response headers of every page and asset (T-417, ZAP baseline). The CSP only closes framing,
// <base> and plugins: script/style/img sources need a per-request nonce for Next's inline
// bootstrap scripts and the deployment's object-store origin, a follow-up (DECISIONS 2026-12-10).
const SECURITY_HEADERS = [
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'geolocation=(), payment=(), usb=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
];

const config: NextConfig = {
  poweredByHeader: false,
  headers: async () => [{ source: '/:path*', headers: SECURITY_HEADERS }],
  // Browser tests serve one shared production build (`.next-e2e`); the audit specs build their own.
  distDir: process.env['NEXT_DIST_DIR'] ?? '.next',
  reactStrictMode: true,
  // No sharp (LGPL-3.0, excluded in pnpm-workspace.yaml): images are served as uploaded.
  images: { unoptimized: true },
  // One Node instance for every layer: the BFF caches its OIDC configuration on globalThis, and
  // openid-client checks it with instanceof, so a page-layer copy must equal the route-layer copy.
  serverExternalPackages: ['openid-client', 'jose', 'ioredis', '@opentelemetry/sdk-node'],
  // Workspace packages ship TypeScript sources.
  transpilePackages: ['@lavin/ui', '@lavin/i18n', '@lavin/settings'],
  // `next dev` writes no AGENTS.md of its own (the repo has one), and neither it nor a build goes
  // online to look for a newer Next: known faults are found by `pnpm audit:security` in CI.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
