import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(here, "..");
const root = resolve(dir, "..", "..");
const dist = resolve(dir, "dist");
await mkdir(dist, { recursive: true });

const apiBaseUrl = (process.env.PUBLIC_API_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");

const result = await build({
  entryPoints: [resolve(dir, "src/main.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: false,
  write: false,
  define: { "globalThis.__XXT_ENHANCED_API_BASE__": JSON.stringify(apiBaseUrl) }
});
const body = result.outputFiles[0].text;

const header = `// ==UserScript==
// @name         【学习通答题增强】ScriptCat 前端
// @namespace    xxt-answer-enhanced
// @version      0.1.0
// @description  可选接入自建 Node 后端：题库优先 + OpenAI 兼容 LLM、多题型、BYOK、行为节奏与保守交卷。改编自 unrival 的超星学习通小助手，前端保持 GPL-3.0-or-later。
// @author       original: unrival; enhanced adaptation
// @license      GPL-3.0-or-later
// @original-script https://greasyfork.org/zh-CN/scripts/453287
// @original-author unrival
// @run-at       document-end
// @match        *://*.chaoxing.com/*
// @match        *://*.edu.cn/*
// @match        *://*.nbdlib.cn/*
// @match        *://*.hnsyu.net/*
// @match        *://*.ac.cn/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_info
// @connect      cx.icodef.com
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==
`;

const banner = [
  "/*",
  " * 学习通答题增强脚本（独立前端入口版）。",
  " * 许可：GPL-3.0-or-later；原作者：unrival（原始脚本声明见原文件）。",
  " * 注意：此构建产物为独立增强入口；它不包含原脚本的视频/文档/章节导航功能。",
  " */"
].join("\n");

await writeFile(resolve(dist, "xxt-answer-enhanced.user.js"), `${header}\n${banner}\n${body}\n`, "utf8");
await writeFile(resolve(dist, "xxt-answer-enhanced.standalone.js"), `${banner}\n${body}\n`, "utf8");
const pkg = JSON.parse(await readFile(resolve(dir, "package.json"), "utf8"));
console.log(`built ${pkg.name}@${pkg.version} -> dist/xxt-answer-enhanced.user.js`);
