/** @type {import('next').NextConfig} */
// The browser only ever talks to this site's own address: /api/* is proxied to the
// FastAPI backend, so privacy browsers and ad blockers don't block cross-port calls.
const API_INTERNAL_URL = process.env.API_INTERNAL_URL || "http://localhost:8000";

const nextConfig = {
  output: "standalone",
  reactStrictMode: true,
  skipTrailingSlashRedirect: true, // keep /api/v1/wallet/ intact for FastAPI
  async headers() {
    // Until Bazzy launches: keep it out of search engines. People with the link get in as usual. Remove at launch.
    return [{ source: "/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex" }] }];
  },
  async rewrites() {
    return [
      // show posters saved as "/posters/x.jpg" live on Bazzy Live
      { source: "/posters/:path*", destination: `${process.env.NEXT_PUBLIC_BAZZY_LIVE_URL || "https://live.bazzy.tv"}/posters/:path*` },
      // keep a trailing slash (FastAPI routes like /api/v1/wallet/ need it)
      { source: "/api/:path*/", destination: `${API_INTERNAL_URL}/api/:path*/` },
      { source: "/api/:path*", destination: `${API_INTERNAL_URL}/api/:path*` },
    ];
  },
};
module.exports = nextConfig;
