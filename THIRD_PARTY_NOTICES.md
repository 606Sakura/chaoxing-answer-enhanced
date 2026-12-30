# Third-party notices and design references

This repository's adapted userscript is **GPL-3.0-or-later** because it is
based on the original `现有的免费学习脚本.js` by `unrival` (v4.0), which declares
GPL-3.0-or-later and retains original-script references at GreasyFork/ScriptCat.
Copyright and attribution remain with the original author. The backend
service is separate and intended to be released as MIT; it is not linked into
the userscript as a single program.

No source files from the following projects were copied wholesale. Design
references recorded during research:

- **OCS / OCSJS** — https://github.com/ocsjs/ocsjs (MIT, ~6.5k stars at
  research time 2026-12-30): user-script ecosystem, multiple page adapters,
  bank provider concepts, cloud-course modules.
- **tikuAdapter** — https://github.com/DokiDoki1103/tikuAdapter (MIT): unified
  search protocol and provider patterns for question-bank aggregation.
- **chaoxing-exam-automation** — https://github.com/HanKuCha/chaoxing-exam-automation
  (MIT): formal exam preview DOM, qid-based controls, fill-only review approach.
- **chaoxing-exam-autofill** — https://github.com/Thorne-111/chaoxing-exam-autofill
  (MIT): exam page selector families, UEditor/CodeMirror notes, exam submission
  and reload verification lessons.
- **超星答题助手 · 自建 LLM 题库** — https://github.com/AstonKrss/xuexitongScriptLLM
  (no license declared at research time): design lessons on LLM-first
  question solving, bank-first fallback, fill verification and flow control.
  Its code is not intended for direct copying unless the author grants a license.
- **OCS AI Answer Service** — https://github.com/LynnGuo666/ocsjs-ai-answer-service
  (no license declared at research time): OpenAI-backed answer service design
  reference only.

The built-in question-bank request shapes are inferred from the original
userscript's live/commented code. No verified vendor API documentation or
real response fixtures were supplied, so the first live token check should
be treated as a required calibration step.
