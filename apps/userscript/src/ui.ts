import type { FrontendConfig, LlmPreset, Secrets } from "./config.js";
import { LLM_PRESETS, loadState, saveState, validateConfig } from "./config.js";
import type { GmSurface } from "./gm.js";
import type { ApiClient } from "./api.js";
import { diagnosticSummary } from "./parser.js";

export interface UiDeps {
  gm: GmSurface;
  getState: () => { config: FrontendConfig; secrets: Secrets };
  setState: (config: FrontendConfig, secrets: Secrets) => void;
  api: ApiClient;
  onStart: () => void;
  onStop: () => void;
  writeDiagnostics?: (text: string) => void;
  baseDocument?: Document;
}

export interface UiHandle {
  host: HTMLElement;
  open: boolean;
  destroy(): void;
}

const HTMLElementCtor = globalThis.HTMLElement;
const h = (tag: string, text = ""): HTMLElement => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
};

function input(doc: Document, type: string, value: string, label: string): { wrap: HTMLElement; input: HTMLInputElement; label: HTMLElement } {
  const wrap = doc.createElement("label");
  wrap.className = "xxt-row";
  const labelEl = doc.createElement("span");
  labelEl.textContent = label;
  const el = doc.createElement("input");
  el.type = type;
  el.value = value;
  wrap.append(labelEl, el);
  return { wrap, input: el, label: labelEl };
}

function checkbox(doc: Document, checked: boolean, label: string): { wrap: HTMLElement; input: HTMLInputElement } {
  const wrap = doc.createElement("label");
  wrap.className = "xxt-check";
  const el = doc.createElement("input");
  el.type = "checkbox";
  el.checked = checked;
  wrap.append(el, doc.createTextNode(` ${label}`));
  return { wrap, input: el };
}

/**
 * Self-contained Shadow DOM panel. No tokens are rendered back into DOM, no
 * question text is inserted via innerHTML, and no global confirm patch is
 * installed here. The original page panel is left untouched.
 */
export function mountAnswerPanel(deps: UiDeps): UiHandle | null {
  if (typeof document === "undefined" || !HTMLElementCtor) return null;
  if (document.querySelector?.("#xxt-answer-panel")) return null;
  const host = document.createElement("div");
  host.id = "xxt-answer-panel";
  host.style.position = "fixed";
  host.style.right = "16px";
  host.style.bottom = "16px";
  host.style.zIndex = "2147483640";
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; font-family: system-ui, "Microsoft YaHei", sans-serif; font-size: 13px; color: #1f2937; }
    * { box-sizing: border-box; }
    .bubble { width: 52px; height: 52px; border-radius: 50%; border: 0; background: #2563eb; color: #fff; font-size: 12px; font-weight: 700; cursor: pointer; box-shadow: 0 6px 20px rgba(0,0,0,.25); }
    .panel { position: fixed; right: 16px; bottom: 78px; width: min(430px, calc(100vw - 24px)); max-height: min(680px, calc(100vh - 100px)); overflow: auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; box-shadow: 0 12px 32px rgba(0,0,0,.28); padding: 14px; display: none; }
    .panel.open { display: block; }
    .title { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
    .title h2 { font-size: 15px; margin: 0; }
    .close { border: 0; background: transparent; font-size: 20px; cursor: pointer; color: #475569; }
    fieldset { border: 1px solid #e2e8f0; border-radius: 8px; margin: 0 0 10px; padding: 10px; }
    legend { font-weight: 600; color: #334155; padding: 0 4px; }
    .row { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }
    .row span { color: #475569; font-size: 12px; }
    .row input, .row select { width: 100%; border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 8px; font: inherit; background: #fff; }
    .row input[type=checkbox] { width: auto; }
    .check { display: inline-flex; align-items: center; gap: 6px; margin: 4px 10px 4px 0; cursor: pointer; }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    button.btn { border: 1px solid #94a3b8; border-radius: 6px; padding: 6px 10px; background: #f8fafc; cursor: pointer; font: inherit; }
    button.btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
    button.btn.danger { background: #dc2626; border-color: #dc2626; color: #fff; }
    button.btn:disabled { opacity: .5; cursor: default; }
    .status { min-height: 20px; margin-top: 8px; font-size: 12px; color: #334155; white-space: pre-wrap; }
    .muted { color: #64748b; font-size: 11px; line-height: 1.55; margin: 4px 0 0; }
    .keys { font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
  `;
  const bubble = document.createElement("button");
  bubble.type = "button";
  bubble.className = "bubble";
  bubble.textContent = "答题";
  bubble.title = "学习通答题增强设置";
  const panel = document.createElement("section");
  panel.className = "panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "学习通答题增强设置");
  root.append(style, panel, bubble);

  let state = deps.getState();
  let open = false;
  const title = document.createElement("div");
  title.className = "title";
  const h2 = document.createElement("h2");
  h2.textContent = "学习通答题增强";
  const close = document.createElement("button");
  close.className = "close";
  close.type = "button";
  close.setAttribute("aria-label", "关闭设置面板");
  close.textContent = "×";
  title.append(h2, close);
  panel.append(title);

  const status = document.createElement("div");
  status.className = "status";
  const say = (msg: string, level: "ok" | "err" | "info" = "info") => {
    status.textContent = msg;
    status.style.color = level === "err" ? "#b91c1c" : level === "ok" ? "#15803d" : "#334155";
  };

  // Connection section
  const conn = document.createElement("fieldset");
  conn.appendChild(document.createElement("legend")).textContent = "后端连接";
  const apiUrl = input(document, "url", state.config.apiBaseUrl, "API 基础地址（例：https://api.example.com）");
  conn.append(apiUrl.wrap);
  const connHint = document.createElement("p");
  connHint.className = "muted";
  connHint.textContent = "需在 ScriptCat 中允许访问该域名（@connect）。公网使用 HTTPS，密钥只会随请求发送，不写日志。";
  conn.append(connHint);
  panel.append(conn);

  // Bank section
  const bank = document.createElement("fieldset");
  bank.appendChild(document.createElement("legend")).textContent = "题库（BYOK）";
  const bankRows = state.config.providers.map((p) => {
    const enabled = checkbox(document, p.enabled, `启用 ${p.id === "icodef" ? "iCodef（cx.icodef.com）" : p.id === "legacy" ? "Legacy（14.29.190.187）" : p.id}`);
    const token = input(document, "password", state.secrets.tikuTokens[p.id] ?? "", `${p.id} Token（留空则保留当前值）`);
    token.input.autocomplete = "off";
    bank.append(enabled.wrap, token.wrap);
    return { id: p.id, enabled: enabled.input, token: token.input };
  });
  const bankHint = document.createElement("p");
  bankHint.className = "muted";
  bankHint.textContent = "使用自己的题库 Token。Token 保存在 ScriptCat 本地存储；本面板不回显已保存的 Token，留空不会清除。";
  bank.append(bankHint);
  panel.append(bank);

  // LLM section
  const llm = document.createElement("fieldset");
  llm.appendChild(document.createElement("legend")).textContent = "LLM（OpenAI 兼容接口）";
  const llmEnable = checkbox(document, state.config.llm.enabled, "启用 LLM 兜底");
  llm.append(llmEnable.wrap);
  const preset = document.createElement("select");
  for (const [key, v] of Object.entries(LLM_PRESETS)) {
    const o = document.createElement("option");
    o.value = key; o.textContent = v.label; preset.append(o);
  }
  preset.value = state.config.llm.preset;
  const presetWrap = document.createElement("label");
  presetWrap.className = "row";
  const presetSpan = document.createElement("span");
  presetSpan.textContent = "服务商预设";
  presetWrap.append(presetSpan, preset);
  llm.append(presetWrap);
  const llmUrl = input(document, "url", state.config.llm.baseUrl, "Base URL（OpenAI 兼容）");
  const model = input(document, "text", state.config.llm.model, "模型名");
  const apiKey = input(document, "password", "", "API Key（留空保留当前值；输入新值后保存）");
  apiKey.input.autocomplete = "off";
  llm.append(llmUrl.wrap, model.wrap, apiKey.wrap);
  const vision = checkbox(document, state.config.llm.allowVision, "允许图片发送到视觉模型");
  llm.append(vision.wrap);
  const llmHint = document.createElement("p");
  llmHint.className = "muted";
  llmHint.textContent = "默认值：DeepSeek 官方 API（OpenAI 兼容）。中转站请选择“自定义 / 中转站”并填写真实模型 ID。密钥不写入服务器数据库。";
  llm.append(llmHint);
  panel.append(llm);

  // Behavior section
  const behavior = document.createElement("fieldset");
  behavior.appendChild(document.createElement("legend")).textContent = "答题、提交与行为节奏";
  const pacing = checkbox(document, state.config.behavior.enableBehaviorPacing, "启用逐题随机间隔");
  const minDelay = input(document, "number", String(state.config.behavior.minQuestionDelayMs), "最小间隔（毫秒）");
  const maxDelay = input(document, "number", String(state.config.behavior.maxQuestionDelayMs), "最大间隔（毫秒）");
  const autoSubmit = checkbox(document, state.config.behavior.autoSubmit, "章节测验/作业达到门槛后自动提交");
  const autoSave = checkbox(document, state.config.behavior.autoSave, "未自动提交时自动保存");
  const coverage = input(document, "number", String(Math.round(state.config.behavior.chapterQuizMinCoverage * 100)), "最低覆盖率（%）");
  const avg = input(document, "number", String(Math.round(state.config.behavior.chapterQuizAvgConfidence * 100)), "平均置信度门槛（%）");
  const perItem = input(document, "number", String(Math.round(state.config.behavior.chapterQuizMinItemConfidence * 100)), "单题最低置信度（%）");
  behavior.append(pacing.wrap, minDelay.wrap, maxDelay.wrap, autoSubmit.wrap, autoSave.wrap, coverage.wrap, avg.wrap, perItem.wrap);
  const visionNote = document.createElement("p");
  visionNote.className = "muted";
  visionNote.textContent = "覆盖率不是正确率；置信度为规则/模型自评，不代表真实准确率。正式考试永远不自动交卷。";
  behavior.append(visionNote);
  panel.append(behavior);

  // Actions
  const actions = document.createElement("div");
  actions.className = "actions";
  const btnSave = document.createElement("button"); btnSave.className = "btn primary"; btnSave.textContent = "保存设置"; btnSave.type = "button";
  const btnTest = document.createElement("button"); btnTest.className = "btn"; btnTest.textContent = "测试连接"; btnTest.type = "button";
  const btnDiagnose = document.createElement("button"); btnDiagnose.className = "btn"; btnDiagnose.textContent = "导出诊断"; btnDiagnose.type = "button";
  const btnClear = document.createElement("button"); btnClear.className = "btn"; btnClear.textContent = "清空本地配置与密钥"; btnClear.type = "button";
  actions.append(btnSave, btnTest, btnDiagnose, btnClear);
  panel.append(actions);
  panel.append(status);
  say("设置仅保存在本机 ScriptCat 存储中。", "info");

  const gather = (): { config: FrontendConfig; secrets: Secrets } => {
    const current = deps.getState();
    const config: FrontendConfig = structuredClone(current.config);
    const secrets: Secrets = structuredClone(current.secrets);
    config.apiBaseUrl = apiUrl.input.value.trim().replace(/\/+$/, "");
    config.providers = bankRows.map((r) => ({ id: r.id, enabled: r.enabled.checked }));
    for (const r of bankRows) {
      const nu = r.token.value.trim();
      if (nu) secrets.tikuTokens[r.id] = nu;
    }
    config.llm.enabled = llmEnable.input.checked;
    config.llm.preset = preset.value as LlmPreset;
    config.llm.baseUrl = llmUrl.input.value.trim();
    config.llm.model = model.input.value.trim();
    config.llm.allowVision = vision.input.checked;
    const newKey = apiKey.input.value.trim();
    if (newKey) secrets.llmApiKey = newKey;
    config.behavior.enableBehaviorPacing = pacing.input.checked;
    config.behavior.minQuestionDelayMs = Math.max(0, Number(minDelay.input.value) || 0);
    config.behavior.maxQuestionDelayMs = Math.max(config.behavior.minQuestionDelayMs, Number(maxDelay.input.value) || 0);
    config.behavior.autoSubmit = autoSubmit.input.checked;
    config.behavior.autoSave = autoSave.input.checked;
    config.behavior.chapterQuizMinCoverage = Math.min(1, Math.max(0, (Number(coverage.input.value) || 0) / 100));
    config.behavior.chapterQuizAvgConfidence = Math.min(1, Math.max(0, (Number(avg.input.value) || 0) / 100));
    config.behavior.chapterQuizMinItemConfidence = Math.min(1, Math.max(0, (Number(perItem.input.value) || 0) / 100));
    return { config, secrets };
  };

  let busy = false;
  btnSave.addEventListener("click", async () => {
    const { config, secrets } = gather();
    const errors = validateConfig(config);
    if (errors.length) { say(errors.join("；"), "err"); return; }
    try {
      await saveState(deps.gm, config, secrets);
      deps.setState(config, secrets);
      state = { config, secrets };
      apiKey.input.value = "";
      for (const r of bankRows) r.token.value = "";
      say("已保存。密钥保存在本机，不会显示在日志中。", "ok");
    } catch { say("保存失败：浏览器存储不可用或被拒绝", "err"); }
  });
  btnTest.addEventListener("click", async () => {
    const { config, secrets } = gather();
    const errors = validateConfig(config);
    if (errors.length) { say(errors.join("；"), "err"); return; }
    if (busy) return;
    busy = true; btnTest.disabled = true; say("正在测试连接…", "info");
    try {
      await saveState(deps.gm, config, secrets);
      deps.setState(config, secrets);
      const res = await deps.api.testConnection();
      say(res.detail, res.ok ? "ok" : "err");
    } finally { busy = false; btnTest.disabled = false; }
  });
  btnDiagnose.addEventListener("click", () => {
    try {
      const text = diagnosticSummary(deps.baseDocument ?? document);
      if (deps.writeDiagnostics) deps.writeDiagnostics(text);
      else if (navigator.clipboard?.writeText) { void navigator.clipboard.writeText(text); }
      say("诊断摘要已生成（仅题量/题型/控件数，不含题干、账号或密钥）。", "ok");
    } catch { say("无法读取当前页面结构", "err"); }
  });
  btnClear.addEventListener("click", async () => {
    const cleared: FrontendConfig = structuredClone(deps.getState().config);
    cleared.apiBaseUrl = "";
    cleared.providers = cleared.providers.map((p) => ({ ...p, enabled: p.id === "icodef" }));
    cleared.llm.preset = "deepseek";
    cleared.llm.baseUrl = LLM_PRESETS.deepseek.baseUrl;
    cleared.llm.model = LLM_PRESETS.deepseek.model;
    cleared.llm.enabled = true;
    cleared.behavior = structuredClone({
      minQuestionDelayMs: 4000, maxQuestionDelayMs: 10000, enableBehaviorPacing: true,
      autoSubmit: false, autoSave: true,
      chapterQuizMinCoverage: 0.8, chapterQuizAvgConfidence: 0.85, chapterQuizMinItemConfidence: 0.75,
      allowGuess: false
    });
    cleared.privacy = { allowRemote: true, allowImageUpload: false };
    const cleanSecrets: Secrets = { tikuTokens: {}, llmApiKey: "" };
    await saveState(deps.gm, cleared, cleanSecrets);
    deps.setState(cleared, cleanSecrets);
    state = { config: cleared, secrets: cleanSecrets };
    apiUrl.input.value = ""; apiKey.input.value = "";
    for (const r of bankRows) r.token.value = "";
    say("已清空本地 API Key、Token 与 API 地址。", "ok");
  });

  const setOpen = (next: boolean) => { open = next; panel.classList.toggle("open", open); btnSave.disabled = false; };
  bubble.addEventListener("click", () => setOpen(!open));
  close.addEventListener("click", () => setOpen(false));

  host.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && open) setOpen(false);
    if (e.key === "Enter" && (e.target as HTMLElement)?.tagName === "INPUT" && (e.ctrlKey || e.metaKey)) void btnSave.click();
  });
  document.body.appendChild(host);
  // No forced open: preserve the page. Missing backend config makes bubble red.
  if (!state.config.apiBaseUrl) bubble.style.background = "#9f1239";
  void deps.onStart; void deps.onStop;
  return {
    host, open,
    destroy() { host.remove(); }
  };
}
