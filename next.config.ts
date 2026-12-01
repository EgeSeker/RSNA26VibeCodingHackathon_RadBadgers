import type { NextConfig } from "next";

// Cache Components and Partial Prefetching (create-next-app defaults) are off on
// purpose: the app serves an in-memory store that browsers poll every second,
// and Cache Components would prerender GET routes and [param] pages at build
// time. See docs/DECISIONS.md.
const nextConfig: NextConfig = {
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
