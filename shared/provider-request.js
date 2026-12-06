const INVALID_BASE_URL_ERROR_CODE = "invalid_base_url";
const INSECURE_BASE_URL_ERROR_CODE = "insecure_base_url";

function getChatCompletionsUrl(baseUrl) {
  let parsed;
  try {
    parsed = new URL(String(baseUrl || "").trim());
  } catch {
    throw new Error(INVALID_BASE_URL_ERROR_CODE);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error(INVALID_BASE_URL_ERROR_CODE);
  if (parsed.protocol === "http:" && !isLoopbackProviderHostname(parsed.hostname)) {
    throw new Error(INSECURE_BASE_URL_ERROR_CODE);
  }
  const normalizedPathname = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = normalizedPathname.endsWith("/chat/completions")
    ? normalizedPathname
    : \`\${normalizedPathname}/chat/completions\`;
  return parsed.toString();
}

function isLoopbackProviderHostname(hostname) {
  let normalized = String(hostname || "").trim().toLowerCase();
  if (normalized.startsWith("[") && normalized.endsWith("]")) normalized = normalized.slice(1, -1);
  if (normalized.endsWith(".")) normalized = normalized.slice(0, -1);
  if (normalized === "localhost" || normalized === "::1") return true;
  const octets = normalized.split(".");
  return octets.length === 4 &&
    octets[0] === "127" &&
    octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255);
}

/** Only official DeepSeek hosts may receive the provider-private field. */
function usesDeepSeekThinking(baseUrl) {
  try {
    const hostname = new URL(String(baseUrl || "").trim()).hostname.toLowerCase();
    return hostname === "deepseek.com" || hostname.endsWith(".deepseek.com");
  } catch {
    return false;
  }
}

function buildChatCompletionsRequestBody({ baseUrl, model, prompt, reasoning = false, temperature }) {
  const requestBody = {
    model,
    messages: [{ role: "user", content: prompt }],
    stream: true
  };
  if (usesDeepSeekThinking(baseUrl)) {
    requestBody.thinking = { type: reasoning ? "enabled" : "disabled" };
  } else if (reasoning) {
    requestBody.reasoning_effort = "medium";
  }
  if (!reasoning) requestBody.temperature = temperature;
  return requestBody;
}

function buildConnectionTestRequestBody(model) {
  return {
    model: String(model || "").trim(),
    messages: [{ role: "user", content: "Reply with exactly OK." }],
    stream: false,
    temperature: 0,
    max_tokens: 1
  };
}

module.exports = {
  INVALID_BASE_URL_ERROR_CODE,
  INSECURE_BASE_URL_ERROR_CODE,
  buildChatCompletionsRequestBody,
  buildConnectionTestRequestBody,
  getChatCompletionsUrl,
  isLoopbackProviderHostname,
  usesDeepSeekThinking
};
