import type { AlpacaCredentials, ProviderName } from '../config/index.js';
import type { Logger } from '../logging/logger.js';

import { AlpacaProvider } from './alpaca/alpaca-provider.js';
import { AlpacaRestClient } from './alpaca/alpaca-rest-client.js';
import { AlpacaWsClient } from './alpaca/alpaca-ws-client.js';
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
      const creds = options.alpaca;
      const restClient = new AlpacaRestClient(creds);
      const wsLogger = options.logger.child({ component: 'alpaca-ws' });
      return new AlpacaProvider(options.providerId, restClient, options.logger, {
        createWsClient: () => new AlpacaWsClient(creds, wsLogger),
      });
    }
  }
}
