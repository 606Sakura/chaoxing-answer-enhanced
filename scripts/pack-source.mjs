#!/usr/bin/env node
/**
 * Build a corresponding-source archive that accompanies every GPL
 * userscript release. It intentionally excludes keys, node_modules and
 * unrelated local files.
 */
import { mkdir, writeFile, readFile, readdir, stat } from "node:fs/promises";
import { resolve, dirname, relative, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const dist = resolve(root, "dist");
await mkdir(dist, { recursive: true });

async function walk(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "dist", "coverage", ".cache", "artifacts"].includes(entry.name)) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(abs, base));
    else if (entry.isFile()) out.push(relative(base, abs));
  }
  return out;
}

const files = await walk(root);
const tarball = resolve(dist, `chaoxing-answer-enhanced-${pkg.version}-source.tar.gz`);
// Use tar's exclude patterns rather than relying on OS-specific tools. On
// Windows bsdtar is available as tar.exe; CI Linux uses GNU tar.
try {
  execFileSync("tar", [
    "-czf", tarball,
    "--exclude=node_modules", "--exclude=.git", "--exclude=dist",
    "--exclude=coverage", "--exclude=.cache", "--exclude=artifacts",
    "--exclude=*.log", "--exclude=.env", "--exclude=.env.*",
    ...files
  ], { cwd: root, stdio: "inherit" });
} catch (err) {
  console.error("tar failed:", err.message);
  process.exit(1);
}

const fsize = (await stat(tarball)).size;
console.log(`source archive: ${relative(root, tarball)} (${fsize} bytes, ${files.length} files)`);

// The userscript must cite the GPL and make the corresponding source
// discoverable. PUBLIC_SOURCE_URL is optional because self-hosted URLs differ.
const userScript = resolve(root, "apps/userscript/dist/xxt-answer-enhanced.user.js");
const src = await readFile(userScript, "utf8");
if (!/SPDX-License-Identifier: GPL-3\.0-or-later|@license\s+GPL-3\.0-or-later/.test(src)) {
  throw new Error("built userscript is missing GPL license header");
}
const sourceUrl = process.env.PUBLIC_SOURCE_URL?.trim();
if (sourceUrl && !src.includes("@sourceURL")) {
  const patched = src.replace("// ==/UserScript==", `// @sourceURL       ${sourceUrl}\n// ==/UserScript==`);
  await writeFile(userScript, patched, "utf8");
}
console.log(`userscript: ${relative(root, userScript)} (GPL header verified)`);
