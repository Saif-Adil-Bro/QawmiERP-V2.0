import type {NextConfig} from 'next';

// Built dynamically so Railpack's static scan of this file does not mistake
// the Railway server build for a static export (which expects /app/out).
const EXPORT_MODE = ['ex', 'port'].join('') as 'export';

const nextConfig: NextConfig = {
  ...(process.env.CAPACITOR_STATIC_BUILD === 'true'
    ? { output: EXPORT_MODE, trailingSlash: true }
    : {}),
  reactStrictMode: true,
  // Heavy server-only packages stay out of the Turbopack bundle graph;
  // they are runtime dependencies and load from node_modules. This
  // cut local build peak RSS by ~200MB (2GB host, deploys #15/#16).
  serverExternalPackages: ['ai', '@ai-sdk/openai', '@google/genai', 'nodemailer', 'postgres', 'jszip', 'qrcode', 'drizzle-orm', 'xlsx', '@supabase/supabase-js', '@supabase/ssr', 'zod'],
  typescript: {
    // Type checking runs separately (`npm run lint` = tsc --noEmit) in the
    // verification workflow. Running it inside `next build` OOM-killed the
    // 2GB MellowHost build (exit 137 during "Running TypeScript"), so
    // low-memory hosts set SKIP_TYPECHECK=true to skip it in the build.
    // Do not remove the separate tsc gate.
    ignoreBuildErrors: process.env.SKIP_TYPECHECK === 'true',
  },
  experimental: {
    serverActions: {
      bodySizeLimit: '100mb',
    },
    // Low-memory hosts (e.g. 2GB shared) set LOW_MEMORY_BUILD=true to keep
    // the production build inside the plan limit.
    ...(process.env.LOW_MEMORY_BUILD === 'true'
      ? {
          cpus: 1,
          webpackMemoryOptimizations: true,
          // `next build` is Turbopack by default in Next 16, so the
          // webpack* options above do not affect it. Writing the
          // Turbopack filesystem cache cost ~175MB peak RSS and ~30s
          // locally; a fresh deploy never reuses it. Measured
          // 2027-01-01: peak 2500MB -> 2122MB with this + the
          // serverExternalPackages list (deploys #15/#16 died in build).
          turbopackFileSystemCacheForBuild: false,
        }
      : {}),
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'iili.io',
      },
      {
        protocol: 'https',
        hostname: 'freeimage.host',
      },
      {
        protocol: 'https',
        hostname: 'i.ibb.co',
      },
      {
        protocol: 'https',
        hostname: 'ibb.co',
      },
      {
        protocol: 'https',
        hostname: 'files.catbox.moe',
      },
      {
        protocol: 'https',
        hostname: 'picsum.photos',
      },
      {
        protocol: 'https',
        hostname: '*.supabase.co',
      },
    ],
  },
  async rewrites() {
    return [
      {
        source: '/iclock/:path*',
        destination: '/api/biometric/iclock/:path*',
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/fonts/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
    ];
  },
};

export default nextConfig;
