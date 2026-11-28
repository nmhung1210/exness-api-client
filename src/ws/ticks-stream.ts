import { randomUUID } from 'node:crypto';
import type { WSTick } from '../types.js';
import { ExnessWsError } from '../errors.js';
import {
  BaseStream,
  type BaseStreamOptions,
  type ReconnectInfo,
  type ReconnectOptions,
} from './stream-base.js';
import type { CloseInfo } from './connection.js';

/** Options for {@link TicksStream}. */
export interface TicksStreamOptions extends BaseStreamOptions {
  /** Reconnection policy overrides. */
  reconnect?: Partial<ReconnectOptions>;
}

/**
 * Realtime ticks stream for one account:
 * `/v1/server-events/accounts/{account_id}/ws/ticks`.
 *
 * Delivers throttled bid/ask updates for subscribed instruments. Upon
 * subscription, the server sends the last known tick for each instrument.
 * The WebSocket handshake is signed automatically as a `GET` request.
 *
 * Emits:
 * - `'tick'` — `(tick: WSTick)` for each tick message.
 * - `'open'`, `'error'`, `'close'` — as defined by the stream base class.
 *
 * @example
 * ```ts
 * const ticks = await client.ticks('123456789');
 * ticks.on('tick', (tick) => console.log(tick.instrument, tick.bid, tick.ask));
 * await ticks.subscribe(['XAUUSD', 'EURUSD']);
 * ```
 */
export class TicksStream extends BaseStream {
  /** Instrument sets subscribed on this connection, for resubscription. */
  private readonly activeInstruments: string[][] = [];

  constructor(args: TicksStreamOptions) {
    super(args);
  }

  protected get path(): string {
    return `/v1/server-events/accounts/${this.accountId}/ws/ticks`;
  }

  protected onConnected(): void {
    for (const instruments of this.activeInstruments) {
      this.sendText(ticksSubscribeMessage(instruments));
    }
  }

  /**
   * Typed event subscription. Supported events:
   * - `'tick'` — `(tick: WSTick)` for each tick message.
   * - `'open'`, `'reconnect'`, `'error'`, `'close'` — see the base class.
   */
  override on(event: 'tick', listener: (tick: WSTick) => void): this;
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

  protected onTextMessage(text: string): void {
    const body = this.parseMessage(text);
    if (body === null) return;
    if (typeof body.instrument === 'string') {
      this.emit('tick', body);
      return;
    }
    if (typeof body.error_message === 'string') {
      this.emitWsError(body);
      return;
    }
    // Command acknowledgements (e.g. `{ id, code: "200" }`) confirm
    // subscribe/unsubscribe requests and carry no tick payload.
    if (body.id !== undefined && body.code !== undefined) return;
    this.emit('error', new ExnessWsError(`Unknown ticks message: ${text}`));
  }

  /**
   * Subscribes to realtime ticks for the given instruments. The server
   * immediately sends the last known tick for each instrument.
   */
  subscribe(instruments: string[]): void {
    this.sendText(ticksSubscribeMessage(instruments));
    for (let i = this.activeInstruments.length - 1; i >= 0; i--) {
      if (arraysEqual(this.activeInstruments[i], instruments)) {
        this.activeInstruments.splice(i, 1);
      }
    }
    this.activeInstruments.push(instruments);
  }

  /** Unsubscribes from ticks for the given instruments. */
  unsubscribe(instruments: string[]): void {
    this.sendText(
      JSON.stringify({
        id: randomUUID(),
        unsubscribe: { event: 'ticks', instruments },
      }),
    );
    for (let i = this.activeInstruments.length - 1; i >= 0; i--) {
      if (arraysEqual(this.activeInstruments[i], instruments)) {
        this.activeInstruments.splice(i, 1);
      }
    }
  }
}

function ticksSubscribeMessage(instruments: string[]): string {
  return JSON.stringify({
    id: randomUUID(),
    subscribe: { event: 'ticks', instruments },
  });
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

export type { CloseInfo };
