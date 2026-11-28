import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeClientFrame,
  FrameParser,
  Opcode,
} from '../src/ws/frames.js';
import { randomBytes } from 'node:crypto';

/** Decodes a masked client frame (test helper). */
function decodeClientFrame(frame: Buffer): {
  opcode: number;
  payload: Buffer;
  maskKey: Buffer;
} {
  const opcode = frame[0] & 0x0f;
  assert.equal(frame[1] & 0x80, 0x80, 'client frames must be masked');
  const length = frame[1] & 0x7f;
  let headerLength = 2;
  let payloadLength = length;
  if (length === 126) {
    payloadLength = frame.readUInt16BE(2);
    headerLength = 4;
  } else if (length === 127) {
    payloadLength = Number(frame.readBigUInt64BE(2));
    headerLength = 10;
  }
  const maskKey = frame.subarray(headerLength, headerLength + 4);
  const masked = frame.subarray(headerLength + 4, headerLength + 4 + payloadLength);
  const payload = Buffer.allocUnsafe(masked.length);
  for (let i = 0; i < masked.length; i++) {
    payload[i] = masked[i] ^ maskKey[i & 3];
  }
  return { opcode, payload, maskKey };
}

test('encodeClientFrame masks small payloads (7-bit length)', () => {
  const maskKey = randomBytes(4);
  const payload = Buffer.from('hello');
  const frame = encodeClientFrame(Opcode.TEXT, payload, maskKey);
  const decoded = decodeClientFrame(frame);
  assert.equal(decoded.opcode, Opcode.TEXT);
  assert.ok(decoded.payload.equals(payload));
  assert.ok(decoded.maskKey.equals(maskKey));
  assert.equal(frame[0] & 0x80, 0x80, 'FIN must be set');
});

test('encodeClientFrame uses 16-bit length for medium payloads', () => {
  const maskKey = randomBytes(4);
  const payload = randomBytes(700);
  const frame = encodeClientFrame(Opcode.BINARY, payload, maskKey);
  assert.equal(frame[1] & 0x7f, 126);
  assert.equal(frame.readUInt16BE(2), 700);
  const decoded = decodeClientFrame(frame);
  assert.ok(decoded.payload.equals(payload));
});

test('encodeClientFrame uses 64-bit length for large payloads', () => {
  const maskKey = randomBytes(4);
  const payload = randomBytes(70_000);
  const frame = encodeClientFrame(Opcode.BINARY, payload, maskKey);
  assert.equal(frame[1] & 0x7f, 127);
  assert.equal(Number(frame.readBigUInt64BE(2)), 70_000);
  const decoded = decodeClientFrame(frame);
  assert.ok(decoded.payload.equals(payload));
});

test('FrameParser parses server frames across arbitrary chunk boundaries', () => {
  const parser = new FrameParser();
  const payload = Buffer.from(JSON.stringify({ event_type: 'transaction_event' }), 'utf8');

  // Build an unmasked server frame manually.
  const frame = Buffer.concat([
    Buffer.from([0x81, payload.length]),
    payload,
  ]);

  // Feed one byte at a time.
  const frames: unknown[] = [];
  for (const byte of frame) {
    frames.push(...parser.push(Buffer.from([byte])));
  }
  assert.equal(frames.length, 1);
  const parsed = frames[0] as { opcode: Opcode; payload: Buffer; fin: boolean };
  assert.equal(parsed.opcode, Opcode.TEXT);
  assert.equal(parsed.fin, true);
  assert.equal(parsed.payload.toString('utf8'), payload.toString('utf8'));
});

test('FrameParser parses successive frames from one chunk', () => {
  const parser = new FrameParser();
  const a = Buffer.from([0x81, 3, ...Buffer.from('abc')]);
  const b = Buffer.from([0x81, 3, ...Buffer.from('def')]);
  const frames = parser.push(Buffer.concat([a, b]));
  assert.equal(frames.length, 2);
  assert.equal(frames[0]!.payload.toString(), 'abc');
  assert.equal(frames[1]!.payload.toString(), 'def');
});

test('FrameParser parses 16-bit and 64-bit lengths', () => {
  const parser = new FrameParser();
  const medium = randomBytes(300);
  const mediumFrame = Buffer.concat([
    Buffer.from([0x82, 126]),
    (() => {
      const b = Buffer.alloc(2);
      b.writeUInt16BE(medium.length);
      return b;
    })(),
    medium,
  ]);
  const large = randomBytes(70_000);
  const largeFrame = Buffer.concat([
    Buffer.from([0x82, 127]),
    (() => {
      const b = Buffer.alloc(8);
      b.writeBigUInt64BE(BigInt(large.length));
      return b;
    })(),
    large,
  ]);
  const frames = parser.push(Buffer.concat([mediumFrame, largeFrame]));
  assert.equal(frames.length, 2);
  assert.ok(frames[0]!.payload.equals(medium));
  assert.ok(frames[1]!.payload.equals(large));
});

test('FrameParser rejects masked server frames', () => {
  const parser = new FrameParser();
  assert.throws(() => parser.push(Buffer.from([0x81, 0x85, 1, 2, 3, 4, 5])));
});

test('FrameParser enforces max payload size', () => {
  const parser = new FrameParser(100);
  const header = Buffer.alloc(10);
  header[0] = 0x82;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(1000), 2);
  assert.throws(() => parser.push(header));
});
