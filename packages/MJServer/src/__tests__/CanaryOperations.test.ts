import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseRemotableOperation,
    RunView,
    ServerOperationScopeManager,
    StackServerOperationScopeTracker,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    LoadCanaryOperations,
    TESTING_CONTROL_CANARY_KEY,
    TESTING_CANARY_WRITE_SCOPE,
    TESTING_CREATE_CANARY_DRAFT_KEY,
    TestingControlCanaryOperation,
    TestingCreateCanaryDraftOperation,
    type CreateCanaryDraftInput,
} from '../operations/CanaryOperations.js';
import { KILL_SWITCH_ERROR_CODE } from '../experiments/AIExperimentInterceptor.js';

const TARGET_ID = '11111111-1111-4111-8111-111111111111';
const SUITE_RUN_ID = '22222222-2222-4222-8222-222222222222';
const SPLIT_TEST_ID = '33333333-3333-4333-8333-333333333333';
const CONTROL_ID = '44444444-4444-4444-8444-444444444444';
const CHALLENGER_ID = '55555555-5555-4555-8555-555555555555';
const MODEL_A_ID = '66666666-6666-4666-8666-666666666666';
const MODEL_B_ID = '77777777-7777-4777-8777-777777777777';
const USER_ID = '88888888-8888-4888-8888-888888888888';
const SYSTEM_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeSystemUser(): UserInfo {
    const u = new UserInfo();
    u.ID = SYSTEM_USER_ID;
    u.Email = 'system@internal';
    u.Type = 'User';
    Object.defineProperty(u, 'UserRoles', {
        value: [{ Role: 'System' }],
        configurable: true,
    });
    return u;
}

/**
 * Mirrors `metadata/entity-permissions/.split-test-ai-evaluation-permissions.json`:
 * only the `System` role has `CanUpdate=true` on `MJ: Split Test Run Observations`.
 */
function hasObservationUpdatePermission(user: UserInfo | undefined): boolean {
    return (user?.UserRoles ?? []).some((r) => (r.Role ?? '').trim().toLowerCase() === 'system');
}

function makeUser(kind: 'owner' | 'admin' | 'regular' | 'magic-anon' | 'magic-scoped'): UserInfo {
    const u = new UserInfo();
    u.ID = USER_ID;
    u.Email = 'operator@example.com';
    if (kind === 'owner') {
        u.Type = 'Owner';
    } else {
        u.Type = 'User';
    }
    if (kind === 'admin') {
        Object.defineProperty(u, 'UserRoles', {
            value: [{ Role: 'Agent Administrator' }],
            configurable: true,
        });
    }
    if (kind === 'magic-anon') {
        u.IsMagicLinkAnonymous = true;
    }
    if (kind === 'magic-scoped') {
        u.MagicLinkScope = { ResourceID: TARGET_ID };
    }
    return u;
}

describe('Testing.CreateCanaryDraft and Testing.ControlCanary', () => {
    let runViewCalls: RunViewParams[] = [];
    let authorityOpsSeen: Array<{ entity: string; op: string | undefined }> = [];

    beforeEach(() => {
        LoadCanaryOperations();
        runViewCalls = [];
        authorityOpsSeen = [];
        ServerOperationScopeManager.Instance.SetTracker(new StackServerOperationScopeTracker());
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeSystemUser());
    });

    afterEach(() => {
        vi.restoreAllMocks();
        ServerOperationScopeManager.Instance.SetTracker(new StackServerOperationScopeTracker());
    });

    it('registers both operations on ClassFactory with DisallowMagicLinkScope=true', () => {
        const createReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, TESTING_CREATE_CANARY_DRAFT_KEY);
        const controlReg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, TESTING_CONTROL_CANARY_KEY);
        expect(createReg).toBeDefined();
        expect(controlReg).toBeDefined();

        const createOp = new TestingCreateCanaryDraftOperation();
        const controlOp = new TestingControlCanaryOperation();
        expect(createOp.DisallowMagicLinkScope).toBe(true);
        expect(controlOp.DisallowMagicLinkScope).toBe(true);
        // F7: uses seeded API scope rather than unseeded testing:canary:write
        expect(TESTING_CANARY_WRITE_SCOPE).toBe('entity:update');
        expect(createOp.RequiredScope).toBe('entity:update');
        expect(controlOp.RequiredScope).toBe('entity:update');
    });

    it('fails closed in GetScopeResourceIds when target UUID is missing or invalid', () => {
        const createOp = new TestingCreateCanaryDraftOperation();
        const controlOp = new TestingControlCanaryOperation();

        expect(createOp.GetScopeResourceIds({ TargetID: '' } as CreateCanaryDraftInput)).toEqual([]);
        expect(createOp.GetScopeResourceIds({ TargetID: 'not-a-uuid' } as CreateCanaryDraftInput)).toEqual([]);
        expect(createOp.GetScopeResourceIds({ TargetID: TARGET_ID } as CreateCanaryDraftInput)).toEqual([TARGET_ID]);

        expect(controlOp.GetScopeResourceIds({ SplitTestID: '', Action: 'Kill' })).toEqual([]);
        expect(controlOp.GetScopeResourceIds({ SplitTestID: 'bad', Action: 'Kill' })).toEqual([]);
        expect(controlOp.GetScopeResourceIds({ SplitTestID: SPLIT_TEST_ID, Action: 'Kill' })).toEqual([SPLIT_TEST_ID]);
    });

    it('enforces explicit Authorize() denying unprivileged and magic-link users', async () => {
        const createOp = new TestingCreateCanaryDraftOperation();
        const controlOp = new TestingControlCanaryOperation();
        const provider = { Authorizations: [] } as unknown as IMetadataProvider;
        const draftInput: CreateCanaryDraftInput = {
            Name: 'Prompt Canary',
            Slug: 'prompt-canary',
            TargetType: 'Prompt',
            TargetID: TARGET_ID,
            EligibilitySuiteRunID: SUITE_RUN_ID,
            BaselineModelID: MODEL_A_ID,
            ChallengerModelID: MODEL_B_ID,
            ChallengerTrafficPct: 10,
            SampleRatePct: 100,
            StickinessScope: 'User',
        };

        for (const kind of ['regular', 'magic-anon', 'magic-scoped'] as const) {
            const createRes = await createOp.ExecuteServer(draftInput, { provider, user: makeUser(kind) });
            expect(createRes.Success).toBe(false);
            expect(createRes.ResultCode).toBe('FORBIDDEN');

            const controlRes = await controlOp.ExecuteServer(
                { SplitTestID: SPLIT_TEST_ID, Action: 'Kill' },
                { provider, user: makeUser(kind) },
            );
            expect(controlRes.Success).toBe(false);
            expect(controlRes.ResultCode).toBe('FORBIDDEN');
        }
    });

    it('creates a Draft canary inside RunWithAuthority after verifying a Completed eligibility suite run', async () => {
        let variantCounter = 0;
        const savedVariants: Array<{ VariantKey: string; IsControl: boolean; ConfigurationObject: unknown }> = [];
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
            runViewCalls.push(params);
            if (params.EntityName === 'MJ: Test Suite Runs') {
                return { Success: true, Results: [{ ID: SUITE_RUN_ID, Status: 'Completed' }] };
            }
            return { Success: true, Results: [] };
        });

        const provider = {
            Authorizations: [],
            RunView: vi.fn(async (params: RunViewParams, user?: UserInfo) => new RunView().RunView(params, user)),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Split Tests') {
                    return {
                        ID: SPLIT_TEST_ID,
                        Slug: 'prompt-canary',
                        Status: 'Draft',
                        ConfigurationObject: null,
                        Save: vi.fn(async () => {
                            const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                                [TESTING_CREATE_CANARY_DRAFT_KEY],
                                'MJ: Split Tests',
                                makeUser('owner'),
                            );
                            authorityOpsSeen.push({ entity: entityName, op: frame?.operationKey });
                            return true;
                        }),
                    };
                }
                variantCounter += 1;
                const variantObj = {
                    ID: variantCounter === 1 ? CONTROL_ID : CHALLENGER_ID,
                    VariantKey: '',
                    IsControl: false,
                    ConfigurationObject: null as unknown,
                    Save: vi.fn(async () => {
                        const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                            [TESTING_CREATE_CANARY_DRAFT_KEY],
                            'MJ: Split Test Variants',
                            makeUser('owner'),
                        );
                        authorityOpsSeen.push({ entity: entityName, op: frame?.operationKey });
                        savedVariants.push({
                            VariantKey: variantObj.VariantKey,
                            IsControl: variantObj.IsControl,
                            ConfigurationObject: variantObj.ConfigurationObject,
                        });
                        return true;
                    }),
                };
                return variantObj;
            }),
        } as unknown as IMetadataProvider;

        const createOp = new TestingCreateCanaryDraftOperation();
        const result = await createOp.ExecuteServer(
            {
                Name: 'Prompt Canary',
                Slug: 'prompt-canary',
                TargetType: 'Prompt',
                TargetID: TARGET_ID,
                EligibilitySuiteRunID: SUITE_RUN_ID,
                BaselineModelID: MODEL_A_ID,
                ChallengerModelID: MODEL_B_ID,
                ChallengerTrafficPct: 20,
                SampleRatePct: 100,
                StickinessScope: 'User',
            },
            { provider, user: makeUser('owner') },
        );

        expect(result.Success).toBe(true);
        expect(result.Output).toEqual({
            SplitTestID: SPLIT_TEST_ID,
            Slug: 'prompt-canary',
            Status: 'Draft',
            ControlVariantID: CONTROL_ID,
            ChallengerVariantID: CHALLENGER_ID,
        });
        expect(runViewCalls[0]?.BypassCache).toBe(true);
        // F3: control variant does not store BaselineModelID as an aiOverride
        expect(savedVariants[0]).toEqual({
            VariantKey: 'control',
            IsControl: true,
            ConfigurationObject: null,
        });
        expect(savedVariants[1]).toEqual({
            VariantKey: 'challenger',
            IsControl: false,
            ConfigurationObject: expect.objectContaining({
                aiOverride: expect.objectContaining({ modelId: MODEL_B_ID }),
            }),
        });
        expect(authorityOpsSeen).toEqual([
            { entity: 'MJ: Split Tests', op: TESTING_CREATE_CANARY_DRAFT_KEY },
            { entity: 'MJ: Split Test Variants', op: TESTING_CREATE_CANARY_DRAFT_KEY },
            { entity: 'MJ: Split Test Variants', op: TESTING_CREATE_CANARY_DRAFT_KEY },
        ]);
    });

    it('kills a Running canary and cancels observations as System user with real entity permissions and IgnoreMaxRows (F1)', async () => {
        const aiConfigJSON = JSON.stringify({
            schemaVersion: 1,
            aiExperiment: {
                targetType: 'Prompt',
                targetId: TARGET_ID,
                eligibilitySuiteRunId: SUITE_RUN_ID,
                sampleRatePct: 100,
                stickinessScope: 'User',
                excludeSharedConversations: true,
                authoritativeKillCheck: true,
            },
        });
        const openObs = {
            ID: '99999999-9999-4999-8999-999999999999',
            Status: 'Exposed',
            ErrorCode: null as string | null,
            CompletedAt: null as Date | null,
            ContextCurrentUser: undefined as UserInfo | undefined,
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async function (this: { ContextCurrentUser?: UserInfo; LatestResult: { CompleteMessage: string } }) {
                const actingUser = this.ContextCurrentUser;
                // Enforce real MJ: Split Test Run Observations Update permission (System role only).
                if (!hasObservationUpdatePermission(actingUser)) {
                    this.LatestResult = { CompleteMessage: 'User does not have Update permission on MJ: Split Test Run Observations' };
                    return false;
                }
                const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [TESTING_CONTROL_CANARY_KEY],
                    'MJ: Split Test Run Observations',
                    actingUser,
                );
                if (!frame || !UUIDsEqual(frame.userId, actingUser?.ID)) {
                    this.LatestResult = { CompleteMessage: 'No matching RunWithAuthority frame for acting user' };
                    return false;
                }
                authorityOpsSeen.push({ entity: 'MJ: Split Test Run Observations', op: frame.operationKey });
                return true;
            }),
        };

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams, contextUser?: UserInfo) => {
            runViewCalls.push(params);
            if (params.EntityName === 'MJ: Split Tests') {
                return {
                    Success: true,
                    Results: [{ ID: SPLIT_TEST_ID, Status: 'Running', Configuration: aiConfigJSON }],
                };
            }
            if (params.EntityName === 'MJ: Split Test Run Observations') {
                openObs.ContextCurrentUser = contextUser;
                return { Success: true, Results: [openObs] };
            }
            return { Success: true, Results: [] };
        });

        const splitTestStub = {
            ID: SPLIT_TEST_ID,
            Status: 'Running',
            Configuration: aiConfigJSON,
            get ConfigurationObject() {
                return JSON.parse(this.Configuration);
            },
            KillReason: null as string | null,
            EndedAt: null as Date | null,
            WinnerVariantID: null as string | null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => {
                const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [TESTING_CONTROL_CANARY_KEY],
                    'MJ: Split Tests',
                    makeUser('admin'),
                );
                authorityOpsSeen.push({ entity: 'MJ: Split Tests', op: frame?.operationKey });
                return true;
            }),
        };

        const provider = {
            Authorizations: [],
            RunView: vi.fn(async (params: RunViewParams, user?: UserInfo) => new RunView().RunView(params, user)),
            GetEntityObject: vi.fn(async () => splitTestStub),
        } as unknown as IMetadataProvider;

        const controlOp = new TestingControlCanaryOperation();
        const result = await controlOp.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID, Action: 'Kill', Reason: 'latency regression' },
            { provider, user: makeUser('admin') },
        );

        expect(result.Success).toBe(true);
        expect(result.Output).toEqual({
            SplitTestID: SPLIT_TEST_ID,
            PreviousStatus: 'Running',
            Status: 'Killed',
            CancelledObservationCount: 1,
            WinnerVariantID: null,
        });
        expect(runViewCalls[0]?.BypassCache).toBe(true);
        const obsRead = runViewCalls.find((c) => c.EntityName === 'MJ: Split Test Run Observations');
        expect(obsRead?.BypassCache).toBe(true);
        expect(obsRead?.IgnoreMaxRows).toBe(true);
        expect(openObs.ContextCurrentUser?.ID).toBe(SYSTEM_USER_ID);
        expect(splitTestStub.KillReason).toBe('latency regression');
        expect(openObs.Status).toBe('Cancelled');
        expect(openObs.ErrorCode).toBe(KILL_SWITCH_ERROR_CODE);
        expect(authorityOpsSeen).toEqual([
            { entity: 'MJ: Split Tests', op: TESTING_CONTROL_CANARY_KEY },
            { entity: 'MJ: Split Test Run Observations', op: TESTING_CONTROL_CANARY_KEY },
        ]);
    });

    it('allows retrying Kill on an already Killed canary to finish cancelling open observations without overwriting KillReason (F1)', async () => {
        const aiConfigJSON = JSON.stringify({
            schemaVersion: 1,
            aiExperiment: {
                targetType: 'Prompt',
                targetId: TARGET_ID,
                eligibilitySuiteRunId: SUITE_RUN_ID,
                sampleRatePct: 100,
                stickinessScope: 'User',
                excludeSharedConversations: true,
                authoritativeKillCheck: true,
            },
        });
        const openObs = {
            ID: '99999999-9999-4999-8999-999999999999',
            Status: 'Reserved',
            ErrorCode: null as string | null,
            CompletedAt: null as Date | null,
            ContextCurrentUser: undefined as UserInfo | undefined,
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async function (this: { ContextCurrentUser?: UserInfo }) {
                return hasObservationUpdatePermission(this.ContextCurrentUser);
            }),
        };
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams, contextUser?: UserInfo) => {
            if (params.EntityName === 'MJ: Split Tests') {
                return {
                    Success: true,
                    Results: [{ ID: SPLIT_TEST_ID, Status: 'Killed', Configuration: aiConfigJSON }],
                };
            }
            if (params.EntityName === 'MJ: Split Test Run Observations') {
                openObs.ContextCurrentUser = contextUser;
                return { Success: true, Results: [openObs] };
            }
            return { Success: true, Results: [] };
        });

        const originalEndedAt = new Date('2026-12-20T00:00:00.000Z');
        const splitTestStub = {
            ID: SPLIT_TEST_ID,
            Status: 'Killed',
            Configuration: aiConfigJSON,
            get ConfigurationObject() {
                return JSON.parse(this.Configuration);
            },
            KillReason: 'original reason',
            EndedAt: originalEndedAt,
            WinnerVariantID: null as string | null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const provider = {
            Authorizations: [],
            RunView: vi.fn(async (params: RunViewParams, user?: UserInfo) => new RunView().RunView(params, user)),
            GetEntityObject: vi.fn(async () => splitTestStub),
        } as unknown as IMetadataProvider;

        const controlOp = new TestingControlCanaryOperation();
        const result = await controlOp.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID, Action: 'Kill', Reason: 'retry reason' },
            { provider, user: makeUser('admin') },
        );

        expect(result.Success).toBe(true);
        expect(result.Output?.PreviousStatus).toBe('Killed');
        expect(result.Output?.Status).toBe('Killed');
        expect(result.Output?.CancelledObservationCount).toBe(1);
        expect(splitTestStub.Save).not.toHaveBeenCalled();
        expect(splitTestStub.KillReason).toBe('original reason');
        expect(splitTestStub.EndedAt).toBe(originalEndedAt);
        expect(openObs.Status).toBe('Cancelled');
    });

    it('rejects unsupported challenger override fields in CreateCanaryDraft (F5)', async () => {
        const provider = { Authorizations: [] } as unknown as IMetadataProvider;
        const createOp = new TestingCreateCanaryDraftOperation();
        const baseInput: CreateCanaryDraftInput = {
            Name: 'Canary',
            Slug: 'canary-unsupported',
            TargetType: 'Agent',
            TargetID: TARGET_ID,
            EligibilitySuiteRunID: SUITE_RUN_ID,
            BaselineModelID: MODEL_A_ID,
            ChallengerModelID: MODEL_B_ID,
            ChallengerTrafficPct: 10,
            SampleRatePct: 100,
            StickinessScope: 'User',
        };

        const agentMaxTokens = await createOp.ExecuteServer(
            { ...baseInput, TargetType: 'Agent', ChallengerMaxTokens: 512 },
            { provider, user: makeUser('owner') },
        );
        expect(agentMaxTokens.Success).toBe(false);
        expect(agentMaxTokens.ResultCode).toBe('INVALID_INPUT');
        expect(agentMaxTokens.ErrorMessage).toContain('MaxTokens');

        const promptPolicyOverrides = await createOp.ExecuteServer(
            { ...baseInput, TargetType: 'Prompt', ChallengerPolicyOverrides: { strict: true } },
            { provider, user: makeUser('owner') },
        );
        expect(promptPolicyOverrides.Success).toBe(false);
        expect(promptPolicyOverrides.ResultCode).toBe('INVALID_INPUT');
        expect(promptPolicyOverrides.ErrorMessage).toContain('PolicyOverrides');
    });

    it('rolls back draft creation transaction when saving challenger variant fails (F9)', async () => {
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Test Suite Runs') {
                return { Success: true, Results: [{ ID: SUITE_RUN_ID, Status: 'Completed' }] };
            }
            return { Success: true, Results: [] };
        });

        const commit = vi.fn(async () => undefined);
        const rollback = vi.fn(async () => undefined);
        let variantCounter = 0;

        const provider = {
            Authorizations: [],
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => ({ Commit: commit, Rollback: rollback })),
            RunView: vi.fn(async (params: RunViewParams, user?: UserInfo) => new RunView().RunView(params, user)),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Split Tests') {
                    return {
                        ID: SPLIT_TEST_ID,
                        Slug: 'prompt-canary',
                        Status: 'Draft',
                        ConfigurationObject: null,
                        Save: vi.fn(async () => true),
                    };
                }
                variantCounter += 1;
                if (variantCounter === 2) {
                    return {
                        ID: CHALLENGER_ID,
                        Save: vi.fn(async () => false),
                        LatestResult: { CompleteMessage: 'simulated variant constraint failure' },
                    };
                }
                return {
                    ID: CONTROL_ID,
                    Save: vi.fn(async () => true),
                };
            }),
        } as unknown as IMetadataProvider;

        const createOp = new TestingCreateCanaryDraftOperation();
        const result = await createOp.ExecuteServer(
            {
                Name: 'Prompt Canary',
                Slug: 'prompt-canary',
                TargetType: 'Prompt',
                TargetID: TARGET_ID,
                EligibilitySuiteRunID: SUITE_RUN_ID,
                BaselineModelID: MODEL_A_ID,
                ChallengerModelID: MODEL_B_ID,
                ChallengerTrafficPct: 20,
                SampleRatePct: 100,
                StickinessScope: 'User',
            },
            { provider, user: makeUser('owner') },
        );

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('SAVE_FAILED');
        expect(rollback).toHaveBeenCalledTimes(1);
        expect(commit).not.toHaveBeenCalled();
    });

    it('reports CANCELLATION_FAILED when Kill marks test Killed but observation cancellation fails (F10)', async () => {
        const aiConfigJSON = JSON.stringify({
            schemaVersion: 1,
            aiExperiment: {
                targetType: 'Prompt',
                targetId: TARGET_ID,
                eligibilitySuiteRunId: SUITE_RUN_ID,
                sampleRatePct: 100,
                stickinessScope: 'User',
                excludeSharedConversations: true,
                authoritativeKillCheck: true,
            },
        });
        const failingObs = {
            ID: '99999999-9999-4999-8999-999999999999',
            Status: 'Exposed',
            ErrorCode: null as string | null,
            CompletedAt: null as Date | null,
            LatestResult: { CompleteMessage: 'obs write denied' },
            Save: vi.fn(async () => false),
        };
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Split Tests') {
                return {
                    Success: true,
                    Results: [{ ID: SPLIT_TEST_ID, Status: 'Running', Configuration: aiConfigJSON }],
                };
            }
            if (params.EntityName === 'MJ: Split Test Run Observations') {
                return { Success: true, Results: [failingObs] };
            }
            return { Success: true, Results: [] };
        });

        const splitTestStub = {
            ID: SPLIT_TEST_ID,
            Status: 'Running',
            Configuration: aiConfigJSON,
            get ConfigurationObject() {
                return JSON.parse(this.Configuration);
            },
            KillReason: null as string | null,
            EndedAt: null as Date | null,
            WinnerVariantID: null as string | null,
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const provider = {
            Authorizations: [],
            RunView: vi.fn(async (params: RunViewParams, user?: UserInfo) => new RunView().RunView(params, user)),
            GetEntityObject: vi.fn(async () => splitTestStub),
        } as unknown as IMetadataProvider;

        const controlOp = new TestingControlCanaryOperation();
        const result = await controlOp.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID, Action: 'Kill', Reason: 'latency regression' },
            { provider, user: makeUser('admin') },
        );

        expect(splitTestStub.Status).toBe('Killed');
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('CANCELLATION_FAILED');
        expect(result.ErrorMessage).toContain('obs write denied');
    });
});
