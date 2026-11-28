/**
 * TypeScript model definitions for the Exness Trader API.
 *
 * Generated from the public OpenAPI specification
 * (`https://www.exness-api.com/openapi/trading.public.yaml`, version 1.0.2).
 *
 * Conventions:
 * - Monetary values, volumes, and trading prices are decimal **strings**
 *   to avoid precision loss.
 * - Market data prices (candle OHLC, tick bid/ask) are JSON numbers.
 * - Identifiers such as `account_id`, `order_id`, `position_id` are unsigned
 *   64-bit integers serialized as decimal strings.
 * - All date-time values are ISO 8601 strings in UTC.
 */

/* ---------------------------------------------------------------------------
 * Primitive value types
 * ------------------------------------------------------------------------- */

/** Unsigned 64-bit integer serialized as a decimal string, e.g. `"152706877"`. */
export type UInt64String = string;

/** Decimal numeric value serialized as a string, e.g. `"1.08340"`. */
export type DecimalString = string;

/** Instrument symbolic identifier, e.g. `"EURUSD"`. */
export type InstrumentName = string;

/** Positive decimal string (zero not allowed), e.g. `"0.01"`. */
export type PositiveDecimalString = string;

/** Close volume decimal string; zero allowed only for close-by requests. */
export type ClosePositionVolumeString = string;

/** Trading volume decimal string validated against instrument conditions. */
export type InstrumentVolumeString = PositiveDecimalString;

/** Price decimal string validated against instrument `point_digits`. */
export type InstrumentPriceString = PositiveDecimalString;

/* ---------------------------------------------------------------------------
 * Reference enums
 * ------------------------------------------------------------------------- */

export type TradeMode = 'enabled' | 'trading_disabled';

export type AccountTradingStatus = 'active' | 'close_only';

export type ExecutionMode = 'undefined' | 'instant' | 'market';

export type CalculationMode =
  | 'undefined'
  | 'forex'
  | 'forex_no_leverage'
  | 'cfd'
  | 'cfd_leverage';

export type InstrumentOrderType = 'stop' | 'limit' | 'stoplimit' | 'market';

export type FillingMode = 'fok' | 'ioc' | 'boc';

export type CommissionType =
  | 'undefined'
  | 'per_lot_per_side'
  | 'per_lot_per_trade'
  | 'per_million_usd';

export type OrderReason =
  | 'undefined'
  | 'sl'
  | 'tp'
  | 'so'
  | 'margin_check_failed'
  | 'dealer'
  | 'close_by'
  | 'stock_split'
  | 'trading_server';

export type OrderType = 'market' | 'stop' | 'limit' | 'sltp';

export type OrderState =
  | 'pending_new'
  | 'placed'
  | 'filled'
  | 'cancelled'
  | 'rejected';

export type OrderHistoryState = 'filled' | 'cancelled' | 'rejected';

export type Direction = 'buy' | 'sell';

export type DealType =
  | 'open'
  | 'close'
  | 'balance'
  | 'null_compensation'
  | 'swap_fee'
  | 'admin_fee'
  | 'dividend'
  | 'exness_dollar';

export type OperationStatus = 'pending' | 'confirmed' | 'rejected' | 'failed';

export type TradingEventStatus = 'success' | 'failed' | 'rejected';

export type InstrumentEventAction = 'new' | 'upd' | 'del';

export type HmrPeriodEventType = 'regular' | 'periodic';

export type Timeframe =
  | 'S1'
  | 'S5'
  | 'S15'
  | 'M1'
  | 'M3'
  | 'M5'
  | 'M10'
  | 'M15'
  | 'M30'
  | 'H1'
  | 'H2'
  | 'H4'
  | 'D1'
  | 'W1'
  | 'MN';

export type CandlePriceType = 'bid' | 'ask' | 'both';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/* ---------------------------------------------------------------------------
 * Errors
 * ------------------------------------------------------------------------- */

/** Stable public business error code returned by the API. */
export type PublicApiErrorCode =
  | 1 // SYSTEM_RATE_LIMIT
  | 2 // SYSTEM_TEMPORARY_UNAVAILABLE
  | 3 // SYSTEM_INTERNAL_ERROR
  | 1000 // AUTH_INVALID_API_KEY
  | 1001 // AUTH_INVALID_SIGNATURE
  | 1002 // AUTH_PERMISSION_DENIED
  | 2000 // ACCOUNT_NOT_FOUND
  | 2001 // ACCOUNT_DISABLED
  | 2002 // ACCOUNT_CLOSE_ONLY
  | 3000 // REQUEST_INVALID
  | 3001 // REQUEST_INVALID_PARAMETERS
  | 3002 // REQUEST_INVALID_PRICE
  | 3003 // REQUEST_INVALID_TIMEFRAME
  | 3004 // REQUEST_INVALID_TIME_RANGE
  | 3005 // REQUEST_INVALID_COUNT
  | 3006 // REQUEST_INVALID_LIMIT
  | 3007 // REQUEST_INVALID_CURSOR
  | 3008 // REQUEST_INVALID_PRICE_TYPE
  | 3009 // REQUEST_INVALID_FILTER_COMBINATION
  | 3010 // REQUEST_UNSUPPORTED_MEDIA_TYPE
  | 3011 // REQUEST_METHOD_NOT_ALLOWED
  | 3012 // REQUEST_ORDER_NOT_FOUND
  | 3013 // REQUEST_POSITION_NOT_FOUND
  | 3014 // REQUEST_OPERATION_NOT_FOUND
  | 3015 // REQUEST_RATE_LIMIT
  | 4000 // MARKET_INSTRUMENT_NOT_FOUND
  | 4001 // MARKET_TRADE_DISABLED
  | 4002 // MARKET_CLOSE_ONLY
  | 4003 // MARKET_SESSION_CLOSED
  | 4004 // MARKET_NO_QUOTES
  | 5000 // TRADING_RULE_INVALID_VOLUME
  | 5001 // TRADING_RULE_VOLUME_TOO_SMALL
  | 5002 // TRADING_RULE_VOLUME_TOO_LARGE
  | 5003 // TRADING_RULE_INVALID_VOLUME_STEP
  | 5004 // TRADING_RULE_INVALID_REMAINING_VOLUME
  | 5005 // TRADING_RULE_INVALID_PRICE_LEVELS
  | 5006 // TRADING_RULE_INSUFFICIENT_MARGIN
  | 5007 // TRADING_RULE_MARGIN_LEVEL_TOO_LOW
  | 5008 // TRADING_RULE_OPERATION_RESTRICTED
  | 5009 // TRADING_RULE_TOO_MANY_PENDING_ORDERS
  | 5010 // TRADING_RULE_TOO_MANY_OPEN_POSITIONS
  | 6000 // EXECUTION_REQUOTE
  | 6001; // EXECUTION_REJECTED

/** Public API business error response body: `{ code, error_message }`. */
export interface ErrorResponse {
  code: PublicApiErrorCode;
  error_message: string;
}

/** WebSocket error response: `{ id, code, error_message }`. */
export interface WsErrorResponse {
  id: string;
  code: PublicApiErrorCode;
  error_message: string;
}

/* ---------------------------------------------------------------------------
 * Monetary / market data models
 * ------------------------------------------------------------------------- */

export interface Money {
  amount?: DecimalString;
  currency?: string;
}

export interface ProfitAmount {
  amount?: DecimalString;
  currency?: string;
}

export interface CandleSide {
  open?: number;
  high?: number;
  low?: number;
  close?: number;
}

/** Candle for a single price type (bid or ask). */
export interface Candle {
  time?: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
}

/** Candle containing both bid and ask sides (`price_type=both`). */
export interface CandleBidAsk {
  time?: string;
  bid?: CandleSide;
  ask?: CandleSide;
  volume?: number;
}

export interface CandleHistoryResponse {
  candles?: Array<Candle | CandleBidAsk>;
}

/** Real-time tick delivered through the ticks WebSocket stream. */
export interface WSTick {
  instrument?: InstrumentName;
  bid?: number;
  ask?: number;
  timestamp?: string;
}

/* ---------------------------------------------------------------------------
 * Trading domain models
 * ------------------------------------------------------------------------- */

export interface AccountState {
  balance: DecimalString;
  equity: DecimalString;
  used_margin: DecimalString;
}

export interface Order {
  order_id: UInt64String;
  position_id?: UInt64String;
  order_type: OrderType;
  state: OrderState;
  direction?: Direction;
  instrument?: InstrumentName;
  price?: DecimalString;
  stop_loss_price?: DecimalString | null;
  take_profit_price?: DecimalString | null;
  create_time: string;
  update_time?: string;
  volume?: DecimalString;
  reason?: OrderReason;
}

export interface Position {
  position_id: UInt64String;
  direction: Direction;
  instrument: InstrumentName;
  initial_volume?: DecimalString;
  volume: DecimalString;
  open_price?: DecimalString;
  state: 'open' | 'closed';
  margin_rate?: DecimalString;
  create_time: string;
  commission?: DecimalString;
  swap?: DecimalString;
  rollover_time?: string;
}

export interface Deal {
  deal_id: UInt64String;
  order_id?: UInt64String;
  position_id?: UInt64String;
  type: DealType;
  direction?: Direction;
  instrument?: InstrumentName;
  volume?: DecimalString;
  price?: DecimalString;
  profit?: ProfitAmount;
  create_time: string;
  commission?: DecimalString;
}

/* ---------------------------------------------------------------------------
 * Trading requests
 * ------------------------------------------------------------------------- */

export interface OpenPositionRequest {
  instrument: InstrumentName;
  side: Direction;
  volume: InstrumentVolumeString;
  /** Required when the instrument `exec_mode` is `instant`. */
  price?: InstrumentPriceString;
  deviation?: DecimalString;
  stop_loss_price?: InstrumentPriceString;
  take_profit_price?: InstrumentPriceString;
  comment?: string;
}

export interface NewLimitOrderRequest {
  instrument: InstrumentName;
  side: Direction;
  type: 'limit';
  volume: InstrumentVolumeString;
  price: InstrumentPriceString;
  stop_loss_price?: InstrumentPriceString;
  take_profit_price?: InstrumentPriceString;
  comment?: string;
}

export interface NewStopOrderRequest {
  instrument: InstrumentName;
  side: Direction;
  type: 'stop';
  volume: InstrumentVolumeString;
  price: InstrumentPriceString;
  stop_loss_price?: InstrumentPriceString;
  take_profit_price?: InstrumentPriceString;
  comment?: string;
}

export interface NewSltpOrderRequest {
  position_id: UInt64String;
  type: 'sltp';
  /** At least one of `stop_loss_price` / `take_profit_price` is required. */
  stop_loss_price?: InstrumentPriceString;
  take_profit_price?: InstrumentPriceString;
  comment?: string;
}

export type NewPendingOrderRequest =
  | NewLimitOrderRequest
  | NewStopOrderRequest
  | NewSltpOrderRequest;

/** Modify active order request. `null` removes SL/TP; omission keeps it. */
export interface ModifyOrderRequest {
  price?: InstrumentPriceString;
  stop_loss_price?: InstrumentPriceString | null;
  take_profit_price?: InstrumentPriceString | null;
  comment?: string;
}

/** ACK response for asynchronously processed trading requests. */
export interface AckResponse {
  operation_id?: UInt64String;
  client_request_id?: string;
  status: 'accepted';
}

export interface OperationStatusResponse {
  operation_id: UInt64String;
  status: OperationStatus;
  client_request_id?: string;
  error_code?: PublicApiErrorCode;
  error_message?: string;
  created_at: string;
  updated_at: string;
}

export interface TradingStateSnapshot {
  orders?: Order[];
  positions?: Position[];
  account_state: AccountState;
}

/* ---------------------------------------------------------------------------
 * History responses
 * ------------------------------------------------------------------------- */

export interface HistoryRange {
  from?: string;
  to?: string;
}

export interface OrderHistoryItem {
  event_time: string;
  order: Order;
}

export interface OrdersHistoryResponse {
  items: OrderHistoryItem[];
  /** Opaque continuation token. Omitted when there are no more items. */
  next_cursor?: string;
  has_more?: boolean;
  range?: HistoryRange;
}

export interface DealHistoryItem {
  event_time: string;
  deal: Deal;
}

export interface DealsHistoryResponse {
  items: DealHistoryItem[];
  next_cursor?: string;
  has_more?: boolean;
  range?: HistoryRange;
}

/* ---------------------------------------------------------------------------
 * Configuration responses
 * ------------------------------------------------------------------------- */

export interface AccountSettings {
  currency: string;
  leverage: string;
  margin_call_level?: DecimalString;
  stopout_level?: DecimalString;
  trade_mode: TradeMode;
  account_status: AccountTradingStatus;
  execution_mode: ExecutionMode;
}

export interface AccountDetailsResponse {
  account_id: UInt64String;
  account_name?: string;
  create_date: string;
  settings?: AccountSettings;
}

export interface InstrumentNameListResponse {
  instruments?: InstrumentName[];
}

export interface SwapMultiplier {
  day?: string;
  multiplier?: number;
}

export interface CommissionSettings {
  commission_type?: CommissionType;
  commission_value?: Money;
}

export interface InstrumentSession {
  trade_mode?: TradeMode;
  week_start_time?: string;
  week_end_time?: string;
}

export interface InstrumentConditionResponse {
  instrument: InstrumentName;
  description?: string;
  international_name?: string | null;
  category?: string;
  base_currency?: string;
  quote_currency?: string;
  margin_currency?: string;
  /** Max fractional digits for request price fields. */
  point_digits?: number;
  calc_mode?: CalculationMode;
  exec_mode?: ExecutionMode;
  margin_percent?: DecimalString | null;
  contract_size?: DecimalString | null;
  volume_min?: DecimalString | null;
  volume_max?: DecimalString | null;
  volume_step?: DecimalString | null;
  swap_long?: DecimalString | null;
  swap_short?: DecimalString | null;
  swap_multipliers?: SwapMultiplier[];
  trade_mode?: TradeMode;
  order_types?: InstrumentOrderType[];
  filling_modes?: FillingMode[];
  trade_sessions?: InstrumentSession[];
  commission_settings?: CommissionSettings;
}

/* ---------------------------------------------------------------------------
 * Limits responses
 * ------------------------------------------------------------------------- */

export interface TokenBucketLimit {
  limit: number;
  window_seconds: number;
  burst: number;
}

export interface RateLimit {
  limit: number;
  window_seconds: number;
}

export interface OperationRequestLimits {
  max_candles_per_request?: number;
  max_candles_per_request_description?: string;
  history_range_days?: number;
  history_age_days?: number;
}

export interface RestMethodLimits {
  api_operation_id: string;
  http_method: HttpMethod;
  path: string;
  rate_limit: RateLimit;
  limits?: OperationRequestLimits;
}

export interface RestLimits {
  global_account_rate: RateLimit;
  methods: RestMethodLimits[];
}

export interface WebSocketStrikeLimits {
  refill_amount: number;
  threshold: number;
  period_ms: number;
}

export interface WebSocketGlobalAccountLimits {
  max_active_connections: number;
  max_inbound_message_bytes: number;
  connection_rate: TokenBucketLimit;
  inbound_message_rate: TokenBucketLimit;
  strikes: WebSocketStrikeLimits;
}

export interface WebSocketEndpointLimits {
  api_operation_id: string;
  http_method: HttpMethod;
  path: string;
  connection_rate: TokenBucketLimit;
  inbound_message_rate: TokenBucketLimit;
  subscription_operation_rate: Record<string, TokenBucketLimit>;
}

export interface WebSocketLimits {
  global_account_limits: WebSocketGlobalAccountLimits;
  endpoints: WebSocketEndpointLimits[];
}

export interface ApiLimits {
  rest: RestLimits;
  websocket: WebSocketLimits;
}

export interface LimitsResponse {
  limits: ApiLimits;
}

/* ---------------------------------------------------------------------------
 * Host discovery
 * ------------------------------------------------------------------------- */

/** Response of `GET /v1/trading/access-point` on the Gateway host. */
export interface AccessPointResponse {
  access_point: string;
  account_id: UInt64String;
}

/* ---------------------------------------------------------------------------
 * WebSocket event envelopes
 * ------------------------------------------------------------------------- */

export interface TransactionAccountState extends AccountState {
  leverage: string;
}

export interface TransactionPayload {
  orders?: Order[];
  positions?: Position[];
  deals?: Deal[];
  account_state?: TransactionAccountState;
}

export interface AccountStateEventPayload {
  account_state: AccountState;
}

export interface WSTradingStateSnapshotEvent {
  event_type: 'trading_state_snapshot';
  payload: TradingStateSnapshot;
}

export interface WSTradingTransactionEvent {
  event_type: 'transaction_event';
  operation_id?: UInt64String;
  client_request_id?: string | null;
  status?: TradingEventStatus;
  error_code?: PublicApiErrorCode;
  error_message?: string;
  event_time?: string;
  payload: TransactionPayload;
}

export interface WSAccountStateEvent {
  event_type: 'account_state_event';
  event_time: string;
  payload: AccountStateEventPayload;
}

export interface WSInstrumentEvent {
  event_type: 'instrument_event';
  event_time: string;
  action: InstrumentEventAction;
  payload: InstrumentConditionResponse;
}

export interface HmrPeriod {
  period_id: UInt64String;
  event_type: HmrPeriodEventType;
  instruments: InstrumentName[];
  leverage: string;
  start_time: string;
  end_time: string;
}

export interface WSHmrSnapshotEvent {
  event_type: 'hmr_snapshot';
  periods: HmrPeriod[];
}

export interface WSHmrUpdateEvent {
  event_type: 'hmr_update';
  upserted_periods: HmrPeriod[];
  removed_period_ids: UInt64String[];
}

/** Union of all server events delivered on the events stream. */
export type WSTradingEvent =
  | WSTradingStateSnapshotEvent
  | WSTradingTransactionEvent
  | WSAccountStateEvent
  | WSInstrumentEvent
  | WSHmrSnapshotEvent
  | WSHmrUpdateEvent;

/* ---------------------------------------------------------------------------
 * WebSocket subscription commands
 * ------------------------------------------------------------------------- */

export interface TradingTransactionsSubscription {
  event: 'transactions';
}

export interface TradingAccountStateSubscription {
  event: 'account_state';
}

export interface TradingHmrSubscription {
  event: 'hmr';
  instruments: InstrumentName[];
}

export interface TradingInstrumentsSubscription {
  event: 'instruments';
  /** Use exactly `["all"]` to subscribe to all available instruments. */
  instruments: InstrumentName[];
}

export type TradingEventsSubscription =
  | TradingTransactionsSubscription
  | TradingAccountStateSubscription
  | TradingInstrumentsSubscription
  | TradingHmrSubscription;

export interface WsEventsSubscribeCommand {
  id: string;
  subscribe: TradingEventsSubscription;
}

export interface WsEventsUnsubscribeCommand {
  id: string;
  unsubscribe: TradingEventsSubscription;
}

export interface WsTicksSubscribeCommand {
  id: string;
  subscribe: {
    event: 'ticks';
    instruments: InstrumentName[];
  };
}

/* ---------------------------------------------------------------------------
 * REST request parameter interfaces
 * ------------------------------------------------------------------------- */

export interface GetCandleHistoryParams {
  instrument: InstrumentName;
  timeframe: Timeframe;
  /** Inclusive range start. Required. */
  from: string | Date;
  /** Exclusive range end. Cannot be combined with `count`. */
  to?: string | Date;
  /** Bidirectional count. Cannot be combined with `to`. */
  count?: number;
  price_type?: CandlePriceType;
}

export interface GetOrdersHistoryParams {
  /** Required when `cursor` is not provided. */
  from?: string | Date;
  to?: string | Date;
  cursor?: string;
  /** Between 1 and 200. Default 100. */
  limit?: number;
  order_state?: OrderHistoryState;
  instrument?: InstrumentName;
}

export interface GetDealsHistoryParams {
  from?: string | Date;
  to?: string | Date;
  cursor?: string;
  limit?: number;
  deal_type?: DealType;
  instrument?: InstrumentName;
}

export interface ClosePositionParams {
  /** Omit for full close; provide for partial close. */
  volume?: ClosePositionVolumeString;
  price?: InstrumentPriceString;
  deviation?: DecimalString;
  close_by_position_id?: UInt64String;
}
