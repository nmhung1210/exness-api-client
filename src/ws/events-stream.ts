import { randomUUID } from 'node:crypto';
import type {
  TradingEventsSubscription,
  WSTradingEvent,
} from '../types.js';
import { ExnessWsError } from '../errors.js';
import {
  BaseStream,
  type BaseStreamOptions,
  type ReconnectOptions,
  type ReconnectInfo,
} from './stream-base.js';
import type { CloseInfo } from './connection.js';

/** Options for {@link EventsStream}. */
export interface EventsStreamOptions extends BaseStreamOptions {
  /** Reconnection policy overrides. */
  reconnect?: Partial<ReconnectOptions>;
}

/**
 * Realtime server events stream for one account:
 * `/v1/server-events/accounts/{account_id}/ws/events`.
 *
 * Delivers trading transaction events, periodic account state, instrument
 * condition updates, and HMR period events. The WebSocket handshake is
 * signed automatically as a `GET` request.
 *
 * Emits:
 * - `'event'` — `(event: WSTradingEvent)` for every typed server event.
   * - `'open'`, `'reconnect'`, `'error'`, `'close'` — see the base class.
 * - `'error'` — `(err: Error)` transport or rejection errors.
 * - `'close'` — `(info: CloseInfo)` final close.
 *
 * @example
 * ```ts
 * const stream = await client.events('123456789');
 * stream.on('event', (event) => {
 *   if (event.event_type === 'transaction_event') {
 *     console.log(event.status, event.operation_id);
 *   }
 * });
 * await stream.subscribeTransactions();
 * ```
 */
export class EventsStream extends BaseStream {
  /** Active subscriptions, restored in order after reconnect. */
  private readonly activeSubscriptions: TradingEventsSubscription[] = [];

  constructor(args: EventsStreamOptions) {
    super(args);
  }

  protected get path(): string {
    return `/v1/server-events/accounts/${this.accountId}/ws/events`;
  }

  protected onConnected(): void {
    for (const subscription of this.activeSubscriptions) {
      this.sendText(
        JSON.stringify({ id: randomUUID(), subscribe: subscription }),
      );
    }
  }

  /**
   * Typed event subscription. Supported events:
   * - `'event'` — `(event: WSTradingEvent)` for every typed server event.
   * - `'open'`, `'reconnect'`, `'error'`, `'close'` — see the base class.
   */
  override on(event: 'event', listener: (event: WSTradingEvent) => void): this;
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
    if (typeof body.event_type === 'string') {
      this.emit('event', body);
      return;
    }
    if (typeof body.error_message === 'string') {
      this.emitWsError(body);
      return;
    }
    // Command acknowledgements (e.g. `{ id, code: "200" }`) confirm
    // subscribe/unsubscribe requests and carry no event payload.
    if (body.id !== undefined && body.code !== undefined) return;
    this.emit('error', new ExnessWsError(`Unknown message: ${text}`));
  }

  /** Subscribes to trading transaction events (with an initial snapshot). */
  subscribeTransactions(): void {
    this.subscribe({ event: 'transactions' });
  }

  /** Subscribes to periodic account state events (~every 2 seconds). */
  subscribeAccountState(): void {
    this.subscribe({ event: 'account_state' });
  }

  /**
   * Subscribes to instrument condition updates. Pass specific instrument
   * names, or exactly `['all']` for all instruments available to the account.
   */
  subscribeInstruments(instruments: string[]): void {
    this.subscribe({ event: 'instruments', instruments });
  }

  /**
   * Subscribes to High Margin Requirement period events for an explicit
   * list of instruments (there is no `all` wildcard for HMR).
   */
  subscribeHmr(instruments: string[]): void {
    this.subscribe({ event: 'hmr', instruments });
  }

  /** Unsubscribes from transaction events. */
  unsubscribeTransactions(): void {
    this.unsubscribe({ event: 'transactions' });
  }

  /** Unsubscribes from account state events. */
  unsubscribeAccountState(): void {
    this.unsubscribe({ event: 'account_state' });
  }

  /** Unsubscribes from instrument updates (use `['all']` for all). */
  unsubscribeInstruments(instruments: string[]): void {
    this.unsubscribe({ event: 'instruments', instruments });
  }

  /** Unsubscribes from HMR period events. */
  unsubscribeHmr(instruments: string[]): void {
    this.unsubscribe({ event: 'hmr', instruments });
  }

  private subscribe(subscription: TradingEventsSubscription): void {
    this.sendText(JSON.stringify({ id: randomUUID(), subscribe: subscription }));
    this.setActive(subscription, true);
  }

  private unsubscribe(subscription: TradingEventsSubscription): void {
    this.sendText(JSON.stringify({ id: randomUUID(), unsubscribe: subscription }));
    this.setActive(subscription, false);
  }

  private setActive(
    subscription: TradingEventsSubscription,
    add: boolean,
  ): void {
    for (let i = this.activeSubscriptions.length - 1; i >= 0; i--) {
      if (sameSubscription(this.activeSubscriptions[i], subscription)) {
        this.activeSubscriptions.splice(i, 1);
      }
    }
    if (add) this.activeSubscriptions.push(subscription);
  }
}

function sameSubscription(
  a: TradingEventsSubscription,
  b: TradingEventsSubscription,
): boolean {
  return (
    a.event === b.event &&
    JSON.stringify((a as { instruments?: string[] }).instruments ?? null) ===
      JSON.stringify((b as { instruments?: string[] }).instruments ?? null)
  );
}
