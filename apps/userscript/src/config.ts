import type { GmSurface } from "./gm.js";

export const CONFIG_KEY = "xxtAnswer.config.v1";
export const SECRETS_KEY = "xxtAnswer.secrets.v1";

export type LlmPreset = "deepseek" | "qwen" | "openai" | "zhipu" | "custom";

export interface LlmPresetValues {
  baseUrl: string;
  model: string;
  label: string;
}

export const LLM_PRESETS: Record<LlmPreset, LlmPresetValues> = {
  deepseek: { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  qwen: { label: "通义千问（DashScope 兼容）", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  zhipu: { label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash" },
  custom: { label: "自定义 / 中转站", baseUrl: "", model: "" }
};

export interface ProviderToggle {
  id: string;
  enabled: boolean;
}

export interface FrontendConfig {
  schemaVersion: 1;
  apiBaseUrl: string;
  providers: ProviderToggle[];
  llm: {
    enabled: boolean;
    preset: LlmPreset;
    baseUrl: string;
    model: string;
    allowVision: boolean;
    timeoutMs: number;
    maxRetries: number;
    temperature: number;
  };
  behavior: {
    minQuestionDelayMs: number;
    maxQuestionDelayMs: number;
    enableBehaviorPacing: boolean;
    autoSubmit: boolean;
    autoSave: boolean;
    chapterQuizMinCoverage: number;
    chapterQuizAvgConfidence: number;
    chapterQuizMinItemConfidence: number;
    allowGuess: boolean;
  };
  privacy: {
    allowRemote: boolean;
    allowImageUpload: boolean;
  };
  scene: "chapter_quiz" | "homework" | "practice" | "exam" | "unknown";
}

export interface Secrets {
  tikuTokens: Record<string, string>;
  llmApiKey: string;
}

export const DEFAULT_CONFIG: FrontendConfig = {
  schemaVersion: 1,
  apiBaseUrl: "",
  providers: [
    { id: "icodef", enabled: true },
    { id: "legacy", enabled: false }
  ],
  llm: {
    enabled: true,
    preset: "deepseek",
    baseUrl: LLM_PRESETS.deepseek.baseUrl,
    model: LLM_PRESETS.deepseek.model,
    allowVision: false,
    timeoutMs: 30000,
    maxRetries: 1,
    temperature: 0
  },
  behavior: {
    minQuestionDelayMs: 4000,
    maxQuestionDelayMs: 10000,
    enableBehaviorPacing: true,
    autoSubmit: false,
    autoSave: true,
    chapterQuizMinCoverage: 0.8,
    chapterQuizAvgConfidence: 0.85,
    chapterQuizMinItemConfidence: 0.75,
    allowGuess: false
  },
  privacy: {
    allowRemote: true,
    allowImageUpload: false
  },
  scene: "homework"
};

export const DEFAULT_SECRETS: Secrets = { tikuTokens: {}, llmApiKey: "" };

function plainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function clamp01(v: unknown, fallback: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return Math.max(0, Math.min(1, n));
}

function mergeConfig(raw: unknown): FrontendConfig {
  const base = structuredClone(DEFAULT_CONFIG);
  if (!plainObject(raw)) return base;
  if (typeof raw.apiBaseUrl === "string") base.apiBaseUrl = raw.apiBaseUrl.trim().replace(/\/+$/, "");
  if (Array.isArray(raw.providers)) {
    const allowed = new Set(base.providers.map((p) => p.id));
    base.providers = raw.providers.flatMap((p) => {
      if (!plainObject(p) || typeof p.id !== "string" || !allowed.has(p.id)) return [];
      return [{ id: p.id, enabled: p.enabled !== false }];
    });
    for (const defaultP of DEFAULT_CONFIG.providers) if (!base.providers.some((p) => p.id === defaultP.id)) base.providers.push({ ...defaultP });
  }
  if (plainObject(raw.llm)) {
    base.llm.enabled = raw.llm.enabled !== false;
    if (typeof raw.llm.preset === "string" && raw.llm.preset in LLM_PRESETS) base.llm.preset = raw.llm.preset as LlmPreset;
    if (typeof raw.llm.baseUrl === "string") base.llm.baseUrl = raw.llm.baseUrl.trim();
    if (typeof raw.llm.model === "string") base.llm.model = raw.llm.model.trim();
    base.llm.allowVision = raw.llm.allowVision === true;
    if (typeof raw.llm.timeoutMs === "number" && Number.isFinite(raw.llm.timeoutMs)) base.llm.timeoutMs = Math.max(5000, Math.min(120000, Math.round(raw.llm.timeoutMs)));
    if (typeof raw.llm.maxRetries === "number" && Number.isFinite(raw.llm.maxRetries)) base.llm.maxRetries = Math.max(0, Math.min(3, Math.round(raw.llm.maxRetries)));
    if (typeof raw.llm.temperature === "number" && Number.isFinite(raw.llm.temperature)) base.llm.temperature = Math.max(0, Math.min(2, raw.llm.temperature));
  }
  if (plainObject(raw.behavior)) {
    const b = raw.behavior;
    if (typeof b.enableBehaviorPacing === "boolean") base.behavior.enableBehaviorPacing = b.enableBehaviorPacing;
    if (typeof b.autoSubmit === "boolean") base.behavior.autoSubmit = b.autoSubmit;
    if (typeof b.autoSave === "boolean") base.behavior.autoSave = b.autoSave;
    base.behavior.allowGuess = b.allowGuess === true;
    if (typeof b.minQuestionDelayMs === "number" && Number.isFinite(b.minQuestionDelayMs)) base.behavior.minQuestionDelayMs = Math.max(0, Math.min(60000, Math.round(b.minQuestionDelayMs)));
    if (typeof b.maxQuestionDelayMs === "number" && Number.isFinite(b.maxQuestionDelayMs)) base.behavior.maxQuestionDelayMs = Math.max(0, Math.min(120000, Math.round(b.maxQuestionDelayMs)));
    base.behavior.chapterQuizMinCoverage = clamp01(b.chapterQuizMinCoverage, base.behavior.chapterQuizMinCoverage);
    base.behavior.chapterQuizAvgConfidence = clamp01(b.chapterQuizAvgConfidence, base.behavior.chapterQuizAvgConfidence);
    base.behavior.chapterQuizMinItemConfidence = clamp01(b.chapterQuizMinItemConfidence, base.behavior.chapterQuizMinItemConfidence);
  }
  if (plainObject(raw.privacy)) {
    base.privacy.allowRemote = raw.privacy.allowRemote !== false;
    base.privacy.allowImageUpload = raw.privacy.allowImageUpload === true;
  }
  if (["chapter_quiz", "homework", "practice", "exam", "unknown"].includes(String(raw.scene))) base.scene = raw.scene as FrontendConfig["scene"];
  return base;
}

export function validateConfig(config: FrontendConfig): string[] {
  const errors: string[] = [];
  if (!config.apiBaseUrl) errors.push("请填写后端 API 地址");
  else if (!/^https?:\/\//i.test(config.apiBaseUrl)) errors.push("后端 API 地址必须以 http:// 或 https:// 开头");
  else if (globalThis.location?.protocol === "https:" && /^http:\/\//i.test(config.apiBaseUrl) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(config.apiBaseUrl)) errors.push("HTTPS 页面只能使用 HTTPS 后端或本机 HTTP 地址");
  if (config.llm.enabled) {
    if (!config.llm.baseUrl) errors.push("LLM Base URL 不能为空");
    if (!config.llm.model) errors.push("LLM 模型名不能为空");
    if (globalThis.location?.protocol === "https:" && /^http:\/\//i.test(config.llm.baseUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(config.llm.baseUrl)) errors.push("公网 LLM 接口应使用 HTTPS");
  }
  if (config.behavior.maxQuestionDelayMs < config.behavior.minQuestionDelayMs) errors.push("最大间隔必须不小于最小间隔");
  return errors;
}

export async function loadState(gm: GmSurface): Promise<{ config: FrontendConfig; secrets: Secrets; migrated: boolean }> {
  const rawConfig = await gm.getValue<unknown>(CONFIG_KEY, undefined);
  const rawSecrets = await gm.getValue<unknown>(SECRETS_KEY, undefined);
  const config = mergeConfig(rawConfig);
  if (!config.apiBaseUrl) {
    const injected = (globalThis as unknown as { __XXT_ENHANCED_API_BASE__?: string }).__XXT_ENHANCED_API_BASE__;
    if (typeof injected === "string" && /^https?:\/\//i.test(injected)) config.apiBaseUrl = injected.replace(/\/+$/, "");
  }
  const secrets: Secrets = { tikuTokens: {}, llmApiKey: "" };
  if (plainObject(rawSecrets)) {
    if (plainObject(rawSecrets.tikuTokens)) {
      for (const [k, v] of Object.entries(rawSecrets.tikuTokens)) if (typeof v === "string") secrets.tikuTokens[k] = v;
    }
    if (typeof rawSecrets.llmApiKey === "string") secrets.llmApiKey = rawSecrets.llmApiKey;
  }
  let migrated = false;
  if (rawConfig === undefined || rawSecrets === undefined) {
    const oldToken = await gm.getValue<unknown>("tikutoken", undefined);
    if (!secrets.tikuTokens.icodef && typeof oldToken === "string" && oldToken.trim() && oldToken.trim() !== "111") {
      secrets.tikuTokens.icodef = oldToken.trim();
      migrated = true;
    }
  }
  // Never auto-migrate the old build's accuracy value as if it were
  // correctness; its semantic was ambiguous. Only preserve explicit toggles
  // when the new config did not exist and old values are well-formed.
  return { config, secrets, migrated };
}

export async function saveState(gm: GmSurface, config: FrontendConfig, secrets: Secrets): Promise<void> {
  await gm.setValue(CONFIG_KEY, config);
  await gm.setValue(SECRETS_KEY, secrets);
}

export { mergeConfig };
