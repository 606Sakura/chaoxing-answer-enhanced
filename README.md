# 学习通答题增强（ScriptCat 前端 + Node 后端）

基于 `现有的免费学习脚本.js`（原作者 **unrival**，v4.0，
GPL-3.0-or-later）的答题能力改造。它保留 ScriptCat/油猴使用方式，同时提供
**自建 Node 后端**用于题库适配、OpenAI 兼容 LLM 兜底、BYOK 密钥处理和统一
错误/超时。此仓库是从零落地的“独立增强入口”实现，原脚本完整副本仍位于
根目录和 `original/` 作为回归参考；把原视频/文档/导航引擎迁入同一
构建产出仍是下一个集成任务。

## 已完成的本轮能力

- ScriptCat 用户脚本前端（Shadow DOM 配置面板，不改写页面全局 `confirm`）：
  - 配置后端 API 地址、iCodef/Legacy 题库开关与各 API Key、OpenAI 兼容
    LLM 预设（DeepSeek、通义千问、OpenAI、智谱、自定义）。
  - `测试连接`、`导出诊断`、`清空本地配置与密钥`；密钥字段不回显。
  - 问卷解析：手机版 `Py-mian1`、PC 版 `TiMu`、考试 `sigleQuestionDiv_`、
    语义标记、通用单选/复选表单；支持同源 iframe 穿透探测。
  - 作答：单选/多选/判断、普通填空、UEditor 富文本、简答/论述/计算文本、
    CodeMirror 程序题；`fillAnswer` 每次点击后回读真实选中态。
  - 行为层保护：逐题随机间隔、可取消；错误/配置错误不无条件刷完整卷。
  - 提交保护：覆盖率和置信度双阈值 + 单题阈值；正式考试强制只填不交卷。
- Node 24 + TypeScript + Fastify 后端：
  - `GET /healthz`，`POST /api/v1/answers`。
  - 统一 Provider 层：内置 `icodef`（POST）与 `legacy`（GET）两种来自原脚本 / 工作的请求适配，以及可配置的通用 Provider。
  - 先查题库，再调用 OpenAI 兼容 LLM；题库无答案时
    fallback；某些响应不可用、429、5xx、超时。
  - 多选必须至少两个有效选项，选项按文本严格匹配（不再用双向 includes）；单选题、
    判断题、题目、答案按题号对齐。
  - 缺 BYOK 密钥明确返回 `api_key_required`；日志不写请求体和密钥头。
  - 用户题/模型密钥不存库；不保存题干或答案。
- 工程与发布：
  - Dockerfile（构建 + 非 root 运行）、Compose + Caddy 配置。
  - GPL 头保留、许可与第三方声明、隐私说明、`pack-source`（GPL 对应源码归档）。
  - 38 个自动化测试（协议、适配器、后端、解析/填题/边界），全部通过。

## 快速开始

要求：Node.js ≥ 20（建议 24）、pnpm 11/12；发布时 Docker。

```powershell
pnpm install
pnpm -r build
pnpm test
```

启动本地后端：

```powershell
$env:PORT="8787"
pnpm --filter @xxt/server start
Invoke-RestMethod http://127.0.0.1:8787/healthz
```

生成 ScriptCat 用户脚本：

```powershell
$env:PUBLIC_API_URL="https://你的API域名"
pnpm --filter @xxt/userscript build
```

产物位于 `apps/userscript/dist/xxt-answer-enhanced.user.js`。在 ScriptCat
选择“导入脚本 → 链接导入”，粘贴 raw 直链：

```text
https://raw.githubusercontent.com/606Sakura/chaoxing-answer-enhanced/master/apps/userscript/dist/xxt-answer-enhanced.user.js
```

也可以用“本地导入”或直接粘贴该文件内容。`xxt-answer-enhanced.user.js`
是带 `==UserScript==` 元数据头的导入文件；`.standalone.js` 是脚本主体，
不要用于直接导入。**发布前**把 ScriptCat 的 `@connect` 列表改成实际后端
域名（目前模板包含 `cx.icodef.com`、`127.0.0.1`、`localhost`；生产环境
请用 HTTPS 域名替换并重新构建），然后安装并点击右下角“答题”配置后端
地址、题库 Token、LLM API Key。不要使用仓库里没有预置的真实密钥。

## Docker 部署（VPS / NAS）

1. 准备域名和 A 记录，设置环境变量：

   ```sh
   export API_DOMAIN=api.example.com
   export CORS_ALLOWED_ORIGINS=https://mooc1.chaoxing.com,https://mooc1-api.chaoxing.com
   docker compose -f deploy/compose.yaml build
   docker compose -f deploy/compose.yaml up -d
   ```

2. Caddy 自动获取 HTTPS 证书并反代至 Fastify；容器内非 root 运行，API 仅绑定
   `127.0.0.1:8787` 供本机 Caddy 访问。
3. 将 `PUBLIC_API_URL=https://api.example.com` 注入前端构建，重新生成用户脚本。
   Caddy 的 `API_DOMAIN` 用于证书域名；不要用 `api.example.com` 占位符上线。

> 当前会话环境未安装 Docker CLI，因此镜像未在本机实构建验证；Compose
> 语法按 Dockerfile/Compose v2 编写，部署前请在安装 Docker 的机器执行。

## API 快速示例（BYOK）

```powershell
$headers = @{
  'Content-Type' = 'application/json'
  'x-client-id' = 'local-test'
  'x-tiku-tokens' = (@{icodef='你的题库Token'} | ConvertTo-Json -Compress)
  'x-llm-key' = '你的LLMKey'
  'x-llm-base-url' = 'https://api.deepseek.com/v1'
  'x-llm-model' = 'deepseek-chat'
}
$body = @{
  schemaVersion = 1; requestId = 'req_local_0001'
  question = @{ id='q1'; type='single'; stem='中国的首都是哪座城市？';
    options=@(@{id='A';text='北京'},@{id='B';text='上海'}); blanks=@(); images=@(); hints=@() }
} | ConvertTo-Json -Depth 10
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8787/api/v1/answers -Headers $headers -Body $body
```

`/api/v1/answers` 详细字段与错误码见 [docs/API.md](docs/API.md)；架构与模块
边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；数据流见
[docs/PRIVACY.md](docs/PRIVACY.md)。

## 还需接续 / 未验证事项（必须如实告知）

1. **原脚本整合度**：当前 `xxt-answer-enhanced.user.js` 是独立增强入口（默认
   只在答题路径触发，不负责视频/文档/章节导航）。原脚本视频/文档、旧设置
   面板、后台挂机的完整并入尚未完成；`original/` 已留档，原文件未改。
2. **真实题库**：用户目前只能提供源码中的网址和用法，未提供 Token/接口文档。
   两套适配器的真实响应字段与错误码未联调；上线前必须用真实 Token 做契约
   校准，并把示例（脱敏）放入 fixtures。目前默认已禁用未经验证的 `legacy`。
3. **正式考试**：只实现了基于已调研 `exam/preview` DOM 的解析与填题测试。
   仍未获得用户真实账号或正式考试样本；第二阶段正式考试适配需实测。不会
   自动交卷，遇到滑验/人脸/强监考不保证绕过。
4. **字体混淆**：原项目调研指出部分 Chaoxing 页面使用 `font-cxsecret`
   字体映射；当前独立入口未内嵌完整字形反混淆，需在下一阶段用真实页面
   样校验证后加入；多模态模型可兜底，但需用户启用视觉。
5. **图片与 OCR**：协议、视觉发送路径与 UI 开关已实现，OCR 本地引擎暂未集成；
   不启用视觉或模型不支持视觉时会去图并标低置信。
6. **Docker 构建**：本机无 Docker，仅在 Node 环境运行测试；需在目标 VPS/NAS
   上实际构建并检查 Caddy TLS。

## GPL 与隐私

- 原脚本为 **GPL-3.0-or-later**；改编用户脚本必须保持 GPL。仓库可私有，
  但每个发布版本须向用户提供对应完整源码。`pnpm pack:source` 会生成
  `dist/chaoxing-answer-enhanced-<version>-source.tar.gz`（包含原文件、
  新源码、构建脚本与许可）；发布时将用户脚本与这份对应源码同时提供给用户，
  或用设授权下载端点。后端是独立网络服务，当前按 MIT 声明（`LICENSE-BACKEND`）。
- 不要羞于让用户自带密钥：后端不替用户隐藏账单；没有账号系统；题目只会转发给
  用户选定的题库和 LLM。详见 `docs/PRIVACY.md`。
