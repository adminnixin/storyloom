/**
 * Packs Storyloom Studio into a portable folder and a .zip, with no packaging tool:
 * Electron's prebuilt binary (renamed) + resources/app holding our build and the core.
 *
 *   pnpm --filter @storyloom/desktop package      (run `build` first)
 *
 * Output: desktop/release/Storyloom-<version>-<platform>-<arch>/ and the same name .zip.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const app = readJson(path.join(desktop, "package.json"));
const name = `Storyloom-${app.version}-${process.platform}-${process.arch}`;
const release = path.join(desktop, "release");
const out = path.join(release, name);

for (const built of ["dist/main/main.js", "dist/main/preload.cjs", "dist/renderer/index.html"])
  if (!existsSync(path.join(desktop, built)))
    throw new Error(`Missing ${built}. Run the build first.`);

rmSync(out, { recursive: true, force: true });
rmSync(`${out}.zip`, { force: true });
mkdirSync(release, { recursive: true });

// 1. Electron itself, with our name on the executable.
const electronDir = path.join(desktop, "node_modules", "electron", "dist");
cpSync(electronDir, out, { recursive: true });
rmSync(path.join(out, "resources", "default_app.asar"), { force: true });
const exe = { win32: ["electron.exe", "Storyloom.exe"], linux: ["electron", "storyloom"] }[
  process.platform
];
if (exe) renameSync(path.join(out, exe[0]), path.join(out, exe[1]));

// 2. Our app: the built main process and window.
const appDir = path.join(out, "resources", "app");
cpSync(path.join(desktop, "dist"), path.join(appDir, "dist"), { recursive: true });
writeFileSync(
  path.join(appDir, "package.json"),
  `${JSON.stringify(
    {
      name: "storyloom-studio",
      productName: "Storyloom",
      version: app.version,
      description: app.description,
      license: app.license,
      type: "module",
      main: "dist/main/main.js",
    },
    null,
    2,
  )}\n`,
);

// 3. The core and its runtime dependencies, flattened into resources/app/node_modules.
//    pnpm keeps each package's dependencies next to it, so follow the real paths.
const modules = path.join(appDir, "node_modules");
const copied = new Map();
function copyPackage(dir, files) {
  const pkg = readJson(path.join(dir, "package.json"));
  const seen = copied.get(pkg.name);
  if (seen !== undefined) {
    if (seen !== pkg.version)
      console.warn(`! ${pkg.name}: ${seen} and ${pkg.version}; keeping ${seen}`);
    return;
  }
  copied.set(pkg.name, pkg.version);
  const target = path.join(modules, pkg.name);
  if (files) {
    mkdirSync(target, { recursive: true });
    for (const entry of ["package.json", "LICENSE", ...files])
      if (existsSync(path.join(dir, entry)))
        cpSync(path.join(dir, entry), path.join(target, entry), { recursive: true });
  } else {
    // In the pnpm store a package folder holds no node_modules; its dependencies are siblings.
    cpSync(dir, target, { recursive: true, dereference: true });
  }
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    const candidates = [path.join(dir, "node_modules", dep), path.join(path.dirname(dir), dep)];
    if (pkg.name.startsWith("@")) candidates.push(path.join(path.dirname(path.dirname(dir)), dep));
    const found = candidates.find((candidate) => existsSync(path.join(candidate, "package.json")));
    if (!found) throw new Error(`Cannot find ${dep} (needed by ${pkg.name})`);
    copyPackage(realpathSync(found), null);
  }
}
const core = realpathSync(path.join(desktop, "node_modules", "storyloom"));
copyPackage(core, readJson(path.join(core, "package.json")).files ?? ["dist"]);
console.log(`Packed ${copied.size} packages: ${[...copied.keys()].join(", ")}`);

// 4. A zip to hand over. Windows 10+ ships bsdtar, which writes zip files.
const tar =
  process.platform === "win32"
    ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "zip";
const zip =
  process.platform === "win32"
    ? spawnSync(tar, ["-a", "-c", "-f", `${name}.zip`, name], { cwd: release, stdio: "inherit" })
    : spawnSync("zip", ["-qr", `${name}.zip`, name], { cwd: release, stdio: "inherit" });
if (zip.status !== 0) throw new Error("Could not create the zip file.");
console.log(`Done: ${path.relative(process.cwd(), out)} and ${name}.zip`);
