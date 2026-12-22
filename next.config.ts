import type { NextConfig } from "next";

const SERVERLESS_CHROMIUM = "./node_modules/@sparticuz/chromium/bin/**";

const nextConfig: NextConfig = {
  logging: {
    // In development, Next.js logs every Server Action call with its
    // arguments, which would print the sign-in password (AUTH-1), API keys
    // and profile data in the terminal.
    serverFunctions: false,
  },
  // PDF rendering (src/lib/pdf/render.ts) launches playwright-core, which reads
  // its browsers.json by a computed path that Vercel's file tracing can't
  // follow, so that one file goes into every function. Chromium itself
  // (@sparticuz/chromium, src/lib/pdf/browser-launch.ts) is unpacked from brotli
  // files at run time, which tracing can't see either, so it goes only into the
  // functions that print PDFs (ADR-0007): the PDF route, the public tailor
  // endpoint, the render route that every background render of the Latest
  // resume is handed to (#62: profile edits and Visitors' 503s queue it from
  // functions that have no Chromium), the automatic portfolio sync endpoint
  // (which re-renders the Latest resume synchronously), the application page
  // (which sends PDFs by e-mail) and Settings (Download all PDFs).
  outputFileTracingIncludes: {
    "/**": ["./node_modules/playwright-core/browsers.json"],
    "/api/content-source/sync": [SERVERLESS_CHROMIUM],
    "/api/internal/render-latest-resume": [SERVERLESS_CHROMIUM],
    "/api/pdf": [SERVERLESS_CHROMIUM],
    "/api/public/tailor": [SERVERLESS_CHROMIUM],
    "/applications/**": [SERVERLESS_CHROMIUM],
    "/settings": [SERVERLESS_CHROMIUM],
    // Onboarding creates the tables itself (src/lib/setup/migrate.ts).
    "/setup": ["./prisma/migrations/**/*.sql"],
  },
  // Route keys match as substrings, so "/api/pdf" and "/api/public/tailor"
  // reach their "[id]" downloads too; those only read the Blob store, so
  // they're taken back out.
  outputFileTracingExcludes: {
    "/api/pdf/\\[id\\]": [SERVERLESS_CHROMIUM],
    "/api/public/tailor/\\[id\\]": [SERVERLESS_CHROMIUM],
  },
  poweredByHeader: false,
  // Nothing uses next/image: photos are data URLs, drawn as they are. Without
  // this, /_next/image still answers anyone, signed in or not, and it's where
  // Next.js has had its worst advisories (CVE-2026-96889, CVE-2026-119347).
  images: { unoptimized: true },
  // The calendar moved onto the dashboard (E15-6). The query goes along, so
  // an old link's ?date= opens that day there.
  async redirects() {
    return [{ source: "/calendar", destination: "/", permanent: false }];
  },
  // The Claude connector's sign-in metadata (#221, src/lib/connector/oauth.ts),
  // at the addresses OAuth clients look for it, with or without the resource's path.
  async rewrites() {
    return [
      { source: "/.well-known/oauth-authorization-server", destination: "/api/oauth/metadata" },
      { source: "/.well-known/oauth-authorization-server/:path*", destination: "/api/oauth/metadata" },
      { source: "/.well-known/oauth-protected-resource", destination: "/api/oauth/protected-resource" },
      { source: "/.well-known/oauth-protected-resource/:path*", destination: "/api/oauth/protected-resource" },
    ];
  },
  // On every response (E11-5); the Content-Security-Policy comes from the
  // proxy, since it needs a nonce per request. HSTS is left to the reverse
  // proxy that serves HTTPS.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Links to postings don't tell job sites which application you opened.
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
        ],
      },
      // Nothing may frame Dossier Air, except two addresses: the Public resume's
      // PDFs, /api/public/resume and /api/public/tailor/[id] (#21), which the
      // Owner's Allowed sites show in an iframe. They don't get this header,
      // and send a frame-ancestors of their own (publicApi's `frameable`,
      // src/lib/public-resume/framing.ts), so a change here needs one there.
      {
        source: "/:path((?!api/public/resume$|api/public/tailor/[^/]+$).*)",
        headers: [{ key: "X-Frame-Options", value: "DENY" }],
      },
      // Browsers ignore COOP over plain HTTP (except on localhost) and say so
      // in the console, so it's only sent behind HTTPS.
      {
        source: "/:path*",
        has: [{ type: "header", key: "x-forwarded-proto", value: "https" }],
        headers: [{ key: "Cross-Origin-Opener-Policy", value: "same-origin" }],
      },
    ];
  },
};

export default nextConfig;
