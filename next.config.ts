import type { NextConfig } from "next";

// One id per deployment: the commit on Vercel, otherwise the build time.
// The service worker and the update check key off it so a new deploy is
// picked up immediately instead of waiting on a manual cache bump.
const APP_VERSION =
  process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ||
  process.env.VERCEL_DEPLOYMENT_ID ||
  Date.now().toString(36);

// Sent on every response. No script-src rule: the app runs its own inline
// start-up scripts and API.Bible's FUMS tracker, so only the rules that can't
// break a page are set here.
const BASE_CSP = "object-src 'none'; base-uri 'self'; form-action 'self'";
const SECURITY_HEADERS = [
  // Browsers only ever use HTTPS for this site after the first visit.
  { key: "Strict-Transport-Security", value: "max-age=63072000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Content-Security-Policy", value: BASE_CSP },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: {
    NEXT_PUBLIC_APP_VERSION: APP_VERSION,
    // NIV (API.Bible) becomes the main English Bible once its key is set.
    // Only whether a key exists is exposed, never the key itself.
    NEXT_PUBLIC_NIV_ENABLED: process.env.API_BIBLE_KEY ? "1" : "",
  },
  // Vercel serverless functions do NOT have `public/` on disk by default.
  // Trace the bundled offline packs into the API lambdas so the DB-less
  // fallbacks keep working in production.
  outputFileTracingIncludes: {
    "/api/*": ["./public/bible/**/*.json"],
  },
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      {
        // No other site may put the app inside a frame (clickjacking).
        // (Same header key as above: the later rule wins, so repeat BASE_CSP.)
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: `${BASE_CSP}; frame-ancestors 'none'` },
        ],
      },
      {
        // Bundled offline Bible packs are immutable — cache them aggressively.
        source: "/bible/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        // Always revalidate so a new icon/name/colour shows on the next load.
        source: "/manifest.webmanifest",
        headers: [{ key: "Cache-Control", value: "no-cache" }],
      },
      {
        source: "/icons/:path*",
        headers: [{ key: "Cache-Control", value: "no-cache" }],
      },
      {
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache" }],
      },
    ];
  },
};

export default nextConfig;
