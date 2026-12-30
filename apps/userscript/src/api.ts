import type { AskRequest, AskResponse } from "@xxt/protocol";
import { AskResponseSchema } from "@xxt/protocol";
import type { GmSurface, GmResponse } from "./gm.js";
import type { FrontendConfig, Secrets } from "./config.js";

export class ApiError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false) {
    super(message);
  }
}

export interface AnswerRequestOptions {
  signal?: AbortSignal;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  allowVision?: boolean;
  requestId?: string;
}

export interface ApiClientDeps {
  gm: GmSurface;
  getConfig: () => { config: FrontendConfig; secrets: Secrets };
  randomUUID?: () => string;
  now?: () => number;
}

function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function normalizeApiBase(input: string): string {
  return input.trim().replace(/\/+$/, "");
}

export class ApiClient {
  constructor(private readonly deps: ApiClientDeps) {}

  private requestId(opts?: AnswerRequestOptions): string {
    return opts?.requestId ?? `req_${uuid()}`;
  }

  async ask(body: Omit<AskRequest, "schemaVersion" | "requestId" | "context"> & { context?: Partial<AskRequest["context"]> }, options: AnswerRequestOptions = {}): Promise<AskResponse> {
    const { config, secrets } = this.deps.getConfig();
    if (!config.apiBaseUrl) throw new ApiError("backend_not_configured", "未配置后端 API 地址");
    if (globalThis.location?.protocol === "https:" && /^http:\/\//i.test(config.apiBaseUrl) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(config.apiBaseUrl)) {
      throw new ApiError("insecure_transport", "HTTPS 页面需要 HTTPS 后端或本机地址");
    }
    const request: AskRequest = {
      schemaVersion: 1,
      requestId: this.requestId(options),
      ...body,
      context: {
        allowTiku: true,
        allowLlm: true,
        allowVision: config.llm.allowVision,
        strict: true,
        language: "auto",
        scene: config.scene,
        ...(body.context ?? {})
      }
    };
    const tikuTokens: Record<string, string> = {};
    for (const p of config.providers) {
      const token = secrets.tikuTokens[p.id];
      if (token) tikuTokens[p.id] = token;
    }
    const llmKey = options.apiKey ?? secrets.llmApiKey;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-client-id": await this.clientId(),
      "x-request-id": request.requestId,
      "x-tiku-tokens": JSON.stringify(tikuTokens),
      "x-client-config": JSON.stringify({
        enabledProviders: Object.fromEntries(config.providers.map((p) => [p.id, p.enabled])),
        llm: {
          enabled: config.llm.enabled,
          allowVision: options.allowVision ?? config.llm.allowVision,
          timeoutMs: config.llm.timeoutMs,
          maxRetries: config.llm.maxRetries,
          temperature: config.llm.temperature
        }
      })
    };
    if (llmKey) headers["x-llm-key"] = llmKey;
    const baseUrl = options.baseUrl ?? config.llm.baseUrl;
    const model = options.model ?? config.llm.model;
    if (config.llm.enabled) {
      if (baseUrl) headers["x-llm-base-url"] = baseUrl;
      if (model) headers["x-llm-model"] = model;
      headers["x-llm-vision"] = (options.allowVision ?? config.llm.allowVision) ? "1" : "0";
    }
    const raw = await this.http({
      method: "POST",
      url: `${normalizeApiBase(config.apiBaseUrl)}/api/v1/answers`,
      headers,
      data: JSON.stringify(request),
      timeout: config.llm.timeoutMs + 15000,
      signal: options.signal
    });
    let json: unknown;
    try { json = JSON.parse(raw.responseText ?? ""); } catch { throw new ApiError("invalid_backend_response", "后端返回了无法解析的响应"); }
    if (raw.status === 429) throw new ApiError("rate_limited", "后端请求过于频繁，请稍后再试", true);
    if (raw.status === 401) throw new ApiError("api_key_required", "请先在设置中填写题库 Token 或 LLM API Key");
    if (raw.status === 400) throw new ApiError("invalid_request", (json as { message?: string })?.message ?? "请求参数错误");
    if (!raw.status || raw.status >= 500) throw new ApiError("backend_unavailable", "后端暂时不可用", true);
    if (raw.status < 200 || raw.status >= 300) throw new ApiError("backend_request_failed", "后端请求失败", false);
    const parsed = AskResponseSchema.safeParse(json);
    if (!parsed.success) throw new ApiError("invalid_backend_response", "后端响应格式不符合契约");
    return parsed.data;
  }

  /** Lightweight connectivity test: answer a trivial single-choice question. */
  async testConnection(options: AnswerRequestOptions = {}): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await this.ask({
        question: {
          id: "connection-test",
          type: "single",
          stem: "测试：中国的首都是哪座城市？",
          options: [{ id: "A", text: "北京" }, { id: "B", text: "上海" }],
          images: [],
          blanks: [],
          hints: []
        },
        context: { scene: "practice" }
      }, { ...options, requestId: `req_test_${uuid()}` });
      return { ok: true, detail: `连接正常（${res.source.mode} / ${res.status}）` };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : "连接失败" };
    }
  }

  private async clientId(): Promise<string> {
    const existing = await this.deps.gm.getValue<string>("xxtAnswer.clientId", "");
    if (existing) return existing;
    const id = `client_${uuid()}`;
    await this.deps.gm.setValue("xxtAnswer.clientId", id);
    return id;
  }

  private http(options: {
    method: string;
    url: string;
    headers: Record<string, string>;
    data: string;
    timeout: number;
    signal?: AbortSignal;
  }): Promise<GmResponse> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => { if (!settled) { settled = true; fn(); } };
      const onAbort = () => finish(() => reject(new ApiError("aborted", "请求已取消")));
      options.signal?.addEventListener("abort", onAbort, { once: true });
      const finalize = (cb: () => void) => { options.signal?.removeEventListener("abort", onAbort); cb(); };
      this.deps.gm.xmlhttpRequest({
        method: options.method,
        url: options.url,
        headers: options.headers,
        data: options.data,
        timeout: options.timeout,
        onload: (res) => finish(() => finalize(() => resolve(res))),
        onerror: (res) => finish(() => finalize(() => reject(new ApiError(res.error?.includes("@connect") ? "connect_permission" : "backend_unreachable", res.error?.includes("@connect") ? "请在 ScriptCat 中允许访问后端域名（@connect）" : "无法连接后端服务", true)))),
        ontimeout: () => finish(() => finalize(() => reject(new ApiError("timeout", "请求超时", true))))
      });
    });
  }
}
