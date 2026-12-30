/**
 * Thin ScriptCat/Greasemonkey environment surface. Everything here is
 * injected; no secret is ever logged by this module.
 */
export interface GmResponse {
  status?: number;
  responseText?: string;
  finalUrl?: string;
  error?: string;
}

export interface GmHttpRequestOptions {
  method: string;
  url: string;
  headers?: Record<string, string>;
  data?: string;
  timeout?: number;
  onload?: (res: GmResponse) => void;
  onerror?: (res: GmResponse) => void;
  ontimeout?: (res: GmResponse) => void;
}

export interface GmSurface {
  getValue<T = unknown>(key: string, defaultValue?: T): T | undefined | Promise<T | undefined>;
  setValue(key: string, value: unknown): void | Promise<void>;
  xmlhttpRequest(options: GmHttpRequestOptions): void;
}

declare global {
  // eslint-disable-next-line no-var
  var GM_getValue: ((key: string, defaultValue?: unknown) => unknown) | undefined;
  // eslint-disable-next-line no-var
  var GM_setValue: ((key: string, value: unknown) => void) | undefined;
  // eslint-disable-next-line no-var
  var GM_xmlhttpRequest: ((options: GmHttpRequestOptions) => void) | undefined;
}

export function createGmSurface(): GmSurface {
  return {
    async getValue<T = unknown>(key: string, defaultValue?: T): Promise<T | undefined> {
      if (typeof GM_getValue === "function") return GM_getValue(key, defaultValue) as T | undefined;
      const raw = globalThis.localStorage?.getItem(key);
      if (raw == null) return defaultValue;
      try { return JSON.parse(raw) as T; } catch { return raw as T; }
    },
    async setValue(key: string, value: unknown): Promise<void> {
      if (typeof GM_setValue === "function") { GM_setValue(key, value); return; }
      try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
    },
    xmlhttpRequest(options: GmHttpRequestOptions): void {
      if (typeof GM_xmlhttpRequest !== "function") {
        // Local test or unsupported manager fallback. The generated userscript
        // always has GM_xmlhttpRequest; this keeps unit tests usable.
        fetch(options.url, {
          method: options.method,
          headers: options.headers,
          ...(options.data ? { body: options.data } : {}),
          signal: options.timeout ? AbortSignal.timeout(options.timeout) : undefined
        }).then(async (res) => options.onload?.({ status: res.status, responseText: await res.text(), finalUrl: res.url }))
          .catch((err: Error) => options.onerror?.({ error: err.message }));
        return;
      }
      GM_xmlhttpRequest(options);
    }
  };
}
