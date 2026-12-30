/**
 * Shared wire contract for the ScriptCat client and the Node API.
 * Everything crossing the wire must be validated by Zod on both sides.
 */
import { z } from "zod";

export const PROTOCOL_VERSION = 1 as const;

export const QuestionTypeSchema = z.enum([
  "single",
  "multiple",
  "judgement",
  "blank",
  "short_answer",
  "essay",
  "calculation",
  "programming",
  "drawing",
  "other"
]);
export type QuestionType = z.infer<typeof QuestionTypeSchema>;

export const ImageSchema = z.object({
  id: z.string().min(1).max(100),
  mime: z.string().min(3).max(80),
  url: z.string().url().optional(),
  dataUrl: z
    .string()
    .max(6_000_000)
    .regex(/^data:image\/[a-zA-Z0-9.+-]+;base64,/)
    .optional(),
  alt: z.string().max(200).optional()
});
export type QuestionImage = z.infer<typeof ImageSchema>;

export const QuestionOptionSchema = z.object({
  id: z.string().min(1).max(120),
  text: z.string().min(1).max(10_000),
  correct: z.boolean().optional()
});
export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

export const QuestionSchema = z.object({
  id: z.string().min(1).max(200),
  type: QuestionTypeSchema,
  stem: z.string().min(1).max(20_000),
  normalizedStem: z.string().max(20_000).optional(),
  /** DOM text before font decoding. Useful to query crowd-sourced banks. */
  rawStem: z.string().max(20_000).optional(),
  options: z.array(QuestionOptionSchema).max(30).default([]),
  blanks: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        placeholder: z.string().max(200).optional()
      })
    )
    .max(30)
    .default([]),
  requiredCount: z.number().int().min(1).max(30).optional(),
  images: z.array(ImageSchema).max(8).default([]),
  hints: z.array(z.string().max(300)).max(10).default([])
});
export type Question = z.infer<typeof QuestionSchema>;

export const AskRequestSchema = z.object({
  schemaVersion: z.literal(PROTOCOL_VERSION),
  requestId: z.string().min(8).max(120),
  question: QuestionSchema,
  /**
   * Optional question-bank context. It is never persisted or logged; kept on
   * the request only so a user-provided bank can match a specific homework.
   */
  bankContext: z
    .object({
      workId: z.string().max(200).optional(),
      courseId: z.string().max(200).optional()
    })
    .optional(),
  context: z
    .object({
      allowTiku: z.boolean().default(true),
      allowLlm: z.boolean().default(true),
      allowVision: z.boolean().default(true),
      strict: z.boolean().default(true),
      language: z.enum(["zh", "en", "auto"]).default("auto"),
      scene: z.enum(["chapter_quiz", "homework", "practice", "exam", "unknown"]).default("unknown")
    })
    .strict()
    .default({
      allowTiku: true,
      allowLlm: true,
      allowVision: true,
      strict: true,
      language: "auto",
      scene: "unknown"
    })
});
export type AskRequest = z.infer<typeof AskRequestSchema>;

export const AnswerKindSchema = z.enum([
  "choice",
  "boolean",
  "blanks",
  "text",
  "code"
]);
export type AnswerKind = z.infer<typeof AnswerKindSchema>;

export const AnswerSchema = z.object({
  kind: AnswerKindSchema,
  /** Canonical IDs from the current page, e.g. ["A", "C"] or ["true"]. */
  choiceIds: z.array(z.string()).default([]),
  /** Values in blank order. */
  values: z.array(z.string()).default([]),
  /** Free-text answer, useful for explanations and short answers. */
  text: z.string().optional(),
  /** Optional language hint for code answers. */
  language: z.string().max(40).optional()
});
export type Answer = z.infer<typeof AnswerSchema>;

export const AnswerStatusSchema = z.enum(["answered", "needs_review", "unanswered"]);
export type AnswerStatus = z.infer<typeof AnswerStatusSchema>;

export const AskResponseSchema = z.object({
  schemaVersion: z.literal(PROTOCOL_VERSION),
  requestId: z.string(),
  status: AnswerStatusSchema,
  /** 1-based index in the submitted question array, when present. */
  questionId: z.string().optional(),
  /** Type resolved by the server; avoids trusting client's type mapping. */
  questionType: QuestionTypeSchema.optional(),
  answer: AnswerSchema.nullable(),
  confidence: z.object({
    score: z.number().min(0).max(1),
    /** provider = supplier-supplied, derived = rule-based, not calibrated accuracy. */
    basis: z.enum(["provider", "derived"]),
    threshold: z.number().min(0).max(1)
  }),
  source: z.object({
    providerId: z.string(),
    mode: z.enum(["bank", "llm", "none"]),
    fallback: z.boolean(),
    latencyMs: z.number().int().nonnegative()
  }),
  explanation: z.string().optional(),
  warnings: z.array(z.string()).default([])
});
export type AskResponse = z.infer<typeof AskResponseSchema>;

/** Candidate returned by a question-bank adapter before normalisation to AskResponse. */
export const BankCandidateSchema = z.object({
  providerId: z.string().min(1),
  rawAnswer: z.union([z.string(), z.array(z.string())]),
  answerType: z.enum(["letter", "text", "boolean", "mixed"]).optional(),
  confidence: z.number().min(0).max(1).optional(),
  explanation: z.string().max(20_000).optional(),
  raw: z.unknown().optional()
});
export type BankCandidate = z.infer<typeof BankCandidateSchema>;

export const ProviderSearchInputSchema = z.object({
  question: QuestionSchema,
  /** Type number used by legacy Chaoxing crowd-sourced banks; undefined = unsupported. */
  legacyType: z.number().int().optional(),
  workId: z.string().max(200).optional(),
  courseId: z.string().max(200).optional()
});
export type ProviderSearchInput = z.infer<typeof ProviderSearchInputSchema>;

export const Provider = z.object({
  id: z.string(),
  /** Built-in adapter type expected by the server. */
  answerType: z.enum(["icodef-wyn-nb", "chaoXing-v3", "custom"]),
  enabled: z.boolean(),
  typeMap: z.record(z.string(), z.string()).optional(),
  request: z.object({
    method: z.enum(["GET", "POST"]),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
    query: z.record(z.string(), z.string()).optional(),
    form: z.record(z.string(), z.string()).optional(),
    json: z.unknown().optional(),
    timeoutMs: z.number().int().positive(),
    retry: z.object({
      maxRetries: z.number().int().min(0).max(3),
      backoffMs: z.number().int().positive(),
      multiplier: z.number().min(1).max(10)
    })
  }),
  response: z.object({
    okPath: z.string(),
    okEquals: z.unknown(),
    answerPath: z.string(),
    rawFormat: z.enum(["string", "array"]).default("string"),
    answerTypePath: z.string().optional(),
    explanationPath: z.string().optional(),
    confidencePath: z.string().optional(),
    codes: z.record(z.string(), z.string()).optional()
  })
});
export type ProviderConfig = z.infer<typeof Provider>;

export const ConfigAnswerPolicySchema = z.object({
  requireFullCoverage: z.boolean().default(true),
  blockOnLowConfidence: z.boolean().default(true),
  blockOnUnsupported: z.boolean().default(true)
});
export type AnswerPolicy = z.infer<typeof ConfigAnswerPolicySchema>;

export const LlmConfigSchema = z.object({
  enabled: z.boolean().default(true),
  baseUrl: z.string().url().or(z.literal("")),
  model: z.string().max(200).default(""),
  /** Never logged. Supplied by the user or read from env for local operators only. */
  apiKey: z.string().max(2000).optional(),
  allowVision: z.boolean().default(false),
  timeoutMs: z.number().int().min(1000).max(120000).default(30000),
  maxRetries: z.number().int().min(0).max(3).default(1),
  temperature: z.number().min(0).max(2).default(0)
});
export type LlmConfig = z.infer<typeof LlmConfigSchema>;

export const ServerSettingsSchema = z.object({
  providers: z.array(Provider).default([]),
  llm: LlmConfigSchema.default({
    enabled: false,
    baseUrl: "",
    model: "",
    allowVision: false,
    timeoutMs: 30000,
    maxRetries: 1,
    temperature: 0
  }),
  totalTimeoutMs: z.number().int().min(3000).max(180000).default(45000)
});
export type ServerSettings = z.infer<typeof ServerSettingsSchema>;

export function normalizeStem(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u3000]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .replace(/^\s*(\d{1,3})\s*[.、．]\s*/, "")
    .trim()
    .toLowerCase();
}

export function normalizeOptionText(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .replace(/^[（(]?(?:[A-Za-z]|[0-9]{1,2})\s*[)）.、．:：]\s*/, "")
    .trim()
    .toLowerCase();
}

export function choiceAnswerToText(
  answer: Answer,
  question: Question
): string | null {
  if (answer.kind === "choice") {
    const choices = answer.choiceIds
      .map((id) => question.options.find((o) => o.id === id)?.text)
      .filter((v): v is string => typeof v === "string");
    return choices.length ? choices.join("、") : null;
  }
  if (answer.kind === "boolean") {
    const v = answer.values[0];
    return v === "true" ? "对" : v === "false" ? "错" : v ?? null;
  }
  if (answer.kind === "blanks") return answer.values.join(" / ");
  return answer.text ?? null;
}
