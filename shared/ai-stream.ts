import resourceBudgets from "./resource-budgets.json";

export { resourceBudgets };

export type AIStreamErrorCode =
  | "provider_error"
  | "stream_incomplete"
  | "cancelled"
  | "stream_idle_timeout"
  | "stream_deadline_exceeded"
  | "stream_event_too_large"
  | "stream_buffer_too_large"
  | "stream_output_too_large"
  | "stream_reasoning_too_large";

export type AIStreamLimits = {
  singleEventBytes: number;
  bufferBytes: number;
  outputBytes: number;
  reasoningBytes: number;
  idleTimeoutMs: number;
  totalDeadlineMs: number;
};

export type AIStreamCallbacks = {
  onDelta?: (delta: string, accumulated: string) => void | Promise<void>;
  onReasoningDelta?: (delta: string, accumulated: string) => void | Promise<void>;
};

export type AIStreamOptions = {
  signal?: AbortSignal;
  deadlineAt?: number;
  limits?: Partial<AIStreamLimits>;
};

export type AIStreamResult = {
  content: string;
  reasoningContent: string;
  doneReceived: boolean;
};

const AI_STREAM_ERROR_CODES = new Set<string>([
  "provider_error",
  "stream_incomplete",
  "cancelled",
  "stream_idle_timeout",
  "stream_deadline_exceeded",
  "stream_event_too_large",
  "stream_buffer_too_large",
  "stream_output_too_large",
  "stream_reasoning_too_large"
]);

export class AIStreamError extends Error {
  readonly code: AIStreamErrorCode;
  constructor(code: AIStreamErrorCode) {
    super(`AI stream failed: ${code}`);
    this.name = "AIStreamError";
    this.code = code;
  }
}

export function createAIStreamDeadline(
  parentSignal?: AbortSignal,
  timeoutMs = resourceBudgets.aiStream.totalDeadlineMs
): { signal: AbortSignal; deadlineAt: number; dispose: () => void } {
  const controller = new AbortController();
  const deadlineAt = Date.now() + timeoutMs;
  const abortFromParent = () => {
    if (controller.signal.aborted) return;
    controller.abort(toAIStreamError(parentSignal?.reason, "cancelled"));
  };
  if (parentSignal?.aborted) abortFromParent();
  else parentSignal?.addEventListener("abort", abortFromParent, { once: true });

  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      controller.abort(new AIStreamError("stream_deadline_exceeded"));
    }
  }, timeoutMs);

  return {
    signal: controller.signal,
    deadlineAt,
    dispose() {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", abortFromParent);
    }
  };
}

export async function consumeOpenAICompatibleSSE(
  response: Response,
  callbacks: AIStreamCallbacks = {},
  options: AIStreamOptions = {}
): Promise<AIStreamResult> {
  if (!response.body) {
    throw new Error("AI provider did not return a readable stream.");
  }

  const limits: AIStreamLimits = { ...resourceBudgets.aiStream, ...(options.limits ?? {}) };
  const deadlineAt = options.deadlineAt ?? Date.now() + limits.totalDeadlineMs;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let bufferBytes = 0;
  let output = "";
  let reasoning = "";
  let outputBytes = 0;
  let reasoningBytes = 0;
  let completed = false;
  let stopped = false;

  const assertActive = () => {
    if (options.signal?.aborted) throw toAIStreamError(options.signal.reason, "cancelled");
  };

  const emitEvent = async (event: string): Promise<boolean> => {
    assertActive();
    if (encoder.encode(event).byteLength > limits.singleEventBytes) {
      throw new AIStreamError("stream_event_too_large");
    }

    const dataLines: string[] = [];
    let eventType = "";
    for (const line of event.split(/\r?\n/)) {
      if (line.startsWith("event:")) eventType = line.slice(6).trim();
      if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    // Provider-controlled diagnostics/codes must never become local error codes.
    if (eventType === "error") throw new AIStreamError("provider_error");
    if (dataLines.length === 0) return false;
    const payload = dataLines.join("\n").trim();
    if (!payload) return false;
    if (payload === "[DONE]") return true;

    let data: {
      error?: unknown;
      choices?: Array<{
        finish_reason?: string | null;
        delta?: { content?: unknown; reasoning_content?: unknown };
      }>;
    };
    try {
      data = JSON.parse(payload);
    } catch {
      throw new AIStreamError("stream_incomplete");
    }

    const choice = data?.choices?.[0];
    if (data?.error != null || choice?.finish_reason === "error") {
      throw new AIStreamError("provider_error");
    }
    // Translation supports text completion only. Truncation, filtering, tool
    // calls and unknown terminal reasons cannot authorize a translation commit.
    if (choice?.finish_reason != null) {
      if (choice.finish_reason !== "stop") throw new AIStreamError("stream_incomplete");
      stopped = true;
    }

    const reasoningDelta = data?.choices?.[0]?.delta?.reasoning_content;
    if (typeof reasoningDelta === "string" && reasoningDelta) {
      reasoningBytes += encoder.encode(reasoningDelta).byteLength;
      if (reasoningBytes > limits.reasoningBytes) {
        throw new AIStreamError("stream_reasoning_too_large");
      }
      reasoning += reasoningDelta;
      await callbacks.onReasoningDelta?.(reasoningDelta, reasoning);
      assertActive();
    }

    const outputDelta = data?.choices?.[0]?.delta?.content;
    if (typeof outputDelta === "string" && outputDelta) {
      outputBytes += encoder.encode(outputDelta).byteLength;
      if (outputBytes > limits.outputBytes) {
        throw new AIStreamError("stream_output_too_large");
      }
      output += outputDelta;
      await callbacks.onDelta?.(outputDelta, output);
      assertActive();
    }
    return false;
  };

  const consumeBuffer = async (flushTail = false): Promise<boolean> => {
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = flushTail ? "" : (events.pop() ?? "");
    if (flushTail && events.length === 1 && events[0] === "") return false;
    bufferBytes = encoder.encode(buffer).byteLength;
    for (const event of events) {
      if (await emitEvent(event)) return true;
    }
    return false;
  };

  try {
    while (!completed) {
      const { done, value } = await readWithBudgets(
        reader,
        options.signal,
        limits.idleTimeoutMs,
        deadlineAt
      );

      if (done) {
        buffer += decoder.decode();
        bufferBytes = encoder.encode(buffer).byteLength;
        if (bufferBytes > limits.bufferBytes) {
          throw new AIStreamError("stream_buffer_too_large");
        }
        completed = await consumeBuffer(true);
        break;
      }

      if (bufferBytes + value.byteLength > limits.bufferBytes) {
        throw new AIStreamError("stream_buffer_too_large");
      }
      buffer += decoder.decode(value, { stream: true });
      completed = await consumeBuffer(false);
    }

    assertActive();
    // DONE is sufficient for legacy compatible streams. A clean EOF is only
    // sufficient after stop; keep reading after stop to catch later errors.
    if (!completed && !stopped) throw new AIStreamError("stream_incomplete");
    if (completed) {
      await safeCancel(reader, "SSE [DONE] received.");
    }
    assertActive();
    return { content: output, reasoningContent: reasoning, doneReceived: completed };
  } catch (error) {
    await safeCancel(reader, error);
    throw error;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Cancellation already released the transport resources.
    }
  }
}

export function assertAICompletionBudgets(
  content: unknown,
  reasoningContent: unknown,
  limits: Pick<AIStreamLimits, "outputBytes" | "reasoningBytes"> = resourceBudgets.aiStream
): void {
  const encoder = new TextEncoder();
  if (encoder.encode(String(content ?? "")).byteLength > limits.outputBytes) {
    throw new AIStreamError("stream_output_too_large");
  }
  if (encoder.encode(String(reasoningContent ?? "")).byteLength > limits.reasoningBytes) {
    throw new AIStreamError("stream_reasoning_too_large");
  }
}

function readWithBudgets(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal | undefined,
  idleTimeoutMs: number,
  deadlineAt: number
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal?.aborted) return Promise.reject(toAIStreamError(signal.reason, "cancelled"));
  const remainingMs = deadlineAt - Date.now();
  if (remainingMs <= 0) return Promise.reject(new AIStreamError("stream_deadline_exceeded"));
  const waitMs = Math.max(1, Math.min(idleTimeoutMs, remainingMs));
  const timeoutCode: AIStreamErrorCode = remainingMs <= idleTimeoutMs
    ? "stream_deadline_exceeded"
    : "stream_idle_timeout";

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (operation: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      operation();
    };
    const onAbort = () => finish(() => reject(toAIStreamError(signal?.reason, "cancelled")));
    const timer = setTimeout(() => finish(() => reject(new AIStreamError(timeoutCode))), waitMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    void reader.read().then(
      (result) => finish(() => resolve(result)),
      (error) => finish(() => reject(signal?.aborted ? toAIStreamError(signal.reason, "cancelled") : error))
    );
  });
}

async function safeCancel(reader: ReadableStreamDefaultReader<Uint8Array>, reason: unknown): Promise<void> {
  try {
    await reader.cancel(reason);
  } catch {
    // Preserve the budget/cancellation classification that initiated cleanup.
  }
}

function toAIStreamError(error: unknown, fallbackCode: AIStreamErrorCode): AIStreamError {
  if (error instanceof AIStreamError) return error;
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string" &&
    AI_STREAM_ERROR_CODES.has((error as { code: string }).code)
  ) {
    return new AIStreamError((error as { code: AIStreamErrorCode }).code);
  }
  return new AIStreamError(fallbackCode);
}
