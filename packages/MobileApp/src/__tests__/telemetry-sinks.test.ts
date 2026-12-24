import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CompositeCrashTelemetryAdapter,
    CrashTelemetry,
    NoopCrashTelemetryAdapter,
    type ICrashTelemetryAdapter,
} from '@/telemetry/crash-telemetry';
import {
    CreateHttpTelemetrySinkFromEnv,
    HttpTelemetrySink,
    ParseTelemetryFormat,
} from '@/telemetry/http-telemetry-sink';
import {
    CreateMjApiTelemetrySinkFromEnv,
    DEFAULT_MJAPI_TELEMETRY_PATH,
    MjApiTelemetrySink,
} from '@/telemetry/mjapi-telemetry-sink';
import {
    IsSensitiveTelemetryKey,
    MAX_REDACT_STRING_LENGTH,
    REDACTED_EMAIL,
    REDACTED_JWT,
    REDACTED_KEY,
    REDACTED_VALUE,
    RedactBreadcrumb,
    RedactContext,
    RedactError,
    RedactScalarMap,
    RedactString,
    RedactUser,
    RedactValue,
} from '@/telemetry/redactor';
import {
    ComputeRetryBackoffMs,
    IsRetryableHttpStatus,
    JoinTelemetryEndpoint,
    NormalizeTelemetryEndpoint,
} from '@/telemetry/telemetry-transport';

const SAMPLE_JWT =
    'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTEyMyIsImVtYWlsIjoiYWxleEBhY21lLm9yZyJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

// Synthesized placeholder key values (not real credentials).
const SAMPLE_SK_KEY = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrStUvWx'].join('-');
const SAMPLE_GHP_KEY = ['ghp', '1234567890abcdefghijKLMN'].join('_');

describe('telemetry redactor', () => {
    it('scrubs Bearer tokens, Authorization headers, JWTs, prefixed API keys, secret assignments, passwords, and emails', () => {
        const raw = [
            `Authorization: Bearer super-secret-token-value`,
            `Bearer standalone-bearer-token`,
            `jwt=${SAMPLE_JWT}`,
            `openai=${SAMPLE_SK_KEY}`,
            `github=${SAMPLE_GHP_KEY}`,
            `api_key="my-inline-api-key"`,
            `password='correct-horse-battery'`,
            `client_secret=topsecret123`,
            `Contact alex.rivera@northstar-ops.org for help.`,
        ].join(' | ');

        const scrubbed = RedactString(raw);
        expect(scrubbed).not.toContain('super-secret-token-value');
        expect(scrubbed).not.toContain('standalone-bearer-token');
        expect(scrubbed).not.toContain(SAMPLE_JWT);
        expect(scrubbed).not.toContain(SAMPLE_SK_KEY);
        expect(scrubbed).not.toContain(SAMPLE_GHP_KEY);
        expect(scrubbed).not.toContain('my-inline-api-key');
        expect(scrubbed).not.toContain('correct-horse-battery');
        expect(scrubbed).not.toContain('topsecret123');
        expect(scrubbed).not.toContain('alex.rivera@northstar-ops.org');

        expect(scrubbed).toContain(`Authorization: ${REDACTED_VALUE}`);
        expect(scrubbed).toContain(`Bearer ${REDACTED_VALUE}`);
        expect(scrubbed).toContain(REDACTED_JWT);
        expect(scrubbed).toContain(REDACTED_KEY);
        expect(scrubbed).toContain(`api_key="${REDACTED_VALUE}"`);
        expect(scrubbed).toContain(`password='${REDACTED_VALUE}'`);
        expect(scrubbed).toContain(`client_secret=${REDACTED_VALUE}`);
        expect(scrubbed).toContain(REDACTED_EMAIL);
    });

    it('redacts JSON secret objects, non-Bearer Authorization schemes, query tokens, and mj_sk_ keys (F-5)', () => {
        const jsonSecrets = '{"password":"hunter2","apiKey":"abc123def456"}';
        const scrubbedJson = RedactString(jsonSecrets);
        expect(scrubbedJson).not.toContain('hunter2');
        expect(scrubbedJson).not.toContain('abc123def456');
        expect(scrubbedJson).toBe(`{"password":"${REDACTED_VALUE}","apiKey":"${REDACTED_VALUE}"}`);

        const basicAuth = 'Authorization: Basic dXNlcjpwYXNz';
        const scrubbedBasic = RedactString(basicAuth);
        expect(scrubbedBasic).not.toContain('Basic');
        expect(scrubbedBasic).not.toContain('dXNlcjpwYXNz');
        expect(scrubbedBasic).toBe(`Authorization: ${REDACTED_VALUE}`);

        const apiKeyAuth = 'Authorization: ApiKey key987654321';
        expect(RedactString(apiKeyAuth)).toBe(`Authorization: ${REDACTED_VALUE}`);

        const queryTokens =
            'https://api.acme.org/ws?token=opaqueSecret123456&upload_token=upt_secret999&session_id=sess_xyz789';
        const scrubbedQuery = RedactString(queryTokens);
        expect(scrubbedQuery).not.toContain('opaqueSecret123456');
        expect(scrubbedQuery).not.toContain('upt_secret999');
        expect(scrubbedQuery).not.toContain('sess_xyz789');
        expect(scrubbedQuery).toContain(`token=${REDACTED_VALUE}`);
        expect(scrubbedQuery).toContain(`upload_token=${REDACTED_VALUE}`);
        expect(scrubbedQuery).toContain(`session_id=${REDACTED_VALUE}`);

        const mjHeader = 'x-mj-api-key: custom-header-secret';
        expect(RedactString(mjHeader)).toBe(`x-mj-api-key: ${REDACTED_VALUE}`);

        const bareMjKey = `mj_sk_${'a1b2c3d4'.repeat(8)}`;
        const scrubbedMjKey = RedactString(`Error using ${bareMjKey}`);
        expect(scrubbedMjKey).not.toContain(bareMjKey);
        expect(scrubbedMjKey).toBe(`Error using ${REDACTED_KEY}`);
    });

    it('redacts thrown plain objects containing passwords end-to-end through CrashTelemetry (F-5)', async () => {
        let sentBody = '';
        const sink = new HttpTelemetrySink({
            Endpoint: 'https://telemetry.acme.org/v1/events',
            FetchFn: async (_url, init) => {
                sentBody = String(init.body);
                return { ok: true, status: 202 };
            },
        });
        CrashTelemetry.Instance.SetAdapter(sink);
        CrashTelemetry.Instance.CaptureException({
            password: 'hunter2-plain-obj-password',
            apiKey: 'abc123def456',
            code: 500,
        });
        await sink.Flush();
        expect(sentBody).not.toContain('hunter2-plain-obj-password');
        expect(sentBody).not.toContain('abc123def456');
        expect(sentBody).toContain(REDACTED_VALUE);
        sink.Dispose();
        CrashTelemetry.Instance.SetAdapter(null);
    });

    it('detects sensitive keys accurately without flagging normal diagnostic fields', () => {
        expect(IsSensitiveTelemetryKey('password')).toBe(true);
        expect(IsSensitiveTelemetryKey('X-Api-Key')).toBe(true);
        expect(IsSensitiveTelemetryKey('x-mj-api-key')).toBe(true);
        expect(IsSensitiveTelemetryKey('access_token')).toBe(true);
        expect(IsSensitiveTelemetryKey('refreshToken')).toBe(true);
        expect(IsSensitiveTelemetryKey('Authorization')).toBe(true);
        expect(IsSensitiveTelemetryKey('user_email')).toBe(false);
        expect(IsSensitiveTelemetryKey('email')).toBe(true);
        expect(IsSensitiveTelemetryKey('BoundaryName')).toBe(false);
        expect(IsSensitiveTelemetryKey('screen')).toBe(false);
        expect(IsSensitiveTelemetryKey('statusCode')).toBe(false);
    });

    it('strips Email and Name in RedactUser and redacts Id if it contains PII', () => {
        expect(RedactUser(null)).toBeNull();
        expect(
            RedactUser({
                Id: 'alex@acme.org',
                Email: 'alex@acme.org',
                Name: 'Alex Rivera',
            }),
        ).toEqual({
            Id: REDACTED_EMAIL,
        });
    });

    it('scrubs context, breadcrumbs, errors, scalar maps, and circular nested values', () => {
        const err = new Error(`Failed for bob@acme.org with Bearer tokenXYZ123`);
        err.stack = `Error: ${err.message}\n    at send (app.ts:12:3)`;
        const redactedErr = RedactError(err);
        expect(redactedErr.Message).toBe(`Failed for ${REDACTED_EMAIL} with Bearer ${REDACTED_VALUE}`);
        expect(redactedErr.Stack).not.toContain('tokenXYZ123');
        expect(redactedErr.Stack).not.toContain('bob@acme.org');

        const ctx = RedactContext({
            BoundaryName: 'RootLayout',
            Screen: '/user/alice@acme.org',
            Tags: { Authorization: 'Bearer abcdefgh', env: 'prod' },
            Extra: { password: 'pw', note: `token=${SAMPLE_JWT}`, count: 3, ok: true },
        });
        expect(ctx?.Screen).toBe(`/user/${REDACTED_EMAIL}`);
        expect(ctx?.Tags?.Authorization).toBe(REDACTED_VALUE);
        expect(ctx?.Tags?.env).toBe('prod');
        expect(ctx?.Extra?.password).toBe(REDACTED_VALUE);
        expect(ctx?.Extra?.note).toBe(`token=${REDACTED_JWT}`);
        expect(ctx?.Extra?.count).toBe(3);

        const crumb = RedactBreadcrumb({
            Category: 'http',
            Message: `GET /api?api_key=secret999`,
            Data: { cookie: 'sid=1234', status: 500 },
        });
        expect(crumb.Message).toContain(`api_key=${REDACTED_VALUE}`);
        expect(crumb.Data?.cookie).toBe(REDACTED_VALUE);
        expect(crumb.Data?.status).toBe(500);

        const scalar = RedactScalarMap({ email: 'a@b.co', ok: false });
        expect(scalar).toEqual({ email: REDACTED_VALUE, ok: false });

        const cyclic: Record<string, string | Record<string, string>> = {
            name: 'test',
            secret: 'hidden',
        };
        cyclic.self = cyclic as Record<string, string>;
        const scrubbedNested = RedactValue(cyclic);
        expect(scrubbedNested).toEqual({ name: 'test', secret: REDACTED_VALUE, self: '[CIRCULAR]' });
    });
});

describe('telemetry transport helpers', () => {
    it('validates endpoints and preserves deployment base paths without stripping /graphql', () => {
        expect(NormalizeTelemetryEndpoint('')).toBeNull();
        expect(NormalizeTelemetryEndpoint('ftp://telemetry.acme.org')).toBeNull();
        expect(NormalizeTelemetryEndpoint('https://telemetry.acme.org/ingest')).toBe(
            'https://telemetry.acme.org/ingest',
        );

        expect(JoinTelemetryEndpoint('https://api.acme.org/custom-prefix', '/telemetry/client-errors')).toBe(
            'https://api.acme.org/custom-prefix/telemetry/client-errors',
        );
        // Deliberately never strips `/graphql` — caller must pass the explicit REST base URL.
        expect(JoinTelemetryEndpoint('https://api.acme.org/graphql', '/telemetry/client-errors')).toBe(
            'https://api.acme.org/graphql/telemetry/client-errors',
        );
        expect(JoinTelemetryEndpoint('javascript:alert(1)', '/x')).toBeNull();
    });

    it('computes exponential retry backoff capped at maxDelayMs and classifies retryable statuses', () => {
        expect(ComputeRetryBackoffMs(1, 1000, 10000)).toBe(1000);
        expect(ComputeRetryBackoffMs(2, 1000, 10000)).toBe(2000);
        expect(ComputeRetryBackoffMs(3, 1000, 10000)).toBe(4000);
        expect(ComputeRetryBackoffMs(4, 1000, 10000)).toBe(8000);
        expect(ComputeRetryBackoffMs(5, 1000, 10000)).toBe(10000);

        expect(IsRetryableHttpStatus(408)).toBe(true);
        expect(IsRetryableHttpStatus(429)).toBe(true);
        expect(IsRetryableHttpStatus(500)).toBe(true);
        expect(IsRetryableHttpStatus(503)).toBe(true);
        expect(IsRetryableHttpStatus(400)).toBe(false);
        expect(IsRetryableHttpStatus(401)).toBe(false);
        expect(IsRetryableHttpStatus(404)).toBe(false);
    });
});

describe('HttpTelemetrySink', () => {
    beforeEach(() => {
        CrashTelemetry.Instance.SetAdapter(null);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('posts redacted Sentry-compatible JSON payloads and drains buffer on success', async () => {
        const requests: Array<{ url: string; init: RequestInit }> = [];
        const sink = new HttpTelemetrySink({
            Endpoint: 'https://telemetry.acme.org/v1/events',
            Format: 'json',
            AppVersion: '6.3.0',
            Platform: 'ios',
            Environment: 'production',
            FetchFn: async (url, init) => {
                requests.push({ url, init });
                return { ok: true, status: 202 };
            },
        });

        sink.SetUser({ Id: 'user-7', Email: 'alex@acme.org', Name: 'Alex Rivera' });
        sink.AddBreadcrumb({ Category: 'nav', Message: `Opened chat for alex@acme.org` });
        sink.CaptureException(new Error(`Request failed with Bearer secret-token-abc`), {
            BoundaryName: 'RootLayout',
            Extra: { password: 'do-not-leak', attempt: 2 },
        });

        const result = await sink.Flush();
        expect(result.Sent).toBe(1);
        expect(result.Remaining).toBe(0);
        expect(requests).toHaveLength(1);
        expect(requests[0].url).toBe('https://telemetry.acme.org/v1/events');

        const rawBody = String(requests[0].init.body);
        expect(rawBody).not.toContain('secret-token-abc');
        expect(rawBody).not.toContain('alex@acme.org');
        expect(rawBody).not.toContain('Alex Rivera');
        expect(rawBody).not.toContain('do-not-leak');

        const parsed = JSON.parse(rawBody);
        expect(parsed.source).toBe('mj-mobile');
        expect(parsed.events).toHaveLength(1);
        expect(parsed.events[0].user).toEqual({ id: 'user-7' });
        expect(parsed.events[0].exception.values[0].value).toContain(`Bearer ${REDACTED_VALUE}`);
        expect(parsed.events[0].breadcrumbs[0].message).toContain(REDACTED_EMAIL);
        sink.Dispose();
    });

    it('supports OTLP resourceLogs JSON payload format', async () => {
        let capturedBody = '';
        const sink = new HttpTelemetrySink({
            Endpoint: 'https://otel.acme.org/v1/logs',
            Format: 'otlp',
            AppVersion: '6.3.0',
            Platform: 'android',
            FetchFn: async (_url, init) => {
                capturedBody = String(init.body);
                return { ok: true, status: 200 };
            },
        });

        sink.CaptureMessage('disk low', 'warning', { Screen: 'settings', Tags: { tier: 'free' } });
        await sink.Flush();

        const payload = JSON.parse(capturedBody);
        expect(payload.resourceLogs).toHaveLength(1);
        const logRecord = payload.resourceLogs[0].scopeLogs[0].logRecords[0];
        expect(logRecord.severityNumber).toBe(13);
        expect(logRecord.severityText).toBe('WARN');
        expect(logRecord.body.stringValue).toBe('disk low');
        sink.Dispose();
    });

    it('caps offline ring-buffer by evicting oldest events and flushes them upon recovery', async () => {
        vi.useFakeTimers();
        let shouldFail = true;
        const deliveredMessages: string[] = [];

        const sink = new HttpTelemetrySink({
            Endpoint: 'https://telemetry.acme.org/v1/events',
            MaxBufferSize: 3,
            RetryBaseDelayMs: 100,
            RetryMaxDelayMs: 1000,
            MaxRetries: 4,
            FetchFn: async (_url, init) => {
                if (shouldFail) {
                    return { ok: false, status: 503 };
                }
                const parsed = JSON.parse(String(init.body));
                for (const ev of parsed.events) {
                    deliveredMessages.push(ev.message);
                }
                return { ok: true, status: 200 };
            },
        });

        sink.CaptureMessage('event-1', 'info');
        await Promise.resolve();
        sink.CaptureMessage('event-2', 'info');
        sink.CaptureMessage('event-3', 'info');
        sink.CaptureMessage('event-4', 'info');
        sink.CaptureMessage('event-5', 'info');

        expect(sink.GetBufferSize()).toBe(3);
        expect(sink.GetDroppedCount()).toBe(2);

        shouldFail = false;
        await vi.advanceTimersByTimeAsync(150);

        expect(sink.GetBufferSize()).toBe(0);
        expect(deliveredMessages).toEqual(['event-3', 'event-4', 'event-5']);
        sink.Dispose();
    });

    it('retries with exponential backoff on 5xx and drops after MaxRetries is exhausted', async () => {
        vi.useFakeTimers();
        let calls = 0;
        const sink = new HttpTelemetrySink({
            Endpoint: 'https://telemetry.acme.org/v1/events',
            MaxRetries: 2,
            RetryBaseDelayMs: 100,
            RetryMaxDelayMs: 1000,
            FetchFn: async () => {
                calls += 1;
                return { ok: false, status: 502 };
            },
        });

        sink.CaptureMessage('transient-1', 'error');
        await vi.advanceTimersByTimeAsync(0);
        expect(calls).toBe(1);
        expect(sink.GetBufferSize()).toBe(1);
        expect(sink.GetRetryAttempt()).toBe(1);

        // Retry 1 after 100ms
        await vi.advanceTimersByTimeAsync(100);
        expect(calls).toBe(2);
        expect(sink.GetRetryAttempt()).toBe(2);

        // Retry 2 after 200ms exceeds MaxRetries -> dropped cleanly
        await vi.advanceTimersByTimeAsync(200);
        expect(calls).toBe(3);
        expect(sink.GetBufferSize()).toBe(0);
        expect(sink.GetDroppedCount()).toBe(1);
        sink.Dispose();
    });

    it('drops non-retryable 400 responses immediately without retry storms', async () => {
        let calls = 0;
        const sink = new HttpTelemetrySink({
            Endpoint: 'https://telemetry.acme.org/v1/events',
            MaxRetries: 4,
            FetchFn: async () => {
                calls += 1;
                return { ok: false, status: 400 };
            },
        });

        sink.CaptureMessage('bad-payload', 'error');
        await sink.Flush();

        expect(calls).toBe(1);
        expect(sink.GetBufferSize()).toBe(0);
        expect(sink.GetDroppedCount()).toBe(1);
        sink.Dispose();
    });

    it('aborts hung requests when TimeoutMs elapses and isolates network throws', async () => {
        vi.useFakeTimers();
        let aborted = false;
        const sink = new HttpTelemetrySink({
            Endpoint: 'https://telemetry.acme.org/v1/events',
            TimeoutMs: 150,
            MaxRetries: 0,
            FetchFn: (_url, init) =>
                new Promise((_resolve, reject) => {
                    init.signal?.addEventListener('abort', () => {
                        aborted = true;
                        const err = new Error('timed out');
                        err.name = 'AbortError';
                        reject(err);
                    });
                }),
        });

        sink.CaptureMessage('slow-event', 'error');
        const flushPromise = sink.Flush();
        await vi.advanceTimersByTimeAsync(200);
        const result = await flushPromise;

        expect(aborted).toBe(true);
        expect(result.Remaining).toBe(0);
        expect(sink.GetDroppedCount()).toBe(1);
        sink.Dispose();
    });

    it('creates sink from EXPO_PUBLIC_TELEMETRY_ENDPOINT and returns null when unset', () => {
        expect(CreateHttpTelemetrySinkFromEnv({})).toBeNull();
        expect(CreateHttpTelemetrySinkFromEnv({ EXPO_PUBLIC_TELEMETRY_ENDPOINT: '   ' })).toBeNull();
        expect(CreateHttpTelemetrySinkFromEnv({ EXPO_PUBLIC_TELEMETRY_ENDPOINT: 'not-a-url' })).toBeNull();
        expect(ParseTelemetryFormat('OTLP')).toBe('otlp');
        expect(ParseTelemetryFormat('json')).toBe('json');
        expect(ParseTelemetryFormat(undefined)).toBe('json');

        const sink = CreateHttpTelemetrySinkFromEnv({
            EXPO_PUBLIC_TELEMETRY_ENDPOINT: 'https://telemetry.acme.org/v1/logs',
            EXPO_PUBLIC_TELEMETRY_FORMAT: 'otlp',
        });
        expect(sink).not.toBeNull();
        expect(sink?.GetEndpointUrl()).toBe('https://telemetry.acme.org/v1/logs');
        sink?.Dispose();
    });
});

describe('MjApiTelemetrySink', () => {
    it('uses explicit ApiBaseUrl without stripping /graphql and attaches Bearer token without leaking it', async () => {
        const requests: Array<{ url: string; init: RequestInit }> = [];
        const sink = new MjApiTelemetrySink({
            ApiBaseUrl: 'https://api.acme.org/mj-api',
            GetAuthToken: async () => 'ephemeral-auth-jwt-12345',
            FetchFn: async (url, init) => {
                requests.push({ url, init });
                return { ok: true, status: 204 };
            },
        });

        expect(sink.GetEndpointUrl()).toBe(`https://api.acme.org/mj-api${DEFAULT_MJAPI_TELEMETRY_PATH}`);

        sink.CaptureException(new Error('Client error with user@acme.org'));
        await sink.Flush();

        expect(requests).toHaveLength(1);
        const headers = requests[0].init.headers as Record<string, string>;
        expect(headers.Authorization).toBe('Bearer ephemeral-auth-jwt-12345');
        expect(headers['X-MJ-Telemetry-Source']).toBe('mj-mobile');
        const body = String(requests[0].init.body);
        expect(body).not.toContain('ephemeral-auth-jwt-12345');
        expect(body).not.toContain('user@acme.org');
        sink.Dispose();
    });

    it('fails gracefully on 404 (optional endpoint unmounted) without throwing', async () => {
        const sink = new MjApiTelemetrySink({
            ApiBaseUrl: 'https://api.acme.org',
            FetchFn: async () => ({ ok: false, status: 404 }),
        });

        sink.CaptureMessage('test', 'info');
        const result = await sink.Flush();
        expect(result.Remaining).toBe(0);
        expect(result.Dropped).toBe(1);
        sink.Dispose();
    });

    it('factory requires explicit opt-in and returns null when only EXPO_PUBLIC_MJ_API_BASE_URL is set (F-9)', () => {
        expect(CreateMjApiTelemetrySinkFromEnv({})).toBeNull();
        expect(
            CreateMjApiTelemetrySinkFromEnv({
                EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/subpath',
            }),
        ).toBeNull();
        expect(
            CreateMjApiTelemetrySinkFromEnv({
                EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/subpath',
                EXPO_PUBLIC_MJ_TELEMETRY_ENABLED: 'false',
                EXPO_PUBLIC_MJ_TELEMETRY_PATH: '/custom/errors',
            }),
        ).toBeNull();

        const enabledDefault = CreateMjApiTelemetrySinkFromEnv({
            EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/subpath',
            EXPO_PUBLIC_MJ_TELEMETRY_ENABLED: 'true',
        });
        expect(enabledDefault?.GetEndpointUrl()).toBe(`https://api.acme.org/subpath${DEFAULT_MJAPI_TELEMETRY_PATH}`);
        enabledDefault?.Dispose();

        const explicitPath = CreateMjApiTelemetrySinkFromEnv({
            EXPO_PUBLIC_MJ_API_BASE_URL: 'https://api.acme.org/subpath',
            EXPO_PUBLIC_MJ_TELEMETRY_PATH: '/custom/errors',
        });
        expect(explicitPath?.GetEndpointUrl()).toBe('https://api.acme.org/subpath/custom/errors');
        explicitPath?.Dispose();
    });
});

describe('CompositeCrashTelemetryAdapter & CrashTelemetry integration', () => {
    beforeEach(() => {
        CrashTelemetry.Instance.SetAdapter(null);
    });

    it('isolates per-sink failures and flushes healthy sinks', async () => {
        const flushSpy = vi.fn(async () => undefined);
        const captureSpy = vi.fn();

        const broken: ICrashTelemetryAdapter = {
            Name: 'broken',
            CaptureException: () => {
                throw new Error('sink 1 crashed');
            },
            CaptureMessage: () => {
                throw new Error('sink 1 crashed');
            },
            SetUser: () => {
                throw new Error('sink 1 crashed');
            },
            AddBreadcrumb: () => {
                throw new Error('sink 1 crashed');
            },
            Flush: async () => {
                throw new Error('flush failed');
            },
        };
        const healthy: ICrashTelemetryAdapter = {
            Name: 'healthy',
            CaptureException: captureSpy,
            CaptureMessage: vi.fn(),
            SetUser: vi.fn(),
            AddBreadcrumb: vi.fn(),
            Flush: flushSpy,
        };

        const composite = new CompositeCrashTelemetryAdapter([broken, healthy]);
        CrashTelemetry.Instance.SetAdapter(composite);

        expect(() => CrashTelemetry.Instance.CaptureException(new Error('orig'))).not.toThrow();
        expect(captureSpy).toHaveBeenCalledTimes(1);
        await expect(CrashTelemetry.Instance.Flush()).resolves.toBeUndefined();
        expect(flushSpy).toHaveBeenCalledTimes(1);
    });

    it('ConfigureFromEnv restores noop when no telemetry env vars are configured', () => {
        const configured = CrashTelemetry.Instance.ConfigureFromEnv({});
        expect(configured).toBeInstanceOf(NoopCrashTelemetryAdapter);
    });
});

describe('telemetry redactor — F-11 leak coverage', () => {
    it('redacts nested escaped JSON secrets and passwords containing escaped quotes', () => {
        const nested = '{"body":"{\\"password\\":\\"hunter2\\"}"}';
        const scrubbedNested = RedactString(nested);
        expect(scrubbedNested).not.toContain('hunter2');
        expect(scrubbedNested).toContain(REDACTED_VALUE);

        const escapedQuoteDirect = '{"password":"headVal\\"tailSecretValue"}';
        const scrubbedDirect = RedactString(escapedQuoteDirect);
        expect(scrubbedDirect).not.toContain('headVal');
        expect(scrubbedDirect).not.toContain('tailSecretValue');
        expect(scrubbedDirect).toBe(`{"password":"${REDACTED_VALUE}"}`);

        const escapedQuoteNested = JSON.stringify({
            body: JSON.stringify({ password: 'abc"tailSecretValue' }),
        });
        const scrubbedNestedEscaped = RedactString(escapedQuoteNested);
        expect(scrubbedNestedEscaped).not.toContain('abc');
        expect(scrubbedNestedEscaped).not.toContain('tailSecretValue');
    });

    it('redacts connection-string passwords with spaces, URL userinfo, SAS/AWS signatures, upt_ tokens, and *_KEY/*Token/*_token assignments', () => {
        const connStr = 'Server=sql.internal;User Id=sa;Password=My Secret Value;Encrypt=true';
        const scrubbedConn = RedactString(connStr);
        expect(scrubbedConn).not.toContain('My');
        expect(scrubbedConn).not.toContain('Secret');
        expect(scrubbedConn).not.toContain('Value');
        expect(scrubbedConn).toBe(`Server=sql.internal;User Id=sa;Password=${REDACTED_VALUE};Encrypt=true`);

        const trailingConn = 'Server=sql.internal;Password=Another Secret Value';
        const scrubbedTrailing = RedactString(trailingConn);
        expect(scrubbedTrailing).not.toContain('Another');
        expect(scrubbedTrailing).not.toContain('Secret');
        expect(scrubbedTrailing).not.toContain('Value');
        expect(scrubbedTrailing).toBe(`Server=sql.internal;Password=${REDACTED_VALUE}`);

        const dbUrl = 'postgres://dbadmin:superPass123@db.internal:5432/mj';
        const scrubbedDbUrl = RedactString(dbUrl);
        expect(scrubbedDbUrl).not.toContain('superPass123');
        expect(scrubbedDbUrl).toBe(`postgres://dbadmin:${REDACTED_VALUE}@db.internal:5432/mj`);

        const azureSas = 'https://acct.blob.core.windows.net/c/f?sv=2022-11-02&sig=aBcDeFgHiJkLmN%3D&se=2026';
        const scrubbedSas = RedactString(azureSas);
        expect(scrubbedSas).not.toContain('aBcDeFgHiJkLmN');
        expect(scrubbedSas).toContain(`sig=${REDACTED_VALUE}`);

        const awsPresigned = 'https://bucket.s3.amazonaws.com/k?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeefcafebabe0123456789';
        const scrubbedAws = RedactString(awsPresigned);
        expect(scrubbedAws).not.toContain('deadbeefcafebabe0123456789');
        expect(scrubbedAws).toContain(`X-Amz-Signature=${REDACTED_VALUE}`);

        const uploadTok = 'Stage failed for token upt_9f8e7d6c5b4a3210fedcba in upload';
        const scrubbedUpt = RedactString(uploadTok);
        expect(scrubbedUpt).not.toContain('upt_9f8e7d6c5b4a3210fedcba');
        expect(scrubbedUpt).toContain(REDACTED_KEY);

        const envLeak = 'MJ_BASE_ENCRYPTION_KEY=encKeyValue999 devToken=devTokValue888 session_token=sessTokValue777';
        const scrubbedEnv = RedactString(envLeak);
        expect(scrubbedEnv).not.toContain('encKeyValue999');
        expect(scrubbedEnv).not.toContain('devTokValue888');
        expect(scrubbedEnv).not.toContain('sessTokValue777');
        expect(scrubbedEnv).toContain(`MJ_BASE_ENCRYPTION_KEY=${REDACTED_VALUE}`);
        expect(scrubbedEnv).toContain(`devToken=${REDACTED_VALUE}`);
        expect(scrubbedEnv).toContain(`session_token=${REDACTED_VALUE}`);

        expect(IsSensitiveTelemetryKey('MJ_BASE_ENCRYPTION_KEY')).toBe(true);
        expect(IsSensitiveTelemetryKey('devToken')).toBe(true);
        expect(IsSensitiveTelemetryKey('session_token')).toBe(true);
        expect(IsSensitiveTelemetryKey('sig')).toBe(true);
        expect(IsSensitiveTelemetryKey('X-Amz-Signature')).toBe(true);
        expect(IsSensitiveTelemetryKey('primaryKey')).toBe(false);
        expect(IsSensitiveTelemetryKey('screen')).toBe(false);
    });
});

describe('telemetry transport — concurrent enqueue during in-flight send (F-13)', () => {
    it('does not lose newer events enqueued into a full ring buffer while a send is in flight', async () => {
        const deliveredMessages: string[] = [];
        const releaseGate: { resolve: (() => void) | null } = { resolve: null };
        let sendCount = 0;

        const sink = new HttpTelemetrySink({
            Endpoint: 'https://telemetry.acme.org/v1/events',
            MaxBufferSize: 2,
            FetchFn: async (_url, init) => {
                sendCount += 1;
                const payload = JSON.parse(String(init.body)) as { events: Array<{ message: string }> };
                if (sendCount === 1) {
                    await new Promise<void>((resolve) => {
                        releaseGate.resolve = resolve;
                    });
                }
                for (const ev of payload.events) {
                    deliveredMessages.push(ev.message);
                }
                return { ok: true, status: 200 };
            },
        });

        // Capture event-1 (starts send #1 with [event-1], paused on releaseGate),
        // then fill ring buffer (cap=2) with event-2 and overflow with event-3 (shifts event-1 out).
        sink.CaptureMessage('event-1', 'info');
        sink.CaptureMessage('event-2', 'info');
        sink.CaptureMessage('event-3', 'info');
        // Under the old splice(0, batch.length) bug, completing send #1 deleted event-2 (unsent!).
        releaseGate.resolve?.();
        await sink.Flush();

        expect(deliveredMessages).toEqual(['event-1', 'event-2', 'event-3']);
        expect(sink.GetBufferSize()).toBe(0);
        sink.Dispose();
    });
});

describe('telemetry redactor — F-16, F-17, F-18 hardening', () => {
    it('redacts full Cookie/Set-Cookie header lines, unquoted escaped JSON secrets, github_pat_, and passphrase (F-16)', () => {
        const cookieLine = 'Cookie: a=x; sid=SECRET_SESSION_999; theme=dark';
        const scrubbedCookie = RedactString(cookieLine);
        expect(scrubbedCookie).not.toContain('SECRET_SESSION_999');
        expect(scrubbedCookie).toBe(`Cookie: ${REDACTED_VALUE}`);

        const setCookieLine = 'Set-Cookie: sid=COOKIE_VAL_888; Path=/; HttpOnly';
        const scrubbedSetCookie = RedactString(setCookieLine);
        expect(scrubbedSetCookie).not.toContain('COOKIE_VAL_888');
        expect(scrubbedSetCookie).toBe(`Set-Cookie: ${REDACTED_VALUE}`);

        const unquotedEscaped = '{"body":"{\\"password\\":12345,\\"ok\\":true}"}';
        const scrubbedUnquoted = RedactString(unquotedEscaped);
        expect(scrubbedUnquoted).not.toContain('12345');
        expect(scrubbedUnquoted).toContain(`\\"password\\":${REDACTED_VALUE}`);
        expect(scrubbedUnquoted).toContain('\\"ok\\":true');

        const ghPat = 'Token leak github_pat_11ABCDEF0123456789_abcdef0123456789ABCDEF in log';
        const scrubbedPat = RedactString(ghPat);
        expect(scrubbedPat).not.toContain('github_pat_');
        expect(scrubbedPat).toContain(REDACTED_KEY);

        const passphraseText = 'ssh failed passphrase=correct-horse-battery';
        const scrubbedPassphrase = RedactString(passphraseText);
        expect(scrubbedPassphrase).not.toContain('correct-horse-battery');
        expect(scrubbedPassphrase).toContain(`passphrase=${REDACTED_VALUE}`);
        expect(IsSensitiveTelemetryKey('keyPassphrase')).toBe(true);
    });

    it('preserves sibling fields in escaped JSON without consuming past closing delimiter (F-17)', () => {
        const payload = '{"body":"{\\"password\\":\\"x\\",\\"a\\":1,\\"nested\\":\\"ok\\"}"}';
        const scrubbed = RedactString(payload);
        expect(scrubbed).toBe(`{"body":"{\\"password\\":\\"${REDACTED_VALUE}\\",\\"a\\":1,\\"nested\\":\\"ok\\"}"}`);

        const withInnerQuote = JSON.stringify({
            body: JSON.stringify({ password: 'a"secretTail', a: 1 }),
        });
        const scrubbedInner = RedactString(withInnerQuote);
        expect(scrubbedInner).not.toContain('secretTail');
        expect(scrubbedInner).toContain('\\"a\\":1');
    });

    it('handles giant unbroken alphanumeric runs in linear time with bounded length (F-18)', () => {
        const longUnderCap = 'a'.repeat(15_000);
        const startShort = Date.now();
        const outShort = RedactString(longUnderCap);
        const elapsedShort = Date.now() - startShort;
        expect(outShort.length).toBe(15_000);
        expect(elapsedShort).toBeLessThan(500);

        const giant = 'a'.repeat(200_000);
        const startGiant = Date.now();
        const outGiant = RedactString(giant);
        const elapsedGiant = Date.now() - startGiant;
        expect(outGiant.length).toBeLessThanOrEqual(MAX_REDACT_STRING_LENGTH + 32);
        expect(outGiant.endsWith('…[TRUNCATED]')).toBe(true);
        expect(elapsedGiant).toBeLessThan(500);
    });
});

describe('telemetry redactor & OTLP — F-21, F-22, F-23 hardening', () => {
    it('redacts unterminated secrets and secrets/JWTs straddling MAX_REDACT_STRING_LENGTH (F-21)', () => {
        const unterminated = '{"password":"hunter2secret';
        const scrubbedUnterminated = RedactString(unterminated);
        expect(scrubbedUnterminated).not.toContain('hunter2');
        expect(scrubbedUnterminated).not.toContain('secret');

        const unterminatedEscaped = '{"body":"{\\"password\\":\\"hunter2secret';
        const scrubbedEscaped = RedactString(unterminatedEscaped);
        expect(scrubbedEscaped).not.toContain('hunter2');
        expect(scrubbedEscaped).not.toContain('secret');

        // Password straddling the 16 KB truncation cut
        const padBeforePass = 'x '.repeat(Math.floor((MAX_REDACT_STRING_LENGTH - 24) / 2));
        const straddlingPass = `${padBeforePass}{"password":"hunter2secretvalue999"}`;
        const scrubbedStraddlingPass = RedactString(straddlingPass);
        expect(scrubbedStraddlingPass).not.toContain('hunter2');
        expect(scrubbedStraddlingPass).not.toContain('secretvalue');

        // JWT straddling the 16 KB truncation cut
        const padBeforeJwt = 'y '.repeat(Math.floor((MAX_REDACT_STRING_LENGTH - 40) / 2));
        const straddlingJwt = `${padBeforeJwt}${SAMPLE_JWT}`;
        const scrubbedStraddlingJwt = RedactString(straddlingJwt);
        expect(scrubbedStraddlingJwt).not.toContain('eyJhbGci');
        expect(scrubbedStraddlingJwt).not.toContain('eyJzdWIi');
    });

    it('redacts array-valued secrets in plain and escaped JSON (F-22)', () => {
        const plainCookieArray = '{"set-cookie":["sid=SECRETX; Path=/","b=SECRETY"],"ok":true}';
        const scrubbedPlain = RedactString(plainCookieArray);
        expect(scrubbedPlain).not.toContain('SECRETX');
        expect(scrubbedPlain).not.toContain('SECRETY');
        expect(scrubbedPlain).toBe(`{"set-cookie":${REDACTED_VALUE},"ok":true}`);

        const escapedArray = '{"body":"{\\"password\\":[\\"hunter2\\",\\"hunter3\\"],\\"a\\":1}"}';
        const scrubbedEscaped = RedactString(escapedArray);
        expect(scrubbedEscaped).not.toContain('hunter2');
        expect(scrubbedEscaped).not.toContain('hunter3');
        expect(scrubbedEscaped).toBe(`{"body":"{\\"password\\":${REDACTED_VALUE},\\"a\\":1}"}`);
    });

    it('emits OTLP doubleValue for fractional numbers and intValue for integers (F-23)', async () => {
        let capturedBody = '';
        const sink = new HttpTelemetrySink({
            Endpoint: 'https://otlp.acme.org/v1/logs',
            Format: 'otlp',
            FetchFn: async (_url, init) => {
                capturedBody = String(init.body);
                return { ok: true, status: 200 };
            },
        });

        sink.CaptureMessage('metrics', 'info', {
            Extra: { ratio: 0.75, retries: 3 },
        });
        await sink.Flush();

        const payload = JSON.parse(capturedBody) as {
            resourceLogs: Array<{
                scopeLogs: Array<{
                    logRecords: Array<{
                        attributes: Array<{ key: string; value: { intValue?: string; doubleValue?: number } }>;
                    }>;
                }>;
            }>;
        };
        const attrs = payload.resourceLogs[0].scopeLogs[0].logRecords[0].attributes;
        expect(attrs.find((a) => a.key === 'extra.ratio')?.value).toEqual({ doubleValue: 0.75 });
        expect(attrs.find((a) => a.key === 'extra.retries')?.value).toEqual({ intValue: '3' });
        sink.Dispose();
    });
});
