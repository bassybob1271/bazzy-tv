/** @type {import('next').NextConfig} */
// The browser only ever talks to this site's own address: /api/* is proxied to the shared
// Bazzy TV API (accounts, wallet, meetings). Meeting audio/video goes straight to LiveKit.
const API_INTERNAL_URL = process.env.API_INTERNAL_URL || "http://localhost:8000";

const nextConfig = {
  output: "standalone",
  reactStrictMode: true,
  skipTrailingSlashRedirect: true, // keep /api/v1/wallet/ intact for FastAPI
  async rewrites() {
    return [
      { source: "/api/:path*/", destination: `${API_INTERNAL_URL}/api/:path*/` },
      { source: "/api/:path*", destination: `${API_INTERNAL_URL}/api/:path*` },
    ];
  },
  async headers() {
    // Until Bazzy launches: keep it out of search engines. People with the link get in as usual. Remove at launch.
    // Let meeting pages use the camera, mic and screen; nothing else may.
    return [{ source: "/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex" }, { key: "Permissions-Policy", value: "camera=(self), microphone=(self), display-capture=(self)" }] }];
  },
};
module.exports = nextConfig;
