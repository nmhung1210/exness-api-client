import { EventEmitter } from 'node:events';
import type { KeyObject } from 'node:crypto';
import { ExnessWsError } from '../errors.js';
import type { UInt64String, WsErrorResponse } from '../types.js';
import { WsConnection, buildWsHandshakeHeaders, buildWsUrl, type CloseInfo } from './connection.js';

/** Reconnection policy for stream classes. */
export interface ReconnectOptions {
  /** Whether to reconnect automatically. Default: `true`. */
  enabled: boolean;
  /** First retry delay in milliseconds. Default: `500`. */
  initialDelayMs: number;
  /** Maximum retry delay in milliseconds. Default: `30000`. */
  maxDelayMs: number;
  /** Maximum number of retries. Default: `Infinity`. */
  maxRetries: number;
}

const DEFAULT_RECONNECT: ReconnectOptions = {
  enabled: true,
  initialDelayMs: 500,
  maxDelayMs: 30_000,
  maxRetries: Number.POSITIVE_INFINITY,
};

/** Credentials and connection target shared by all stream implementations. */
export interface BaseStreamOptions {
  /** Public API key identifier (`EXN-API-KEY`). */
  apiKey: string;
  /** Parsed Ed25519 private key. */
  privateKey: KeyObject;
  /** Account Access Point base URL. */
  host: string;
  /** Trading account number. */
  accountId: UInt64String;
  /** Reconnection policy overrides. */
  reconnect?: Partial<ReconnectOptions>;
}

/**
 * Base class for the Exness realtime streams.
 *
 * Handles connection lifecycle, automatic reconnection with exponential
 * backoff, resubscription of active subscriptions after reconnect, and
 * message dispatch.
 *
 * Emits:
 * - `'open'` — connection (or reconnection) established.
 * - `'reconnect'` — `(info: ReconnectInfo)` before each automatic retry;
 *   emitted instead of `'error'` for transient connection losses while
 *   auto-reconnect is active, so default consumers need no error listener.
 * - `'error'` — `(err: Error)` genuine failures: rejected handshakes,
 *   invalid messages, WebSocket rejection bodies, and exhausted retries.
 * - `'close'` — `(info: CloseInfo)` final close: after {@link close}, when
 *   auto-reconnect is disabled, or when retries are exhausted.
 */
export interface ReconnectInfo {
  /** 1-based retry attempt number. */
  attempt: number;
  /** Delay before the retry, in milliseconds. */
  delayMs: number;
  /** Why the connection was lost. */
  reason: Error;
}
export abstract class BaseStream extends EventEmitter {
  protected readonly apiKey: string;
  protected readonly privateKey: KeyObject;
  protected readonly host: string;
  protected readonly accountId: UInt64String;
  protected readonly reconnect: ReconnectOptions;

  private connection: WsConnection | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private closingByUser = false;
  private closeEmitted = false;
  private connecting: Promise<void> | null = null;

  protected constructor(args: BaseStreamOptions) {
    super();
    this.apiKey = args.apiKey;
    this.privateKey = args.privateKey;
    this.host = args.host;
    this.accountId = args.accountId;
    this.reconnect = { ...DEFAULT_RECONNECT, ...args.reconnect };
  }

  /** Absolute WebSocket path (signed as the handshake path). */
  protected abstract get path(): string;

  /** Hook invoked after each successful (re)connect. */
  protected abstract onConnected(): void;

  /** Hook invoked for each complete text message. */
  protected abstract onTextMessage(text: string): void;

  /**
   * Establishes the connection. Resolves once the handshake is accepted.
   * Safe to call when already connected; concurrent calls are coalesced.
   *
   * The initial connection does not auto-retry on failure: an error is
   * thrown to the caller. Once established, unexpected drops are retried
   * according to the reconnect policy.
   */
  async connect(): Promise<void> {
    if (this.connection !== null || this.connecting !== null) {
      return;
    }
    this.closingByUser = false;
    await this.openConnection();
  }

  /**
   * Closes the stream. No reconnection is attempted after an explicit close.
   */
  close(): void {
    this.closingByUser = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const connection = this.connection;
    this.connection = null;
    connection?.close(1000, 'client closed');
    this.emitClose({ code: 1000, reason: 'client closed' });
  }

  /** Whether the stream currently has an open connection. */
  get isConnected(): boolean {
    return this.connection?.isConnected ?? false;
  }

  /**
   * Typed event subscription. Supported events:
   * - `'open'` — connection established.
   * - `'reconnect'` — `(info: ReconnectInfo)` before each automatic retry.
   * - `'error'` — `(err: Error)` genuine failures.
   * - `'close'` — `(info: CloseInfo)` final close.
   */
  override on(event: 'open', listener: () => void): this;
  override on(event: 'reconnect', listener: (info: ReconnectInfo) => void): this;
  override on(event: 'error', listener: (err: Error) => void): this;
  override on(event: 'close', listener: (info: CloseInfo) => void): this;
  override on(
    event: string | symbol,
    listener: (...args: never[]) => void,
  ): this;
  override on(
    event: string | symbol,
    listener: (...args: never[]) => void,
  ): this {
    // `listener` is a genuine function at runtime; the cast bridges the
    // EventEmitter `(...args: any[])` signature to the typed overloads.
    return super.on(event, listener as never);
  }

  private async openConnection(): Promise<void> {
    const path = this.path;
    const connection = new WsConnection({
      url: buildWsUrl(this.host, path),
      headers: buildWsHandshakeHeaders({
        apiKey: this.apiKey,
        privateKey: this.privateKey,
        path,
      }),
    });
    connection.on('message', (text: string) => this.onTextMessage(text));
    connection.on('error', (err: Error) => this.emit('error', err));
    connection.on('close', (info: CloseInfo) => this.onConnectionClosed(info));
    try {
      await connection.connect();
    } catch (err) {
      const error =
        err instanceof Error
          ? err
          : new ExnessWsError(`Connection failed: ${String(err)}`);
      if (this.closingByUser) throw error;
      if (
        this.reconnect.enabled &&
        this.reconnectAttempts < this.reconnect.maxRetries
      ) {
        this.scheduleReconnect(error);
      } else {
        this.emit('error', error);
        this.emitClose({ code: 1006, reason: error.message });
      }
      throw error;
    }
    this.connection = connection;
    this.reconnectAttempts = 0;
    this.emit('open');
    this.onConnected();
  }

  private onConnectionClosed(info: CloseInfo): void {
    this.connection = null;
    if (this.closingByUser) return;
    if (!this.reconnect.enabled) {
      this.emit('error', new ExnessWsError(`Connection lost (code ${info.code})`));
      this.emitClose(info);
      return;
    }
    if (this.reconnectAttempts >= this.reconnect.maxRetries) {
      this.emit(
        'error',
        new ExnessWsError(
          `Connection lost (code ${info.code}${info.reason ? `: ${info.reason}` : ''}); retries exhausted`,
        ),
      );
      this.emitClose({ code: 1006, reason: 'retries exhausted' });
      return;
    }
    this.scheduleReconnect(
      new ExnessWsError(
        `Connection lost (code ${info.code}${info.reason ? `: ${info.reason}` : ''})`,
      ),
    );
  }

  private scheduleReconnect(reason: Error): void {
    if (this.closingByUser) return;
    if (this.reconnectAttempts >= this.reconnect.maxRetries) {
      if (reason !== undefined) {
        this.emit(
          'error',
          new ExnessWsError(`${reason.message}; retries exhausted`, reason),
        );
      }
      this.emitClose({ code: 1006, reason: 'retries exhausted' });
      return;
    }
    const delay = Math.min(
      this.reconnect.initialDelayMs * 2 ** this.reconnectAttempts,
      this.reconnect.maxDelayMs,
    );
    this.reconnectAttempts += 1;
    const attempt = this.reconnectAttempts;
    if (reason !== undefined) {
      this.emit('reconnect', { attempt, delayMs: delay, reason });
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.tryReconnect();
    }, delay);
  }

  private async tryReconnect(): Promise<void> {
    try {
      await this.openConnection();
    } catch {
      // Errors already emitted; the next retry is scheduled by
      // scheduleReconnect through the openConnection catch path.
    }
  }

  /** Sends a raw text message. Throws when not connected. */
  protected sendText(text: string): void {
    if (this.connection === null) {
      throw new ExnessWsError('Stream is not connected');
    }
    this.connection.sendText(text);
  }

  /** Parses a server message as JSON; emits `'error'` on invalid JSON. */
  protected parseMessage(text: string): Record<string, unknown> | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.emit('error', new ExnessWsError(`Invalid JSON message: ${text}`));
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null) {
      this.emit('error', new ExnessWsError(`Unexpected message: ${text}`));
      return null;
    }
    return parsed as Record<string, unknown>;
  }

  /** Emits a `WsErrorResponse`-shaped body as an `'error'` event. */
  protected emitWsError(body: Record<string, unknown>): void {
    const error = body as unknown as WsErrorResponse;
    if (typeof error.error_message === 'string') {
      this.emit(
        'error',
        new ExnessWsError(
          `WebSocket request rejected: ${error.error_message}`,
        ),
      );
    }
  }

  private emitClose(info: CloseInfo): void {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    this.emit('close', info);
  }
}
