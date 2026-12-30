import { ApiClient } from "./api.js";
import { createGmSurface } from "./gm.js";
import { DEFAULT_SECRETS, loadState, saveState } from "./config.js";
import { mountAnswerPanel } from "./ui.js";
import { QuizRunner } from "./runner.js";
import { chooseBestAnswerDocument, collectAnswerDocuments, parseQuestions } from "./parser.js";
import { finalizeRun } from "./page-adapter.js";

/**
 * Standalone integration entrypoint. It is bundled before the legacy script
 * and can also be loaded in a test page. It does NOT duplicate video/document
 * behavior; it only enhances quiz pages and provides a settings panel.
 */
export async function bootStandalone(): Promise<void> {
  const gm = createGmSurface();
  let state = await loadState(gm);
  if (!state.config.apiBaseUrl) {
    // Do not force a visible panel open here; the user can click the bubble.
  }
  const api = new ApiClient({ gm, getConfig: () => state });
  const logger = {
    log: (message: string, level: "info" | "warn" | "error" | "success" = "info") => {
      // Only our own messages. Never log API keys or question content.
      console[level === "error" ? "error" : "log"](`[答题增强] ${message}`);
    }
  };

  mountAnswerPanel({
    gm,
    getState: () => state,
    setState: (config, secrets) => { state = { ...state, config, secrets }; },
    api,
    onStart: () => {},
    onStop: () => {},
    writeDiagnostics: (text) => { console.log(`[答题增强诊断]\n${text}`); }
  });

  // Only auto-run on an actual quiz page, never on the course shell.
  const here = location.href;
  if (!/doHomeWork|exam-ans|exam\/preview|\/work\/phone\/work/i.test(here)) return;
  const isExam = /exam-ans|exam\/(preview|test)/i.test(here) || /\bexam\b/i.test(here);
  if (!state.config.privacy.allowRemote) return;
  const docs = collectAnswerDocuments(document);
  const best = chooseBestAnswerDocument(docs);
  if (!best.parsed.questions.length) return;
  state = { ...state, config: { ...state.config, scene: isExam ? "exam" : state.config.scene === "chapter_quiz" ? "chapter_quiz" : "homework" } };
  const runner = new QuizRunner({ api, doc: best.doc, config: state.config, logger });
  const url = new URL(here);
  runner.bankContext = {
    ...(url.searchParams.get("workId") ? { workId: url.searchParams.get("workId")! } : {}),
    ...(url.searchParams.get("courseId") ? { courseId: url.searchParams.get("courseId")! } : {})
  };
  const result = await runner.run();
  // Formal exams never auto-submit. For chapter quizzes, the page adapter
  // must find a confirmed submit function; otherwise it only saves.
  let final = await finalizeRun(best.doc, result, {
    scene: state.config.scene,
    autoSave: state.config.behavior.autoSave,
    log: logger.log
  });
  if (state.config.scene === "exam") final = { ...final, submit: false };
  logger.log(`完成：已填 ${final.metrics.filled}/${final.metrics.total}，覆盖率 ${(final.metrics.coverage * 100).toFixed(1)}%。${final.reasons.join("；")}`, final.metrics.filled === final.metrics.total ? "success" : "warn");
}

void DEFAULT_SECRETS;
void saveState;
void parseQuestions;

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { void bootStandalone(); }, { once: true });
  else void bootStandalone();
}
