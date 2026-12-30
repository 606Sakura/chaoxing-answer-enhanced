import type { Answer, Question, QuestionType } from "@xxt/protocol";

export const CONFIDENCE_THRESHOLDS = {
  // Values are policy defaults, not accuracy rates reported by a supplier.
  autoAccept: 0.85,
  reviewBelow: 0.6,
  answerable: 0.7
} as const;

/**
 * Probability-like confidence derived from structural agreement. This is not a
 * calibrated probability and must be labelled 'derived' on the wire.
 */
export function deriveStructuralConfidence(
  question: Question,
  answer: Answer,
  source: "bank" | "llm"
): number {
  const type = question.type;
  if (type === "single" || type === "judgement") {
    if (answer.kind !== (type === "single" ? "choice" : "boolean")) return 0.15;
    const count = type === "single" ? answer.choiceIds.length : answer.values.length;
    if (count !== 1) return 0.25;
    if (type === "single" && !question.options.some((o) => o.id === answer.choiceIds[0])) return 0.15;
    return source === "bank" ? 0.94 : 0.8;
  }
  if (type === "multiple") {
    if (answer.kind !== "choice" || answer.choiceIds.length < 2) return 0.35;
    const unique = new Set(answer.choiceIds);
    if (unique.size !== answer.choiceIds.length) return 0.3;
    if (!answer.choiceIds.every((id) => question.options.some((o) => o.id === id))) return 0.15;
    return source === "bank" ? 0.9 : 0.76;
  }
  if (type === "blank") {
    if (answer.kind !== "blanks" && answer.kind !== "text") return 0.2;
    const values = answer.kind === "blanks" ? answer.values : answer.text ? [answer.text] : [];
    const expected = Math.max(question.blanks.length, 1);
    const nonEmpty = values.filter((v) => v.trim().length > 0).length;
    if (nonEmpty < expected) return 0.35;
    if (question.blanks.length >= 2 && new Set(values).size === 1) return 0.45;
    return source === "bank" ? 0.9 : 0.78;
  }
  // Subjective types cannot be structurally graded. Keep below auto-accept
  // unless an operator has a separately evaluated model confidence.
  if (answer.kind === "text" || answer.kind === "code") {
    return answer.text && answer.text.trim().length > 0 ? (source === "bank" ? 0.8 : 0.66) : 0.1;
  }
  return 0.2;
}

export function isSubjectiveType(type: QuestionType): boolean {
  return type === "short_answer" || type === "essay" || type === "calculation" || type === "programming";
}
