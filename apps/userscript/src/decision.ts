import type { AskResponse, Question } from "@xxt/protocol";

export type BakeryDecision =
  | { action: "fill"; confidence: number }
  | { action: "skip"; confidence: number };

/** Does the response belong to the question we asked, and is its shape usable? */
export function checkResponseForQuestion(question: Question, resp: AskResponse, requestId: string): BakeryDecision {
  if (resp.requestId !== requestId) return { action: "skip", confidence: 0 };
  if (question.id && resp.questionId && resp.questionId !== question.id) return { action: "skip", confidence: 0 };
  if (!resp.answer) return { action: "skip", confidence: 0 };
  if (question.type === "single" || question.type === "multiple") {
    const ids = resp.answer.choiceIds;
    if (!ids.length) return { action: "skip", confidence: 0 };
    if (!ids.every((id) => question.options.some((o) => o.id === id))) return { action: "skip", confidence: 0 };
    if (question.type === "single" && ids.length !== 1) return { action: "skip", confidence: 0 };
    if (question.type === "multiple" && ids.length < 2) return { action: "skip", confidence: 0 };
  }
  if (question.type === "judgement") {
    if (!["true", "false"].includes(resp.answer.values[0] ?? "")) return { action: "skip", confidence: 0 };
  }
  if (question.type === "blank") {
    const expected = Math.max(question.blanks.length, 1);
    if (resp.answer.kind === "blanks" && resp.answer.values.length < expected) return { action: "skip", confidence: 0 };
  }
  if (question.type === "drawing") return { action: "skip", confidence: 0 };
  return { action: "fill", confidence: resp.confidence.score };
}

export interface SubmissionMetrics {
  total: number;
  filled: number;
  coverage: number;
  avgConfidence: number;
  minConfidence: number;
  unanswered: string[];
  lowConfidence: string[];
}

export interface SubmitGateInput {
  scene: "chapter_quiz" | "homework" | "practice" | "exam" | "unknown";
  autoSubmit: boolean;
  allowGuess: boolean;
  minCoverage: number;
  avgConfidence: number;
  minItemConfidence: number;
  metrics: SubmissionMetrics;
  unsupported: string[];
  warnings: string[];
}

export interface SubmitGateResult {
  submit: boolean;
  save: boolean;
  reasons: string[];
}

/**
 * Chapter quiz: can auto-submit only when every gate passes. Homework is
 * also treated as eligible if the user turned on autoSubmit. Formal exams
 * are hard-locked to fill-only regardless of settings.
 */
export function decideSubmit(input: SubmitGateInput): SubmitGateResult {
  const reasons: string[] = [];
  const officialExam = input.scene === "exam";
  if (officialExam) reasons.push("正式考试固定为人工交卷");
  if (!input.autoSubmit) reasons.push("未开启自动提交");
  if (input.metrics.total === 0) reasons.push("未解析到题目");
  if (input.metrics.coverage + 1e-9 < input.minCoverage) reasons.push(`覆盖率 ${(input.metrics.coverage * 100).toFixed(1)}% 低于 ${(input.minCoverage * 100).toFixed(0)}%`);
  if (input.metrics.avgConfidence + 1e-9 < input.avgConfidence) reasons.push(`平均置信度 ${input.metrics.avgConfidence.toFixed(2)} 低于 ${input.avgConfidence.toFixed(2)}`);
  if (input.metrics.minConfidence + 1e-9 < input.minItemConfidence) reasons.push("存在低于单题置信度阈值的答案");
  if (input.unsupported.length) reasons.push(`存在未支持题型：${input.unsupported.join("、")}`);
  for (const w of input.warnings) {
    if (/unmatched|mismatch|unanswered|evidence|unreliable|unsupported/.test(w)) reasons.push(`校验失败：${w}`);
  }
  const submit = !officialExam && input.autoSubmit && reasons.length === 0;
  return { submit, save: !submit, reasons };
}
