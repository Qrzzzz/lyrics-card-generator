import budgets from "./resource-budgets.json";

export type AITranslationRequestParseResult =
  | { ok: true; prompt: string; reasoning: boolean }
  | { ok: false; code: "invalid_request" | "request_too_large" };

export function isValidAIRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9-]{8,80}$/.test(value);
}

/** Privileged IPC accepts unknown and exposes only this validated transport shape. */
export function parseAITranslationRequest(input: unknown): AITranslationRequestParseResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, code: "invalid_request" };
  }
  const source = input as Record<string, unknown>;
  if (
    typeof source.prompt !== "string" ||
    !source.prompt.trim() ||
    (source.reasoning !== undefined && typeof source.reasoning !== "boolean")
  ) {
    return { ok: false, code: "invalid_request" };
  }
  if (new TextEncoder().encode(source.prompt).byteLength > budgets.jsonRequestBytes.aiTranslate) {
    return { ok: false, code: "request_too_large" };
  }
  return { ok: true, prompt: source.prompt, reasoning: source.reasoning === true };
}
