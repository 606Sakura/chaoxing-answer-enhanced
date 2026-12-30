import type { Question, QuestionType } from "@xxt/protocol";

export interface ParsedQuestion {
  question: Question;
  element: Element;
  /** Selectors/controls kept for the PageAdapter, never sent over the wire. */
  ui: {
    containerSelector: string;
    answerType?: string;
    choices: Array<{ id: string; text: string; element: Element; textEl: Element; selected: boolean; value?: string }>;
    blanks: Array<{ id: string; element: Element | null; editorId?: string }>;
    richTextEditors: Array<{ id: string; element: Element }>;
  };
}

export interface ParseResult {
  questions: ParsedQuestion[];
  totalDetected: number;
  warnings: string[];
  adapter: string;
}

const CHOICE_TYPES: Record<string, QuestionType> = {
  "0": "single",
  "1": "multiple",
  "3": "judgement"
};

const TYPE_PATTERNS: Array<[RegExp, QuestionType]> = [
  [/单选/, "single"],
  [/多选/, "multiple"],
  [/判断/, "judgement"],
  [/填空/, "blank"],
  [/简答|问答|名词解释/, "short_answer"],
  [/论述/, "essay"],
  [/计算/, "calculation"],
  [/编程|程序/, "programming"],
  [/画图|绘图|作图|设计/, "drawing"]
];

/** Strip type labels before question numbering so "1.[单选题] ..." works. */
function normalizeStemText(stem: string): string {
  return stem
    .replace(/^\s*\d+\s*[.、．]\s*(?=[【(（][^】)）]{1,20}[】)）])/, "")
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u3000]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .toLowerCase();
}

function textOf(el: Element | null | undefined): string {
  return (el?.textContent ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function typeFromText(text: string): QuestionType | undefined {
  const match = text.match(/【\s*([^】]{1,20})\s*】/);
  if (match) {
    for (const [re, type] of TYPE_PATTERNS) if (re.test(match[1]!)) return type;
  }
  const cn = text.match(/^\s*(?:\d+\s*[.、．]\s*)?(?:[\[【(（])?\s*(单选题|多选题|判断题|填空题|简答题|论述题|名词解释|计算题|编程题|程序题|画图题|绘图题)/);
  if (cn) for (const [re, type] of TYPE_PATTERNS) if (re.test(cn[1]!)) return type;
  return undefined;
}

function stripLeadingLabel(text: string): { id: string | null; text: string } {
  const s = text.replace(/\u00a0/g, " ").trim();
  const m = s.match(/^([（(]?[A-Za-z]|[0-9]{1,2})\s*[)）.、．:：]\s*(.*)$/s);
  if (m) return { id: m[1]!.replace(/[（()）\s]/g, "").toUpperCase(), text: m[2]!.trim() };
  const compact = s.match(/^([A-Za-z])\s*([^\x00-\x7F].*)$/s);
  if (compact) return { id: compact[1]!.toUpperCase(), text: compact[2]!.trim() };
  return { id: null, text: s };
}

function isHidden(el: Element): boolean {
  return (el as HTMLElement).hidden === true || el.getAttribute("aria-hidden") === "true";
}

function isSelectedChoice(opt: Element, history?: ParentNode): boolean {
  const cls = opt.getAttribute("class") ?? "";
  if (/\b(cur|active|checked|selected|check_answer|is-checked)\b/.test(cls)) return true;
  const input = opt.matches("input[type=radio],input[type=checkbox]") ? opt : opt.querySelector("input[type=radio],input[type=checkbox]");
  if (input && (input as HTMLInputElement).checked) return true;
  const clsParts = cls.split(/\s+/);
  if (clsParts.includes("check_answer")) return true;
  void history;
  return false;
}

function closestQuestion(el: Element, boundary: ParentNode = el.ownerDocument): Element | null {
  let cur: Element | null = el.parentElement;
  while (cur && cur !== boundary) {
    if (cur.matches(".Py-mian1,.TiMu,.questionLi")) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function findMarkerQuestionStarts(doc: Document | Element): Array<{ start: Element; type: QuestionType; text: string }> {
  const walked: Node[] = [];
  const owner = "documentElement" in doc ? doc : doc.ownerDocument;
  if (owner?.createTreeWalker) {
    const walker = owner.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode()) && walked.length < 3000) {
      const s = (n.textContent ?? "").trim();
      if (s.length <= 40 && /【\s*(?:单选|多选|判断|填空|简答|问答|名.?解释|论述|计算|编程|程序|绘图)/.test(s)) walked.push(n);
    }
  }
  const found: Array<{ start: Element; type: QuestionType; text: string }> = [];
  for (const node of walked) {
    const el = node.parentElement;
    if (!el || isHidden(el)) continue;
    const type = typeFromText(node.textContent ?? "");
    if (!type) continue;
    if (found.some((x) => x.start === el || x.start.contains(el))) continue;
    found.push({ start: el, type, text: node.textContent ?? "" });
  }
  return found;
}

function collectOptions(container: Element, type: QuestionType): ParsedQuestion["ui"]["choices"] {
  if (type !== "single" && type !== "multiple" && type !== "judgement") return [];
  const list = container.querySelector(".answerList");
  let candidates: Element[] = list
    ? Array.from(list.querySelectorAll("li"))
    : Array.from(container.querySelectorAll("li, [role='radio'], [role='checkbox'], .answerBg, .answer_p, .v-option"));
  if (!list && !candidates.length) {
    const inputs = Array.from(container.querySelectorAll("input[type=radio],input[type=checkbox]"));
    // For native inputs, resolve each control's label/option container.
    candidates = inputs.map((inp) => inp.closest("label, .answerBg, .answer_p, li") ?? inp.parentElement ?? inp);
    if (inputs.length === 1) {
      // When a single <label> wraps text and its radio, allow parsing its text.
      const label = inputs[0]!.closest("label");
      if (label) candidates = Array.from(container.querySelectorAll("label"));
    }
  }
  const out: ParsedQuestion["ui"]["choices"] = [];
  const seen = new Set<string>();
  for (const el of candidates) {
    let rawText = textOf(el);
    // Original mobile layout: <li> text includes the letter prefix in a child em/num_option.
    if (rawText.length > 2500 || !rawText) continue;
    const letterEl = el.matches(".answerBg")
      ? el.querySelector(".num_option, .choice, em, [data]")
      : el.querySelector(".num_option, .choice, em, [data]") ?? el;
    let data = letterEl?.getAttribute("data") ?? el.getAttribute("data");
    let choiceText = rawText;
    let id: string | null = null;
    if (letterEl && letterEl !== el && letterEl.getAttribute("data")) {
      id = letterEl.getAttribute("data")!.trim();
      const lt = textOf(letterEl);
      if (lt && choiceText.startsWith(lt)) choiceText = choiceText.slice(lt.length).trim();
    } else if (el.matches("input[type=radio],input[type=checkbox]")) {
      id = (el.getAttribute("data") ?? el.getAttribute("value") ?? "").trim();
      const label = el.closest("label") ?? (el.parentElement as Element | null);
      choiceText = textOf(label);
      if (choiceText.startsWith(id)) choiceText = choiceText.slice(id.length).trim();
      const parsed = stripLeadingLabel(choiceText);
      if (parsed.id) id = parsed.id;
      choiceText = parsed.text;
    } else {
      const parsed = stripLeadingLabel(rawText);
      id = parsed.id;
      choiceText = parsed.text;
    }
    if (!id && data) id = data;
    if (type === "judgement") {
      const norm = rawText.replace(/\s/g, "").toLowerCase();
      if (!id || !/^(true|false|对|错|正确|错误|√|×|t|f)([.、．:：)）]|$)/.test(norm)) {
        if (norm.includes("正确") || norm.includes("对") || norm.includes("√") || norm.startsWith("true")) id = "true";
        else if (norm.includes("错误") || norm.includes("错") || norm.includes("×") || norm.startsWith("false")) id = "false";
      }
    }
    if (!id) continue;
    if (type === "single" || type === "multiple") {
      const cleanId = id.replace(/[^A-Za-z0-9_-]/g, "").toUpperCase();
      if (!cleanId) continue;
      id = cleanId;
      if (!choiceText) continue;
    } else if (type === "judgement") {
      const normId = id.trim().toLowerCase();
      id = ["true", "对", "正确", "√", "t", "yes", "是"].includes(normId) ? "true"
        : ["false", "错", "错误", "×", "f", "no", "否"].includes(normId) ? "false" : normId;
      if (!choiceText) choiceText = id === "true" ? "对" : "错";
    }
    if (seen.has(id) || out.length >= 20) continue;
    seen.add(id);
    const textEl = el.querySelector(".after, .answer_p, a, span:not(.num_option):not(.choice)") ?? el;
    out.push({
      id,
      text: choiceText,
      element: el,
      textEl,
      selected: isSelectedChoice(el),
      value: el.getAttribute("val-param") ?? el.getAttribute("value") ?? undefined
    });
  }
  return out;
}

function detectTypeFromContainer(container: Element): QuestionType | undefined {
  const marked = typeFromText(textOf(container).slice(0, 1000));
  if (marked) return marked;
  const qtype = container.getAttribute("qtype") ?? container.querySelector("[qtype]")?.getAttribute("qtype");
  if (qtype && CHOICE_TYPES[qtype]) return CHOICE_TYPES[qtype];
  const hiddenType = container.querySelector("input[id^='answertype'], input[name^='answertype']") as HTMLInputElement | null;
  if (hiddenType?.value && CHOICE_TYPES[hiddenType.value]) return CHOICE_TYPES[hiddenType.value] as QuestionType;
  if (container.querySelector("input[type=checkbox]")) return "multiple";
  const radios = container.querySelectorAll("input[type=radio]");
  if (radios.length) {
    // Two judge-like labels can be either judgement or binary single choice.
    const labels = Array.from(radios).map((r) => {
      const label = r.closest("li, label, .answerBg") ?? r;
      return textOf(label);
    });
    if (labels.every((x) => /^(?:[A-Z][.、．:：]?\s*)?(?:正确|错误|对|错|true|false|√|×)/i.test(x))) return "judgement";
    return "single";
  }
  if (container.querySelector(".answerBg, [role='radio'], [role='checkbox']")) {
    return container.querySelector("[role='checkbox']") ? "multiple" : "single";
  }
  return undefined;
}

function findQuestionContainers(root: Element): Array<{ element: Element; type?: QuestionType }> {
  const primary = Array.from(root.querySelectorAll(".Py-mian1,.TiMu,.questionLi,[id^='sigleQuestionDiv_']"))
    .filter((el) => el.matches(".Py-mian1,.TiMu,.questionLi") || /^sigleQuestionDiv_/.test(el.id))
    .filter((el) => !Array.from(el.querySelectorAll("*")).some((child) => child !== el && child.matches(".Py-mian1,.TiMu,.questionLi")));
  if (primary.length) return primary.map((element) => ({ element }));

  // Semantic marker: 【单选题】 etc. Find implied question boundaries.
  const markers = findMarkerQuestionStarts(root);
  if (!markers.length) return [];
  const blocks: Array<{ element: Element; type?: QuestionType }> = [];
  for (let i = 0; i < markers.length; i++) {
    const start = markers[i]!;
    let cursor: Element = start.start;
    while (cursor.parentElement && cursor.parentElement !== root && blocks.length < 200) {
      const parent = cursor.parentElement;
      // Stop when parent accumulates more than one marker, a second question
      // form, or unreasonably large text; otherwise climb to enough controls.
      const parentMarkers = markers.filter((m) => parent.contains(m.start)).length;
      const controls = parent.querySelectorAll("input, textarea, [contenteditable='true'], [role='radio'], [role='checkbox'], .answerBg, .CodeMirror, iframe").length;
      const textLen = textOf(parent).length;
      if (parentMarkers > 1 || textLen > 8000) break;
      cursor = parent;
      // A container that already holds the current question's controls and
      // does not contain the next marker is the narrowest useful block.
      const nextMark = i + 1 < markers.length ? markers[i + 1]!.start : null;
      const nextInside = nextMark ? cursor.contains(nextMark) : false;
      if (controls >= 2 && textLen >= 10 && (nextMark ? !nextInside : (parent === root || textLen < 3000))) break;
    }
    blocks.push({ element: cursor, type: start.type });
  }
  return blocks;
}

function questionIdFor(container: Element, index: number): { value: string; selector: string } {
  const el = container as HTMLElement;
  if (el.id) return { value: el.id, selector: `#${CSS.escape(el.id)}` };
  const qid = container.getAttribute("qid") ?? container.getAttribute("data-qid") ?? container.getAttribute("data-id");
  if (qid) return { value: qid, selector: `[qid="${cssEscapeAttr(qid)}"]` };
  const input = Array.from(container.querySelectorAll("input[name^='answer'], input[id^='answerEditor']"))
    .find((i) => !(i.getAttribute("name") ?? "").startsWith("answertype"));
  const name = input?.getAttribute("name") ?? "";
  const raw = name.replace(/^answer/, "").replace(/^check/, "");
  if (raw) return { value: raw, selector: `[name="answer${cssEscapeAttr(raw)}"],[name="check${cssEscapeAttr(raw)}"]` };
  return { value: `q_${index + 1}`, selector: "" };
}

function cssEscapeAttr(s: string): string {
  return s.replace(/["\\]/g, "\\$&").slice(0, 120);
}

function collectBlanks(container: Element): ParsedQuestion["ui"]["blanks"] {
  const slots: ParsedQuestion["ui"]["blanks"] = [];
  const inputs = Array.from(container.querySelectorAll("input[type='text'], textarea"))
    .filter((el) => {
      const hay = [el.id, el.getAttribute("name") ?? "", el.getAttribute("placeholder") ?? "", (el.closest("label")?.textContent ?? ""), el.getAttribute("class") ?? ""].join(" ").toLowerCase();
      return !/验证码|captcha|verify|搜索|search|comment|review/.test(hay);
    });
  for (const el of inputs) {
    // Avoid counting rich-text mirrored textareas twice: if its id is
    // answerEditor..., it is still the fallback answer target and is useful.
    const id = el.id || el.getAttribute("name") || `blank_${slots.length}`;
    slots.push({ id, element: el });
  }
  if (slots.length) return slots;
  // UEditor creates an iframe#ueditor_N plus hidden textarea#answerEditor...
  const editors = Array.from(container.querySelectorAll("textarea[id^='answerEditor'], iframe[id^='ueditor'], .edui-editor"));
  const seen = new Set<string>();
  for (const el of editors) {
    const id = el.id || el.getAttribute("data-editor-id") || `editor_${slots.length}`;
    const editorId = id.replace(/^ueditor/, "answerEditor");
    if (seen.has(editorId)) continue;
    seen.add(editorId);
    const textTarget = Array.from(container.querySelectorAll(`#${CSS.escape(editorId)}, textarea`)).find((e) => e.id === editorId);
    slots.push({ id: editorId, element: textTarget ?? el, editorId });
  }
  return slots;
}

function extractQuestionStem(container: Element, index: number, typeFromEl?: QuestionType): { stem: string; type: QuestionType; rawStem: string } {
  const titleEl = container.querySelector(".Py-m1-title, .Zy_TItle, .questionStem, .question-title, .stem, h3, h4, .TiMu .fl");
  let raw = textOf(titleEl) || textOf(container).slice(0, 1500);
  const uiType = detectTypeFromContainer(container);
  const type = typeFromEl ?? uiType ?? typeFromText(raw) ?? "other";
  // Remove leading question numbering and type labels for the text sent to
  // providers, while preserving original wording (negations and units stay).
  raw = raw
    .replace(/^\s*\d+\s*[.、．]\s*/, "")
    .replace(/^[【(（]\s*(?:单选题|多选题|判断题|填空题|简答题|论述题|名词解释|计算题|编程题|程序题|画图题|绘图题)\s*[】)）]\s*/, "")
    .replace(/^\d+\s*[.、．]\s*/, "")
    .trim();
  if (type === "blank") {
    raw = raw.replace(/\n?\s*第\s*\d+\s*空[：:]\s*/g, "\n").replace(/\s+/g, " ").trim();
  }
  return { rawStem: raw, stem: raw, type };
}

function extractImages(container: Element, stem: string): Array<{ id: string; mime: string; url?: string; alt?: string }> {
  const imgs = Array.from(container.querySelectorAll("img")).slice(0, 8);
  return imgs.flatMap((img, i) => {
    const src = img.getAttribute("src") ?? "";
    if (!/^https?:\/\//i.test(src) && !src.startsWith("data:image/")) return [];
    const mimeMatch = src.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
    const mime = mimeMatch?.[1] ?? (/\.png($|\?)/i.test(src) ? "image/png" : "image/jpeg");
    // Tiny icons/favicons are UI chrome, not question content.
    const w = Number(img.getAttribute("width") ?? 0);
    const h = Number(img.getAttribute("height") ?? 0);
    if ((w && w < 24) || (h && h < 24)) return [];
    return [{
      id: `img_${i + 1}`,
      mime,
      ...(src.startsWith("data:") ? { dataUrl: src } : { url: src }),
      ...(img.getAttribute("alt") ? { alt: img.getAttribute("alt")!.slice(0, 200) } : {})
    }];
  });
}

function parseContainer(container: Element, index: number, fallbackType?: QuestionType): ParsedQuestion | null {
  const stemInfo = extractQuestionStem(container, index, fallbackType);
  if (!stemInfo.stem) return null;
  const type = stemInfo.type;
  let choices = collectOptions(container, type);
  if (type === "single") {
    // In exam preview the "selected" marker can be on a descendant span
    // (.num_option.check_answer) rather than the outer clickable .answerBg.
    // Recompute selection for every returned choice, including generic ones.
    for (const c of choices) {
      c.selected = c.selected || isSelectedChoice(c.element) || Boolean(c.element.querySelector(".check_answer,.cur,.active,.checked,.selected"));
    }
  }
  if (!choices.length && (type === "single" || type === "multiple" || type === "judgement")) {
    // Exam preview keeps the click marker (.check_answer) on a descendant
    // span while the clickable .answerBg is the option's outer element.
    const examOptions = Array.from(container.querySelectorAll(".answerBg"));
    choices = examOptions.slice(0, 20).flatMap((el) => {
      const marker = el.querySelector(".num_option,.choice,[data]");
      const id = marker?.getAttribute("data")?.trim().toUpperCase();
      if (!id) return [];
      const textEl = el.querySelector(".answer_p,.after,a") ?? el;
      return [{
        id,
        text: textOf(textEl) || id,
        element: el,
        textEl,
        selected: isSelectedChoice(el) || Boolean(marker && isSelectedChoice(marker)),
        ...(marker?.getAttribute("data") ? { value: marker.getAttribute("data")! } : {})
      }];
    });
  }
  if (!choices.length && (type === "single" || type === "multiple") && container.parentElement) {
    // Semantic fallback: a question block without a marker/id may sit next
    // to controls; only use the nearest parent form when it is unambiguous.
    const siblingControls = container.parentElement.querySelectorAll("input[type=radio],input[type=checkbox]");
    if (siblingControls.length) choices = collectOptions(container.parentElement, type);
  }
  const blanks = type === "blank" || type === "short_answer" || type === "essay" || type === "calculation" || type === "programming" || type === "drawing"
    ? collectBlanks(container)
    : [];
  const blankSlots = type === "blank" ? (blanks.length ? blanks : [{ id: "blank_1", element: null }]) : [];
  const rich = Array.from(container.querySelectorAll("textarea[id^='answerEditor'], iframe[id^='ueditor'], .CodeMirror"))
    .slice(0, 20)
    .map((element) => ({ id: element.id || `editor_${Math.random().toString(36).slice(2, 8)}`, element }));
  const idInfo = questionIdFor(container, index);
  const question: Question = {
    id: idInfo.value,
    type,
    stem: stemInfo.stem,
    normalizedStem: normalizeStemText(stemInfo.stem),
    rawStem: stemInfo.rawStem,
    options: choices.map((c) => ({ id: c.id, text: c.text })),
    blanks: blankSlots.map((b) => ({ id: b.id })),
    images: extractImages(container, stemInfo.stem),
    hints: type === "drawing" ? ["drawing_or_interactive"] : [],
    ...(type === "multiple" && choices.length >= 2 ? { requiredCount: 2 } : {})
  };
  return {
    question,
    element: container,
    ui: {
      containerSelector: idInfo.selector,
      choices: choices.map((c) => ({ id: c.id, text: c.text, element: c.element, textEl: c.textEl, selected: c.selected, ...(c.value !== undefined ? { value: c.value } : {}) })),
      blanks: blanks.map((b) => ({ id: b.id, element: b.element, ...(b.editorId ? { editorId: b.editorId } : {}) })),
      richTextEditors: rich
    }
  };
}

/**
 * Parse all questions in a document or answer iframe. It supports legacy
 * mobile homework, classic PC homework, Chaoxing exam preview, and a generic
 * marker/role fallback. It never calls a model or network.
 */
export function parseQuestions(root: Document | Element = document): ParseResult {
  const warnings: string[] = [];
  const containerRoot = "documentElement" in root ? (root.body ?? root.documentElement) : root;
  if (!containerRoot) return { questions: [], totalDetected: 0, warnings: ["no_body"], adapter: "none" };
  let blocks = findQuestionContainers(containerRoot);
  let adapter = "unknown";
  const hasPy = containerRoot.querySelector(".Py-mian1");
  const hasTiMu = containerRoot.querySelector(".TiMu");
  if (hasPy) adapter = "cx-work-phone";
  else if (hasTiMu) adapter = "cx-pc";
  else if (containerRoot.querySelector("#sigleQuestionDiv_,.questionLi,[id^='sigleQuestionDiv_']") || containerRoot.querySelector(".questionLi")) adapter = "cx-exam-preview";
  else if (blocks.length) adapter = "semantic-marker";
  else {
    const semantic = findMarkerQuestionStarts(containerRoot).map((m) => ({ element: m.start, type: m.type }));
    blocks = semantic;
    adapter = blocks.length ? "semantic-marker" : "none";
  }
  // Generic forms fallback if no semantic blocks found.
  if (!blocks.length) {
    const forms = Array.from(containerRoot.querySelectorAll("form")).filter((f) => f.querySelector("input[type=radio],input[type=checkbox]") && textOf(f).length > 10);
    blocks = forms.map((element) => ({ element }));
    if (blocks.length) adapter = "generic-form";
  }
  const questions: ParsedQuestion[] = [];
  let total = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    total++;
    const parsed = parseContainer(block.element, i, block.type);
    if (!parsed) { warnings.push(`question_parse_failed:${i + 1}`); continue; }
    const q = parsed.question;
    if (["single", "multiple"].includes(q.type) && q.options.length < 2) { warnings.push(`question_missing_options:${i + 1}`); continue; }
    if (q.type === "single" && q.options.length < 2 && adapter !== "unknown") { warnings.push(`single_low_options:${i + 1}`); continue; }
    if (q.type === "judgement" && q.options.length < 2) { warnings.push(`judgement_missing_options:${i + 1}`); continue; }
    questions.push(parsed);
  }
  if (!total) warnings.push("no_questions_found");
  return { questions, totalDetected: total, warnings, adapter };
}

export function collectAnswerDocuments(start: Document = document, maxDepth = 4): Document[] {
  const seen = new Set<Document>();
  const list: Document[] = [];
  const visit = (doc: Document, depth: number) => {
    if (seen.has(doc) || depth > maxDepth) return;
    seen.add(doc);
    list.push(doc);
    let frames: NodeListOf<HTMLIFrameElement>;
    try { frames = doc.querySelectorAll("iframe"); } catch { return; }
    for (const frame of Array.from(frames)) {
      try {
        const child = frame.contentDocument;
        if (child) visit(child, depth + 1);
      } catch { /* cross-origin frame cannot be read from this document */ }
    }
  };
  visit(start, 0);
  return list;
}

export function chooseBestAnswerDocument(docs: Document[]): { doc: Document; parsed: ParseResult } {
  let best: { doc: Document; parsed: ParseResult } | null = null;
  for (const doc of docs) {
    const parsed = parseQuestions(doc);
    if (!best || parsed.questions.length > best.parsed.questions.length) best = { doc, parsed };
  }
  return best ?? { doc: docs[0] ?? document, parsed: parseQuestions(docs[0] ?? document) };
}

export function diagnosticSummary(root: Document = document): string {
  const parsed = parseQuestions(root);
  const all = collectAnswerDocuments(root);
  return JSON.stringify({
    adapter: parsed.adapter,
    totalDetected: parsed.totalDetected,
    parsedQuestions: parsed.questions.map((q) => ({
      id: q.question.id, type: q.question.type,
      stemLength: q.question.stem.length,
      optionCount: q.question.options.length,
      blankCount: q.question.blanks.length,
      imageCount: q.question.images.length,
      controlCount: q.ui.choices.length + q.ui.blanks.length + q.ui.richTextEditors.length
    })),
    warnings: parsed.warnings,
    iframeCount: all.length - 1,
    title: root.title?.slice(0, 120) ?? ""
  }, null, 2);
}
