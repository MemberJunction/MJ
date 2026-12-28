import { afterEach, describe, expect, it, vi } from 'vitest';
import { PIIProtectionEngine, PIIStage2FailedClosedError, type PIIBatchExtractRequest } from '@memberjunction/pii-protection';
import { FromPresidioEntityType, PresidioAnalyzerPIIDetector, ToPresidioEntityType, ToPresidioEntityTypes } from '../index.js';

const request: PIIBatchExtractRequest = { Texts: ['Ada'], EntityTypes: ['PERSON'], ScoreThreshold: 0.6 };
const hit = { start: 0, end: 3, entity_type: 'PERSON', score: 0.9 };
const hangingFetch: typeof fetch = () => new Promise<Response>(() => { /* ignores abort */ });

afterEach(() => vi.unstubAllEnvs());

describe('Presidio labels', () => {
    it('round-trips standard, financial, clinical and custom labels', () => {
        for (const label of [
            'PERSON', 'LOCATION', 'ORGANIZATION', 'DATE_TIME', 'US_SSN', 'US_ITIN', 'CREDIT_CARD', 'IBAN_CODE',
            'EMAIL_ADDRESS', 'PHONE_NUMBER', 'IP_ADDRESS', 'US_PASSPORT', 'US_DRIVER_LICENSE', 'MEDICAL_LICENSE',
            'NRP', 'US_BANK_NUMBER', 'MEDICAL_CONDITION', 'MEDICAL_MEDICATION', 'US_MBI', 'HEALTH_PLAN_ID', 'MRN', 'BADGE',
        ]) {
            expect(ToPresidioEntityType(FromPresidioEntityType(label))).toBe(label);
        }
        expect(FromPresidioEntityType('US_BANK_NUMBER')).toBe('FINANCIAL_ACCOUNT');
        expect(FromPresidioEntityType('NRP')).toBe('CUSTOM:NRP');
        expect(FromPresidioEntityType('MEDICAL_DISEASE_DISORDER')).toBe('MEDICAL_CONDITION');
        expect(FromPresidioEntityType('CUSTOM:BADGE')).toBe('CUSTOM:BADGE');
        expect(ToPresidioEntityTypes(['MEDICAL_CONDITION', 'MEDICAL_CONDITION', 'API_KEY']))
            .toEqual(['MEDICAL_CONDITION', 'MEDICAL_DISEASE_DISORDER']);
    });
});

describe('PresidioAnalyzerPIIDetector', () => {
    it('infers tier from parsed loopback hosts, reads env, and honors explicit tier', () => {
        vi.stubEnv('MJ_PRESIDIO_ANALYZER_URL', undefined);
        expect(new PresidioAnalyzerPIIDetector().TrustTier).toBe('Local');
        vi.stubEnv('MJ_PRESIDIO_ANALYZER_URL', 'https://localhost.private.example');
        expect(new PresidioAnalyzerPIIDetector().TrustTier).toBe('VPC_Private');
        for (const host of ['localhost', '127.1.2.3', '[::1]']) {
            expect(new PresidioAnalyzerPIIDetector({ BaseUrl: `http://${host}` }).TrustTier).toBe('Local');
        }
        expect(new PresidioAnalyzerPIIDetector({ TrustTier: 'BAA_Cloud' }).TrustTier).toBe('BAA_Cloud');
    });

    it('rejects invalid endpoint, credentials, headers and resource limits safely', () => {
        for (const options of [{ BaseUrl: 'https://user:secret@example.com' }, { BaseUrl: 'invalid-secret' },
            { ApiKey: 'x\nsecret' }, { TimeoutMs: 0 }, { MaxConcurrency: -1 }]) {
            expect(() => new PresidioAnalyzerPIIDetector(options)).toThrow(/^((?!secret).)*$/);
        }
    });

    it('sends normalized requests, refuses redirects, and converts Python offsets before L0 redaction', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => Response.json([
            { ...hit, start: 2, end: 5, score: 1.1 },
            { ...hit, entity_type: 'OUT_OF_POLICY' },
            { ...hit, score: 0.2 },
        ]));
        const model = new PresidioAnalyzerPIIDetector({
            BaseUrl: 'https://private.example/path//', Authorization: 'Bearer secret', ApiKey: 'key',
            Headers: { 'x-tenant': 'test' }, FetchImpl: fetchImpl,
        });
        const input = { ...request, Texts: ['🦋 Ada'], Language: 'de', ContextWords: ['name'], AllowList: ['other'] };
        expect(await model.ExtractSpans(input)).toEqual([[{ Start: 3, End: 6, EntityType: 'PERSON', Score: 1, Priority: 0 }]]);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe('https://private.example/path/analyze');
        expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        const headers = new Headers(init?.headers);
        expect(headers.get('authorization')).toBe('Bearer secret');
        expect(headers.get('x-api-key')).toBe('key');
        expect(headers.get('x-tenant')).toBe('test');
        expect(headers.get('content-type')).toBe('application/json');
        expect(JSON.parse(String(init?.body))).toEqual({
            text: '🦋 Ada', entities: ['PERSON'], language: 'de', score_threshold: 0.6,
            context: ['name'], allow_list: ['other'],
        });
        const engine = new PIIProtectionEngine({ Stage2Model: model });
        const result = await engine.Redact('🦋 Ada', { EntityTypes: ['PERSON'], EnableStage2: 'Always' });
        expect(result.RedactedText).toBe('🦋 [REDACTED_PERSON]');
    });

    it('bounds concurrent requests and orders concurrent responses by input, skipping empty documents', async () => {
        let active = 0;
        let peak = 0;
        const model = new PresidioAnalyzerPIIDetector({
            MaxConcurrency: 2,
            FetchImpl: async (_, init) => {
                const { text }: { text: string } = JSON.parse(String(init?.body));
                peak = Math.max(++active, peak);
                await new Promise(resolve => setTimeout(resolve, text === 'first' ? 20 : 1));
                active--;
                return Response.json([{ ...hit, end: text.length }]);
            },
        });
        expect(model.EstimateBatchTimeoutMs(100, 0, ['a', 'b', 'c'])).toBe(200);
        const results = await model.ExtractSpans({ ...request, Texts: ['first', '', '2', 'third', 'four'] });
        expect(results.map(list => list[0]?.End)).toEqual([5, undefined, 1, 5, 4]);
        expect(peak).toBe(2);
    });

    it('avoids egress when there are no supported requested entities', async () => {
        const fetchImpl = vi.fn<typeof fetch>();
        const model = new PresidioAnalyzerPIIDetector({ FetchImpl: fetchImpl });
        expect(await model.ExtractSpans({ ...request, EntityTypes: ['API_KEY'] })).toEqual([[]]);
        expect(await model.ExtractSpans({ ...request, Texts: [] })).toEqual([]);
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it.each([
        { error: 'secret' }, [null], [{ ...hit, end: 4 }], [{ ...hit, start: -1 }], [{ ...hit, start: 0.5 }],
        [{ ...hit, score: 'secret' }], [{ ...hit, end: 0 }],
    ].map(body => ({ body })))('rejects malformed result $body under FailClosed', async ({ body }) => {
        const model = new PresidioAnalyzerPIIDetector({ FetchImpl: async () => Response.json(body) });
        await expect(model.ExtractSpans(request)).rejects.toBeInstanceOf(PIIStage2FailedClosedError);
    });

    it('never echoes text, auth, transport details or response content on failure', async () => {
        for (const fetchImpl of [
            async () => new Response('Ada secret', { status: 500, statusText: 'secret' }),
            async () => new Response('Ada secret'),
            async () => { throw new Error('Ada secret'); },
        ]) {
            const model = new PresidioAnalyzerPIIDetector({ Authorization: 'secret', FetchImpl: fetchImpl });
            await expect(model.ExtractSpans(request)).rejects.toMatchObject({
                Reason: 'Presidio analysis failed or timed out', CauseError: undefined,
            });
        }
    });

    it('allows explicit per-document fallback while retaining other findings', async () => {
        const model = new PresidioAnalyzerPIIDetector({
            FailureMode: 'FallbackToStage1',
            FetchImpl: async (_, init) => String(init?.body).includes('Ada') ? Response.json([hit]) : new Response('', { status: 503 }),
        });
        const results = await model.ExtractSpans({ ...request, Texts: ['Ada', 'other'] });
        expect(results[0]).toHaveLength(1);
        expect(results[1]).toEqual([]);
    });

    it('cancels a hanging request at the shorter per-call deadline', async () => {
        const fetchImpl = vi.fn(hangingFetch);
        const model = new PresidioAnalyzerPIIDetector({ FetchImpl: fetchImpl });
        await expect(model.ExtractSpans({ ...request, PerCallTimeoutMs: 10 })).rejects.toThrow(/timed out/);
        expect(fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(true);
    });

    it('cancels sibling requests and stops dispatch after a closed failure', async () => {
        const fetchImpl = vi.fn(hangingFetch).mockRejectedValueOnce(new Error('offline'));
        const model = new PresidioAnalyzerPIIDetector({ FetchImpl: fetchImpl, MaxConcurrency: 2 });
        await expect(model.ExtractSpans({ ...request, Texts: ['a', 'b', 'c'] })).rejects.toThrow(/failed closed/);
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(fetchImpl.mock.calls[1][1]?.signal?.aborted).toBe(true);
    });

    it('propagates caller cancellation even in fallback mode, withholding the reason', async () => {
        const fetchImpl = vi.fn(hangingFetch);
        const model = new PresidioAnalyzerPIIDetector({ FailureMode: 'FallbackToStage1', FetchImpl: fetchImpl });
        const controller = new AbortController();
        const running = model.ExtractSpans(request, controller.signal);
        controller.abort('secret');
        await expect(running).rejects.toMatchObject({ name: 'AbortError', message: 'Presidio request aborted' });
        await expect(model.ExtractSpans(request, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('reports authenticated, bounded health checks without sending a document', async () => {
        const fetchImpl = vi.fn(hangingFetch)
            .mockResolvedValueOnce(new Response('healthy'))
            .mockResolvedValueOnce(new Response('offline', { status: 503 }));
        const model = new PresidioAnalyzerPIIDetector({
            BaseUrl: 'http://localhost:5002', ApiKey: 'secret', TimeoutMs: 10, FetchImpl: fetchImpl,
        });
        expect(await model.HealthCheck()).toBe(true);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe('http://localhost:5002/health');
        expect(init?.method).toBe('GET');
        expect(init?.body).toBeUndefined();
        expect(new Headers(init?.headers).get('X-API-Key')).toBe('secret');
        expect(await model.HealthCheck()).toBe(false);
        expect(await model.HealthCheck()).toBe(false);
        expect(await model.HealthCheck(AbortSignal.abort())).toBe(false);
        expect(fetchImpl).toHaveBeenCalledTimes(3);
    });
});
