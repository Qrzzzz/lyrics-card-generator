const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const asar = require("@electron/asar");

const projectRoot = path.resolve(__dirname, "..");
const stagedAppRoot = path.join(projectRoot, "dist-desktop", "app");
const stagedServerRoot = path.join(projectRoot, "dist-desktop", "server");
const packagedResourcesRoot = path.join(projectRoot, "release", "win-unpacked", "resources");
const packagedAsarPath = path.join(packagedResourcesRoot, "app.asar");
const packagedServerRoot = path.join(packagedResourcesRoot, "server");

for (const requiredPath of [stagedAppRoot, stagedServerRoot, packagedAsarPath, packagedServerRoot]) {
  assert.ok(fs.existsSync(requiredPath), `Required packaged runtime path is missing: ${requiredPath}`);
}

const asarPaths = new Set(
  asar.listPackage(packagedAsarPath).map((entry) => entry.replaceAll("\\", "/").replace(/^\//, ""))
);
const stagedElectronRoot = path.join(stagedAppRoot, "electron");
const stagedElectronFiles = listFiles(stagedElectronRoot).filter((entry) => entry.endsWith(".js"));

for (const relativePath of stagedElectronFiles) {
  const asarPath = `electron/${relativePath}`;
  assert.ok(asarPaths.has(asarPath), `ASAR is missing ${asarPath}`);
  const stagedBytes = fs.readFileSync(path.join(stagedElectronRoot, relativePath));
  const sourceBytes = fs.readFileSync(path.join(projectRoot, "dist-electron", "electron", relativePath));
  const packagedBytes = asar.extractFile(packagedAsarPath, toAsarEntryPath(asarPath));
  assert.deepEqual(stagedBytes, sourceBytes, `${relativePath} changed while preparing the desktop app`);
  assert.deepEqual(packagedBytes, sourceBytes, `${relativePath} differs inside app.asar`);
}

const visitedAsarModules = new Set();
const pendingAsarModules = ["electron/main.js", "electron/preload.js"];
while (pendingAsarModules.length > 0) {
  const modulePath = pendingAsarModules.pop();
  if (visitedAsarModules.has(modulePath)) {
    continue;
  }
  assert.ok(asarPaths.has(modulePath), `ASAR is missing required runtime module: ${modulePath}`);
  visitedAsarModules.add(modulePath);
  if (modulePath.endsWith(".json")) {
    continue;
  }
  const sourceText = asar.extractFile(packagedAsarPath, toAsarEntryPath(modulePath)).toString("utf8");
  for (const match of sourceText.matchAll(/require\(\s*["'](\.[^"']+)["']\s*\)/g)) {
    const resolved = resolveAsarRelativeModule(modulePath, match[1], asarPaths);
    assert.ok(resolved, `ASAR is missing module "${match[1]}" required by ${modulePath}`);
    if (!visitedAsarModules.has(resolved)) {
      pendingAsarModules.push(resolved);
    }
  }
}

const packagedPreloadSource = asar.extractFile(packagedAsarPath, toAsarEntryPath("electron/preload.js")).toString("utf8");
assert.doesNotMatch(
  packagedPreloadSource,
  /require\(["']\.\//,
  "the packaged sandboxed preload cannot depend on a local CommonJS module"
);
assert.match(
  packagedPreloadSource,
  /contextBridge\.exposeInMainWorld\("lyricsCardDesktopBridge"/,
  "the packaged preload retains the desktop bridge exposure"
);

const stagedPackage = JSON.parse(fs.readFileSync(path.join(stagedAppRoot, "package.json"), "utf8"));
const packagedPackage = JSON.parse(asar.extractFile(packagedAsarPath, "package.json").toString("utf8"));
for (const key of ["name", "version", "private", "main", "productName"]) {
  assert.deepEqual(packagedPackage[key], stagedPackage[key], `The packaged manifest changed ${key}`);
}
assert.deepEqual(
  Object.keys(packagedPackage).sort(),
  ["main", "name", "private", "productName", "version"],
  "The runtime ASAR manifest should contain only launch-critical metadata"
);

const launcherSource = fs.readFileSync(path.join(projectRoot, "dist-electron", "electron", "packaged-next-server.js"));
const stagedLauncher = fs.readFileSync(path.join(stagedServerRoot, "desktop-server-launcher.cjs"));
const packagedLauncher = fs.readFileSync(path.join(packagedServerRoot, "desktop-server-launcher.cjs"));
assert.deepEqual(stagedLauncher, launcherSource, "The staged Next launcher differs from its source");
assert.deepEqual(packagedLauncher, launcherSource, "The packaged Next launcher differs from its source");

const stagedServerManifest = createManifest(stagedServerRoot);
const stagedUpdaterManifest = createManifest(path.join(projectRoot, "dist-desktop", "updater"));
const packagedUpdaterManifest = createManifest(path.join(packagedResourcesRoot, "updater"));
assert.deepEqual(packagedUpdaterManifest.entries, stagedUpdaterManifest.entries, "Packaged updater runtime differs from its locked staging closure");
// --dir does not run the NSIS target that generates these two resources.
// Release/default validation must still require them on the actual Setup build.
if (!process.argv.includes("--unpacked-only")) {
  const updateConfig = fs.readFileSync(path.join(packagedResourcesRoot, "app-update.yml"), "utf8");
  assert.match(updateConfig, /owner: Qrzzzz/);
  assert.match(updateConfig, /repo: lyrics-card-generator/);
  assert.ok(fs.existsSync(path.join(packagedResourcesRoot, "elevate.exe")), "NSIS updates retain the elevation helper");
}
const packagedServerManifest = createManifest(packagedServerRoot);
assert.deepEqual(packagedServerManifest.entries, stagedServerManifest.entries, "Packaged server resources differ from staging");

const sourceIcon = fs.readFileSync(path.join(projectRoot, "build", "icon.ico"));
const packagedIcon = fs.readFileSync(path.join(packagedResourcesRoot, "icon.ico"));
assert.deepEqual(packagedIcon, sourceIcon, "Packaged Windows icon differs from the source icon");

console.log(
  JSON.stringify(
    {
      ok: true,
      asarElectronFiles: stagedElectronFiles.length,
      serverFiles: stagedServerManifest.entries.length,
      serverBytes: stagedServerManifest.bytes,
      serverManifestSha256: sha256(Buffer.from(JSON.stringify(stagedServerManifest.entries))),
      launcherSha256: sha256(launcherSource),
      iconSha256: sha256(sourceIcon)
    },
    null,
    2
  )
);

function createManifest(root) {
  const entries = listFiles(root).map((relativePath) => {
    const bytes = fs.readFileSync(path.join(root, relativePath));
    return [relativePath, bytes.length, sha256(bytes)];
  });
  return {
    entries,
    bytes: entries.reduce((total, entry) => total + entry[1], 0)
  };
}

function listFiles(root) {
  const files = [];
  walk(root, "", files);
  return files.sort((left, right) => left.localeCompare(right, "en"));
}

function walk(root, relativeDirectory, files) {
  const directory = path.join(root, relativeDirectory);
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) {
      walk(root, relativePath, files);
      continue;
    }
    assert.ok(entry.isFile(), `Unexpected non-file runtime entry: ${relativePath}`);
    files.push(relativePath.split(path.sep).join("/"));
  }
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function resolveAsarRelativeModule(fromAsarPath, specifier, knownAsarPaths) {
  const normalizedBase = path.posix.normalize(path.posix.join(path.posix.dirname(fromAsarPath), specifier));
  for (const candidate of [
    normalizedBase,
    `${normalizedBase}.js`,
    `${normalizedBase}.json`,
    `${normalizedBase}.cjs`,
    `${normalizedBase}/index.js`
  ]) {
    if (knownAsarPaths.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function toAsarEntryPath(posixPath) {
  return posixPath.split("/").join(path.sep);
}
