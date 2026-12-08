import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The container image runs the self-contained server in .next/standalone.
  output: "standalone",
  // The app has no home page: everyone starts at the login screen.
  async redirects() {
    return [{ source: "/", destination: "/login", permanent: false }];
  },
};

export default nextConfig;
