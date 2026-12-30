# Architecture

This project uses a ScriptCat userscript frontend and a small Node backend.

```
ScriptCat userscript ──HTTPS JSON──> Fastify /api/v1/answers ──> question-bank APIs
        │                                        └───────────────> OpenAI-compatible LLM
        ├─ DOM parsing / answer filling / local pacing
        └─ GM storage for config and BYOK secret
```

## Key boundaries

- The backend never stores question text, answers, or API keys. Each question
  request is processed in memory and discarded. No user account is needed.
- BYOK: the frontend sends per-request tokens/LLM key in headers:
  `x-tiku-tokens` (JSON map providerId→token), `x-llm-key`,
  `x-llm-base-url`, `x-llm-model`, `x-llm-vision`.
  The backend uses them only for that answer call. Keys are never echoed in
  responses or logs. ScriptCat local storage remains readable by the user's
  script manager; this is why a backend cannot magically make a user-provided
  key secret from that user.
- `x-client-config` carries non-secret toggles (provider enable switches, LLM
  options) so public defaults can be overridden without exposing secrets.
- Formal exams are always `fill-only`: the server can return answers, but only
  the frontend decides whether to fill. The exam page adapter never calls a
  submit function and never replaces the page's confirmation functions.

## Backend modules

| Module | Responsibility |
|---|---|
| `packages/protocol` | Shared Zod wire schemas, question/answer normalisation |
| `packages/adapters` | Built-in request/response adapters for icodef and legacy bank protocols; custom config adapter builder in orchestrator |
| `apps/server/src/normalizer.ts` | Convert noisy bank/LLM outputs into canonical Answers; reject partial multi-select or option mismatch |
| `apps/server/src/llm.ts` | OpenAI-compatible `/chat/completions` client, structured JSON parsing, retries/timeouts |
| `apps/server/src/orchestrator.ts` | Bank-first -> LLM fallback, circuit breaker, confidence gating, no guess policy |
| `apps/server/src/app.ts` | Fastify routes, BYOK header parsing, CORS, rate limiting, error mapping |

## Frontend modules

| Module | Responsibility |
|---|---|
| `src/config.ts` | Versioned config/secret schema, safe merge and validation, defaults |
| `src/api.ts` | Backend client using `GM_xmlhttpRequest`, request IDs, error wrapper, test connection |
| `src/parser.ts` | Parse legacy mobile/PC homework, exam preview, semantic fallback; no network |
| `src/filler.ts` | Idempotent choice fill, input/textarea, UEditor, CodeMirror, verify after click |
| `src/decision.ts` | Check response-question binding; coverage/confidence submission gates |
| `src/runner.ts` | Sequenced queries with cancellable pacing, conservative statuses |
| `src/page-adapter.ts` | Call page's own save/submit functions; formal exam hard lock |
| `src/ui.ts` | Shadow DOM panel: connection, BYOK, behavior toggles, diagnostics |

## Answer confidence semantics

The backend's confidence score is not an accuracy rate. It combines
structural requirements (single choice exactly one option, multiple choice
must select at least two valid options, blanks match expected count) with the
LLM's self-reported confidence when available. UI labels call it 置信度
(confidence), not 正确率 (correctness), and auto-submit uses separate
coverage and confidence thresholds.

For question-bank-only paths, confidence is derived. Bank answers that do not
map cleanly to the page's current options are rejected and trigger LLM
fallback. For subjective question types the bank path is not auto-accepted.

## License

The adapted frontend userscript stays **GPL-3.0-or-later**. The Node backend
is maintained as a separately communicating service and is released under
MIT (see `LICENSE-BACKEND` / `THIRD_PARTY_NOTICES.md`). The original source
file is also preserved in `original/` for attribution.
