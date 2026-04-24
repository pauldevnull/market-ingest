import type { AlpacaCredentials, ProviderName } from '../config/index.js';
import type { Logger } from '../logging/logger.js';

import { AlpacaProvider } from './alpaca/alpaca-provider.js';
import { AlpacaRestClient } from './alpaca/alpaca-rest-client.js';
import type { Provider } from './provider.js';
import { YahooProvider } from './yahoo/yahoo-provider.js';

export interface CreateProviderOptions {
  readonly name: ProviderName;
  readonly providerId: number;
  readonly logger: Logger;
  readonly alpaca?: AlpacaCredentials | null;
}

export function createProvider(options: CreateProviderOptions): Provider {
  switch (options.name) {
    case 'yahoo':
      return new YahooProvider(options.providerId, options.logger);
    case 'alpaca': {
      if (!options.alpaca) {
        throw new Error(
          'Alpaca provider requires credentials: set ALPACA_KEY_ID and ALPACA_SECRET_KEY',
        );
      }
      const client = new AlpacaRestClient(options.alpaca);
      return new AlpacaProvider(options.providerId, client, options.logger);
    }
  }
}
