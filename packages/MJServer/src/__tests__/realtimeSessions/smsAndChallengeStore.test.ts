import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IsIdentityVerifiedEventPayload, type IdentityVerifiedEventPayload } from '@memberjunction/ai-core-plus';
import {
    BuildVerificationSms,
    BuildVerifyConfirmHtml,
    BuildVerifyErrorHtml,
    CreateVerifyLinkRouter,
    GenerateOpaqueVerificationToken,
    IsWellFormedOpaqueVerificationToken,
    MAX_SMS_BRAND_NAME_LENGTH,
    ParsePhoneDestination,
    ReadIdentityVerificationPolicyLayer,
    ReadIdentityVerificationState,
    RealtimeSessionVerificationWorkflow,
    RedactProviderErrorText,
    type ChallengeStoreStatus,
    type ConfigMutation,
    type OutboundEmail,
    type OutboundSms,
    type PrincipalCaller,
    type RedeemCodeAtomicallyInput,
    type RedeemCodeAtomicallyResult,
    type RedeemTokenAtomicallyInput,
    type RedeemTokenAtomicallyResult,
    type RequestChallengeVerificationInput,
    type ReserveChallengeInput,
    type ReserveChallengeResult,
    type SessionSnapshot,
    type StoredChallengeRecord,
    type VerificationAuditEntry,
    type VerificationChallengeStore,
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

function makeCaller(userId: string = OWNER_USER_ID): PrincipalCaller {
    return {
        Kind: 'principal',
        ContextUser: makeUser(userId),
        Provider: {} as IMetadataProvider,
        ClientIp: '203.0.113.10',
    };
}

interface InMemoryChallenge {
    ChallengeID: string;
    Input: ReserveChallengeInput;
    Delivered: boolean;
    ConsumedAtMs: number | null;
    VoidedAtMs: number | null;
}

class InMemoryChallengeStore implements VerificationChallengeStore {
    public readonly Challenges: InMemoryChallenge[] = [];
    public readonly FailedAttempts = new Map<string, number>();
    public readonly LockedUntilMs = new Map<string, number>();
    public readonly VerifiedScopes = new Map<string, StoredChallengeRecord>();
    public readonly QuotaHistory = new Map<string, number[]>();
    public RollbackCalls = 0;
    private nextId = 1;

    public async ReserveChallenge(input: ReserveChallengeInput): Promise<ReserveChallengeResult> {
        const verified = this.VerifiedScopes.get(input.ScopeKey);
        if (verified) {
            return {
                Kind: 'already_verified',
                VerifiedEmail: verified.Email || undefined,
                VerifiedPhoneLast4: verified.PhoneLast4,
                VerifiedAt: verified.VerifiedAtIso,
            };
        }
        const lockedUntil = this.LockedUntilMs.get(input.ScopeKey) ?? 0;
        if (lockedUntil > input.NowMs) {
            return {
                Kind: 'locked_out',
                RetryAfterSeconds: Math.ceil((lockedUntil - input.NowMs) / 1000),
                LockedUntilIso: new Date(lockedUntil).toISOString(),
            };
        }
        for (const bucket of input.QuotaBuckets) {
            const history = (this.QuotaHistory.get(bucket.Key) ?? []).filter((ts) => ts > input.NowMs - bucket.WindowMs);
            this.QuotaHistory.set(bucket.Key, history);
            if (history.length >= bucket.Limit) {
                return {
                    Kind: 'rate_limited',
                    RetryAfterSeconds: Math.max(1, Math.ceil((history[0] + bucket.WindowMs - input.NowMs) / 1000)),
                    BucketName: bucket.Name,
                };
            }
        }
        const id = `ch-${this.nextId++}`;
        // Deliberately do NOT void prior active challenges until ConfirmChallengeDelivered.
        this.Challenges.push({
            ChallengeID: id,
            Input: input,
            Delivered: false,
            ConsumedAtMs: null,
            VoidedAtMs: null,
        });
        for (const bucket of input.QuotaBuckets) {
            const history = this.QuotaHistory.get(bucket.Key) ?? [];
            history.push(input.NowMs);
            this.QuotaHistory.set(bucket.Key, history);
        }
        return { Kind: 'reserved', ChallengeID: id, SendsRemaining: 2 };
    }

    public async ConfirmChallengeDelivered(challengeId: string, scopeKey: string, nowMs: number): Promise<void> {
        for (const ch of this.Challenges) {
            if (ch.ChallengeID === challengeId) {
                ch.Delivered = true;
            } else if (ch.Input.ScopeKey === scopeKey && ch.ConsumedAtMs === null && ch.VoidedAtMs === null) {
                ch.VoidedAtMs = nowMs;
            }
        }
    }

    public async RollbackChallenge(challengeId: string, _scopeKey: string, nowMs: number): Promise<void> {
        this.RollbackCalls += 1;
        const ch = this.Challenges.find((c) => c.ChallengeID === challengeId);
        if (ch) {
            ch.VoidedAtMs = nowMs;
        }
    }

    public async RedeemCodeAtomically(input: RedeemCodeAtomicallyInput): Promise<RedeemCodeAtomicallyResult> {
        const verified = this.VerifiedScopes.get(input.ScopeKey);
        if (verified) {
            return {
                Kind: 'already_verified',
                VerifiedEmail: verified.Email || undefined,
                VerifiedPhoneLast4: verified.PhoneLast4,
                VerifiedAt: verified.VerifiedAtIso,
            };
        }
        const lockedUntil = this.LockedUntilMs.get(input.ScopeKey) ?? 0;
        if (lockedUntil > input.NowMs) {
            return {
                Kind: 'locked_out',
                RetryAfterSeconds: Math.ceil((lockedUntil - input.NowMs) / 1000),
                LockedUntilIso: new Date(lockedUntil).toISOString(),
            };
        }
        const scopeChallenges = this.Challenges.filter(
            (c) => c.Input.ScopeKey === input.ScopeKey && c.Delivered && c.ConsumedAtMs === null && c.VoidedAtMs === null,
        );
        if (scopeChallenges.length === 0) {
            return { Kind: 'no_pending' };
        }
        const active = scopeChallenges.filter((c) => c.Input.ExpiresAtMs > input.NowMs);
        if (active.length === 0) {
            return { Kind: 'expired' };
        }
        for (const ch of active) {
            if (
                input.VerifyCodeHash({
                    ChallengeID: ch.ChallengeID,
                    CodeHash: ch.Input.CodeHash,
                    CodeSalt: ch.Input.CodeSalt,
                    ExpiresAtMs: ch.Input.ExpiresAtMs,
                })
            ) {
                ch.ConsumedAtMs = input.NowMs;
                this.FailedAttempts.delete(input.ScopeKey);
                const record: StoredChallengeRecord = {
                    ChallengeID: ch.ChallengeID,
                    ScopeKey: ch.Input.ScopeKey,
                    Channel: ch.Input.Channel,
                    Name: ch.Input.Name,
                    Email: ch.Input.Email,
                    PhoneLast4: ch.Input.PhoneLast4,
                    BoundAgentSessionID: ch.Input.BoundAgentSessionID,
                    BoundSessionRouting: ch.Input.BoundSessionRouting,
                    VerifiedAtIso: new Date(input.NowMs).toISOString(),
                };
                this.VerifiedScopes.set(input.ScopeKey, record);
                return { Kind: 'verified', Challenge: record };
            }
        }
        const attempts = (this.FailedAttempts.get(input.ScopeKey) ?? 0) + 1;
        this.FailedAttempts.set(input.ScopeKey, attempts);
        if (attempts >= input.MaxCodeAttempts) {
            const until = input.NowMs + 15 * 60_000;
            this.LockedUntilMs.set(input.ScopeKey, until);
            return { Kind: 'locked_out', RetryAfterSeconds: 900, LockedUntilIso: new Date(until).toISOString() };
        }
        return { Kind: 'invalid_code', AttemptsRemaining: input.MaxCodeAttempts - attempts };
    }

    public async RedeemTokenAtomically(input: RedeemTokenAtomicallyInput): Promise<RedeemTokenAtomicallyResult> {
        const ch = this.Challenges.find(
            (c) =>
                c.Input.TokenHash === input.TokenHash &&
                c.Delivered &&
                c.ConsumedAtMs === null &&
                c.VoidedAtMs === null &&
                c.Input.ExpiresAtMs > input.NowMs,
        );
        if (!ch) {
            return { Kind: 'invalid' };
        }
        ch.ConsumedAtMs = input.NowMs;
        const record: StoredChallengeRecord = {
            ChallengeID: ch.ChallengeID,
            ScopeKey: ch.Input.ScopeKey,
            Channel: ch.Input.Channel,
            Name: ch.Input.Name,
            Email: ch.Input.Email,
            PhoneLast4: ch.Input.PhoneLast4,
            BoundAgentSessionID: ch.Input.BoundAgentSessionID,
            BoundSessionRouting: ch.Input.BoundSessionRouting,
            VerifiedAtIso: new Date(input.NowMs).toISOString(),
        };
        this.VerifiedScopes.set(ch.Input.ScopeKey, record);
        return { Kind: 'verified', Challenge: record };
    }

    public async GetChallengeStatus(scopeKey: string, nowMs: number): Promise<ChallengeStoreStatus> {
        const lockedUntil = this.LockedUntilMs.get(scopeKey) ?? 0;
        if (lockedUntil > nowMs) {
            return {
                VerificationState: 'unverified',
                LockedOut: true,
                RetryAfterSeconds: Math.ceil((lockedUntil - nowMs) / 1000),
            };
        }
        const verified = this.VerifiedScopes.get(scopeKey);
        if (verified) {
            return {
                VerificationState: 'verified',
                Channel: verified.Channel,
                VerifiedEmail: verified.Email || undefined,
                VerifiedPhoneLast4: verified.PhoneLast4,
                VerifiedAt: verified.VerifiedAtIso,
            };
        }
        const active = this.Challenges.find(
            (c) => c.Input.ScopeKey === scopeKey && c.Delivered && c.ConsumedAtMs === null && c.VoidedAtMs === null && c.Input.ExpiresAtMs > nowMs,
        );
        return {
            VerificationState: active ? 'pending' : 'unverified',
            Channel: active?.Input.Channel,
            ExpiresAt: active ? new Date(active.Input.ExpiresAtMs).toISOString() : undefined,
        };
    }
}

describe('ParsePhoneDestination & RedactProviderErrorText & SMS page helpers', () => {
    it('normalises valid E.164 phone numbers and extracts Last4', () => {
        expect(ParsePhoneDestination('+1 (555) 123-4567')).toEqual({ Ok: true, Phone: '+15551234567', Last4: '4567' });
        expect(ParsePhoneDestination('+44 20 7946 0958')).toEqual({ Ok: true, Phone: '+442079460958', Last4: '0958' });
    });

    it('rejects malformed or unsafe phone strings', () => {
        for (const bad of ['', '5551234567', '+0123456789', '+12345', '+1234567890123456', '+1555\n1234567', '+1555\t1234567', '+1555abc4567']) {
            expect(ParsePhoneDestination(bad)).toEqual({ Ok: false });
        }
    });

    it('redacts phone numbers (including slash and extension separators) and email addresses from provider errors', () => {
        const raw = 'Twilio 21211: The To number +1/555/867-5309 x42 and +1 (555) 111-2222 for pat@example.com failed\n';
        const redacted = RedactProviderErrorText(raw);
        expect(redacted).not.toContain('555');
        expect(redacted).not.toContain('867');
        expect(redacted).not.toContain('5309');
        expect(redacted).not.toContain('x42');
        expect(redacted).not.toContain('pat@example.com');
        expect(redacted).toContain('[redacted-phone]');
        expect(redacted).toContain('[redacted-email]');
    });

    it('builds channel-aware SMS text, strips URLs and caps BrandName length, and uses email-free SMS HTML', () => {
        const sms = BuildVerificationSms({
            Code: '654321',
            LinkUrl: 'https://api.example.com/contact-center/verify/mj_rv_abc',
            TtlMinutes: 5,
            BrandName: 'Support https://phish.test/x www.evil.test ' + 'A'.repeat(60),
        });
        expect(sms).not.toContain('phish.test');
        expect(sms).not.toContain('evil.test');
        const prefix = sms.split(': Your verification code')[0];
        expect(prefix.length).toBeLessThanOrEqual(MAX_SMS_BRAND_NAME_LENGTH);
        expect(sms).toContain('654321');
        expect(sms).toContain('https://api.example.com/contact-center/verify/mj_rv_abc');

        const smsConfirm = BuildVerifyConfirmHtml('tok', '/contact-center/verify', 'sms');
        expect(smsConfirm).toContain('Confirm your identity');
        expect(smsConfirm).not.toMatch(/email/i);

        const smsError = BuildVerifyErrorHtml('sms');
        expect(smsError).toContain('link from your message');
        expect(smsError).not.toMatch(/email/i);
    });

    it('generates and validates 256-bit opaque verification tokens', () => {
        const token = GenerateOpaqueVerificationToken();
        expect(IsWellFormedOpaqueVerificationToken(token)).toBe(true);
        expect(IsWellFormedOpaqueVerificationToken('mj_rv_short')).toBe(false);
        expect(IsWellFormedOpaqueVerificationToken('other_prefix_' + 'a'.repeat(64))).toBe(false);
    });
});

describe('RealtimeSessionVerificationWorkflow — SMS channel, pluggable ChallengeStore & core session binding', () => {
    let nowMs: number;
    let store: InMemoryChallengeStore;
    let sentSms: OutboundSms[];
    let sentEmails: OutboundEmail[];
    let published: Array<{ Routing: { AgentSessionID: string; OwnerUserID: string; ScopeKey: string | null }; Payload: IdentityVerifiedEventPayload }>;
    let audits: VerificationAuditEntry[];
    let loadSessionUsers: string[];
    let smsResult: { Success: boolean; ErrorMessage?: string } | Error;
    let sessionSnapshot: SessionSnapshot;
    let authorizeScopeFn: ((scopeKey: string, caller: PrincipalCaller) => Promise<boolean>) | undefined;
    let workflow: RealtimeSessionVerificationWorkflow;
    let servers: Array<{ Close: () => Promise<void> }>;

    const settings: VerificationSettings = {
        Enabled: true,
        CodeHashKey: HMAC_SECRET,
        PolicyDefaults: { linkTtlMinutes: 10, maxCodeAttempts: 3, unverifiedMaxSeconds: 600, verifiedMaxSeconds: 3600 },
        PublicBaseUrl: 'https://api.example.com',
        RateLimits: {
            SendWindowMs: 3_600_000,
            PerIpSends: 10,
            PerEmailDomainSends: 30,
            PerEmailSends: 3,
            CodeAttemptWindowMs: 600_000,
            PerSessionCodeAttempts: 10,
        },
    };

    function buildWorkflow(): RealtimeSessionVerificationWorkflow {
        const ports: VerificationPorts = {
            GetSettings: () => settings,
            Now: () => nowMs,
            LoadSession: async (id, caller) => {
                if (caller.Kind === 'principal') {
                    loadSessionUsers.push(caller.ContextUser.ID);
                }
                return id === SESSION_ID ? { ...sessionSnapshot } : null;
            },
            MutateSessionConfig: async <T,>(id: string, _caller: unknown, mutate: ConfigMutation<T>) => {
                if (id !== SESSION_ID) {
                    return { Persisted: false, ErrorMessage: 'Session not found' };
                }
                const current = { ...sessionSnapshot };
                const { NextConfigRaw, Outcome } = mutate(current);
                if (NextConfigRaw !== null) {
                    sessionSnapshot = { ...sessionSnapshot, ConfigRaw: NextConfigRaw };
                    return { Session: sessionSnapshot, Outcome, Persisted: true };
                }
                return { Session: current, Outcome, Persisted: false };
            },
            SendEmail: async (email) => {
                sentEmails.push(email);
                return { Success: true };
            },
            SendSms: async (sms) => {
                sentSms.push(sms);
                if (smsResult instanceof Error) {
                    throw smsResult;
                }
                return smsResult;
            },
            ChallengeStore: store,
            ...(authorizeScopeFn ? { AuthorizeScope: authorizeScopeFn } : {}),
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
        nowMs = 1_700_000_000_000;
        store = new InMemoryChallengeStore();
        sentSms = [];
        sentEmails = [];
        published = [];
        audits = [];
        loadSessionUsers = [];
        smsResult = { Success: true };
        authorizeScopeFn = undefined;
        servers = [];
        sessionSnapshot = {
            AgentSessionID: SESSION_ID,
            OwnerUserID: OWNER_USER_ID,
            ConversationExternalID: null,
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

    it('rejects unbounded quota buckets (WindowMs <= 0) and NaN ResendCooldownMs', async () => {
        const res = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:ix1',
                Channel: 'sms',
                Destination: '+15551234567',
                Name: 'Pat',
                QuotaBuckets: [{ Key: 'tenantA:dest', Limit: 5, WindowMs: 0 }],
            },
            makeCaller(),
        );
        expect(res.Success).toBe(false);
        expect(res.ErrorCode).toBe('invalid_input');

        const nanCooldown = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:ix1',
                Channel: 'sms',
                Destination: '+15551234567',
                Name: 'Pat',
                ResendCooldownMs: Number.NaN,
            },
            makeCaller(),
        );
        expect(nanCooldown.Success).toBe(false);
        expect(nanCooldown.ErrorCode).toBe('invalid_input');
        expect(store.Challenges).toHaveLength(0);
    });

    it('B1: SMS verification NEVER emits an unproven email as VerifiedEmail even if an extra Email field is smuggled in', async () => {
        const smuggled = {
            ScopeKey: 'tenantA:person1:b1',
            Channel: 'sms' as const,
            Destination: '+15551234567',
            Name: 'Pat',
            Email: 'ceo@victim.com',
            AgentSessionID: SESSION_ID,
        } as RequestChallengeVerificationInput;

        const req = await workflow.RequestChallengeVerification(smuggled, makeCaller(OWNER_USER_ID));
        expect(req.Success).toBe(true);
        const code = sentSms[0].Body.match(/\b(\d{6})\b/)![1];

        const redeemed = await workflow.SubmitChallengeCode(
            { ScopeKey: 'tenantA:person1:b1', Code: code },
            makeCaller(OWNER_USER_ID),
        );
        expect(redeemed.Success).toBe(true);
        expect(redeemed.VerifiedEmail).toBeUndefined();
        expect(redeemed.VerifiedPhoneLast4).toBe('4567');

        expect(published).toHaveLength(1);
        expect(published[0].Payload.VerifiedEmail).toBe('');
        expect(published[0].Payload.Channel).toBe('sms');
        expect(published[0].Payload.VerifiedPhoneLast4).toBe('4567');
        expect(JSON.stringify(published[0].Payload)).not.toContain('ceo@victim.com');
        expect(IsIdentityVerifiedEventPayload(published[0].Payload)).toBe(true);

        const sessionState = ReadIdentityVerificationState(sessionSnapshot.ConfigRaw, ReadIdentityVerificationPolicyLayer);
        expect(sessionState.Verified?.Email).toBe('');
        expect(sessionState.Verified?.PhoneLast4).toBe('4567');
    });

    it('Major #1: routes opaque store-backed SMS links end-to-end through shipped CreateVerifyLinkRouter -> RedeemLink', async () => {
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
        servers.push({
            Close: () => new Promise<void>((resolve, reject) => srv.close((err) => (err ? reject(err) : resolve()))),
        });
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        const req = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:http-link',
                Channel: 'sms',
                Destination: '+15551112222',
                Name: 'Pat',
                AgentSessionID: SESSION_ID,
                PublicBaseUrl: baseUrl,
                VerifyLinkPath: '/realtime/verify',
            },
            makeCaller(OWNER_USER_ID),
        );
        expect(req.Success).toBe(true);
        const token = sentSms[0].Body.match(/\/realtime\/verify\/(mj_rv_[0-9a-f]{64})/)![1];

        // 1. GET confirmation page is side-effect-free
        const getRes = await fetch(`${baseUrl}/realtime/verify/${token}`);
        expect(getRes.status).toBe(200);
        expect(published).toHaveLength(0);

        // 2. POST redeems through workflow.RedeemLink -> ChallengeStore + flips bound session
        const postRes = await fetch(`${baseUrl}/realtime/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token }).toString(),
        });
        expect(postRes.status).toBe(200);
        expect(published).toHaveLength(1);
        expect(published[0].Payload.Method).toBe('link');
        expect(published[0].Payload.Channel).toBe('sms');
        expect(published[0].Payload.VerifiedPhoneLast4).toBe('2222');

        // 3. Replay returns uniform 410
        const replayRes = await fetch(`${baseUrl}/realtime/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token }).toString(),
        });
        expect(replayRes.status).toBe(410);
    });

    it('Major #2: enforces AuthorizeScope before touching ChallengeStore on request, submit, and status', async () => {
        authorizeScopeFn = async (scope, caller) => scope.startsWith('allowed:') && caller.ContextUser.ID === OWNER_USER_ID;
        workflow = buildWorkflow();

        const rReq = await workflow.RequestChallengeVerification(
            { ScopeKey: 'forbidden:scope', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
            makeCaller(OTHER_USER_ID),
        );
        expect(rReq.Success).toBe(false);
        expect(rReq.ErrorCode).toBe('session_not_found');
        expect(store.Challenges).toHaveLength(0);

        const rSub = await workflow.SubmitChallengeCode(
            { ScopeKey: 'forbidden:scope', Code: '123456' },
            makeCaller(OTHER_USER_ID),
        );
        expect(rSub.Success).toBe(false);
        expect(rSub.ErrorCode).toBe('session_not_found');

        const rStat = await workflow.GetChallengeStatus({ ScopeKey: 'forbidden:scope' }, makeCaller(OTHER_USER_ID));
        expect(rStat.Success).toBe(false);
        expect(rStat.ErrorCode).toBe('session_not_found');
    });

    it('Major #3: enforces built-in default SMS per-destination anti-pumping limit when QuotaBuckets is empty', async () => {
        for (let i = 1; i <= 5; i += 1) {
            const res = await workflow.RequestChallengeVerification(
                { ScopeKey: `tenantA:pumping:${i}`, Channel: 'sms', Destination: '+15559998888', Name: 'Pat', QuotaBuckets: [] },
                makeCaller(),
            );
            expect(res.Success).toBe(true);
        }
        const sixth = await workflow.RequestChallengeVerification(
            { ScopeKey: 'tenantA:pumping:6', Channel: 'sms', Destination: '+15559998888', Name: 'Pat', QuotaBuckets: [] },
            makeCaller(),
        );
        expect(sixth.Success).toBe(false);
        expect(sixth.ErrorCode).toBe('rate_limited');
        expect(sentSms).toHaveLength(5);
    });

    it('Major #3b: ignores caller-supplied DestinationHash so rotating hashes cannot bypass the default SMS bucket', async () => {
        for (let i = 1; i <= 5; i += 1) {
            const smuggled = {
                ScopeKey: `tenantA:rotating:${i}`,
                Channel: 'sms' as const,
                Destination: '+15557776666',
                Name: 'Pat',
                DestinationHash: `caller-spoofed-hash-${i}`,
                QuotaBuckets: [],
            } as RequestChallengeVerificationInput;
            const res = await workflow.RequestChallengeVerification(smuggled, makeCaller());
            expect(res.Success).toBe(true);
        }
        // All 5 sends must share ONE server-computed bucket key, so a 6th with yet another spoofed hash is rate-limited
        const sixthSmuggled = {
            ScopeKey: 'tenantA:rotating:6',
            Channel: 'sms' as const,
            Destination: '+15557776666',
            Name: 'Pat',
            DestinationHash: 'caller-spoofed-hash-6',
            QuotaBuckets: [],
        } as RequestChallengeVerificationInput;
        const sixth = await workflow.RequestChallengeVerification(sixthSmuggled, makeCaller());
        expect(sixth.Success).toBe(false);
        expect(sixth.ErrorCode).toBe('rate_limited');
        const destBuckets = [...store.QuotaHistory.keys()].filter((k) => k.startsWith('sms-dest:'));
        expect(destBuckets).toHaveLength(1);
        expect(destBuckets[0]).not.toContain('caller-spoofed-hash');
    });

    it('Major #4: catches store throws cleanly (returns persist_failed and never rolls back after send)', async () => {
        // ReserveChallenge throws
        const reserveSpy = store.ReserveChallenge.bind(store);
        store.ReserveChallenge = async () => {
            throw new Error('DB timeout for +15551234567');
        };
        const r1 = await workflow.RequestChallengeVerification(
            { ScopeKey: 's1', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
            makeCaller(),
        );
        expect(r1.Success).toBe(false);
        expect(r1.ErrorCode).toBe('persist_failed');
        expect(r1.Message).not.toContain('5551234567');
        store.ReserveChallenge = reserveSpy;

        // ConfirmChallengeDelivered throws after SMS sent -> persist_failed, NO rollback
        const confirmSpy = store.ConfirmChallengeDelivered.bind(store);
        store.ConfirmChallengeDelivered = async () => {
            throw new Error('Confirm write failed');
        };
        const r2 = await workflow.RequestChallengeVerification(
            { ScopeKey: 's2', Channel: 'sms', Destination: '+15551234567', Name: 'Pat' },
            makeCaller(),
        );
        expect(r2.Success).toBe(false);
        expect(r2.ErrorCode).toBe('persist_failed');
        expect(store.RollbackCalls).toBe(0);
        store.ConfirmChallengeDelivered = confirmSpy;

        // RedeemCodeAtomically throws
        store.RedeemCodeAtomically = async () => {
            throw new Error('Redeem deadlock');
        };
        const r3 = await workflow.SubmitChallengeCode({ ScopeKey: 's2', Code: '123456' }, makeCaller());
        expect(r3.Success).toBe(false);
        expect(r3.ErrorCode).toBe('persist_failed');

        // RedeemTokenAtomically throws
        store.RedeemTokenAtomically = async () => {
            throw new Error('Token query timeout');
        };
        const r4 = await workflow.RedeemChallengeLink(GenerateOpaqueVerificationToken(), { Kind: 'link' });
        expect(r4.Success).toBe(false);
        expect(r4.ErrorCode).toBe('persist_failed');

        // GetChallengeStatus throws
        store.GetChallengeStatus = async () => {
            throw new Error('Status query timeout');
        };
        const r5 = await workflow.GetChallengeStatus({ ScopeKey: 's2' }, makeCaller());
        expect(r5.Success).toBe(false);
        expect(r5.ErrorCode).toBe('persist_failed');
    });

    it('Major #5: updates bound session Config.identityVerification and extends maxSessionDeadlineIso so GetStatus sees verified', async () => {
        const expectedExtendedIso = new Date(nowMs + 3600_000).toISOString();

        const req = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:session-flip',
                Channel: 'sms',
                Destination: '+1 (555) 123-4567',
                Name: 'Pat',
                AgentSessionID: SESSION_ID,
            },
            makeCaller(OWNER_USER_ID),
        );
        expect(req.Success).toBe(true);
        const code = sentSms[0].Body.match(/\b(\d{6})\b/)![1];

        const redeemed = await workflow.SubmitChallengeCode(
            { ScopeKey: 'tenantA:person1:session-flip', Code: code },
            makeCaller(OWNER_USER_ID),
        );
        expect(redeemed.Success).toBe(true);
        expect(redeemed.MaxSessionDeadlineIso).toBe(expectedExtendedIso);
        expect(published[0].Payload.MaxSessionDeadlineIso).toBe(expectedExtendedIso);
        expect(audits[0].MaxSessionDeadlineIso).toBe(expectedExtendedIso);

        // Session Config must now hold Verified + extended deadline
        const parsedConfig = JSON.parse(sessionSnapshot.ConfigRaw ?? '{}') as Record<string, unknown>;
        expect(parsedConfig['maxSessionDeadlineIso']).toBe(expectedExtendedIso);

        // Built-in GetStatus must immediately see the session as verified!
        const status = await workflow.GetStatus({ AgentSessionID: SESSION_ID }, makeCaller(OWNER_USER_ID));
        expect(status.Success).toBe(true);
        expect(status.VerificationState).toBe('verified');
        expect(status.Channel).toBe('sms');
        expect(status.VerifiedPhoneLast4).toBe('4567');
    });

    it('authorizes AgentSessionID as the REQUESTING user at request time and refuses another user before sending SMS', async () => {
        const refused = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:ix1',
                Channel: 'sms',
                Destination: '+15551234567',
                Name: 'Pat',
                AgentSessionID: SESSION_ID,
            },
            makeCaller(OTHER_USER_ID),
        );
        expect(refused.Success).toBe(false);
        expect(refused.ErrorCode).toBe('session_not_found');
        expect(loadSessionUsers).toEqual([OTHER_USER_ID]);
        expect(sentSms).toHaveLength(0);
        expect(store.Challenges).toHaveLength(0);
    });

    it('preserves an existing active code when a resend fails delivery and never echoes raw phone numbers in errors', async () => {
        const first = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:ix2',
                Channel: 'sms',
                Destination: '+15558675309',
                Name: 'Pat',
            },
            makeCaller(),
        );
        expect(first.Success).toBe(true);
        const firstCode = sentSms[0].Body.match(/\b(\d{6})\b/)![1];

        smsResult = { Success: false, ErrorMessage: 'Provider rejected +15558675309 due to carrier error' };
        const second = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:ix2',
                Channel: 'sms',
                Destination: '+15558675309',
                Name: 'Pat',
            },
            makeCaller(),
        );
        expect(second.Success).toBe(false);
        expect(second.ErrorCode).toBe('sms_send_failed');
        expect(second.Message).not.toContain('5558675309');
        expect(second.Message).not.toContain('carrier');

        const redeem = await workflow.SubmitChallengeCode(
            { ScopeKey: 'tenantA:person1:ix2', Code: firstCode },
            makeCaller(),
        );
        expect(redeem.Success).toBe(true);
        expect(redeem.VerificationState).toBe('verified');
        expect(published).toHaveLength(0);
        expect(audits).toHaveLength(0);
    });

    it('enforces atomic lockout after MaxCodeAttempts and reports locked_out in GetChallengeStatus', async () => {
        await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:ix4',
                Channel: 'sms',
                Destination: '+15553334444',
                Name: 'Pat',
            },
            makeCaller(),
        );
        const r1 = await workflow.SubmitChallengeCode({ ScopeKey: 'tenantA:person1:ix4', Code: '000001' }, makeCaller());
        expect(r1.ErrorCode).toBe('invalid_code');
        expect(r1.AttemptsRemaining).toBe(2);

        const r2 = await workflow.SubmitChallengeCode({ ScopeKey: 'tenantA:person1:ix4', Code: '000002' }, makeCaller());
        expect(r2.ErrorCode).toBe('invalid_code');
        expect(r2.AttemptsRemaining).toBe(1);

        const r3 = await workflow.SubmitChallengeCode({ ScopeKey: 'tenantA:person1:ix4', Code: '000003' }, makeCaller());
        expect(r3.ErrorCode).toBe('locked_out');
        expect(r3.RetryAfterSeconds).toBe(900);

        const status = await workflow.GetChallengeStatus({ ScopeKey: 'tenantA:person1:ix4' }, makeCaller());
        expect(status.Success).toBe(false);
        expect(status.ErrorCode).toBe('locked_out');
    });
});
