class ResponseBodyLimitExceededError extends Error {
  constructor(limitBytes) {
    super("Response body exceeded the " + limitBytes + "-byte limit.");
    this.name = "ResponseBodyLimitExceededError";
    this.limitBytes = limitBytes;
    this.code = "response_too_large";
  }
}
function contentLengthHeaderExceedsLimit(headers, limitBytes) {
  const rawLength = headers.get("content-length")?.trim();
  if (!rawLength || !/^\d+$/.test(rawLength)) return false;
  const normalized = rawLength.replace(/^0+(?=\d)/, "");
  const limit = String(limitBytes);
  return normalized.length > limit.length || (normalized.length === limit.length && normalized > limit);
}
async function readResponseBytesBounded(response, limitBytes, signal) {
  if (contentLengthHeaderExceedsLimit(response.headers, limitBytes)) {
    const error = new ResponseBodyLimitExceededError(limitBytes);
    await cancelResponseBody(response, error);
    throw error;
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks = [];
  let bytesRead = 0;
  try {
    while (true) {
      const { done, value } = await readWithSignal(reader, signal);
      if (done) break;
      bytesRead += value.byteLength;
      if (bytesRead > limitBytes) {
        const error = new ResponseBodyLimitExceededError(limitBytes);
        await safeCancel(reader, error);
        throw error;
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {
      // Cancellation may still be settling; the body has already been closed.
    }
  }
  const bytes = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
async function readResponseTextBounded(response, limitBytes, signal) {
  return new TextDecoder().decode(await readResponseBytesBounded(response, limitBytes, signal));
}
async function readResponseJsonBounded(response, limitBytes, signal) {
  return JSON.parse(await readResponseTextBounded(response, limitBytes, signal));
}
async function cancelResponseBody(response, reason) {
  if (!response.body || response.body.locked) return;
  try { await response.body.cancel(reason); } catch {
    // Preserve the resource-control error that initiated cancellation.
  }
}
async function safeCancel(reader, reason) {
  try { await reader.cancel(reason); } catch {
    // Preserve the resource-control error that initiated cancellation.
  }
}
function readWithSignal(reader, signal) {
  if (!signal) return reader.read();
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (operation) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      operation();
    };
    const onAbort = () => {
      const reason = abortReason(signal);
      void reader.cancel(reason).catch(() => {});
      finish(() => reject(reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void reader.read().then(
      (result) => finish(() => resolve(result)),
      (error) => finish(() => reject(error))
    );
  });
}
function abortReason(signal) {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException("The response read was aborted.", "AbortError");
}
module.exports = {
  ResponseBodyLimitExceededError,
  readResponseBytesBounded,
  readResponseJsonBounded,
  readResponseTextBounded
};
