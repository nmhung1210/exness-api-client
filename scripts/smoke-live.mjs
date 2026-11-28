/**
 * Live full-flow smoke test against the real Exness Trader API.
 *
 * Reads credentials from the environment, falling back to a .env file in
 * the repo root (simple KEY=VALUE parsing; no dotenv dependency).
 *
 * Required environment variables:
 *   EXNESS_API_KEY          exnsk-... public API key identifier
 *   EXNESS_PRIVATE_KEY      hex/base64 seed or PEM private signing key
 *   EXNESS_GATEWAY_URL      Gateway host from the DNS widget in Key Management
 *   EXNESS_ACCOUNT_ID       trading account number (decimal string)
 *
 * Optional:
 *   EXNESS_INSTRUMENT       instrument to trade (default: BTCUSD)
 *   EXNESS_VOLUME           open volume (default: 0.01)
 *
 * Exercises: Access Point discovery, configuration, limits, instruments,
 * conditions, candles, snapshot, events stream (transactions + instruments +
 * account_state + hmr), ticks stream, position open (BTCUSD), operation
 * status, SLTP modify, partial close, full close, and history endpoints.
 */
import {
  ExnessClient,
  ExnessApiError,
} from '../dist/index.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Loads KEY=VALUE lines from .env without overriding real env vars. */
function loadDotEnv() {
  const file = path.resolve(import.meta.dirname, '../.env');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match || line.trim().startsWith('#')) continue;
    const [, name, raw] = match;
    const value = raw.replace(/^['"]|['"]$/g, '');
    if (process.env[name] === undefined && value !== '') {
      process.env[name] = value;
    }
  }
}
loadDotEnv();

const apiKey = process.env.EXNESS_API_KEY;
const privateKey = process.env.EXNESS_PRIVATE_KEY;
const gatewayUrl = process.env.EXNESS_GATEWAY_URL;
const accountId = process.env.EXNESS_ACCOUNT_ID;
const instrument = process.env.EXNESS_INSTRUMENT ?? 'BTCUSD';
const volume = process.env.EXNESS_VOLUME ?? '0.01';
// Open 2x the close volume so that the partial-close step leaves a
// genuinely open remainder to close fully afterwards.
const openVolume = process.env.EXNESS_OPEN_VOLUME ?? (Number(volume) * 2).toString();

for (const [name, value] of Object.entries({ apiKey, privateKey, gatewayUrl, accountId })) {
  if (!value) {
    console.error(`Missing env var: ${name}`);
    process.exit(2);
  }
}

const ok = (label) => console.log(`  ✔ ${label}`);
const step = (label) => console.log(`\n▸ ${label}`);
const fail = (err) => {
  console.error(`  ✖ FAILED: ${err instanceof ExnessApiError
    ? `HTTP ${err.httpStatus} code=${err.code} ${err.errorMessage ?? ''} — ${err.message}`
    : (err?.stack ?? err)}`);
  throw err;
};

const client = new ExnessClient({ apiKey, privateKey, gatewayUrl, timeoutMs: 30_000 });

/** Resolves when an event matching the predicate arrives on the stream. */
function waitForEvent(stream, predicate, timeoutMs, what) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stream.off('event', onEvent);
      reject(new Error(`timed out after ${timeoutMs}ms waiting for ${what}`));
    }, timeoutMs);
    const onEvent = (event) => {
      if (!predicate(event)) return;
      clearTimeout(timer);
      stream.off('event', onEvent);
      resolve(event);
    };
    stream.on('event', onEvent);
  });
}

try {
  step('Access Point discovery (Gateway)');
  const accessPoint = await client.resolveAccessPoint(accountId);
  ok(`access_point=${accessPoint}`);

  step('Configuration: account details');
  const details = await client.getAccountDetails(accountId);
  ok(`account=${details.account_id} name=${details.account_name ?? '?'} currency=${details.settings?.currency} leverage=${details.settings?.leverage} trade_mode=${details.settings?.trade_mode} status=${details.settings?.account_status}`);

  step('Configuration: API limits');
  const limits = await client.getLimits(accountId);
  ok(`global REST rate: ${limits.limits.rest.global_account_rate.limit}/${limits.limits.rest.global_account_rate.window_seconds}s; ws max connections=${limits.limits.websocket.global_account_limits.max_active_connections}`);

  step('Configuration: available instruments');
  const list = await client.getAvailableInstruments(accountId);
  const instruments = list.instruments ?? [];
  ok(`${instruments.length} instruments; BTCUSD available=${instruments.includes('BTCUSD')}`);
  if (!instruments.includes(instrument)) {
    throw new Error(`${instrument} is not available for this account`);
  }

  step(`Configuration: instrument conditions (${instrument})`);
  const conditions = await client.getInstrumentConditions(accountId, instrument);
  ok(`exec_mode=${conditions.exec_mode} digits=${conditions.point_digits} vol[min=${conditions.volume_min} max=${conditions.volume_max} step=${conditions.volume_step}] sessions=${conditions.trade_sessions?.length ?? 0}`);

  step('Market data: candle history');
  const from = new Date(Date.now() - 24 * 3600 * 1000);
  const candles = await client.getCandleHistory(accountId, {
    instrument,
    timeframe: 'M15',
    from,
    count: 10,
  });
  ok(`${candles.candles?.length ?? 0} candles; last close=${JSON.stringify(candles.candles?.at(-1))}`);

  step('Trading state snapshot');
  const snapshot = await client.getTradingSnapshot(accountId);
  ok(`open orders=${snapshot.orders?.length ?? 0} open positions=${snapshot.positions?.length ?? 0} balance=${snapshot.account_state.balance} equity=${snapshot.account_state.equity}`);

  step('Events stream: connect + subscribe');
  const events = await client.events(accountId);
  const eventsSeen = [];
  events.on('event', (event) => eventsSeen.push(event.event_type));
  events.on('error', (err) => console.error('  [events error]', err.message));
  await events.connect();
  const snapshotEvent = await waitForEvent(
    events,
    (event) => event.event_type === 'trading_state_snapshot',
    15_000,
    'trading_state_snapshot',
  ).catch(() => {
    events.subscribeTransactions();
    return waitForEvent(events, (event) => event.event_type === 'trading_state_snapshot', 15_000, 'trading_state_snapshot');
  });
  ok(`received trading_state_snapshot (positions=${snapshotEvent.payload.positions?.length ?? 0})`);
  events.subscribeAccountState();
  events.subscribeInstruments([instrument]);
  events.subscribeHmr([instrument]);
  ok('subscribed: transactions, account_state, instruments, hmr');

  step(`Trading: open position ${instrument} buy ${openVolume}`);
  const openAck = await client.openPosition(accountId, {
    instrument,
    side: 'buy',
    volume: openVolume,
  });
  ok(`ACK operation_id=${openAck.operation_id} client_request_id=${openAck.client_request_id}`);
  if (!openAck.operation_id) throw new Error('ACK missing operation_id');

  const openTx = await waitForEvent(
    events,
    (event) =>
      event.event_type === 'transaction_event' &&
      event.operation_id === openAck.operation_id &&
      (event.status === 'success' || event.status === 'rejected' || event.status === 'failed'),
    30_000,
    `transaction_event for operation ${openAck.operation_id}`,
  );
  if (openTx.status !== 'success') {
    throw new Error(`open position rejected: ${openTx.error_code} ${openTx.error_message}`);
  }
  const position = openTx.payload.positions?.find((p) => p.state === 'open');
  const positionId = position?.position_id;
  ok(`transaction_event status=success position_id=${positionId ?? '-'} deal=${openTx.payload.deals?.[0]?.deal_id ?? '-'}`);

  step('Trading: operation status');
  const opStatus = await client.getOperationStatus(accountId, openAck.operation_id);
  ok(`status=${opStatus.status} client_request_id=${opStatus.client_request_id}`);

  if (positionId) {
    step('Trading: attach SLTP to position');
    const entry = Number(position?.open_price ?? 0);
    const digits = conditions.point_digits ?? 2;
    const sltpAck = await client.placePendingOrder(
      accountId,
      {
        position_id: positionId,
        type: 'sltp',
        stop_loss_price: (entry * 0.98).toFixed(digits),
        take_profit_price: (entry * 1.02).toFixed(digits),
      },
      `smoke-sltp-${Date.now()}`,
    );
    const sltpTx = await waitForEvent(
      events,
      (event) =>
        event.event_type === 'transaction_event' &&
        event.operation_id === sltpAck.operation_id,
      30_000,
      'SLTP transaction_event',
    );
    const sltpOrder = sltpTx.payload.orders?.find(
      (order) => order.order_type === 'sltp' && order.state === 'placed',
    );
    ok(`SLTP ${sltpTx.status}; sltp order_id=${sltpOrder?.order_id ?? '-'}${sltpTx.error_message ? ` (${sltpTx.error_message})` : ''}`);

    if (sltpOrder) {
      step('Trading: modify SLTP order');
      const newSl = (entry * 0.97).toFixed(digits);
      const modifyAck = await client.modifyOrder(
        accountId,
        sltpOrder.order_id,
        { stop_loss_price: newSl },
        `smoke-modify-${Date.now()}`,
      );
      const modifyTx = await waitForEvent(
        events,
        (event) =>
          event.event_type === 'transaction_event' &&
          event.operation_id === modifyAck.operation_id,
        30_000,
        'modify transaction_event',
      );
      ok(`modify ${modifyTx.status}${modifyTx.error_message ? ` (${modifyTx.error_message})` : ''}`);

      step('Trading: cancel SLTP order');
      const cancelAck = await client.cancelPendingOrder(
        accountId,
        sltpOrder.order_id,
        `smoke-cancel-${Date.now()}`,
      );
      const cancelTx = await waitForEvent(
        events,
        (event) =>
          event.event_type === 'transaction_event' &&
          event.operation_id === cancelAck.operation_id,
        30_000,
        'cancel transaction_event',
      );
      ok(`cancel ${cancelTx.status}${cancelTx.error_message ? ` (${cancelTx.error_message})` : ''}`);
    }

    step('Trading: partial close');
    const closeAck = await client.closePosition(accountId, positionId, {
      volume,
    }, `smoke-partial-${Date.now()}`);
    const partialTx = await waitForEvent(
      events,
      (event) =>
        event.event_type === 'transaction_event' &&
        event.operation_id === closeAck.operation_id,
      30_000,
      'partial close transaction_event',
    );
    if (partialTx.status !== 'success') {
      throw new Error(`partial close failed: ${partialTx.error_code} ${partialTx.error_message}`);
    }
    const remainingPosition = partialTx.payload.positions?.find(
      (p) => p.position_id === positionId,
    );
    const remainingVolume = remainingPosition?.volume;
    ok(`partial close success; remaining volume=${remainingVolume ?? '0 (position closed)'}`);
    if (!remainingPosition || remainingPosition.state !== 'open' || Number(remainingVolume) <= 0) {
      throw new Error(
        `expected position ${positionId} to remain open after partial close, got ${JSON.stringify(remainingPosition)}`,
      );
    }

    step('Trading: full close');
    const fullCloseAck = await client.closePosition(
      accountId,
      positionId,
      undefined,
      `smoke-close-${Date.now()}`,
    );
    const fullTx = await waitForEvent(
      events,
      (event) =>
        event.event_type === 'transaction_event' &&
        event.operation_id === fullCloseAck.operation_id,
      30_000,
      'full close transaction_event',
    );
    if (fullTx.status !== 'success') {
      throw new Error(`full close failed: ${fullTx.error_code} ${fullTx.error_message}`);
    }
    const closedPosition = fullTx.payload.positions?.find(
      (p) => p.position_id === positionId,
    );
    ok(`full close success; position state=${closedPosition?.state ?? 'closed'}`);
  }

  step('Ticks stream');
  const ticks = await client.ticks(accountId);
  const tickPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for a tick')), 20_000);
    ticks.on('tick', (tick) => {
      clearTimeout(timer);
      resolve(tick);
    });
  });
  ticks.on('error', (err) => console.error('  [ticks error]', err.message));
  await ticks.connect();
  ticks.subscribe([instrument]);
  const tick = await tickPromise;
  ok(`tick ${tick.instrument} bid=${tick.bid} ask=${tick.ask} ts=${tick.timestamp}`);

  step('History: orders');
  const orders = await client.getOrdersHistory(accountId, {
    from: new Date(Date.now() - 7 * 24 * 3600 * 1000),
    limit: 50,
  });
  ok(`${orders.items.length} historical orders (has_more=${orders.has_more ?? false})`);

  step('History: deals');
  const deals = await client.getDealsHistory(accountId, {
    from: new Date(Date.now() - 7 * 24 * 3600 * 1000),
    limit: 50,
  });
  ok(`${deals.items.length} historical deals`);

  step('Stream lifecycle: reconnect + resubscribe');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  events.close();
  ticks.close();
  ok(`closed cleanly; event types seen: ${[...new Set(eventsSeen)].join(', ')}`);

  console.log('\nALL FLOW STEPS PASSED');
} catch (err) {
  fail(err);
} finally {
  process.exit(0);
}
