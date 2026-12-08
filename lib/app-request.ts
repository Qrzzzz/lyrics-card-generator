import { ResponseBodyLimitExceededError } from "@/shared/bounded-response";
import type { createT, MessageKey } from "@/lib/i18n";
import { ClientRequestCancelledError, UpstreamTimeoutError } from "@/lib/upstream-control";

export {
  ResponseBodyLimitExceededError,
  readResponseBytesBounded,
  readResponseJsonBounded,
  readResponseTextBounded
} from "@/shared/bounded-response";

export type LimitedJsonResult =
  | { ok: true; value: unknown; bytesRead: number }
  | { ok: false; reason: "too_large" | "invalid_json" | "cancelled"; bytesRead: number };

/**
 * Applies the encoded-byte budget while the transport is being consumed. The
 * JSON parser is invoked only after the bounded stream has completed, so a
 * missing or dishonest Content-Length cannot force unbounded materialization.
 */
export async function readLimitedJson(request: Request, limitBytes: number): Promise<LimitedJsonResult> {
  if (contentLengthExceedsLimit(request, limitBytes)) {
    cancelRequestBody(request, new RequestBodyLimitExceededError(limitBytes));
    return { ok: false, reason: "too_large", bytesRead: 0 };
  }

  const limited = limitRequestBody(request, limitBytes);
  try {
    const value: unknown = await limited.request.json();
    return { ok: true, value, bytesRead: limited.bytesRead };
  } catch {
    if (limited.exceeded) {
      return { ok: false, reason: "too_large", bytesRead: limited.bytesRead };
    }
    return {
      ok: false,
      reason: request.signal.aborted ? "cancelled" : "invalid_json",
      bytesRead: limited.bytesRead
    };
  }
}

export class RequestBodyLimitExceededError extends Error {
  constructor(readonly limitBytes: number) {
    super(`Request body exceeded the ${limitBytes}-byte limit.`);
    this.name = "RequestBodyLimitExceededError";
  }
}

export type LimitedRequestBody = {
  request: Request;
  readonly bytesRead: number;
  readonly exceeded: boolean;
};

type StreamingRequestInit = RequestInit & { duplex: "half" };

export function contentLengthExceedsLimit(request: Request, limitBytes: number) {
  return contentLengthHeaderExceedsLimit(request.headers, limitBytes);
}

export function contentLengthHeaderExceedsLimit(headers: Headers, limitBytes: number) {
  assertByteLimit(limitBytes);
  // Compare normalized decimal strings so a hostile Content-Length cannot
  // overflow Number before the early-rejection decision is made.
  const rawLength = headers.get("content-length")?.trim();
  if (!rawLength || !/^\d+$/.test(rawLength)) {
    return false;
  }

  const normalizedLength = rawLength.replace(/^0+(?=\d)/, "");
  const normalizedLimit = String(limitBytes);
  return normalizedLength.length > normalizedLimit.length ||
    (normalizedLength.length === normalizedLimit.length && normalizedLength > normalizedLimit);
}

export function cancelRequestBody(request: Request, reason: unknown) {
  if (!request.body || request.body.locked) {
    return;
  }

  try {
    void request.body.cancel(reason).catch(() => {});
  } catch {
    // The response still needs to be stable if the upstream transport has
    // already closed or rejects cancellation.
  }
}

export function limitRequestBody(request: Request, limitBytes: number): LimitedRequestBody {
  assertByteLimit(limitBytes);
  if (!request.body) {
    return {
      request,
      bytesRead: 0,
      exceeded: false
    };
  }

  const reader = request.body.getReader();
  let bytesRead = 0;
  let exceeded = false;
  let released = false;

  function releaseReader() {
    if (!released) {
      reader.releaseLock();
      released = true;
    }
  }

  function cancelUpstream(reason: unknown) {
    if (released) {
      return;
    }
    try {
      const cancellation = reader.cancel(reason);
      releaseReader();
      void cancellation.catch(() => {});
    } catch {
      releaseReader();
    }
  }

  // Enforce the limit while the multipart parser pulls data; Content-Length is
  // only an optimization because clients may omit or falsify it.
  const limitedBody = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          releaseReader();
          controller.close();
          return;
        }

        bytesRead += value.byteLength;
        if (bytesRead > limitBytes) {
          exceeded = true;
          const error = new RequestBodyLimitExceededError(limitBytes);
          cancelUpstream(error);
          controller.error(error);
          return;
        }

        controller.enqueue(value);
      } catch (error) {
        releaseReader();
        controller.error(error);
      }
    },
    cancel(reason) {
      cancelUpstream(reason);
    }
  }, { highWaterMark: 0 });

  const init: StreamingRequestInit = {
    method: request.method,
    headers: request.headers,
    body: limitedBody,
    signal: request.signal,
    duplex: "half"
  };
  const limitedRequest = new Request(request.url, init);

  return {
    request: limitedRequest,
    get bytesRead() {
      return bytesRead;
    },
    get exceeded() {
      return exceeded;
    }
  };
}

function assertByteLimit(limitBytes: number) {
  if (!Number.isSafeInteger(limitBytes) || limitBytes < 0) {
    throw new RangeError("Request body limit must be a non-negative safe integer.");
  }
}

export type AppApiErrorCode =
  | "app_origin_configuration_error"
  | "cross_origin_request"
  | "missing_app_request_marker"
  | "unsupported_media_type"
  | "invalid_json"
  | "invalid_request"
  | "request_body_too_large"
  | "client_cancelled"
  | "upstream_timeout"
  | "upstream_response_too_large"
  | "song_search_failed"
  | "song_resolve_failed"
  | "lyrics_fetch_failed"
  | "song_parse_failed"
  | "local_audio_invalid_multipart"
  | "local_audio_missing_file"
  | "local_audio_unsupported_type"
  | "local_audio_too_large"
  | "local_audio_metadata_too_large"
  | "local_audio_parse_failed";

const defaultErrors: Record<AppApiErrorCode, string> = {
  app_origin_configuration_error: "The app origin policy is not configured correctly.",
  cross_origin_request: "Cross-origin requests are not allowed.",
  missing_app_request_marker: "This request did not come from the app.",
  unsupported_media_type: "This request uses an unsupported media type.",
  invalid_json: "Invalid JSON body.",
  invalid_request: "Invalid request.",
  request_body_too_large: "The request body is too large.",
  client_cancelled: "The request was cancelled by the client.",
  upstream_timeout: "The upstream service timed out.",
  upstream_response_too_large: "The upstream service returned too much data.",
  song_search_failed: "Unable to search songs.",
  song_resolve_failed: "Unable to resolve this song.",
  lyrics_fetch_failed: "Could not fetch lyrics automatically.",
  song_parse_failed: "Could not parse this link automatically. You can still enter the title, artist, and cover manually.",
  local_audio_invalid_multipart: "Invalid multipart form-data request.",
  local_audio_missing_file: "No audio file was provided.",
  local_audio_unsupported_type: "Only MP3, FLAC, and M4A files are supported.",
  local_audio_too_large: "The audio file is larger than the 100 MB limit.",
  local_audio_metadata_too_large: "The embedded audio metadata exceeds the supported limit.",
  local_audio_parse_failed: "Unable to parse this audio file."
};

const localizedKeys: Record<AppApiErrorCode, MessageKey> = {
  app_origin_configuration_error: "requestRejected",
  cross_origin_request: "requestRejected",
  missing_app_request_marker: "requestRejected",
  unsupported_media_type: "requestFormatUnsupported",
  invalid_json: "requestInvalid",
  invalid_request: "requestInvalid",
  request_body_too_large: "requestTooLarge",
  client_cancelled: "requestCancelled",
  upstream_timeout: "upstreamTimeout",
  upstream_response_too_large: "upstreamResponseTooLarge",
  song_search_failed: "songSearchFailed",
  song_resolve_failed: "songSearchResolveFailed",
  lyrics_fetch_failed: "lyricsFetchFailed",
  song_parse_failed: "parseError",
  local_audio_invalid_multipart: "requestInvalid",
  local_audio_missing_file: "localAudioNoFile",
  local_audio_unsupported_type: "localAudioUnsupportedType",
  local_audio_too_large: "localAudioTooLarge",
  local_audio_metadata_too_large: "localAudioMetadataTooLarge",
  local_audio_parse_failed: "localAudioFailed"
};

export function appApiErrorResponse(
  code: AppApiErrorCode,
  status: number,
  extra: Record<string, unknown> = {}
) {
  return Response.json({ ...extra, ok: false, error: defaultErrors[code], code }, { status });
}

export function getLocalizedAppApiError(
  code: AppApiErrorCode | undefined,
  t: ReturnType<typeof createT>,
  fallback: string
) {
  return code ? t(localizedKeys[code]) : fallback;
}

export function appLimitedJsonErrorResponse(reason: Exclude<LimitedJsonResult, { ok: true }>["reason"]) {
  if (reason === "too_large") return appApiErrorResponse("request_body_too_large", 413);
  if (reason === "cancelled") return appApiErrorResponse("client_cancelled", 499);
  return appApiErrorResponse("invalid_json", 400);
}

export function appUpstreamErrorResponse(error: unknown, fallbackCode: AppApiErrorCode) {
  if (error instanceof ClientRequestCancelledError) {
    return appApiErrorResponse("client_cancelled", 499);
  }
  if (error instanceof UpstreamTimeoutError) {
    return appApiErrorResponse("upstream_timeout", 504);
  }
  if (error instanceof ResponseBodyLimitExceededError) {
    return appApiErrorResponse("upstream_response_too_large", 502);
  }
  return appApiErrorResponse(fallbackCode, 502);
}

export const APP_REQUEST_HEADER_NAME = "x-lyrics-card-request";
export const APP_REQUEST_HEADER_VALUE = "1";
export const APP_CANONICAL_ORIGIN_ENV = "LYRICS_CARD_APP_ORIGIN";
export const APP_TRUST_PROXY_ENV = "LYRICS_CARD_TRUST_PROXY";

export type AppMutationMediaType = "application/json" | "multipart/form-data";
export type AppMutationRejectionCode =
  | "app_origin_configuration_error"
  | "cross_origin_request"
  | "missing_app_request_marker"
  | "unsupported_media_type";

export type AppMutationRejection = {
  ok: false;
  code: AppMutationRejectionCode;
  status: 403 | 415 | 503;
};

type AppOriginPolicy =
  | { ok: true; canonicalOrigin: string; requestMatchesDeployment: boolean }
  | { ok: false };

export function createAppRequestHeaders(initial?: HeadersInit) {
  const headers = new Headers(initial);
  headers.set(APP_REQUEST_HEADER_NAME, APP_REQUEST_HEADER_VALUE);
  return headers;
}

/**
 * Applies the local app's CSRF-style mutation gate: exact external origin,
 * explicit renderer marker, and an exact media type must all agree. This is a
 * request provenance check, not a substitute for validating the body schema.
 */
export function validateAppMutationRequest(
  request: Request,
  expectedMediaType: AppMutationMediaType
): AppMutationRejection | null {
  const originPolicy = getAppOriginPolicy(request);
  if (!originPolicy.ok) {
    return { ok: false, code: "app_origin_configuration_error", status: 503 };
  }

  if (
    !originPolicy.requestMatchesDeployment
    || !hasAllowedRequestOrigin(request, originPolicy.canonicalOrigin)
  ) {
    return { ok: false, code: "cross_origin_request", status: 403 };
  }

  if (request.headers.get(APP_REQUEST_HEADER_NAME) !== APP_REQUEST_HEADER_VALUE) {
    return { ok: false, code: "missing_app_request_marker", status: 403 };
  }

  const mediaType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== expectedMediaType) {
    return { ok: false, code: "unsupported_media_type", status: 415 };
  }

  return null;
}

export function appMutationRejectionResponse(rejection: AppMutationRejection) {
  return appApiErrorResponse(rejection.code, rejection.status);
}

function hasAllowedRequestOrigin(request: Request, canonicalOrigin: string) {
  if (request.headers.get("sec-fetch-site")?.trim().toLowerCase() === "cross-site") {
    return false;
  }

  const origin = request.headers.get("origin");
  return origin !== null && parseCanonicalOrigin(origin) === canonicalOrigin;
}

function getAppOriginPolicy(request: Request): AppOriginPolicy {
  const configuredOriginValue = process.env[APP_CANONICAL_ORIGIN_ENV];
  const trustProxyValue = process.env[APP_TRUST_PROXY_ENV] ?? "0";
  if (trustProxyValue !== "0" && trustProxyValue !== "1") {
    return { ok: false };
  }

  if (!configuredOriginValue) {
    return { ok: false };
  }

  const canonicalOrigin = parseCanonicalOrigin(configuredOriginValue);
  if (!canonicalOrigin) {
    return { ok: false };
  }

  const requestMatchesDeployment = trustProxyValue !== "1"
    || getTrustedForwardedOrigin(request) === canonicalOrigin;
  return { ok: true, canonicalOrigin, requestMatchesDeployment };
}

function getTrustedForwardedOrigin(request: Request) {
  const forwardedHost = readSingleForwardedValue(request.headers.get("x-forwarded-host"));
  const forwardedProto = readSingleForwardedValue(request.headers.get("x-forwarded-proto"));
  if (!forwardedHost || (forwardedProto !== "http" && forwardedProto !== "https")) {
    return null;
  }

  try {
    const url = new URL(`${forwardedProto}://${forwardedHost}`);
    if (
      url.protocol !== `${forwardedProto}:`
      || url.host !== forwardedHost
      || url.username
      || url.password
      || url.pathname !== "/"
      || url.search
      || url.hash
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function readSingleForwardedValue(value: string | null) {
  if (!value || value !== value.trim() || value.includes(",")) {
    return null;
  }
  return value;
}

function parseCanonicalOrigin(value: string) {
  if (!value || value !== value.trim()) {
    return null;
  }

  try {
    const url = new URL(value);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:")
      || url.username
      || url.password
      || value !== url.origin
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}
