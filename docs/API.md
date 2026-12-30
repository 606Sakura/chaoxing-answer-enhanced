# HTTP API: `POST /api/v1/answers`

All requests are JSON over HTTPS (except loopback development).

## Headers

| Header | Required | Meaning |
|---|---|---|
| `Content-Type` | yes | `application/json` |
| `x-client-id` | recommended | Random client identifier for per-client rate limiting; not an account |
| `x-tiku-tokens` | one of token/key | JSON map `{ "icodef": "<token>", "legacy": "<token>" }` |
| `x-llm-key` | if using LLM | User's OpenAI-compatible API key |
| `x-llm-base-url` | with LLM | e.g. `https://api.deepseek.com/v1` |
| `x-llm-model` | with LLM | Model ID known by the provider |
| `x-llm-vision` | no | `1` enables images; `0` strips them |
| `x-client-config` | no | `{"enabledProviders":{"icodef":true},"llm":{"enabled":true}}` |

Credentials are used only for the current request and never persisted/logged.

## Request

```json
{
  "schemaVersion": 1,
  "requestId": "req_0123456789abcdef",
  "question": {
    "id": "9001",
    "type": "single",
    "stem": "中国的首都是哪座城市？",
    "normalizedStem": "中国的首都是哪座城市?",
    "options": [
      { "id": "A", "text": "北京" },
      { "id": "B", "text": "上海" }
    ],
    "blanks": [],
    "images": [],
    "hints": []
  },
  "context": {
    "allowTiku": true,
    "allowLlm": true,
    "allowVision": false,
    "strict": true,
    "language": "auto",
    "scene": "homework"
  }
}
```

Question types: `single`, `multiple`, `judgement`, `blank`, `short_answer`,
`essay`, `calculation`, `programming`, `drawing`, `other`.

## Response

```json
{
  "schemaVersion": 1,
  "requestId": "req_0123456789abcdef",
  "questionId": "9001",
  "questionType": "single",
  "status": "answered",
  "answer": { "kind": "choice", "choiceIds": ["A"], "values": [], "text": "A" },
  "confidence": { "score": 0.94, "basis": "derived", "threshold": 0.7 },
  "source": { "providerId": "icodef", "mode": "bank", "fallback": false, "latencyMs": 123 },
  "explanation": "…",
  "warnings": []
}
```

- `status`: `answered`, `needs_review`, or `unanswered` (schema currently
  normalises no-answer fallback to `needs_review` with null answer).
- `answer.kind`: `choice`, `boolean`, `blanks`, `text`, `code`.
- `confidence.basis`: `provider` (supplier-supplied) or `derived` (rules).

## Errors

```json
{ "code": "rate_limited", "message": "请求过于频繁，请稍后再试", "retryable": true, "traceId": "req_…" }
```

- 400 `invalid_request` / `https_required`
- 401 `api_key_required`
- 429 `rate_limited` (Retry-After: 60)
- 5xx `internal_error` (generic message only)

## Health and CORS

- `GET /healthz` → `{ "ok": true, "service": "chaoxing-answer-backend", "version": 1 }`
- CORS allows only configured Chaoxing HTTPS origins; use `CORS_ALLOWED_ORIGINS` env to adjust.
- OPTIONS returns 204 with allow headers.
