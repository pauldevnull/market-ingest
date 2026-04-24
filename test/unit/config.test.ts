import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../src/config/index.js';

const baseEnv = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  SYMBOLS: 'AAPL',
  TIMEFRAMES: '1d',
};

describe('loadConfig', () => {
  it('applies defaults when only required fields are set', () => {
    const config = loadConfig({ ...baseEnv });
    expect(config.nodeEnv).toBe('development');
    expect(config.logLevel).toBe('info');
    expect(config.provider).toBe('yahoo');
    expect(config.alpaca).toBeNull();
    expect(config.symbols).toEqual(['AAPL']);
    expect(config.timeframes[0]?.code).toBe('1d');
    expect(config.backfillBatchSize).toBe(1000);
  });

  it('parses and normalizes SYMBOLS and TIMEFRAMES', () => {
    const config = loadConfig({
      ...baseEnv,
      SYMBOLS: 'aapl, msft ,  spy',
      TIMEFRAMES: '1d, 1h',
    });
    expect(config.symbols).toEqual(['AAPL', 'MSFT', 'SPY']);
    expect(config.timeframes.map((t) => t.code)).toEqual(['1d', '1h']);
  });

  it('rejects an invalid timeframe in TIMEFRAMES', () => {
    expect(() => loadConfig({ ...baseEnv, TIMEFRAMES: '1d,bogus' })).toThrow(/timeframe/i);
  });

  it('requires SYMBOLS', () => {
    const { SYMBOLS: _unused, ...env } = baseEnv;
    expect(() => loadConfig(env)).toThrow(/SYMBOLS/);
  });

  it('coerces BACKFILL_BATCH_SIZE from string', () => {
    const config = loadConfig({ ...baseEnv, BACKFILL_BATCH_SIZE: '500' });
    expect(config.backfillBatchSize).toBe(500);
  });

  it('rejects a non-positive BACKFILL_BATCH_SIZE', () => {
    expect(() => loadConfig({ ...baseEnv, BACKFILL_BATCH_SIZE: '0' })).toThrow(
      /BACKFILL_BATCH_SIZE/,
    );
  });

  it('rejects an invalid DATABASE_URL', () => {
    expect(() => loadConfig({ ...baseEnv, DATABASE_URL: 'not-a-url' })).toThrow(/DATABASE_URL/);
  });

  it('requires ALPACA credentials when PROVIDER=alpaca', () => {
    expect(() => loadConfig({ ...baseEnv, PROVIDER: 'alpaca' })).toThrow(/ALPACA_KEY_ID/);
    expect(() => loadConfig({ ...baseEnv, PROVIDER: 'alpaca', ALPACA_KEY_ID: 'k' })).toThrow(
      /ALPACA_SECRET_KEY/,
    );
  });

  it('populates alpaca credentials when PROVIDER=alpaca with key + secret', () => {
    const config = loadConfig({
      ...baseEnv,
      PROVIDER: 'alpaca',
      ALPACA_KEY_ID: 'key',
      ALPACA_SECRET_KEY: 'secret',
    });
    expect(config.provider).toBe('alpaca');
    expect(config.alpaca).toEqual({
      keyId: 'key',
      secretKey: 'secret',
      dataUrl: undefined,
      feed: 'iex',
    });
  });

  it('does not populate alpaca credentials when PROVIDER=yahoo even if set', () => {
    const config = loadConfig({
      ...baseEnv,
      PROVIDER: 'yahoo',
      ALPACA_KEY_ID: 'key',
      ALPACA_SECRET_KEY: 'secret',
    });
    expect(config.alpaca).toBeNull();
  });
});
