export class ResponseBodyLimitExceededError extends Error {
  readonly limitBytes: number;
  readonly code: "response_too_large";
}
export function readResponseBytesBounded(response: Response, limitBytes: number, signal?: AbortSignal): Promise<Uint8Array>;
export function readResponseTextBounded(response: Response, limitBytes: number, signal?: AbortSignal): Promise<string>;
export function readResponseJsonBounded<T = unknown>(response: Response, limitBytes: number, signal?: AbortSignal): Promise<T>;
