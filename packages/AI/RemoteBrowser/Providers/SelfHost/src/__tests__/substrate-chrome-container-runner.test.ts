import { describe, expect, it, vi } from 'vitest';
import { SubstrateChromeContainerRunner } from '../substrate-chrome-container-runner';

describe('SubstrateChromeContainerRunner', () => {
    it('creates & resumes a Chromium actor on cold Acquire and deletes on ephemeral Release (idempotent)', async () => {
        const calls: string[] = [];
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const method = String(url).split('/').pop() ?? '';
            calls.push(method);
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            ateRouterBaseUrl: 'http://127.0.0.1:8000',
            atespace: 'mj-browser',
            suspendOnRelease: false,
            fetchImpl: fetchMock as unknown as typeof fetch,
        });

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'User_Session_1' } });
        expect(handle.CdpEndpoint).toBe('ws://127.0.0.1:8000/devtools/browser/mj-browser/br-user-session-1');
        expect(handle.ViewerUrl).toContain('mj-browser%2Fbr-user-session-1');
        expect(calls).toEqual(['GetActor', 'CreateActor', 'ResumeActor']);

        await handle.Release();
        await handle.Release(); // idempotent
        expect(calls).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'DeleteActor']);
    });

    it('reuses existing actor and calls SuspendActor on Release when suspendOnRelease is true', async () => {
        const calls: string[] = [];
        const fetchMock = vi.fn(async (url: string | URL | Request) => {
            const method = String(url).split('/').pop() ?? '';
            calls.push(method);
            return new Response(JSON.stringify({ actor: { state: 'SUSPENDED' } }), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            suspendOnRelease: true,
            fetchImpl: fetchMock as unknown as typeof fetch,
        });

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'durable-1' } });
        expect(calls).toEqual(['GetActor', 'ResumeActor']);

        await handle.Release();
        expect(calls).toEqual(['GetActor', 'ResumeActor', 'SuspendActor']);
    });
});
