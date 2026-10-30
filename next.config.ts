import type { NextConfig } from "next";

// ponytail: cacheComponents off; every page is per-user (auth cookies), so prerendered shells buy little.
const nextConfig: NextConfig = {
  // Nothing should advertise the framework.
  poweredByHeader: false,
  // The service worker (public/sw.js): always the newest, so a fix reaches every device at once.
  async headers() {
    return [
      // Browser safety on every page. Deliberately not a full CSP: script-src needs nonce plumbing
      // through Next's inline bootstrap, and frame-ancestors already closes the framing risk.
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          // Repeats frame-ancestors: a later rule replaces the earlier rule's value for the same key.
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'; frame-ancestors 'none'" },
        ],
      },
    ];
  },
  // Team overview became two pages (24 Oct 2026): its links still work, the period (?p=, ?from&to) carried along.
  async redirects() {
    return [
      { source: "/overview", destination: "/deadlines", permanent: false },
      { source: "/overview/:id", destination: "/kpi/:id", permanent: false },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
