export function parseJsonHeader<T>(header: string | string[] | undefined, fallback: T): T {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function parseHeaderMap(header: string | string[] | undefined): Record<string, string> {
  const raw = parseJsonHeader<Record<string, unknown>>(header, {});
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" && v.length > 0 && v.length <= 4000) out[k] = v;
  }
  return out;
}
