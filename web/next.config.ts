import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Load Anchor through Node (CommonJS) as the SDK expects; its ESM build has no default export.
  serverExternalPackages: ["@coral-xyz/anchor"],
  partialPrefetching: true,
  turbopack: {
    // The verifier is imported straight from ../sdk/src, so the whole repo is the root.
    root: path.join(import.meta.dirname, ".."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
