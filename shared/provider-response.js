const resourceBudgets = require("./resource-budgets.json");
const { ResponseBodyLimitExceededError, readResponseTextBounded } = require("./bounded-response");
const { getConnectionTestResponseError, sanitizeProviderDiagnostic } = require("./provider-response-contract");
const {
  getChatCompletionsUrl,
  buildConnectionTestRequestBody,
  INSECURE_BASE_URL_ERROR_CODE
} = require("./provider-request");

async function readProviderResponseBody(response, signal, limitBytes = resourceBudgets.upstreamResponseBytes.aiProviderBody) {
  const text = await readResponseTextBounded(response, limitBytes, signal);
  if (!text.trim()) return { kind: "empty" };
  try { return { kind: "json", data: JSON.parse(text) }; }
  catch { return { kind: "text", text: text.trim() }; }
}

function getChatCompletionMessage(body) {
  if (body.kind !== "json" || !body.data || typeof body.data !== "object") {
    return { content: "", reasoningContent: "" };
  }
  const choice = body.data.choices?.[0];
  return {
    content: typeof choice?.message?.content === "string" ? choice.message.content : "",
    reasoningContent: typeof choice?.message?.reasoning_content === "string" ? choice.message.reasoning_content : ""
  };
}

function getProviderErrorMessage(body, status, apiKey = "") {
  if (body.kind === "json") {
    const data = body.data;
    if (data && typeof data === "object") {
      const error = data.error;
      const message =
        typeof error === "string"
          ? error
          : error && typeof error === "object" && typeof error.message === "string"
            ? error.message
            : typeof data.message === "string"
              ? data.message
              : "";
      if (message.trim()) return sanitizeProviderDiagnostic(\`AI 接口请求失败：\${message.trim()}\`, apiKey);
    }
  }
  if (body.kind === "text") return sanitizeProviderDiagnostic(\`AI 接口请求失败：\${body.text}\`, apiKey);
  return \`AI 接口请求失败（HTTP \${status}）。\`;
}

async function readProviderError(response, signal, apiKey = "") {
  return getProviderErrorMessage(await readProviderResponseBody(response, signal), response.status, apiKey);
}

async function testProviderConnection({
  baseUrl,
  model,
  apiKey,
  signal,
  fetchImpl = fetch,
  timeoutMs = resourceBudgets.upstreamTimeoutMs.aiConnectionTest
}) {
  if (!String(apiKey || "").trim()) throw connectionError("missing_api_key");
  if (!String(model || "").trim()) throw connectionError("missing_model");
  if (!String(baseUrl || "").trim()) throw connectionError("missing_base_url");

  let endpoint;
  try { endpoint = getChatCompletionsUrl(baseUrl); }
  catch (error) {
    throw connectionError(error?.message === INSECURE_BASE_URL_ERROR_CODE ? "insecure_base_url" : "invalid_base_url");
  }

  const controller = new AbortController();
  let timedOut = false;
  const abortFromParent = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromParent();
  else signal?.addEventListener("abort", abortFromParent, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("timeout"));
  }, timeoutMs);

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: \`Bearer \${String(apiKey).trim()}\`,
        "content-type": "application/json"
      },
      body: JSON.stringify(buildConnectionTestRequestBody(model)),
      signal: controller.signal,
      cache: "no-store"
    });
    const body = await readProviderResponseBody(
      response,
      controller.signal,
      resourceBudgets.upstreamResponseBytes.aiConnectionTest
    );
    const responseError = response.ok ? getConnectionTestResponseError(body) : "provider_error";
    if (responseError) {
      throw connectionError(
        responseError,
        responseError === "provider_error" ? getProviderErrorMessage(body, response.status, apiKey) : undefined
      );
    }
    return true;
  } catch (error) {
    if (error?.connectionTestCode) throw error;
    if (timedOut) throw connectionError("timeout");
    if (signal?.aborted) throw connectionError("cancelled");
    if (error?.code === "response_too_large") throw error;
    throw connectionError("network");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abortFromParent);
  }
}

function connectionError(code, diagnostic) {
  return Object.assign(new Error(code), { connectionTestCode: code, diagnostic });
}

module.exports = {
  ProviderResponseLimitError: ResponseBodyLimitExceededError,
  ResponseBodyLimitExceededError,
  getChatCompletionMessage,
  getProviderErrorMessage,
  readProviderError,
  readProviderResponseBody,
  testProviderConnection
};
