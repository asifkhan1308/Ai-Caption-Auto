/**
 * Builds the After Effects panel into ae-plugin/dist/ (an unpacked CEP
 * extension folder). Usage:
 *   node ae-plugin/build.mjs                      # build
 *   node ae-plugin/build.mjs --zip                # build + zip for distribution
 * Set PLUGIN_SERVER_URL to bake in your production server URL.
 */
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const out = join(root, "dist");
const serverUrl = process.env.PLUGIN_SERVER_URL || "http://localhost:3000";

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, "src/panel.ts")],
  bundle: true,
  format: "iife",
  target: "chrome61", // CEP 9 (AE 2020) ships Chromium 61
  minify: true,
  outfile: join(out, "panel.js"),
  define: { __DEFAULT_SERVER_URL__: JSON.stringify(serverUrl) },
  logLevel: "info",
});

for (const f of ["index.html", "panel.css", "host", "CSXS", ".debug"]) {
  cpSync(join(root, f), join(out, f), { recursive: true });
}
console.log(`Built panel → ${out} (server: ${serverUrl})`);

if (process.argv.includes("--zip")) {
  const zip = join(root, "caption-studio-pro-ae.zip");
  rmSync(zip, { force: true });
  execFileSync("zip", ["-qr", zip, ".", "-x", ".debug"], { cwd: out });
  console.log(`Packaged → ${zip}`);
}
