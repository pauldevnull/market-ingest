import { beforeEach, describe, expect, it } from 'vitest';

import { createLogger } from '../../src/logging/logger.js';
import { AlpacaWsClient, type WebSocketCtor } from '../../src/providers/alpaca/alpaca-ws-client.js';

const logger = createLogger({ nodeEnv: 'test', logLevel: 'fatal' });

// Small stub that mirrors enough of the WebSocket API for the client.
class StubWebSocket {
  static instances: StubWebSocket[] = [];
  public readyState = 1; // OPEN — the client only sends after the 'authenticated' message
  public readonly sent: string[] = [];
  public readonly url: string;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    StubWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }

  // Test helpers
  emitMessages(messages: unknown[]): void {
    this.emit('message', { data: JSON.stringify(messages) });
  }

  emitRawMessage(data: string): void {
    this.emit('message', { data });
  }

  private emit(type: string, event: unknown): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of set) listener(event);
  }
}

function makeClient(): { client: AlpacaWsClient; ctor: WebSocketCtor } {
  StubWebSocket.instances.length = 0;
  const ctor = StubWebSocket as unknown as WebSocketCtor;
  const client = new AlpacaWsClient(
    {
      keyId: 'test-key',
      secretKey: 'test-secret',
      feed: 'iex',
      wsUrl: 'wss://test.local/v2/iex',
      WebSocket: ctor,
    },
    logger,
  );
  return { client, ctor };
}

function lastWs(): StubWebSocket {
  const ws = StubWebSocket.instances[StubWebSocket.instances.length - 1];
  if (!ws) throw new Error('no WebSocket instances created yet');
  return ws;
}

async function nextTick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('AlpacaWsClient', () => {
  beforeEach(() => {
    StubWebSocket.instances.length = 0;
  });

  it('authenticates, subscribes, and dispatches bar events to the right subscriber', async () => {
    const { client } = makeClient();
    const controller = new AbortController();
    const received: unknown[] = [];

    const consumer = (async (): Promise<void> => {
      for await (const bar of client.subscribeBars('AAPL', controller.signal)) {
        received.push(bar);
      }
    })();

    await nextTick();
    const ws = lastWs();
    // Simulate Alpaca's handshake.
    ws.emitMessages([{ T: 'success', msg: 'connected' }]);
    await nextTick();
    expect(ws.sent[0]).toBe(
      JSON.stringify({ action: 'auth', key: 'test-key', secret: 'test-secret' }),
    );

    ws.emitMessages([{ T: 'success', msg: 'authenticated' }]);
    await nextTick();
    expect(ws.sent[1]).toBe(JSON.stringify({ action: 'subscribe', bars: ['AAPL'] }));

    ws.emitMessages([{ T: 'subscription', bars: ['AAPL'] }]);
    ws.emitMessages([
      { T: 'b', S: 'AAPL', o: 1, h: 2, l: 0.5, c: 1.5, v: 100, t: '2024-01-02T09:30:00Z' },
      { T: 'b', S: 'MSFT', o: 100, h: 101, l: 99, c: 100.5, v: 200, t: '2024-01-02T09:30:00Z' },
    ]);
    await nextTick();

    expect(received).toHaveLength(1);
    expect((received[0] as { S: string }).S).toBe('AAPL');

    controller.abort();
    await consumer;
  });

  it('multiplexes two subscribers for different symbols through a single WS', async () => {
    const { client } = makeClient();
    const c1 = new AbortController();
    const c2 = new AbortController();
    const got1: unknown[] = [];
    const got2: unknown[] = [];

    const p1 = (async (): Promise<void> => {
      for await (const bar of client.subscribeBars('AAPL', c1.signal)) got1.push(bar);
    })();
    const p2 = (async (): Promise<void> => {
      for await (const bar of client.subscribeBars('MSFT', c2.signal)) got2.push(bar);
    })();

    await nextTick();
    expect(StubWebSocket.instances).toHaveLength(1);
    const ws = lastWs();

    ws.emitMessages([{ T: 'success', msg: 'connected' }]);
    await nextTick();
    ws.emitMessages([{ T: 'success', msg: 'authenticated' }]);
    await nextTick();

    // Two separate subscribe frames, one per symbol.
    const subs = ws.sent.filter((m) => m.includes('"action":"subscribe"'));
    expect(subs).toHaveLength(2);
    expect(ws.sent.some((m) => m.includes('"AAPL"'))).toBe(true);
    expect(ws.sent.some((m) => m.includes('"MSFT"'))).toBe(true);

    ws.emitMessages([
      { T: 'b', S: 'AAPL', o: 1, h: 2, l: 0.5, c: 1.5, v: 100, t: '2024-01-02T09:30:00Z' },
      { T: 'b', S: 'MSFT', o: 100, h: 101, l: 99, c: 100.5, v: 200, t: '2024-01-02T09:30:00Z' },
    ]);
    await nextTick();

    expect(got1).toHaveLength(1);
    expect(got2).toHaveLength(1);

    c1.abort();
    c2.abort();
    await Promise.all([p1, p2]);
  });

  it('sends an unsubscribe frame when the last subscriber for a symbol disconnects', async () => {
    const { client } = makeClient();
    const controller = new AbortController();

    const consumer = (async (): Promise<void> => {
      for await (const _bar of client.subscribeBars('AAPL', controller.signal)) {
        /* drain */
      }
    })();

    await nextTick();
    const ws = lastWs();
    ws.emitMessages([{ T: 'success', msg: 'connected' }]);
    await nextTick();
    ws.emitMessages([{ T: 'success', msg: 'authenticated' }]);
    await nextTick();

    controller.abort();
    await consumer;

    const unsubs = ws.sent.filter((m) => m.includes('"action":"unsubscribe"'));
    expect(unsubs).toHaveLength(1);
    expect(unsubs[0]).toContain('"AAPL"');
    expect(ws.readyState).toBe(3);
  });

  it('close() shuts down the active socket so a later subscribe can open a fresh one', async () => {
    const { client } = makeClient();

    const consumer = (async (): Promise<void> => {
      for await (const _bar of client.subscribeBars('AAPL')) {
        /* drain */
      }
    })();

    await nextTick();
    const firstWs = lastWs();
    firstWs.emitMessages([{ T: 'success', msg: 'connected' }]);
    await nextTick();
    firstWs.emitMessages([{ T: 'success', msg: 'authenticated' }]);
    await nextTick();

    await client.close();
    await consumer;

    expect(firstWs.readyState).toBe(3);

    const secondConsumer = (async (): Promise<void> => {
      for await (const _bar of client.subscribeBars('MSFT')) {
        /* drain */
      }
    })();

    await nextTick();
    expect(StubWebSocket.instances).toHaveLength(2);
    const secondWs = lastWs();
    expect(secondWs).not.toBe(firstWs);

    await client.close();
    await secondConsumer;
  });

  it('propagates errors from server-side error messages to active subscribers', async () => {
    const { client } = makeClient();
    const controller = new AbortController();

    const consumer = (async (): Promise<void> => {
      for await (const _bar of client.subscribeBars('AAPL', controller.signal)) {
        /* drain */
      }
    })();

    await nextTick();
    const ws = lastWs();
    ws.emitMessages([{ T: 'success', msg: 'connected' }]);
    ws.emitMessages([{ T: 'success', msg: 'authenticated' }]);
    await nextTick();

    ws.emitMessages([{ T: 'error', code: 402, msg: 'auth failed' }]);
    await expect(consumer).rejects.toThrow(/alpaca ws error/);
  });

  it('propagates an error to subscribers on connection close', async () => {
    const { client } = makeClient();
    const controller = new AbortController();

    const consumer = (async (): Promise<void> => {
      for await (const _bar of client.subscribeBars('AAPL', controller.signal)) {
        /* drain */
      }
    })();

    await nextTick();
    const ws = lastWs();
    ws.emitMessages([{ T: 'success', msg: 'connected' }]);
    ws.emitMessages([{ T: 'success', msg: 'authenticated' }]);
    await nextTick();

    ws.close();
    await expect(consumer).rejects.toThrow(/connection closed/);
  });
});
