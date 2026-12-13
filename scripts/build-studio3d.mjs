// Builds the standalone 3D runtime used by published Studio3D games (loaded via <script src=".../runtime-v1.js">).
import path from "node:path";
import { mkdir } from "node:fs/promises";

const root = path.resolve(import.meta.dir, "..");
const outdir = path.join(root, "public", "assets", "studio3d");
await mkdir(outdir, { recursive: true });

const result = await Bun.build({
  entrypoints: [path.join(root, "src", "assets", "scripts", "studio3d", "runtimeEntry.ts")],
  target: "browser",
  format: "iife",
  minify: true,
  naming: "runtime-v1.js",
  outdir,
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
const out = result.outputs[0];
console.log(`studio3d runtime: ${(out.size / 1024).toFixed(0)} kB -> ${path.relative(root, out.path)}`);
