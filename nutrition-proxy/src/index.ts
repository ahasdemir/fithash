import { loadConfig, loadDotEnv } from './config.js';
import { createFatSecretClient, redactSecrets } from './fatsecret.js';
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
    apiKey: config.apiKey,
    corsAllowedOrigin: config.corsAllowedOrigin,
    idempotencyStorePath: config.idempotencyStorePath,
    redactLog: (msg) => redactSecrets(msg, config.credentials),
  });

  server.listen(config.port, config.host, () => {
    console.log(
      `[nutrition-proxy] listening on http://${config.host}:${config.port} ` +
        `(timezone=${config.timeZone}, auth=${config.apiKey ? 'bearer' : 'loopback-dev'})`
    );
  });

  const shutdown = (signal: string) => {
    console.log(`[nutrition-proxy] received ${signal}, shutting down...`);
    const forceTimer = setTimeout(() => {
      server.closeAllConnections?.();
      process.exit(0);
    }, 5_000);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
