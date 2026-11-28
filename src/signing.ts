import {
  createPrivateKey,
  randomUUID,
  sign as cryptoSign,
  createHash,
  type KeyObject,
} from 'node:crypto';

/**
 * Request signing for the Exness Trader API.
 *
 * Signed requests carry `EXN-*` headers:
 * - `EXN-DATA` — base64url-encoded (unpadded) JSON payload describing the
 *   signed request.
 * - `EXN-SIGN` — Ed25519 signature of the decoded `EXN-DATA` payload bytes,
 *   base64url-encoded without padding.
 *
 * The signed payload contains the API key, idempotency key, timestamp,
 * sign version, HTTP method, exact request path with query string, and the
 * SHA-256 hash of the request body.
 */

/** Signature protocol version. The only supported value is `1`. */
export const SIGN_VERSION = 1 as const;

/** SHA-256 of the empty string, base64url-encoded without padding. */
export const EMPTY_BODY_HASH = '47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU';

/** Allowed idempotency key characters: `A-Z a-z 0-9 . _ - ~`. */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._~-]{5,128}$/;

/** Fields of the signed `EXN-DATA` payload. */
export interface SignedDataPayload {
  api_key: string;
  idempotency_key: string;
  timestamp: number;
  sign_version: typeof SIGN_VERSION;
  method: string;
  path: string;
  body_hash: string;
}

/**
 * Parses an Ed25519 private key.
 *
 * Accepted input formats:
 * - a Node.js `KeyObject`
 * - a PEM string (PKCS#8 or PKCS#1)
 * - a base64 / base64url string of the 32-byte seed (43–44 chars)
 * - a base64 / base64url string of the 64-byte private key (86–88 chars;
 *   the first 32 bytes, the seed, are used)
 * - a hex string of the 32-byte seed (64 chars) or 64-byte key (128 chars)
 *
 * @throws `TypeError` when the input is not a valid Ed25519 private key.
 */
export function parseEd25519PrivateKey(input: KeyObject | string): KeyObject {
  if (typeof input !== 'string') {
    assertEd25519KeyObject(input);
    return input;
  }
  const text = input.trim();
  if (text.startsWith('-----BEGIN')) {
    const key = createPrivateKey(text);
    assertEd25519KeyObject(key);
    return key;
  }
  const seed = decodeSeed(text);
  if (seed === undefined) {
    throw new TypeError(
      'Invalid Ed25519 private key: expected a PEM string, or a ' +
        'base64/base64url/hex encoded 32-byte seed',
    );
  }
  return createPrivateKey({
    key: pkcs8DerFromSeed(seed),
    format: 'der',
    type: 'pkcs8',
  });
}

function assertEd25519KeyObject(key: KeyObject): void {
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') {
    throw new TypeError(
      `Expected an Ed25519 private key, got '${key.asymmetricKeyType || key.type}'`,
    );
  }
}

function decodeSeed(text: string): Buffer | undefined {
  const normalized = text.replace(/-/g, '+').replace(/_/g, '/');
  if (/^[0-9a-fA-F]{64}$/.test(text)) {
    return Buffer.from(text, 'hex');
  }
  if (/^[0-9a-fA-F]{128}$/.test(text)) {
    return Buffer.from(text, 'hex').subarray(0, 32);
  }
  if (/^[A-Za-z0-9+/]{42,86}={0,2}$/.test(normalized)) {
    const buf = Buffer.from(normalized, 'base64');
    if (buf.length === 32) return buf;
    if (buf.length === 64) return buf.subarray(0, 32);
  }
  return undefined;
}

/**
 * Wraps a 32-byte Ed25519 seed in an RFC 5958 (PKCS#8) DER structure.
 * OpenSSL derives the matching public key from the seed automatically.
 */
function pkcs8DerFromSeed(seed: Buffer): Buffer {
  // 30 2e                       SEQUENCE, 46 content bytes
  //   02 01 00                  INTEGER 0 (version)
  //   30 05                     SEQUENCE
  //     06 03 2b 65 70          OID 1.3.101.112 (Ed25519)
  //   04 22                     OCTET STRING (34 bytes)
  //     04 20 <32-byte seed>    OCTET STRING: the seed
  const header = Buffer.from([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70,
    0x04, 0x22, 0x04, 0x20,
  ]);
  return Buffer.concat([header, seed]);
}

/** Encodes a buffer as base64url without `=` padding. */
export function toBase64Url(input: Buffer): string {
  return input.toString('base64url');
}

/** Computes the `body_hash` field: SHA-256 of the body, base64url unpadded. */
export function computeBodyHash(body: string | Buffer | undefined): string {
  const data =
    body === undefined || body === ''
      ? Buffer.alloc(0)
      : Buffer.isBuffer(body)
        ? body
        : Buffer.from(body, 'utf8');
  return toBase64Url(createHash('sha256').update(data).digest());
}

/**
 * Builds the signed `EXN-DATA` payload bytes for a request.
 *
 * @param args.apiKey Public API key identifier (`EXN-API-KEY`).
 * @param args.idempotencyKey `EXN-IDEMPOTENCY-KEY` value; must be `''` for
 *        signed GET requests and a 5..128 char key for mutating requests.
 * @param args.method Uppercase HTTP method, e.g. `GET` or `POST`.
 * @param args.path Request path with query string exactly as transmitted.
 * @param args.bodyHash `body_hash` field; defaults to the empty-body hash.
 * @param args.timestamp Unix time in milliseconds; defaults to now.
 * @returns The UTF-8 JSON payload bytes (the bytes signed by `EXN-SIGN`).
 */
export function buildSignedData(args: {
  apiKey: string;
  idempotencyKey: string;
  method: string;
  path: string;
  bodyHash?: string;
  timestamp?: number;
}): Buffer {
  const payload: SignedDataPayload = {
    api_key: args.apiKey,
    idempotency_key: args.idempotencyKey,
    timestamp: args.timestamp ?? Date.now(),
    sign_version: SIGN_VERSION,
    method: args.method.toUpperCase(),
    path: args.path,
    body_hash: args.bodyHash ?? EMPTY_BODY_HASH,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8');
}

/** Signs the given payload bytes with an Ed25519 private key. */
export function signPayload(data: Buffer, privateKey: KeyObject): string {
  return toBase64Url(cryptoSign(null, data, privateKey));
}

/**
 * Builds the complete set of signed `EXN-*` headers for a request.
 *
 * @param args.privateKey Parsed Ed25519 private key (see
 *        {@link parseEd25519PrivateKey}).
 * @param args.apiKey Public API key identifier.
 * @param args.idempotencyKey Empty string for signed GET requests; a 5..128
 *        character key for mutating requests.
 * @param args.method Uppercase HTTP method.
 * @param args.path Request path with query string exactly as transmitted.
 * @param args.bodyHash SHA-256 of the exact request body, base64url unpadded.
 * @param args.timestamp Unix time in milliseconds; defaults to now.
 */
export function buildSignedHeaders(args: {
  privateKey: KeyObject;
  apiKey: string;
  idempotencyKey: string;
  method: string;
  path: string;
  bodyHash?: string;
  timestamp?: number;
}): Record<string, string> {
  const timestamp = args.timestamp ?? Date.now();
  const data = buildSignedData({
    apiKey: args.apiKey,
    idempotencyKey: args.idempotencyKey,
    method: args.method,
    path: args.path,
    bodyHash: args.bodyHash,
    timestamp,
  });
  return {
    'EXN-API-KEY': args.apiKey,
    'EXN-IDEMPOTENCY-KEY': args.idempotencyKey,
    'EXN-TIMESTAMP': String(timestamp),
    'EXN-SIGN-VERSION': String(SIGN_VERSION),
    'EXN-DATA': toBase64Url(data),
    'EXN-SIGN': signPayload(data, args.privateKey),
  };
}

/** Validates an idempotency key (5..128 chars of `[A-Za-z0-9._~-]`). */
export function isValidIdempotencyKey(key: string): boolean {
  return IDEMPOTENCY_KEY_PATTERN.test(key);
}

/** Throws a `TypeError` when the idempotency key is invalid. */
export function assertIdempotencyKey(key: string): void {
  if (!isValidIdempotencyKey(key)) {
    throw new TypeError(
      `Invalid idempotency key: must be 5..128 characters from [A-Za-z0-9._~-], got ${JSON.stringify(key)}`,
    );
  }
}

/**
 * Generates a random idempotency key (a UUID, which fits the allowed
 * character set and length constraints).
 */
export function generateIdempotencyKey(): string {
  return randomUUID();
}
