// Copies the onnxruntime-web runtime into public/ort/<version>/ so the site serves it itself (no CDN),
// as PixelUp does. The version in the path lets public/_headers cache these files for good; next.config.ts
// passes the same version to lib/upscaler.ts. The JSEP build covers both WebGPU and the CPU (wasm) fallback,
// and at 1.20.1 its wasm (21.7MB) stays under Cloudflare Pages' 25MiB per-file limit (1.31's is 29.5MB).
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";

const FILES = ["ort.webgpu.min.mjs", "ort-wasm-simd-threaded.jsep.mjs", "ort-wasm-simd-threaded.jsep.wasm"];
const { version } = JSON.parse(readFileSync("node_modules/onnxruntime-web/package.json", "utf8"));

rmSync("public/ort", { recursive: true, force: true });
mkdirSync(`public/ort/${version}`, { recursive: true });
for (const file of FILES) copyFileSync(`node_modules/onnxruntime-web/dist/${file}`, `public/ort/${version}/${file}`);
