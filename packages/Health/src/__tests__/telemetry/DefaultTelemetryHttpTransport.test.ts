import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DefaultTelemetryHttpTransport } from '../../telemetry/BaseTelemetrySink';

/** Starts a loopback server that answers every request with the given handler. */
function startServer(handler: Parameters<typeof createServer>[1]): Promise<{ Server: Server; Port: number }> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ Server: server, Port: (server.address() as AddressInfo).port });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

describe('DefaultTelemetryHttpTransport', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.map((s) => closeServer(s)));
    servers.length = 0;
  });

  it('returns a redirect response without following it', async () => {
    let targetRequestCount = 0;
    const target = await startServer((req, res) => {
      targetRequestCount++;
      req.resume();
      res.writeHead(202).end('accepted');
    });
    servers.push(target.Server);

    const origin = await startServer((req, res) => {
      req.resume();
      res.writeHead(307, { Location: `http://127.0.0.1:${target.Port}/` }).end();
    });
    servers.push(origin.Server);

    const result = await DefaultTelemetryHttpTransport({
      Url: `http://127.0.0.1:${origin.Port}/`,
      Method: 'POST',
      Headers: { 'Content-Type': 'application/json' },
      Body: '{"a":1}',
    });

    expect(result.StatusCode).toBe(307);
    expect(targetRequestCount).toBe(0);
  });
});
