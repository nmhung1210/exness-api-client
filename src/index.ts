/**
 * exness-api-client — zero-dependency TypeScript client for the Exness
 * Trader API.
 *
 * @module
 */

export { ExnessClient, type ExnessClientOptions } from './client.js';
export {
  ExnessApiError,
  ExnessWsError,
  isExnessApiError,
} from './errors.js';
export type { Transport, QueryValue } from './http.js';
export { buildQueryString, joinUrl, toIsoDateTime } from './http.js';
export {
  EMPTY_BODY_HASH,
  SIGN_VERSION,
  assertIdempotencyKey,
  buildSignedData,
  buildSignedHeaders,
  computeBodyHash,
  generateIdempotencyKey,
  isValidIdempotencyKey,
  parseEd25519PrivateKey,
  signPayload,
  toBase64Url,
  type SignedDataPayload,
} from './signing.js';
export {
  FrameParser,
  Opcode,
  encodeClientFrame,
  type WsFrame,
} from './ws/frames.js';
export {
  WsConnection,
  buildWsHandshakeHeaders,
  buildWsUrl,
  type CloseInfo,
} from './ws/connection.js';
export {
  BaseStream,
  type BaseStreamOptions,
  type ReconnectOptions,
} from './ws/stream-base.js';
export {
  EventsStream,
  type EventsStreamOptions,
} from './ws/events-stream.js';
export { TicksStream, type TicksStreamOptions } from './ws/ticks-stream.js';
export type * from './types.js';
