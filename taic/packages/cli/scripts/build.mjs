/**
 * Emit JS for @taic/cli without typechecking workspace .ts packages.
 * Runtime still needs Node resolution for @taic/daemon (tsx path via bin/taic preferred).
 */
import * as esbuild from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outdir = join(root, "dist");
mkdirSync(outdir, { recursive: true });

await esbuild.build({
  entryPoints: [join(root, "src/main.ts")],
  outfile: join(outdir, "main.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  // Keep workspace + native deps external; resolve at runtime via node_modules.
  packages: "external",
  banner: {
    js: "#!/usr/bin/env node",
  },
  logLevel: "info",
});

console.log("built", join(outdir, "main.js"));
