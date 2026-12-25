// Le point d'entrée : `node src/main.ts`. Les réglages sont décrits dans config.ts.

import { ConfigError, readConfig } from './config.ts';
import { errorDetails, jsonLog as log } from './log.ts';
import { startServer } from './server.ts';

try {
  const server = await startServer(readConfig(process.env), log);
  const stop = (signal: string) => {
    log('info', 'stopping', { signal });
    server.close().then(() => process.exit(0), (error: unknown) => {
      log('error', 'stop.failed', errorDetails(error));
      process.exit(1);
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
} catch (error) {
  log('error', 'start.failed', error instanceof ConfigError ? { message: error.message } : errorDetails(error));
  process.exit(1);
}
