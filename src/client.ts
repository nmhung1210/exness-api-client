import type { KeyObject } from 'node:crypto';
import { ExnessApiError } from './errors.js';
import {
  SignedRequestExecutor,
  buildQueryString,
  toIsoDateTime,
  type Transport,
} from './http.js';
import {
  assertIdempotencyKey,
  generateIdempotencyKey,
  parseEd25519PrivateKey,
} from './signing.js';
import { EventsStream, type EventsStreamOptions } from './ws/events-stream.js';
import type { BaseStreamOptions } from './ws/stream-base.js';
import { TicksStream, type TicksStreamOptions } from './ws/ticks-stream.js';
import type {
  AccessPointResponse,
  AccountDetailsResponse,
  AckResponse,
  ClosePositionParams,
  CandleHistoryResponse,
  DealsHistoryResponse,
  GetCandleHistoryParams,
  GetDealsHistoryParams,
  GetOrdersHistoryParams,
  InstrumentConditionResponse,
  InstrumentNameListResponse,
  InstrumentName,
  LimitsResponse,
  ModifyOrderRequest,
  NewPendingOrderRequest,
  OpenPositionRequest,
  OperationStatusResponse,
  OrdersHistoryResponse,
  TradingStateSnapshot,
  UInt64String,
} from './types.js';

/** Constructor options for {@link ExnessClient}. */
export interface ExnessClientOptions {
  /** Public API key identifier (`EXN-API-KEY`), e.g. `exnsk-...`. */
  apiKey: string;
  /**
   * Ed25519 private key used to sign requests. Accepts a Node.js
   * `KeyObject`, a PEM string, or a base64/base64url/hex encoded seed.
   * @see {@link parseEd25519PrivateKey}
   */
  privateKey: KeyObject | string;
  /**
   * Gateway host (from the DNS widget in Exness Key Management) used for
   * Access Point discovery. Required unless `accessPoint` is provided.
   */
  gatewayUrl?: string;
  /**
   * Account Access Point to use for all accounts. When omitted, the client
   * resolves each account's Access Point through the Gateway
   * (see {@link ExnessClient.resolveAccessPoint}).
   */
  accessPoint?: string;
  /** Request timeout in milliseconds. Default: `30000`. */
  timeoutMs?: number;
  /** Custom HTTP transport. Default: global `fetch`. */
  transport?: Transport;
}

/**
 * Client for the Exness Trader API.
 *
 * All REST methods are signed automatically with Ed25519 `EXN-*` headers.
 * Trading mutations return an {@link AckResponse} with an `operation_id`;
 * the final result is delivered through the server events stream (see
 * {@link ExnessClient.events}) or can be polled with
 * {@link ExnessClient.getOperationStatus}.
 *
 * @example
 * ```ts
 * import { ExnessClient } from 'exness-api-client';
 *
 * const client = new ExnessClient({
 *   apiKey: process.env.EXNESS_API_KEY!,
 *   privateKey: process.env.EXNESS_PRIVATE_KEY!, // PEM or base64 seed
 *   gatewayUrl: process.env.EXNESS_GATEWAY_URL, // from the DNS widget
 * });
 *
 * const details = await client.getAccountDetails('123456789');
 * ```
 */
export class ExnessClient {
  private readonly apiKey: string;
  private readonly executor: SignedRequestExecutor;
  private readonly gatewayUrl?: string;
  private readonly fixedAccessPoint?: string;
  private readonly accessPoints = new Map<string, string>();
  private readonly wsDefaults: Pick<BaseStreamOptions, 'apiKey' | 'privateKey'>;

  constructor(options: ExnessClientOptions) {
    if (!options.apiKey) {
      throw new TypeError('ExnessClient requires an apiKey');
    }
    this.apiKey = options.apiKey;
    const privateKey =
      typeof options.privateKey === 'string'
        ? parseEd25519PrivateKey(options.privateKey)
        : options.privateKey;
    this.executor = new SignedRequestExecutor({
      apiKey: options.apiKey,
      privateKey,
      timeoutMs: options.timeoutMs,
      transport: options.transport,
    });
    this.gatewayUrl = normalizeBaseUrl(options.gatewayUrl);
    this.fixedAccessPoint = normalizeBaseUrl(options.accessPoint);
    if (this.gatewayUrl === undefined && this.fixedAccessPoint === undefined) {
      throw new TypeError(
        'ExnessClient requires either gatewayUrl (for Access Point discovery) ' +
          'or accessPoint',
      );
    }
    this.wsDefaults = {
      apiKey: options.apiKey,
      privateKey,
    };
  }

  /* -----------------------------------------------------------------------
   * Host discovery
   * --------------------------------------------------------------------- */

  /**
   * Resolves and caches the Access Point for a trading account through the
   * Gateway discovery endpoint (`GET /v1/trading/access-point`).
   *
   * Discovery is rate limited: resolve once per account and cache the result.
   * This client caches automatically; subsequent calls reuse the cache.
   */
  async resolveAccessPoint(accountId: UInt64String): Promise<string> {
    const cached = this.accessPoints.get(accountId);
    if (cached !== undefined) return cached;
    if (this.gatewayUrl === undefined) {
      throw new ExnessApiError({
        message:
          'Cannot resolve Access Point: no gatewayUrl configured. ' +
          'Pass gatewayUrl or accessPoint to the client.',
      });
    }
    const path = `/v1/trading/access-point?${buildQueryString({ account_id: accountId })}`;
    const response = await this.executor.request<AccessPointResponse>({
      baseUrl: this.gatewayUrl,
      method: 'GET',
      path,
    });
    const accessPoint = normalizeBaseUrl(response.access_point);
    if (accessPoint === undefined) {
      throw new ExnessApiError({
        message: `Access Point discovery returned no access_point for account ${accountId}`,
      });
    }
    this.accessPoints.set(accountId, accessPoint);
    return accessPoint;
  }

  /** Sets the Access Point for an account manually (skipping discovery). */
  setAccessPoint(accountId: UInt64String, accessPoint: string): void {
    const normalized = normalizeBaseUrl(accessPoint);
    if (normalized === undefined) {
      throw new TypeError(`Invalid Access Point URL: ${accessPoint}`);
    }
    this.accessPoints.set(accountId, normalized);
  }

  /** Returns the base URL used for a given account's REST requests. */
  async getBaseUrl(accountId: UInt64String): Promise<string> {
    return (
      this.accessPoints.get(accountId) ??
      this.fixedAccessPoint ??
      this.resolveAccessPoint(accountId)
    );
  }

  /* -----------------------------------------------------------------------
   * Trading
   * --------------------------------------------------------------------- */

  /**
   * Places a pending order (`limit`, `stop`, or `sltp` type) or attaches
   * SL/TP to an existing position with a new SLTP order. Market orders are
   * not accepted; use {@link ExnessClient.openPosition} instead.
   *
   * Returns an ACK; the final result is delivered asynchronously.
   *
   * @param idempotencyKey Optional 5..128 char key (`[A-Za-z0-9._~-]`).
   *        Generated automatically when omitted.
   */
  async placePendingOrder(
    accountId: UInt64String,
    order: NewPendingOrderRequest,
    idempotencyKey?: string,
  ): Promise<AckResponse> {
    return this.mutate<AckResponse>({
      accountId,
      method: 'POST',
      path: `/v1/trading/accounts/${accountId}/orders`,
      body: order,
      idempotencyKey,
    });
  }

  /**
   * Modifies an active pending or SLTP order.
   *
   * Omitted fields are unchanged; `null` for `stop_loss_price` /
   * `take_profit_price` removes the corresponding SL/TP value.
   *
   * Returns an ACK; the final result is delivered asynchronously.
   */
  async modifyOrder(
    accountId: UInt64String,
    orderId: UInt64String,
    modification: ModifyOrderRequest,
    idempotencyKey?: string,
  ): Promise<AckResponse> {
    return this.mutate<AckResponse>({
      accountId,
      method: 'PATCH',
      path: `/v1/trading/accounts/${accountId}/orders/${orderId}`,
      body: modification,
      idempotencyKey,
    });
  }

  /**
   * Cancels a pending or SLTP order.
   *
   * Returns an ACK; the final result is delivered asynchronously.
   */
  async cancelPendingOrder(
    accountId: UInt64String,
    orderId: UInt64String,
    idempotencyKey?: string,
  ): Promise<AckResponse> {
    return this.mutate<AckResponse>({
      accountId,
      method: 'DELETE',
      path: `/v1/trading/accounts/${accountId}/orders/${orderId}`,
      idempotencyKey,
    });
  }

  /**
   * Opens a new position using immediate market execution.
   *
   * Returns an ACK; the final result is delivered asynchronously.
   */
  async openPosition(
    accountId: UInt64String,
    request: OpenPositionRequest,
    idempotencyKey?: string,
  ): Promise<AckResponse> {
    return this.mutate<AckResponse>({
      accountId,
      method: 'POST',
      path: `/v1/trading/accounts/${accountId}/positions`,
      body: request,
      idempotencyKey,
    });
  }

  /**
   * Closes an open position, fully or partially, or closes by an opposite
   * position (`close_by_position_id`).
   *
   * Returns an ACK; the final result is delivered asynchronously.
   */
  async closePosition(
    accountId: UInt64String,
    positionId: UInt64String,
    params?: ClosePositionParams,
    idempotencyKey?: string,
  ): Promise<AckResponse> {
    const query = buildQueryString({
      volume: params?.volume,
      price: params?.price,
      deviation: params?.deviation,
      close_by_position_id: params?.close_by_position_id,
    });
    return this.mutate<AckResponse>({
      accountId,
      method: 'DELETE',
      path: `/v1/trading/accounts/${accountId}/positions/${positionId}${query ? `?${query}` : ''}`,
      idempotencyKey,
    });
  }

  /**
   * Returns the current trading state snapshot: open orders, open positions,
   * and account state.
   */
  async getTradingSnapshot(
    accountId: UInt64String,
  ): Promise<TradingStateSnapshot> {
    return this.get<TradingStateSnapshot>(
      accountId,
      `/v1/trading/accounts/${accountId}/snapshot`,
    );
  }

  /**
   * Returns the current status of an asynchronous trading operation.
   * Operations are retained for 24 hours.
   */
  async getOperationStatus(
    accountId: UInt64String,
    operationId: UInt64String,
  ): Promise<OperationStatusResponse> {
    return this.get<OperationStatusResponse>(
      accountId,
      `/v1/trading/accounts/${accountId}/operations/${operationId}`,
    );
  }

  /* -----------------------------------------------------------------------
   * History
   * --------------------------------------------------------------------- */

  /**
   * Returns historical closed orders (`filled`, `cancelled`, `rejected`).
   *
   * Use `from` (+ optional `to`) or `cursor` for pagination. `cursor` cannot
   * be combined with filters other than `limit`.
   */
  async getOrdersHistory(
    accountId: UInt64String,
    params: GetOrdersHistoryParams,
  ): Promise<OrdersHistoryResponse> {
    const query = buildQueryString({
      from: toIsoDateTime(params.from),
      to: toIsoDateTime(params.to),
      cursor: params.cursor,
      limit: params.limit,
      order_state: params.order_state,
      instrument: params.instrument,
    });
    return this.get<OrdersHistoryResponse>(
      accountId,
      `/v1/history/accounts/${accountId}/orders${query ? `?${query}` : ''}`,
    );
  }

  /**
   * Returns historical deals (trading and balance operations).
   *
   * Use `from` (+ optional `to`) or `cursor` for pagination.
   */
  async getDealsHistory(
    accountId: UInt64String,
    params: GetDealsHistoryParams,
  ): Promise<DealsHistoryResponse> {
    const query = buildQueryString({
      from: toIsoDateTime(params.from),
      to: toIsoDateTime(params.to),
      cursor: params.cursor,
      limit: params.limit,
      deal_type: params.deal_type,
      instrument: params.instrument,
    });
    return this.get<DealsHistoryResponse>(
      accountId,
      `/v1/history/accounts/${accountId}/deals${query ? `?${query}` : ''}`,
    );
  }

  /* -----------------------------------------------------------------------
   * Market data
   * --------------------------------------------------------------------- */

  /**
   * Returns historical candles for an instrument and timeframe.
   *
   * Use either `from` + `count` or `from` + `to`; `from` is required and must
   * be earlier than `to`.
   */
  async getCandleHistory(
    accountId: UInt64String,
    params: GetCandleHistoryParams,
  ): Promise<CandleHistoryResponse> {
    const query = buildQueryString({
      instrument: params.instrument,
      price_type: params.price_type,
      timeframe: params.timeframe,
      from: toIsoDateTime(params.from),
      to: toIsoDateTime(params.to),
      count: params.count,
    });
    return this.get<CandleHistoryResponse>(
      accountId,
      `/v1/market-data/accounts/${accountId}/candles${query ? `?${query}` : ''}`,
    );
  }

  /* -----------------------------------------------------------------------
   * Configuration
   * --------------------------------------------------------------------- */

  /** Returns account information and settings. */
  async getAccountDetails(
    accountId: UInt64String,
  ): Promise<AccountDetailsResponse> {
    return this.get<AccountDetailsResponse>(
      accountId,
      `/v1/configuration/accounts/${accountId}/account`,
    );
  }

  /** Returns the names of instruments available for the account. */
  async getAvailableInstruments(
    accountId: UInt64String,
  ): Promise<InstrumentNameListResponse> {
    return this.get<InstrumentNameListResponse>(
      accountId,
      `/v1/configuration/accounts/${accountId}/instruments`,
    );
  }

  /** Returns trading conditions, sessions, and commission settings. */
  async getInstrumentConditions(
    accountId: UInt64String,
    instrument: InstrumentName,
  ): Promise<InstrumentConditionResponse> {
    return this.get<InstrumentConditionResponse>(
      accountId,
      `/v1/configuration/accounts/${accountId}/instruments/${encodeURIComponent(instrument)}/conditions`,
    );
  }

  /** Returns the effective REST and WebSocket limits for the account. */
  async getLimits(accountId: UInt64String): Promise<LimitsResponse> {
    return this.get<LimitsResponse>(
      accountId,
      `/v1/configuration/accounts/${accountId}/limits`,
    );
  }

  /* -----------------------------------------------------------------------
   * Streams
   * --------------------------------------------------------------------- */

  /**
   * Opens the server events stream for an account: trading transaction
   * events, periodic account state, instrument updates, and HMR periods.
   *
   * The Access Point for the account is resolved automatically when the
   * client was constructed with a `gatewayUrl`.
   */
  async events(
    accountId: UInt64String,
    options?: Omit<EventsStreamOptions, 'apiKey' | 'privateKey' | 'host' | 'accountId'>,
  ): Promise<EventsStream> {
    const host = await this.getBaseUrl(accountId);
    return new EventsStream({
      ...this.wsDefaults,
      ...options,
      host,
      accountId,
    });
  }

  /**
   * Opens the ticks stream for an account: realtime bid/ask prices for
   * subscribed instruments.
   */
  async ticks(
    accountId: UInt64String,
    options?: Omit<TicksStreamOptions, 'apiKey' | 'privateKey' | 'host' | 'accountId'>,
  ): Promise<TicksStream> {
    const host = await this.getBaseUrl(accountId);
    return new TicksStream({
      ...this.wsDefaults,
      ...options,
      host,
      accountId,
    });
  }

  /* -----------------------------------------------------------------------
   * Internals
   * --------------------------------------------------------------------- */

  private async get<T>(accountId: UInt64String, path: string): Promise<T> {
    const baseUrl = await this.getBaseUrl(accountId);
    return this.executor.request<T>({ baseUrl, method: 'GET', path });
  }

  private async mutate<T>(args: {
    accountId: UInt64String;
    method: 'POST' | 'PATCH' | 'DELETE';
    path: string;
    body?: unknown;
    idempotencyKey?: string;
  }): Promise<T> {
    const key = args.idempotencyKey ?? generateIdempotencyKey();
    assertIdempotencyKey(key);
    const baseUrl = await this.getBaseUrl(args.accountId);
    return this.executor.request<T>({
      baseUrl,
      method: args.method,
      path: args.path,
      body: args.body,
      idempotencyKey: key,
    });
  }
}

function normalizeBaseUrl(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  const withScheme = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  return withScheme.replace(/\/+$/, '') || undefined;
}
