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

    it('routes python execution to atenet-router with ate-target-actor header and clamped limits', async () => {
        const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            expect(String(url)).toBe('http://127.0.0.1:8000/v1/kernel/execute');
            const headers = init?.headers as Record<string, string>;
            expect(headers['ate-target-actor']).toBe('mj-code/code-py-run-42');
            expect(headers['x-mj-actor-template']).toBe('mj-python-datascience');

            const body = JSON.parse(String(init?.body)) as { timeoutSeconds: number; memoryLimitMB: number };
            // Excessive limits must be clamped before dispatch
            expect(body.timeoutSeconds).toBe(120);
            expect(body.memoryLimitMB).toBe(512);

            return new Response(
                JSON.stringify({
                    success: true,
                    output: { rows: 10, sum: 420 },
                    logs: ['loaded dataframe'],
                    executionTimeMs: 18,
                }),
                { status: 200 },
            );
        });

        const service = new CodeExecutionService({
            substrate: {
                routerBaseUrl: 'http://127.0.0.1:8000',
                atespace: 'mj-code',
                fetchImpl: fetchMock as unknown as typeof fetch,
            },
        });

        const res = await service.Execute({
            code: 'output = {"rows": 10, "sum": 420}',
            language: 'python',
            statefulSessionId: 'run-42',
            timeoutSeconds: 9999,
            memoryLimitMB: 8192,
        });

        expect(res.success).toBe(true);
        expect(res.output).toEqual({ rows: 10, sum: 420 });
        expect(res.logs).toEqual(['loaded dataframe']);
    });
});
