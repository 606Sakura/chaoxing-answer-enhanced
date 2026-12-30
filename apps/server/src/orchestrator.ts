import type { Answer, AskRequest, AskResponse, BankCandidate, LlmConfig, Question, QuestionType, ServerSettings } from "@xxt/protocol";
import { AskResponseSchema, PROTOCOL_VERSION } from "@xxt/protocol";
import {
  type BankAdapter,
  type HttpFetch,
  legacyTypeFor
} from "@xxt/adapters";
import { CONFIDENCE_THRESHOLDS, deriveStructuralConfidence, isSubjectiveType } from "./confidence.js";
import { AnswerMismatchError, answerFromBankCandidate, normalizeLlmPayload } from "./normalizer.js";
import type { LlmClient } from "./llm.js";
import { OpenAiCompatibleClient } from "./llm.js";

export type ProviderErrorCode =
  | "no_answer" | "rate_limited" | "auth_invalid" | "upstream_error"
  | "network_error" | "timeout" | "schema_changed" | "invalid_response";

export interface ProviderResult {
  candidate: BankCandidate | null;
  errorCode?: ProviderErrorCode;
  latencyMs: number;
  skipped?: "circuit_open" | "disabled" | "unsupported_type" | "missing_token";
}

export interface ProviderRunner {
  run(adapter: BankAdapter, question: Question, token: string, signal: AbortSignal, ctx: { workId?: string; courseId?: string }): Promise<ProviderResult>;
}

export interface OrchestratorDeps {
  settings: ServerSettings;
  fetch: HttpFetch;
  llm?: LlmClient;
  providerRunner?: ProviderRunner;
  /** Optional settings override for tests / BYOK request settings. */
  resolveSettings?: () => ServerSettings;
}

interface Headers {
  tikuTokens: Record<string, string>;
  llm?: { apiKey?: string; baseUrl?: string; model?: string; allowVision?: boolean };
}

const CIRCUIT_BREAK_AFTER = 2;
const CIRCUIT_COOLDOWN_MS = 60_000;

/**
 * Pure orchestration: cached providers first, then LLM. It never persists
 * question text or keys. It emits AskResponse only.
 */
export class AnswerOrchestrator {
  private readonly llm: LlmClient;
  private readonly runner: ProviderRunner;
  private readonly failures = new Map<string, { count: number; openUntil: number }>();

  constructor(private readonly deps: OrchestratorDeps) {
    this.llm = deps.llm ?? new OpenAiCompatibleClient();
    this.runner = deps.providerRunner ?? defaultProviderRunner(deps.fetch);
  }

  async answer(req: AskRequest, headers: Headers, signal: AbortSignal): Promise<AskResponse> {
    const started = Date.now();
    const settings = this.deps.resolveSettings?.() ?? this.deps.settings;
    const question = req.question;
    const baseWarnings: string[] = [];
    let lastBankError: ProviderResult | null = null;
    const warnings: string[] = [];

    for (const provider of settings.providers) {
      if (!provider.enabled || !req.context.allowTiku) continue;
      const adapter = adapterFromConfig(provider);
      const token = headers.tikuTokens[provider.id];
      const state = this.failures.get(provider.id);
      if (state && state.count >= CIRCUIT_BREAK_AFTER && Date.now() < state.openUntil) {
        warnings.push(`provider_circuit_open:${provider.id}`);
        continue;
      }
      if (!token) {
        warnings.push(`provider_missing_token:${provider.id}`);
        continue;
      }
      const result = await this.runner.run(adapter, question, token, signal, {
        workId: req.bankContext?.workId,
        courseId: req.bankContext?.courseId
      });
      lastBankError = result;
      if (!result.candidate) {
        warnings.push(`provider_${result.errorCode ?? result.skipped ?? "unknown"}:${provider.id}`);
        if (result.errorCode && ["rate_limited", "upstream_error", "network_error", "timeout", "auth_invalid", "invalid_response", "schema_changed"].includes(result.errorCode)) {
          this.noteFailure(provider.id);
        }
        continue;
      }
      try {
        // Bank answers for subjective types are untrusted: only objective
        // types or blanks are accepted without LLM review.
        if (isSubjectiveType(question.type)) {
          warnings.push(`provider_subjective_not_accepted:${provider.id}`);
          continue;
        }
        const candidate = answerFromBankCandidate(result.candidate, question);
        const structural = deriveStructuralConfidence(question, candidate.answer, "bank");
        const score = Math.min(structural, candidate.confidence ?? 1);
        const threshold = CONFIDENCE_THRESHOLDS.answerable;
        if (score < threshold) {
          warnings.push("bank_low_confidence");
          continue;
        }
        this.noteSuccess(provider.id);
        return this.answered(req, candidate.answer, score, "derived", provider.id, "bank", false, started, candidate.explanation, [...baseWarnings, ...warnings]);
      } catch (err) {
        if (err instanceof AnswerMismatchError) {
          warnings.push(`bank_answer_mismatch:${provider.id}`);
          // Treat schema / incompatible answers as a transient provider miss,
          // but do not immediately trust the next bank blindly.
          this.noteFailure(provider.id);
        } else {
          throw err;
        }
      }
    }

    if (req.context.allowLlm) {
      const llmSettings: LlmConfig = {
        ...settings.llm,
        ...(headers.llm?.apiKey ? { apiKey: headers.llm.apiKey } : {}),
        ...(headers.llm?.baseUrl ? { baseUrl: headers.llm.baseUrl } : {}),
        ...(headers.llm?.model ? { model: headers.llm.model } : {}),
        ...(typeof headers.llm?.allowVision === "boolean" ? { allowVision: headers.llm.allowVision } : {})
      };
      if (llmSettings.enabled && llmSettings.baseUrl && llmSettings.model && llmSettings.apiKey) {
        try {
          const llmTimeout = Math.min(llmSettings.timeoutMs, Math.max(1000, settings.totalTimeoutMs - (Date.now() - started)));
          const llmSignal = AbortSignal.any([signal, AbortSignal.timeout(llmTimeout)]);
          const answer = await this.llm.answer(question, llmSettings, llmSignal);
          const structural = deriveStructuralConfidence(question, answer.candidate.answer, "llm");
          const reported = answer.candidate.confidence;
          const score = reported === undefined ? structural : Math.min(structural, reported);
          const mode = lastBankError?.candidate ? "llm" : "llm";
          const status = score >= CONFIDENCE_THRESHOLDS.reviewBelow && answer.candidate.answer ? "answered" : "needs_review";
          const warningsFinal = [...warnings];
          if (reported === undefined) warningsFinal.push("llm_no_confidence");
          if (isSubjectiveType(question.type)) warningsFinal.push("subjective_answer_needs_manual_grade");
          if (question.type === "drawing") warningsFinal.push("unsupported_type:drawing");
          return AskResponseSchema.parse({
            schemaVersion: PROTOCOL_VERSION,
            requestId: req.requestId,
            questionId: question.id,
            questionType: question.type,
            status: status === "answered" && warningsFinal.includes("unsupported_type:drawing") ? "needs_review" : status,
            answer: answer.candidate.answer,
            confidence: {
              score,
              basis: reported === undefined ? "derived" : "provider",
              threshold: CONFIDENCE_THRESHOLDS.answerable
            },
            source: {
              providerId: "llm",
              mode,
              fallback: Boolean(lastBankError),
              latencyMs: Date.now() - started
            },
            ...(answer.candidate.explanation ? { explanation: answer.candidate.explanation } : {}),
            warnings: [...new Set(warningsFinal)]
          });
        } catch (err) {
          const code = (err as { code?: string }).code;
          if (code) warnings.push(`llm_${code.replace(/^llm_/, "")}`);
          else warnings.push("llm_error");
        }
      } else {
        warnings.push("llm_not_configured");
      }
    }

    // No answer. Confidence is zero; never use fixed “B/ABCD/错” guesses here.
    warnings.push("needs_review");
    return AskResponseSchema.parse({
      schemaVersion: PROTOCOL_VERSION,
      requestId: req.requestId,
      questionId: question.id,
      questionType: question.type,
      status: "needs_review",
      answer: null,
      confidence: { score: 0, basis: "derived", threshold: CONFIDENCE_THRESHOLDS.answerable },
      source: {
        providerId: lastBankError ? "none" : "none",
        mode: "none",
        fallback: false,
        latencyMs: Date.now() - started
      },
      warnings
    });
  }

  noteSuccess(providerId: string): void {
    this.failures.delete(providerId);
  }

  noteFailure(providerId: string): void {
    const state = this.failures.get(providerId) ?? { count: 0, openUntil: 0 };
    state.count += 1;
    if (state.count >= CIRCUIT_BREAK_AFTER) state.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    this.failures.set(providerId, state);
  }

  private answered(
    req: AskRequest,
    answer: Answer,
    score: number,
    basis: "derived" | "provider",
    providerId: string,
    mode: "bank" | "llm",
    fallback: boolean,
    started: number,
    explanation?: string,
    warnings?: string[]
  ): AskResponse {
    const warningList = [...(warnings ?? [])];
    return AskResponseSchema.parse({
      schemaVersion: PROTOCOL_VERSION,
      requestId: req.requestId,
      questionId: req.question.id,
      questionType: req.question.type,
      status: score >= CONFIDENCE_THRESHOLDS.reviewBelow ? "answered" : "needs_review",
      answer,
      confidence: { score, basis, threshold: CONFIDENCE_THRESHOLDS.answerable },
      source: { providerId, mode, fallback, latencyMs: Date.now() - started },
      ...(explanation ? { explanation } : {}),
      warnings: warningList
    });
  }
}

export function adapterFromConfig(provider: ServerSettings["providers"][number]): BankAdapter {
  return {
    providerId: provider.id,
    kind: provider.answerType === "chaoXing-v3" ? "chaoXing-v3" : "icodef-wyn-nb",
    typeMap: provider.typeMap ?? { single: "0", multiple: "1", judgement: "3", blank: "2" },
    enabled: provider.enabled,
    buildRequest(input, token) {
      const request = provider.request;
      const vars = {
        "question.stem": input.question.normalizedStem || input.question.stem,
        "question.type": input.legacyType ?? "",
        "question.id": input.workId ?? "",
        "question.courseId": input.courseId ?? "",
        token
      };
      const fill = (v: string) => v.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, k: string) => String(vars[k as keyof typeof vars] ?? ""));
      const url = new URL(fill(request.url));
      for (const [k, v] of Object.entries(request.query ?? {})) url.searchParams.set(k, fill(v));
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(request.headers)) headers[k] = fill(v).replace(/^Bearer\s+$/i, token);
      let body: string | undefined;
      if (request.method === "POST" && request.form) {
        headers["Content-Type"] ??= "application/x-www-form-urlencoded";
        body = new URLSearchParams(Object.fromEntries(Object.entries(request.form).map(([k, v]) => [k, fill(v)]))).toString();
      } else if (request.method === "POST" && request.json !== undefined) {
        headers["Content-Type"] ??= "application/json";
        body = JSON.stringify(request.json).replace(/\{\{\s*(token|question\.stem|question\.type|question\.id|question\.courseId)\s*\}\}/g, (_m, k: string) => JSON.stringify(vars[k as keyof typeof vars] ?? "").slice(1, -1));
      }
      return { method: request.method, url: url.toString(), headers, ...(body ? { body } : {}) };
    },
    parseResponse(json) {
      if (!json || typeof json !== "object") return null;
      const getPath = (path: string) => path.replace(/^\$\.?/, "").split(".").filter(Boolean).reduce<unknown>((cur, key) => {
        if (cur === null || typeof cur !== "object") return undefined;
        return (cur as Record<string, unknown>)[key];
      }, json);
      const ok = getPath(provider.response.okPath);
      if (ok !== provider.response.okEquals) return null;
      const rawAnswer = getPath(provider.response.answerPath);
      if (rawAnswer === null || rawAnswer === undefined) return null;
      return {
        providerId: provider.id,
        rawAnswer: Array.isArray(rawAnswer) ? rawAnswer.map(String) : String(rawAnswer),
        confidence: (() => {
          const confidence = provider.response.confidencePath ? Number(getPath(provider.response.confidencePath)) : NaN;
          return Number.isFinite(confidence) ? confidence : undefined;
        })(),
        ...(provider.response.explanationPath ? { explanation: String(getPath(provider.response.explanationPath) ?? "") || undefined } : {}),
        raw: json
      };
    },
    classifyError(json) {
      if (!json || typeof json !== "object") return { code: "invalid_response", message: "题库返回结构异常" };
      const getPath = (path: string) => path.replace(/^\$\.?/, "").split(".").filter(Boolean).reduce<unknown>((cur, key) => cur && typeof cur === "object" ? (cur as Record<string, unknown>)[key] : undefined, json);
      const ok = getPath(provider.response.okPath);
      if (ok !== provider.response.okEquals) return { code: "no_answer", message: "题库未收录或鉴权失败" };
      return null;
    }
  };
}

export function defaultProviderRunner(fetchImpl: HttpFetch): ProviderRunner {
  return {
    async run(adapter, question, token, signal, ctx): Promise<ProviderResult> {
      const started = Date.now();
      const legacyType = legacyTypeFor(question.type);
      if (legacyType === undefined) return { candidate: null, skipped: "unsupported_type", errorCode: "no_answer", latencyMs: 0 };
      const built = adapter.buildRequest({ question, legacyType, workId: ctx.workId, courseId: ctx.courseId }, token);
      try {
        let last: ProviderResult | null = null;
        for (let attempt = 0; attempt <= 1; attempt++) {
          const res = await fetchImpl(built.url, {
            method: built.method,
            headers: built.headers,
            ...(built.body ? { body: built.body } : {}),
            signal: AbortSignal.any([signal, AbortSignal.timeout(adapter.kind === "chaoXing-v3" ? 5000 : 4000)])
          });
          if (res.status === 401 || res.status === 403) {
            return { candidate: null, errorCode: "auth_invalid", latencyMs: Date.now() - started };
          }
          if (res.status === 429 || res.status >= 500) {
            last = { candidate: null, errorCode: res.status === 429 ? "rate_limited" : "upstream_error", latencyMs: Date.now() - started };
            if (attempt === 0) {
              await sleep(200 + Math.floor(Math.random() * 150), signal);
              continue;
            }
            return last;
          }
          if (res.status < 200 || res.status >= 300) return { candidate: null, errorCode: "upstream_error", latencyMs: Date.now() - started };
          let json: unknown;
          try { json = await res.json(); } catch { return { candidate: null, errorCode: "invalid_response", latencyMs: Date.now() - started }; }
          const candidate = adapter.parseResponse(json, { question, legacyType, workId: ctx.workId, courseId: ctx.courseId });
          if (candidate) return { candidate: { ...candidate, providerId: adapter.providerId }, latencyMs: Date.now() - started };
          const err = adapter.classifyError(json);
          return { candidate: null, errorCode: err?.code === "rate_limited" ? "rate_limited" : err?.code === "no_answer" ? "no_answer" : "invalid_response", latencyMs: Date.now() - started };
        }
        return last ?? { candidate: null, errorCode: "upstream_error", latencyMs: Date.now() - started };
      } catch (err) {
        if (signal.aborted) return { candidate: null, errorCode: "timeout", latencyMs: Date.now() - started };
        const name = (err as { name?: string }).name;
        return { candidate: null, errorCode: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network_error", latencyMs: Date.now() - started };
      }
    }
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

// Keep normalizer import used in this module for LLM fallback types.
void normalizeLlmPayload;
