import type { AlpacaFeed } from '../../config/index.js';
import type { Logger } from '../../logging/logger.js';

import type { AlpacaBarLike } from './mapping.js';

const DEFAULT_WS_BASE = 'wss://stream.data.alpaca.markets/v2';

// Alpaca's free tier permits exactly one WebSocket connection per account, so
// this client multiplexes multiple symbol subscriptions through one socket.
// Lazy-connect on first subscribe; multiple subscribers of the same symbol
// share a single wire-level subscribe. Disconnect surfaces an error to every
// active subscriber - the outer live loop catches + reconnects with backoff.

export type WebSocketCtor = new (url: string) => WebSocket;

export interface AlpacaWsClientOptions {
  readonly keyId: string;
  readonly secretKey: string;
  readonly feed: AlpacaFeed;
  readonly wsUrl?: string;
  readonly WebSocket?: WebSocketCtor;
}

interface ControlMessage {
  readonly T: 'success' | 'error' | 'subscription';
  readonly msg?: string;
  readonly code?: number;
  readonly bars?: readonly string[];
}

interface WireBar extends AlpacaBarLike {
  readonly T: 'b';
  readonly S: string;
}

class PushQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private pending: {
    resolve: (value: IteratorResult<T>) => void;
    reject: (err: unknown) => void;
  } | null = null;
  private closed = false;
  private error: unknown = null;

  push(value: T): void {
    if (this.closed) return;
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      p.resolve({ value, done: false });
    } else {
      this.buffer.push(value);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      p.resolve({ value: undefined, done: true });
    }
  }

  fail(err: unknown): void {
    if (this.closed) return;
    this.error = err;
    this.closed = true;
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      p.reject(err);
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.buffer.length > 0) {
          return Promise.resolve({ value: this.buffer.shift()!, done: false });
        }
        if (this.error) {
          const err =
            this.error instanceof Error
              ? this.error
              : new Error(`push queue failed: ${JSON.stringify(this.error)}`);
          return Promise.reject(err);
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as unknown as T, done: true });
        }
        return new Promise((resolve, reject) => {
          this.pending = { resolve, reject };
        });
      },
    };
  }
}

export class AlpacaWsClient {
  private readonly wsUrl: string;
  private readonly WebSocketCtor: WebSocketCtor;
  private ws: WebSocket | null = null;
  private ready: Promise<void> | null = null;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((err: unknown) => void) | null = null;
  private closePromise: Promise<void> | null = null;
  private closeResolve: (() => void) | null = null;
  private intentionalClose = false;
  private readonly subscribedOnWire = new Set<string>();
  private readonly symbolSubscribers = new Map<string, Set<PushQueue<AlpacaBarLike>>>();

  constructor(
    private readonly options: AlpacaWsClientOptions,
    private readonly logger: Logger,
  ) {
    this.wsUrl = options.wsUrl ?? `${DEFAULT_WS_BASE}/${options.feed}`;
    const ctor = options.WebSocket ?? globalThis.WebSocket;
    if (!ctor) {
      throw new Error(
        'WebSocket is not available in the runtime; need Node 22+ or an injected ctor',
      );
    }
    this.WebSocketCtor = ctor;
  }

  async *subscribeBars(symbol: string, signal?: AbortSignal): AsyncIterable<AlpacaBarLike> {
    if (signal?.aborted) return;

    const queue = new PushQueue<AlpacaBarLike>();
    this.addSubscriber(symbol, queue);

    const onAbort = (): void => queue.close();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      await this.ensureConnected();
      this.ensureSubscribedOnWire(symbol);
      yield* queue;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.removeSubscriber(symbol, queue);
    }
  }

  async close(): Promise<void> {
    this.closeAllSubscribers();
    const closePromise = this.closePromise;
    this.closeSocket();
    await closePromise;
  }

  private addSubscriber(symbol: string, queue: PushQueue<AlpacaBarLike>): void {
    let set = this.symbolSubscribers.get(symbol);
    if (!set) {
      set = new Set();
      this.symbolSubscribers.set(symbol, set);
    }
    set.add(queue);
  }

  private removeSubscriber(symbol: string, queue: PushQueue<AlpacaBarLike>): void {
    const set = this.symbolSubscribers.get(symbol);
    if (!set) return;
    set.delete(queue);
    if (set.size === 0) {
      this.symbolSubscribers.delete(symbol);
      this.unsubscribeOnWire(symbol);
      if (this.symbolSubscribers.size === 0) {
        this.closeSocket();
      }
    }
  }

  private ensureConnected(): Promise<void> {
    if (this.ready) return this.ready;

    this.ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });

    try {
      const ws = new this.WebSocketCtor(this.wsUrl);
      this.ws = ws;
      this.intentionalClose = false;
      this.closePromise = new Promise<void>((resolve) => {
        this.closeResolve = resolve;
      });

      ws.addEventListener('message', (event) => {
        this.handleMessage(ws, event as MessageEvent);
      });
      ws.addEventListener('close', () => {
        this.handleClose(ws);
      });
      ws.addEventListener('error', () => {
        // 'close' fires right after; failure propagation happens there.
        this.logger.error('alpaca ws: socket error');
      });
    } catch (err) {
      this.failReady(err);
      throw err;
    }

    return this.ready;
  }

  private handleMessage(ws: WebSocket, event: MessageEvent): void {
    if (ws !== this.ws) return;

    const raw = typeof event.data === 'string' ? event.data : '';
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      this.logger.warn({ err }, 'alpaca ws: failed to parse message');
      return;
    }
    if (!Array.isArray(parsed)) return;

    for (const msg of parsed) {
      if (typeof msg !== 'object' || msg === null) continue;
      const m = msg as ControlMessage | WireBar;

      if (m.T === 'b') {
        this.dispatchBar(m);
        continue;
      }
      if (m.T === 'success') {
        if (m.msg === 'connected') {
          this.sendAuth();
        } else if (m.msg === 'authenticated') {
          this.logger.info('alpaca ws: authenticated');
          this.resolveReady();
        }
        continue;
      }
      if (m.T === 'subscription') {
        this.logger.debug({ bars: m.bars }, 'alpaca ws: subscription updated');
        continue;
      }
      if (m.T === 'error') {
        const err = new Error(
          `alpaca ws error: code=${m.code?.toString() ?? '?'} msg=${m.msg ?? ''}`,
        );
        this.logger.error({ err }, 'alpaca ws: server-side error');
        this.failReady(err);
        this.failAllSubscribers(err);
        this.closeSocket();
      }
    }
  }

  private dispatchBar(bar: WireBar): void {
    const subscribers = this.symbolSubscribers.get(bar.S);
    if (!subscribers) return;
    for (const queue of subscribers) {
      queue.push(bar);
    }
  }

  private handleClose(ws: WebSocket): void {
    if (ws !== this.ws) return;

    const err = new Error('alpaca ws: connection closed');
    if (this.intentionalClose) {
      this.logger.info('alpaca ws: connection closed');
      this.resolveReady();
    } else {
      this.logger.warn('alpaca ws: connection closed');
      this.failAllSubscribers(err);
      this.failReady(err);
    }
    this.reset();
  }

  private failReady(err: unknown): void {
    if (this.readyReject) {
      const reject = this.readyReject;
      this.readyResolve = null;
      this.readyReject = null;
      reject(err);
    }
  }

  private resolveReady(): void {
    if (this.readyResolve) {
      const resolve = this.readyResolve;
      this.readyResolve = null;
      this.readyReject = null;
      resolve();
    }
  }

  private closeAllSubscribers(): void {
    for (const subscribers of this.symbolSubscribers.values()) {
      for (const queue of subscribers) {
        queue.close();
      }
    }
    this.symbolSubscribers.clear();
    this.subscribedOnWire.clear();
  }

  private failAllSubscribers(err: unknown): void {
    for (const subscribers of this.symbolSubscribers.values()) {
      for (const queue of subscribers) {
        queue.fail(err);
      }
    }
    this.symbolSubscribers.clear();
  }

  private reset(): void {
    this.ws = null;
    this.ready = null;
    this.readyResolve = null;
    this.readyReject = null;
    this.subscribedOnWire.clear();
    this.intentionalClose = false;
    const resolve = this.closeResolve;
    this.closePromise = null;
    this.closeResolve = null;
    resolve?.();
  }

  private sendAuth(): void {
    this.send({
      action: 'auth',
      key: this.options.keyId,
      secret: this.options.secretKey,
    });
  }

  private ensureSubscribedOnWire(symbol: string): void {
    if (this.subscribedOnWire.has(symbol)) return;
    this.subscribedOnWire.add(symbol);
    this.send({ action: 'subscribe', bars: [symbol] });
  }

  private unsubscribeOnWire(symbol: string): void {
    if (!this.subscribedOnWire.delete(symbol)) return;
    // Only send the unsubscribe frame if the socket is still usable.
    if (this.ws?.readyState === 1 /* OPEN */) {
      this.send({ action: 'unsubscribe', bars: [symbol] });
    }
  }

  private closeSocket(): void {
    const ws = this.ws;
    if (!ws) return;
    if (ws.readyState >= 2 /* CLOSING/CLOSED */) return;
    this.intentionalClose = true;
    ws.close();
  }

  private send(payload: unknown): void {
    if (!this.ws) return;
    this.ws.send(JSON.stringify(payload));
  }
}
