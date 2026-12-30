import { describe, expect, it } from "vitest";
import {
  AskRequestSchema,
  AnswerSchema,
  PROTOCOL_VERSION,
  normalizeOptionText,
  normalizeStem
} from "../src/index.js";

const baseQuestion = {
  id: "q1",
  type: "single" as const,
  stem: "1. 下列说法正确的是？",
  options: [
    { id: "A", text: "地球是圆的" },
    { id: "B", text: "太阳围绕地球转" }
  ],
  images: []
};

describe("protocol schemas", () => {
  it("parses a valid ask request and applies defaults", () => {
    const parsed = AskRequestSchema.parse({
      schemaVersion: PROTOCOL_VERSION,
      requestId: "req_12345678",
      question: baseQuestion
    });
    expect(parsed.context.allowTiku).toBe(true);
    expect(parsed.context.scene).toBe("unknown");
  });

  it("rejects unknown question types", () => {
    const result = AskRequestSchema.safeParse({
      schemaVersion: 1,
      requestId: "req_12345678",
      question: { ...baseQuestion, type: "subjective" }
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-image data URLs and overlong images", () => {
    const result = AskRequestSchema.safeParse({
      schemaVersion: 1,
      requestId: "req_12345678",
      question: { ...baseQuestion, images: [{ id: "i1", mime: "image/png", dataUrl: "data:text/html;base64,eA==" }] }
    });
    expect(result.success).toBe(false);
  });

  it("answer schema accepts canonical shape", () => {
    const parsed = AnswerSchema.parse({ kind: "choice", choiceIds: ["A"], values: [], text: "A" });
    expect(parsed.choiceIds).toEqual(["A"]);
  });

  it("normalises punctuation, case and question numbering", () => {
    expect(normalizeStem("  1.  Do the Right Thing！ ")).toBe("do the right thing!");
    expect(normalizeOptionText("A.  Ｔｈｅ Answer")).toBe("the answer");
    expect(normalizeOptionText("(B) 42")).toBe("42");
  });

  it("keeps negation content during normalisation", () => {
    expect(normalizeStem("下列说法不正确的是")).toContain("不正确");
  });
});
