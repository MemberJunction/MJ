import { describe, it, expect } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    SmsChallengeConfirmService,
    ParseSmsChallengeReply,
    VerifyApprovedSmsChallengeBinding,
    DEFAULT_SMS_CHALLENGE_TTL_MS,
} from '../SmsChallengeConfirmService.js';

interface StoredReq {
    ID: string;
    AgentID: string;
    RequestForUserID: string;
    Status: string;
    Priority: number;
    ExpiresAt: Date | null;
    Request: string;
    ResponseData: string;
    Response: string | null;
    ResponseByUserID: string | null;
    RespondedAt: Date | null;
    Comments: string | null;
    OriginatingAgentRunID: string | null;
    NewRecord: () => void;
    Save: () => Promise<boolean>;
    LatestResult?: { CompleteMessage?: string };
}

function createFakeSqlProvider(options?: {
    platformKey?: 'sqlserver' | 'postgresql';
    failExecuteSql?: boolean;
    omitExecuteSql?: boolean;
}) {
    const store: StoredReq[] = [];
    let counter = 0;

    const baseProvider = {
        PlatformKey: options?.platformKey ?? 'sqlserver',
        MJCoreSchemaName: '__mj',
        async GetEntityObject() {
            const rec: StoredReq = {
                ID: `00000000-0000-4000-8000-00000000000${++counter}`,
                AgentID: '',
                RequestForUserID: '',
                Status: 'Requested',
                Priority: 100,
                ExpiresAt: null,
                Request: '',
                ResponseData: '',
                Response: null,
                ResponseByUserID: null,
                RespondedAt: null,
                Comments: null,
                OriginatingAgentRunID: null,
                NewRecord() { /* no-op */ },
                async Save() {
                    const idx = store.findIndex((s) => s.ID === rec.ID);
                    if (idx >= 0) store[idx] = rec;
                    else store.push(rec);
                    return true;
                },
            };
            return rec;
        },
        async RunView(params: { ExtraFilter?: string }) {
            const filter = params.ExtraFilter ?? '';
            const idMatch = filter.match(/\bID='([^']+)'/);
            const matching = store.filter((r) => {
                if (idMatch && r.ID !== idMatch[1]) return false;
                if (filter.includes("Status='Requested'") && r.Status !== 'Requested') return false;
                if (filter.includes('RequestForUserID=') && !filter.includes(r.RequestForUserID)) return false;
                return true;
            });
            // Newest first (matches __mj_CreatedAt DESC)
            return { Success: true, Results: [...matching].reverse().map((r) => ({ ...r })) };
        },
        ...(options?.omitExecuteSql
            ? {}
            : {
                  async ExecuteSQL(
                      sql: string,
                      parameters: Array<string | null>,
                      execOptions?: { description?: string }
                  ) {
                      if (options?.failExecuteSql) {
                          throw new Error('Simulated DB persistence failure');
                      }
                      if (baseProvider.PlatformKey === 'postgresql') {
                          for (let i = 1; i <= parameters.length; i++) {
                              const token = '$' + String(i);
                              if (!sql.includes(token)) {
                                  throw new Error(`PostgreSQL unused parameter placeholder ${token}`);
                              }
                          }
                      }
                      const isApproval = execOptions?.description === 'SmsChallengeConfirmService.transition.Approved';
                      if (isApproval) {
                          const hasExplicitNow = parameters.length === 7;
                          const [reqId, userId, newResponseData, responseText] = parameters;
                          const nowIso = hasExplicitNow ? parameters[4] : new Date().toISOString();
                          const comments = hasExplicitNow ? parameters[5] : parameters[4];
                          const expectedResponseData = hasExplicitNow ? parameters[6] : parameters[5];
                          const row = store.find((r) => r.ID === reqId);
                          if (!row || row.RequestForUserID !== userId || row.Status !== 'Requested' || row.ResponseData !== expectedResponseData) {
                              return [];
                          }
                          if (!row.ExpiresAt || row.ExpiresAt.getTime() <= Date.parse(nowIso ?? '')) {
                              return [];
                          }
                          row.Status = 'Approved';
                          row.ResponseData = newResponseData ?? row.ResponseData;
                          row.Response = responseText ?? null;
                          row.ResponseByUserID = userId ?? null;
                          row.RespondedAt = nowIso ? new Date(nowIso) : new Date();
                          row.Comments = comments ?? row.Comments;
                          return [{ ID: row.ID }];
                      }
                      const [reqId, userId, newStatus, newResponseData, expectedResponseData] = parameters;
                      const row = store.find((r) => r.ID === reqId);
                      if (!row || row.RequestForUserID !== userId || row.Status !== 'Requested' || row.ResponseData !== expectedResponseData) {
                          return [];
                      }
                      row.Status = newStatus ?? row.Status;
                      row.ResponseData = newResponseData ?? row.ResponseData;
                      return [{ ID: row.ID }];
                  },
              }),
    };

    return { provider: baseProvider as unknown as IMetadataProvider, store };
}

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const CTX_USER = { ID: USER_ID } as unknown as UserInfo;

describe('SmsChallengeConfirmService', () => {
    it('parses bare yes vs yes <word>', () => {
        expect(ParseSmsChallengeReply('yes')).toEqual({ IsConfirmationAttempt: true, Word: null });
        expect(ParseSmsChallengeReply('YES!')).toEqual({ IsConfirmationAttempt: true, Word: null });
        expect(ParseSmsChallengeReply('yes maple')).toEqual({ IsConfirmationAttempt: true, Word: 'maple' });
        expect(ParseSmsChallengeReply('check my calendar')).toEqual({ IsConfirmationAttempt: false, Word: null });
    });

    it('rejects TTL > 10 minutes and fails closed on exact expiry or missing/malformed expiry', async () => {
        const { provider, store } = createFakeSqlProvider({ platformKey: 'postgresql' });
        const overTtl = await SmsChallengeConfirmService.Instance.CreateChallenge(
            {
                AgentID: AGENT_ID,
                UserID: USER_ID,
                PhoneNumber: '+15551234567',
                PromptText: 'Move meeting',
                BoundActionName: 'Reschedule Meeting',
                BoundActionParams: { eventId: 'evt-1' },
                TTLMs: DEFAULT_SMS_CHALLENGE_TTL_MS + 1,
            },
            provider,
            CTX_USER
        );
        expect(overTtl.Success).toBe(false);

        const created = await SmsChallengeConfirmService.Instance.CreateChallenge(
            {
                AgentID: AGENT_ID,
                UserID: USER_ID,
                PhoneNumber: '+15551234567',
                PromptText: 'Move meeting',
                BoundActionName: 'Reschedule Meeting',
                BoundActionParams: { eventId: 'evt-1' },
                ChallengeWordOverride: 'maple',
            },
            provider,
            CTX_USER
        );
        expect(created.Success).toBe(true);

        const exactRes = await SmsChallengeConfirmService.Instance.VerifyAndClaimReply(
            {
                UserID: USER_ID,
                FromPhone: '+15551234567',
                MessageBody: 'yes maple',
                Now: created.ExpiresAt!,
            },
            provider,
            CTX_USER
        );
        expect(exactRes.Success).toBe(false);
        expect(exactRes.Outcome).toBe('EXPIRED');

        const created2 = await SmsChallengeConfirmService.Instance.CreateChallenge(
            {
                AgentID: AGENT_ID,
                UserID: USER_ID,
                PhoneNumber: '+15551234567',
                PromptText: 'Move meeting 2',
                BoundActionName: 'Reschedule Meeting',
                BoundActionParams: { eventId: 'evt-2' },
                ChallengeWordOverride: 'cedar',
            },
            provider,
            CTX_USER
        );
        expect(created2.Success).toBe(true);
        store[1].ExpiresAt = null;
        const missingExpRes = await SmsChallengeConfirmService.Instance.VerifyAndClaimReply(
            {
                UserID: USER_ID,
                FromPhone: '+15551234567',
                MessageBody: 'yes cedar',
            },
            provider,
            CTX_USER
        );
        expect(missingExpRes.Success).toBe(false);
        expect(missingExpRes.Outcome).toBe('EXPIRED');
    });

    it('atomic CAS ensures two separate concurrent workers cannot both approve and bound params verify', async () => {
        const { provider, store } = createFakeSqlProvider({ platformKey: 'postgresql' });
        const boundParams = { eventId: 'evt-race', newTime: '16:00' };
        const created = await SmsChallengeConfirmService.Instance.CreateChallenge(
            {
                AgentID: AGENT_ID,
                UserID: USER_ID,
                PhoneNumber: '+15551234567',
                PromptText: 'Move 2pm meeting to 4pm',
                BoundActionName: 'Reschedule Meeting',
                BoundActionParams: boundParams,
                ChallengeWordOverride: 'river',
            },
            provider,
            CTX_USER
        );
        expect(created.Success).toBe(true);

        const workerA = new SmsChallengeConfirmService();
        const workerB = new SmsChallengeConfirmService();
        const [resA, resB] = await Promise.all([
            workerA.VerifyAndClaimReply(
                { UserID: USER_ID, FromPhone: '+15551234567', MessageBody: 'yes river', ProviderMessageID: 'SM-A' },
                provider,
                CTX_USER
            ),
            workerB.VerifyAndClaimReply(
                { UserID: USER_ID, FromPhone: '+15551234567', MessageBody: 'yes river', ProviderMessageID: 'SM-B' },
                provider,
                CTX_USER
            ),
        ]);

        expect([resA, resB].filter((r) => r.Outcome === 'APPROVED')).toHaveLength(1);
        expect(store[0].Status).toBe('Approved');
        expect(VerifyApprovedSmsChallengeBinding(store[0].ResponseData, 'Reschedule Meeting', boundParams)).toBe(true);
        expect(VerifyApprovedSmsChallengeBinding(store[0].ResponseData, 'Reschedule Meeting', { eventId: 'tampered' })).toBe(false);
    });

    it('pins retries to the initially selected request (never mutating older pending requests) and invalidates after 3 wrong guesses', async () => {
        const { provider, store } = createFakeSqlProvider({ platformKey: 'postgresql' });
        await SmsChallengeConfirmService.Instance.CreateChallenge(
            {
                AgentID: AGENT_ID,
                UserID: USER_ID,
                PhoneNumber: '+15551234567',
                PromptText: 'Older request',
                BoundActionName: 'Reschedule Meeting',
                BoundActionParams: { eventId: 'evt-old' },
                ChallengeWordOverride: 'birch',
            },
            provider,
            CTX_USER
        );
        await SmsChallengeConfirmService.Instance.CreateChallenge(
            {
                AgentID: AGENT_ID,
                UserID: USER_ID,
                PhoneNumber: '+15551234567',
                PromptText: 'Newest request',
                BoundActionName: 'Reschedule Meeting',
                BoundActionParams: { eventId: 'evt-new' },
                ChallengeWordOverride: 'amber',
            },
            provider,
            CTX_USER
        );

        const bareYes = await SmsChallengeConfirmService.Instance.TryHandleInboundSmsReply(
            { FromPhone: '+15551234567', MessageBody: 'yes' },
            provider,
            CTX_USER
        );
        expect(bareYes?.Outcome).toBe('MISSING_WORD');

        await SmsChallengeConfirmService.Instance.VerifyAndClaimReply(
            { UserID: USER_ID, FromPhone: '+15551234567', MessageBody: 'yes wrong1' },
            provider,
            CTX_USER
        );
        await SmsChallengeConfirmService.Instance.VerifyAndClaimReply(
            { UserID: USER_ID, FromPhone: '+15551234567', MessageBody: 'yes wrong2' },
            provider,
            CTX_USER
        );

        // Two concurrent 3rd wrong guesses on newest request MUST NOT spill onto older request
        const [c1, c2] = await Promise.all([
            new SmsChallengeConfirmService().VerifyAndClaimReply(
                { UserID: USER_ID, FromPhone: '+15551234567', MessageBody: 'yes wrong3a' },
                provider,
                CTX_USER
            ),
            new SmsChallengeConfirmService().VerifyAndClaimReply(
                { UserID: USER_ID, FromPhone: '+15551234567', MessageBody: 'yes wrong3b' },
                provider,
                CTX_USER
            ),
        ]);
        expect([c1.Outcome, c2.Outcome]).toContain('INVALIDATED_MAX_ATTEMPTS');
        expect(store[1].Status).toBe('Canceled');
        // Older request MUST still have AttemptCount = 0
        expect(JSON.parse(store[0].ResponseData).AttemptCount).toBe(0);
    });

    it('refuses non-atomic verification when provider lacks ExecuteSQL', async () => {
        const { provider } = createFakeSqlProvider({ omitExecuteSql: true });
        const res = await SmsChallengeConfirmService.Instance.VerifyAndClaimReply(
            { UserID: USER_ID, FromPhone: '+15551234567', MessageBody: 'yes maple' },
            provider,
            CTX_USER
        );
        expect(res.Success).toBe(false);
        expect(res.Outcome).toBe('PERSISTENCE_ERROR');
    });

    it('preserves Comments binding metadata across WRONG_WORD followed by APPROVED', async () => {
        const { provider, store } = createFakeSqlProvider({ platformKey: 'postgresql' });
        const bindingJson = JSON.stringify({ communicationLogID: 'log-1', recipientNormalized: '+15551234567', bodySha256: 'abc123' });
        const created = await SmsChallengeConfirmService.Instance.CreateChallenge(
            {
                AgentID: AGENT_ID,
                UserID: USER_ID,
                PhoneNumber: '+15551234567',
                PromptText: 'Confirm SMS',
                BoundActionName: 'Reply To Inbound Message',
                BoundActionParams: { communicationLogID: 'log-1', recipientNormalized: '+15551234567', bodySha256: 'abc123' },
                Comments: bindingJson,
                ChallengeWordOverride: 'cedar',
            },
            provider,
            CTX_USER
        );
        expect(created.Success).toBe(true);

        const wrong = await SmsChallengeConfirmService.Instance.VerifyAndClaimReply(
            { UserID: USER_ID, FromPhone: '+15551234567', MessageBody: 'yes wrong' },
            provider,
            CTX_USER
        );
        expect(wrong.Outcome).toBe('WRONG_WORD');
        expect(store[0].Comments).toBe(bindingJson);

        const ok = await SmsChallengeConfirmService.Instance.VerifyAndClaimReply(
            { UserID: USER_ID, FromPhone: '+15551234567', MessageBody: 'yes cedar' },
            provider,
            CTX_USER
        );
        expect(ok.Outcome).toBe('APPROVED');
        expect(store[0].Comments).toBe(bindingJson);
    });
});
