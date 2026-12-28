import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AntigravityCloudAdapter } from '../adapters/AntigravityCloudAdapter.js';
import { FetchCloudHttpTransport } from '../adapters/BaseCloudHarnessAdapter.js';

describe('EndSession during a turn submission over HTTP', () => {
    let server: http.Server | undefined;
    afterEach(async () => {
        server?.closeAllConnections?.();
        await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    });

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

    it('cancels the remote session when the caller aborts during a follow-up turn submission', async () => {
        const cancelled: string[] = [];
        let postCount = 0;
        let gotSecondSubmit!: () => void;
        const secondSubmitSeen = new Promise<void>((r) => { gotSecondSubmit = r; });
        let releaseSecondResponse: (() => void) | undefined;

        server = http.createServer((req, res) => {
            req.resume();
            req.on('end', () => {
                if (req.url?.includes('cancel')) {
                    cancelled.push(req.url);
                    res.setHeader('content-type', 'application/json');
                    res.end('{"status":"cancelled"}');
                    return;
                }
                postCount++;
                if (postCount === 1) {
                    res.setHeader('content-type', 'application/json');
                    res.end(JSON.stringify({
                        id: 'int-followup-1',
                        status: 'completed',
                        outputs: [{ type: 'text', text: 'first turn done' }],
                    }));
                    return;
                }
                gotSecondSubmit();
                releaseSecondResponse = () => {
                    if (!res.writableEnded) {
                        res.setHeader('content-type', 'application/json');
                        res.end(JSON.stringify({ id: 'int-followup-1', status: 'in_progress' }));
                    }
                };
            });
        });
        await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
        const port = (server.address() as AddressInfo).port;
        const abortController = new AbortController();
        const adapter = new AntigravityCloudAdapter(new FetchCloudHttpTransport());
        await adapter.StartSession({
            Environment: { GEMINI_API_KEY: 'test-key' },
            WorkspacePath: '/tmp',
            CancellationToken: abortController.signal,
            Executor: { Run: () => { throw new Error('unused'); } },
            CloudOptions: {
                endpointUrl: `http://127.0.0.1:${port}/interactions`,
                pollIntervalMs: 5,
                turnWaitBudgetMs: 5000,
                waitMode: 'bounded-poll',
            },
        });

        // Turn 1 finishes cleanly so sessionId is known and lastExecutionState is 'completed'
        const turn1Events = [];
        for await (const ev of adapter.RunTurn('turn 1')) {
            turn1Events.push(ev);
        }
        expect(turn1Events.some((e) => e.Type === 'turn-complete')).toBe(true);

        // Turn 2 is aborted by the caller while submitTurnRequest is still in flight
        const turn2Promise = (async () => {
            const events = [];
            for await (const ev of adapter.RunTurn('turn 2')) {
                events.push(ev);
            }
            return events;
        })();

        await secondSubmitSeen;
        abortController.abort();
        const turn2Events = await turn2Promise;
        releaseSecondResponse?.();

        expect(turn2Events).toEqual([
            expect.objectContaining({ Type: 'session-error', CloudExecutionState: 'cancelled' }),
        ]);
        expect(cancelled.some((u) => u.includes('int-followup-1'))).toBe(true);
    });
});
