# 验证状态与缺口

## 已运行

在本地 Windows（Node v24.12.0，pnpm 12.3.4）：

- `pnpm -r build`：协议、适配器、后端 TypeScript 构建通过；用户脚本 esbuild 打包通过。
- `pnpm test`：**38 项测试通过**（协议 6、适配器 5、后端 13、用户脚本 14）；
  用户脚本 14 项包含配置、解析、填题、提交闸门和 runner 的 DOM 模拟测试。
- 不连接真实 Chaoxing 或 LLM/题库服务。所有网络由 mock/fetch 注入。

未运行：

- Docker build / compose / Caddy TLS；本机 `docker` CLI 不存在。
- 真实 Chaoxing 账号 Smoketest。
- 真实题库 Token 契约测试；用户只提供源码里的两个 URL 与用法。
- 真实考试页面样本验证；代码基于 2026 年公开调研的 DOM 样本写测试。

## 发布前必做

1. 目标 VPS/NAS 上执行 docker compose build / up，检查 `/healthz`。
2. 打开 ScriptCat，导入生成脚本；授权实际 API 域名 `@connect`。
3. 用真实题库 Token 和 LLM Key 测试连接；查看真实响应并补 fixtures。
4. 在非计分/测试章节验证 `Py-mian1` 页面；需要时导出诊断摘要。
5. 在正式考试前仅做“只填不交”演练，确认页面无自动交卷事件。
6. 取得真实考试 DOM 样本后再开启 exam 适配的自动触发；当前独立入口对
   `exam-ans` 路径只在显式解析到支持题型时填答，不交卷。
7. GPL 发布同时提供对应源码归档；不要仅发编译产物。
