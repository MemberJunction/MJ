import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import * as mjCore from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IsIdentityVerifiedEventPayload, type IdentityVerifiedEventPayload } from '@memberjunction/ai-core-plus';
import {
    BuildVerificationEmailAsync,
    BuildVerificationSms,
    BuildVerifyConfirmHtml,
    BuildVerifyErrorHtml,
    CreateVerifyLinkRouter,
    DEFAULT_SMS_DESTINATION_QUOTA_WINDOW_MS,
    GenerateOpaqueVerificationToken,
    GenerateVerificationToken,
    HashVerificationDestination,
    HashVerificationToken,
    InMemoryVerificationChallengeStore,
    IsWellFormedOpaqueVerificationToken,
    MAX_SMS_BRAND_NAME_LENGTH,
    ParsePhoneDestination,
    ReadIdentityVerificationPolicyLayer,
    ReadIdentityVerificationState,
    RealtimeSessionVerificationWorkflow,
    RedactProviderErrorText,
    ResolveIdentityVerificationPolicy,
    RunVerificationChallengeStoreConformanceSuite,
    ValidatePublicBaseUrl,
    ValidateVerifyLinkPath,
    type ConfigMutation,
    type OutboundEmail,
    type OutboundSms,
    type PrincipalCaller,
    type RequestChallengeVerificationInput,
    type ReserveChallengeInput,
    type SessionSnapshot,
    type VerificationAuditEntry,
    type VerificationPorts,
    type VerificationSettings,
} from '../../realtimeSessions/core.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';
const HMAC_SECRET = 'unit-test-server-secret-key-32bytes!!';

function makeUser(id: string): UserInfo {
    return { ID: id, Name: `User ${id}`, Email: `u-${id}@example.com`, Type: 'User', UserRoles: [] } as unknown as UserInfo;
}

function makeCaller(userId: string = OWNER_USER_ID, clientIp: string | null = '203.0.113.10'): PrincipalCaller {
    return {
        Kind: 'principal',
        ContextUser: makeUser(userId),
        Provider: {} as IMetadataProvider,
        ...(clientIp !== null ? { ClientIp: clientIp } : {}),
    };
}

describe('ParsePhoneDestination', () => {
    it('normalises valid international numbers to strict E.164 and extracts last 4 digits', () => {
        expect(ParsePhoneDestination('+1 (555) 123-4567')).toEqual({ Ok: true, Phone: '+15551234567', Last4: '4567' });
        expect(ParsePhoneDestination(' +44 20 7946 0958 ')).toEqual({ Ok: true, Phone: '+442079460958', Last4: '0958' });
        expect(ParsePhoneDestination('+1.555.987.6543')).toEqual({ Ok: true, Phone: '+15559876543', Last4: '6543' });
    });

    it('rejects malformed, non-E.164, too short/long, and control-char phone inputs', () => {
        for (const bad of [
            '',
            '5551234567',
            '+0123456789',
            '+123456',
            '+1234567890123456',
            '+1555abc4567',
            '+1555\n1234567',
            '+1555\t1234567',
            '+15551234567 ext 99',
        ]) {
            expect(ParsePhoneDestination(bad), `expected ${JSON.stringify(bad)} to be rejected`).toEqual({ Ok: false });
        }
    });
});

describe('BuildVerificationSms, VerifyPageChannel, RedactProviderErrorText, and OpaqueToken helpers', () => {
    it('strips URLs, bare domains, and control characters from BrandName and caps length', () => {
        const body = BuildVerificationSms({
            Code: '123456',
            TtlMinutes: 10,
            BrandName: `Support https://example.test www.sample.co portal.example.org/path\n\x07 ${'X'.repeat(60)}`,
        });
        expect(body).not.toContain('example.test');
        expect(body).not.toContain('sample.co');
        expect(body).not.toContain('example.org');
        expect(body).not.toContain('\n');
        expect(body).not.toContain('\x07');
        expect(body).toContain('Your verification code is 123456.');
        const prefix = body.split(': Your verification code')[0];
        expect(prefix.length).toBeLessThanOrEqual(MAX_SMS_BRAND_NAME_LENGTH);
    });

    it('renders neutral confirm and error pages for both neutral and sms modes while keeping email default byte-identical', () => {
        const neutralConfirm = BuildVerifyConfirmHtml('tok_1', '/realtime/verify', 'neutral');
        expect(neutralConfirm).toContain('Confirm your identity');
        expect(neutralConfirm).toContain('Confirm my identity');
        expect(neutralConfirm.toLowerCase()).not.toContain('email');

        const smsConfirm = BuildVerifyConfirmHtml('tok_1', '/realtime/verify', 'sms');
        expect(smsConfirm).toBe(neutralConfirm);

        const emailConfirm = BuildVerifyConfirmHtml('tok_1', '/realtime/verify');
        expect(emailConfirm).toContain('Confirm your email address');

        const neutralErr = BuildVerifyErrorHtml('neutral');
        expect(neutralErr).toContain('from your message');
        expect(neutralErr.toLowerCase()).not.toContain('email');
        expect(BuildVerifyErrorHtml()).toContain('from your email');
    });

    it('redacts exact runtime secrets, phone numbers, and emails from untrusted provider text', () => {
        const redacted = RedactProviderErrorText(
            'Twilio failed for +1 (555) 123-4567 and pat@corp.example code 654321 link https://api.example.com/realtime/verify/mj_rv_secret',
            ['654321', 'mj_rv_secret', 'https://api.example.com/realtime/verify/mj_rv_secret'],
        );
        expect(redacted).not.toContain('555');
        expect(redacted).not.toContain('pat@corp.example');
        expect(redacted).not.toContain('654321');
        expect(redacted).not.toContain('mj_rv_secret');
        expect(redacted).toContain('[redacted]');
        expect(redacted).toContain('[redacted-phone]');
        expect(redacted).toContain('[redacted-email]');

        const withUuid = RedactProviderErrorText(
            `Session ${SESSION_ID} failed for +1 (555) 123-4567`,
        );
        expect(withUuid).toContain(SESSION_ID);
        expect(withUuid).toContain('[redacted-phone]');
        expect(withUuid).not.toContain('555');
    });

    it('normalises multiple trailing slashes on PublicBaseUrl and VerifyLinkPath cleanly', () => {
        expect(ValidatePublicBaseUrl('https://api.example.com///')).toEqual({ Ok: true, Url: 'https://api.example.com' });
        expect(ValidatePublicBaseUrl('http://localhost:4000///')).toEqual({ Ok: true, Url: 'http://localhost:4000' });
        expect(ValidateVerifyLinkPath('/realtime/verify///')).toEqual({ Ok: true, Path: '/realtime/verify' });
        expect(ValidateVerifyLinkPath('/')).toEqual({ Ok: true, Path: '/' });
    });

    it('validates opaque token length (64 hex chars) and prefix strictly', () => {
        const valid = GenerateOpaqueVerificationToken();
        expect(IsWellFormedOpaqueVerificationToken(valid)).toBe(true);
        expect(IsWellFormedOpaqueVerificationToken(`mj_rv_${'a'.repeat(63)}`)).toBe(false);
        expect(IsWellFormedOpaqueVerificationToken(`mj_rv_${'a'.repeat(65)}`)).toBe(false);
        expect(IsWellFormedOpaqueVerificationToken(`other_${'a'.repeat(64)}`)).toBe(false);
        expect(IsWellFormedOpaqueVerificationToken(GenerateVerificationToken(SESSION_ID))).toBe(false);
    });

    it('computes keyed DestinationHash distinct from raw phone and unkeyed SHA-256 and sensitive to key rotation', () => {
        const h1 = HashVerificationDestination('+15551234567', HMAC_SECRET);
        const h2 = HashVerificationDestination('+15551234567', 'rotated-server-hmac-secret-key-32bytes');
        const unkeyed = HashVerificationToken('+15551234567');
        expect(h1).not.toContain('5551234567');
        expect(h1).not.toBe(unkeyed);
        expect(h1).not.toBe(h2);
    });

    it('falls back to policy defaults in ResolveIdentityVerificationPolicy when numeric fields are non-finite', () => {
        const resolved = ResolveIdentityVerificationPolicy([
            { linkTtlMinutes: Number.NaN, maxSendsPerSession: Number.POSITIVE_INFINITY, maxCodeAttempts: Number.NEGATIVE_INFINITY },
        ]);
        expect(resolved.linkTtlMinutes).toBe(30);
        expect(resolved.maxSendsPerSession).toBe(3);
        expect(resolved.maxCodeAttempts).toBe(5);
    });

    it('blanks email and validates 4-digit PhoneLast4 in ReadIdentityVerificationState for SMS records', () => {
        const badEmailSmsConfig = JSON.stringify({
            identityVerification: {
                SendCount: 1,
                Verified: {
                    Email: 'other@example.com',
                    Name: 'Pat',
                    VerifiedAt: '2030-01-01T00:00:00.000Z',
                    Method: 'code',
                    Channel: 'sms',
                    PhoneLast4: '4567',
                },
            },
        });
        const parsed = ReadIdentityVerificationState(badEmailSmsConfig, ReadIdentityVerificationPolicyLayer);
        expect(parsed.Verified).toMatchObject({ Email: '', Channel: 'sms', PhoneLast4: '4567' });

        for (const badLast4 of ['123', '12345', '+15551234567', undefined]) {
            const invalidLast4Config = JSON.stringify({
                identityVerification: {
                    SendCount: 1,
                    Verified: {
                        Email: '',
                        Name: 'Pat',
                        VerifiedAt: '2030-01-01T00:00:00.000Z',
                        Method: 'code',
                        Channel: 'sms',
                        ...(badLast4 !== undefined ? { PhoneLast4: badLast4 } : {}),
                    },
                },
            });
            expect(ReadIdentityVerificationState(invalidLast4Config, ReadIdentityVerificationPolicyLayer).Verified).toBeUndefined();
        }
    });
});

describe('InMemoryVerificationChallengeStore conformance suite', () => {
    it('passes every VerificationChallengeStore contract invariant', async () => {
        const report = await RunVerificationChallengeStoreConformanceSuite(() => new InMemoryVerificationChallengeStore());
        expect(report.Passed).toBeGreaterThanOrEqual(7);
        expect(report.Checks.every((c) => c.Passed)).toBe(true);
    });
});

describe('RealtimeSessionVerificationWorkflow — SMS channel & VerificationChallengeStore', () => {
    let nowMs: number;
    let store: InMemoryVerificationChallengeStore;
    let sentSms: OutboundSms[];
    let sentEmails: OutboundEmail[];
    let published: Array<{ Routing: { AgentSessionID: string; OwnerUserID: string; ScopeKey: string | null }; Payload: IdentityVerifiedEventPayload }>;
    let audits: VerificationAuditEntry[];
    let smsNextResult: { Success: boolean; ErrorMessage?: string } | Error;
    let emailNextResult: { Success: boolean; ErrorMessage?: string } | Error;
    let sessionSnapshot: SessionSnapshot | null;
    let mutateFailCount: number;
    let mutateThrowCount: number;
    let mutateDelayMs: number;
    let authorizeScopeFn: VerificationPorts['AuthorizeScope'];
    let settingsOverride: Partial<VerificationSettings>;
    let omitSendSms: boolean;
    let recordedReserves: ReserveChallengeInput[];
    let mutateErrorMessageOverride: string | undefined;
    let workflow: RealtimeSessionVerificationWorkflow;
    const servers: Array<{ Close: () => Promise<void> }> = [];

    function buildWorkflow(): RealtimeSessionVerificationWorkflow {
        const settings: VerificationSettings = {
            Enabled: true,
            EmailEnabled: true,
            SmsEnabled: true,
            CodeHashKey: HMAC_SECRET,
            PolicyDefaults: { linkTtlMinutes: 15, maxCodeAttempts: 3, maxSendsPerSession: 5, verifiedMaxSeconds: 3600 },
            PublicBaseUrl: 'https://api.example.com',
            RateLimits: {
                SendWindowMs: 3_600_000,
                PerIpSends: 50,
                PerEmailDomainSends: 50,
                PerEmailSends: 20,
                CodeAttemptWindowMs: 600_000,
                PerSessionCodeAttempts: 50,
            },
            ...settingsOverride,
        };
        const wrappedStore: InMemoryVerificationChallengeStore = store;
        const origReserve = wrappedStore.ReserveChallenge.bind(wrappedStore);
        wrappedStore.ReserveChallenge = async (input: ReserveChallengeInput) => {
            recordedReserves.push(input);
            return origReserve(input);
        };
        const ports: VerificationPorts = {
            GetSettings: () => settings,
            Now: () => nowMs,
            LoadSession: async (id) => (sessionSnapshot && id.toLowerCase() === sessionSnapshot.AgentSessionID.toLowerCase() ? { ...sessionSnapshot } : null),
            MutateSessionConfig: async <T>(id: string, _caller: unknown, mutate: ConfigMutation<T>) => {
                if (mutateThrowCount > 0) {
                    mutateThrowCount -= 1;
                    return { Persisted: false, ErrorMessage: mutateErrorMessageOverride ?? `Transient port exception on ${id}` };
                }
                if (!sessionSnapshot || id.toLowerCase() !== sessionSnapshot.AgentSessionID.toLowerCase()) {
                    return { Persisted: false, NotFound: true, ErrorMessage: `Session ${id} could not be read.` };
                }
                const loaded = { ...sessionSnapshot };
                if (mutateDelayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, mutateDelayMs));
                }
                const { NextConfigRaw, Outcome } = mutate(loaded);
                if (NextConfigRaw === null) {
                    return { Session: loaded, Outcome, Persisted: false };
                }
                if (mutateFailCount > 0) {
                    mutateFailCount -= 1;
                    return { Session: loaded, Outcome, Persisted: false, ErrorMessage: mutateErrorMessageOverride ?? `Transient save failure on ${id}` };
                }
                sessionSnapshot = { ...sessionSnapshot, ConfigRaw: NextConfigRaw };
                return { Session: { ...sessionSnapshot }, Outcome, Persisted: true };
            },
            SendEmail: async (email) => {
                if (emailNextResult instanceof Error) {
                    throw emailNextResult;
                }
                if (emailNextResult.Success) {
                    sentEmails.push(email);
                }
                return emailNextResult;
            },
            ...(omitSendSms
                ? {}
                : {
                      SendSms: async (sms: OutboundSms) => {
                          if (smsNextResult instanceof Error) {
                              throw smsNextResult;
                          }
                          if (smsNextResult.Success) {
                              sentSms.push(sms);
                          }
                          return smsNextResult;
                      },
                  }),
            ChallengeStore: wrappedStore,
            AuthorizeScope: authorizeScopeFn,
            PublishVerified: (routing, payload) => {
                published.push({ Routing: routing, Payload: payload });
                return { Success: true };
            },
            WriteAudit: async (entry) => {
                audits.push(entry);
            },
        };
        return new RealtimeSessionVerificationWorkflow(ports);
    }

    beforeEach(() => {
        nowMs = Date.parse('2030-01-01T12:00:00.000Z');
        store = new InMemoryVerificationChallengeStore();
        sentSms = [];
        sentEmails = [];
        published = [];
        audits = [];
        smsNextResult = { Success: true };
        emailNextResult = { Success: true };
        mutateFailCount = 0;
        mutateThrowCount = 0;
        mutateDelayMs = 0;
        omitSendSms = false;
        recordedReserves = [];
        mutateErrorMessageOverride = undefined;
        settingsOverride = {};
        authorizeScopeFn = async () => true;
        sessionSnapshot = {
            AgentSessionID: SESSION_ID,
            OwnerUserID: OWNER_USER_ID,
            ConversationExternalID: 'conv-scope-1',
            ConversationReadable: true,
            Status: 'Active',
            ConfigRaw: JSON.stringify({ maxSessionDeadlineIso: new Date(nowMs + 600_000).toISOString() }),
            StartedAtMs: nowMs,
        };
        workflow = buildWorkflow();
    });

    afterEach(async () => {
        while (servers.length > 0) {
            const s = servers.pop();
            if (s) {
                await s.Close();
            }
        }
    });

    async function mountVerifyRouter(): Promise<string> {
        const app = express();
        app.use(
            '/realtime/verify',
            CreateVerifyLinkRouter({
                RedeemLink: (token, clientIp) => workflow.RedeemLink(token, { Kind: 'link', ClientIp: clientIp }),
                ActionPath: '/realtime/verify',
            }),
        );
        const srv = http.createServer(app);
        await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
            throw new Error('Failed to bind ephemeral port');
        }
        servers.push({ Close: () => new Promise<void>((resolve, reject) => srv.close((err) => (err ? reject(err) : resolve()))) });
        return `http://127.0.0.1:${addr.port}`;
    }

    it('recovers cleanly on code retry when first bound-session MutateSessionConfig fails transiently', async () => {
        const req = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:recover-code', Channel: 'sms', Destination: '+15551234567', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(req.Success).toBe(true);
        const code = sentSms[0].Body.match(/\b(\d{6})\b/)![1];

        mutateFailCount = 1;
        const logSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        try {
            const first = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:recover-code', Code: code }, makeCaller());
            expect(first).toMatchObject({ Success: false, ErrorCode: 'persist_failed' });
            // Internal session UUID error log must NOT be mangled by phone redaction.
            const logged = logSpy.mock.calls.flat().map(String).join('\n');
            expect(logged).toContain(SESSION_ID);
            expect(logged).not.toContain('[redacted-phone]');
        } finally {
            logSpy.mockRestore();
        }

        // Before session write succeeds, GetChallengeStatus must NOT claim verified and session stays unverified.
        const midStatus = await workflow.GetChallengeStatus({ ScopeKey: 'scope:recover-code' }, makeCaller());
        expect(midStatus.VerificationState).not.toBe('verified');
        expect((await workflow.GetStatus({ AgentSessionID: SESSION_ID }, makeCaller())).VerificationState).toBe('unverified');

        // Retrying the exact same code completes session verification cleanly.
        const second = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:recover-code', Code: code }, makeCaller());
        expect(second).toMatchObject({ Success: true, VerificationState: 'verified', Channel: 'sms', VerifiedPhoneLast4: '4567' });
        expect(second.VerifiedEmail).toBeUndefined();
        expect(published).toHaveLength(1);
        expect(audits).toHaveLength(1);
        expect((await workflow.GetStatus({ AgentSessionID: SESSION_ID }, makeCaller())).VerificationState).toBe('verified');
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:recover-code' }, makeCaller())).VerificationState).toBe('verified');

        // Third submission returns already_verified without a second event or audit row.
        const third = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:recover-code', Code: code }, makeCaller());
        expect(third).toMatchObject({ Success: true, VerificationState: 'verified' });
        expect(third.VerifiedEmail).toBeUndefined();
        expect(published).toHaveLength(1);
        expect(audits).toHaveLength(1);
    });

    it('recovers cleanly on link retry (500 -> 200 -> 410) with channel-neutral pages for opaque tokens on both SMS and email', async () => {
        const baseUrl = await mountVerifyRouter();

        // 1. SMS opaque link with transient session save failure
        const smsReq = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'scope:recover-link',
                Channel: 'sms',
                Destination: '+15551112222',
                Name: 'Pat',
                AgentSessionID: SESSION_ID,
                PublicBaseUrl: baseUrl,
            },
            makeCaller(),
        );
        expect(smsReq.Success).toBe(true);
        const smsToken = sentSms[0].Body.match(/\/realtime\/verify\/(mj_rv_[0-9a-f]{64})/)![1];

        const getSms = await fetch(`${baseUrl}/realtime/verify/${smsToken}`);
        expect(getSms.status).toBe(200);
        const getSmsHtml = await getSms.text();
        expect(getSmsHtml).toContain('Confirm your identity');
        expect(getSmsHtml.toLowerCase()).not.toContain('email');

        mutateFailCount = 1;
        const post1 = await fetch(`${baseUrl}/realtime/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: smsToken }).toString(),
        });
        expect(post1.status).toBe(500);
        const post1Html = await post1.text();
        expect(post1Html).toContain('from your message');
        expect(post1Html.toLowerCase()).not.toContain('email');

        const post2 = await fetch(`${baseUrl}/realtime/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: smsToken }).toString(),
        });
        expect(post2.status).toBe(200);
        expect(published).toHaveLength(1);
        expect(audits).toHaveLength(1);

        const post3 = await fetch(`${baseUrl}/realtime/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: smsToken }).toString(),
        });
        expect(post3.status).toBe(410);

        // 2. Opaque token issued on the EMAIL channel also gets neutral wording (never mislabelled)
        const emailReq = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'scope:opaque-email',
                Channel: 'email',
                Destination: 'pat@corp.example',
                Name: 'Pat',
                PublicBaseUrl: baseUrl,
            },
            makeCaller(),
        );
        expect(emailReq.Success).toBe(true);
        const emailToken = sentEmails[0].Text.match(/\/realtime\/verify\/(mj_rv_[0-9a-f]{64})/)![1];
        const getOpaqueEmail = await fetch(`${baseUrl}/realtime/verify/${emailToken}`);
        expect(getOpaqueEmail.status).toBe(200);
        expect(await getOpaqueEmail.text()).toContain('Confirm your identity');

        // 3. Legacy session-bound email token stays byte-identical email copy
        const legacyToken = GenerateVerificationToken(SESSION_ID);
        const getLegacy = await fetch(`${baseUrl}/realtime/verify/${legacyToken}`);
        expect(getLegacy.status).toBe(200);
        expect(await getLegacy.text()).toBe(BuildVerifyConfirmHtml(legacyToken, '/realtime/verify', 'email'));
    });

    it('bounds recovery to ExpiresAt and counts wrong codes during recovery up to terminal void', async () => {
        const req = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:rec-lock', Channel: 'sms', Destination: '+15551234567', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(req.Success).toBe(true);
        const code = sentSms[0].Body.match(/\b(\d{6})\b/)![1];
        const token = sentSms[0].Body.match(/\/realtime\/verify\/(mj_rv_[0-9a-f]{64})/)![1];

        mutateFailCount = 1;
        expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:rec-lock', Code: code }, makeCaller())).ErrorCode).toBe('persist_failed');

        // Wrong codes during recovery count against MaxCodeAttempts (3) and terminally void the challenge.
        expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:rec-lock', Code: '000000' }, makeCaller())).ErrorCode).toBe('invalid_code');
        expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:rec-lock', Code: '000000' }, makeCaller())).ErrorCode).toBe('invalid_code');
        expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:rec-lock', Code: '000000' }, makeCaller())).ErrorCode).toBe('attempts_exhausted');

        // Both the code and the link are now dead and the session remains unverified.
        expect((await workflow.RedeemLink(token, { Kind: 'link' })).ErrorCode).toBe('invalid_link');
        expect((await workflow.GetStatus({ AgentSessionID: SESSION_ID }, makeCaller())).VerificationState).toBe('unverified');

        // Separate scope: recovery expires at ExpiresAtMs.
        const reqExp = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:rec-exp', Channel: 'sms', Destination: '+15551234568', Name: 'Pat', AgentSessionID: SESSION_ID, TtlMinutes: 5 },
            makeCaller(),
        );
        expect(reqExp.Success).toBe(true);
        const expCode = sentSms[1].Body.match(/\b(\d{6})\b/)![1];
        mutateFailCount = 1;
        expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:rec-exp', Code: expCode }, makeCaller())).ErrorCode).toBe('persist_failed');
        nowMs += 5 * 60_000;
        expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:rec-exp', Code: expCode }, makeCaller())).ErrorCode).toBe('code_expired');
    });

    it('provides at-least-once publish and exactly-once audit when MarkChallengeSessionApplied throws after Config write', async () => {
        const req = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:crash-mark', Channel: 'sms', Destination: '+15552221111', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(req.Success).toBe(true);
        const code = sentSms[0].Body.match(/\b(\d{6})\b/)![1];

        const origMark = store.MarkChallengeSessionApplied.bind(store);
        let failOnce = true;
        store.MarkChallengeSessionApplied = async (cid, sk, ts) => {
            if (failOnce) {
                failOnce = false;
                throw new Error('store mark timeout');
            }
            return origMark(cid, sk, ts);
        };

        const r1 = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:crash-mark', Code: code }, makeCaller());
        expect(r1).toMatchObject({ Success: false, ErrorCode: 'persist_failed' });
        expect(published).toHaveLength(1);
        expect(audits).toHaveLength(1);
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:crash-mark' }, makeCaller())).VerificationState).not.toBe('verified');

        // Because MarkChallengeSessionApplied threw on attempt 1, retry re-enters already_matched_this_challenge:
        // publishes again (at-least-once), does NOT write a second audit row (per-process exactly-once), and marks applied.
        const r2 = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:crash-mark', Code: code }, makeCaller());
        expect(r2.Success).toBe(true);
        expect(published).toHaveLength(2);
        expect(audits).toHaveLength(1);
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:crash-mark' }, makeCaller())).VerificationState).toBe('verified');
    });

    it('keeps a bound challenge recoverable (persist_failed, not voided) when MutateSessionConfig suffers a transient Session-less fault', async () => {
        const req = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:transient-throw', Channel: 'sms', Destination: '+15552223333', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(req.Success).toBe(true);
        const code = sentSms[0].Body.match(/\b(\d{6})\b/)![1];
        const token = sentSms[0].Body.match(/\/realtime\/verify\/(mj_rv_[0-9a-f]{64})/)![1];

        // Simulate a transient DB/port exception returning { Persisted: false, ErrorMessage } WITHOUT NotFound: true.
        mutateThrowCount = 1;
        const r1 = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:transient-throw', Code: code }, makeCaller());
        expect(r1).toMatchObject({ Success: false, ErrorCode: 'persist_failed' });
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:transient-throw' }, makeCaller())).VerificationState).not.toBe('verified');

        // Link retry also encounters a transient fault -> persist_failed (not invalid_link), still not voided.
        mutateThrowCount = 1;
        const r2 = await workflow.RedeemLink(token, { Kind: 'link' });
        expect(r2).toMatchObject({ Success: false, ErrorCode: 'persist_failed' });

        // Once the transient fault clears, retrying completes verification cleanly.
        const r3 = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:transient-throw', Code: code }, makeCaller());
        expect(r3).toMatchObject({ Success: true, VerificationState: 'verified', Channel: 'sms', VerifiedPhoneLast4: '3333' });
        expect(published).toHaveLength(1);
        expect(audits).toHaveLength(1);
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:transient-throw' }, makeCaller())).VerificationState).toBe('verified');
    });

    it('treats deleted and closed bound sessions as terminal (voids challenge, non-retryable refusal)', async () => {
        // Deleted bound session
        const rDel = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:del', Channel: 'sms', Destination: '+15553334444', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(rDel.Success).toBe(true);
        const delCode = sentSms[0].Body.match(/\b(\d{6})\b/)![1];
        const delToken = sentSms[0].Body.match(/\/realtime\/verify\/(mj_rv_[0-9a-f]{64})/)![1];
        sessionSnapshot = null;

        const delCodeRes = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:del', Code: delCode }, makeCaller());
        expect(delCodeRes).toMatchObject({ Success: false, ErrorCode: 'session_not_found' });
        expect((await workflow.RedeemLink(delToken, { Kind: 'link' })).ErrorCode).toBe('invalid_link');
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:del' }, makeCaller())).VerificationState).not.toBe('verified');

        // Closed bound session
        sessionSnapshot = {
            AgentSessionID: SESSION_ID,
            OwnerUserID: OWNER_USER_ID,
            ConversationExternalID: 'conv-scope-1',
            ConversationReadable: true,
            Status: 'Active',
            ConfigRaw: JSON.stringify({ maxSessionDeadlineIso: new Date(nowMs + 600_000).toISOString() }),
            StartedAtMs: nowMs,
        };
        const rClosed = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:closed', Channel: 'sms', Destination: '+15553334445', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(rClosed.Success).toBe(true);
        const closedToken = sentSms[1].Body.match(/\/realtime\/verify\/(mj_rv_[0-9a-f]{64})/)![1];
        const closedCode = sentSms[1].Body.match(/\b(\d{6})\b/)![1];
        sessionSnapshot.Status = 'Closed';

        const closedLinkRes = await workflow.RedeemLink(closedToken, { Kind: 'link' });
        expect(closedLinkRes).toMatchObject({ Success: false, ErrorCode: 'invalid_link' });
        expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:closed', Code: closedCode }, makeCaller())).ErrorCode).toBe('no_pending_verification');
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:closed' }, makeCaller())).VerificationState).not.toBe('verified');
    });

    it('voids a bound SMS challenge (never overwriting or marking verified) when the session was already verified by built-in email flow', async () => {
        // Issue two bound SMS challenges BEFORE the session is verified (one to redeem by code, one by link).
        const smsReq1 = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:other-code', Channel: 'sms', Destination: '+15554445551', Name: 'Other', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        const smsReq2 = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:other-link', Channel: 'sms', Destination: '+15554445552', Name: 'Other', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(smsReq1.Success && smsReq2.Success).toBe(true);
        const smsCode = sentSms[0].Body.match(/\b(\d{6})\b/)![1];
        const smsToken = sentSms[1].Body.match(/\/realtime\/verify\/(mj_rv_[0-9a-f]{64})/)![1];

        // Now verify the session via the built-in email flow.
        const emailReq = await workflow.RequestVerification(
            { AgentSessionID: SESSION_ID, Name: 'Alice', Email: 'alice@corp.example' },
            makeCaller(),
        );
        expect(emailReq.Success).toBe(true);
        const emailCode = sentEmails[0].Text.match(/\b(\d{6})\b/)![1];
        const emailVerified = await workflow.SubmitCode({ AgentSessionID: SESSION_ID, Code: emailCode }, makeCaller());
        expect(emailVerified.Success).toBe(true);
        expect(published).toHaveLength(1);

        // Requesting another bound SMS challenge on an already-verified session refuses immediately without sending.
        const smsAfterVerified = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:after-verified', Channel: 'sms', Destination: '+15554445553', Name: 'Other', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(smsAfterVerified).toMatchObject({ Success: true, VerificationState: 'verified', VerifiedEmail: 'alice@corp.example' });
        expect(sentSms).toHaveLength(2);

        // Redeeming the earlier bound SMS challenge by code returns the session's email identity and voids the SMS challenge.
        const byCode = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:other-code', Code: smsCode }, makeCaller());
        expect(byCode).toMatchObject({ Success: true, VerificationState: 'verified', VerifiedEmail: 'alice@corp.example' });
        expect(byCode.VerifiedPhoneLast4).toBeUndefined();
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:other-code' }, makeCaller())).VerificationState).not.toBe('verified');
        expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:other-code', Code: smsCode }, makeCaller())).ErrorCode).toBe('no_pending_verification');

        // Redeeming the earlier bound SMS challenge by link returns invalid_link and voids it.
        const byLink = await workflow.RedeemLink(smsToken, { Kind: 'link' });
        expect(byLink).toMatchObject({ Success: false, ErrorCode: 'invalid_link' });
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:other-link' }, makeCaller())).VerificationState).not.toBe('verified');
        expect((await workflow.RedeemLink(smsToken, { Kind: 'link' })).ErrorCode).toBe('invalid_link');

        // Session Verified identity is untouched (still Alice's email) and only 1 event was ever published.
        const finalState = ReadIdentityVerificationState(sessionSnapshot?.ConfigRaw, ReadIdentityVerificationPolicyLayer);
        expect(finalState.Verified?.Email).toBe('alice@corp.example');
        expect(published).toHaveLength(1);
    });

    it('serializes bound-session redemption against concurrent built-in RequestVerification via withSessionLock', async () => {
        const req = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:lock-race', Channel: 'sms', Destination: '+15556667777', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(req.Success).toBe(true);
        const code = sentSms[0].Body.match(/\b(\d{6})\b/)![1];

        mutateDelayMs = 25;
        const redeemPromise = workflow.SubmitChallengeCode({ ScopeKey: 'scope:lock-race', Code: code }, makeCaller());
        await new Promise((resolve) => setTimeout(resolve, 2));
        const concurrentEmailReq = workflow.RequestVerification(
            { AgentSessionID: SESSION_ID, Name: 'Stale', Email: 'stale@corp.example' },
            makeCaller(),
        );

        const [redeemResult, emailResult] = await Promise.all([redeemPromise, concurrentEmailReq]);
        expect(redeemResult.Success).toBe(true);
        expect(emailResult).toMatchObject({ Success: true, VerificationState: 'verified', Channel: 'sms', VerifiedPhoneLast4: '7777' });

        const finalConfig = JSON.parse(sessionSnapshot?.ConfigRaw ?? '{}') as Record<string, unknown>;
        const finalState = ReadIdentityVerificationState(sessionSnapshot?.ConfigRaw, ReadIdentityVerificationPolicyLayer);
        expect(finalState.Verified).toMatchObject({ Email: '', Channel: 'sms', PhoneLast4: '7777' });
        expect(finalState.Pending).toBeUndefined();
        expect(finalConfig['maxSessionDeadlineIso']).toBe(new Date(nowMs + 3600_000).toISOString());
    });

    it('enforces in-process per-IP and per-destination floors without refunding failed sends, while skipping per-IP when ClientIp is absent and refunding store quota on rollback', async () => {
        // 1. Store quota Limit=2 is refunded on RollbackChallenge so 2 failed sends + 3rd succeeding send works.
        const rollbackBuckets = [{ Key: 'store-rb-bucket', Limit: 2, WindowMs: 3_600_000, Name: 'rb' }];
        smsNextResult = { Success: false, ErrorMessage: 'carrier down +15559001111' };
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:rb-1', Channel: 'sms', Destination: '+15559001111', Name: 'Pat', QuotaBuckets: rollbackBuckets },
            makeCaller(OWNER_USER_ID, null),
        )).ErrorCode).toBe('sms_send_failed');
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:rb-2', Channel: 'sms', Destination: '+15559001111', Name: 'Pat', QuotaBuckets: rollbackBuckets },
            makeCaller(OWNER_USER_ID, null),
        )).ErrorCode).toBe('sms_send_failed');

        smsNextResult = { Success: true };
        const thirdSucceeds = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:rb-3', Channel: 'sms', Destination: '+15559001111', Name: 'Pat', QuotaBuckets: rollbackBuckets },
            makeCaller(OWNER_USER_ID, null),
        );
        expect(thirdSucceeds.Success).toBe(true);

        // 2. In-process per-destination floor (5/hr) counts failed sends too and blocks the 6th attempt.
        smsNextResult = { Success: false, ErrorMessage: 'carrier down' };
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:rb-4', Channel: 'sms', Destination: '+15559001111', Name: 'Pat' },
            makeCaller(OWNER_USER_ID, null),
        )).ErrorCode).toBe('sms_send_failed');
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:rb-5', Channel: 'sms', Destination: '+15559001111', Name: 'Pat' },
            makeCaller(OWNER_USER_ID, null),
        )).ErrorCode).toBe('sms_send_failed');
        const sixthBlocked = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:rb-6', Channel: 'sms', Destination: '+15559001111', Name: 'Pat' },
            makeCaller(OWNER_USER_ID, null),
        );
        expect(sixthBlocked).toMatchObject({ Success: false, ErrorCode: 'rate_limited' });

        // 3. Per-IP floor enforces when ClientIp is present and skips when ClientIp is absent.
        settingsOverride = {
            RateLimits: {
                SendWindowMs: 3_600_000,
                PerIpSends: 2,
                PerEmailDomainSends: 50,
                PerEmailSends: 20,
                CodeAttemptWindowMs: 600_000,
                PerSessionCodeAttempts: 50,
            },
        };
        workflow = buildWorkflow();
        smsNextResult = { Success: true };

        // Three server-side calls with NO ClientIp all succeed (not bucketed under 'undefined').
        for (let i = 1; i <= 3; i++) {
            const r = await workflow.RequestChallengeVerification(
                { ScopeKey: `scope:noip-${i}`, Channel: 'sms', Destination: `+1555800000${i}`, Name: 'Pat' },
                makeCaller(OWNER_USER_ID, null),
            );
            expect(r.Success).toBe(true);
        }
        // Two calls with an explicit ClientIp hit limit 2 on the 3rd.
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:ip-1', Channel: 'sms', Destination: '+15558100001', Name: 'Pat' },
            makeCaller(OWNER_USER_ID, '198.51.100.5'),
        )).Success).toBe(true);
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:ip-2', Channel: 'sms', Destination: '+15558100002', Name: 'Pat' },
            makeCaller(OWNER_USER_ID, '198.51.100.5'),
        )).Success).toBe(true);
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:ip-3', Channel: 'sms', Destination: '+15558100003', Name: 'Pat' },
            makeCaller(OWNER_USER_ID, '198.51.100.5'),
        )).ErrorCode).toBe('rate_limited');
    });

    it('always prepends built-in SMS per-destination bucket (1-hour window) additively alongside caller QuotaBuckets and forwards ResendCooldownMs', async () => {
        const res = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'scope:additive',
                Channel: 'sms',
                Destination: '+15557001234',
                Name: 'Pat',
                ResendCooldownMs: 30_000,
                QuotaBuckets: [{ Key: 'custom:tenantA', Limit: 100, WindowMs: 60_000, Name: 'tenant_custom' }],
            },
            makeCaller(),
        );
        expect(res.Success).toBe(true);
        expect(recordedReserves).toHaveLength(1);
        const reserve = recordedReserves[0];
        expect(reserve.ResendCooldownMs).toBe(30_000);
        expect(reserve.ExpiresAtMs).toBe(nowMs + 15 * 60_000);
        expect(reserve.DestinationHash).toBe(HashVerificationDestination('+15557001234', HMAC_SECRET));
        expect(reserve.QuotaBuckets).toHaveLength(2);
        expect(DEFAULT_SMS_DESTINATION_QUOTA_WINDOW_MS).toBe(3_600_000);
        expect(reserve.QuotaBuckets[0]).toMatchObject({
            Key: `sms-dest:${HashVerificationDestination('+15557001234', HMAC_SECRET)}`,
            Limit: 5,
            WindowMs: 3_600_000,
        });
        expect(reserve.QuotaBuckets[1]).toMatchObject({ Key: 'custom:tenantA', Limit: 100, WindowMs: 60_000 });
    });

    it('retries ConfirmChallengeDelivered once and still returns pending (without rolling back) if both confirm attempts throw', async () => {
        let confirmCalls = 0;
        const origConfirm = store.ConfirmChallengeDelivered.bind(store);
        store.ConfirmChallengeDelivered = async (cid, sk, ts) => {
            confirmCalls += 1;
            if (confirmCalls === 1) {
                throw new Error('transient confirm fault');
            }
            return origConfirm(cid, sk, ts);
        };
        const rRetryOk = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:confirm-retry', Channel: 'sms', Destination: '+15556110001', Name: 'Pat' },
            makeCaller(),
        );
        expect(rRetryOk).toMatchObject({ Success: true, VerificationState: 'pending' });
        expect(confirmCalls).toBe(2);

        // Both attempts throw -> still returns pending and delivered code remains redeemable.
        store.ConfirmChallengeDelivered = async () => {
            throw new Error('persistent confirm fault +15556110002');
        };
        const rStillPending = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:confirm-both-fail', Channel: 'sms', Destination: '+15556110002', Name: 'Pat' },
            makeCaller(),
        );
        expect(rStillPending).toMatchObject({ Success: true, VerificationState: 'pending' });
        const deliveredCode = sentSms[1].Body.match(/\b(\d{6})\b/)![1];
        const redeemed = await workflow.SubmitChallengeCode({ ScopeKey: 'scope:confirm-both-fail', Code: deliveredCode }, makeCaller());
        expect(redeemed).toMatchObject({ Success: true, VerificationState: 'verified' });
    });

    it('layers bound-session policy (blockedDomains, requireBusinessDomain, maxSendsPerSession) and increments SendCount only after delivery succeeds', async () => {
        sessionSnapshot!.ConfigRaw = JSON.stringify({
            identityVerification: {
                SendCount: 0,
                Policy: {
                    requireBusinessDomain: true,
                    blockedDomains: ['blocked.example'],
                    maxSendsPerSession: 1,
                },
            },
        });

        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:pol-1', Channel: 'email', Destination: 'user@blocked.example', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        )).ErrorCode).toBe('domain_blocked');

        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:pol-2', Channel: 'email', Destination: 'user@gmail.com', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        )).ErrorCode).toBe('consumer_domain');

        // Failed send does NOT burn session SendCount.
        emailNextResult = { Success: false, ErrorMessage: 'smtp rejected' };
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:pol-3', Channel: 'email', Destination: 'pat@corp.example', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        )).ErrorCode).toBe('email_send_failed');
        expect(ReadIdentityVerificationState(sessionSnapshot!.ConfigRaw, ReadIdentityVerificationPolicyLayer).SendCount).toBe(0);

        // Successful send increments SendCount to 1, and a second send hits maxSendsPerSession.
        emailNextResult = { Success: true };
        const sent = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:pol-4', Channel: 'email', Destination: 'pat@corp.example', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(sent).toMatchObject({ Success: true, VerificationState: 'pending', SendsRemaining: 0 });
        expect(ReadIdentityVerificationState(sessionSnapshot!.ConfigRaw, ReadIdentityVerificationPolicyLayer).SendCount).toBe(1);

        const second = await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:pol-5', Channel: 'email', Destination: 'pat@corp.example', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(),
        );
        expect(second).toMatchObject({ Success: false, ErrorCode: 'send_limit_reached', SendsRemaining: 0 });
    });

    it('fails closed on missing, non-strict-true, or throwing AuthorizeScope across request, submit, and status', async () => {
        // Missing AuthorizeScope -> verification_unavailable
        authorizeScopeFn = undefined;
        workflow = buildWorkflow();
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 'scope:no-auth', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
            makeCaller(),
        )).ErrorCode).toBe('verification_unavailable');
        expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:no-auth', Code: '123456' }, makeCaller())).ErrorCode).toBe('verification_unavailable');
        expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:no-auth' }, makeCaller())).ErrorCode).toBe('verification_unavailable');

        // Truthy non-boolean, undefined, sync throw, async throw -> session_not_found
        const badAuthorizers: Array<VerificationPorts['AuthorizeScope']> = [
            async () => 'yes' as unknown as boolean,
            async () => 1 as unknown as boolean,
            async () => undefined as unknown as boolean,
            (() => {
                throw new Error('sync auth boom');
            }) as unknown as VerificationPorts['AuthorizeScope'],
            async () => {
                throw new Error('async auth boom');
            },
        ];
        for (const badAuth of badAuthorizers) {
            authorizeScopeFn = badAuth;
            workflow = buildWorkflow();
            expect((await workflow.RequestChallengeVerification(
                { ScopeKey: 'scope:bad-auth', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
                makeCaller(),
            )).ErrorCode).toBe('session_not_found');
            expect((await workflow.SubmitChallengeCode({ ScopeKey: 'scope:bad-auth', Code: '123456' }, makeCaller())).ErrorCode).toBe('session_not_found');
            expect((await workflow.GetChallengeStatus({ ScopeKey: 'scope:bad-auth' }, makeCaller())).ErrorCode).toBe('session_not_found');
        }
        expect(recordedReserves).toHaveLength(0);
    });

    it('enforces channel availability, input validation, code normalization, store errors, and SMS-never-email independently at every layer', async () => {
        // Unknown channel rejected explicitly
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 's:chan', Channel: 'voice' as unknown as 'sms', Destination: '+15551234567', Name: 'Pat' },
            makeCaller(),
        )).ErrorCode).toBe('invalid_input');

        // invalid_phone through workflow
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 's:phone', Channel: 'sms', Destination: '555-1234', Name: 'Pat' },
            makeCaller(),
        )).ErrorCode).toBe('invalid_phone');

        // Missing SendSms port / SmsEnabled: false -> verification_unavailable before touching store
        omitSendSms = true;
        workflow = buildWorkflow();
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 's:nosms', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
            makeCaller(),
        )).ErrorCode).toBe('verification_unavailable');
        omitSendSms = false;
        settingsOverride = { SmsEnabled: false };
        workflow = buildWorkflow();
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 's:smsdisabled', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
            makeCaller(),
        )).ErrorCode).toBe('verification_unavailable');

        // Enabled: false and empty CodeHashKey refused
        settingsOverride = { Enabled: false };
        workflow = buildWorkflow();
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 's:off', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
            makeCaller(),
        )).ErrorCode).toBe('verification_unavailable');
        settingsOverride = { Enabled: true, CodeHashKey: '' };
        workflow = buildWorkflow();
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 's:nokey', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
            makeCaller(),
        )).ErrorCode).toBe('verification_unavailable');

        // Reset clean settings for validation tests
        settingsOverride = {};
        workflow = buildWorkflow();

        // Numeric override and link-part validation
        for (const badTtl of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect((await workflow.RequestChallengeVerification(
                { ScopeKey: 's:ttl', Channel: 'sms', Destination: '+15551234567', Name: 'Pat', TtlMinutes: badTtl },
                makeCaller(),
            )).ErrorCode).toBe('invalid_input');
        }
        for (const badCooldown of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect((await workflow.RequestChallengeVerification(
                { ScopeKey: 's:cd', Channel: 'sms', Destination: '+15551234567', Name: 'Pat', ResendCooldownMs: badCooldown },
                makeCaller(),
            )).ErrorCode).toBe('invalid_input');
        }
        for (const badBuckets of [
            [null as unknown as { Key: string; Limit: number; WindowMs: number }],
            [{ Key: '   ', Limit: 1, WindowMs: 1000 }],
            [{ Key: 'k', Limit: 0, WindowMs: 1000 }],
            [{ Key: 'k', Limit: Number.POSITIVE_INFINITY, WindowMs: 1000 }],
            [{ Key: 'k', Limit: 1, WindowMs: 0 }],
            [{ Key: 'k', Limit: 1, WindowMs: Number.NaN }],
            [{ Key: 'k', Limit: 1, WindowMs: 2_147_483_648 }],
        ]) {
            expect((await workflow.RequestChallengeVerification(
                { ScopeKey: 's:qb', Channel: 'sms', Destination: '+15551234567', Name: 'Pat', QuotaBuckets: badBuckets },
                makeCaller(),
            )).ErrorCode).toBe('invalid_input');
        }
        expect((await workflow.SubmitChallengeCode(
            { ScopeKey: 's:maxatt', Code: '123456', MaxCodeAttempts: 0 },
            makeCaller(),
        )).ErrorCode).toBe('invalid_input');
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 's:elink', Channel: 'email', Destination: 'pat@corp.example', Name: 'Pat', VerifyLinkPath: null },
            makeCaller(),
        )).ErrorCode).toBe('invalid_input');
        for (const badPath of ['//other.example/verify', 'relative/verify', '/verify?a=1', '/verify#frag']) {
            expect((await workflow.RequestChallengeVerification(
                { ScopeKey: 's:path', Channel: 'sms', Destination: '+15551234567', Name: 'Pat', VerifyLinkPath: badPath },
                makeCaller(),
            )).ErrorCode).toBe('invalid_input');
        }
        for (const badBase of ['http://other.example', 'javascript:void(0)', 'https://u:p@example.com']) {
            expect((await workflow.RequestChallengeVerification(
                { ScopeKey: 's:url', Channel: 'sms', Destination: '+15551234567', Name: 'Pat', PublicBaseUrl: badBase },
                makeCaller(),
            )).ErrorCode).toBe('invalid_input');
        }

        // Code normalization ("123-456" / "123 456") + rollback on thrown SMS transport + secret redaction in logs
        const logSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        try {
            smsNextResult = new Error('gateway rejected +15551234567');
            const rollbackSpy = vi.spyOn(store, 'RollbackChallenge');
            const thrownRes = await workflow.RequestChallengeVerification(
                { ScopeKey: 's:throw', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
                makeCaller(),
            );
            expect(thrownRes.ErrorCode).toBe('sms_send_failed');
            expect(rollbackSpy).toHaveBeenCalledTimes(1);
            expect(logSpy.mock.calls.flat().map(String).join('\n')).not.toContain('5551234567');
        } finally {
            logSpy.mockRestore();
        }

        // ReserveChallenge returning 'error' or 'locked_out' never sends SMS
        smsNextResult = { Success: true };
        const origReserve = store.ReserveChallenge.bind(store);
        store.ReserveChallenge = async () => ({ Kind: 'error', ErrorMessage: 'db error +15559990000' });
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 's:reserr', Channel: 'sms', Destination: '+15559990000', Name: 'Pat' },
            makeCaller(),
        )).ErrorCode).toBe('persist_failed');
        expect(sentSms).toHaveLength(0);

        store.ReserveChallenge = async () => ({ Kind: 'locked_out', RetryAfterSeconds: 60 });
        expect((await workflow.RequestChallengeVerification(
            { ScopeKey: 's:reslock', Channel: 'sms', Destination: '+15559990000', Name: 'Pat' },
            makeCaller(),
        )).ErrorCode).toBe('locked_out');
        expect(sentSms).toHaveLength(0);
        store.ReserveChallenge = origReserve;

        // Code normalization ("123-456") succeeds
        const normReq = await workflow.RequestChallengeVerification(
            { ScopeKey: 's:norm', Channel: 'sms', Destination: '+15559990001', Name: 'Pat' },
            makeCaller(),
        );
        expect(normReq.Success).toBe(true);
        const rawCode = sentSms[0].Body.match(/\b(\d{6})\b/)![1];
        const formatted = `${rawCode.slice(0, 3)}-${rawCode.slice(3)}`;
        const normRedeem = await workflow.SubmitChallengeCode({ ScopeKey: 's:norm', Code: formatted }, makeCaller());
        expect(normRedeem).toMatchObject({ Success: true, VerificationState: 'verified', Channel: 'sms', VerifiedPhoneLast4: '0001' });

        // Independent SMS-never-email checks:
        // (a) RequestChallengeVerification stores Email: '' even if supplied
        expect(recordedReserves[recordedReserves.length - 1].Email).toBe('');
        // (b) completeChallengeVerification blanks Email even if a buggy store returns one on an SMS record
        store.RedeemCodeAtomically = async () => ({
            Kind: 'verified',
            Challenge: {
                ChallengeID: 'buggy-1',
                ScopeKey: 's:buggy',
                Channel: 'sms',
                Name: 'Pat',
                Email: 'other@example.com',
                PhoneLast4: '1234',
                BoundAgentSessionID: null,
                VerifiedAtIso: new Date(nowMs).toISOString(),
            },
        });
        const buggyComplete = await workflow.SubmitChallengeCode({ ScopeKey: 's:buggy', Code: '123456' }, makeCaller());
        expect(buggyComplete.VerifiedEmail).toBeUndefined();
        // (c) SubmitChallengeCode already_verified blanks Email on SMS
        store.RedeemCodeAtomically = async () => ({
            Kind: 'already_verified',
            Channel: 'sms',
            VerifiedEmail: 'other@example.com',
            VerifiedPhoneLast4: '1234',
            VerifiedAt: new Date(nowMs).toISOString(),
        });
        const buggyAlready = await workflow.SubmitChallengeCode({ ScopeKey: 's:buggy', Code: '123456' }, makeCaller());
        expect(buggyAlready.VerifiedEmail).toBeUndefined();
        // (d) GetChallengeStatus blanks Email on SMS
        store.GetChallengeStatus = async () => ({
            VerificationState: 'verified',
            Channel: 'sms',
            VerifiedEmail: 'other@example.com',
            VerifiedPhoneLast4: '1234',
            VerifiedAt: new Date(nowMs).toISOString(),
        });
        const buggyStatus = await workflow.GetChallengeStatus({ ScopeKey: 's:buggy' }, makeCaller());
        expect(buggyStatus.VerifiedEmail).toBeUndefined();
    });

    it('supports full email channel on store path and refuses binding to a closed or unowned session', async () => {
        // Unowned session refused at bind before reserving
        const unowned = await workflow.RequestChallengeVerification(
            { ScopeKey: 's:unowned', Channel: 'sms', Destination: '+15551110000', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(OTHER_USER_ID),
        );
        expect(unowned).toMatchObject({ Success: false, ErrorCode: 'session_not_found' });
        expect(recordedReserves).toHaveLength(0);

        // Closed session refused at bind before reserving
        sessionSnapshot!.Status = 'Closed';
        const closed = await workflow.RequestChallengeVerification(
            { ScopeKey: 's:closed-bind', Channel: 'sms', Destination: '+15551110000', Name: 'Pat', AgentSessionID: SESSION_ID },
            makeCaller(OWNER_USER_ID),
        );
        expect(closed).toMatchObject({ Success: false, ErrorCode: 'session_closed' });
        expect(recordedReserves).toHaveLength(0);

        // Full email channel on store path (session-less) matches BuildVerificationEmailAsync output
        const emailReq = await workflow.RequestChallengeVerification(
            { ScopeKey: 's:email-store', Channel: 'email', Destination: 'pat@corp.example', Name: 'Pat' },
            makeCaller(OWNER_USER_ID),
        );
        expect(emailReq).toMatchObject({ Success: true, VerificationState: 'pending', Channel: 'email' });
        const emailCode = sentEmails[0].Text.match(/\b(\d{6})\b/)![1];
        const emailLink = sentEmails[0].Text.match(/https:\/\/\S+/)![0];
        const expectedEmail = await BuildVerificationEmailAsync({
            Name: 'Pat',
            Code: emailCode,
            LinkUrl: emailLink,
            TtlMinutes: 15,
        });
        expect(sentEmails[0].Subject).toBe(expectedEmail.Subject);
        expect(sentEmails[0].Text).toBe(expectedEmail.Text);
        expect(sentEmails[0].Html).toBe(expectedEmail.Html);
        const emailRedeem = await workflow.SubmitChallengeCode({ ScopeKey: 's:email-store', Code: emailCode }, makeCaller(OWNER_USER_ID));
        expect(emailRedeem).toMatchObject({
            Success: true,
            VerificationState: 'verified',
            Channel: 'email',
            VerifiedEmail: 'pat@corp.example',
        });
    });

    it('redacts error text logged on bound-session update and SendCount persistence failures', async () => {
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => {});
        try {
            // (a) SendCount update failure redacts provider/DB error text
            mutateFailCount = 1;
            mutateErrorMessageOverride = 'SendCount DB error for pat@corp.example (+15551234567)';
            const req = await workflow.RequestChallengeVerification(
                { ScopeKey: 's:redact-err', Channel: 'sms', Destination: '+15551234567', Name: 'Pat', AgentSessionID: SESSION_ID },
                makeCaller(OWNER_USER_ID),
            );
            expect(req.Success).toBe(true);
            const sendCountLogs = logErrorSpy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('SendCount'));
            expect(sendCountLogs.length).toBeGreaterThan(0);
            for (const msg of sendCountLogs) {
                expect(msg).not.toContain('pat@corp.example');
                expect(msg).not.toContain('+15551234567');
                expect(msg).toContain('[redacted-email]');
            }

            // (b) Transient session-load failure (!Session || !Outcome) redacts ErrorMessage
            logErrorSpy.mockClear();
            const code = sentSms[0].Body.match(/\b(\d{6})\b/)![1];
            mutateThrowCount = 1;
            mutateErrorMessageOverride = 'Transient DB timeout for pat@corp.example (+15551234567)';
            const transientRes = await workflow.SubmitChallengeCode(
                { ScopeKey: 's:redact-err', Code: code },
                makeCaller(OWNER_USER_ID),
            );
            expect(transientRes).toMatchObject({ Success: false, ErrorCode: 'persist_failed' });
            const transientLogs = logErrorSpy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('transient failure'));
            expect(transientLogs).toHaveLength(1);
            expect(transientLogs[0]).not.toContain('pat@corp.example');
            expect(transientLogs[0]).not.toContain('+15551234567');
            expect(transientLogs[0]).toContain('[redacted-email]');
            expect(transientLogs[0]).toContain('[redacted-phone]');

            // (c) Transient session-persist failure (!Persisted with Session & Outcome) redacts ErrorMessage
            logErrorSpy.mockClear();
            mutateFailCount = 1;
            mutateErrorMessageOverride = 'Persist conflict for pat@corp.example (+15551234567)';
            const persistRes = await workflow.SubmitChallengeCode(
                { ScopeKey: 's:redact-err', Code: code },
                makeCaller(OWNER_USER_ID),
            );
            expect(persistRes).toMatchObject({ Success: false, ErrorCode: 'persist_failed' });
            const persistLogs = logErrorSpy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('failed to update bound session'));
            expect(persistLogs).toHaveLength(1);
            expect(persistLogs[0]).not.toContain('pat@corp.example');
            expect(persistLogs[0]).not.toContain('+15551234567');
            expect(persistLogs[0]).toContain('[redacted-email]');
            expect(persistLogs[0]).toContain('[redacted-phone]');

            // Verify retry now completes cleanly
            mutateErrorMessageOverride = undefined;
            const retryOk = await workflow.SubmitChallengeCode(
                { ScopeKey: 's:redact-err', Code: code },
                makeCaller(OWNER_USER_ID),
            );
            expect(retryOk).toMatchObject({ Success: true, VerificationState: 'verified', Channel: 'sms', VerifiedPhoneLast4: '4567' });
        } finally {
            logErrorSpy.mockRestore();
        }
    });
});
