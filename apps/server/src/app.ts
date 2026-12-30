import Fastify, { type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import type { AskRequest, AskResponse } from "@xxt/protocol";
import { AskRequestSchema, PROTOCOL_VERSION } from "@xxt/protocol";
import type { HttpFetch } from "@xxt/adapters";
import { AnswerOrchestrator, defaultProviderRunner } from "./orchestrator.js";
import { OpenAiCompatibleClient, type LlmFetch } from "./llm.js";
import { PROVIDER_HEADERS, defaultProviderConfigs } from "./defaults.js";
import { parseHeaderMap, parseJsonHeader } from "./identity.js";
import { ServerSettingsSchema } from "@xxt/protocol";

export interface ServerOptions {
  logLevel?: string;
  fetchImpl?: HttpFetch;
  llmFetchImpl?: LlmFetch;
  orchestrator?: AnswerOrchestrator;
  env?: NodeJS.ProcessEnv;
  resolveSettings?: () => ReturnType<typeof createSettings>;
}

const HTTP_FETCH: HttpFetch = async (input, init) => fetch(input, init);

export function createSettings(env: NodeJS.ProcessEnv = process.env) {
  const providers = (() => {
    try {
      return env.QUESTION_BANK_PROVIDERS ? JSON.parse(env.QUESTION_BANK_PROVIDERS) : defaultProviderConfigs();
    } catch {
      return defaultProviderConfigs();
    }
  })();
  return ServerSettingsSchema.parse({
    providers,
    llm: { enabled: false, baseUrl: "", model: "", allowVision: false, timeoutMs: 30000, maxRetries: 1, temperature: 0 },
    totalTimeoutMs: 45000
  });
}

export function createApp(options: ServerOptions = {}): FastifyInstance {
  const env = options.env ?? process.env;
  const app = Fastify({
    logger: {
      level: options.logLevel ?? env.LOG_LEVEL ?? "info",
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers['x-llm-key']",
          "req.headers['x-tiku-token']",
          "req.headers['x-tiku-tokens']",
          "headers.authorization"
        ],
        censor: "[REDACTED]"
      }
    },
    // Never log bodies via Fastify's default serializer. Request IDs are opaque.
    requestIdHeader: false,
    bodyLimit: 6_500_000,
    genReqId: () => `req_${randomUUID().replace(/-/g, "").slice(0, 20)}`
  });

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("x-request-id", req.id);
    return payload;
  });

  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    const allowed = (env.CORS_ALLOWED_ORIGINS ?? "https://mooc1.chaoxing.com,https://mooc1-api.chaoxing.com,https://www.chaoxing.com,https://i.chaoxing.com,https://mooc1-1.chaoxing.com,https://mooc1-2.chaoxing.com")
      .split(",").map((x) => x.trim()).filter(Boolean);
    if (origin && allowed.includes(origin)) {
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "Origin");
      reply.header("access-control-allow-headers", "content-type, authorization, x-client-id, x-request-id, x-tiku-token, x-tiku-tokens, x-llm-key, x-llm-base-url, x-llm-model, x-llm-vision");
      reply.header("access-control-allow-methods", "GET, POST, OPTIONS");
    }
    if (req.method === "OPTIONS") {
      reply.code(204).send();
    }
  });

  app.get("/healthz", async () => ({ ok: true, service: "chaoxing-answer-backend", version: PROTOCOL_VERSION }));

  // Minimal token-protected server-level rate limiter. BYOK deployments should
  // still put a reverse proxy in front; the limit is per client id, not a user.
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const perMinute = Math.max(5, Number(env.API_RATE_LIMIT_PER_MINUTE ?? 60));

  app.post("/api/v1/answers", async (request, reply) => {
    const clientId = String(request.headers["x-client-id"] ?? "anonymous").slice(0, 100);
    const bucket = buckets.get(clientId);
    const now = Date.now();
    if (!bucket || bucket.resetAt <= now) buckets.set(clientId, { count: 1, resetAt: now + 60_000 });
    else {
      bucket.count += 1;
      if (bucket.count > perMinute) {
        reply.header("retry-after", "60");
        return reply.code(429).send({ code: "rate_limited", message: "请求过于频繁，请稍后再试", retryable: true, traceId: request.id });
      }
    }

    const parsed = AskRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        code: "invalid_request",
        message: "请求格式不正确",
        retryable: false,
        traceId: request.id,
        fields: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })).slice(0, 10)
      });
    }
    const req: AskRequest = parsed.data;
    const signal = AbortSignal.any([AbortSignal.timeout(45_000)]);
    const header = (name: string) => {
      const v = request.headers[name];
      return Array.isArray(v) ? v[0] : v;
    };
    const tokens: Record<string, string> = parseHeaderMap(header(PROVIDER_HEADERS.tikuTokens));
    const legacyToken = header(PROVIDER_HEADERS.tikuId);
    if (legacyToken && !tokens.icodef) tokens.icodef = legacyToken;
    const llmKey = header(PROVIDER_HEADERS.llmKey);
    const llmBaseUrl = header(PROVIDER_HEADERS.llmBaseUrl);
    const llmModel = header(PROVIDER_HEADERS.llmModel);
    const llmVision = header(PROVIDER_HEADERS.llmVision);
    const llm = {
      ...(llmKey ? { apiKey: llmKey } : {}),
      ...(llmBaseUrl ? { baseUrl: llmBaseUrl } : {}),
      ...(llmModel ? { model: llmModel } : {}),
      ...(llmVision ? { allowVision: llmVision === "1" } : {})
    };
    const hasTiku = Object.keys(tokens).length > 0;
    const hasLlm = Boolean(llm.apiKey);
    if (!hasTiku && !hasLlm) {
      return reply.code(401).send({ code: "api_key_required", message: "请在 ScriptCat 设置中填写题库 Token 或 LLM API Key", retryable: false, traceId: request.id });
    }

    const settings = createSettings(env);
    const clientConfig = parseJsonHeader<{
      enabledProviders?: Record<string, boolean>;
      llm?: { enabled?: boolean; allowVision?: boolean; timeoutMs?: number; maxRetries?: number; temperature?: number; baseUrl?: string; model?: string };
    }>(header("x-client-config"), {});
    if (llm.baseUrl && llmKey && env.NODE_ENV === "production" && !/^https:\/\//i.test(llm.baseUrl)) {
      return reply.code(400).send({ code: "https_required", message: "公网部署时 LLM Base URL 必须使用 HTTPS", retryable: false, traceId: request.id });
    }
    // BYOK overrides endpoint/model per request. No keys are added to process env.
    const orchestrator = options.orchestrator ?? new AnswerOrchestrator({
      settings,
      fetch: options.fetchImpl ?? HTTP_FETCH,
      llm: new OpenAiCompatibleClient(options.llmFetchImpl),
      resolveSettings: () => {
        const base = options.resolveSettings?.() ?? settings;
        const next = structuredClone(base);
        if (llm.baseUrl || llm.model || typeof llm.allowVision === "boolean" || (hasLlm && !next.llm.baseUrl && !next.llm.model)) {
          next.llm = {
            ...next.llm,
            enabled: true,
            ...(llm.baseUrl ? { baseUrl: llm.baseUrl } : {}),
            ...(llm.model ? { model: llm.model } : {}),
            ...(typeof llm.allowVision === "boolean" ? { allowVision: llm.allowVision } : {})
          };
        }
        // Provider enable flags follow "token supplied for this request".
        // Never silently use a server-side token.
        const enabledMap = clientConfig.enabledProviders;
        next.providers = next.providers.map((p) => ({
          ...p,
          enabled: enabledMap?.[p.id] !== undefined ? Boolean(enabledMap[p.id]) : p.enabled,
        })).map((p) => ({ ...p, enabled: p.enabled && Boolean(tokens[p.id]) }));
        if (clientConfig.llm) {
          next.llm = {
            ...next.llm,
            enabled: clientConfig.llm.enabled !== false,
            ...(clientConfig.llm.allowVision !== undefined ? { allowVision: clientConfig.llm.allowVision } : {}),
            ...(clientConfig.llm.timeoutMs ? { timeoutMs: Math.min(120000, Math.max(5000, clientConfig.llm.timeoutMs)) } : {}),
            ...(clientConfig.llm.maxRetries !== undefined ? { maxRetries: Math.min(3, Math.max(0, clientConfig.llm.maxRetries)) } : {}),
            ...(clientConfig.llm.temperature !== undefined ? { temperature: Math.min(2, Math.max(0, clientConfig.llm.temperature)) } : {})
          };
        }
        return next;
      }
    });
    try {
      const response = await orchestrator.answer(req, { tikuTokens: tokens, ...(llmKey ? { llm } : {}) }, signal);
      // Strip volatile fields only; never include the original key here.
      return reply.code(200).send(response);
    } catch (error) {
      request.log.error({ traceId: request.id, error: error instanceof Error ? error.message : "unknown" });
      return reply.code(500).send({ code: "internal_error", message: "服务暂时不可用", retryable: true, traceId: request.id });
    }
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    const msg = err instanceof Error ? err.message : "unknown";
    const statusCode = typeof (err as { statusCode?: unknown } | null) === "object" && err !== null
      ? (err as { statusCode?: number }).statusCode
      : undefined;
    req.log.error({ traceId: req.id, error: msg });
    reply.code(statusCode && statusCode < 500 ? statusCode : 500).send({
      code: statusCode === 404 ? "not_found" : statusCode === 400 ? "invalid_request" : "internal_error",
      message: statusCode === 404 ? "接口不存在" : statusCode === 400 ? "请求格式不正确" : "服务暂时不可用",
      retryable: !statusCode || statusCode >= 500,
      traceId: req.id
    });
  });
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ code: "not_found", message: "接口不存在", retryable: false, traceId: req.id });
  });

  return app;
}
