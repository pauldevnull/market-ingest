import { describe, expect, it } from 'vitest';

import { createLogger } from '../../src/logging/logger.js';
import { AlpacaProvider } from '../../src/providers/alpaca/alpaca-provider.js';
import { createProvider } from '../../src/providers/registry.js';
import { YahooProvider } from '../../src/providers/yahoo/yahoo-provider.js';

const logger = createLogger({ nodeEnv: 'test', logLevel: 'fatal' });

describe('createProvider', () => {
  it('creates a YahooProvider for name=yahoo', () => {
    const provider = createProvider({ name: 'yahoo', providerId: 1, logger });
    expect(provider).toBeInstanceOf(YahooProvider);
    expect(provider.name).toBe('yahoo');
  });

  it('creates an AlpacaProvider for name=alpaca with credentials', () => {
    const provider = createProvider({
      name: 'alpaca',
      providerId: 2,
      logger,
      alpaca: {
        keyId: 'k',
        secretKey: 's',
        dataUrl: undefined,
        feed: 'iex',
      },
    });
    expect(provider).toBeInstanceOf(AlpacaProvider);
    expect(provider.name).toBe('alpaca');
  });

  it('throws when name=alpaca is requested without credentials', () => {
    expect(() => createProvider({ name: 'alpaca', providerId: 2, logger })).toThrow(/credentials/);
  });
});
