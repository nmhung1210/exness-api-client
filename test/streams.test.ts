import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import type { WSTradingEvent, WSTick } from '../src/types.js';
import { EventsStream } from '../src/ws/events-stream.js';
import { TicksStream } from '../src/ws/ticks-stream.js';
import { startFakeWsServer, type FakeWsServer } from './helpers/ws-server.js';

const keys = generateKeyPairSync('ed25519');

function eventsStream(server: FakeWsServer, accountId = '42') {
  return new EventsStream({
    apiKey: 'exnsk-test',
    privateKey: keys.privateKey,
    host: `http://127.0.0.1:${server.port}`,
    accountId,
  });
}

function ticksStream(server: FakeWsServer, accountId = '42') {
  return new TicksStream({
    apiKey: 'exnsk-test',
    privateKey: keys.privateKey,
    host: `http://127.0.0.1:${server.port}`,
    accountId,
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('events stream connects with a signed handshake to the events path', async () => {
  const server = await startFakeWsServer();
  try {
    const stream = eventsStream(server, '12345');
    await stream.connect();
    assert.equal(
      server.getHandshakePath(),
      '/v1/server-events/accounts/12345/ws/events',
    );
    assert.equal(server.getHandshakeHeaders()['exn-idempotency-key'], '');
    stream.close();
  } finally {
    await server.close();
  }
});

test('subscribe commands send documented payloads', async () => {
  const server = await startFakeWsServer();
  try {
    const stream = eventsStream(server);
    await stream.connect();

    const t1 = server.nextText();
    stream.subscribeTransactions();
    const cmd1 = JSON.parse(await t1) as { id: string; subscribe: object };
    assert.equal(typeof cmd1.id, 'string');
    assert.deepEqual(cmd1.subscribe, { event: 'transactions' });

    const t2 = server.nextText();
    stream.subscribeInstruments(['EURUSD', 'GBPUSD']);
    const cmd2 = JSON.parse(await t2) as { subscribe: object };
    assert.deepEqual(cmd2.subscribe, {
      event: 'instruments',
      instruments: ['EURUSD', 'GBPUSD'],
    });

    const t3 = server.nextText();
    stream.subscribeHmr(['XAUUSD']);
    assert.deepEqual(
      (JSON.parse(await t3) as { subscribe: object }).subscribe,
      { event: 'hmr', instruments: ['XAUUSD'] },
    );

    const t4 = server.nextText();
    stream.unsubscribeInstruments(['all']);
    assert.deepEqual(
      (JSON.parse(await t4) as { unsubscribe: object }).unsubscribe,
      { event: 'instruments', instruments: ['all'] },
    );

    stream.close();
  } finally {
    await server.close();
  }
});

test('typed server events are emitted as parsed objects', async () => {
  const server = await startFakeWsServer();
  try {
    const stream = eventsStream(server);
    await stream.connect();
    const events: WSTradingEvent[] = [];
    stream.on('event', (event: WSTradingEvent) => events.push(event));

    server.sendText(
      JSON.stringify({
        event_type: 'trading_state_snapshot',
        payload: {
          orders: [],
          positions: [],
          account_state: { balance: '10000.00', equity: '10020.00', used_margin: '100.00' },
        },
      }),
    );
    server.sendText(
      JSON.stringify({
        event_type: 'transaction_event',
        operation_id: '789',
        status: 'rejected',
        error_code: 5006,
        error_message: 'TRADING_RULE_INSUFFICIENT_MARGIN',
        payload: {},
      }),
    );
    server.sendText(
      JSON.stringify({
        event_type: 'hmr_update',
        upserted_periods: [],
        removed_period_ids: ['701'],
      }),
    );
    await sleep(50);

    assert.equal(events.length, 3);
    assert.equal(events[0].event_type, 'trading_state_snapshot');
    assert.equal(events[1].event_type, 'transaction_event');
    if (events[1].event_type === 'transaction_event') {
      assert.equal(events[1].status, 'rejected');
      assert.equal(events[1].error_message, 'TRADING_RULE_INSUFFICIENT_MARGIN');
    }
    assert.equal(events[2].event_type, 'hmr_update');
    stream.close();
  } finally {
    await server.close();
  }
});

test('WebSocket error responses are surfaced on the error channel', async () => {
  const server = await startFakeWsServer();
  try {
    const stream = eventsStream(server);
    await stream.connect();
    const errors: Error[] = [];
    stream.on('error', (err: Error) => errors.push(err));

    server.sendText(
      JSON.stringify({ id: 'r1', code: 4000, error_message: 'MARKET_INSTRUMENT_NOT_FOUND' }),
    );
    await sleep(50);

    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /MARKET_INSTRUMENT_NOT_FOUND/);
    stream.close();
  } finally {
    await server.close();
  }
});

test('command acknowledgements are ignored without an error', async () => {
  const server = await startFakeWsServer();
  try {
    const stream = eventsStream(server);
    await stream.connect();
    const errors: Error[] = [];
    const events: WSTradingEvent[] = [];
    stream.on('error', (err: Error) => errors.push(err));
    stream.on('event', (event: WSTradingEvent) => events.push(event));

    // The live server confirms subscribe/unsubscribe with { id, code: "200" }.
    server.sendText(JSON.stringify({ id: 'sub-1', code: '200' }));
    server.sendText(
      JSON.stringify({
        event_type: 'account_state_event',
        event_time: 't',
        payload: { account_state: { balance: '1', equity: '1', used_margin: '0' } },
      }),
    );
    await sleep(50);

    assert.equal(errors.length, 0);
    assert.equal(events.length, 1);
    assert.equal(events[0].event_type, 'account_state_event');
    stream.close();
  } finally {
    await server.close();
  }
});

test('active subscriptions are resubscribed after reconnect', async () => {
  const server = await startFakeWsServer();
  try {
    const stream = new EventsStream({
      apiKey: 'exnsk-test',
      privateKey: keys.privateKey,
      host: `http://127.0.0.1:${server.port}`,
      accountId: '7',
      reconnect: { enabled: true, initialDelayMs: 20, maxDelayMs: 50 },
    });
    const reconnects: { attempt: number; delayMs: number }[] = [];
    stream.on('reconnect', (info: { attempt: number; delayMs: number }) =>
      reconnects.push(info),
    );
    await stream.connect();

    const t1 = server.nextText();
    stream.subscribeTransactions();
    await t1;
    const t2 = server.nextText();
    stream.subscribeHmr(['XAUUSD']);
    await t2;
    assert.equal(server.getConnectionCount(), 1);

    // Drop the connection; the stream should reconnect and resubscribe.
    server.destroyClientSocket();
    const firstAfterReconnect = server.nextText();
    const secondAfterReconnect = server.nextText();

    const resub1 = JSON.parse(await firstAfterReconnect) as { subscribe: object };
    const resub2 = JSON.parse(await secondAfterReconnect) as { subscribe: object };
    assert.deepEqual(resub1.subscribe, { event: 'transactions' });
    assert.deepEqual(resub2.subscribe, { event: 'hmr', instruments: ['XAUUSD'] });
    assert.ok(server.getConnectionCount() >= 2);
    assert.ok(stream.isConnected);
    assert.equal(reconnects.length, 1);
    assert.equal(reconnects[0].attempt, 1);
    assert.equal(reconnects[0].delayMs, 20);
    stream.close();
  } finally {
    await server.close();
  }
});

test('reconnect stops after retries are exhausted', async () => {
  const server = await startFakeWsServer();
  try {
    const stream = new EventsStream({
      apiKey: 'exnsk-test',
      privateKey: keys.privateKey,
      host: `http://127.0.0.1:${server.port}`,
      accountId: '7',
      reconnect: { enabled: true, initialDelayMs: 5, maxRetries: 1 },
    });
    const errors: Error[] = [];
    stream.on('error', (err: Error) => errors.push(err));
    await stream.connect();

    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      stream.on('close', resolve),
    );
    // Stop accepting new connections, then drop the active socket.
    // The single allowed retry now fails at the handshake and the stream
    // gives up with a final error and close event.
    await server.close();
    server.destroyClientSocket();
    const info = await closed;
    assert.equal(info.code, 1006);
    assert.match(info.reason, /exhausted|failed/);
    assert.ok(errors.length >= 1);
    assert.equal(stream.isConnected, false);
  } finally {
    await server.close();
  }
});

test('explicit close does not reconnect', async () => {
  const server = await startFakeWsServer();
  try {
    const stream = eventsStream(server);
    await stream.connect();
    const closed = new Promise<void>((resolve) =>
      stream.on('close', () => resolve()),
    );
    stream.close();
    await closed;
    const countAfterClose = server.getConnectionCount();
    await sleep(100);
    assert.equal(server.getConnectionCount(), countAfterClose);
    assert.equal(stream.isConnected, false);
  } finally {
    await server.close();
  }
});

test('ticks stream subscribes with the documented payload and emits ticks', async () => {
  const server = await startFakeWsServer();
  try {
    const stream = ticksStream(server, '55');
    const ticks: WSTick[] = [];
    stream.on('tick', (tick: WSTick) => ticks.push(tick));
    await stream.connect();

    assert.equal(
      server.getHandshakePath(),
      '/v1/server-events/accounts/55/ws/ticks',
    );

    const sub = server.nextText();
    stream.subscribe(['XAUUSD', 'EURUSD']);
    const command = JSON.parse(await sub) as {
      id: string;
      subscribe: { event: string; instruments: string[] };
    };
    assert.equal(typeof command.id, 'string');
    assert.deepEqual(command.subscribe, {
      event: 'ticks',
      instruments: ['XAUUSD', 'EURUSD'],
    });

    server.sendText(
      JSON.stringify({
        instrument: 'XAUUSD',
        bid: 2310.12,
        ask: 2310.32,
        timestamp: '2026-03-16T12:54:30.123+00:00',
      }),
    );
    await sleep(50);
    assert.equal(ticks.length, 1);
    assert.equal(ticks[0].instrument, 'XAUUSD');
    assert.equal(ticks[0].bid, 2310.12);
    stream.close();
  } finally {
    await server.close();
  }
});
