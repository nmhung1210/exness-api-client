import type { KeyObject } from 'node:crypto';
import { ExnessApiError } from './errors.js';
import { buildSignedHeaders, computeBodyHash } from './signing.js';
import type { HttpMethod, PublicApiErrorCode } from './types.js';

/**
 * Pluggable HTTP transport. Defaults to the global `fetch` (available in
 * Node.js 18+). Tests and custom networking stacks can inject their own.
 */
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

/** Query parameter value. `undefined` and `null` entries are skipped. */
export type QueryValue = string | number | boolean | undefined | null;

/** Builds a query string in insertion order, encoding each name and value once. */
export function buildQueryString(
  params: Record<string, QueryValue>,
): string {
  const parts: string[] = [];
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`);
  }
  return parts.join('&');
}

/** Joins a base URL and an absolute path without duplicating slashes. */
export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Normalizes a `Date` or date-time string parameter to an ISO string. */
export function toIsoDateTime(value: string | Date | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value instanceof Date ? value.toISOString() : value;
}

/** Options accepted by {@link SignedRequestExecutor}. */
export interface SignedRequestExecutorOptions {
  /** Public API key identifier (`EXN-API-KEY`). */
  apiKey: string;
  /** Parsed Ed25519 private key. */
  privateKey: KeyObject;
  /** Request timeout in milliseconds. Default: `30000`. */
  timeoutMs?: number;
  /** Custom transport. Default: global `fetch`. */
  transport?: Transport;
}

/** Low-level executor that signs and sends a single REST request. */
export class SignedRequestExecutor {
  private readonly apiKey: string;
  private readonly privateKey: KeyObject;
  private readonly timeoutMs: number;
  private readonly transport: Transport;

  constructor(options: SignedRequestExecutorOptions) {
    this.apiKey = options.apiKey;
    this.privateKey = options.privateKey;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.transport = options.transport ?? globalFetch;
  }

  /**
   * Sends a signed request and returns the parsed JSON response body.
   *
   * The `path` must already contain the exact query string; it is signed
   * and transmitted unchanged.
   *
   * @throws {@link ExnessApiError} on non-2xx responses and transport failures.
   */
  async request<T>(args: {
    baseUrl: string;
    method: HttpMethod;
    /** Absolute path including query string. */
    path: string;
    body?: unknown;
    /** Required non-empty key for mutating requests; empty for GET. */
    idempotencyKey?: string;
  }): Promise<T> {
    const method = args.method.toUpperCase();
    const bodyStr =
      args.body === undefined ? undefined : JSON.stringify(args.body);
    const bodyHash = computeBodyHash(bodyStr);
    const headers = buildSignedHeaders({
      privateKey: this.privateKey,
      apiKey: this.apiKey,
      idempotencyKey: args.idempotencyKey ?? '',
      method,
      path: args.path,
      bodyHash,
    });
    if (bodyStr !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const url = joinUrl(args.baseUrl, args.path);
    let response: Response;
    try {
      response = await this.transport(url, {
        method,
        headers,
        body: bodyStr,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      if (cause instanceof ExnessApiError) throw cause;
      throw new ExnessApiError({
        message: `Request to ${args.path} failed: ${errorMessage(cause)}`,
        path: args.path,
      });
    }

    return parseResponse<T>(response, args.path);
  }
}

async function parseResponse<T>(response: Response, path: string): Promise<T> {
  const text = await response.text();
  let parsed: unknown;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }

  if (!response.ok) {
    const retryAfter = response.headers.get('retry-after');
    const retryAfterMs =
      response.status === 429 && retryAfter !== null
        ? Math.round(Number(retryAfter) * 1000)
        : undefined;
    const errorBody =
      parsed !== undefined && isRecord(parsed) ? parsed : undefined;
    throw new ExnessApiError({
      message: `Exness API request failed with HTTP ${response.status}`,
      httpStatus: response.status,
      code: readNumber(errorBody, 'code') as PublicApiErrorCode | undefined,
      errorMessage: readString(errorBody, 'error_message'),
      body: text.length > 0 ? text : undefined,
      retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : undefined,
      path,
    });
  }

  return parsed as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readNumber(
  record: Record<string, unknown> | undefined,
  key: string,
): number | undefined {
  const value = record?.[key];
  return typeof value === 'number' ? value : undefined;
}

function readString(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = record?.[key];
  return typeof value === 'string' ? value : undefined;
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error) {
    const name = 'name' in cause && cause.name ? cause.name : 'Error';
    return cause.message ? `${name}: ${cause.message}` : name;
  }
  return String(cause);
}

function globalFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, init);
}
