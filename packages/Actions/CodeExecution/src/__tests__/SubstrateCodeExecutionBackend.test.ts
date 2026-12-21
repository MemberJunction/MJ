import { describe, expect, it, vi } from 'vitest';
import { SubstrateCodeExecutionBackend } from '../SubstrateCodeExecutionBackend';
import { CodeExecutionService } from '../CodeExecutionService';

describe('SubstrateCodeExecutionBackend', () => {
    it('builds valid DNS-1123 actor names for python and stateful js sessions', () => {
        const backend = new SubstrateCodeExecutionBackend({ routerBaseUrl: 'http://127.0.0.1:8000' });
        const pyName = backend.BuildActorName('python', 'Run_123/ABC');
        expect(pyName).toBe('code-py-run-123-abc');
        expect(pyName.length).toBeLessThanOrEqual(63);

        const jsName = backend.BuildActorName('javascript', 'session-99');
        expect(jsName).toBe('code-js-session-99');
    });

    it('fails cleanly with a clear diagnostic when routerBaseUrl is not configured', async () => {
        const backend = new SubstrateCodeExecutionBackend({ routerBaseUrl: '' });
        const res = await backend.Execute({ code: 'output = 1 + 1', language: 'python' });
        expect(res.success).toBe(false);
        expect(res.error).toContain('SUBSTRATE_CODE_ROUTER_URL');
    });

    it('rejects stateful JavaScript when no custom nodeTemplateName kernel workload is configured', async () => {
        const fetchMock: typeof fetch = vi.fn(async () => new Response('{}', { status: 200 }));
        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://127.0.0.1:8000',
            fetchImpl: fetchMock,
        });

        const res = await backend.Execute({
            code: 'output = 1 + 1;',
            language: 'javascript',
            statefulSessionId: 'js-sess-1',
        });
        expect(res.success).toBe(false);
        expect(res.error).toContain('nodeTemplateName');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('provisions cold durable python actor on demand, clamps limits, and reuses warm actor on turn 2', async () => {
        const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const urlStr = String(url);
            const headers = (init?.headers ?? {}) as Record<string, string>;
            const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            calls.push({ url: urlStr, headers, body });

            if (urlStr.endsWith('/GetActor')) {
                return new Response('not found', { status: 404 });
            }
            if (urlStr.endsWith('/CreateActor') || urlStr.endsWith('/ResumeActor')) {
                return new Response(JSON.stringify({}), { status: 200 });
            }
            if (urlStr.endsWith('/v1/kernel/execute')) {
                return new Response(
                    JSON.stringify({
                        success: true,
                        output: { rows: 10, sum: 420 },
                        logs: ['loaded dataframe'],
                        executionTimeMs: 18,
                    }),
                    { status: 200 },
                );
            }
            return new Response('unexpected', { status: 500 });
        });

        const service = new CodeExecutionService({
            substrate: {
                routerBaseUrl: 'http://127.0.0.1:8000',
                ateApiBaseUrl: 'http://127.0.0.1:8080',
                atespace: 'mj-code',
                fetchImpl: fetchMock,
            },
        });

        const res1 = await service.Execute({
            code: 'output = {"rows": 10, "sum": 420}',
            language: 'python',
            statefulSessionId: 'run-42',
            timeoutSeconds: 9999,
            memoryLimitMB: 8192,
        });

        expect(res1.success).toBe(true);
        expect(res1.output).toEqual({ rows: 10, sum: 420 });
        expect(calls.map((c) => c.url.split('/').pop())).toEqual([
            'GetActor',
            'CreateActor',
            'ResumeActor',
            'execute',
        ]);
        // Excessive limits must be clamped before dispatch
        expect(calls[3].body.timeoutSeconds).toBe(120);
        expect(calls[3].body.memoryLimitMB).toBe(512);
        expect(calls[3].headers['ate-target-actor']).toBe('mj-code/code-py-run-42');

        // Turn 2 reuses the already-warm durable actor without reprovisioning
        const res2 = await service.Execute({
            code: 'output = 42',
            language: 'python',
            statefulSessionId: 'run-42',
        });
        expect(res2.success).toBe(true);
        expect(calls.map((c) => c.url.split('/').pop())).toEqual([
            'GetActor',
            'CreateActor',
            'ResumeActor',
            'execute',
            'execute',
        ]);
    });

    it('provisions and deterministically deletes ephemeral python actors after execution', async () => {
        const methods: string[] = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const urlStr = String(url);
            const op = urlStr.split('/').pop() ?? '';
            methods.push(op);
            if (op === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            if (op === 'execute') {
                return new Response(JSON.stringify({ success: true, output: 99, logs: [] }), { status: 200 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://127.0.0.1:8000',
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            atespace: 'mj-code',
            fetchImpl: fetchMock,
        });

        const res = await backend.Execute({
            code: 'output = 99',
            language: 'python',
        });
        expect(res.success).toBe(true);
        expect(res.output).toBe(99);
        expect(methods).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'execute', 'DeleteActor']);
    });

    it('runs compensating DeleteActor when ResumeActor fails during cold provisioning', async () => {
        const methods: string[] = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const op = String(url).split('/').pop() ?? '';
            methods.push(op);
            if (op === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            if (op === 'ResumeActor') {
                return new Response('worker unavailable', { status: 503 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://127.0.0.1:8000',
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            fetchImpl: fetchMock,
        });

        const res = await backend.Execute({
            code: 'output = 1',
            language: 'python',
            statefulSessionId: 'cold-fail',
        });
        expect(res.success).toBe(false);
        expect(res.error).toContain('ResumeActor failed (503');
        expect(methods).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'DeleteActor']);
    });

    it('sends Authorization bearer header on SuspendSession and DeleteSession when ateApiToken is configured', async () => {
        const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            calls.push({
                url: String(url),
                headers: (init?.headers ?? {}) as Record<string, string>,
                body: JSON.parse(String(init?.body)) as Record<string, unknown>,
            });
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const backend = new SubstrateCodeExecutionBackend({
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            ateApiToken: 'code-ate-token',
            atespace: 'mj-code',
            fetchImpl: fetchMock,
        });

        await backend.SuspendSession('python', 'sess-1');
        await backend.DeleteSession('python', 'sess-1');

        expect(calls).toEqual([
            {
                url: 'http://127.0.0.1:8080/substrate.ateapi.v1.Control/SuspendActor',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer code-ate-token',
                },
                body: { actor: { atespace: 'mj-code', name: 'code-py-sess-1' } },
            },
            {
                url: 'http://127.0.0.1:8080/substrate.ateapi.v1.Control/DeleteActor',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer code-ate-token',
                },
                body: { actor: { atespace: 'mj-code', name: 'code-py-sess-1' } },
            },
        ]);
    });

    it('reports unsuccessful lifecycle control requests instead of swallowing HTTP 503', async () => {
        const backend = new SubstrateCodeExecutionBackend({
            ateApiBaseUrl: 'http://mock.invalid',
            fetchImpl: async () => new Response('unavailable', { status: 503 }),
        });

        await expect(backend.SuspendSession('python', 'session-1')).rejects.toThrow(/503/);
        await expect(backend.DeleteSession('python', 'session-1')).rejects.toThrow(/503/);
    });
});
