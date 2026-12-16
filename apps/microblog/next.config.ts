import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname, "../../"),
  images: {
    unoptimized: true,
  },
  transpilePackages: [
    "taiinet",
    "@taiinet/core",
    "@taiinet/crypto",
    "@taiinet/rbac",
    "@taiinet/media",
    "@taiinet/storage",
    "@taiinet/mesh",
    "@taiinet/vercel",
  ],
};

export default nextConfig;
