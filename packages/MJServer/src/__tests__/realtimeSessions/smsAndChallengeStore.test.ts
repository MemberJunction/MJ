import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IsIdentityVerifiedEventPayload, type IdentityVerifiedEventPayload } from '@memberjunction/ai-core-plus';
import {
    BuildVerificationSms,
    BuildVerifyConfirmHtml,
    BuildVerifyErrorHtml,
    GenerateOpaqueVerificationToken,
    IsWellFormedOpaqueVerificationToken,
    ParsePhoneDestination,
    RealtimeSessionVerificationWorkflow,
    RedactProviderErrorText,
    type ChallengeStoreStatus,
    type OutboundEmail,
    type OutboundSms,
    type PrincipalCaller,
    type RedeemCodeAtomicallyInput,
    type RedeemCodeAtomicallyResult,
    type RedeemTokenAtomicallyInput,
    type RedeemTokenAtomicallyResult,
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
        for (const bad of ['', '5551234567', '+0123456789', '+12345', '+1234567890123456', '+1555\n1234567', '+1555abc4567']) {
            expect(ParsePhoneDestination(bad)).toEqual({ Ok: false });
        }
    });

    it('redacts phone numbers and email addresses from untrusted provider errors', () => {
        const raw = 'Twilio 21211: The To number +1 (555) 867-5309 for pat@example.com is not reachable\n';
        const redacted = RedactProviderErrorText(raw);
        expect(redacted).not.toContain('555');
        expect(redacted).not.toContain('867');
        expect(redacted).not.toContain('5309');
        expect(redacted).not.toContain('pat@example.com');
        expect(redacted).toContain('[redacted-phone]');
        expect(redacted).toContain('[redacted-email]');
    });

    it('builds channel-aware SMS text and verify HTML without mentioning email on SMS pages', () => {
        const sms = BuildVerificationSms({
            Code: '654321',
            LinkUrl: 'https://api.example.com/contact-center/verify/mj_rv_abc',
            TtlMinutes: 5,
            BrandName: 'Support Desk',
        });
        expect(sms).toContain('Support Desk:');
        expect(sms).toContain('654321');
        expect(sms).toContain('https://api.example.com/contact-center/verify/mj_rv_abc');
        expect(sms).toContain('5 minutes');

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
    let workflow: RealtimeSessionVerificationWorkflow;

    const sessionSnapshot: SessionSnapshot = {
        AgentSessionID: SESSION_ID,
        OwnerUserID: OWNER_USER_ID,
        ConversationExternalID: null,
        ConversationReadable: true,
        Status: 'Active',
        ConfigRaw: null,
        StartedAtMs: 1_700_000_000_000,
    };

    const settings: VerificationSettings = {
        Enabled: true,
        CodeHashKey: HMAC_SECRET,
        PolicyDefaults: { linkTtlMinutes: 10, maxCodeAttempts: 3 },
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

    beforeEach(() => {
        nowMs = 1_700_000_000_000;
        store = new InMemoryChallengeStore();
        sentSms = [];
        sentEmails = [];
        published = [];
        audits = [];
        loadSessionUsers = [];
        smsResult = { Success: true };

        const ports: VerificationPorts = {
            GetSettings: () => settings,
            Now: () => nowMs,
            LoadSession: async (id, caller) => {
                if (caller.Kind === 'principal') {
                    loadSessionUsers.push(caller.ContextUser.ID);
                }
                return id === SESSION_ID ? sessionSnapshot : null;
            },
            MutateSessionConfig: async () => ({ Persisted: false }),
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
            PublishVerified: (routing, payload) => {
                published.push({ Routing: routing, Payload: payload });
                return { Success: true };
            },
            WriteAudit: async (entry) => {
                audits.push(entry);
            },
        };
        workflow = new RealtimeSessionVerificationWorkflow(ports);
    });

    it('rejects unbounded quota buckets (WindowMs <= 0 or non-finite)', async () => {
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
        expect(store.Challenges).toHaveLength(0);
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

    it('issues SMS OTP + link, binds authorized session, redeems code once, and publishes masked VerifiedPhoneLast4 (never raw phone)', async () => {
        const req = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:ix1',
                Channel: 'sms',
                Destination: '+1 (555) 123-4567',
                Name: 'Pat',
                AgentSessionID: SESSION_ID,
                VerifyLinkPath: '/contact-center/verify',
                QuotaBuckets: [{ Key: 'tenantA:dest:hash', Limit: 5, WindowMs: 3_600_000 }],
            },
            makeCaller(OWNER_USER_ID),
        );
        expect(req.Success).toBe(true);
        expect(req.VerificationState).toBe('pending');
        expect(req.Channel).toBe('sms');
        expect(sentSms).toHaveLength(1);
        expect(sentSms[0].To).toBe('+15551234567');

        const codeMatch = sentSms[0].Body.match(/\b(\d{6})\b/);
        expect(codeMatch).not.toBeNull();
        const code = codeMatch![1];

        const redeemed = await workflow.SubmitChallengeCode(
            { ScopeKey: 'tenantA:person1:ix1', Code: code },
            makeCaller(OWNER_USER_ID),
        );
        expect(redeemed.Success).toBe(true);
        expect(redeemed.VerificationState).toBe('verified');
        expect(redeemed.Channel).toBe('sms');
        expect(redeemed.VerifiedPhoneLast4).toBe('4567');

        expect(published).toHaveLength(1);
        expect(published[0].Routing.AgentSessionID).toBe(SESSION_ID);
        expect(published[0].Payload.Channel).toBe('sms');
        expect(published[0].Payload.VerifiedPhoneLast4).toBe('4567');
        expect(JSON.stringify(published[0].Payload)).not.toContain('5551234567');
        expect(IsIdentityVerifiedEventPayload(published[0].Payload)).toBe(true);
        expect(audits).toHaveLength(1);
        expect(audits[0].PhoneLast4).toBe('4567');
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

        // Second send fails with raw phone in provider error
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

        // First code must STILL redeem cleanly!
        const redeem = await workflow.SubmitChallengeCode(
            { ScopeKey: 'tenantA:person1:ix2', Code: firstCode },
            makeCaller(),
        );
        expect(redeem.Success).toBe(true);
        expect(redeem.VerificationState).toBe('verified');
        // Session-less call: no PublishVerified or WriteAudit invoked
        expect(published).toHaveLength(0);
        expect(audits).toHaveLength(0);
    });

    it('redeems opaque 256-bit magic link once and returns uniform invalid_link on replay or malformed token', async () => {
        const req = await workflow.RequestChallengeVerification(
            {
                ScopeKey: 'tenantA:person1:ix3',
                Channel: 'sms',
                Destination: '+15551112222',
                Name: 'Pat',
                AgentSessionID: SESSION_ID,
                VerifyLinkPath: '/contact-center/verify',
            },
            makeCaller(OWNER_USER_ID),
        );
        expect(req.Success).toBe(true);
        const tokenMatch = sentSms[0].Body.match(/\/contact-center\/verify\/(mj_rv_[0-9a-f]{64})/);
        expect(tokenMatch).not.toBeNull();
        const token = tokenMatch![1];

        const ok = await workflow.RedeemChallengeLink(token, { Kind: 'link', ClientIp: '198.51.100.5' });
        expect(ok.Success).toBe(true);
        expect(ok.VerifiedPhoneLast4).toBe('2222');
        expect(published).toHaveLength(1);
        expect(published[0].Payload.Method).toBe('link');

        // Replay must fail uniformly
        const replay = await workflow.RedeemChallengeLink(token, { Kind: 'link', ClientIp: '198.51.100.5' });
        expect(replay.Success).toBe(false);
        expect(replay.ErrorCode).toBe('invalid_link');

        // Malformed token must fail identically
        const bad = await workflow.RedeemChallengeLink('bad', { Kind: 'link' });
        expect(bad).toEqual(replay);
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

        const status = await workflow.GetChallengeStatus({ ScopeKey: 'tenantA:person1:ix4' });
        expect(status.Success).toBe(false);
        expect(status.ErrorCode).toBe('locked_out');
    });
});
