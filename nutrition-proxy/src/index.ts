import { loadConfig, loadDotEnv } from './config.js';
import { createFatSecretClient } from './fatsecret.js';
import { createProxyServer } from './server.js';

function main(): void {
  loadDotEnv();
  const config = loadConfig();

  const client = createFatSecretClient({
    apiUrl: config.apiUrl,
    credentials: config.credentials,
    timeoutMs: config.timeoutMs,
  });

  const server = createProxyServer({
    client,
    timeZone: config.timeZone,
  });

  server.listen(config.port, config.host, () => {
    console.log(
      `[nutrition-proxy] listening on http://${config.host}:${config.port} (timezone=${config.timeZone})`
    );
  });

  const shutdown = (signal: string) => {
    console.log(`[nutrition-proxy] received ${signal}, shutting down...`);
    server.close(() => process.exit(0));
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
