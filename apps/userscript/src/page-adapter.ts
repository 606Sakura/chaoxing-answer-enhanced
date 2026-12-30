import type { RunResult } from "./runner.js";

/**
 * Page-level actions intentionally stay tiny and explicit. The adapter is
 * responsible for the old Chaoxing work page's function calls and for never
 * auto-submitting formal exams. It accepts a Document belonging to the page
 * (possibly an iframe) rather than assuming the top window.
 */
export interface PageActions {
  save(doc: Document): Promise<{ ok: boolean; detail: string }>;
  submit(doc: Document): Promise<{ ok: boolean; detail: string }>;
}

function winOf(doc: Document): (Window & Record<string, unknown>) | null {
  return doc.defaultView as (Window & Record<string, unknown>) | null;
}

function findButton(doc: Document, texts: string[]): HTMLElement | null {
  const candidates = Array.from(doc.querySelectorAll("button, a, input[type=button], input[type=submit], [role=button]")) as HTMLElement[];
  for (const text of texts) {
    const exact = candidates.find((el) => (el.textContent ?? "").replace(/\s+/g, "") === text || (el.getAttribute("value") ?? "") === text);
    if (exact) return exact;
  }
  for (const text of texts) {
    const starts = candidates.find((el) => (el.textContent ?? "").replace(/\s+/g, "").startsWith(text));
    if (starts) return starts;
  }
  return null;
}

export class ChaoxingPageActions implements PageActions {
  async save(doc: Document): Promise<{ ok: boolean; detail: string }> {
    const w = winOf(doc);
    if (!w) return { ok: false, detail: "无法访问答题页面 window" };
    for (const name of ["noSubmit", "saveAnswer", "saveWork", "tijiaoSave"]) {
      if (typeof w[name] === "function") {
        try {
          (w[name] as () => unknown).call(w);
          return { ok: true, detail: `已调用页面保存函数 ${name}` };
        } catch (err) {
          return { ok: false, detail: `保存函数 ${name} 调用失败：${err instanceof Error ? err.message : "未知错误"}` };
        }
      }
    }
    const button = findButton(doc, ["暂时保存", "保存答案", "保存作业", "保存"]);
    if (button) {
      button.click();
      return { ok: true, detail: "已点击保存按钮（需人工核对保存结果）" };
    }
    return { ok: false, detail: "未找到可用的保存函数或保存按钮" };
  }

  async submit(doc: Document): Promise<{ ok: boolean; detail: string }> {
    const w = winOf(doc);
    if (!w) return { ok: false, detail: "无法访问答题页面 window" };
    for (const name of ["submitCheckTimes", "submitWork", "tijiao"]) {
      if (typeof w[name] === "function") {
        try {
          (w[name] as () => unknown).call(w);
          return { ok: true, detail: `已调用页面提交函数 ${name}（需人工核对提交结果）` };
        } catch (err) {
          return { ok: false, detail: `提交函数 ${name} 调用失败：${err instanceof Error ? err.message : "未知错误"}` };
        }
      }
    }
    return { ok: false, detail: "未找到可确认的页面提交函数，保持人工提交" };
  }
}

export interface SaveSubmitDeps {
  actions?: PageActions;
  /** Formal exam has a hard lock independent of configuration. */
  scene: "chapter_quiz" | "homework" | "practice" | "exam" | "unknown";
  autoSave: boolean;
  log: (message: string, level?: "info" | "warn" | "error" | "success") => void;
}

export async function finalizeRun(doc: Document, result: RunResult, deps: SaveSubmitDeps): Promise<RunResult> {
  const actions = deps.actions ?? new ChaoxingPageActions();
  if (result.metrics.filled === 0) {
    deps.log("没有可保存的已填写答案，不执行保存/提交。", "warn");
    return { ...result, status: "needs_review", save: false, submit: false };
  }
  if (deps.scene === "exam" && result.submit) {
    // Defensive: even if a caller passes a permissive result, never auto-submit.
    result = { ...result, submit: false, save: false };
  }
  if (result.submit) {
    const submitted = await actions.submit(doc);
    deps.log(submitted.detail, submitted.ok ? "success" : "warn");
    return { ...result, status: submitted.ok ? "done" : "needs_review" };
  }
  if (deps.autoSave) {
    const saved = await actions.save(doc);
    deps.log(saved.detail, saved.ok ? "info" : "warn");
    const savedOk = saved.ok;
    return {
      ...result,
      status: savedOk && result.metrics.filled === result.metrics.total && result.unsupported.length === 0 ? "done" : "needs_review",
    };
  }
  if (deps.scene === "exam") {
    deps.log("正式考试：仅填写，等待人工交卷。", "info");
  }
  return result;
}
