import { EventEmitter } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { KeyObject } from 'node:crypto';
import type net from 'node:net';
import { ExnessWsError } from '../errors.js';
import { buildSignedHeaders } from '../signing.js';
import { FrameParser, Opcode, encodeClientFrame } from './frames.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** A close frame payload: code plus optional UTF-8 reason. */
export interface CloseInfo {
  code: number;
  reason: string;
}

/**
 * Minimal RFC 6455 WebSocket connection over Node's built-in `http`/`https`
 * modules. Exists because the standard WebSocket API does not allow custom
 * handshake headers, which the Exness signed handshake (`EXN-*`) requires.
 *
 * Emits:
 * - `'message'` — `(text: string)` for each complete text message.
 * - `'close'` — `(info: CloseInfo)` when the connection closes.
 * - `'error'` — `(err: Error)` on protocol or transport failures.
 */
export class WsConnection extends EventEmitter {
  private readonly url: URL;
  private readonly headers: Record<string, string>;
  private readonly handshakeTimeoutMs: number;

  private socket: net.Socket | null = null;
  private parser = new FrameParser();
  private fragments: { opcode: Opcode; chunks: Buffer[] } | null = null;
  private closedByUs = false;
  private closeFrameSent = false;
  private closedEmitted = false;

  constructor(args: {
    /** Full URL, e.g. `wss://host/v1/server-events/accounts/1/ws/events`. */
    url: string;
    /** Extra headers for the handshake (e.g. `EXN-*`). */
    headers?: Record<string, string>;
    /** Handshake timeout in milliseconds. Default: `10000`. */
    handshakeTimeoutMs?: number;
  }) {
    super();
    this.url = new URL(args.url);
    if (this.url.protocol !== 'ws:' && this.url.protocol !== 'wss:') {
      throw new TypeError(`Unsupported WebSocket protocol: ${this.url.protocol}`);
    }
    this.headers = args.headers ?? {};
    this.handshakeTimeoutMs = args.handshakeTimeoutMs ?? 10_000;
  }

  /**
   * Performs the signed handshake and starts reading frames.
   * Resolves once the server has accepted the upgrade.
   */
  connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const isTls = this.url.protocol === 'wss:';
      const key = randomBytes(16).toString('base64');
      const request = (isTls ? https : http).request({
        hostname: this.url.hostname,
        port: this.url.port || (isTls ? 443 : 80),
        path: `${this.url.pathname}${this.url.search}`,
        method: 'GET',
        headers: {
          Host: this.url.host,
          Upgrade: 'websocket',
          Connection: 'Upgrade',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Version': '13',
          ...this.headers,
        },
      });

      request.setTimeout(this.handshakeTimeoutMs, () => {
        request.destroy(new ExnessWsError(`WebSocket handshake timed out after ${this.handshakeTimeoutMs}ms`));
      });

      request.on('upgrade', (res, socket, head) => {
        const accept = res.headers['sec-websocket-accept'];
        const expected = createHash('sha1').update(key + WS_GUID).digest('base64');
        if (res.statusCode !== 101 || accept !== expected) {
          socket.destroy();
          reject(
            new ExnessWsError(
              `WebSocket handshake rejected with HTTP ${res.statusCode ?? 'unknown'}`,
            ),
          );
          return;
        }
        this.socket = socket;
        socket.on('data', (chunk: Buffer) => this.onData(chunk));
        socket.on('error', (err: Error) => this.onTransportError(err));
        socket.on('close', () => this.onTransportClosed());
        if (head.length > 0) this.onData(head);
        // The handshake timeout only guards connection establishment.
        socket.setTimeout(0);
        resolve();
      });

      request.on('response', (res) => {
        // The server answered without upgrading the connection.
        res.resume();
        reject(
          new ExnessWsError(
            `WebSocket handshake rejected with HTTP ${res.statusCode ?? 'unknown'}`,
          ),
        );
      });

      request.on('error', (err) => {
        reject(new ExnessWsError(`WebSocket connection failed: ${err.message}`, err));
      });
      request.end();
    });
  }

  /** Sends a text message. */
  sendText(text: string): void {
    this.sendFrame(Opcode.TEXT, Buffer.from(text, 'utf8'));
  }

  /** Sends a ping with an optional payload. */
  ping(payload = Buffer.alloc(0)): void {
    this.sendFrame(Opcode.PING, payload);
  }

  /**
   * Sends a close frame and ends the connection gracefully.
   * The `'close'` event fires once the server acknowledges or the socket ends.
   */
  close(code = 1000, reason = ''): void {
    if (this.socket === null) return;
    this.closedByUs = true;
    if (!this.closeFrameSent) {
      this.closeFrameSent = true;
      const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 123);
      const payload = Buffer.alloc(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      try {
        this.sendFrame(Opcode.CLOSE, payload);
      } catch {
        // socket already gone
      }
    }
    this.socket.end();
  }

  /** Whether the underlying socket is still connected. */
  get isConnected(): boolean {
    return this.socket !== null && !this.socket.destroyed && !this.closedEmitted;
  }

  private sendFrame(opcode: Opcode, payload: Buffer): void {
    const socket = this.socket;
    if (socket === null || socket.destroyed) {
      throw new ExnessWsError('WebSocket is not connected');
    }
    socket.write(encodeClientFrame(opcode, payload, randomBytes(4)));
  }

  private onData(chunk: Buffer): void {
    if (this.closedEmitted) return;
    let frames;
    try {
      frames = this.parser.push(chunk);
    } catch (err) {
      this.fail(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    for (const frame of frames) {
      this.handleFrame(frame);
      if (this.closedEmitted) return;
    }
  }

  private handleFrame(frame: { fin: boolean; opcode: Opcode; payload: Buffer }): void {
    switch (frame.opcode) {
      case Opcode.TEXT:
      case Opcode.BINARY: {
        if (frame.fin) {
          if (frame.opcode === Opcode.TEXT) {
            this.emit('message', frame.payload.toString('utf8'));
          }
          this.fragments = null;
        } else {
          this.fragments = { opcode: frame.opcode, chunks: [frame.payload] };
        }
        break;
      }
      case Opcode.CONTINUATION: {
        if (this.fragments === null) {
          this.fail(new Error('Protocol violation: continuation frame without initial frame'));
          return;
        }
        this.fragments.chunks.push(frame.payload);
        if (frame.fin) {
          const assembled = Buffer.concat(this.fragments.chunks);
          if (this.fragments.opcode === Opcode.TEXT) {
            this.emit('message', assembled.toString('utf8'));
          }
          this.fragments = null;
        }
        break;
      }
      case Opcode.PING: {
        // Control frames must be echoed back as pong with the same payload.
        try {
          this.sendFrame(Opcode.PONG, frame.payload);
        } catch {
          // Connection is closing; ignore.
        }
        break;
      }
      case Opcode.PONG:
        break;
      case Opcode.CLOSE: {
        const code =
          frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005;
        const reason =
          frame.payload.length > 2
            ? frame.payload.subarray(2).toString('utf8')
            : '';
        if (!this.closeFrameSent) {
          this.closeFrameSent = true;
          try {
            this.sendFrame(Opcode.CLOSE, frame.payload.subarray(0, 2 + 123));
          } catch {
            // Ignore; we are closing anyway.
          }
        }
        this.socket?.end();
        this.emitClose({ code, reason });
        break;
      }
      default:
        break;
    }
  }

  private onTransportError(err: Error): void {
    // Errors after an explicit close (e.g. ECONNRESET from the peer tearing
    // down the socket) are expected and must not surface as failures.
    if (this.closedByUs || this.closedEmitted) {
      this.socket?.destroy();
      if (!this.closedEmitted) this.emitClose({ code: 1000, reason: '' });
      return;
    }
    this.fail(err);
  }

  private onTransportClosed(): void {
    this.emitClose({
      code: this.closedByUs ? 1000 : 1006,
      reason: this.closedByUs ? '' : 'connection closed unexpectedly',
    });
  }

  private fail(err: Error): void {
    this.socket?.destroy();
    if (!this.closedEmitted) {
      this.emit('error', err);
      this.emitClose({ code: 1006, reason: err.message });
    }
  }

  private emitClose(info: CloseInfo): void {
    if (this.closedEmitted) return;
    this.closedEmitted = true;
    this.socket = null;
    this.emit('close', info);
  }
}

/**
 * Builds the `EXN-*` handshake headers for a WebSocket connection.
 * The handshake is signed as a `GET` request: empty idempotency key,
 * and `path` equal to the connection path (without host).
 */
export function buildWsHandshakeHeaders(args: {
  apiKey: string;
  privateKey: KeyObject;
  /** Absolute connection path, e.g. `/v1/server-events/accounts/1/ws/events`. */
  path: string;
}): Record<string, string> {
  return buildSignedHeaders({
    apiKey: args.apiKey,
    privateKey: args.privateKey,
    idempotencyKey: '',
    method: 'GET',
    path: args.path,
  });
}

/** Builds the WebSocket URL for a base host and absolute path. */
export function buildWsUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  const withScheme = base.startsWith('http://')
    ? `ws://${base.slice('http://'.length)}`
    : base.startsWith('https://')
      ? `wss://${base.slice('https://'.length)}`
      : `wss://${base}`;
  return `${withScheme}${path}`;
}
