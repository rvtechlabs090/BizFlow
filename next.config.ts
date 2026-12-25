import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // `next dev` would otherwise generate an untracked AGENTS.md (agent rules / upgrade notes).
  agentRules: false,
  experimental: { agentUpgrade: false, serverActions: { bodySizeLimit: "6mb" } },
  // The e2e run builds into its own directory so it cannot clash with a running `next dev`.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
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
