import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    AI_EXPERIMENT_COMPLETE_OBSERVATION_OP,
    AI_EXPERIMENT_CONFIRM_EXPOSURE_OP,
    AI_EXPERIMENT_RECORD_OBSERVATION_OP,
    AIExperimentContextManager,
    AIExperimentInterceptorRegistry,
    StackAIExperimentContextTracker,
} from '@memberjunction/ai-core-plus';
import {
    RunView,
    ServerOperationScopeManager,
    StackServerOperationScopeTracker,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import {
    InstallNodeAsyncAIExperimentContextTracker,
    NodeAsyncAIExperimentContextTracker,
} from '../experiments/NodeAsyncAIExperimentContextTracker.js';
import {
    ComputeExperimentHashBucket,
    InstallAIExperimentRuntime,
    KILL_SWITCH_ERROR_CODE,
    ServerAIExperimentInterceptor,
} from '../experiments/AIExperimentInterceptor.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const PROMPT_ID = '22222222-2222-4222-8222-222222222222';
const SPLIT_TEST_ID = '33333333-3333-4333-8333-333333333333';
const CONTROL_VARIANT_ID = '44444444-4444-4444-8444-444444444444';
const CHALLENGER_VARIANT_ID = '55555555-5555-4555-8555-555555555555';
const ASSIGNMENT_ID = '66666666-6666-4666-8666-666666666666';
const OBS_ID = '77777777-7777-4777-8777-777777777777';
const INVOCATION_ID = '88888888-8888-4888-8888-888888888888';
const MODEL_B_ID = '99999999-9999-4999-8999-999999999999';
const SUITE_RUN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USERS_ENTITY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SYSTEM_USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CONVERSATION_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const USER = { ID: USER_ID, Email: 'tester@example.com' } as UserInfo;
const SYSTEM_USER = { ID: SYSTEM_USER_ID, Email: 'system@internal' } as UserInfo;

interface SavedEntityStub {
    ID: string;
    Status: string;
    ErrorCode: string | null;
    ExposedAt: Date | null;
    CompletedAt: Date | null;
    IsPrimarySubjectObservation: boolean;
    DurationMS: number | null;
    CostUSD: number | null;
    ConfigurationObject: Record<string, object | number | string | undefined> | null;
    Save: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    [key: string]: unknown;
}

describe('NodeAsyncAIExperimentContextTracker', () => {
    beforeEach(() => {
        AIExperimentContextManager.Instance.SetTracker(new StackAIExperimentContextTracker());
    });

    afterEach(() => {
        AIExperimentContextManager.Instance.SetTracker(new StackAIExperimentContextTracker());
    });

    it('isolates interleaved concurrent async experiment contexts cleanly', async () => {
        const tracker = InstallNodeAsyncAIExperimentContextTracker();
        expect(tracker).toBeInstanceOf(NodeAsyncAIExperimentContextTracker);
        expect(tracker.IsAsyncSafe).toBe(true);

        const observed: string[] = [];
        const p1 = AIExperimentContextManager.Instance.RunInContext(
            { EntryPoint: 'AgentRunner', RootRunId: 'run-A', TargetType: 'Agent', TargetId: PROMPT_ID, Enrolled: true },
            async () => {
                await new Promise((r) => setTimeout(r, 25));
                observed.push(`A1:${AIExperimentContextManager.Instance.GetContext()?.RootRunId}`);
                await new Promise((r) => setTimeout(r, 10));
                observed.push(`A2:${AIExperimentContextManager.Instance.GetContext()?.RootRunId}`);
            },
        );
        const p2 = AIExperimentContextManager.Instance.RunInContext(
            { EntryPoint: 'AIPromptRunner', RootRunId: 'run-B', TargetType: 'Prompt', TargetId: PROMPT_ID, Enrolled: true },
            async () => {
                await new Promise((r) => setTimeout(r, 5));
                observed.push(`B1:${AIExperimentContextManager.Instance.GetContext()?.RootRunId}`);
                await new Promise((r) => setTimeout(r, 30));
                observed.push(`B2:${AIExperimentContextManager.Instance.GetContext()?.RootRunId}`);
            },
        );

        await Promise.all([p1, p2]);
        expect(observed).toContain('A1:run-A');
        expect(observed).toContain('A2:run-A');
        expect(observed).toContain('B1:run-B');
        expect(observed).toContain('B2:run-B');
        expect(AIExperimentContextManager.Instance.GetContext()).toBeUndefined();
    });
});

describe('ServerAIExperimentInterceptor', () => {
    let runViewCalls: RunViewParams[] = [];
    let observedAuthoritiesDuringSave: Array<{ entity: string; op: string | undefined; userId: string | undefined }> = [];
    let savedObservation: SavedEntityStub;
    let savedAssignment: {
        ID: string;
        SplitTestID: string;
        SplitTestVariantID: string;
        SubjectKind?: string;
        EntityID?: string | null;
        RecordID?: string | null;
        SubjectKey: string;
        AssignmentSource: string;
        Save: ReturnType<typeof vi.fn>;
    };
    let getEntityObjectUsers: Array<{ entity: string; userId: string | undefined }> = [];
    let currentTestStatus: 'Running' | 'Killed' | 'Paused' = 'Running';
    let excludeShared = true;
    let usersEntityId: string | undefined = USERS_ENTITY_ID;

    function createProvider(): IMetadataProvider {
        return {
            EntityByName: vi.fn((name: string) => {
                if (name === 'MJ: Users' && usersEntityId) {
                    return { ID: usersEntityId, Name: 'MJ: Users' };
                }
                return undefined;
            }),
            RunView: vi.fn(async (params: RunViewParams, user?: UserInfo) => new RunView().RunView(params, user)),
            GetEntityObject: vi.fn(async (entityName: string, contextUser?: UserInfo) => {
                getEntityObjectUsers.push({ entity: entityName, userId: contextUser?.ID });
                if (entityName === 'MJ: Split Test Run Observations') {
                    return savedObservation;
                }
                if (entityName === 'MJ: Split Test Assignments') {
                    return savedAssignment;
                }
                throw new Error(`Unexpected entity: ${entityName}`);
            }),
        } as unknown as IMetadataProvider;
    }

    beforeEach(() => {
        runViewCalls = [];
        observedAuthoritiesDuringSave = [];
        getEntityObjectUsers = [];
        currentTestStatus = 'Running';
        excludeShared = true;
        usersEntityId = USERS_ENTITY_ID;
        ServerOperationScopeManager.Instance.SetTracker(new StackServerOperationScopeTracker());
        AIExperimentInterceptorRegistry.Instance.ClearInterceptor();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);

        savedAssignment = {
            ID: ASSIGNMENT_ID,
            SplitTestID: SPLIT_TEST_ID,
            SplitTestVariantID: CHALLENGER_VARIANT_ID,
            SubjectKind: undefined,
            EntityID: null,
            RecordID: null,
            SubjectKey: '',
            AssignmentSource: 'Hash',
            Save: vi.fn(async () => true),
        };

        savedObservation = {
            ID: OBS_ID,
            Status: 'Reserved',
            ErrorCode: null,
            ExposedAt: null,
            CompletedAt: null,
            IsPrimarySubjectObservation: false,
            DurationMS: null,
            CostUSD: null,
            ConfigurationObject: { schemaVersion: 1 },
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => {
                const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    undefined,
                    'MJ: Split Test Run Observations',
                    SYSTEM_USER,
                );
                observedAuthoritiesDuringSave.push({
                    entity: 'MJ: Split Test Run Observations',
                    op: frame?.operationKey,
                    userId: frame?.userId,
                });
                return true;
            }),
        };

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
            runViewCalls.push(params);
            if (params.EntityName === 'MJ: Split Tests') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: SPLIT_TEST_ID,
                            Slug: 'prompt-canary',
                            Status: currentTestStatus,
                            TargetKind: 'Prompt',
                            Configuration: JSON.stringify({
                                schemaVersion: 1,
                                aiExperiment: {
                                    targetType: 'Prompt',
                                    targetId: PROMPT_ID,
                                    eligibilitySuiteRunId: SUITE_RUN_ID,
                                    sampleRatePct: 100,
                                    stickinessScope: 'User',
                                    excludeSharedConversations: excludeShared,
                                    authoritativeKillCheck: true,
                                },
                            }),
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Split Test Variants') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: CONTROL_VARIANT_ID,
                            SplitTestID: SPLIT_TEST_ID,
                            VariantKey: 'control',
                            IsControl: true,
                            IsHoldout: false,
                            TrafficWeight: 50,
                            Configuration: null,
                        },
                        {
                            ID: CHALLENGER_VARIANT_ID,
                            SplitTestID: SPLIT_TEST_ID,
                            VariantKey: 'challenger',
                            IsControl: false,
                            IsHoldout: false,
                            TrafficWeight: 50,
                            Configuration: JSON.stringify({
                                schemaVersion: 1,
                                aiOverride: { modelId: MODEL_B_ID },
                            }),
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Split Test Assignments') {
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Split Test Run Observations') {
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        AIExperimentInterceptorRegistry.Instance.ClearInterceptor();
        ServerOperationScopeManager.Instance.SetTracker(new StackServerOperationScopeTracker());
    });

    it('uses cached read for discovery and BypassCache: true for authoritative status check when a candidate matches (F6)', async () => {
        let splitTestReadCount = 0;
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
            runViewCalls.push(params);
            if (params.EntityName === 'MJ: Split Tests') {
                splitTestReadCount += 1;
                // First call is cached discovery returning stale Running; second is authoritative returning Killed.
                if (splitTestReadCount === 1) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: SPLIT_TEST_ID,
                                Slug: 'prompt-canary',
                                Status: 'Running',
                                TargetKind: 'Prompt',
                                Configuration: JSON.stringify({
                                    schemaVersion: 1,
                                    aiExperiment: {
                                        targetType: 'Prompt',
                                        targetId: PROMPT_ID,
                                        eligibilitySuiteRunId: SUITE_RUN_ID,
                                        sampleRatePct: 100,
                                        stickinessScope: 'User',
                                        excludeSharedConversations: excludeShared,
                                        authoritativeKillCheck: true,
                                    },
                                }),
                            },
                        ],
                    };
                }
                return { Success: true, Results: [{ ID: SPLIT_TEST_ID, Status: 'Killed' }] };
            }
            if (params.EntityName === 'MJ: Split Test Variants') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: CONTROL_VARIANT_ID,
                            SplitTestID: SPLIT_TEST_ID,
                            VariantKey: 'control',
                            IsControl: true,
                            IsHoldout: false,
                            TrafficWeight: 50,
                            Configuration: null,
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });

        const interceptor = new ServerAIExperimentInterceptor();
        const decision = await interceptor.ResolveAndReserve({
            EntryPoint: 'AIPromptRunner',
            TargetType: 'Prompt',
            TargetId: PROMPT_ID,
            RootRunId: 'root-1',
            InvocationId: INVOCATION_ID,
            ContextUser: USER,
            Provider: createProvider(),
        });

        const splitTestReads = runViewCalls.filter((c) => c.EntityName === 'MJ: Split Tests');
        expect(splitTestReads).toHaveLength(2);
        expect(splitTestReads[0]?.BypassCache).toBeUndefined();
        expect(splitTestReads[1]?.BypassCache).toBe(true);
        expect(decision.Matched).toBe(true);
        expect(decision.Enrolled).toBe(false);
        expect(decision.FallbackApplied).toBe(true);
        expect(decision.FallbackReason).toBe('KillSwitchFallback');
        expect(decision.Override).toBeUndefined();
    });

    it('uses only cached discovery and skips authoritative status read when no candidate matches (F6)', async () => {
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
            runViewCalls.push(params);
            return { Success: true, Results: [] };
        });
        const interceptor = new ServerAIExperimentInterceptor();
        const decision = await interceptor.ResolveAndReserve({
            EntryPoint: 'AIPromptRunner',
            TargetType: 'Prompt',
            TargetId: PROMPT_ID,
            RootRunId: 'root-none',
            InvocationId: INVOCATION_ID,
            ContextUser: USER,
            Provider: createProvider(),
        });

        const splitTestReads = runViewCalls.filter((c) => c.EntityName === 'MJ: Split Tests');
        expect(splitTestReads).toHaveLength(1);
        expect(splitTestReads[0]?.BypassCache).toBeUndefined();
        expect(decision.Matched).toBe(false);
        expect(decision.Enrolled).toBe(false);
    });

    it('retries ConfirmExposure without IsPrimarySubjectObservation after a unique-index conflict (F2)', async () => {
        const interceptor = new ServerAIExperimentInterceptor();
        const provider = createProvider();
        const primaryFlagsSeen: boolean[] = [];

        savedObservation.Save = vi.fn(async () => {
            primaryFlagsSeen.push(savedObservation.IsPrimarySubjectObservation);
            if (primaryFlagsSeen.length === 1) {
                savedObservation.LatestResult = {
                    CompleteMessage: "Cannot insert duplicate key row with unique index 'UX_SplitTestRunObservation_PrimarySubject'.",
                };
                return false;
            }
            return true;
        });

        const res = await interceptor.ConfirmExposure({
            SplitTestId: SPLIT_TEST_ID,
            SplitTestAssignmentId: ASSIGNMENT_ID,
            SplitTestVariantId: CHALLENGER_VARIANT_ID,
            ObservationId: OBS_ID,
            InvocationId: INVOCATION_ID,
            IsControl: false,
            ContextUser: USER,
            Provider: provider,
        });

        expect(res).toEqual({ Confirmed: true });
        expect(primaryFlagsSeen).toEqual([true, false]);
    });

    it('does not record control variant aiOverride as EffectiveConfiguration (F3)', async () => {
        savedAssignment.SplitTestVariantID = CONTROL_VARIANT_ID;
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
            runViewCalls.push(params);
            if (params.EntityName === 'MJ: Split Tests') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: SPLIT_TEST_ID,
                            Slug: 'prompt-canary',
                            Status: 'Running',
                            TargetKind: 'Prompt',
                            Configuration: JSON.stringify({
                                schemaVersion: 1,
                                aiExperiment: {
                                    targetType: 'Prompt',
                                    targetId: PROMPT_ID,
                                    eligibilitySuiteRunId: SUITE_RUN_ID,
                                    sampleRatePct: 100,
                                    stickinessScope: 'User',
                                    excludeSharedConversations: false,
                                    authoritativeKillCheck: true,
                                },
                            }),
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Split Test Variants') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: CONTROL_VARIANT_ID,
                            SplitTestID: SPLIT_TEST_ID,
                            VariantKey: 'control',
                            IsControl: true,
                            IsHoldout: false,
                            TrafficWeight: 100,
                            // Even if a legacy control row carries aiOverride, it is never applied or recorded.
                            Configuration: JSON.stringify({ schemaVersion: 1, aiOverride: { modelId: MODEL_B_ID } }),
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        });

        const interceptor = new ServerAIExperimentInterceptor();
        const decision = await interceptor.ResolveAndReserve({
            EntryPoint: 'AIPromptRunner',
            TargetType: 'Prompt',
            TargetId: PROMPT_ID,
            RootRunId: 'root-control',
            InvocationId: INVOCATION_ID,
            ContextUser: USER,
            Provider: createProvider(),
        });

        expect(decision.Enrolled).toBe(true);
        expect(decision.IsControl).toBe(true);
        expect(decision.Override).toBeUndefined();
        expect(savedObservation.EffectiveConfiguration).toBeNull();
    });

    it('excludes shared conversations when excludeSharedConversations is true', async () => {
        const interceptor = new ServerAIExperimentInterceptor();
        const decision = await interceptor.ResolveAndReserve({
            EntryPoint: 'AgentRunner',
            TargetType: 'Prompt',
            TargetId: PROMPT_ID,
            RootRunId: 'root-2',
            InvocationId: INVOCATION_ID,
            ContextUser: USER,
            Provider: createProvider(),
            IsSharedConversation: true,
        });

        expect(decision.Matched).toBe(false);
        expect(decision.Enrolled).toBe(false);
        expect(decision.OriginExcludedReason).toBe('SharedConversationExcluded');
    });

    it('executes every observation write strictly inside ServerOperationScopeManager.RunWithAuthority', async () => {
        const interceptor = new ServerAIExperimentInterceptor();
        const provider = createProvider();

        const decision = await interceptor.ResolveAndReserve({
            EntryPoint: 'AIPromptRunner',
            TargetType: 'Prompt',
            TargetId: PROMPT_ID,
            RootRunId: 'root-3',
            InvocationId: INVOCATION_ID,
            ContextUser: USER,
            Provider: provider,
        });
        expect(decision.Enrolled).toBe(true);
        expect(decision.ObservationId).toBe(OBS_ID);

        await interceptor.ConfirmExposure({
            SplitTestId: SPLIT_TEST_ID,
            SplitTestAssignmentId: ASSIGNMENT_ID,
            SplitTestVariantId: CHALLENGER_VARIANT_ID,
            ObservationId: OBS_ID,
            InvocationId: INVOCATION_ID,
            IsControl: false,
            ContextUser: USER,
            Provider: provider,
        });

        await interceptor.CompleteObservation({
            SplitTestId: SPLIT_TEST_ID,
            ObservationId: OBS_ID,
            InvocationId: INVOCATION_ID,
            Outcome: 'Completed',
            DurationMS: 140,
            CostUSD: 0.015,
            ResolvedModelId: MODEL_B_ID,
            ContextUser: USER,
            Provider: provider,
        });

        expect(observedAuthoritiesDuringSave).toEqual([
            { entity: 'MJ: Split Test Run Observations', op: AI_EXPERIMENT_RECORD_OBSERVATION_OP, userId: SYSTEM_USER_ID },
            { entity: 'MJ: Split Test Run Observations', op: AI_EXPERIMENT_CONFIRM_EXPOSURE_OP, userId: SYSTEM_USER_ID },
            { entity: 'MJ: Split Test Run Observations', op: AI_EXPERIMENT_COMPLETE_OBSERVATION_OP, userId: SYSTEM_USER_ID },
        ]);
        // F2: assignment must set BOTH EntityID (MJ: Users) and RecordID (caller user ID)
        expect(savedAssignment.SubjectKind).toBe('User');
        expect(savedAssignment.EntityID).toBe(USERS_ENTITY_ID);
        expect(savedAssignment.RecordID).toBe(USER_ID);
        // F6: rows are written as the system user while retaining caller attribution
        expect(getEntityObjectUsers).toEqual([
            { entity: 'MJ: Split Test Assignments', userId: SYSTEM_USER_ID },
            { entity: 'MJ: Split Test Run Observations', userId: SYSTEM_USER_ID },
            { entity: 'MJ: Split Test Run Observations', userId: SYSTEM_USER_ID },
            { entity: 'MJ: Split Test Run Observations', userId: SYSTEM_USER_ID },
        ]);
        expect(savedObservation.UserID).toBe(USER_ID);
        expect(savedObservation.IsPrimarySubjectObservation).toBe(true);
        expect(savedObservation.Status).toBe('Completed');
    });

    it('falls back to baseline without saving an assignment if MJ: Users entity ID cannot be resolved (F2)', async () => {
        usersEntityId = undefined;
        const interceptor = new ServerAIExperimentInterceptor();
        const decision = await interceptor.ResolveAndReserve({
            EntryPoint: 'AIPromptRunner',
            TargetType: 'Prompt',
            TargetId: PROMPT_ID,
            RootRunId: 'root-missing-entity',
            InvocationId: INVOCATION_ID,
            ContextUser: USER,
            Provider: createProvider(),
        });

        expect(decision.Enrolled).toBe(false);
        expect(decision.FallbackApplied).toBe(true);
        expect(decision.FallbackReason).toBe('AuthoritativeFallbackBaseline');
        expect(savedAssignment.Save).not.toHaveBeenCalled();
    });

    it('excludes conversations owned by another user or registered as Agent Channels when excludeSharedConversations is true (F4)', async () => {
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Split Tests') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: SPLIT_TEST_ID,
                            Slug: 'prompt-canary',
                            Status: 'Running',
                            TargetKind: 'Prompt',
                            Configuration: JSON.stringify({
                                schemaVersion: 1,
                                aiExperiment: {
                                    targetType: 'Prompt',
                                    targetId: PROMPT_ID,
                                    eligibilitySuiteRunId: SUITE_RUN_ID,
                                    sampleRatePct: 100,
                                    stickinessScope: 'Conversation',
                                    excludeSharedConversations: true,
                                    authoritativeKillCheck: true,
                                },
                            }),
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Conversations') {
                return { Success: true, Results: [{ ID: CONVERSATION_ID, UserID: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }] };
            }
            return { Success: true, Results: [] };
        });

        const interceptor = new ServerAIExperimentInterceptor();
        const decision = await interceptor.ResolveAndReserve({
            EntryPoint: 'AgentRunner',
            TargetType: 'Prompt',
            TargetId: PROMPT_ID,
            RootRunId: 'root-shared-db',
            InvocationId: INVOCATION_ID,
            ContextUser: USER,
            Provider: createProvider(),
            ConversationId: CONVERSATION_ID,
        });
        expect(decision.Enrolled).toBe(false);
        expect(decision.OriginExcludedReason).toBe('SharedConversationExcluded');
    });

    it('suppresses exposure, signals KillSwitchTriggered, and refuses to overwrite KILL_SWITCH cancellation in CompleteObservation (F3)', async () => {
        currentTestStatus = 'Killed';
        const interceptor = new ServerAIExperimentInterceptor();
        const provider = createProvider();
        const exposure = await interceptor.ConfirmExposure({
            SplitTestId: SPLIT_TEST_ID,
            SplitTestAssignmentId: ASSIGNMENT_ID,
            SplitTestVariantId: CHALLENGER_VARIANT_ID,
            ObservationId: OBS_ID,
            InvocationId: INVOCATION_ID,
            IsControl: false,
            ContextUser: USER,
            Provider: provider,
        });

        const statusRead = runViewCalls.find((c) => c.EntityName === 'MJ: Split Tests');
        expect(statusRead?.BypassCache).toBe(true);
        expect(exposure).toEqual({ Confirmed: false, KillSwitchTriggered: true });
        expect(savedObservation.Status).toBe('Cancelled');
        expect(savedObservation.ErrorCode).toBe(KILL_SWITCH_ERROR_CODE);
        expect(savedObservation.ExposedAt).toBeNull();
        expect(observedAuthoritiesDuringSave[0]?.op).toBe(AI_EXPERIMENT_CONFIRM_EXPOSURE_OP);

        // Now ensure CompleteObservation does NOT overwrite the KILL_SWITCH cancellation
        savedObservation.Save.mockClear();
        await interceptor.CompleteObservation({
            SplitTestId: SPLIT_TEST_ID,
            ObservationId: OBS_ID,
            InvocationId: INVOCATION_ID,
            Outcome: 'Completed',
            DurationMS: 50,
            ContextUser: USER,
            Provider: provider,
        });
        expect(savedObservation.Status).toBe('Cancelled');
        expect(savedObservation.ErrorCode).toBe(KILL_SWITCH_ERROR_CODE);
        expect(savedObservation.Save).not.toHaveBeenCalled();
    });

    it('hashes deterministically and installs runtime idempotently', () => {
        const b1 = ComputeExperimentHashBucket('salt-a', 'u:123');
        const b2 = ComputeExperimentHashBucket('salt-a', 'u:123');
        expect(b1).toBe(b2);
        expect(b1).toBeGreaterThanOrEqual(0);
        expect(b1).toBeLessThan(10_000);

        const first = InstallAIExperimentRuntime();
        const second = InstallAIExperimentRuntime();
        expect(first).toBe(second);
        expect(AIExperimentInterceptorRegistry.Instance.Interceptor).toBe(first);
    });
});
