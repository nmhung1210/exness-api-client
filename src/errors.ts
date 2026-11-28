import type { PublicApiErrorCode, WsErrorResponse } from './types.js';

/**
 * Error thrown when the Exness API returns a non-2xx REST response,
 * or when a response body cannot be parsed.
 */
export class ExnessApiError extends Error {
  /** HTTP status code of the response (`0` when the request never completed). */
  readonly httpStatus: number;
  /** Stable public business error code, when the API returned one. */
  readonly code?: PublicApiErrorCode;
  /** Stable public error message, when the API returned one. */
  readonly errorMessage?: string;
  /** Raw response body text. */
  readonly body?: string;
  /** Suggested retry delay in milliseconds for `429` responses. */
  readonly retryAfterMs?: number;
  /** Path (with query string) of the request that failed. */
  readonly path?: string;

  constructor(init: {
    message: string;
    httpStatus?: number;
    code?: PublicApiErrorCode;
    errorMessage?: string;
    body?: string;
    retryAfterMs?: number;
    path?: string;
  }) {
    super(
      init.errorMessage
        ? `${init.message} (code ${init.code ?? 'unknown'}: ${init.errorMessage})`
        : init.message,
    );
    this.name = 'ExnessApiError';
    this.httpStatus = init.httpStatus ?? 0;
    this.code = init.code;
    this.errorMessage = init.errorMessage;
    this.body = init.body;
    this.retryAfterMs = init.retryAfterMs;
    this.path = init.path;
  }
}

/** Error thrown when a WebSocket stream fails. */
export class ExnessWsError extends Error {
  /** Underlying cause, when available. */
  override readonly cause?: Error;

  constructor(message: string, cause?: Error) {
    super(message);
    this.name = 'ExnessWsError';
    this.cause = cause;
  }
}

/**
 * Normalizes a parsed WebSocket error body (`{ id, code, error_message }`)
 * into an {@link ExnessApiError}-compatible shape.
 */
export function wsErrorResponseToError(res: WsErrorResponse): ExnessApiError {
  return new ExnessApiError({
    message: `WebSocket request rejected: ${res.error_message}`,
    code: res.code,
    errorMessage: res.error_message,
  });
}

/** Returns `true` when the error is an {@link ExnessApiError}. */
export function isExnessApiError(value: unknown): value is ExnessApiError {
  return value instanceof ExnessApiError;
}
