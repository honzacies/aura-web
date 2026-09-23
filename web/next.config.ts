import type { NextConfig } from "next";

// Rewrites se zapečou při buildu - v Dockeru nastavuje Dockerfile.
const API = process.env.API_INTERNAL_URL ?? "http://localhost:8080";

const nextConfig: NextConfig = {
  // výchozích 30 s nečinnosti by utnulo pomalý HLS stream
  experimental: { proxyTimeout: 5 * 60_000 },
  async rewrites() {
    return ["/download", "/stream", "/status", "/api/tool-suite"].map((path) => ({
      source: path,
      destination: `${API}${path}`,
    }));
  },
};

export default nextConfig;
