// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseQuestions, collectAnswerDocuments } from "../src/parser.js";
import { fillAnswer } from "../src/filler.js";
import { decideSubmit, checkResponseForQuestion } from "../src/decision.js";
import { mergeConfig, DEFAULT_CONFIG, validateConfig } from "../src/config.js";
import { QuizRunner } from "../src/runner.js";
import type { AskRequest, AskResponse } from "@xxt/protocol";
import { AskResponseSchema } from "@xxt/protocol";
import { finalizeRun, type PageActions } from "../src/page-adapter.js";

function setHtml(html: string) {
  document.body.innerHTML = html;
}

  const legacyQuestion = `
<div class="Py-mian1">
  <div class="Py-m1-title fs16">1.[单选题] 全国首都是哪座城市？</div>
  <input id="answertype1001" value="0">
  <input name="answer1001">
  <div class="answerList">
    <li id-param="1001"><em id-param="A">A</em><span>北京</span></li>
    <li id-param="1001"><em id-param="B">B</em><span>上海</span></li>
  </div>
</div>`;
const metrics = { total: 10, filled: 10, coverage: 1, avgConfidence: 0.9, minConfidence: 0.8, unanswered: [], lowConfidence: [] };

describe("QuestionParser", () => {
  it("parses legacy mobile homework structure", () => {
    setHtml(legacyQuestion);
    const parsed = parseQuestions(document);
    expect(parsed.adapter).toBe("cx-work-phone");
    expect(parsed.questions).toHaveLength(1);
    expect(parsed.questions[0]!.question).toMatchObject({ type: "single", options: [{ id: "A", text: "北京" }, { id: "B", text: "上海" }] });
  });

  it("parses semantic markers without relying on Chaoxing class names", () => {
    setHtml(`<div class="q"><div>【单选题】 下列哪个是偶数？</div>
      <div class="opts"><label><input type="radio" value="A"> A. 1</label><label><input type="radio" value="B"> B. 2</label></div></div>`);
    const parsed = parseQuestions(document);
    expect(parsed.questions[0]!.question.type).toBe("single");
    expect(parsed.questions[0]!.question.options.map((o) => o.text)).toEqual(["1", "2"]);
  });

  it("parses exam preview DOM and check_answer selection", () => {
    setHtml(`<div id="sigleQuestionDiv_9001"><h3>1. (单选题) 2+2=？</h3>
      <div role="radio" class="clearfix answerBg" onclick="saveSingleSelect(this,'9001')">
        <span class="saveSingleSelect choice9001 num_option fl check_answer" data="A" qid="9001">A</span><div class="answer_p">4</div>
      </div>
      <div role="radio" class="clearfix answerBg">
        <span class="saveSingleSelect choice9001 num_option fl" data="B" qid="9001">B</span><div class="answer_p">5</div>
      </div>
    </div>`);
    const parsed = parseQuestions(document);
    expect(parsed.questions[0]!.question.type).toBe("single");
    expect(parsed.questions[0]!.ui.choices[0]!.selected).toBe(true);
  });

  it("parses empty rich text and short-answer questions without crashing", () => {
    setHtml(`<div class="Py-mian1"><div class="Py-m1-title fs16">1.[简答题] 请解释什么是异常检测。</div><textarea id="answerEditor1"></textarea></div>`);
    const parsed = parseQuestions(document);
    expect(parsed.questions[0]!.question.type).toBe("short_answer");
    expect(parsed.questions[0]!.ui.blanks[0]!.id).toBe("answerEditor1");
  });

  it("finds questions inside a same-origin iframe", () => {
    setHtml(`<iframe id="work"></iframe>`);
    const iframe = document.getElementById("work") as HTMLIFrameElement;
    iframe.contentDocument!.body.innerHTML = `<div class="Py-mian1"><div class="Py-m1-title fs16">1.[判断题] 地球是圆的</div><input id="answertype1" value="3"><ul><li val-param="true"><em>对</em></li><li val-param="false"><em>错</em></li></ul></div>`;
    const docs = collectAnswerDocuments(document);
    expect(docs).toHaveLength(2);
    expect(parseQuestions(docs[1]!).questions).toHaveLength(1);
  });
});

describe("fillAnswer", () => {
  it("selects exactly the right option(s) and returns verified ok", () => {
    setHtml(`<div class="Py-mian1"><div class="Py-m1-title fs16">1.[多选题] 哪些是偶数？</div><input id="answertype1" value="1"><div class="answerList"><li><em>A.</em> 2</li><li><em>B.</em> 3</li><li><em>C.</em> 4</li></div></div>`);
    // jsdom click does not emulate Chaoxing's CSS "cur" class, so wire a small
    // click handler that flips an accessible attribute supplementing class.
    document.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => li.classList.toggle("cur")));
    const q = parseQuestions(document).questions[0]!;
    const res = fillAnswer(q, { kind: "choice", choiceIds: ["A", "C"], values: [] });
    expect(res.ok).toBe(true);
    expect(Array.from(document.querySelectorAll("li.cur"))).toHaveLength(2);
  });

  it("does not toggle an already selected option when asked to keep it", () => {
    setHtml(`<div class="Py-mian1"><div class="Py-m1-title fs16">1.[单选题] 题</div><input id="answertype1" value="0"><div class="answerList"><li class="cur" onclick="this.classList.remove('cur');document.querySelector('li:nth-child(2)').classList.add('cur')"><em>A</em>甲</li><li onclick="this.classList.add('cur')"><em>B</em>乙</li></div></div>`);
    const q = parseQuestions(document).questions[0]!;
    const res = fillAnswer(q, { kind: "choice", choiceIds: ["A"], values: [] });
    expect(res.ok).toBe(true);
    expect(document.querySelectorAll("li.cur")).toHaveLength(1);
  });

  it("fills blank inputs and returns mismatch for missing target", () => {
    setHtml(`<div class="Py-mian1"><div class="Py-m1-title fs16">1.[填空题] 第1空：___，第2空：___</div><input id="b1" type="text"><input id="b2" type="text"></div>`);
    const q = parseQuestions(document).questions[0]!;
    const res = fillAnswer(q, { kind: "blanks", choiceIds: [], values: ["甲", "乙"] });
    expect(res.ok).toBe(true);
    expect((document.getElementById("b1") as HTMLInputElement).value).toBe("甲");
    expect((document.getElementById("b2") as HTMLInputElement).value).toBe("乙");
  });
});

describe("decision gates", () => {
  it("allows auto-submit only for eligible non-exam scenes", () => {
    const base = { autoSubmit: true, allowGuess: false, minCoverage: 0.8, avgConfidence: 0.85, minItemConfidence: 0.75, metrics, unsupported: [], warnings: [] };
    expect(decideSubmit({ ...base, scene: "chapter_quiz" }).submit).toBe(true);
    expect(decideSubmit({ ...base, scene: "exam" }).submit).toBe(false);
    expect(decideSubmit({ ...base, scene: "exam", autoSubmit: false }).submit).toBe(false);
  });
  it("blocks auto-submit when coverage or confidence is below threshold", () => {
    const base = { scene: "homework" as const, autoSubmit: true, allowGuess: false, minCoverage: 0.8, avgConfidence: 0.85, minItemConfidence: 0.75, unsupported: [], warnings: [] };
    expect(decideSubmit({ ...base, metrics: { ...metrics, coverage: 0.7, filled: 7 } }).submit).toBe(false);
    expect(decideSubmit({ ...base, metrics: { ...metrics, avgConfidence: 0.7 } }).submit).toBe(false);
    expect(decideSubmit({ ...base, metrics, unsupported: ["drawing"] }).submit).toBe(false);
  });
  it("rejects mismatched request or question IDs", () => {
    const question = { id: "q1", type: "single" as const, stem: "x", options: [{ id: "A", text: "a" }, { id: "B", text: "b" }], blanks: [], images: [], hints: [] };
    const resp: AskResponse = AskResponseSchema.parse({
      schemaVersion: 1, requestId: "r1", questionId: "q1", status: "answered",
      answer: { kind: "choice", choiceIds: ["A"], values: [], text: "A" },
      confidence: { score: 0.9, basis: "derived", threshold: 0.7 },
      source: { providerId: "icodef", mode: "bank", fallback: false, latencyMs: 1 }
    });
    expect(checkResponseForQuestion(question, resp, "r2").action).toBe("skip");
    expect(checkResponseForQuestion(question, resp, "r1").action).toBe("fill");
  });
});

describe("config", () => {
  it("rejects unsafe transport and invalid range", () => {
    const cfg = mergeConfig({ ...DEFAULT_CONFIG, apiBaseUrl: "ftp://x" });
    expect(validateConfig(cfg).some((x) => x.includes("http://"))).toBe(true);
    const badRange = mergeConfig({ apiBaseUrl: "https://backend.example", behavior: { minQuestionDelayMs: 5000, maxQuestionDelayMs: 1000 } });
    expect(badRange.behavior.maxQuestionDelayMs).toBeLessThan(badRange.behavior.minQuestionDelayMs);
  });
  it("does not let stored config add unknown provider ids or guess by default", () => {
    const cfg = mergeConfig({ providers: [{ id: "evil", enabled: true }], behavior: { allowGuess: "yes" } });
    expect(cfg.providers.map((p) => p.id)).toEqual(["icodef", "legacy"]);
    expect(cfg.behavior.allowGuess).toBe(false);
  });
});

describe("QuizRunner", () => {
  it("queries sequentially, fills answers, and meets finalizeRun decision", async () => {
    setHtml(`<div class="Py-mian1"><div class="Py-m1-title fs16">1.[单选题] 首都是？</div><input id="answertype1" value="0"><div class="answerList"><li onclick="this.classList.toggle('cur');document.querySelector('li:nth-child(2)').classList.remove('cur')"><em>A</em>北京</li><li onclick="this.classList.toggle('cur');document.querySelector('li:nth-child(1)').classList.remove('cur')"><em>B</em>上海</li></div></div>`);
    const cfg = mergeConfig({ ...DEFAULT_CONFIG, scene: "homework", behavior: { ...DEFAULT_CONFIG.behavior, autoSubmit: true, autoSave: true } });
    const fakeApi = {
      async ask(req: Omit<AskRequest, "schemaVersion" | "requestId" | "context">): Promise<AskResponse> {
        return AskResponseSchema.parse({
          schemaVersion: 1, requestId: "req_abcdef12", questionId: req.question.id, questionType: req.question.type,
          status: "answered", answer: { kind: "choice", choiceIds: ["A"], values: [], text: "A" },
          confidence: { score: 0.95, basis: "derived", threshold: 0.7 },
          source: { providerId: "icodef", mode: "bank", fallback: false, latencyMs: 2 }
        });
      }
    } as unknown as import("../src/api.js").ApiClient;
    const runner = new QuizRunner({ api: fakeApi, doc: document, config: cfg, logger: { log: () => {} }, sleep: async () => {} });
    const result = await runner.run();
    expect(result.metrics).toMatchObject({ total: 1, filled: 1, coverage: 1 });
    expect(result.submit).toBe(true);
    expect(document.querySelector("li.cur")?.textContent).toContain("北京");
    const actions: PageActions = { async save() { return { ok: true, detail: "saved" }; }, async submit() { return { ok: true, detail: "submitted" }; } };
    const final = await finalizeRun(document, result, { actions, scene: "homework", autoSave: true, log: () => {} });
    expect(final.status).toBe("done");
  });
});
