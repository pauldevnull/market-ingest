import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '../../src/config/index.js';
import { parseTimeframe } from '../../src/domain/timeframe.js';
import type { Logger } from '../../src/logging/logger.js';

const mocks = vi.hoisted(() => {
  const provider = {
    name: 'alpaca',
    fetchCandles: vi.fn(),
    getEarliestAvailableTimestamp: vi.fn(),
    supportsStreaming: vi.fn(),
    streamLiveCandles: vi.fn(),
    close: vi.fn(),
  };

  return {
    provider,
    getId: vi.fn(),
    createProvider: vi.fn(),
    scanAndFill: vi.fn(),
    backfillRun: vi.fn(),
    liveRun: vi.fn(),
  };
});

vi.mock('../../src/providers/registry.js', () => ({
  createProvider: mocks.createProvider,
}));

vi.mock('../../src/repositories/provider-repository.js', () => ({
  ProviderRepository: class {
    getId = mocks.getId;
  },
}));

vi.mock('../../src/ingestion/gap-scanner.js', () => ({
  GapScanner: class {
    scanAndFill = mocks.scanAndFill;
  },
}));

vi.mock('../../src/ingestion/backfill-job.js', () => ({
  BackfillJob: class {
    run = mocks.backfillRun;
  },
}));

vi.mock('../../src/ingestion/live-ingest-job.js', () => ({
  LiveIngestJob: class {
    run = mocks.liveRun;
  },
  defaultPollIntervalMs: vi.fn(() => 20_000),
}));

import { runOrchestrator } from '../../src/ingestion/orchestrator.js';

function makeLogger(): Logger {
  const logger = {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };
  logger.child.mockReturnValue(logger);
  return logger as unknown as Logger;
}

function makeConfig(): Config {
  return {
    nodeEnv: 'test',
    logLevel: 'fatal',
    databaseUrl: 'postgres://test:test@localhost:5432/test',
    provider: 'alpaca',
    alpaca: {
      keyId: 'key',
      secretKey: 'secret',
      dataUrl: undefined,
      feed: 'iex',
    },
    symbols: ['TEM'],
    timeframes: [parseTimeframe('1m')],
    backfillBatchSize: 1000,
  };
}

async function nextTick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('runOrchestrator', () => {
  beforeEach(() => {
    mocks.getId.mockReset();
    mocks.createProvider.mockReset();
    mocks.scanAndFill.mockReset();
    mocks.backfillRun.mockReset();
    mocks.liveRun.mockReset();
    mocks.provider.fetchCandles.mockReset();
    mocks.provider.getEarliestAvailableTimestamp.mockReset();
    mocks.provider.supportsStreaming.mockReset();
    mocks.provider.streamLiveCandles.mockReset();
    mocks.provider.close.mockReset();

    mocks.getId.mockResolvedValue(42);
    mocks.createProvider.mockReturnValue(mocks.provider);
    mocks.scanAndFill.mockResolvedValue(undefined);
    mocks.backfillRun.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('awaits provider.close() when shutdown aborts during the live phase', async () => {
    const config = makeConfig();
    const logger = makeLogger();
    const pool = {} as never;
    const controller = new AbortController();

    let closeResolved = false;
    let releaseClose!: () => void;
    mocks.provider.close.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseClose = () => {
            closeResolved = true;
            resolve();
          };
        }),
    );

    let liveStarted!: () => void;
    const liveStartedPromise = new Promise<void>((resolve) => {
      liveStarted = resolve;
    });
    mocks.liveRun.mockImplementation(async (signal?: AbortSignal) => {
      liveStarted();
      if (signal?.aborted) return;
      await new Promise<void>((resolve) => {
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    });

    let settled = false;
    const runPromise = runOrchestrator(config, pool, logger, controller.signal).then(() => {
      settled = true;
    });

    await liveStartedPromise;
    controller.abort();
    await nextTick();

    expect(mocks.provider.close).toHaveBeenCalledOnce();
    expect(closeResolved).toBe(false);
    expect(settled).toBe(false);

    releaseClose();
    await runPromise;

    expect(settled).toBe(true);
  });
});
