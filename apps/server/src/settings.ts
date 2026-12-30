import type { ProviderConfig, ServerSettings } from "@xxt/protocol";
import { Provider, ServerSettingsSchema } from "@xxt/protocol";

/**
 * Converts server config into the uniform wire/provider schema. For a BYOK
 * deployment the keys normally arrive per request; this file intentionally has
 * no default credentials and reads no .env secrets.
 */
export function loadSettings(): ServerSettings {
  const rawProviders = process.env.QUESTION_BANK_PROVIDERS;
  let providers: ProviderConfig[] = [];
  if (rawProviders) {
    try {
      providers = Provider.array().parse(JSON.parse(rawProviders));
    } catch {
      providers = [];
    }
  }
  return ServerSettingsSchema.parse({
    providers,
    llm: {
      enabled: false,
      baseUrl: "",
      model: "",
      allowVision: false,
      timeoutMs: 30000,
      maxRetries: 1,
      temperature: 0
    },
    totalTimeoutMs: 45000
  });
}
