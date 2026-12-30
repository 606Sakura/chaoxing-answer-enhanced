import type { Answer, BankCandidate, Question, QuestionType } from "@xxt/protocol";
import { normalizeOptionText, normalizeStem } from "@xxt/protocol";

export interface NormalizedCandidate {
  answer: Answer;
  confidence?: number;
  explanation?: string;
  warnings: string[];
}

export class AnswerMismatchError extends Error {
  readonly code = "answer_mismatch";
  constructor(message: string) {
    super(message);
  }
}

const BOOLEAN_TRUE = ["true", "t", "对", "正确", "是", "√", "✓", "v", "yes", "y"];
const BOOLEAN_FALSE = ["false", "f", "错", "错误", "否", "×", "✗", "x", "no", "n"];

function stripMarkup(s: string): string {
  return s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function splitMulti(raw: string): string[] {
  return raw
    .split(/[#|;,，；、\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function answerOptionId(raw: string, question: Question): string | null {
  const letter = raw.replace(/[\s()（）.、:：]/g, "").toUpperCase();
  if (/^[A-Z]{1,4}$/.test(letter)) {
    // Prefer the letter as an ID, but only if the page has it. For
    // comprehension questions options can be labelled tiny text.
    const exact = question.options.find((o) => o.id.toUpperCase() === letter);
    if (exact) return exact.id;
  }
  const wanted = normalizeOptionText(stripMarkup(raw));
  if (!wanted) return null;
  let best: { id: string; score: number } | null = null;
  for (const opt of question.options) {
    const candidate = normalizeOptionText(opt.text);
    if (candidate === wanted) return opt.id;
    if (wanted.includes(candidate) || candidate.includes(wanted)) {
      // Prevents “人民” silently selecting “人民群众” only. Ambiguity below
      // returns null instead of clicking a partially matching option.
      const ratio = Math.min(wanted.length, candidate.length) / Math.max(wanted.length, candidate.length);
      if (ratio >= 0.86) best = { id: opt.id, score: ratio };
    }
  }
  // If several options contain the same answer text, unresolved is safer.
  const matches = question.options.filter((o) => {
    const c = normalizeOptionText(o.text);
    return c && (c === wanted || (Math.min(wanted.length, c.length) / Math.max(wanted.length, c.length) >= 0.86 && (wanted.includes(c) || c.includes(wanted))));
  });
  return best && matches.length === 1 ? best.id : null;
}

function normalizeBoolean(raw: string): "true" | "false" | null {
  const s = stripMarkup(raw).trim().toLowerCase();
  if (BOOLEAN_TRUE.includes(s)) return "true";
  if (BOOLEAN_FALSE.includes(s)) return "false";
  // Banks sometimes return a phrase containing 正确; not a calibrated match.
  if (/^(正确|对|true|是|√)/.test(s) && !/不正确|错误/.test(s)) return "true";
  if (/^(错误|错|false|否|×)/.test(s)) return "false";
  return null;
}

export function answerFromBankCandidate(
  candidate: BankCandidate,
  question: Question
): NormalizedCandidate {
  const warnings: string[] = [];
  const raw = Array.isArray(candidate.rawAnswer)
    ? candidate.rawAnswer.map(stripMarkup).join("#")
    : stripMarkup(candidate.rawAnswer);
  const trimmed = raw.trim();
  if (!trimmed) throw new AnswerMismatchError("题库返回空答案");

  if (question.type === "single") {
    const parts = splitMulti(trimmed);
    const id = answerOptionId(parts.length === 1 ? parts[0]! : trimmed, question);
    if (!id) throw new AnswerMismatchError("题库答案无法匹配到当前选项");
    return { answer: { kind: "choice", choiceIds: [id], values: [], text: id }, confidence: candidate.confidence, warnings };
  }
  if (question.type === "multiple") {
    const optionByText = new Map<string, string>();
    for (const o of question.options) optionByText.set(normalizeOptionText(o.text), o.id);
    const selected: string[] = [];
    // First treat a compact string like "AC" as letters. Otherwise split by
    // separators and resolve every part; partial matches are rejected.
    const compact = trimmed.replace(/[\s,，#|;；、]/g, "").toUpperCase();
    if (/^[A-Z]{2,}$/.test(compact)) {
      for (const ch of compact) {
        const id = answerOptionId(ch, question);
        if (id) selected.push(id);
      }
    }
    if (selected.length < 2) {
      selected.length = 0;
      for (const part of splitMulti(trimmed)) {
        const id = answerOptionId(part, question);
        if (!id) throw new AnswerMismatchError(`多选题答案片段无法匹配选项: ${part.slice(0, 30)}`);
        selected.push(id);
      }
    }
    const unique = Array.from(new Set(selected));
    const ordered = question.options.map((o) => o.id).filter((id) => unique.includes(id));
    if (ordered.length < 2 || ordered.length !== unique.length) throw new AnswerMismatchError("多选题答案不完整或重复");
    if (question.requiredCount && ordered.length < question.requiredCount) throw new AnswerMismatchError("多选题所选数量不足");
    return { answer: { kind: "choice", choiceIds: ordered, values: [], text: ordered.join("") }, confidence: candidate.confidence, warnings };
  }
  if (question.type === "judgement") {
    const value = normalizeBoolean(trimmed);
    if (!value) throw new AnswerMismatchError("题库答案无法识别为对/错");
    return { answer: { kind: "boolean", choiceIds: [], values: [value], text: value }, confidence: candidate.confidence, warnings };
  }
  if (question.type === "blank") {
    const values = splitMulti(trimmed);
    const expected = Math.max(question.blanks.length, 1);
    if (values.length < expected) throw new AnswerMismatchError("填空题答案数量不足");
    return { answer: { kind: "blanks", choiceIds: [], values: values.slice(0, expected), text: values.slice(0, expected).join(" / ") }, confidence: candidate.confidence, warnings };
  }
  if (question.type === "short_answer" || question.type === "essay" || question.type === "calculation") {
    return { answer: { kind: "text", choiceIds: [], values: [], text: trimmed }, confidence: candidate.confidence, warnings };
  }
  if (question.type === "programming") {
    return { answer: { kind: "code", choiceIds: [], values: [], text: trimmed }, confidence: candidate.confidence, warnings };
  }
  throw new AnswerMismatchError(`题库不支持题型 ${question.type}`);
}

export interface LlmAnswerPayload {
  type?: string;
  choice?: string[] | string;
  text?: string | string[];
  code?: string;
  language?: string;
  confidence?: number;
  explanation?: string;
}

/**
 * Normalises LLM JSON to canonical option IDs and preserves the raw text.
 * Accepts either option letters or exact/exact-ish option texts. Unlike the
 * old script, this never treats a partial/included answer as a hit.
 */
export function normalizeLlmPayload(
  payload: LlmAnswerPayload,
  question: Question,
  reportedConfidence?: number
): NormalizedCandidate {
  const warnings: string[] = [];
  const confidence = typeof reportedConfidence === "number" && Number.isFinite(reportedConfidence)
    ? Math.min(1, Math.max(0, reportedConfidence))
    : typeof payload.confidence === "number" && Number.isFinite(payload.confidence)
      ? Math.min(1, Math.max(0, payload.confidence))
      : undefined;

  if (payload.type && payload.type !== question.type) {
    warnings.push("model_type_mismatch");
  }
  if (question.type === "single") {
    const choices = Array.isArray(payload.choice) ? payload.choice : payload.choice ? [payload.choice] : [];
    const ids = choices.map((c) => answerOptionId(String(c), question)).filter((v): v is string => !!v);
    if (ids.length !== 1) throw new AnswerMismatchError("模型返回的单选题答案无法唯一映射到当前选项");
    return { answer: { kind: "choice", choiceIds: ids, values: [], text: ids[0] }, confidence, explanation: payload.explanation, warnings };
  }
  if (question.type === "multiple") {
    const choices = Array.isArray(payload.choice) ? payload.choice : typeof payload.choice === "string" ? [payload.choice] : [];
    const ids: string[] = [];
    for (const c of choices) {
      // A single "AC" string is expanded to separate letters.
      const parts = /^[A-Za-z]{2,4}$/.test(c.trim()) ? c.trim().split("") : [c];
      for (const part of parts) {
        const id = answerOptionId(part, question);
        if (!id) throw new AnswerMismatchError("模型返回的多选题答案无法匹配当前选项");
        ids.push(id);
      }
    }
    const unique = Array.from(new Set(ids));
    const ordered = question.options.map((o) => o.id).filter((id) => unique.includes(id));
    if (ordered.length < 2) throw new AnswerMismatchError("模型返回的多选题答案不足两个选项");
    return { answer: { kind: "choice", choiceIds: ordered, values: [], text: ordered.join("") }, confidence, explanation: payload.explanation, warnings };
  }
  if (question.type === "judgement") {
    const value = typeof payload.text === "string" ? normalizeBoolean(payload.text) : null;
    if (!value) throw new AnswerMismatchError("模型返回的判断题答案无法识别");
    return { answer: { kind: "boolean", choiceIds: [], values: [value], text: value }, confidence, explanation: payload.explanation, warnings };
  }
  if (question.type === "blank") {
    const values = Array.isArray(payload.text) ? payload.text.map(String) : typeof payload.text === "string" ? splitMulti(payload.text) : [];
    const expected = Math.max(question.blanks.length, 1);
    if (values.length < expected) throw new AnswerMismatchError("模型返回的填空题答案数量不足");
    return { answer: { kind: "blanks", choiceIds: [], values: values.slice(0, expected), text: values.slice(0, expected).join(" / ") }, confidence, explanation: payload.explanation, warnings };
  }
  if (question.type === "programming") {
    if (typeof payload.code !== "string" && typeof payload.text !== "string") throw new AnswerMismatchError("模型未返回代码内容");
    return { answer: { kind: "code", choiceIds: [], values: [], text: String(payload.code ?? payload.text), language: payload.language }, confidence, explanation: payload.explanation, warnings };
  }
  if (question.type === "drawing") throw new AnswerMismatchError("绘图/交互题首期不自动填充");
  if (typeof payload.text !== "string" && !Array.isArray(payload.text)) throw new AnswerMismatchError("模型未返回文本答案");
  return { answer: { kind: "text", choiceIds: [], values: [], text: Array.isArray(payload.text) ? payload.text.join("\n") : payload.text }, confidence, explanation: payload.explanation, warnings };
}
