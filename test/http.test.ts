import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  buildQueryString,
  joinUrl,
  SignedRequestExecutor,
  toIsoDateTime,
  type Transport,
} from '../src/http.js';
import { ExnessApiError } from '../src/errors.js';
import { computeBodyHash, generateIdempotencyKey } from '../src/signing.js';

const keys = generateKeyPairSync('ed25519');

/** Records request (url, init) and replays a scripted Response. */
function recordingTransport(
  respond: (url: string, init: RequestInit) => Response | undefined,
): { transport: Transport; calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const transport: Transport = async (url, init) => {
    calls.push({ url, init });
    const response = respond(url, init);
    if (response === undefined) throw new Error('unexpected request');
    return response;
  };
  return { transport, calls };
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('buildQueryString preserves insertion order and encodes values', () => {
  const query = buildQueryString({
    instrument: 'EURUSD',
    timeframe: 'M15',
    from: '2026-03-16T12:00:00.000Z',
    count: -10,
    omitted: undefined,
    skipped: null,
  });
  assert.equal(
    query,
    'instrument=EURUSD&timeframe=M15&from=2026-03-16T12%3A00%3A00.000Z&count=-10',
  );
});

test('buildQueryString encodes special characters exactly once', () => {
  assert.equal(
    buildQueryString({ cursor: 'a b&c=d' }),
    'cursor=a%20b%26c%3Dd',
  );
});

test('toIsoDateTime converts Date and passes strings through', () => {
  const date = new Date('2026-03-16T12:00:00.000Z');
  assert.equal(toIsoDateTime(date), '2026-03-16T12:00:00.000Z');
  assert.equal(toIsoDateTime('2026-03-16T12:00:00+00:00'), '2026-03-16T12:00:00+00:00');
  assert.equal(toIsoDateTime(undefined), undefined);
});

test('joinUrl joins without duplicating slashes', () => {
  assert.equal(joinUrl('https://host/', '/v1/x'), 'https://host/v1/x');
  assert.equal(joinUrl('https://host', '/v1/x'), 'https://host/v1/x');
  assert.equal(joinUrl('https://host///', '/v1/x'), 'https://host/v1/x');
});

test('executor signs a GET request with empty idempotency key', async () => {
  const { transport, calls } = recordingTransport(() =>
    jsonResponse(200, { limits: {} }),
  );
  const executor = new SignedRequestExecutor({
    apiKey: 'exnsk-key',
    privateKey: keys.privateKey,
    transport,
  });

  const result = await executor.request<{ limits: unknown }>({
    baseUrl: 'https://ap.example.com',
    method: 'GET',
    path: '/v1/configuration/accounts/1/limits',
  });

  assert.deepEqual(result, { limits: {} });
  const call = calls[0]!;
  assert.equal(call.url, 'https://ap.example.com/v1/configuration/accounts/1/limits');
  assert.equal(call.init.method, 'GET');

  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers['EXN-API-KEY'], 'exnsk-key');
  assert.equal(headers['EXN-IDEMPOTENCY-KEY'], '');
  assert.equal(headers['EXN-SIGN-VERSION'], '1');
  assert.ok(headers['EXN-DATA']);
  assert.ok(headers['EXN-SIGN']);
  assert.ok(!headers['Content-Type']);

  // Signed payload matches the transmitted request.
  const payload = JSON.parse(
    Buffer.from(headers['EXN-DATA']!, 'base64url').toString('utf8'),
  ) as Record<string, string>;
  assert.equal(payload['method'], 'GET');
  assert.equal(payload['path'], '/v1/configuration/accounts/1/limits');
  assert.equal(payload['idempotency_key'], '');
  assert.equal(payload['body_hash'], computeBodyHash(undefined));
});

test('executor signs a POST request body hash and idempotency key', async () => {
  const { transport, calls } = recordingTransport(() =>
    jsonResponse(202, { status: 'accepted' }),
  );
  const executor = new SignedRequestExecutor({
    apiKey: 'exnsk-key',
    privateKey: keys.privateKey,
    transport,
  });
  const body = { instrument: 'EURUSD', side: 'buy', volume: '0.1' };

  await executor.request({
    baseUrl: 'https://ap.example.com',
    method: 'POST',
    path: '/v1/trading/accounts/1/orders',
    body,
    idempotencyKey: 'my-key-1',
  });

  const call = calls[0]!;
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.body, JSON.stringify(body));
  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers['EXN-IDEMPOTENCY-KEY'], 'my-key-1');
  assert.equal(headers['Content-Type'], 'application/json');

  const payload = JSON.parse(
    Buffer.from(headers['EXN-DATA']!, 'base64url').toString('utf8'),
  ) as Record<string, string>;
  assert.equal(payload['idempotency_key'], 'my-key-1');
  assert.equal(payload['body_hash'], computeBodyHash(call.init.body as string));
  assert.equal(payload['method'], 'POST');
});

test('executor throws ExnessApiError with business code on API error', async () => {
  const { transport } = recordingTransport(() =>
    jsonResponse(404, { code: 3014, error_message: 'REQUEST_OPERATION_NOT_FOUND' }),
  );
  const executor = new SignedRequestExecutor({
    apiKey: 'exnsk-key',
    privateKey: keys.privateKey,
    transport,
  });

  await assert.rejects(
    executor.request({
      baseUrl: 'https://ap.example.com',
      method: 'GET',
      path: '/v1/trading/accounts/1/operations/99',
    }),
    (err: unknown) => {
      assert.ok(err instanceof ExnessApiError);
      assert.equal(err.httpStatus, 404);
      assert.equal(err.code, 3014);
      assert.equal(err.errorMessage, 'REQUEST_OPERATION_NOT_FOUND');
      assert.match(err.message, /REQUEST_OPERATION_NOT_FOUND/);
      return true;
    },
  );
});

test('executor surfaces retry delay on 429 with retry-after', async () => {
  const { transport } = recordingTransport(() =>
    jsonResponse(
      429,
      { code: 3015, error_message: 'REQUEST_RATE_LIMIT' },
      { 'retry-after': '2' },
    ),
  );
  const executor = new SignedRequestExecutor({
    apiKey: 'exnsk-key',
    privateKey: keys.privateKey,
    transport,
  });

  await assert.rejects(
    executor.request({
      baseUrl: 'https://ap.example.com',
      method: 'GET',
      path: '/v1/configuration/accounts/1/limits',
    }),
    (err: unknown) => {
      assert.ok(err instanceof ExnessApiError);
      assert.equal(err.httpStatus, 429);
      assert.equal(err.retryAfterMs, 2000);
      return true;
    },
  );
});

test('executor handles non-JSON error bodies', async () => {
  const { transport } = recordingTransport(
    () => new Response('<html>bad gateway</html>', { status: 502 }),
  );
  const executor = new SignedRequestExecutor({
    apiKey: 'exnsk-key',
    privateKey: keys.privateKey,
    transport,
  });

  await assert.rejects(
    executor.request({
      baseUrl: 'https://ap.example.com',
      method: 'GET',
      path: '/x',
    }),
    (err: unknown) => {
      assert.ok(err instanceof ExnessApiError);
      assert.equal(err.httpStatus, 502);
      assert.equal(err.body, '<html>bad gateway</html>');
      return true;
    },
  );
});

test('executor wraps transport failures without ExnessApiError of its own', async () => {
  const transport: Transport = async () => {
    throw new Error('ECONNREFUSED');
  };
  const executor = new SignedRequestExecutor({
    apiKey: 'exnsk-key',
    privateKey: keys.privateKey,
    transport,
  });

  await assert.rejects(
    executor.request({
      baseUrl: 'https://ap.example.com',
      method: 'GET',
      path: '/x',
    }),
    (err: unknown) => {
      assert.ok(err instanceof ExnessApiError);
      assert.match(err.message, /ECONNREFUSED/);
      assert.equal(err.httpStatus, 0);
      return true;
    },
  );
});

test('generated idempotency keys are valid', () => {
  const key = generateIdempotencyKey();
  assert.match(key, /^[A-Za-z0-9._~-]{5,128}$/);
});
