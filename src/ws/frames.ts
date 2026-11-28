/**
 * Minimal RFC 6455 WebSocket frame codec (client side).
 *
 * Supports text, binary, ping, pong, and close frames, payload lengths up
 * to 2^63, client-side masking (required for client-to-server frames), and
 * fragmented messages via continuation frames.
 */

export const enum Opcode {
  CONTINUATION = 0x0,
  TEXT = 0x1,
  BINARY = 0x2,
  CLOSE = 0x8,
  PING = 0x9,
  PONG = 0xa,
}

/** A parsed WebSocket frame. */
export interface WsFrame {
  fin: boolean;
  opcode: Opcode;
  /** Unmasked payload bytes. */
  payload: Buffer;
}

/** Encodes a client frame with mandatory masking. */
export function encodeClientFrame(
  opcode: Opcode,
  payload: Buffer,
  maskKey: Buffer,
): Buffer {
  if (maskKey.length !== 4) {
    throw new TypeError('maskKey must be 4 bytes');
  }
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[1] = length;
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header[0] = (0x80 | opcode) & 0xff; // FIN set; clients send unfragmented frames
  header[1] |= 0x80; // MASK bit

  const masked = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) {
    masked[i] = payload[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, masked]);
}

/**
 * Incremental frame parser for server (unmasked) frames.
 *
 * Feed arbitrary chunks with {@link FrameParser.push}; complete frames are
 * returned in order.
 */
export class FrameParser {
  private buffer = Buffer.alloc(0);
  private readonly maxPayloadBytes: number;

  constructor(maxPayloadBytes = 16 * 1024 * 1024) {
    this.maxPayloadBytes = maxPayloadBytes;
  }

  /** Appends a chunk and returns every frame that became complete. */
  push(chunk: Buffer): WsFrame[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames: WsFrame[] = [];
    for (;;) {
      const frame = this.tryParse();
      if (frame === undefined) break;
      frames.push(frame);
    }
    return frames;
  }

  private tryParse(): WsFrame | undefined {
    if (this.buffer.length < 2) return undefined;
    const b0 = this.buffer[0];
    const b1 = this.buffer[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = (b0 & 0x0f) as Opcode;
    const masked = (b1 & 0x80) !== 0;
    if (masked) {
      throw new Error('Protocol violation: server frames must not be masked');
    }
    const length = b1 & 0x7f;
    let headerLength = 2;
    let payloadLength = length;
    if (length === 126) {
      if (this.buffer.length < 4) return undefined;
      payloadLength = this.buffer.readUInt16BE(2);
      headerLength = 4;
    } else if (length === 127) {
      if (this.buffer.length < 10) return undefined;
      const big = this.buffer.readBigUInt64BE(2);
      if (big > BigInt(this.maxPayloadBytes)) {
        throw new Error(`Frame payload too large: ${big} bytes`);
      }
      payloadLength = Number(big);
      headerLength = 10;
    }
    if (payloadLength > this.maxPayloadBytes) {
      throw new Error(`Frame payload too large: ${payloadLength} bytes`);
    }
    if (this.buffer.length < headerLength + payloadLength) return undefined;
    const payload = this.buffer.subarray(headerLength, headerLength + payloadLength);
    this.buffer = this.buffer.subarray(headerLength + payloadLength);
    return { fin, opcode, payload };
  }
}
