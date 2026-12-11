import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@drivevision/core"],
  serverExternalPackages: ["pg"]
};

export default nextConfig;
