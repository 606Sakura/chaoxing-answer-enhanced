import { describe, expect, it } from "vitest";
import { AnswerOrchestrator, type ProviderRunner } from "../src/orchestrator.js";
import { createSettings } from "../src/app.js";
import type { AskRequest } from "@xxt/protocol";

const req = (over: Partial<AskRequest["question"]> = {}): AskRequest => ({
  schemaVersion: 1, requestId: "req_orchestrator_1",
  question: {
    id: "q1", type: "single", stem: "题干", options: [{ id: "A", text: "甲" }, { id: "B", text: "乙" }], images: [], blanks: [], hints: [],
    ...over
  },
  context: { allowTiku: true, allowLlm: true, allowVision: true, strict: true, language: "auto", scene: "homework" }
});

describe("orchestrator", () => {
  it("rejects mismatched bank answer and falls back to LLM", async () => {
    const fakeRunner: ProviderRunner = {
      async run(adapter) {
        return { candidate: { providerId: adapter.providerId, rawAnswer: "乙" }, latencyMs: 1 };
      }
    };
    const fakeLlm = {
      async answer() { return { candidate: { answer: { kind: "choice" as const, choiceIds: ["B"], values: [], text: "B" }, confidence: 0.8, warnings: [] } }; }
    };
    const settings = createSettings();
    settings.llm = { ...settings.llm, enabled: true, baseUrl: "https://llm.test/v1", model: "m" };
    const o = new AnswerOrchestrator({ settings, fetch: async () => { throw new Error("no"); }, providerRunner: fakeRunner, llm: fakeLlm });
    const r = await o.answer(req({ type: "multiple", options: [{ id: "A", text: "甲" }, { id: "B", text: "乙" }, { id: "C", text: "丙" }] }), { tikuTokens: { icodef: "t" }, llm: { apiKey: "k", baseUrl: "https://llm.test/v1", model: "m" } }, new AbortController().signal);
    expect(r).toMatchObject({ answer: { choiceIds: ["B"] }, source: { mode: "llm" } });
  });

  it("opens provider circuit after two failures and reports no key fallback", async () => {
    let calls = 0;
    const settings = createSettings();
    settings.llm = { ...settings.llm, enabled: true, baseUrl: "https://llm.test/v1", model: "m" };
    const o = new AnswerOrchestrator({
      settings,
      fetch: async () => { throw new Error("x"); },
      providerRunner: { async run(adapter) { calls++; return { candidate: null, errorCode: "rate_limited", latencyMs: 1 }; } }
    });
    for (let i = 0; i < 3; i++) {
      const r = await o.answer(req({ id: `q${i}` }), { tikuTokens: { icodef: "t" } }, new AbortController().signal);
      expect(r.status).toBe("needs_review");
    }
    expect(calls).toBe(2);
  });

  it("returns a low-confidence LLM answer as needs_review and blocks guessing", async () => {
    const settings = createSettings();
    settings.llm = { ...settings.llm, enabled: true, baseUrl: "https://llm.test/v1", model: "m" };
    const o = new AnswerOrchestrator({
      settings,
      fetch: async () => { throw new Error("x"); },
      providerRunner: { async run() { return { candidate: null, errorCode: "no_answer", latencyMs: 1 }; } },
      llm: { async answer() { return { candidate: { answer: { kind: "text" as const, choiceIds: [], values: [], text: "不确定" }, confidence: 0.2, warnings: [] } }; } }
    });
    const r = await o.answer(req({ type: "essay" }), { tikuTokens: { icodef: "t" }, llm: { apiKey: "k", baseUrl: "https://llm.test/v1", model: "m" } }, new AbortController().signal);
    expect(r.status).toBe("needs_review");
    expect(r.warnings).toContain("subjective_answer_needs_manual_grade");
    expect(r.answer?.text).toBe("不确定");
  });
});
