import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AntigravityCloudAdapter } from '../adapters/AntigravityCloudAdapter.js';
import { FetchCloudHttpTransport } from '../adapters/BaseCloudHarnessAdapter.js';

describe('EndSession during a turn submission over HTTP', () => {
    let server: http.Server | undefined;
    afterEach(async () => { await new Promise<void>((r) => (server ? server.close(() => r()) : r())); });

    it('cancels the remote job once the submission returns its ID', async () => {
        const created: string[] = [];
        const cancelled: string[] = [];
        let gotSubmit!: () => void;
        const submitSeen = new Promise<void>((r) => { gotSubmit = r; });
        server = http.createServer((req, res) => {
            req.resume();
            req.on('end', () => {
                if (req.url?.includes('cancel')) {
                    cancelled.push(req.url);
                    res.setHeader('content-type', 'application/json');
                    res.end('{"status":"cancelled"}');
                    return;
                }
                created.push('int-real-1');
                gotSubmit();
                setTimeout(() => {
                    res.setHeader('content-type', 'application/json');
                    res.end(JSON.stringify({ id: 'int-real-1', status: 'in_progress' }));
                }, 100);
            });
        });
        await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
        const port = (server.address() as AddressInfo).port;
        const adapter = new AntigravityCloudAdapter(new FetchCloudHttpTransport());
        await adapter.StartSession({
            Environment: { GEMINI_API_KEY: 'test-key' },
            WorkspacePath: '/tmp',
            Executor: { Run: () => { throw new Error('unused'); } },
            CloudOptions: { endpointUrl: `http://127.0.0.1:${port}/interactions`, pollIntervalMs: 5, turnWaitBudgetMs: 5000, waitMode: 'bounded-poll' },
        });
        const iter = adapter.RunTurn('turn 1')[Symbol.asyncIterator]();
        const next = iter.next();
        await submitSeen;
        await adapter.EndSession();
        await Promise.all([next, iter.return?.()]);
        await new Promise((r) => setTimeout(r, 300));
        expect(created).toEqual(['int-real-1']);
        expect(cancelled.some((u) => u.includes('int-real-1'))).toBe(true);
    });
});
