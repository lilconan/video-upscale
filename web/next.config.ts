import { readFileSync } from "node:fs";
import type { NextConfig } from "next";

// A Cloudflare Pages build without the public site URL would publish localhost in robots.txt and the sitemap.
if (process.env.CF_PAGES === "1" && !process.env.NEXT_PUBLIC_SITE_URL) {
  throw new Error("Set NEXT_PUBLIC_SITE_URL in the Cloudflare Pages build settings.");
}

// scripts/copy-ort.mjs serves the runtime from public/ort/<version>/.
const ortVersion: string = JSON.parse(readFileSync("node_modules/onnxruntime-web/package.json", "utf8")).version;

const nextConfig: NextConfig = {
  // Static export for Cloudflare Pages: every page becomes a file in out/.
  output: "export",
  images: { unoptimized: true },
  env: { NEXT_PUBLIC_ORT_VERSION: ortVersion },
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
