import { createApp } from './app.js';
import { serverConfig } from './config/env.js';
import { flushLogs, logger } from './utils/logger.js';

const { host, port } = serverConfig;

const app = createApp();
const server = app.listen(port, host, () => {
  logger.info('server.started', { host, port, environment: serverConfig.nodeEnv });
});

function shutDown(signal) {
  logger.info('server.shutdown_started', { signal });

  server.close(async (error) => {
    if (error) {
      logger.error('server.shutdown_failed', { signal, error });
      await flushLogs();
      process.exit(1);
    }

    logger.info('server.shutdown_completed', { signal });
    await flushLogs();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutDown('SIGINT'));
process.on('SIGTERM', () => shutDown('SIGTERM'));

async function handleFatalProcessError(event, error) {
  logger.error(event, { error });
  await flushLogs();
  process.exit(1);
}

process.on('uncaughtException', (error) => {
  void handleFatalProcessError('process.uncaught_exception', error);
});
process.on('unhandledRejection', (error) => {
  void handleFatalProcessError('process.unhandled_rejection',
    error instanceof Error ? error : new Error('Unhandled promise rejection'));
});
