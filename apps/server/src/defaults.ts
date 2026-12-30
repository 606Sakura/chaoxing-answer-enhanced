import type { ProviderConfig } from "@xxt/protocol";

export const PROVIDER_HEADERS = {
  tikuId: "x-tiku-token",
  tikuTokens: "x-tiku-tokens",
  llmKey: "x-llm-key",
  llmBaseUrl: "x-llm-base-url",
  llmModel: "x-llm-model",
  llmVision: "x-llm-vision"
} as const;

/**
 * Inferred adapter metadata. The URLs and request shapes come from the
 * original userscript; no verified vendor documentation was available.
 * Tokens are never prefilled here or in source.
 */
export function defaultProviderConfigs(): ProviderConfig[] {
  return [
    {
      id: "icodef",
      answerType: "icodef-wyn-nb",
      enabled: true,
      request: {
        method: "POST",
        url: "https://cx.icodef.com/wyn-nb?v=4",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: "{{token}}"
        },
        form: {
          question: "{{question.stem}}",
          type: "{{question.type}}",
          id: "{{question.id}}"
        },
        timeoutMs: 4000,
        retry: { maxRetries: 1, backoffMs: 250, multiplier: 2 }
      },
      response: {
        okPath: "code",
        okEquals: 1,
        answerPath: "data",
        rawFormat: "string",
        codes: { no_answer: "-1", rate_limited: "-2" }
      }
    },
    {
      id: "legacy",
      answerType: "chaoXing-v3",
      enabled: false,
      request: {
        method: "GET",
        url: "http://14.29.190.187:54223/chaoXing/v3/getAnswer.php",
        headers: { Authorization: "{{token}}" },
        query: {
          tm: "{{question.stem}}",
          type: "{{question.type}}",
          wid: "{{question.id}}",
          courseid: "{{question.courseId}}"
        },
        timeoutMs: 5000,
        retry: { maxRetries: 1, backoffMs: 250, multiplier: 2 }
      },
      response: {
        okPath: "code",
        okEquals: 1,
        answerPath: "data",
        rawFormat: "string",
        codes: { no_answer: "-1", rate_limited: "-2" }
      }
    }
  ];
}
