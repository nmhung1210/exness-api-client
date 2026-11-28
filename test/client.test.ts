import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { ExnessClient } from '../src/client.js';
import { ExnessApiError } from '../src/errors.js';
import type { Transport } from '../src/http.js';

const keys = generateKeyPairSync('ed25519');
const PEM = keys.privateKey
  .export({ type: 'pkcs8', format: 'pem' })
  .toString();

interface Call {
  url: string;
  method?: string;
  body?: string;
  headers: Record<string, string>;
}

function fakeTransport(
  handler: (call: Call) => unknown,
): { transport: Transport; calls: Call[] } {
  const calls: Call[] = [];
  const transport: Transport = (url, init) => {
    const call: Call = {
      url,
      method: init.method,
      body: typeof init.body === 'string' ? init.body : undefined,
      headers: init.headers as Record<string, string>,
    };
    calls.push(call);
    return Promise.resolve(
      new Response(JSON.stringify(handler(call) ?? {}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { transport, calls };
}

function makeClient(transport: Transport, accessPoint = 'https://ap.example.com') {
  return new ExnessClient({
    apiKey: 'exnsk-test',
    privateKey: PEM,
    accessPoint,
    transport,
  });
}

test('constructor validates required options', () => {
  assert.throws(
    () =>
      new ExnessClient({
        apiKey: '',
        privateKey: PEM,
        accessPoint: 'https://ap.example.com',
      }),
    TypeError,
  );
  assert.throws(
    () =>
      new ExnessClient({
        apiKey: 'exnsk-test',
        privateKey: 'garbage',
        accessPoint: 'https://ap.example.com',
      }),
    TypeError,
  );
  assert.throws(
    () =>
      new ExnessClient({
        apiKey: 'exnsk-test',
        privateKey: PEM,
      }),
    /gatewayUrl|accessPoint/,
  );
});

test('REST GET methods hit the documented paths with signed GET headers', async () => {
  const { transport, calls } = fakeTransport(() => ({ ok: true }));
  const client = makeClient(transport);

  await client.getAccountDetails('123');
  await client.getAvailableInstruments('123');
  await client.getInstrumentConditions('123', 'EURUSD');
  await client.getLimits('123');
  await client.getTradingSnapshot('123');
  await client.getOperationStatus('123', '789');

  const paths = calls.map((call) => new URL(call.url).pathname);
  assert.deepEqual(paths, [
    '/v1/configuration/accounts/123/account',
    '/v1/configuration/accounts/123/instruments',
    '/v1/configuration/accounts/123/instruments/EURUSD/conditions',
    '/v1/configuration/accounts/123/limits',
    '/v1/trading/accounts/123/snapshot',
    '/v1/trading/accounts/123/operations/789',
  ]);
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.headers['EXN-IDEMPOTENCY-KEY'], '');
    assert.equal(call.url.startsWith('https://ap.example.com/'), true);
  }
});

test('getCandleHistory builds the documented query string', async () => {
  const { transport, calls } = fakeTransport(() => ({ candles: [] }));
  const client = makeClient(transport);

  await client.getCandleHistory('123', {
    instrument: 'EURUSD',
    timeframe: 'M15',
    from: new Date('2026-03-16T12:00:00.000Z'),
    count: -100,
  });
  const query1 = new URL(calls[0].url).search;
  assert.equal(
    query1,
    '?instrument=EURUSD&timeframe=M15&from=2026-03-16T12%3A00%3A00.000Z&count=-100',
  );

  await client.getCandleHistory('123', {
    instrument: 'XAUUSD',
    timeframe: 'S1',
    from: '2026-03-16T12:00:00+00:00',
    to: '2026-03-16T13:00:00+00:00',
    price_type: 'both',
  });
  const query2 = new URL(calls[1].url).search;
  assert.equal(query2.startsWith('?instrument=XAUUSD&price_type=both&timeframe=S1&from='), true);
  assert.ok(query2.includes('to=2026-03-16T13%3A00%3A00%2B00%3A00'), query2);
});

test('history methods build documented queries', async () => {
  const { transport, calls } = fakeTransport(() => ({ items: [] }));
  const client = makeClient(transport);

  await client.getOrdersHistory('123', {
    from: '2026-01-01T00:00:00Z',
    to: '2026-02-01T00:00:00Z',
    limit: 200,
    order_state: 'filled',
    instrument: 'EURUSD',
  });
  const q = new URLSearchParams(new URL(calls[0].url).search);
  assert.equal(q.get('from'), '2026-01-01T00:00:00Z');
  assert.equal(q.get('to'), '2026-02-01T00:00:00Z');
  assert.equal(q.get('limit'), '200');
  assert.equal(q.get('order_state'), 'filled');
  assert.equal(q.get('instrument'), 'EURUSD');

  await client.getDealsHistory('123', { cursor: 'opaque-token', limit: 50 });
  const q2 = new URLSearchParams(new URL(calls[1].url).search);
  assert.equal(q2.get('cursor'), 'opaque-token');
  assert.equal(q2.get('limit'), '50');
  assert.equal(new URL(calls[1].url).pathname, '/v1/history/accounts/123/deals');
});

test('mutating methods use documented paths, bodies, and idempotency keys', async () => {
  const { transport, calls } = fakeTransport(() => ({
    operation_id: '1',
    status: 'accepted',
  }));
  const client = makeClient(transport);

  const order = {
    instrument: 'EURUSD',
    side: 'buy' as const,
    type: 'limit' as const,
    volume: '0.1',
    price: '1.0800',
  };
  await client.placePendingOrder('123', order, 'idem-order-1');
  await client.modifyOrder('123', '77', { price: '1.0900' }, 'idem-modify-1');
  await client.cancelPendingOrder('123', '77', 'idem-cancel-1');
  await client.openPosition(
    '123',
    { instrument: 'EURUSD', side: 'buy', volume: '0.1' },
    'idem-open-1',
  );
  await client.closePosition(
    '123',
    '88',
    { volume: '0.05', price: '1.0700', deviation: '2.5', close_by_position_id: '99' },
    'idem-close-1',
  );

  assert.deepEqual(
    calls.map((call) => [call.method, new URL(call.url).pathname]),
    [
      ['POST', '/v1/trading/accounts/123/orders'],
      ['PATCH', '/v1/trading/accounts/123/orders/77'],
      ['DELETE', '/v1/trading/accounts/123/orders/77'],
      ['POST', '/v1/trading/accounts/123/positions'],
      ['DELETE', '/v1/trading/accounts/123/positions/88'],
    ],
  );

  assert.deepEqual(JSON.parse(calls[0].body!), order);
  assert.deepEqual(JSON.parse(calls[1].body!), { price: '1.0900' });

  const closeQuery = new URLSearchParams(new URL(calls[4].url).search);
  assert.equal(closeQuery.get('volume'), '0.05');
  assert.equal(closeQuery.get('price'), '1.0700');
  assert.equal(closeQuery.get('deviation'), '2.5');
  assert.equal(closeQuery.get('close_by_position_id'), '99');

  const expectedKeys = [
    'idem-order-1',
    'idem-modify-1',
    'idem-cancel-1',
    'idem-open-1',
    'idem-close-1',
  ];
  assert.deepEqual(
    calls.map((call) => call.headers['EXN-IDEMPOTENCY-KEY']),
    expectedKeys,
  );
});

test('mutating methods auto-generate a valid idempotency key', async () => {
  const { transport, calls } = fakeTransport(() => ({ status: 'accepted' }));
  const client = makeClient(transport);

  await client.openPosition('123', {
    instrument: 'EURUSD',
    side: 'buy',
    volume: '0.1',
  });
  const key = calls[0].headers['EXN-IDEMPOTENCY-KEY'];
  assert.match(key, /^[A-Za-z0-9._~-]{5,128}$/);
  // The signed payload echoes the header value.
  const payload = JSON.parse(
    Buffer.from(calls[0].headers['EXN-DATA'], 'base64url').toString('utf8'),
  ) as Record<string, string>;
  assert.equal(payload.idempotency_key, key);
});

test('invalid idempotency keys are rejected before any request is sent', async () => {
  const { transport, calls } = fakeTransport(() => ({}));
  const client = makeClient(transport);

  await assert.rejects(
    client.openPosition(
      '123',
      { instrument: 'EURUSD', side: 'buy', volume: '0.1' },
      'bad key!',
    ),
    TypeError,
  );
  assert.equal(calls.length, 0);
});

test('resolveAccessPoint signs the discovery request and caches the result', async () => {
  const { transport, calls } = fakeTransport((call) => {
    if (call.url.includes('/v1/trading/access-point')) {
      assert.equal(new URLSearchParams(new URL(call.url).search).get('account_id'), '123');
      return { access_point: 'https://ap-abc.exness.com/', account_id: '123' };
    }
    return {};
  });
  const client = new ExnessClient({
    apiKey: 'exnsk-test',
    privateKey: PEM,
    gatewayUrl: 'https://gw.example.com',
    transport,
  });

  const ap = await client.resolveAccessPoint('123');
  assert.equal(ap, 'https://ap-abc.exness.com');

  // Cached: second resolution makes no additional discovery request.
  const ap2 = await client.resolveAccessPoint('123');
  assert.equal(ap2, 'https://ap-abc.exness.com');
  assert.equal(
    calls.filter((call) => call.url.includes('/v1/trading/access-point')).length,
    1,
  );

  // Subsequent trading requests use the resolved Access Point.
  await client.getAccountDetails('123');
  assert.equal(
    calls.at(-1)!.url,
    'https://ap-abc.exness.com/v1/configuration/accounts/123/account',
  );
  assert.equal(
    calls[0].url.startsWith('https://gw.example.com/v1/trading/access-point'),
    true,
  );
});

test('resolveAccessPoint fails without a gatewayUrl', async () => {
  // A client configured with a fixed accessPoint cannot perform discovery.
  const { transport } = fakeTransport(() => ({}));
  const client = new ExnessClient({
    apiKey: 'exnsk-test',
    privateKey: PEM,
    accessPoint: 'https://ap.example.com',
    transport,
  });
  await assert.rejects(client.resolveAccessPoint('123'), ExnessApiError);
});

test('setAccessPoint overrides discovery', async () => {
  const { transport, calls } = fakeTransport(() => ({ account_id: '123' }));
  const client = makeClient(transport);
  client.setAccessPoint('123', 'https://manual.exness.com/');
  await client.getAccountDetails('123');
  assert.equal(
    calls[0].url,
    'https://manual.exness.com/v1/configuration/accounts/123/account',
  );
});
