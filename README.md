# exness-api-client

Zero-dependency TypeScript client for the [Exness Trader API](https://www.exness-api.com/reference/trading/exness-trader-api) — REST trading operations, market data, history, and realtime WebSocket streams.

- **Zero runtime dependencies** — built on Node.js built-ins only: `fetch`, `crypto` (Ed25519 signing), and a minimal RFC 6455 WebSocket client (needed because the Exness handshake requires custom signed headers).
- **Full TypeScript types** for every request and response, generated from the public OpenAPI specification.
- **Automatic request signing** with Ed25519 `EXN-*` headers, idempotency keys, and body hashing.
- **Access Point discovery** through the Gateway host, with per-account caching.
- **Realtime streams** — trading transaction events, account state, instrument updates, HMR periods, and ticks — with automatic reconnection and resubscription.
- **Typed errors** with stable public business error codes (`ExnessApiError`).

## Requirements

- Node.js **>= 18.17** (ESM only).

## Installation

```sh
npm install exness-api-client
```

## Prerequisites

1. **API key** — create one in Exness Key Management. You receive:
   - a public API key identifier (e.g. `exnsk-...`) — used as `EXN-API-KEY`;
   - an **Ed25519 private key** for signing. Accepted formats: PEM, or a base64/base64url/hex-encoded 32-byte seed.
2. **Gateway host** — copy it from the DNS widget in Key Management. It is used to discover the per-account **Access Point** (`GET /v1/trading/access-point`), which serves all REST and WebSocket traffic for that account.

> **Security:** keep the private key in a trusted server-side environment only (env var or secret manager). Never expose it in browsers, mobile apps, or public repositories.

## Quick start

```ts
import { ExnessClient } from 'exness-api-client';

const client = new ExnessClient({
  apiKey: process.env.EXNESS_API_KEY!,            // exnsk-...
  privateKey: process.env.EXNESS_PRIVATE_KEY!,    // PEM or base64 seed
  gatewayUrl: process.env.EXNESS_GATEWAY_URL,     // from the DNS widget
});

const accountId = '123456789'; // as a decimal string

// Configuration
const details = await client.getAccountDetails(accountId);
console.log(details.account_id, details.settings?.currency, details.settings?.leverage);

// Market data
const candles = await client.getCandleHistory(accountId, {
  instrument: 'EURUSD',
  timeframe: 'M15',
  from: new Date(Date.now() - 24 * 3600 * 1000),
  count: 100,
});
```

If you already know the account's Access Point, skip discovery:

```ts
const client = new ExnessClient({
  apiKey: process.env.EXNESS_API_KEY!,
  privateKey: process.env.EXNESS_PRIVATE_KEY!,
  accessPoint: 'https://ap-....exness.com', // resolved once, then cached by you
});
```

## Trading

Mutating operations are asynchronous: they return an ACK with an `operation_id`; the final result is delivered as a `transaction_event` on the events stream and can also be polled via `getOperationStatus`.

```ts
import { generateIdempotencyKey } from 'exness-api-client';

// Open a market position (auto idempotency key)
const ack = await client.openPosition(accountId, {
  instrument: 'EURUSD',
  side: 'buy',
  volume: '0.1',
});
console.log('operation:', ack.operation_id, ack.status);

// Place a pending order with an explicit idempotency key
await client.placePendingOrder(
  accountId,
  {
    instrument: 'XAUUSD',
    side: 'sell',
    type: 'limit',
    volume: '0.5',
    price: '2310.00',
    stop_loss_price: '2325.00',
  },
  `order-${Date.now()}`, // optional; auto-generated when omitted
);

// Modify (null removes SL/TP, omission keeps it)
await client.modifyOrder(accountId, '1001', {
  price: '2305.00',
  stop_loss_price: null,
});

// Partial close with price protection
await client.closePosition(accountId, '2001', {
  volume: '0.25',
  deviation: '2.5',
});

// Poll the final result of an async operation
const status = await client.getOperationStatus(accountId, ack.operation_id!);
console.log(status.status, status.error_code, status.error_message);
```

Idempotency rules: keys must be 5–128 chars of `A-Z a-z 0-9 . _ - ~`. Reusing the same key with the same payload is a safe retry; a different payload with the same key is rejected.

## Realtime streams

### Trading events

```ts
const events = await client.events(accountId);

events.on('event', (event) => {
  switch (event.event_type) {
    case 'trading_state_snapshot':
      // Sent right after subscribing to 'transactions': baseline state.
      console.log(event.payload.positions, event.payload.account_state);
      break;
    case 'transaction_event':
      console.log(event.status, event.operation_id, event.error_message);
      break;
    case 'account_state_event':
      console.log(event.payload.account_state.equity);
      break;
    case 'instrument_event':
      console.log(event.action, event.payload.instrument);
      break;
    case 'hmr_snapshot':
    case 'hmr_update':
      break;
  }
});
events.on('reconnect', (info) =>
  console.warn(`reconnecting (attempt ${info.attempt}) after: ${info.reason.message}`),
);
events.on('error', console.error);

await events.connect();
events.subscribeTransactions();       // trading transactions + initial snapshot
events.subscribeAccountState();       // periodic equity updates (~2s)
events.subscribeInstruments(['all']); // instrument condition updates
events.subscribeHmr(['XAUUSD']);      // High Margin Requirement periods
```

### Ticks

```ts
const ticks = await client.ticks(accountId);
ticks.on('tick', (tick) => console.log(tick.instrument, tick.bid, tick.ask));
await ticks.connect();
await ticks.subscribe(['XAUUSD', 'EURUSD']);
```

Streams reconnect automatically with exponential backoff (configurable via `reconnect: { enabled, initialDelayMs, maxDelayMs, maxRetries }`) and resubscribe to all active subscriptions. Streams are not durable: after reconnect, treat the fresh `trading_state_snapshot` as the baseline and reconcile with `getTradingSnapshot`.

## History

```ts
const orders = await client.getOrdersHistory(accountId, {
  from: '2026-01-01T00:00:00Z',
  to: '2026-02-01T00:00:00Z',
  order_state: 'filled',
  instrument: 'EURUSD',
  limit: 200,
});
if (orders.has_more) {
  const page2 = await client.getOrdersHistory(accountId, {
    cursor: orders.next_cursor!,
    limit: 200,
  });
}

const deals = await client.getDealsHistory(accountId, {
  from: '2026-01-01T00:00:00Z',
  deal_type: 'close',
});
```

## Error handling

All non-2xx REST responses throw `ExnessApiError` with stable business fields:

```ts
import { ExnessApiError, isExnessApiError } from 'exness-api-client';

try {
  await client.openPosition(accountId, { instrument: 'EURUSD', side: 'buy', volume: '0.1' });
} catch (err) {
  if (isExnessApiError(err)) {
    console.log(err.httpStatus);     // e.g. 429
    console.log(err.code);           // e.g. 3015
    console.log(err.errorMessage);   // e.g. REQUEST_RATE_LIMIT
    console.log(err.retryAfterMs);   // set for 429 with retry-after
  }
}
```

Use `err.code` / `err.errorMessage` as the stable contract (e.g. `1001` = `AUTH_INVALID_SIGNATURE`, `4000` = `MARKET_INSTRUMENT_NOT_FOUND`); do not parse diagnostic text. Public error codes are non-retryable by default; `REQUEST_RATE_LIMIT` (`3015`) is the endpoint quota signal — use `getLimits` for current quota values.

## How requests are signed

Every request is signed automatically. To understand the wire format (or sign manually), see [`buildSignedHeaders`](docs/api/classes/README.md) or the [official signing documentation](https://www.exness-api.com/authentication/request-signing):

- `EXN-DATA`: base64url (unpadded) JSON payload with `api_key`, `idempotency_key`, `timestamp`, `sign_version`, `method`, `path` (exact, with query), `body_hash` (SHA-256, base64url).
- `EXN-SIGN`: Ed25519 signature of the decoded `EXN-DATA` bytes, base64url (unpadded).
- `EXN-IDEMPOTENCY-KEY`: empty for signed `GET` requests, 5–128 char key for mutations.

## API surface

| Method | Operation |
| --- | --- |
| `resolveAccessPoint(accountId)` | `GET /v1/trading/access-point` (Gateway discovery) |
| `getAccountDetails(accountId)` | `GET /v1/configuration/accounts/{id}/account` |
| `getAvailableInstruments(accountId)` | `GET /v1/configuration/accounts/{id}/instruments` |
| `getInstrumentConditions(accountId, instrument)` | `GET .../instruments/{instrument}/conditions` |
| `getLimits(accountId)` | `GET /v1/configuration/accounts/{id}/limits` |
| `getCandleHistory(accountId, params)` | `GET /v1/market-data/accounts/{id}/candles` |
| `placePendingOrder(accountId, order, key?)` | `POST /v1/trading/accounts/{id}/orders` |
| `modifyOrder(accountId, orderId, patch, key?)` | `PATCH /v1/trading/accounts/{id}/orders/{orderId}` |
| `cancelPendingOrder(accountId, orderId, key?)` | `DELETE /v1/trading/accounts/{id}/orders/{orderId}` |
| `openPosition(accountId, request, key?)` | `POST /v1/trading/accounts/{id}/positions` |
| `closePosition(accountId, positionId, params?, key?)` | `DELETE /v1/trading/accounts/{id}/positions/{positionId}` |
| `getTradingSnapshot(accountId)` | `GET /v1/trading/accounts/{id}/snapshot` |
| `getOperationStatus(accountId, operationId)` | `GET /v1/trading/accounts/{id}/operations/{operationId}` |
| `getOrdersHistory(accountId, params)` | `GET /v1/history/accounts/{id}/orders` |
| `getDealsHistory(accountId, params)` | `GET /v1/history/accounts/{id}/deals` |
| `events(accountId)` | `WS /v1/server-events/accounts/{id}/ws/events` |
| `ticks(accountId)` | `WS /v1/server-events/accounts/{id}/ws/ticks` |

Full API reference: run `npm run docs` and open `docs/api/`.

## Development

```sh
npm install        # install dev dependencies (typescript, typedoc, @types/node)
npm run lint       # type-aware ESLint (typescript-eslint)
npm run lint:fix  # ESLint with autofix
npm run build      # compile src/ -> dist/
npm run typecheck  # strict type check of src/ and test/
npm test           # compile and run the unit test suite (node:test)
npm run docs       # generate typedoc API reference into docs/api/
```

The test suite covers signing vectors, request execution against a fake transport, and the WebSocket protocol against an in-process RFC 6455 test server (handshake, masking, fragmentation, ping/pong, close, reconnection).

## License

[MIT](LICENSE)
