import type { Logger } from '../logging/logger.js';

/**
 * Wires SIGINT and SIGTERM to `controller.abort()`, letting in-flight work
 * drain gracefully. A second signal exits immediately — the pragmatic escape
 * hatch when something is stuck.
 */
export function installShutdownHandlers(logger: Logger, controller: AbortController): void {
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
  let shuttingDown = false;
  for (const signal of signals) {
    process.once(signal, () => {
      if (shuttingDown) {
        logger.warn({ signal }, 'second shutdown signal received; exiting immediately');
        process.exit(1);
      }
      shuttingDown = true;
      logger.info({ signal }, 'shutdown signal received; draining in-flight work');
      controller.abort();
    });
  }
}
