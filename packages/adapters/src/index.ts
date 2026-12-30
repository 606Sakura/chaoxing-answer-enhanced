/**
 * Question-bank protocol adapters. Adapters only describe how to build a
 * request and how to read its raw answer. Selection, confidence and fallback
 * live in @xxt/server.
 *
 * The two built-in protocols are the ones present in the original userscript.
 * No live provider response fixture existed; treat these as inferred contracts
 * until a user supplies a real token and response sample.
 */
import type { BankCandidate, ProviderConfig, ProviderSearchInput, QuestionType } from "@xxt/protocol";

export interface HttpResponseLike {
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type HttpFetch = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  }
) => Promise<HttpResponseLike>;

export interface BuildRequestOptions {
  /** User supplied token; NEVER put in URL or store in logs. */
  token: string;
  /** Chat/open responses go to a different host, must not be forwarded banks. */
  userId?: string;
  finalUrl?: string;
}

export interface BankAdapter {
  readonly providerId: string;
  readonly kind: "chaoXing-v3" | "icodef-wyn-nb" | "custom";
  readonly typeMap: Partial<Record<QuestionType, string>>;
  readonly enabled: boolean;
  buildRequest(
    input: ProviderSearchInput,
    token: string,
    baseUrl?: string
  ): { method: "GET" | "POST"; url: string; headers: Record<string, string>; body?: string; form?: Record<string, string> };
  parseResponse(json: unknown, input: ProviderSearchInput): BankCandidate | null;
  classifyError(json: unknown): { code: string; message: string } | null;
}

export function interpolate(template: string, vars: Record<string, string | number | undefined | null>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) => {
    const v = vars[key];
    return v === undefined || v === null ? "" : String(v);
  });
}

export function extractPath(obj: unknown, path: string | undefined): unknown {
  if (!path) return undefined;
  const parts = path.replace(/^\$\.?/, "").split(".").filter(Boolean);
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur === null || typeof cur !== "object") return undefined;
    const arr = Array.isArray(cur) ? cur[Number(p)] : undefined;
    cur = arr !== undefined ? arr : (cur as Record<string, unknown>)[p];
  }
  return cur;
}

export function toRawAnswer(value: unknown, format: "string" | "array"): string | string[] | null {
  if (Array.isArray(value)) {
    const arr = value.map((v) => String(v).trim()).filter(Boolean);
    return arr.length ? arr : null;
  }
  if (typeof value !== "string" && typeof value !== "number") return null;
  const s = String(value).trim();
  if (!s) return null;
  return format === "array" ? s.split(/[#|]+/).map((x) => x.trim()).filter(Boolean) : s;
}

/** Built-in icodef adapter, based on original script's POST /wyn-nb?v=4. */
export function createIcodefAdapter(overrides?: Partial<ProviderConfig>): BankAdapter {
  const cfg = overrides;
  return {
    providerId: cfg?.id ?? "icodef",
    kind: "icodef-wyn-nb",
    typeMap: { single: "0", multiple: "1", judgement: "3", blank: "2" },
    enabled: cfg?.enabled ?? true,
    buildRequest(input, token, baseUrl = "https://cx.icodef.com/wyn-nb?v=4") {
      const form: Record<string, string> = {
        question: input.question.normalizedStem || input.question.stem
      };
      if (input.legacyType !== undefined) form.type = String(input.legacyType);
      if (input.workId) form.id = input.workId;
      // Original server expects form-urlencoded + Authorization; preserve exactly.
    return {
      method: "POST",
        url: baseUrl,
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: token
        },
        form
      };
    },
    parseResponse(json) {
      if (!json || typeof json !== "object") return null;
      const obj = json as Record<string, unknown>;
      if (obj.code === -1 || obj.code === "-1") return null;
      const rawAnswer = toRawAnswer(obj.data, "string");
      if (rawAnswer === null) return null;
      return {
        providerId: "icodef",
        rawAnswer,
        raw: json
      };
    },
    classifyError(json) {
      if (!json || typeof json !== "object") {
        return { code: "invalid_response", message: "题库返回无法解析的响应" };
      }
      const obj = json as Record<string, unknown>;
      const code = obj.code;
      const msg = typeof obj.msg === "string" ? obj.msg.slice(0, 200) : "";
      if (code === -1 || code === "-1") return { code: "no_answer", message: msg || "题库未收录该题" };
      if (code === -2 || code === "-2") return { code: "rate_limited", message: msg || "题库请求受限" };
      if (/限流|频繁|limit/i.test(msg)) return { code: "rate_limited", message: msg };
      return null;
    }
  };
}

/** Built-in legacy adapter, inferred from the original userscript's commented block. */
export function createLegacyBankAdapter(overrides?: Partial<ProviderConfig>): BankAdapter {
  const cfg = overrides;
  return {
    providerId: cfg?.id ?? "legacy",
    kind: "chaoXing-v3",
    typeMap: { single: "0", multiple: "1", judgement: "3", blank: "2" },
    enabled: cfg?.enabled ?? false,
    buildRequest(input, token, baseUrl = "http://14.29.190.187:54223/") {
      const q = input.question.normalizedStem || input.question.stem;
      const params = new URLSearchParams({ tm: q });
      if (input.legacyType !== undefined) params.set("type", String(input.legacyType));
      if (input.workId) params.set("wid", input.workId);
      if (input.courseId) params.set("courseid", input.courseId);
      const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
      return {
        method: "GET",
        url: `${base}chaoXing/v3/getAnswer.php?${params.toString()}`,
        headers: { Authorization: token }
      };
    },
    parseResponse(json) {
      if (!json || typeof json !== "object") return null;
      const obj = json as Record<string, unknown>;
      const rawAnswer = toRawAnswer(obj.data, "string");
      if (rawAnswer === null) return null;
      return {
        providerId: "legacy",
        rawAnswer,
        raw: json
      };
    },
    classifyError(json) {
      if (!json || typeof json !== "object") {
        return { code: "invalid_response", message: "备用题库返回无法解析的响应" };
      }
      const obj = json as Record<string, unknown>;
      const code = obj.code;
      const msg = typeof obj.msg === "string" ? obj.msg.slice(0, 200) : "";
      if (code === -1 || code === "-1" || code === 404) return { code: "no_answer", message: msg || "备用题库未收录该题" };
      if (code === -2 || code === "-2") return { code: "rate_limited", message: msg || "备用题库请求受限" };
      return null;
    }
  };
}

export const V3_TYPE_LEGACY = { single: 0, multiple: 1, judgement: 3 } as const;

export function legacyTypeFor(type: QuestionType): number | undefined {
  if (type === "single") return 0;
  if (type === "multiple") return 1;
  if (type === "judgement") return 3;
  if (type === "blank") return 2;
  return undefined;
}

export function builtInAdapters(): BankAdapter[] {
  return [createIcodefAdapter(), createLegacyBankAdapter()];
}
