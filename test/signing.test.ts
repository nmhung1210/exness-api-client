import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHash,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import {
  EMPTY_BODY_HASH,
  SIGN_VERSION,
  assertIdempotencyKey,
  buildSignedData,
  buildSignedHeaders,
  computeBodyHash,
  generateIdempotencyKey,
  isValidIdempotencyKey,
  parseEd25519PrivateKey,
  toBase64Url,
} from '../src/signing.js';

/** Deterministic test keypair. */
export const testKeys = generateKeyPairSync('ed25519');
export const testPem = testKeys.privateKey
  .export({ type: 'pkcs8', format: 'pem' })
  .toString();
export const testSeedBase64 = Buffer.from(
  testKeys.privateKey.export({ format: 'jwk' }).d!,
  'base64url',
).toString('base64');
export const testSeedHex = Buffer.from(
  testKeys.privateKey.export({ format: 'jwk' }).d!,
  'base64url',
).toString('hex');

test('empty body hash matches the documented constant', () => {
  assert.equal(computeBodyHash(undefined), EMPTY_BODY_HASH);
  assert.equal(computeBodyHash(''), EMPTY_BODY_HASH);
  assert.equal(computeBodyHash(Buffer.alloc(0)), EMPTY_BODY_HASH);
  assert.equal(
    EMPTY_BODY_HASH,
    '47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU',
  );
});

test('computeBodyHash hashes the exact body bytes', () => {
  const body = JSON.stringify({ instrument: 'EURUSD', side: 'buy' });
  const expected = createHash('sha256').update(body).digest('base64url');
  assert.equal(computeBodyHash(body), expected);
});

test('buildSignedData produces the documented payload shape', () => {
  const data = buildSignedData({
    apiKey: 'exnsk-live-example',
    idempotencyKey: 'order-20260316-0001',
    method: 'POST',
    path: '/v1/trading/accounts/123456789/orders',
    bodyHash: EMPTY_BODY_HASH,
    timestamp: 1773656070123,
  });
  const payload = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
  assert.deepEqual(payload, {
    api_key: 'exnsk-live-example',
    idempotency_key: 'order-20260316-0001',
    timestamp: 1773656070123,
    sign_version: SIGN_VERSION,
    method: 'POST',
    path: '/v1/trading/accounts/123456789/orders',
    body_hash: EMPTY_BODY_HASH,
  });
});

test('buildSignedHeaders signs the payload bytes verifiable with the public key', () => {
  const headers = buildSignedHeaders({
    privateKey: testKeys.privateKey,
    apiKey: 'exnsk-key',
    idempotencyKey: '',
    method: 'GET',
    path: '/v1/configuration/accounts/123456789/account',
    bodyHash: EMPTY_BODY_HASH,
    timestamp: 1773656070123,
  });

  assert.equal(headers['EXN-API-KEY'], 'exnsk-key');
  assert.equal(headers['EXN-IDEMPOTENCY-KEY'], '');
  assert.equal(headers['EXN-TIMESTAMP'], '1773656070123');
  assert.equal(headers['EXN-SIGN-VERSION'], '1');

  // EXN-DATA is base64url without padding and decodes to the signed payload.
  assert.ok(!headers['EXN-DATA']!.includes('='));
  const decoded = Buffer.from(headers['EXN-DATA']!, 'base64url');
  const payload = JSON.parse(decoded.toString('utf8')) as Record<string, unknown>;
  assert.equal(payload['method'], 'GET');
  assert.equal(payload['idempotency_key'], '');
  assert.equal(payload['path'], '/v1/configuration/accounts/123456789/account');

  // EXN-SIGN verifies against the public key over the decoded payload bytes.
  assert.ok(!headers['EXN-SIGN']!.includes('='));
  const signature = Buffer.from(headers['EXN-SIGN']!, 'base64url');
  const ok = cryptoVerify(
    null,
    decoded,
    testKeys.publicKey,
    signature,
  );
  assert.equal(ok, true);
});

test('toBase64Url omits padding', () => {
  assert.equal(toBase64Url(Buffer.from('a')), 'YQ');
  const encoded = toBase64Url(Buffer.alloc(2));
  assert.ok(!encoded.includes('='));
  assert.match(encoded, /^[\w-]+$/);
});

test('parseEd25519PrivateKey accepts PEM, base64 seed, and hex seed', () => {
  const message = Buffer.from('same message');
  const expected = cryptoSign(null, message, testKeys.privateKey);

  for (const [label, key] of [
    ['pem', parseEd25519PrivateKey(testPem)],
    ['base64-seed', parseEd25519PrivateKey(testSeedBase64)],
    ['base64url-seed', parseEd25519PrivateKey(
      testSeedBase64.replace(/\+/g, '-').replace(/\//g, '_'),
    )],
    ['hex-seed', parseEd25519PrivateKey(testSeedHex)],
  ] as const) {
    const actual = cryptoSign(null, message, key);
    assert.ok(actual.equals(expected), `${label} produced a different key`);
  }
});

test('parseEd25519PrivateKey rejects invalid input', () => {
  assert.throws(() => parseEd25519PrivateKey('not a key'), TypeError);
  assert.throws(() => parseEd25519PrivateKey('AAAA'), TypeError);
  // A valid but non-Ed25519 PEM.
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaPem = rsa.privateKey
    .export({ type: 'pkcs1', format: 'pem' })
    .toString();
  assert.throws(() => parseEd25519PrivateKey(rsaPem), TypeError);
});

test('generated idempotency keys satisfy the documented constraints', () => {
  for (let i = 0; i < 20; i++) {
    const key = generateIdempotencyKey();
    assert.ok(key.length >= 5 && key.length <= 128);
    assert.ok(isValidIdempotencyKey(key), `invalid key generated: ${key}`);
  }
});

test('idempotency key validation matches the documented pattern', () => {
  assert.ok(isValidIdempotencyKey('abc12'));
  assert.ok(isValidIdempotencyKey('A.b_c-d~e'));
  assert.ok(isValidIdempotencyKey('x'.repeat(128)));
  assert.ok(!isValidIdempotencyKey('abcd')); // too short
  assert.ok(!isValidIdempotencyKey('x'.repeat(129))); // too long
  assert.ok(!isValidIdempotencyKey('bad key')); // space not allowed
  assert.ok(!isValidIdempotencyKey('këy')); // non-ASCII not allowed

  assert.doesNotThrow(() => assertIdempotencyKey('valid-key'));
  assert.throws(() => assertIdempotencyKey('bad key'), TypeError);
});
