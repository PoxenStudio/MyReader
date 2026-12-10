import withSerwistInit from '@serwist/next';
import withBundleAnalyzer from '@next/bundle-analyzer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const isDev = process.env['NODE_ENV'] === 'development';
const appPlatform = process.env['NEXT_PUBLIC_APP_PLATFORM'];
// The self-hosted embedded deployment (NEXT_PUBLIC_DISABLE_LOCAL_DB=true, see
// document/MyReader_Embedded_WebApp.md) is server-backed: books, covers and
// dictionary lookups all come from the host. Its service worker's `/reader`
// page cache (`client-pages`: NetworkFirst, 3s network timeout, one-year
// expiry, one cache key for every /reader/* page) served stale app shells
// after each deploy, which reads as "the fix never landed". An offline shell
// buys nothing here, so the embedded build ships without the PWA.
const isEmbeddedStandalone = process.env['NEXT_PUBLIC_DISABLE_LOCAL_DB'] === 'true';

if (isDev) {
  const { initOpenNextCloudflareForDev } = await import('@opennextjs/cloudflare');
  initOpenNextCloudflareForDev();
}

// MyBooks Desktop: force `output: 'export'` while keeping
// NEXT_PUBLIC_APP_PLATFORM=web (same-origin /api/mybooks/* compat layer),
// served as plain HTML/JS by the Python backend instead of a Node server.
const staticExport = process.env['NEXT_OUTPUT_EXPORT'] === 'true' && !isDev;
const exportOutput = (appPlatform !== 'web' && !isDev) || staticExport;
// Self-hosted Docker deployments (see document/MyReader_Embedded_WebApp.md)
// build with `pnpm build-web-standalone`, which sets this via .env.docker.
// Standalone output traces the actually-imported dependency graph into
// `.next/standalone/node_modules`, so the container doesn't need the full
// pnpm workspace (or a node_modules built on a matching OS/arch) copied in —
// just `.next/standalone`, `.next/static`, and `public/`. Cloudflare's
// `opennextjs-cloudflare build` never sets this flag, so it's unaffected.
const standaloneOutput = !exportOutput && process.env['NEXT_OUTPUT_STANDALONE'] === 'true';

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Ensure Next.js uses SSG instead of SSR
  // https://nextjs.org/docs/pages/building-your-application/deploying/static-exports
  // Self-hosted Docker deployments opt into a self-contained `.next/standalone`
  // tree (see document/MyReader_Embedded_WebApp.md); all other web builds fall
  // back to the default server output.
  output: exportOutput ? 'export' : standaloneOutput ? 'standalone' : undefined,
  // Emit browser source maps for the Tauri export build so Sentry can
  // symbolicate crashes. `scripts/upload-sourcemaps.mjs` uploads them after the
  // build and strips the .map files, so they never ship inside the app bundle.
  productionBrowserSourceMaps: exportOutput && !staticExport,
  ...(standaloneOutput
    ? {
        outputFileTracingRoot: path.join(__dirname, '..'),
        // The user-settings route reads a runtime-computed path, so tracing
        // pulls in every JSON under the project root; these are build/test-only.
        outputFileTracingExcludes: {
          '/*': [
            'data/**',
            'src-tauri/**',
            'out/**',
            'e2e/**',
            'workers/**',
            'src/data/demo/**',
            'skills-lock.json',
            'release-notes.json',
            'components.json',
            'tsconfig.json',
          ],
        },
      }
    : {}),
  pageExtensions: exportOutput ? ['jsx', 'tsx'] : ['js', 'jsx', 'ts', 'tsx'],
  // Note: This feature is required to use the Next.js Image component in SSG mode.
  // See https://nextjs.org/docs/messages/export-image-api for different workarounds.
  images: {
    unoptimized: true,
  },
  devIndicators: false,
  experimental: {
    // Dev caching is on by default since Next 16.1. We deliberately do NOT
    // enable Turbopack's build cache (turbopackFileSystemCacheForBuild, beta):
    // a build interrupted mid-compile leaves a partial cache that the next
    // build mishandles, fanning out workers until it exhausts RAM.
    turbopackFileSystemCacheForDev: true,
  },
  // Configure assetPrefix or else the server won't properly resolve your assets.
  assetPrefix: '',
  reactStrictMode: true,
  serverExternalPackages: ['isows'],
  // Static entry is a stale LAN IP from a prior network; keep it as a
  // harmless fallback and additionally allow whatever IP tauri-cli picked
  // for `--host <ip>` this run (forwarded via TAURI_DEV_HOST, see layout.tsx).
  allowedDevOrigins: [
    '192.168.2.120',
    ...(process.env['TAURI_DEV_HOST'] ? [process.env['TAURI_DEV_HOST']] : []),
  ],
  webpack: (config, { isServer }) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      nunjucks: 'nunjucks/browser/nunjucks.js',
      // `js-mdict` is consumed as TS source via tsconfig paths from
      // `packages/js-mdict/src/`; its sources `import 'fflate'` directly.
      // Without an alias, webpack walks up from that source location and
      // can't find fflate (only installed in this app's node_modules).
      fflate: path.resolve(__dirname, 'node_modules/fflate'),
      ...(appPlatform !== 'web' ? { '@tursodatabase/database-wasm': false } : {}),
      ...(isServer && appPlatform === 'web'
        ? { '@readest/turso-database-wasm/webpack': false, 'jieba-wasm': false }
        : {}),
    };
    return config;
  },
  turbopack: {
    resolveAlias: {
      nunjucks: 'nunjucks/browser/nunjucks.js',
      // Turbopack rejects absolute paths in resolveAlias ("server relative
      // imports not implemented") — use a project-relative path.
      fflate: './node_modules/fflate',
      ...(appPlatform !== 'web' ? { '@tursodatabase/database-wasm': './src/utils/stub.ts' } : {}),
    },
  },
  transpilePackages: [
    'ai',
    'ai-sdk-ollama',
    '@ai-sdk/react',
    '@assistant-ui/react',
    '@assistant-ui/react-ai-sdk',
    '@assistant-ui/react-markdown',
    'streamdown',
    ...(isDev
      ? []
      : [
          'i18next-browser-languagedetector',
          'react-i18next',
          'i18next',
          '@tauri-apps',
          'highlight.js',
          'foliate-js',
          'marked',
        ]),
  ],
  async rewrites() {
    // Static export emits no server to apply rewrites; the Python static
    // server handles `/reader/:ids` -> `/reader?ids=`.
    if (staticExport) return [];
    return [
      {
        source: '/reader/:ids',
        destination: '/reader?ids=:ids',
      },
      {
        source: '/o/book/:hash/annotation/:id',
        destination: '/o?book=:hash&note=:id',
      },
      {
        source: '/s/:token',
        destination: '/s?token=:token',
      },
    ];
  },
  async headers() {
    // Static export emits no server to apply headers; the Python static
    // server sets Cache-Control for /_next/static and HTML revalidation.
    if (staticExport) return [];
    return [
      {
        source: '/.well-known/apple-app-site-association',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/json',
          },
        ],
      },
      {
        // The reader entry pages are prerendered, and `next start` serves them
        // with `Cache-Control: s-maxage=31536000` — fine on deploys that purge
        // (Readest's Cloudflare), but on a self-hosted box behind an
        // unpurgeable reverse proxy it pins browsers to the previous build.
        // The HTML must revalidate; the hashed `/_next/static` assets above
        // stay immutable.
        source: '/reader/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'private, no-cache, max-age=0, must-revalidate',
          },
        ],
      },
      {
        source: '/readerx/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'private, no-cache, max-age=0, must-revalidate',
          },
        ],
      },
      {
        source: '/_next/static/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: isDev
              ? 'public, max-age=0, must-revalidate'
              : 'public, max-age=31536000, immutable',
          },
        ],
      },
    ];
  },
};

const pwaDisabled = isDev || appPlatform !== 'web' || isEmbeddedStandalone;

const withPWA = pwaDisabled
  ? (config) => config
  : withSerwistInit({
      swSrc: 'src/sw.ts',
      swDest: 'public/sw.js',
      cacheOnNavigation: true,
      reloadOnOnline: true,
      disable: false,
      register: true,
      scope: '/',
    });

const withAnalyzer = withBundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
});

export default withPWA(withAnalyzer(nextConfig));
