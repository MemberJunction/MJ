import { describe, expect, it, vi } from 'vitest';
import type { BaseEntity, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentUserPolicyCommunicationChannelEntity, MJCommunicationEndpointPrincipalEntity } from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import {
    CompleteEndpointVerificationChallenge,
    HashEndpointVerificationCode,
    IssueEndpointVerificationChallenge,
    MJCommunicationEndpointPrincipalEntityServer,
    RunWithTrustedEndpointVerification,
} from '../custom/MJCommunicationEndpointPrincipalEntityServer.server';
import { MJAIAgentUserPolicyCommunicationChannelEntityServer } from '../custom/MJAIAgentUserPolicyCommunicationChannelEntityServer.server';

const PRINCIPAL_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';
const POLICY_ID = '44444444-4444-4444-8444-444444444444';
const AGENT_ID = '55555555-5555-4555-8555-555555555555';

function makeUser(id = USER_ID, type = 'User'): UserInfo {
    return { ID: id, Name: 'Alice', Email: 'alice@example.com', Type: type, UserRoles: [] } as unknown as UserInfo;
}

describe('MJCommunicationEndpointPrincipalEntityServer & MJAIAgentUserPolicyCommunicationChannelEntityServer', () => {
    it('blocks non-system forgery of IsVerified / VerifiedAt / VerificationMethod on create and update, while allowing trusted OTP verification', async () => {
        const user = makeUser();
        const provider = { ProviderType: 'Network', CurrentUser: user } as Partial<IMetadataProvider> as IMetadataProvider;

        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJCommunicationEndpointPrincipalEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);

        try {
            const buildPrincipal = (opts?: {
                isSaved?: boolean;
                isVerified?: boolean;
                verifiedAt?: Date | null;
                method?: MJCommunicationEndpointPrincipalEntity['VerificationMethod'];
                dirtyFields?: Set<string>;
            }) => {
                const state = {
                    ID: PRINCIPAL_ID,
                    IsSaved: opts?.isSaved ?? false,
                    IsVerified: opts?.isVerified ?? false,
                    VerifiedAt: opts?.verifiedAt ?? null,
                    VerificationMethod: opts?.method ?? null,
                    VerificationCodeHash: null as string | null,
                    VerificationCodeExpiresAt: null as Date | null,
                    DirtyFields: opts?.dirtyFields ?? new Set<string>(),
                };
                const results: Array<{ Message: string }> = [];
                const inst = Object.create(
                    MJCommunicationEndpointPrincipalEntityServer.prototype
                ) as MJCommunicationEndpointPrincipalEntityServer;
                Object.defineProperties(inst, {
                    ID: { get: () => state.ID },
                    IsSaved: { get: () => state.IsSaved },
                    IsVerified: { get: () => state.IsVerified, set: (v: boolean) => { state.IsVerified = v; state.DirtyFields.add('IsVerified'); } },
                    VerifiedAt: { get: () => state.VerifiedAt, set: (v: Date | null) => { state.VerifiedAt = v; state.DirtyFields.add('VerifiedAt'); } },
                    VerificationMethod: {
                        get: () => state.VerificationMethod,
                        set: (v: MJCommunicationEndpointPrincipalEntity['VerificationMethod']) => {
                            state.VerificationMethod = v;
                            state.DirtyFields.add('VerificationMethod');
                        },
                    },
                    VerificationCodeHash: {
                        get: () => state.VerificationCodeHash,
                        set: (v: string | null) => {
                            state.VerificationCodeHash = v;
                            state.DirtyFields.add('VerificationCodeHash');
                        },
                    },
                    VerificationCodeExpiresAt: {
                        get: () => state.VerificationCodeExpiresAt,
                        set: (v: Date | null) => {
                            state.VerificationCodeExpiresAt = v;
                            state.DirtyFields.add('VerificationCodeExpiresAt');
                        },
                    },
                    ProviderToUse: { get: () => provider },
                    ContextCurrentUser: { get: () => user },
                    GetFieldByName: {
                        value: (name: string) =>
                            state.DirtyFields.has(name) ? { Name: name, Dirty: true } : null,
                    },
                    RegisterResultHistoryEntry: { value: (e: { Message: string }) => results.push(e) },
                });
                return { entity: inst, state, results };
            };

            // 1. Direct client forging IsVerified=true on create is refused
            const forgedCreate = buildPrincipal({ isSaved: false, isVerified: true });
            expect(await forgedCreate.entity.Save()).toBe(false);
            expect(forgedCreate.results[0]?.Message).toMatch(/IsVerified/);

            // 2. Direct client forging VerificationMethod on update is refused
            const forgedUpdate = buildPrincipal({
                isSaved: true,
                dirtyFields: new Set(['VerificationMethod']),
            });
            expect(await forgedUpdate.entity.Save()).toBe(false);
            expect(forgedUpdate.results[0]?.Message).toMatch(/VerificationMethod/);

            // 3. Trusted OTP challenge issue + complete succeeds; wrong code is refused; bystander entity is refused
            const legit = buildPrincipal({ isSaved: true });
            const issued = await IssueEndpointVerificationChallenge(legit.entity);
            expect(issued.Saved).toBe(true);
            expect(issued.Code).toMatch(/^\d{6}$/);
            expect(legit.state.VerificationCodeHash).toBeTruthy();

            const wrong = await CompleteEndpointVerificationChallenge(legit.entity, '000000', 'SMS Code');
            expect(wrong.Verified).toBe(false);
            expect(legit.state.IsVerified).toBe(false);

            const ok = await CompleteEndpointVerificationChallenge(legit.entity, issued.Code, 'SMS Code');
            expect(ok.Verified).toBe(true);
            expect(legit.state.IsVerified).toBe(true);
            expect(legit.state.VerificationMethod).toBe('SMS Code');
            expect(legit.state.VerificationCodeHash).toBeNull();

            // Bystander entity inside another entity's trusted scope cannot forge IsVerified
            const bystander = buildPrincipal({ isSaved: false, isVerified: true });
            const bystanderSaved = await RunWithTrustedEndpointVerification(legit.entity, () =>
                bystander.entity.Save()
            );
            expect(bystanderSaved).toBe(false);

            // Brute-force attempt limit invalidates challenge after 5 failed attempts so attempt 6 with the real code fails
            const lockoutTarget = buildPrincipal({ isSaved: true });
            const lockoutIssued = await IssueEndpointVerificationChallenge(lockoutTarget.entity);
            expect(lockoutIssued.Saved).toBe(true);
            const saveCallsBefore = superSaveSpy.mock.calls.length;
            for (let attempt = 1; attempt <= 5; attempt++) {
                const wrongCode = lockoutIssued.Code === '000000' ? '111111' : '000000';
                const failRes = await CompleteEndpointVerificationChallenge(
                    lockoutTarget.entity,
                    wrongCode,
                    'SMS Code'
                );
                expect(failRes.Verified).toBe(false);
                if (attempt === 5) {
                    expect(failRes.Code).toBe('CHALLENGE_LOCKED_OUT');
                    expect(failRes.LockedOut).toBe(true);
                }
            }
            // Every verification persistence call enforces optimistic concurrency on VerificationCodeHash
            const lastSaveOpts = superSaveSpy.mock.calls[superSaveSpy.mock.calls.length - 1]?.[0];
            expect(superSaveSpy.mock.calls.length).toBe(saveCallsBefore + 5);
            expect(lastSaveOpts?.ConcurrencyCheck).toBe('enforce');
            expect(lastSaveOpts?.ConcurrencyBaseline?.['VerificationCodeHash']).toMatch(/^v2:4:/);

            expect(lockoutTarget.state.VerificationCodeHash).toBeNull();
            expect(lockoutTarget.state.VerificationCodeExpiresAt).toBeNull();
            const sixthWithCorrectCode = await CompleteEndpointVerificationChallenge(
                lockoutTarget.entity,
                lockoutIssued.Code,
                'SMS Code'
            );
            expect(sixthWithCorrectCode.Verified).toBe(false);
            expect(lockoutTarget.state.IsVerified).toBe(false);

            // If lockout Save() fails, returns PERSIST_FAILED rather than falsely claiming CHALLENGE_LOCKED_OUT
            const persistFailTarget = buildPrincipal({ isSaved: true });
            const pfIssued = await IssueEndpointVerificationChallenge(persistFailTarget.entity);
            expect(pfIssued.Saved).toBe(true);
            for (let attempt = 1; attempt <= 4; attempt++) {
                const wrongCode = pfIssued.Code === '000000' ? '111111' : '000000';
                await CompleteEndpointVerificationChallenge(persistFailTarget.entity, wrongCode, 'SMS Code');
            }
            superSaveSpy.mockResolvedValueOnce(false);
            const failedLockoutRes = await CompleteEndpointVerificationChallenge(
                persistFailTarget.entity,
                pfIssued.Code === '000000' ? '111111' : '000000',
                'SMS Code'
            );
            expect(failedLockoutRes.Verified).toBe(false);
            expect(failedLockoutRes.Code).toBe('PERSIST_FAILED');
            expect(failedLockoutRes.LockedOut).toBe(false);

            // P1c: keyed HMAC-SHA256 verification code hashing depends on server secret
            const hashSecretA = HashEndpointVerificationCode(PRINCIPAL_ID, '654321', 'server-secret-A');
            const hashSecretB = HashEndpointVerificationCode(PRINCIPAL_ID, '654321', 'server-secret-B');
            expect(hashSecretA).not.toBe(hashSecretB);
            expect(hashSecretA).toMatch(/^[0-9a-f]{64}$/);

            const keyedPrincipal = buildPrincipal({ isSaved: true });
            const origSecret = process.env.MJ_COMMS_VERIFICATION_SECRET;
            try {
                process.env.MJ_COMMS_VERIFICATION_SECRET = 'server-secret-A';
                const keyedIssued = await IssueEndpointVerificationChallenge(keyedPrincipal.entity);
                expect(keyedIssued.Saved).toBe(true);

                // Wrong server secret must refuse verification
                process.env.MJ_COMMS_VERIFICATION_SECRET = 'server-secret-B';
                const wrongSecretRes = await CompleteEndpointVerificationChallenge(
                    keyedPrincipal.entity,
                    keyedIssued.Code,
                    'SMS Code'
                );
                expect(wrongSecretRes.Verified).toBe(false);
                expect(wrongSecretRes.Code).toBe('INVALID_CODE');
                expect(keyedPrincipal.state.IsVerified).toBe(false);

                // Matching server secret succeeds
                process.env.MJ_COMMS_VERIFICATION_SECRET = 'server-secret-A';
                const rightSecretRes = await CompleteEndpointVerificationChallenge(
                    keyedPrincipal.entity,
                    keyedIssued.Code,
                    'SMS Code'
                );
                expect(rightSecretRes.Verified).toBe(true);
                expect(keyedPrincipal.state.IsVerified).toBe(true);
            } finally {
                if (origSecret === undefined) {
                    delete process.env.MJ_COMMS_VERIFICATION_SECRET;
                } else {
                    process.env.MJ_COMMS_VERIFICATION_SECRET = origSecret;
                }
            }
        } finally {
            superSaveSpy.mockRestore();
        }
    });

    it('blocks executing-agent channel Mode widening and cross-user channel policy edits', async () => {
        const user = makeUser(USER_ID);
        let parentPolicyOwner = USER_ID;
        const provider = {
            ProviderType: 'Network',
            CurrentUser: user,
            GetEntityObject: vi.fn(async () => ({
                UserID: parentPolicyOwner,
                Load: vi.fn(async () => true),
            })),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const superSaveSpy = vi
            .spyOn(
                Object.getPrototypeOf(MJAIAgentUserPolicyCommunicationChannelEntityServer.prototype) as BaseEntity,
                'Save'
            )
            .mockResolvedValue(true);

        try {
            const buildChannel = (opts: {
                isSaved: boolean;
                oldMode?: MJAIAgentUserPolicyCommunicationChannelEntity['Mode'];
                mode: MJAIAgentUserPolicyCommunicationChannelEntity['Mode'];
            }) => {
                const results: Array<{ Message: string }> = [];
                const inst = Object.create(
                    MJAIAgentUserPolicyCommunicationChannelEntityServer.prototype
                ) as MJAIAgentUserPolicyCommunicationChannelEntityServer;
                Object.defineProperties(inst, {
                    IsSaved: { get: () => opts.isSaved },
                    AgentUserPolicyID: { get: () => POLICY_ID },
                    Mode: { get: () => opts.mode },
                    ProviderToUse: { get: () => provider },
                    ContextCurrentUser: { get: () => user },
                    GetFieldByName: {
                        value: (name: string) =>
                            name === 'Mode' ? { Name: 'Mode', OldValue: opts.oldMode ?? 'Disabled', Dirty: true } : null,
                    },
                    RegisterResultHistoryEntry: { value: (e: { Message: string }) => results.push(e) },
                });
                return { entity: inst, results };
            };

            // 1. Executing agent widening Disabled -> Reply Autonomous is refused
            const widen = buildChannel({ isSaved: true, oldMode: 'Disabled', mode: 'Reply Autonomous' });
            const widenOk = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(AGENT_ID, () =>
                widen.entity.Save()
            );
            expect(widenOk).toBe(false);
            expect(widen.results[0]?.Message).toMatch(/cannot widen communication channel Mode/);

            // 2. Executing agent narrowing Reply Autonomous -> Receive Only is allowed
            const narrow = buildChannel({ isSaved: true, oldMode: 'Reply Autonomous', mode: 'Receive Only' });
            const narrowOk = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(AGENT_ID, () =>
                narrow.entity.Save()
            );
            expect(narrowOk).toBe(true);

            // 3. Human user trying to modify another user's policy channel row is refused
            parentPolicyOwner = OTHER_USER_ID;
            const crossUser = buildChannel({ isSaved: true, oldMode: 'Disabled', mode: 'Receive Only' });
            expect(await crossUser.entity.Save()).toBe(false);
            expect(crossUser.results[0]?.Message).toMatch(/private to the owning user/);

            // 4. Executing agent trying to Delete a restrictive channel row is refused
            parentPolicyOwner = USER_ID;
            const superDeleteSpy = vi
                .spyOn(
                    Object.getPrototypeOf(MJAIAgentUserPolicyCommunicationChannelEntityServer.prototype) as BaseEntity,
                    'Delete'
                )
                .mockResolvedValue(true);
            try {
                const delChan = buildChannel({ isSaved: true, oldMode: 'Disabled', mode: 'Disabled' });
                const delByAgent = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                    AGENT_ID,
                    () => delChan.entity.Delete()
                );
                expect(delByAgent).toBe(false);
                expect(delChan.results[0]?.Message).toMatch(/cannot delete communication channel policy/);

                // 5. Executing agent keeping Mode unchanged while re-keying CommunicationBaseMessageTypeID is refused
                const rekeyResults: Array<{ Message: string }> = [];
                const rekeyInst = Object.create(
                    MJAIAgentUserPolicyCommunicationChannelEntityServer.prototype
                ) as MJAIAgentUserPolicyCommunicationChannelEntityServer;
                Object.defineProperties(rekeyInst, {
                    IsSaved: { get: () => true },
                    AgentUserPolicyID: { get: () => POLICY_ID },
                    Mode: { get: () => 'Reply Autonomous' },
                    ProviderToUse: { get: () => provider },
                    ContextCurrentUser: { get: () => user },
                    GetFieldByName: {
                        value: (name: string) => {
                            if (name === 'Mode') {
                                return { Name: 'Mode', OldValue: 'Reply Autonomous', Dirty: false };
                            }
                            if (name === 'CommunicationBaseMessageTypeID') {
                                return { Name: 'CommunicationBaseMessageTypeID', OldValue: 'old-type', Dirty: true };
                            }
                            return null;
                        },
                    },
                    RegisterResultHistoryEntry: { value: (e: { Message: string }) => rekeyResults.push(e) },
                });
                const rekeyOk = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                    AGENT_ID,
                    () => rekeyInst.Save()
                );
                expect(rekeyOk).toBe(false);
                expect(rekeyResults[0]?.Message).toMatch(/cannot modify 'CommunicationBaseMessageTypeID'/);
            } finally {
                superDeleteSpy.mockRestore();
            }
        } finally {
            superSaveSpy.mockRestore();
        }
    });
});
