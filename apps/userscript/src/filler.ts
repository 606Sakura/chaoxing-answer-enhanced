import type { Answer } from "@xxt/protocol";
import type { ParsedQuestion } from "./parser.js";

function isChoiceSelected(el: Element): boolean {
  const cls = el.getAttribute("class") ?? "";
  const parts = cls.split(/\s+/);
  if (parts.some((x) => ["cur", "active", "checked", "selected", "check_answer", "is-checked"].includes(x))) return true;
  if (el.querySelector(".check_answer,.num_option.check_answer,.cur,.active,.checked,.selected")) return true;
  if (el.matches("li")) {
    const nested = el.querySelector("input[type=radio],input[type=checkbox]") as HTMLInputElement | null;
    return Boolean(nested?.checked);
  }
  return false;
}

function clickOption(item: ParsedQuestion["ui"]["choices"][number], wanted: boolean): void {
  const already = isChoiceSelected(item.element);
  if (already === wanted) return;
  const target = (item.element.querySelector("input[type=radio],input[type=checkbox]") as HTMLElement | null)
    ?? (item.element.querySelector(".num_option,.answer_p,.clickEl") as HTMLElement | null)
    ?? (item.element as HTMLElement);
  target.scrollIntoView?.({ block: "center" });
  target.click();
  // Some Chaoxing layouts only bind the click on the parent answerBg.
  if (isChoiceSelected(item.element) !== wanted) (item.element as HTMLElement).click();
}

function setInputValue(el: Element, value: string): void {
  const element = el as HTMLInputElement | HTMLTextAreaElement;
  const proto = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  element.dispatchEvent(new Event("blur", { bubbles: true }));
}

function setRichText(q: ParsedQuestion, text: string): boolean {
  const doc = q.element.ownerDocument;
  const win = doc.defaultView as unknown as (Window & {
    UE?: { getEditor(id: string): { setContent(v: string): void; sync?(): void } | undefined };
  }) | null;
  const editorField = q.ui.blanks[0]?.editorId ?? q.ui.richTextEditors.find((e) => e.id.startsWith("answerEditor"))?.id;
  if (editorField && win?.UE?.getEditor) {
    try {
      const editor = win.UE.getEditor(editorField);
      if (editor) {
        editor.setContent(text);
        editor.sync?.();
        const mirror = doc.getElementById(editorField) as HTMLTextAreaElement | null;
        if (mirror) setInputValue(mirror, text);
        return true;
      }
    } catch { /* fall through to iframe / textarea */ }
  }
  const iframe = q.element.querySelector("iframe[id^='ueditor']") as HTMLIFrameElement | null;
  if (iframe?.contentDocument?.body) {
    iframe.contentDocument.body.innerHTML = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");
    iframe.contentDocument.body.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  const target = q.ui.blanks.find((b) => b.element)?.element;
  if (target) { setInputValue(target, text); return true; }
  return false;
}

function setCodeEditor(q: ParsedQuestion, code: string): boolean {
  const cmEl = q.element.querySelector(".CodeMirror") as (HTMLElement & {
    CodeMirror?: { setValue(v: string): void; save?(v?: string): void; getValue?(): string };
  }) | null;
  if (cmEl?.CodeMirror) {
    cmEl.CodeMirror.setValue(code);
    cmEl.CodeMirror.save?.(code);
    const ta = cmEl.querySelector("textarea") as HTMLTextAreaElement | null;
    if (ta && ta.value !== code) setInputValue(ta, code);
    return true;
  }
  const ta = q.element.querySelector("textarea.code-editor, textarea") as HTMLTextAreaElement | null;
  if (ta) { setInputValue(ta, code); return true; }
  return setRichText(q, code);
}

export interface FillReport {
  ok: boolean;
  warning?: string;
}

/** Fill one parsed question. It re-reads the page after every action. */
export function fillAnswer(q: ParsedQuestion, answer: Answer): FillReport {
  if (q.question.type === "single" || q.question.type === "multiple") {
    const wanted = new Set(answer.choiceIds);
    if (q.question.type === "single" && wanted.size !== 1) return { ok: false, warning: `question_${q.question.id}_unreliable_choice_count` };
    for (const choice of q.ui.choices) clickOption(choice, wanted.has(choice.id));
    const mismatch = q.ui.choices.some((c) => isChoiceSelected(c.element) !== wanted.has(c.id));
    return mismatch ? { ok: false, warning: `question_${q.question.id}_fill_verification_failed` } : { ok: true };
  }
  if (q.question.type === "judgement") {
    const wanted = answer.values[0];
    for (const choice of q.ui.choices) clickOption(choice, choice.id === wanted);
    const mismatch = q.ui.choices.some((c) => isChoiceSelected(c.element) !== (c.id === wanted));
    return mismatch ? { ok: false, warning: `question_${q.question.id}_fill_verification_failed` } : { ok: true };
  }
  if (q.question.type === "blank") {
    const values = answer.kind === "blanks" ? answer.values : answer.text ? [answer.text] : [];
    const targets = q.ui.blanks.length ? q.ui.blanks : [];
    if (targets.length < values.length || !values.length) return { ok: false, warning: `question_${q.question.id}_blanks_missing_targets` };
    for (let i = 0; i < values.length; i++) {
      const target = targets[i]!;
      if (target.editorId) {
        const ok = setRichText(q, values[i]!);
        if (!ok) return { ok: false, warning: `question_${q.question.id}_editor_write_failed` };
      } else if (target.element) {
        setInputValue(target.element, values[i]!);
      } else {
        return { ok: false, warning: `question_${q.question.id}_editor_not_found` };
      }
    }
    return { ok: true };
  }
  if (q.question.type === "programming") {
    const text = answer.kind === "code" ? answer.text ?? "" : answer.text ?? "";
    if (!text.trim()) return { ok: false, warning: `question_${q.question.id}_code_empty` };
    const ok = setCodeEditor(q, text);
    return ok ? { ok: true } : { ok: false, warning: `question_${q.question.id}_code_editor_not_found` };
  }
  if (["short_answer", "essay", "calculation"].includes(q.question.type)) {
    const text = answer.kind === "text" ? answer.text ?? "" : answer.text ?? "";
    if (!text.trim()) return { ok: false, warning: `question_${q.question.id}_answer_empty` };
    const ok = setRichText(q, text);
    return ok ? { ok: true } : { ok: false, warning: `question_${q.question.id}_text_editor_not_found` };
  }
  if (q.question.type === "drawing") return { ok: false, warning: `question_${q.question.id}_unsupported_type` };
  // other: try a text field if there is one, otherwise leave to human
  const editable = q.element.querySelector("textarea, [contenteditable='true']");
  if (editable && (answer.text ?? "").trim()) {
    if (editable instanceof HTMLTextAreaElement) setInputValue(editable, answer.text!);
    else editable.textContent = answer.text!;
    return { ok: true };
  }
  return { ok: false, warning: `question_${q.question.id}_unsupported_type` };
}

export function refillIfCorrupted(q: ParsedQuestion, answer: Answer): boolean {
  // Our verifier is conservative: if the page no longer holds the answer,
  // never blindly type again during an exam. For chapter quizzes the executor
  // can call this once after saving/rendering.
  const result = fillAnswer(q, answer);
  return result.ok;
}
