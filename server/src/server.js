import { createApp } from './app.js';
import { serverConfig } from './config/env.js';

const { host, port } = serverConfig;

const app = createApp();
const server = app.listen(port, host, () => {
  console.log(`DocuGuard AI API listening on http://${host}:${port}`);
});

function shutDown(signal) {
  console.log(`${signal} received. Closing the HTTP server...`);

  server.close((error) => {
    if (error) {
      console.error('Could not close the HTTP server cleanly.', error);
      process.exit(1);
    }

    process.exit(0);
  });
}

process.on('SIGINT', () => shutDown('SIGINT'));
process.on('SIGTERM', () => shutDown('SIGTERM'));
