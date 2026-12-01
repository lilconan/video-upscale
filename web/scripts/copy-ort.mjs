// Serve onnxruntime-web's WASM runtime from /ort/ (see ort.env.wasm.wasmPaths in lib/upscaler.ts).
import { cpSync, mkdirSync, readdirSync } from "node:fs";

const src = "node_modules/onnxruntime-web/dist";
mkdirSync("public/ort", { recursive: true });
for (const f of readdirSync(src)) {
  if (/^ort-wasm-simd-threaded(\.jsep|\.asyncify)?\.(wasm|mjs)$/.test(f)) cpSync(`${src}/${f}`, `public/ort/${f}`);
}
