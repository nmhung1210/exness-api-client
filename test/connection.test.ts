import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { WsConnection, buildWsHandshakeHeaders, buildWsUrl } from '../src/ws/connection.js';
import { startFakeWsServer, type FakeWsServer } from './helpers/ws-server.js';

const keys = generateKeyPairSync('ed25519');

async function withServer(
  fn: (server: FakeWsServer) => Promise<void>,
  rejectHandshake = false,
): Promise<void> {
  const server = await startFakeWsServer(rejectHandshake);
  try {
    await fn(server);
  } finally {
    await server.close();
  }
}

test('handshake carries signed EXN headers and Sec-WebSocket-Key', async () => {
  await withServer(async (server) => {
    const connection = new WsConnection({
      url: `ws://127.0.0.1:${server.port}/v1/server-events/accounts/1/ws/events`,
      headers: buildWsHandshakeHeaders({
        apiKey: 'exnsk-test',
        privateKey: keys.privateKey,
        path: '/v1/server-events/accounts/1/ws/events',
      }),
    });
    const messages: string[] = [];
    connection.on('message', (text: string) => messages.push(text));
    await connection.connect();

    const headers = server.getHandshakeHeaders();
    assert.equal(
      server.getHandshakePath(),
      '/v1/server-events/accounts/1/ws/events',
    );
    assert.equal(headers['exn-api-key'], 'exnsk-test');
    assert.equal(headers['exn-idempotency-key'], '');
    assert.equal(headers['exn-sign-version'], '1');
    assert.ok(headers['exn-data']);
    assert.ok(headers['exn-sign']);
    assert.ok(headers['sec-websocket-key']);

    // The signed payload path matches the connection path exactly.
    const payload = JSON.parse(
      Buffer.from(String(headers['exn-data']), 'base64url').toString('utf8'),
    ) as Record<string, string>;
    assert.equal(payload['method'], 'GET');
    assert.equal(payload['path'], '/v1/server-events/accounts/1/ws/events');
    assert.equal(payload['idempotency_key'], '');

    server.sendText('{"event_type":"account_state_event"}');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(messages, ['{"event_type":"account_state_event"}']);
    connection.close();
  });
});

test('rejected handshakes reject the connect() promise', async () => {
  await withServer(
    async (server) => {
      const connection = new WsConnection({
        url: `ws://127.0.0.1:${server.port}/path`,
      });
      await assert.rejects(connection.connect(), /HTTP 401/);
    },
    true,
  );
});

test('client text frames arrive masked and are received by the server', async () => {
  await withServer(async (server) => {
    const connection = new WsConnection({
      url: `ws://127.0.0.1:${server.port}/events`,
    });
    await connection.connect();
    const received = server.nextText();
    connection.sendText('{"subscribe":{"event":"transactions"}}');
    assert.equal(await received, '{"subscribe":{"event":"transactions"}}');
    connection.close();
  });
});

test('server pings are answered with pongs carrying the same payload', async () => {
  await withServer(async (server) => {
    const connection = new WsConnection({
      url: `ws://127.0.0.1:${server.port}/events`,
    });
    await connection.connect();
    const pong = server.nextPong();
    server.sendPing(Buffer.from('payload-123'));
    const receivedPong = await pong;
    assert.equal(receivedPong.toString('utf8'), 'payload-123');
    connection.close();
  });
});

test('fragmented text messages are reassembled in order', async () => {
  await withServer(async (server) => {
    const connection = new WsConnection({
      url: `ws://127.0.0.1:${server.port}/events`,
    });
    const messages: string[] = [];
    connection.on('message', (text: string) => messages.push(text));
    await connection.connect();

    const full = '{"event_type":"transaction_event","payload":{"deals":[]}}';
    server.sendTextFragmented(full);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(messages, [full]);
    connection.close();
  });
});

test('server close frame produces a close event and echoes a close frame', async () => {
  await withServer(async (server) => {
    const connection = new WsConnection({
      url: `ws://127.0.0.1:${server.port}/events`,
    });
    await connection.connect();
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      connection.on('close', resolve),
    );
    server.closeFromServer(1008, 'policy violation');
    const info = await closed;
    assert.equal(info.code, 1008);
    assert.equal(info.reason, 'policy violation');
    assert.equal(connection.isConnected, false);
  });
});

test('unexpected socket loss produces close code 1006', async () => {
  await withServer(async (server) => {
    const connection = new WsConnection({
      url: `ws://127.0.0.1:${server.port}/events`,
    });
    await connection.connect();
    const closed = new Promise<{ code: number; reason: string }>((resolve) =>
      connection.on('close', resolve),
    );
    server.destroyClientSocket();
    const info = await closed;
    assert.equal(info.code, 1006);
  });
});

test('sendText throws when not connected', () => {
  const connection = new WsConnection({ url: 'ws://localhost/events' });
  assert.throws(() => connection.sendText('x'), /not connected/);
});

test('buildWsUrl maps http schemes and joins paths', () => {
  assert.equal(
    buildWsUrl('https://ap.example.com', '/v1/x'),
    'wss://ap.example.com/v1/x',
  );
  assert.equal(
    buildWsUrl('http://localhost:8080/', '/v1/x'),
    'ws://localhost:8080/v1/x',
  );
  assert.equal(
    buildWsUrl('ap.example.com', '/v1/x'),
    'wss://ap.example.com/v1/x',
  );
});

test('buildWsHandshakeHeaders produces GET-signed headers', () => {
  const headers = buildWsHandshakeHeaders({
    apiKey: 'exnsk-test',
    privateKey: keys.privateKey,
    path: '/v1/server-events/accounts/9/ws/ticks',
  });
  assert.equal(headers['EXN-IDEMPOTENCY-KEY'], '');
  const payload = JSON.parse(
    Buffer.from(headers['EXN-DATA']!, 'base64url').toString('utf8'),
  ) as Record<string, string>;
  assert.equal(payload['method'], 'GET');
  assert.equal(payload['path'], '/v1/server-events/accounts/9/ws/ticks');
  assert.equal(payload['body_hash'], '47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU');
});

test('WsConnection validates the server accept token', async () => {
  // A hand-crafted raw server that returns a wrong Sec-WebSocket-Accept.
  const http = await import('node:http');
  const server = http.createServer();
  server.on('upgrade', (_req, socket) => {
    socket.end(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: definitely-wrong\r\n\r\n',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const connection = new WsConnection({ url: `ws://127.0.0.1:${port}/events` });
  await assert.rejects(connection.connect(), /rejected/);

  await new Promise<void>((resolve) => server.close(() => resolve()));
});
