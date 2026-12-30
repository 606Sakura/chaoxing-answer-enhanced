import type { AskResponse } from "@xxt/protocol";
import type { ApiClient } from "./api.js";
import type { FrontendConfig } from "./config.js";
import { checkResponseForQuestion, decideSubmit, type SubmissionMetrics } from "./decision.js";
import { fillAnswer } from "./filler.js";
import { parseQuestions, type ParsedQuestion } from "./parser.js";

export interface RunLogger {
  log(message: string, level?: "info" | "warn" | "error" | "success"): void;
}

export interface RunnerDeps {
  api: ApiClient;
  doc: Document;
  config: FrontendConfig;
  logger: RunLogger;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
}

export interface RunResult {
  status: "done" | "needs_review" | "stopped" | "error";
  metrics: SubmissionMetrics;
  unsupported: string[];
  warnings: string[];
  filledIds: string[];
  submit: boolean;
  save: boolean;
  reasons: string[];
}

function rngDelay(min: number, max: number, random = Math.random): number {
  const spread = Math.max(0, max - min);
  const base = min + random() * spread;
  return Math.round(base);
}

function cancellableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

/**
 * Sequential, cancellable answering loop. It asks one question at a time,
 * fills it, and accumulates a conservative submission gate. The caller
 * executes save/submit using the page's own submit mechanisms.
 */
export class QuizRunner {
  private stopController = new AbortController();
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Optional per-question hook used by tests or page-level instrumentation. */

  constructor(private readonly deps: RunnerDeps) {
    this.sleep = deps.sleep ?? cancellableSleep;
  }

  stop(): void {
    this.stopController.abort();
  }

  async run(): Promise<RunResult> {
    const { api, doc, config, logger } = this.deps;
    const parsed = parseQuestions(doc);
    const { behavior } = config;
    const total = parsed.totalDetected;
    logger.log(`解析完成：${parsed.questions.length}/${total} 题（适配器：${parsed.adapter}）`, "info");
    const unsupported: string[] = [];
    const warnings: string[] = [...parsed.warnings];
    const filledIds: string[] = [];
    const skippedIds: string[] = [];
    const confidences: number[] = [];
    const lowIds: string[] = [];
    let aborted = false;

    if (!config.privacy.allowRemote) {
      return this.finish("stopped", total, filledIds, skippedIds, confidences, lowIds, unsupported, [...warnings, "remote_processing_disabled"], false);
    }
    // Detect questions that could not be parsed at all.
    if (!parsed.questions.length || parsed.questions.length !== total) unsupported.push("解析失败或空题");

    for (let i = 0; i < parsed.questions.length; i++) {
      const parsedQ = parsed.questions[i]!;
      if (this.stopController.signal.aborted) { aborted = true; break; }
      if (i > 0 && behavior.enableBehaviorPacing) {
        await this.sleep(rngDelay(behavior.minQuestionDelayMs, behavior.maxQuestionDelayMs, this.deps.random), this.stopController.signal);
        if (this.stopController.signal.aborted) { aborted = true; break; }
      }
      logger.log(`(${i + 1}/${parsed.questions.length}) 正在查询第 ${i + 1} 题…`, "info");
      try {
        const response = await api.ask(
          { question: this.pruneImages(parsedQ, config), ...(this.bankContext ? { bankContext: this.bankContext } : {}) },
          { signal: this.stopController.signal }
        );
        const decision = checkResponseForQuestion(parsedQ.question, response, response.requestId);
        if (decision.action === "skip" || !response.answer) {
          skippedIds.push(parsedQ.question.id);
          warnings.push(...response.warnings);
          logger.log(`第 ${i + 1} 题：未得到可靠答案（${response.status}），留待复核`, "warn");
          continue;
        }
        const fill = fillAnswer(parsedQ, response.answer);
        if (!fill.ok) {
          skippedIds.push(parsedQ.question.id);
          lowIds.push(parsedQ.question.id);
          if (fill.warning) warnings.push(fill.warning);
          logger.log(`第 ${i + 1} 题：回填校验失败，已跳过，不自动提交`, "warn");
          continue;
        }
        filledIds.push(parsedQ.question.id);
        confidences.push(decision.confidence);
        warnings.push(...response.warnings);
        if (decision.confidence < behavior.chapterQuizMinItemConfidence) lowIds.push(parsedQ.question.id);
        logger.log(`第 ${i + 1} 题：已填写（${response.source.mode}，置信度 ${decision.confidence.toFixed(2)}）`, response.status === "needs_review" ? "warn" : "success");
        if (response.status === "needs_review") warnings.push(`question_${parsedQ.question.id}_needs_review`);
      } catch (err) {
        const message = err instanceof Error ? err.message : "未知错误";
        const abortedError = /取消|abort/i.test(message);
        warnings.push(`question_${parsedQ.question.id}_request_failed`);
        skippedIds.push(parsedQ.question.id);
        if (abortedError) { aborted = true; break; }
        // Auth/config/connect errors will fail identically for every
        // remaining question; stop early instead of burning quota/time.
        if (/api_key_required|backend_not_configured|connect_permission|invalid_request/.test((err as { code?: string }).code ?? "")) {
          warnings.push("run_stopped_on_configuration_error");
          aborted = true;
          break;
        }
        logger.log(`第 ${i + 1} 题：请求失败（${message}）`, "error");
      }
    }

    // `done` is never fabricated here: the caller promotes a fully filled
    // run only after the page provides a positive save/submit receipt.
    return this.finish(aborted ? "stopped" : "needs_review", total, filledIds, skippedIds, confidences, lowIds, unsupported, warnings, aborted);
  }

  private pruneImages(q: ParsedQuestion, config: FrontendConfig): ParsedQuestion["question"] {
    if (config.privacy.allowImageUpload && config.llm.allowVision) return q.question;
    return { ...q.question, images: [] };
  }

  /** Optional bank context from the current homework URL; never persisted. */
  bankContext?: { workId?: string; courseId?: string };

  private finish(
    status: "done" | "needs_review" | "stopped",
    total: number,
    filledIds: string[],
    skippedIds: string[],
    confidences: number[],
    lowIds: string[],
    unsupported: string[],
    warnings: string[],
    aborted: boolean
  ): RunResult {
    const { config } = this.deps;
    const b = config.behavior;
    const coverage = total > 0 ? filledIds.length / total : 0;
    const avgConfidence = confidences.length ? confidences.reduce((a, c) => a + c, 0) / confidences.length : 0;
    const minConfidence = confidences.length ? Math.min(...confidences) : 0;
    const metrics: SubmissionMetrics = {
      total, filled: filledIds.length, coverage, avgConfidence, minConfidence,
      unanswered: skippedIds, lowConfidence: lowIds
    };
    const gate = aborted
      ? { submit: false, save: true, reasons: ["用户已停止；先保存已填答案"] }
      : decideSubmit({
        scene: config.scene,
        autoSubmit: b.autoSubmit,
        allowGuess: b.allowGuess,
        minCoverage: b.chapterQuizMinCoverage,
        avgConfidence: b.chapterQuizAvgConfidence,
        minItemConfidence: b.chapterQuizMinItemConfidence,
        metrics,
        unsupported,
        warnings: [...new Set(warnings)]
      });
    // `done` is intentionally never declared by the runner itself: only the
    // page adapter can confirm a save/submit receipt. Callers promote a
    // fully filled, saved, non-exam run to 'done' only after positive proof.
    const finalStatus: RunResult["status"] = aborted && filledIds.length === 0 ? "error" : aborted ? "stopped" : status === "done" ? "done" : "needs_review";
    return { status: finalStatus, metrics, unsupported, warnings: [...new Set(warnings)], filledIds: [...filledIds], ...gate };
  }
}

export { rngDelay };
