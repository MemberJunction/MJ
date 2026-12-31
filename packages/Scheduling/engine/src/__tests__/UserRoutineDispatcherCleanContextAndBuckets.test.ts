import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ConversationEngine, type MJUserRoutineEntity } from '@memberjunction/core-entities';
import { AgentRunner } from '@memberjunction/ai-agents';
import { UserRoutineDispatcherDriver } from '../drivers/UserRoutineDispatcherDriver';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '22222222-2222-4222-8222-222222222222';
const CONV_ID = '44444444-4444-4444-8444-444444444444';

describe('Slice 1C UserRoutineDispatcherDriver: Wake Bucket Split, CleanContext Home Thread Skip & Pause/Deactivation Halt', () => {
    it('Gate 7: mixed owner + external wakes or different matchedRuleSignatureHash produce distinct bucket keys and never coalesce', () => {
        const driver = new UserRoutineDispatcherDriver() as unknown as {
            buildRoutineWakeBucketKey: (r: MJUserRoutineEntity) => string | null;
        };

        const ownerWake = {
            ID: 'r-owner',
            RoutineType: 'AgentWake',
            UserID: USER_ID,
            TargetID: AGENT_ID,
            WakeConfigurationObject: {
                workstreamKey: 'inbound-utility-mailbox',
                resumeState: { senderTrustLevel: 'verified_owner', matchedRuleSignatureHash: 'sig-owner' },
            },
        } as unknown as MJUserRoutineEntity;

        const externalWake = {
            ID: 'r-ext',
            RoutineType: 'AgentWake',
            UserID: USER_ID,
            TargetID: AGENT_ID,
            WakeConfigurationObject: {
                workstreamKey: 'inbound-utility-mailbox',
                resumeState: { senderTrustLevel: 'untrusted_external', matchedRuleSignatureHash: 'sig-ext' },
            },
        } as unknown as MJUserRoutineEntity;

        const ownerDiffRuleWake = {
            ID: 'r-owner-quoted',
            RoutineType: 'AgentWake',
            UserID: USER_ID,
            TargetID: AGENT_ID,
            WakeConfigurationObject: {
                workstreamKey: 'inbound-utility-mailbox',
                resumeState: { senderTrustLevel: 'verified_owner', matchedRuleSignatureHash: 'sig-owner-tainted' },
            },
        } as unknown as MJUserRoutineEntity;

        const keyOwner = driver.buildRoutineWakeBucketKey(ownerWake);
        const keyExt = driver.buildRoutineWakeBucketKey(externalWake);
        const keyOwnerDiff = driver.buildRoutineWakeBucketKey(ownerDiffRuleWake);

        expect(keyOwner).not.toBeNull();
        expect(keyExt).not.toBeNull();
        expect(keyOwner).not.toBe(keyExt);
        expect(keyOwner).not.toBe(keyOwnerDiff);
    });

    it('Gate 6 & Gate 9: CleanContext skips Home Thread history completely, and paused/deactivated owner halts with zero AgentRunner calls', async () => {
        const driver = new UserRoutineDispatcherDriver();
        const coreMod = await import('@memberjunction/core');
        const origProvider = coreMod.Metadata.Provider;

        const loadWindowSpy = vi
            .spyOn(ConversationEngine, 'LoadWindowRowsFromLatestBoundaryFresh')
            .mockResolvedValue([{ Role: 'user', Message: 'SECRET HOME THREAD HISTORY' }] as never);
        const runInConvSpy = vi
            .spyOn(AgentRunner.prototype, 'RunAgentInConversation')
            .mockResolvedValue({
                agentResult: { success: true, payload: {}, agentRun: { ID: 'run-1', Message: 'ok' } },
            } as never);
        const ensureConvSpy = vi.spyOn(driver, 'EnsureRoutineConversation').mockResolvedValue(CONV_ID);
        const resolveAgentSpy = vi
            .spyOn(driver as unknown as { resolveRoutineTargetAgentId: () => Promise<string> }, 'resolveRoutineTargetAgentId')
            .mockResolvedValue(AGENT_ID);

        const activeOwner = { ID: USER_ID, Name: 'Alex', Email: 'alex@example.org', IsActive: true, UserRoles: [] } as unknown as UserInfo;
        const deactivatedOwner = { ID: USER_ID, Name: 'Alex', Email: 'alex@example.org', IsActive: false, UserRoles: [] } as unknown as UserInfo;

        coreMod.Metadata.Provider = {
            ProviderType: 'Database',
            CurrentUser: activeOwner,
            Entities: [],
            EntityByName: () => ({ ID: 'ent-routines' }),
            GetEntityObject: vi.fn(async () => ({
                ID: AGENT_ID,
                Name: 'Pepper',
                Status: 'Active',
                Load: vi.fn(async () => true),
            })),
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        } as unknown as IMetadataProvider;

        try {
            // 1. CleanContext untrusted wake -> ZERO Home Thread history loaded!
            const untrustedRoutine = {
                ID: 'r-clean',
                Name: 'External Email Wake',
                RoutineType: 'AgentWake',
                ScheduleMode: 'OneShot',
                TargetType: 'Agent',
                TargetID: AGENT_ID,
                UserID: USER_ID,
                WakeConfigurationObject: {
                    workstreamKey: 'inbound-utility-mailbox',
                    resumeState: { senderTrustLevel: 'untrusted_external' },
                },
            } as unknown as MJUserRoutineEntity;

            await (driver as unknown as { executeAgentTarget: (r: MJUserRoutineEntity, u: UserInfo) => Promise<unknown> })
                .executeAgentTarget(untrustedRoutine, activeOwner);

            expect(loadWindowSpy).not.toHaveBeenCalled();
            expect(runInConvSpy).toHaveBeenCalledTimes(1);
            const passedParams = runInConvSpy.mock.calls[0][0] as {
                conversationMessages: Array<{ content: string }>;
                CapabilityEnvelope?: { IsolationMode: string };
            };
            expect(passedParams.conversationMessages).toHaveLength(1);
            expect(passedParams.CapabilityEnvelope?.IsolationMode).toBe('CleanContext');

            // 2. Paused policy -> ZERO AgentRunner calls!
            runInConvSpy.mockClear();
            const pausedRoutine = {
                ...untrustedRoutine,
                WakeConfigurationObject: {
                    workstreamKey: 'inbound-utility-mailbox',
                    resumeState: { agentUserPolicyStatus: 'Paused' },
                },
            } as unknown as MJUserRoutineEntity;
            const pausedRes = (await (
                driver as unknown as { executeAgentTarget: (r: MJUserRoutineEntity, u: UserInfo) => Promise<{ AgentRunID: string | null }> }
            ).executeAgentTarget(pausedRoutine, activeOwner));
            expect(pausedRes.AgentRunID).toBeNull();
            expect(runInConvSpy).not.toHaveBeenCalled();

            // 3. Deactivated owner user -> ZERO AgentRunner calls!
            const deactivatedRes = (await (
                driver as unknown as { executeAgentTarget: (r: MJUserRoutineEntity, u: UserInfo) => Promise<{ AgentRunID: string | null }> }
            ).executeAgentTarget(untrustedRoutine, deactivatedOwner));
            expect(deactivatedRes.AgentRunID).toBeNull();
            expect(runInConvSpy).not.toHaveBeenCalled();
        } finally {
            loadWindowSpy.mockRestore();
            runInConvSpy.mockRestore();
            ensureConvSpy.mockRestore();
            resolveAgentSpy.mockRestore();
            coreMod.Metadata.Provider = origProvider;
        }
    });
});

describe('H8: serialized JSON string capabilityEnvelope wake bucketing parity', () => {
    it('extracts MatchedRuleSignatureHash identically for JSON-string and object capabilityEnvelope and splits distinct serialized envelopes', () => {
        const driver = new UserRoutineDispatcherDriver() as unknown as {
            buildRoutineWakeBucketKey(r: unknown): string | null;
        };
        const env1 = {
            Version: 1,
            AllowedActionIDs: [],
            AllowedSubAgentIDs: [],
            AllowedSkillIDs: [],
            RequiresApproval: true,
            AllowExternalSend: false,
            IsRunTainted: true,
            IsolationMode: 'CleanContext',
            MatchedRuleIDs: [],
            MatchedRuleSignatureHash: 'sig-alpha-111',
        };
        const env2 = { ...env1, MatchedRuleSignatureHash: 'sig-beta-222' };
        const makeRoutine = (id: string, env: unknown) => ({
            ID: id,
            RoutineType: 'AgentWake',
            UserID: '11111111-1111-4111-8111-111111111111',
            TargetID: '22222222-2222-4222-8222-222222222222',
            WakeConfigurationObject: {
                resumeState: {
                    applicationID: 'app-inbox',
                    senderTrustLevel: 'UntrustedExternal',
                    capabilityEnvelope: env,
                },
            },
        });

        const keyObj = driver.buildRoutineWakeBucketKey(makeRoutine('r1', env1));
        const keyStr = driver.buildRoutineWakeBucketKey(makeRoutine('r2', JSON.stringify(env1)));
        const keyStr2 = driver.buildRoutineWakeBucketKey(makeRoutine('r3', JSON.stringify(env2)));

        expect(keyObj).toBe(keyStr);
        expect(keyStr).toContain('::sig:sig-alpha-111');
        expect(keyStr2).toContain('::sig:sig-beta-222');
        expect(keyStr).not.toBe(keyStr2);
    });
});
