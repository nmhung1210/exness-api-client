import http from 'node:http';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Minimal masked-frame parser (for client→server frames on the test server). */
class MaskedFrameParser {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): Array<{ opcode: number; payload: Buffer }> {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const frames: Array<{ opcode: number; payload: Buffer }> = [];
    for (;;) {
      if (this.buffer.length < 2) break;
      const opcode = this.buffer[0] & 0x0f;
      const masked = (this.buffer[1] & 0x80) !== 0;
      const length = this.buffer[1] & 0x7f;
      let headerLength = 2;
      let payloadLength = length;
      if (length === 126) {
        if (this.buffer.length < 4) break;
        payloadLength = this.buffer.readUInt16BE(2);
        headerLength = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) break;
        payloadLength = Number(this.buffer.readBigUInt64BE(2));
        headerLength = 10;
      }
      const maskLength = masked ? 4 : 0;
      if (this.buffer.length < headerLength + maskLength + payloadLength) break;
      const maskKey = this.buffer.subarray(headerLength, headerLength + 4);
      const raw = this.buffer.subarray(
        headerLength + maskLength,
        headerLength + maskLength + payloadLength,
      );
      const payload = Buffer.allocUnsafe(raw.length);
      for (let i = 0; i < raw.length; i++) {
        payload[i] = raw[i] ^ maskKey[i & 3];
      }
      this.buffer = this.buffer.subarray(
        headerLength + maskLength + payloadLength,
      );
      frames.push({ opcode, payload });
    }
    return frames;
  }
}

/** Encodes a server (unmasked) frame. */
export function encodeServerFrame(
  opcode: number,
  payload: Buffer,
  fin = true,
): Buffer {
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = payload.length;
  } else if (payload.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  header[0] = ((fin ? 0x80 : 0) | opcode) & 0xff;
  return Buffer.concat([header, payload]);
}

export interface FakeWsServer {
  port: number;
  /** Handshake headers of the most recent connection. */
  getHandshakeHeaders(): Record<string, string | string[] | undefined>;
  /** Handshake path (with query) of the most recent connection. */
  getHandshakePath(): string;
  /** Number of accepted upgrades. */
  getConnectionCount(): number;
  /** Text frames received from the client, in order. */
  receivedTexts: string[];
  close(): Promise<void>;
  sendText(text: string): void;
  sendTextFragmented(text: string): void;
  sendPing(payload?: Buffer): void;
  /** Sends a close frame to the client and ends the socket. */
  closeFromServer(code: number, reason?: string): void;
  /** Abruptly destroys the client socket without a close frame. */
  destroyClientSocket(): void;
  /** Resolves on the next text frame from the client. */
  nextText(): Promise<string>;
  /** Resolves when the next pong frame arrives; yields its payload. */
  nextPong(): Promise<Buffer>;
  /** Whether a client connection is currently open. */
  hasClient(): boolean;
  /** Emitted 'connection' for each accepted upgrade. */
  on(event: 'connection', listener: () => void): EventEmitter;
}

export async function startFakeWsServer(
  rejectHandshake = false,
): Promise<FakeWsServer> {
  const emitter = new EventEmitter();
  const server = http.createServer((_req, res) => {
    res.writeHead(404).end();
  });
  const state: {
    socket: import('node:stream').Duplex | null;
    headers: Record<string, string | string[] | undefined>;
    path: string;
  } = { socket: null, headers: {}, path: '' };

  const textWaiters: Array<(text: string) => void> = [];
  const pongWaiters: Array<(payload: Buffer) => void> = [];
  let receivedTexts: string[] = [];
  let connectionCount = 0;

  server.on('upgrade', (req, socket, head) => {
    connectionCount += 1;
    state.socket = socket;
    state.headers = req.headers;
    state.path = req.url ?? '';
    if (rejectHandshake) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    const accept = createHash('sha1')
      .update(`${String(key)}${WS_GUID}`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    if (head.length > 0) socket.emit('data', head);

    const parser = new MaskedFrameParser();
    socket.on('data', (chunk: Buffer) => {
      for (const frame of parser.push(chunk)) {
        if (frame.opcode === 0x1) {
          const text = frame.payload.toString('utf8');
          receivedTexts.push(text);
          const waiter = textWaiters.shift();
          waiter?.(text);
        } else if (frame.opcode === 0xa) {
          const waiter = pongWaiters.shift();
          waiter?.(frame.payload);
        }
      }
    });
    socket.on('close', () => {
      if (state.socket === socket) state.socket = null;
    });
    emitter.emit('connection');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('expected a TCP address');
  }

  return {
    port: address.port,
    getHandshakeHeaders: () => state.headers,
    getHandshakePath: () => state.path,
    getConnectionCount: () => connectionCount,
    get receivedTexts() {
      return receivedTexts;
    },
    on: emitter.on.bind(emitter) as typeof emitter.on,
    hasClient: () => state.socket !== null,
    async close() {
      state.socket?.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    sendText(text: string) {
      state.socket?.write(encodeServerFrame(0x1, Buffer.from(text, 'utf8')));
    },
    sendTextFragmented(text: string) {
      const payload = Buffer.from(text, 'utf8');
      const mid = Math.floor(payload.length / 2);
      state.socket?.write(encodeServerFrame(0x1, payload.subarray(0, mid), false));
      state.socket?.write(encodeServerFrame(0x0, payload.subarray(mid)));
    },
    sendPing(payload = Buffer.from('hb')) {
      state.socket?.write(encodeServerFrame(0x9, payload));
    },
    closeFromServer(code: number, reason = '') {
      const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 123);
      const payload = Buffer.alloc(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      state.socket?.write(encodeServerFrame(0x8, payload));
    },
    destroyClientSocket() {
      state.socket?.destroy();
    },
    nextText() {
      return new Promise<string>((resolve) => textWaiters.push(resolve));
    },
    nextPong() {
      return new Promise<Buffer>((resolve) => pongWaiters.push(resolve));
    },
  };
}

/** Object alias so `state.headers` typing stays narrow. */
type Headers = Record<string, string | string[] | undefined>;
export type { Headers };
