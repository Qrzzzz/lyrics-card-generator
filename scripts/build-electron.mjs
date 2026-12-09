import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const outRoot = path.join(projectRoot, "dist-electron");

async function collectTsFiles(dir, relative = "") {
  const entries = await readdir(path.join(dir, relative), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const rel = relative ? path.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await collectTsFiles(dir, rel)));
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      files.push(rel.split(path.sep).join("/"));
    }
  }
  return files.sort();
}

async function rewriteZodRequires(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await rewriteZodRequires(fullPath);
    } else if (entry.isFile() && entry.name.endsWith(".js") && entry.name !== "_zod.js") {
      const src = await readFile(fullPath, "utf8");
      if (!src.includes('require("zod")')) continue;
      const relDir = path.relative(outRoot, path.dirname(fullPath)).split(path.sep).join("/");
      let rel = path.posix.relative(relDir, "shared/_zod.js");
      if (!rel.startsWith(".")) rel = `./${rel}`;
      await writeFile(fullPath, src.replaceAll('require("zod")', `require(${JSON.stringify(rel)})`));
    }
  }
}

export async function buildElectron() {
  const budgets = JSON.parse(await readFile(path.join(projectRoot, "shared", "resource-budgets.json"), "utf8"));
  const electronEntries = (await collectTsFiles(path.join(projectRoot, "electron")))
    .filter((rel) => rel !== "preload.ts")
    .map((rel) => path.join(projectRoot, "electron", rel));
  const sharedEntries = (await collectTsFiles(path.join(projectRoot, "shared")))
    .map((rel) => path.join(projectRoot, "shared", rel));

  await rm(outRoot, { recursive: true, force: true });
  await mkdir(path.join(outRoot, "electron"), { recursive: true });
  await mkdir(path.join(outRoot, "shared"), { recursive: true });

  await Promise.all([
    // 1. Transpile electron/**/*.ts (except preload.ts) + shared/**/*.ts 1-to-1 to CJS.
    build({
      entryPoints: [...electronEntries, ...sharedEntries],
      outbase: projectRoot,
      outdir: outRoot,
      bundle: false,
      platform: "node",
      format: "cjs",
      target: "node22",
      logLevel: "warning"
    }),
    // 2. Bundle preload.ts into a single sandbox-safe file with no local require().
    build({
      entryPoints: [path.join(projectRoot, "electron", "preload.ts")],
      outfile: path.join(outRoot, "electron", "preload.js"),
      bundle: false,
      platform: "node",
      format: "cjs",
      target: "node22",
      define: {
        __MAX_CLIPBOARD_IMAGE_ENCODED_BYTES__: String(budgets.clipboardImage.encodedBytes)
      },
      logLevel: "warning"
    }),
    // 3. Bundle zod once into dist-electron/shared/_zod.js for zero-node_modules ASAR.
    build({
      stdin: {
        contents: 'export * from "zod";',
        resolveDir: projectRoot
      },
      outfile: path.join(outRoot, "shared", "_zod.js"),
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      minify: true,
      logLevel: "warning"
    })
  ]);

  await rewriteZodRequires(outRoot);

  // 4. Copy static JSON assets required at runtime.
  await Promise.all([
    cp(path.join(projectRoot, "shared", "resource-budgets.json"), path.join(outRoot, "shared", "resource-budgets.json")),
    cp(path.join(projectRoot, "shared", "support-addresses.json"), path.join(outRoot, "shared", "support-addresses.json")),
    cp(path.join(projectRoot, "electron", "update-copy.json"), path.join(outRoot, "electron", "update-copy.json"))
  ]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildElectron();
  console.log("Built dist-electron with esbuild.");
}
