import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Standalone is for the self-hosted Docker image only — Vercel ignores it
  // and produces a 404 on every route because the build artifacts land in
  // .next/standalone/ instead of where Vercel's runtime looks. The Dockerfile
  // sets BUILD_STANDALONE=1 so its build still gets the slim server.js.
  output: process.env.BUILD_STANDALONE === "1" ? "standalone" : undefined,
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;
