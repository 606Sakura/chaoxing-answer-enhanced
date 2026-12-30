import { describe, expect, it } from "vitest";
import { createIcodefAdapter, createLegacyBankAdapter, legacyTypeFor, type HttpFetch } from "../src/index.js";
import { AskRequestSchema } from "@xxt/protocol";

const q = AskRequestSchema.parse({
  schemaVersion: 1,
  requestId: "req_adapter_01",
  question: {
    id: "q1", type: "single", stem: "题干", options: [{ id: "A", text: "甲" }, { id: "B", text: "乙" }], images: []
  }
}).question;

describe("built-in question-bank adapters", () => {
  it("uses the original userscript's icodef POST request shape", () => {
    const adapter = createIcodefAdapter();
    const req = adapter.buildRequest({ question: q, legacyType: 0, workId: "wid123", courseId: "course1" }, "secret-token");
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://cx.icodef.com/wyn-nb?v=4");
    expect(req.headers.Authorization).toBe("secret-token");
    expect(req.headers["Content-Type"]).toContain("application/x-www-form-urlencoded");
    expect(req.form).toMatchObject({ question: "题干", type: "0", id: "wid123" });
    expect(JSON.stringify(req)).not.toContain("courseid");
  });

  it("uses the legacy GET query shape and never imports a token from code", () => {
    const adapter = createLegacyBankAdapter();
    const req = adapter.buildRequest({ question: q, legacyType: 1, workId: "wid123", courseId: "course1" }, "token-2");
    expect(req.method).toBe("GET");
    expect(req.url).toContain("chaoXing/v3/getAnswer.php?");
    expect(req.url).toContain("tm=");
    expect(req.url).toContain("type=1");
    expect(req.url).toContain("wid=wid123");
    expect(req.url).toContain("courseid=course1");
    expect(req.headers.Authorization).toBe("token-2");
  });

  it("extracts answers from both protocols and ignores empty/missing results", () => {
    const icodef = createIcodefAdapter();
    expect(icodef.parseResponse({ code: 1, data: "A" }, { question: q })).toMatchObject({ rawAnswer: "A" });
    expect(icodef.parseResponse({ code: -1, data: "" }, { question: q })).toBeNull();

    const legacy = createLegacyBankAdapter();
    expect(legacy.parseResponse({ code: 0, data: "B. 乙" }, { question: q })).toMatchObject({ rawAnswer: "B. 乙" });
    expect(legacy.parseResponse({ data: "" }, { question: q })).toBeNull();
    expect(legacy.parseResponse({ data: ["甲", "乙"] }, { question: q })).toMatchObject({ rawAnswer: ["甲", "乙"] });
  });

  it("classifies known rate-limit/no-answer errors without throwing", () => {
    expect(createIcodefAdapter().classifyError({ code: -2, msg: "触发流控限制" })?.code).toBe("rate_limited");
    expect(createIcodefAdapter().classifyError({ code: -1, msg: "未找到" })?.code).toBe("no_answer");
    expect(createLegacyBankAdapter().classifyError({ code: -1 })?.code).toBe("no_answer");
    expect(createLegacyBankAdapter().classifyError("not json")?.code).toBe("invalid_response");
  });

  it("maps question types to legacy numeric codes centrally", () => {
    expect(legacyTypeFor("single")).toBe(0);
    expect(legacyTypeFor("multiple")).toBe(1);
    expect(legacyTypeFor("judgement")).toBe(3);
    expect(legacyTypeFor("blank")).toBe(2);
    expect(legacyTypeFor("essay")).toBeUndefined();
  });
});

void (null as unknown as HttpFetch);
