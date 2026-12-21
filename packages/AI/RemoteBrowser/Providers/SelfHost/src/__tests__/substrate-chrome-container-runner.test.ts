import { describe, expect, it, vi } from 'vitest';
import { SubstrateChromeContainerRunner } from '../substrate-chrome-container-runner';

describe('SubstrateChromeContainerRunner', () => {
    it('creates & resumes a Chromium actor with ObjectRef actorTemplate and bearer token, deleting on ephemeral Release (idempotent)', async () => {
        const calls: Array<{ method: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const method = String(url).split('/').pop() ?? '';
            const headers = (init?.headers ?? {}) as Record<string, string>;
            const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
            calls.push({ method, headers, body });
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            ateApiToken: 'secret-ate-token',
            ateRouterBaseUrl: 'http://127.0.0.1:8000',
            atespace: 'mj-browser',
            actorTemplateAtespace: 'mj-templates',
            actorTemplateName: 'mj-chromium-headless',
            suspendOnRelease: false,
            fetchImpl: fetchMock as unknown as typeof fetch,
        });

        expect(runner.WarmIdleTtlSeconds).toBe(300);

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'User_Session_1' } });
        expect(handle.CdpEndpoint).toBe('ws://127.0.0.1:8000/devtools/browser/mj-browser/br-user-session-1');
        expect(handle.ViewerUrl).toContain('mj-browser%2Fbr-user-session-1');
        expect(calls.map((c) => c.method)).toEqual(['GetActor', 'CreateActor', 'ResumeActor']);
        expect(calls[1].headers['Authorization']).toBe('Bearer secret-ate-token');
        expect(calls[1].body).toEqual({
            actor: {
                metadata: { atespace: 'mj-browser', name: 'br-user-session-1' },
                actorTemplate: { atespace: 'mj-templates', name: 'mj-chromium-headless' },
            },
        });

        await handle.Release();
        await handle.Release(); // idempotent
        expect(calls.map((c) => c.method)).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'DeleteActor']);
    });

    it('defaults actorTemplate atespace to actor atespace and calls SuspendActor on Release when suspendOnRelease is true', async () => {
        const calls: Array<{ method: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const method = String(url).split('/').pop() ?? '';
            const headers = (init?.headers ?? {}) as Record<string, string>;
            const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
            calls.push({ method, headers, body });
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            return new Response(JSON.stringify({ actor: { state: 'SUSPENDED' } }), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            atespace: 'mj-browser',
            suspendOnRelease: true,
            warmIdleTtlSeconds: 600,
            fetchImpl: fetchMock as unknown as typeof fetch,
        });

        expect(runner.WarmIdleTtlSeconds).toBe(600);

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'durable-1' } });
        expect(calls.map((c) => c.method)).toEqual(['GetActor', 'CreateActor', 'ResumeActor']);
        expect(calls[1].headers['Authorization']).toBeUndefined();
        expect(calls[1].body).toEqual({
            actor: {
                metadata: { atespace: 'mj-browser', name: 'br-durable-1' },
                actorTemplate: { atespace: 'mj-browser', name: 'mj-chromium-headless' },
            },
        });

        await handle.Release();
        expect(calls.map((c) => c.method)).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'SuspendActor']);
    });
});
