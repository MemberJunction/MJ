import { describe, expect, it, vi } from 'vitest';
import { SubstrateCodeExecutionBackend } from '../SubstrateCodeExecutionBackend';
import { CodeExecutionService } from '../CodeExecutionService';

describe('SubstrateCodeExecutionBackend', () => {
    it('builds valid DNS-1123 actor names with disjoint durable/ephemeral namespaces and collision resistance', () => {
        const backend = new SubstrateCodeExecutionBackend({ routerBaseUrl: 'http://127.0.0.1:8000' });
        const pyName = backend.BuildActorName('python', 'Run_123/ABC');
        expect(pyName).toMatch(/^code-py-s-run-123-abc-[a-f0-9]{8}$/);
        expect(pyName.length).toBeLessThanOrEqual(63);

        const pyVariant = backend.BuildActorName('python', 'Run-123-ABC');
        expect(pyVariant).not.toBe(pyName);

        const jsName = backend.BuildActorName('javascript', 'session-99');
        expect(jsName).toMatch(/^code-js-s-session-99-[a-f0-9]{8}$/);

        const ephName = backend.BuildActorName('python');
        expect(ephName).toMatch(/^code-py-eph-[a-f0-9]{16}$/);
        expect(ephName).not.toBe(pyName);

        expect(() => backend.BuildActorName('python', '')).toThrow(/non-empty/);
        expect(() => backend.BuildActorName('python', '   ')).toThrow(/non-empty/);
    });

    it('never deletes a durable session through an empty session ID', async () => {
        const deleted: string[] = [];
        let exists = false;

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://mock.invalid',
            ateApiBaseUrl: 'http://mock.invalid',
            fetchImpl: async (url, init) => {
                const method = String(url).split('/').pop();

                if (method === 'GetActor' && !exists) {
                    return new Response('missing', { status: 404 });
                }
                if (method === 'CreateActor') {
                    exists = true;
                }
                if (method === 'DeleteActor') {
                    deleted.push(String(init?.body));
                    exists = false;
                }

                return new Response(
                    JSON.stringify({
                        success: true,
                        output: 1,
                    }),
                );
            },
        });

        const first = await backend.Execute({
            language: 'python',
            code: 'output = 1',
            statefulSessionId: 'session',
        });

        expect(first.success).toBe(true);

        const blank = await backend.Execute({
            language: 'python',
            code: 'output = 2',
            statefulSessionId: '',
        });

        expect(blank.success).toBe(false);
        expect(blank.error).toContain('non-empty');
        expect(deleted).toHaveLength(0);
        expect(exists).toBe(true);
    });

    it('fails cleanly with a clear diagnostic when routerBaseUrl is not configured', async () => {
        const backend = new SubstrateCodeExecutionBackend({ routerBaseUrl: '' });
        const res = await backend.Execute({ code: 'output = 1 + 1', language: 'python' });
        expect(res.success).toBe(false);
        expect(res.error).toContain('SUBSTRATE_CODE_ROUTER_URL');
    });

    it('requires ateApiBaseUrl for ephemeral execution so temporary actors are never leaked unmanaged', async () => {
        const fetchMock: typeof fetch = vi.fn(async () => new Response('{}', { status: 200 }));
        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://127.0.0.1:8000',
            ateApiBaseUrl: '',
            fetchImpl: fetchMock,
        });

        const res = await backend.Execute({ code: 'output = 1', language: 'python' });
        expect(res.success).toBe(false);
        expect(res.error).toContain('ateApiBaseUrl');
        expect(fetchMock).not.toHaveBeenCalled();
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

    it('provisions cold durable python actor on demand, clamps limits, forwards kernelReset, and reuses warm actor on turn 2', async () => {
        const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
        let execCount = 0;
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
                execCount += 1;
                return new Response(
                    JSON.stringify({
                        success: true,
                        output: { rows: 10, sum: 420 },
                        logs: ['loaded dataframe'],
                        executionTimeMs: 18,
                        ...(execCount === 2 ? { kernelReset: true } : {}),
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
        expect(Number(calls[3].body.timeoutSeconds)).toBeGreaterThan(119);
        expect(Number(calls[3].body.timeoutSeconds)).toBeLessThanOrEqual(120);
        expect(calls[3].body.memoryLimitMB).toBe(512);
        expect(calls[3].headers['ate-target-actor']).toMatch(/^mj-code\/code-py-s-run-42-[a-f0-9]{8}$/);

        const res2 = await service.Execute({
            code: 'output = {"rows": 10, "sum": 420}',
            language: 'python',
            statefulSessionId: 'run-42',
        });
        expect(res2.success).toBe(true);
        expect(res2.kernelReset).toBe(true);
        expect(calls.map((c) => c.url.split('/').pop())).toEqual([
            'GetActor',
            'CreateActor',
            'ResumeActor',
            'execute',
            'execute',
        ]);
    });

    it('coordinates concurrent cold acquisitions for the same durable session so CreateActor runs once', async () => {
        let createCalls = 0;
        let exists = false;
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const op = String(url).split('/').pop() ?? '';
            if (op === 'GetActor') {
                await new Promise((r) => setTimeout(r, 15));
                return exists ? new Response(JSON.stringify({}), { status: 200 }) : new Response('missing', { status: 404 });
            }
            if (op === 'CreateActor') {
                createCalls += 1;
                exists = true;
                return new Response(JSON.stringify({}), { status: 200 });
            }
            if (op === 'ResumeActor') {
                return new Response(JSON.stringify({}), { status: 200 });
            }
            return new Response(JSON.stringify({ success: true, output: 'ok' }), { status: 200 });
        });

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://127.0.0.1:8000',
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            fetchImpl: fetchMock,
        });

        const [r1, r2] = await Promise.all([
            backend.Execute({ code: 'output = 1', language: 'python', statefulSessionId: 'shared-cold' }),
            backend.Execute({ code: 'output = 2', language: 'python', statefulSessionId: 'shared-cold' }),
        ]);

        expect(r1.success).toBe(true);
        expect(r2.success).toBe(true);
        expect(createCalls).toBe(1);
    });

    it('invalidates cached durable actor on HTTP 404 even when ateApiBaseUrl is configured and reprovisions cleanly', async () => {
        const ops: string[] = [];
        let actorAlive = false;
        let execCallCount = 0;

        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const op = String(url).split('/').pop() ?? '';
            ops.push(op);
            if (op === 'GetActor') {
                return actorAlive
                    ? new Response(JSON.stringify({}), { status: 200 })
                    : new Response('missing', { status: 404 });
            }
            if (op === 'CreateActor') {
                actorAlive = true;
                return new Response(JSON.stringify({}), { status: 200 });
            }
            if (op === 'ResumeActor') {
                return new Response(JSON.stringify({}), { status: 200 });
            }
            if (op === 'execute') {
                execCallCount += 1;
                if (execCallCount === 2) {
                    // Simulate actor disappearing remotely between turns
                    actorAlive = false;
                    return new Response('actor not found', { status: 404 });
                }
                return new Response(JSON.stringify({ success: true, output: execCallCount }), { status: 200 });
            }
            return new Response('unexpected', { status: 500 });
        });

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://127.0.0.1:8000',
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            fetchImpl: fetchMock,
        });

        const r1 = await backend.Execute({ code: 'output = 1', language: 'python', statefulSessionId: 'vanishing' });
        expect(r1.success).toBe(true);

        const r2 = await backend.Execute({ code: 'output = 2', language: 'python', statefulSessionId: 'vanishing' });
        expect(r2.success).toBe(true);
        expect(r2.output).toBe(3);
        expect(ops).toEqual([
            'GetActor',
            'CreateActor',
            'ResumeActor',
            'execute',
            'execute', // returns 404 -> invalidates cache -> reprovisions -> retries once
            'GetActor',
            'CreateActor',
            'ResumeActor',
            'execute',
        ]);
    });

    it('cleans up ephemeral python actors deterministically and tracks failed cleanups for reconciliation', async () => {
        let deleteAttempts = 0;
        const methods: string[] = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const op = String(url).split('/').pop() ?? '';
            methods.push(op);
            if (op === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            if (op === 'DeleteActor') {
                deleteAttempts += 1;
                if (deleteAttempts === 1) {
                    return new Response('temporary 503', { status: 503 });
                }
                return new Response(JSON.stringify({}), { status: 200 });
            }
            if (op === 'CreateActor') {
                return new Response(JSON.stringify({ actor: { metadata: { uid: 'eph-reconcile-uid', version: 1 } } }), { status: 200 });
            }
            if (op === 'ResumeActor') {
                return new Response(JSON.stringify({ actor: { metadata: { uid: 'eph-reconcile-uid', version: 2 } } }), { status: 200 });
            }
            if (op === 'execute') {
                return new Response(JSON.stringify({ success: true, output: 99, logs: [] }), { status: 200 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://127.0.0.1:8000',
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            fetchImpl: fetchMock,
        });

        const res = await backend.Execute({ code: 'output = 99', language: 'python' });
        expect(res.success).toBe(true);
        expect(res.output).toBe(99);
        expect(methods).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'execute', 'DeleteActor']);
        expect(backend.GetPendingCleanups()).toHaveLength(1);

        const reconciled = await backend.ReconcilePendingCleanups();
        expect(reconciled.Reconciled).toHaveLength(1);
        expect(reconciled.Remaining).toHaveLength(0);
    });

    it('short-circuits already-aborted requests before provisioning and sends /v1/kernel/cancel on active abort', async () => {
        const preAborted = new AbortController();
        preAborted.abort();
        const neverCalled: typeof fetch = vi.fn(async () => new Response('{}', { status: 200 }));
        const backend1 = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://127.0.0.1:8000',
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            fetchImpl: neverCalled,
        });
        const preRes = await backend1.Execute({
            code: 'output = 1',
            language: 'python',
            statefulSessionId: 'pre-abort',
            abortSignal: preAborted.signal,
        });
        expect(preRes.success).toBe(false);
        expect(preRes.errorType).toBe('TIMEOUT');
        expect(neverCalled).not.toHaveBeenCalled();

        // Active abort propagates POST /v1/kernel/cancel with the same requestId
        const activeAbort = new AbortController();
        let capturedExecReqId = '';
        let capturedCancelReqId = '';
        const fetchActive: typeof fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const urlStr = String(url);
            const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            if (urlStr.endsWith('/v1/kernel/cancel')) {
                capturedCancelReqId = String(body.requestId ?? '');
                return new Response(JSON.stringify({ cancelled: true }), { status: 200 });
            }
            if (urlStr.endsWith('/v1/kernel/execute')) {
                capturedExecReqId = String(body.requestId ?? '');
                return new Promise<Response>((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const backend2 = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://127.0.0.1:8000',
            ateApiBaseUrl: '',
            fetchImpl: fetchActive,
        });
        const execPromise = backend2.Execute({
            code: 'import time; time.sleep(10)',
            language: 'python',
            statefulSessionId: 'active-abort',
            abortSignal: activeAbort.signal,
        });
        await new Promise((r) => setTimeout(r, 15));
        activeAbort.abort();
        const activeRes = await execPromise;

        expect(activeRes.success).toBe(false);
        expect(activeRes.errorType).toBe('TIMEOUT');
        expect(capturedExecReqId).toBeTruthy();
        expect(capturedCancelReqId).toBe(capturedExecReqId);
    });

    it('runs compensating DeleteActor when ResumeActor fails during cold provisioning', async () => {
        const methods: string[] = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const op = String(url).split('/').pop() ?? '';
            methods.push(op);
            if (op === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            if (op === 'CreateActor') {
                return new Response(JSON.stringify({ actor: { metadata: { uid: 'cold-fail-uid', version: 1 } } }), { status: 200 });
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

        const expectedActorName = backend.BuildActorName('python', 'sess-1');
        await backend.SuspendSession('python', 'sess-1');
        await backend.DeleteSession('python', 'sess-1');

        expect(calls).toEqual([
            {
                url: 'http://127.0.0.1:8080/substrate.ateapi.v1.Control/SuspendActor',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer code-ate-token',
                },
                body: { actor: { atespace: 'mj-code', name: expectedActorName } },
            },
            {
                url: 'http://127.0.0.1:8080/substrate.ateapi.v1.Control/DeleteActor',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer code-ate-token',
                },
                body: { actor: { atespace: 'mj-code', name: expectedActorName } },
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

    it('P0-04 (Astra §7): retires failed compensation when a session recovers', async () => {
        let exists = false;
        let failing = true;

        const b = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://mock.invalid',
            ateApiBaseUrl: 'http://mock.invalid',
            fetchImpl: async (url) => {
                const op = String(url).split('/').pop();

                if (op === 'GetActor' && !exists)
                    return new Response('', { status: 404 });

                if (op === 'CreateActor') exists = true;

                if (failing && (op === 'ResumeActor' || op === 'DeleteActor'))
                    return new Response('', { status: 503 });

                if (op === 'DeleteActor') exists = false;

                return Response.json({ success: true });
            },
        });

        const run = () =>
            b.Execute({
                language: 'python',
                code: 'x=1',
                statefulSessionId: 's',
            });

        expect((await run()).success).toBe(false);
        failing = false;
        expect((await run()).success).toBe(true);

        await b.ReconcilePendingCleanups();
        expect(exists).toBe(true);
    });
});


describe('Round 5 regressions (#7315 — Astra R4)', () => {
    it('preserves a session recovered by another backend', async () => {
        let exists = false,
            failing = true;
        const fetchImpl: typeof fetch = async (url) => {
            const op = String(url).split('/').pop();
            if (op === 'GetActor' && !exists) return new Response('', { status: 404 });
            if (op === 'CreateActor') exists = true;
            if (failing && (op === 'ResumeActor' || op === 'DeleteActor'))
                return new Response('', { status: 503 });
            if (op === 'DeleteActor') exists = false;
            return Response.json({ success: true });
        };
        const make = () =>
            new SubstrateCodeExecutionBackend({
                routerBaseUrl: 'http://r',
                ateApiBaseUrl: 'http://a',
                fetchImpl,
            });
        const a = make();
        const req = {
            language: 'python',
            code: 'x=1',
            statefulSessionId: 's',
        } as const;

        expect((await a.Execute(req)).success).toBe(false);
        failing = false;
        expect((await make().Execute(req)).success).toBe(true);
        await a.ReconcilePendingCleanups();
        expect(exists).toBe(true);
    });

    it('P0-04: passes conditional DeleteOptions (uid + version) and preserves replacement/mutated actors', async () => {
        const deletedOptions: Array<Record<string, unknown> | undefined> = [];
        let actorState: { uid: string; version: number; state: string } | null = null;
        let failOnce = true;

        const fetchImpl: typeof fetch = async (url, init) => {
            const op = String(url).split('/').pop();
            const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
            if (op === 'GetActor') {
                if (!actorState) return new Response('', { status: 404 });
                return Response.json({
                    metadata: { atespace: 'mj-code', name: 's', uid: actorState.uid, version: actorState.version },
                    status: { state: actorState.state },
                });
            }
            if (op === 'CreateActor') {
                actorState = { uid: 'uid-1', version: 1, state: 'ACTOR_STATE_SUSPENDED' };
                return Response.json({
                    metadata: { atespace: 'mj-code', name: 's', uid: 'uid-1', version: 1 },
                    status: { state: 'ACTOR_STATE_SUSPENDED' },
                });
            }
            if (op === 'ResumeActor') {
                if (failOnce) return new Response('unavailable', { status: 503 });
                actorState = { uid: actorState?.uid ?? 'uid-1', version: (actorState?.version ?? 1) + 1, state: 'ACTOR_STATE_RUNNING' };
                return Response.json({
                    metadata: { atespace: 'mj-code', name: 's', uid: actorState.uid, version: actorState.version },
                    status: { state: actorState.state },
                });
            }
            if (op === 'DeleteActor') {
                deletedOptions.push(body.options as Record<string, unknown> | undefined);
                if (failOnce) return new Response('unavailable', { status: 503 });
                actorState = null;
                return Response.json({});
            }
            return Response.json({ success: true });
        };

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            fetchImpl,
        });
        expect((await backend.Execute({ language: 'python', code: 'x=1', statefulSessionId: 'cond' })).success).toBe(false);
        expect(deletedOptions[0]).toEqual({ uid: 'uid-1', version: 1 });

        // Untouched failed actor (uid-1, version 1) is cleanly reconciled with conditional DeleteOptions
        failOnce = false;
        const rec = await backend.ReconcilePendingCleanups();
        expect(rec.Reconciled).toHaveLength(1);
        expect(deletedOptions[1]).toEqual({ uid: 'uid-1', version: 1 });
        expect(actorState).toBeNull();
    });

    it('P1-08: independently bounds a short-deadline request joining a longer cold acquisition', async () => {
        let releaseCreate!: () => void;
        const fetchImpl: typeof fetch = async (url, init) => {
            const op = String(url).split('/').pop();
            if (op === 'GetActor') return new Response('', { status: 404 });
            if (op === 'CreateActor') {
                await new Promise<void>((r) => {
                    releaseCreate = r;
                });
                return Response.json({ metadata: { uid: 'u1', version: 1 } });
            }
            if (op === 'ResumeActor') {
                return Response.json({ metadata: { uid: 'u1', version: 2 }, status: { state: 'ACTOR_STATE_RUNNING' } });
            }
            if (op === 'execute') {
                return Response.json({ success: true, output: 'ok' });
            }
            void init;
            return Response.json({});
        };

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            fetchImpl,
        });

        // Long caller starts cold acquisition (5s budget)
        const longReq = backend.Execute({
            language: 'python',
            code: '1',
            statefulSessionId: 'shared-cold',
            timeoutSeconds: 5,
        });

        // Wait a tick so CreateActor is in flight
        await new Promise((r) => setTimeout(r, 15));

        // Short caller joins with an explicit AbortController cancelled at 40ms
        const shortAc = new AbortController();
        const t0 = Date.now();
        setTimeout(() => shortAc.abort(), 40);
        const shortRes = await backend.Execute({
            language: 'python',
            code: '2',
            statefulSessionId: 'shared-cold',
            timeoutSeconds: 5,
            abortSignal: shortAc.signal,
        });
        const elapsed = Date.now() - t0;

        expect(shortRes.success).toBe(false);
        expect(shortRes.errorType).toBe('TIMEOUT');
        expect(elapsed).toBeLessThan(400);

        // Long caller still succeeds once CreateActor finishes
        releaseCreate();
        const longRes = await longReq;
        expect(longRes.success).toBe(true);
        expect(longRes.output).toBe('ok');
    });

    it('P1-08: does not block a cancelled caller on a stalled compensating DeleteActor', async () => {
        let resumeStarted!: () => void;
        const resumeReady = new Promise<void>((r) => {
            resumeStarted = r;
        });
        let releaseStalledDelete!: () => void;

        const fetchImpl: typeof fetch = async (url, init) => {
            const op = String(url).split('/').pop();
            if (op === 'GetActor') return new Response('', { status: 404 });
            if (op === 'CreateActor') return Response.json({ metadata: { uid: 'u-stall', version: 1 } });
            if (op === 'ResumeActor') {
                resumeStarted();
                return await new Promise<Response>((_, reject) => {
                    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                });
            }
            if (op === 'DeleteActor') {
                await new Promise<void>((r) => {
                    releaseStalledDelete = r;
                });
                return Response.json({});
            }
            return Response.json({});
        };

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            fetchImpl,
        });

        const ac = new AbortController();
        const execPromise = backend.Execute({
            language: 'python',
            code: 'x=1',
            statefulSessionId: 'stall-del',
            abortSignal: ac.signal,
        });
        await resumeReady;
        const t0 = Date.now();
        ac.abort();
        const res = await execPromise;
        const elapsed = Date.now() - t0;

        expect(res.success).toBe(false);
        expect(res.errorType).toBe('TIMEOUT');
        expect(elapsed).toBeLessThan(300);
        expect(backend.GetPendingCleanups()).toHaveLength(1);

        // Unblock background delete cleanly
        releaseStalledDelete();
        await new Promise((r) => setTimeout(r, 10));
        expect(backend.GetPendingCleanups()).toHaveLength(0);
    });

    it('P1-09: waits for in-flight reconciliation, rechecks readiness, and reprovisions before executing', async () => {
        const ops: string[] = [];
        let actorExists = false;
        let failFirstResume = true;
        let failFirstDelete = true;
        let deleteInFlightStarted!: () => void;
        const deleteInFlight = new Promise<void>((r) => {
            deleteInFlightStarted = r;
        });
        let releaseReconDelete!: () => void;

        const fetchImpl: typeof fetch = async (url) => {
            const op = String(url).split('/').pop() ?? '';
            ops.push(op);
            if (op === 'GetActor') {
                if (!actorExists) return new Response('', { status: 404 });
                return Response.json({
                    metadata: { uid: 'u-recon', version: 1 },
                    status: { state: 'ACTOR_STATE_SUSPENDED' },
                });
            }
            if (op === 'CreateActor') {
                actorExists = true;
                return Response.json({
                    metadata: { uid: 'u-recon', version: 1 },
                    status: { state: 'ACTOR_STATE_SUSPENDED' },
                });
            }
            if (op === 'ResumeActor') {
                if (failFirstResume) {
                    failFirstResume = false;
                    return new Response('boom', { status: 503 });
                }
                return Response.json({
                    metadata: { uid: 'u-recon', version: 2 },
                    status: { state: 'ACTOR_STATE_RUNNING' },
                });
            }
            if (op === 'DeleteActor') {
                if (failFirstDelete) {
                    failFirstDelete = false;
                    return new Response('503', { status: 503 });
                }
                deleteInFlightStarted();
                await new Promise<void>((r) => {
                    releaseReconDelete = r;
                });
                actorExists = false;
                return Response.json({});
            }
            if (op === 'execute') {
                if (!actorExists) {
                    return new Response('actor missing', { status: 404 });
                }
                return Response.json({ success: true, output: 'reprovisioned-ok' });
            }
            return Response.json({});
        };

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            fetchImpl,
        });

        // Trigger failed provisioning + failed compensating delete -> pending cleanup recorded
        expect((await backend.Execute({ language: 'python', code: '1', statefulSessionId: 'recon-race' })).success).toBe(false);

        // Start reconciliation and pause mid-DeleteActor
        const reconPromise = backend.ReconcilePendingCleanups();
        await deleteInFlight;

        // While reconciliation is deleting the actor, a new Execute arrives
        const execPromise = backend.Execute({ language: 'python', code: '2', statefulSessionId: 'recon-race' });

        // Complete reconciliation deletion
        releaseReconDelete();
        await reconPromise;

        // Execute MUST reprovision (GetActor -> CreateActor -> ResumeActor) before calling /execute
        const execRes = await execPromise;
        expect(execRes.success).toBe(true);
        expect(execRes.output).toBe('reprovisioned-ok');
        expect(ops.slice(-4)).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'execute']);
    });


    it('never adopts a replacement for cleanup', async () => {
        const deleted: string[] = [];
        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            fetchImpl: async (url, init) => {
                const op = String(url).split('/').pop();
                if (op === 'GetActor') return new Response(null, { status: 404 });
                if (op === 'CreateActor')
                    return Response.json({
                        metadata: { uid: 'A', version: 1 },
                    });
                if (op === 'ResumeActor')
                    return Response.json({
                        actor: { metadata: { uid: 'B', version: 2 } },
                    });
                if (op === 'DeleteActor') deleted.push(String(init?.body));
                return Response.json({ success: true });
            },
        });

        await backend.Execute({ language: 'python', code: 'x=1' });
        expect(deleted.join()).not.toContain('"uid":"B"');
    });

    it('P0-04: recomputes creation ownership on router-404 retry so another owner actor is never deleted', async () => {
        const deleted: string[] = [];
        let firstExec = true;
        let getCount = 0;
        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            fetchImpl: async (url, init) => {
                const op = String(url).split('/').pop();
                if (op === 'GetActor') {
                    getCount += 1;
                    if (getCount === 1) return new Response(null, { status: 404 });
                    // On retry, actor B already exists (owned by someone else)
                    return Response.json({ metadata: { uid: 'B-external', version: 5 }, status: { state: 'ACTOR_STATE_SUSPENDED' } });
                }
                if (op === 'CreateActor') {
                    return Response.json({ metadata: { uid: 'A-mine', version: 1 } });
                }
                if (op === 'ResumeActor') {
                    const body = init?.body ? (JSON.parse(String(init.body)) as { options?: { uid?: string } }) : {};
                    return Response.json({ metadata: { uid: body.options?.uid ?? 'A-mine', version: 2 } });
                }
                if (op === 'execute') {
                    if (firstExec) {
                        firstExec = false;
                        return new Response('gone', { status: 404 });
                    }
                    return Response.json({ success: true, output: 'ok' });
                }
                if (op === 'DeleteActor') {
                    deleted.push(String(init?.body));
                }
                return Response.json({});
            },
        });

        const res = await backend.Execute({ language: 'python', code: 'x=1' });
        expect(res.success).toBe(true);
        // Must NOT delete B-external because this invocation did not create B-external
        expect(deleted).toHaveLength(0);
    });

    it('P1-08: keeps deadline and external abort active through final ephemeral cleanup', async () => {
        let deleteStarted!: () => void;
        const deleteReady = new Promise<void>((r) => {
            deleteStarted = r;
        });
        let releaseStalledDelete!: () => void;

        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            cleanupTimeoutMs: 250,
            fetchImpl: async (url, init) => {
                const op = String(url).split('/').pop();
                if (op === 'GetActor') return new Response(null, { status: 404 });
                if (op === 'CreateActor') return Response.json({ metadata: { uid: 'eph-1', version: 1 } });
                if (op === 'ResumeActor') return Response.json({ metadata: { uid: 'eph-1', version: 2 } });
                if (op === 'execute') return Response.json({ success: true, output: 42 });
                if (op === 'DeleteActor') {
                    deleteStarted();
                    return await new Promise<Response>((_, reject) => {
                        releaseStalledDelete = () => reject(new Error('manual release'));
                        init?.signal?.addEventListener('abort', () => reject(new Error('cleanup aborted')), { once: true });
                    });
                }
                return Response.json({});
            },
        });

        const ac = new AbortController();
        const t0 = Date.now();
        const execPromise = backend.Execute({
            language: 'python',
            code: 'output = 42',
            timeoutSeconds: 5,
            abortSignal: ac.signal,
        });
        await deleteReady;
        // Abort while final ephemeral cleanup is stalled -> MUST return immediately!
        ac.abort();
        const res = await execPromise;
        const elapsed = Date.now() - t0;

        expect(res.success).toBe(true);
        expect(res.output).toBe(42);
        expect(elapsed).toBeLessThan(200);
        // Internal cleanup timer bounds the background delete too so reconciliation stays unblocked
        await new Promise((r) => setTimeout(r, 300));
        expect(backend.GetPendingCleanups()).toHaveLength(1);
        void releaseStalledDelete;
    });


    for (const mode of ['same', 'unidentified', 'stalled'] as const) {
        it(mode, async () => {
            let reads = 0;
            let calls = 0;
            let deletes = 0;

            const b = new SubstrateCodeExecutionBackend({
                routerBaseUrl: 'http://r',
                ateApiBaseUrl: 'http://a',
                cleanupTimeoutMs: 20,
                fetchImpl: async (url) => {
                    const op = String(url).split('/').pop();

                    if (op === 'GetActor' && !reads++) return new Response(null, { status: 404 });

                    if (op === 'CreateActor')
                        return Response.json({
                            metadata: {
                                uid: mode === 'unidentified' ? undefined : 'A',
                                version: 1,
                            },
                        });

                    if (op === 'execute' && mode === 'same' && !calls++)
                        return new Response(null, { status: 404 });

                    if (op === 'DeleteActor' && ++deletes === 1 && mode === 'stalled')
                        return new Promise<Response>(() => {});

                    return Response.json({
                        success: true,
                        metadata: {
                            uid: mode === 'unidentified' ? 'B' : 'A',
                            version: 2,
                        },
                    });
                },
            });

            await b.Execute({
                language: 'python',
                code: 'pass',
                timeoutSeconds: 1,
            });

            await b.ReconcilePendingCleanups();

            expect(deletes).toBe(mode === 'same' ? 1 : mode === 'stalled' ? 2 : 0);
        });
    }

    it('P0-04 (R7): refuses ephemeral DeleteActor when both CreateActor and ResumeActor omit metadata.uid', async () => {
        let deletes = 0;
        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            cleanupTimeoutMs: 20,
            fetchImpl: async (url) => {
                const op = String(url).split('/').pop();
                if (op === 'GetActor') return new Response(null, { status: 404 });
                if (op === 'CreateActor') return Response.json({ metadata: { version: 1 } });
                if (op === 'ResumeActor') return Response.json({ metadata: { version: 2 } });
                if (op === 'DeleteActor') {
                    deletes += 1;
                    return Response.json({});
                }
                return Response.json({ success: true, output: 1, logs: [] });
            },
        });

        const res = await backend.Execute({ language: 'python', code: 'output = 1', timeoutSeconds: 1 });
        expect(res.success).toBe(true);
        await backend.ReconcilePendingCleanups();
        expect(deletes).toBe(0);
    });

    it('P0-04 (R7): refuses compensating DeleteActor when CreateActor omits metadata.uid and ResumeActor returns 503', async () => {
        let deletes = 0;
        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            cleanupTimeoutMs: 20,
            fetchImpl: async (url) => {
                const op = String(url).split('/').pop();
                if (op === 'GetActor') return new Response(null, { status: 404 });
                if (op === 'CreateActor') return Response.json({ metadata: { version: 1 } });
                if (op === 'ResumeActor') return new Response('unavailable', { status: 503 });
                if (op === 'DeleteActor') {
                    deletes += 1;
                    return Response.json({});
                }
                return Response.json({});
            },
        });

        const res = await backend.Execute({
            language: 'python',
            code: 'output = 1',
            statefulSessionId: 'unidentified-503',
            timeoutSeconds: 1,
        });
        expect(res.success).toBe(false);
        await backend.ReconcilePendingCleanups();
        expect(deletes).toBe(0);
    });

    it('P1-08 (R7): bounds hung reconciliation GetActor by cleanupTimeoutMs so subsequent durable execution succeeds', async () => {
        let getCalls = 0;
        let resumeCalls = 0;
        let deleteCalls = 0;
        const backend = new SubstrateCodeExecutionBackend({
            routerBaseUrl: 'http://r',
            ateApiBaseUrl: 'http://a',
            cleanupTimeoutMs: 20,
            fetchImpl: async (url) => {
                const op = String(url).split('/').pop();
                if (op === 'GetActor') {
                    getCalls += 1;
                    if (getCalls === 1) {
                        return new Response(null, { status: 404 });
                    }
                    if (getCalls === 2) {
                        // Hung GetActor during ReconcilePendingCleanups — ignores abort signal.
                        return new Promise<Response>(() => {});
                    }
                    return Response.json({ actor: { metadata: { uid: 'uid-hang', version: 2 } } });
                }
                if (op === 'CreateActor') {
                    return Response.json({ actor: { metadata: { uid: 'uid-hang', version: 1 } } });
                }
                if (op === 'ResumeActor') {
                    resumeCalls += 1;
                    if (resumeCalls === 1) {
                        return new Response('unavailable', { status: 503 });
                    }
                    return Response.json({ actor: { metadata: { uid: 'uid-hang', version: 2 } } });
                }
                if (op === 'DeleteActor') {
                    deleteCalls += 1;
                    return new Response('transient delete failure', { status: 503 });
                }
                return Response.json({ success: true, output: 'ok', logs: [] });
            },
        });

        // 1. Initial durable cold provision fails on ResumeActor; compensating DeleteActor fails 503.
        const first = await backend.Execute({
            language: 'python',
            code: 'output = 1',
            statefulSessionId: 'hang-reconcile',
            timeoutSeconds: 1,
        });
        expect(first.success).toBe(false);
        expect(deleteCalls).toBe(1);
        expect(backend.GetPendingCleanups()).toHaveLength(1);

        // 2. ReconcilePendingCleanups hits hung GetActor — MUST settle promptly at cleanupTimeoutMs (20ms).
        const t0 = Date.now();
        const rec = await backend.ReconcilePendingCleanups();
        expect(Date.now() - t0).toBeLessThan(1000);
        expect(rec.Reconciled).toHaveLength(0);
        expect(rec.Remaining).toHaveLength(1);

        // 3. Subsequent durable execution must NOT hang on orphaned inFlightCleanups and must succeed!
        const second = await backend.Execute({
            language: 'python',
            code: 'output = "ok"',
            statefulSessionId: 'hang-reconcile',
            timeoutSeconds: 1,
        });
        expect(second.success).toBe(true);
        expect(second.output).toBe('ok');
    });
});
