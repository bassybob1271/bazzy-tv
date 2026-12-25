/** @type {import('next').NextConfig} */
// The browser only ever talks to this site's own address: /api/* is proxied to the
// FastAPI backend, so privacy browsers and ad blockers don't block cross-port calls.
const API_INTERNAL_URL = process.env.API_INTERNAL_URL || "http://localhost:8001";
// Live HLS from MediaMTX (the ATEM feed), served under this site's /hls/
const MEDIAMTX_INTERNAL_URL = process.env.MEDIAMTX_INTERNAL_URL || "http://localhost:8888";
// Phone cameras from the browser (WebRTC / WHIP, app/phone/BrowserCam.tsx): MediaMTX's WebRTC port, same host
// The quality ladder (1080/720/480, abr-serve.py beside MediaMTX), under /hls/abr/
const ABR_INTERNAL_URL = process.env.ABR_INTERNAL_URL || MEDIAMTX_INTERNAL_URL.replace(/:8888(\/|$)/, ":8899$1");
const MEDIAMTX_WEBRTC_INTERNAL_URL = process.env.MEDIAMTX_WEBRTC_INTERNAL_URL || MEDIAMTX_INTERNAL_URL.replace(/:8888(\/|$)/, ":8889$1");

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
      // keep a trailing slash (FastAPI routes like /api/v1/wallet/ need it)
      { source: "/api/:path*/", destination: `${API_INTERNAL_URL}/api/:path*/` },
      { source: "/api/:path*", destination: `${API_INTERNAL_URL}/api/:path*` },
      { source: "/hls/abr/:path*", destination: `${ABR_INTERNAL_URL}/:path*` },
      { source: "/hls/:path*", destination: `${MEDIAMTX_INTERNAL_URL}/:path*` },
      { source: "/whip/:path*", destination: `${MEDIAMTX_WEBRTC_INTERNAL_URL}/:path*` },
    ];
  },
};
module.exports = nextConfig;
