import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

try {
  const { default: dotenv } = await import('dotenv');
  dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env') });
} catch { /* Environment variables may be provided by the host. */ }
const { handler } = await import('./guardvault/server.js');

const server = http.createServer({ maxHeaderSize: 16 * 1024 }, handler);
server.headersTimeout = 15_000;
server.requestTimeout = 60_000;
server.keepAliveTimeout = 5_000;

const port = Number(process.env.PORT) || 4000;
const host = process.env.HOST || '127.0.0.1';
server.listen(port, host, () => console.log(`Mkpochi Resources API on http://${host}:${port}`));

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  server.close(() => process.exit(0));
});
