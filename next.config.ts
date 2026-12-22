import type { NextConfig } from "next";
import { resolveAllowedDevOrigins } from "./lib/dev-origins";

// Standalone output is opt-in: the container build sets NEXT_OUTPUT=standalone,
// while the default `next build` stays unchanged.
// Hostnames for `next dev` when the browser origin differs from the bind address
// (for example a Tailscale MagicDNS name or LAN IP). Derived automatically from
// BETTER_AUTH_URL, with optional extras in ALLOWED_DEV_ORIGINS.
const allowedDevOrigins = resolveAllowedDevOrigins();

// Baseline protection for every response. The policy only covers embedding,
// plugins, base URLs and form targets, so it does not interfere with Next scripts.
const securityHeaders = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  ...(allowedDevOrigins.length > 0 ? { allowedDevOrigins } : {}),
};

export default nextConfig;
