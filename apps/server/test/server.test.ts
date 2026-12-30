import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createApp, createSettings, type ServerOptions } from "../src/app.js";

const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

function appWith(options: ServerOptions = {}) {
  const app = createApp({ logLevel: "silent", ...options });
  apps.push(app);
  return app;
}

const question = {
  id: "q1", type: "single", stem: "全国首都是哪座城市？",
  options: [{ id: "A", text: "北京" }, { id: "B", text: "上海" }], images: []
};

const body = (id = "req_test_0001") => ({
  schemaVersion: 1, requestId: id, question,
  context: { allowTiku: true, allowLlm: true, allowVision: true, strict: true, language: "auto", scene: "homework" }
});

const okJson = (data: unknown) => ({ status: 200, json: async () => data, text: async () => JSON.stringify(data) });

describe("answer API", () => {
  it("reports health without requiring a key", async () => {
    const app = appWith();
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true });
  });

  it("rejects an empty BYOK request clearly", async () => {
    const app = appWith();
    const res = await app.inject({ method: "POST", url: "/api/v1/answers", payload: body() });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe("api_key_required");
  });

  it("validates malformed payloads", async () => {
    const app = appWith();
    const res = await app.inject({ method: "POST", url: "/api/v1/answers", headers: { "x-tiku-token": "k" }, payload: { schemaVersion: 1, requestId: "x" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("invalid_request");
  });

  it("returns a mapped bank answer and does not echo the key", async () => {
    const app = appWith({ fetchImpl: async () => okJson({ code: 1, data: "北京" }) });
    const res = await app.inject({
      method: "POST", url: "/api/v1/answers",
      headers: { "x-tiku-tokens": JSON.stringify({ icodef: "SUPER-SECRET-TOKEN" }) },
      payload: body()
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json).toMatchObject({ status: "answered", answer: { kind: "choice", choiceIds: ["A"] }, source: { mode: "bank", providerId: "icodef" } });
    expect(res.body).not.toContain("SUPER-SECRET-TOKEN");
  });

  it("falls back to an OpenAI-compatible model when the bank misses", async () => {
    const routes: string[] = [];
    const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => {
      routes.push(url);
      if (url.includes("icodef")) return okJson({ code: -1, msg: "未收录" });
      if (url.endsWith("/chat/completions")) {
        const request = JSON.parse(String(init.body));
        expect(request.messages[0].role).toBe("system");
        return { status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ choice: ["B"], confidence: 0.86, explanation: "上海不是首都" }) } }] }), text: async () => "" };
      }
      throw new Error("unexpected URL");
    };
    const app = appWith({
      fetchImpl,
      llmFetchImpl: fetchImpl,
      resolveSettings: () => {
        const s = createSettings();
        return { ...s, llm: { ...s.llm, enabled: true, baseUrl: "https://llm.example.test/v1", model: "test-model" } };
      }
    });
    const res = await app.inject({
      method: "POST", url: "/api/v1/answers",
      headers: {
        "x-tiku-tokens": JSON.stringify({ icodef: "tiku-secret" }),
        "x-llm-key": "llm-secret",
        "x-llm-base-url": "https://llm.example.test/v1",
        "x-llm-model": "test-model"
      },
      payload: body("req_test_0002")
    });
    expect(res.statusCode).toBe(200);
    expect(routes).toEqual(["https://cx.icodef.com/wyn-nb?v=4", "https://llm.example.test/v1/chat/completions"]);
    expect(res.json()).toMatchObject({
      status: "answered", answer: { kind: "choice", choiceIds: ["B"] },
      source: { mode: "llm", fallback: true }, confidence: { basis: "provider" }
    });
    expect(res.body).not.toContain("llm-secret");
    expect(res.body).not.toContain("tiku-secret");
  });

  it("maps a bank answer by option text, not blindly by letter", async () => {
    const app = appWith({ fetchImpl: async () => okJson({ code: 1, data: "上海" }) });
    const res = await app.inject({
      method: "POST", url: "/api/v1/answers",
      headers: { "x-tiku-token": "key" },
      payload: body()
    });
    expect(res.json().answer.choiceIds).toEqual(["B"]);
  });

  it("does not accept a partial multi-select answer", async () => {
    const app = appWith({ fetchImpl: async () => okJson({ code: 1, data: "A" }) });
    const res = await app.inject({
      method: "POST", url: "/api/v1/answers",
      headers: { "x-tiku-token": "key" },
      payload: {
        schemaVersion: 1, requestId: "req_test_0003",
        question: {
          id: "q2", type: "multiple", stem: "哪些是偶数？",
          options: [{ id: "A", text: "2" }, { id: "B", text: "3" }, { id: "C", text: "4" }], images: []
        }
      }
    });
    expect(res.json()).toMatchObject({ status: "needs_review", answer: null });
  });

  it("handles rate-limit and timeout without leaking raw upstream response", async () => {
    const app = appWith({ fetchImpl: async (_url, init) => {
      if (init.signal?.aborted) throw new DOMException("timed out", "TimeoutError");
      return okJson({ code: -2, msg: "触发流控限制 token=LEAK-KEY" });
    } });
    const res = await app.inject({
      method: "POST", url: "/api/v1/answers",
      headers: { "x-tiku-token": "LEAK-KEY" },
      payload: body("req_test_0004")
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "needs_review", answer: null });
    expect(res.body).not.toContain("LEAK-KEY");
  });

  it("handles CORS preflight for allowed origin", async () => {
    const app = appWith();
    const res = await app.inject({ method: "OPTIONS", url: "/api/v1/answers", headers: { origin: "https://mooc1.chaoxing.com", "access-control-request-method": "POST" } });
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("https://mooc1.chaoxing.com");
  });

  it("returns structured 404 JSON", async () => {
    const app = appWith();
    const res = await app.inject({ method: "GET", url: "/api/v1/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe("not_found");
  });
});
