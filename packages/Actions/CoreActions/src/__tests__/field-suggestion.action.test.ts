import { describe, expect, it, vi } from 'vitest';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import type {
    BaseEntity,
    EntityFieldInfo,
    EntityInfo,
    EntityTransactionScope,
    IEntityDataProvider,
    IMetadataProvider,
    UserInfo,
} from '@memberjunction/core';
import { EntityFieldTSType, WellKnownUserSource } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity, MJFieldSuggestionEntity } from '@memberjunction/core-entities';
import {
    GetTrustedSuggestionGroupID,
    IsTrustedSuggestionAutoApplyActive,
    MJFieldSuggestionEntityServer,
    RunWithTrustedSuggestionConfidence,
    RunWithTrustedSuggestionGroup,
} from '@memberjunction/core-entities-server';
import {
    AgentUserPolicyEngine,
    UNTRUSTED_SENDER_ACTION_BLOCKED,
} from '@memberjunction/ai-core-plus';
import { SendSingleMessageAction } from '../custom/communication/send-single-message.action';
import {
    AcceptFieldSuggestionAction,
    AcceptSuggestionGroupAction,
    RejectFieldSuggestionAction,
    RejectSuggestionGroupAction,
    SuggestFieldChangeAction,
    UndoFieldSuggestionAction,
} from '../custom/ai/field-suggestion.action';

const TASK_ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const SEGMENT_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const TASK_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_TASK_ID = '33333333-3333-4333-8333-444444444444';
const GROUP_ID = '44444444-4444-4444-8444-444444444444';
const SUGGESTION_1_ID = '55555555-5555-4555-8555-555555555551';
const SUGGESTION_2_ID = '55555555-5555-4555-8555-555555555552';
const USER_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_USER_ID = '77777777-7777-4777-8777-777777777777';
const AGENT_ID = '88888888-8888-4888-8888-888888888888';

function makeEntityInfo(id: string, name: string): EntityInfo {
    const pkField = {
        Name: 'ID',
        IsPrimaryKey: true,
        TSType: EntityFieldTSType.String,
    } as unknown as EntityFieldInfo;
    return {
        ID: id,
        Name: name,
        DisplayNameOrName: name,
        PrimaryKeys: [pkField],
        FirstPrimaryKey: pkField,
        ParentEntityInfo: null,
        ChildEntities: [],
        Fields: [pkField],
    } as unknown as EntityInfo;
}

function makeUser(id = USER_ID): UserInfo {
    return { ID: id, Name: 'Alice', Email: 'alice@example.com', Type: 'User', UserRoles: [] } as unknown as UserInfo;
}

function makeRunParams(
    params: Array<{ Name: string; Value: unknown; Type?: 'Input' | 'Output' | 'Both' }>,
    provider: IMetadataProvider,
    user = makeUser(),
    context?: Record<string, unknown>
): RunActionParams {
    return {
        Action: {} as RunActionParams['Action'],
        ContextUser: user,
        Provider: provider,
        Context: context,
        Params: params.map((p) => ({ Name: p.Name, Value: p.Value, Type: p.Type ?? 'Input' })) as ActionParam[],
    } as RunActionParams;
}

describe('Wave 4b Field Suggestion Typed Actions', () => {
    it('SuggestFieldChangeAction creates pending suggestion with evidence/group and evaluates server-verified own-task auto-apply', async () => {
        const taskEntity = makeEntityInfo(TASK_ENTITY_ID, 'MJ: Tasks');
        const segEntity = makeEntityInfo(SEGMENT_ENTITY_ID, 'MJ: Transcript Segments');
        const user = makeUser();

        let savedSuggestion: Partial<MJFieldSuggestionEntity> | null = null;
        let sawTrustedAutoApply = false;
        let ownerOfLoadedTask = USER_ID;

        const provider = {
            ProviderType: 'Network',
            Entities: [taskEntity, segEntity],
            EntityByName: (n: string) =>
                n === 'MJ: Tasks' ? taskEntity : n === 'MJ: Transcript Segments' ? segEntity : undefined,
            EntityByID: (id: string) =>
                id === TASK_ENTITY_ID ? taskEntity : id === SEGMENT_ENTITY_ID ? segEntity : undefined,
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Tasks') {
                    return {
                        InnerLoad: vi.fn(async () => true),
                        GetFieldByName: (f: string) =>
                            f === 'AssignedToUserID' ? { Name: f, Value: ownerOfLoadedTask } : null,
                    } as Partial<BaseEntity> as BaseEntity;
                }
                const record: Partial<MJFieldSuggestionEntity> & {
                    NewRecord: () => void;
                    Save: () => Promise<boolean>;
                } = {
                    ID: SUGGESTION_1_ID,
                    Outcome: null,
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedSuggestion = { ...record };
                        sawTrustedAutoApply = IsTrustedSuggestionAutoApplyActive(record as MJFieldSuggestionEntity);
                        return true;
                    }),
                };
                return record as MJFieldSuggestionEntity;
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const policySpy = vi
            .spyOn(AgentUserPolicyEngine.Instance, 'GetEffectivePolicyForAgentChain')
            .mockResolvedValue({
                Status: 'Active',
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.85,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status', entityNames: ['MJ: Tasks'] }],
            } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity);

        try {
            const action = new SuggestFieldChangeAction();

            // 1. Own task + server-verified high confidence + allowed ChangeType + server-trusted group inside executing agent context -> Auto Applied under trusted scope
            const autoRes = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(AGENT_ID, () =>
                RunWithTrustedSuggestionConfidence(
                    { Confidence: 0.94, EntityName: 'MJ: Tasks', RecordID: TASK_ID, FieldName: 'Status' },
                    () =>
                        RunWithTrustedSuggestionGroup(GROUP_ID, () =>
                            action.Run(
                                makeRunParams(
                                    [
                                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                                        { Name: 'RecordID', Value: TASK_ID },
                                        { Name: 'FieldName', Value: 'Status' },
                                        { Name: 'SuggestedValue', Value: 'In Progress' },
                                        { Name: 'Confidence', Value: 0.94 },
                                        { Name: 'ChangeType', Value: 'Status' },
                                        { Name: 'SuggestionGroupID', Value: GROUP_ID },
                                        { Name: 'EvidenceEntityName', Value: 'MJ: Transcript Segments' },
                                        { Name: 'EvidenceRecordID', Value: '99999999-9999-4999-8999-999999999999' },
                                        { Name: 'EvidencePassageRef', Value: 'seg:4' },
                                    ],
                                    provider,
                                    user
                                )
                            )
                        )
                )
            );
            expect(autoRes.Success).toBe(true);
            expect(autoRes.ResultCode).toBe('AUTO_APPLIED');
            expect(sawTrustedAutoApply).toBe(true);
            expect(savedSuggestion?.Outcome).toBe('Auto Applied');
            expect(savedSuggestion?.SuggestionGroupID).toBe(GROUP_ID);
            expect(savedSuggestion?.EvidenceEntityID).toBe(SEGMENT_ENTITY_ID);
            expect(savedSuggestion?.EvidencePassageRef).toBe('seg:4');

            // 1b. Mismatched AgentID param inside executing agent context is rejected (cannot shop for another agent's looser policy)
            const mismatchRes = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(AGENT_ID, () =>
                action.Run(
                    makeRunParams(
                        [
                            { Name: 'EntityName', Value: 'MJ: Tasks' },
                            { Name: 'RecordID', Value: TASK_ID },
                            { Name: 'FieldName', Value: 'Status' },
                            { Name: 'SuggestedValue', Value: 'Done' },
                            { Name: 'Confidence', Value: 0.99 },
                            { Name: 'ChangeType', Value: 'Status' },
                            { Name: 'AgentID', Value: '99999999-9999-4999-8999-000000000001' },
                        ],
                        provider,
                        user
                    )
                )
            );
            expect(mismatchRes.Success).toBe(false);
            expect(mismatchRes.ResultCode).toBe('AGENT_CONTEXT_MISMATCH');

            // 1c. Caller-supplied AgentID without an active executing agent context NEVER triggers auto-apply
            sawTrustedAutoApply = false;
            const spoofedAgentRes = await action.Run(
                makeRunParams(
                    [
                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                        { Name: 'RecordID', Value: TASK_ID },
                        { Name: 'FieldName', Value: 'Status' },
                        { Name: 'SuggestedValue', Value: 'Done' },
                        { Name: 'Confidence', Value: 0.99 },
                        { Name: 'ChangeType', Value: 'Status' },
                        { Name: 'AgentID', Value: AGENT_ID },
                    ],
                    provider,
                    user
                )
            );
            expect(spoofedAgentRes.Success).toBe(true);
            expect(spoofedAgentRes.ResultCode).toBe('SUCCESS');
            expect(sawTrustedAutoApply).toBe(false);
            expect(savedSuggestion?.Outcome).toBeNull();

            // 2. Someone else's task (even if caller passes IsOwnTask=true!) -> stays Pending (fail-closed!)
            ownerOfLoadedTask = OTHER_USER_ID;
            sawTrustedAutoApply = false;
            const otherTaskRes = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(AGENT_ID, () =>
                action.Run(
                    makeRunParams(
                        [
                            { Name: 'EntityName', Value: 'MJ: Tasks' },
                            { Name: 'RecordID', Value: OTHER_TASK_ID },
                            { Name: 'FieldName', Value: 'Status' },
                            { Name: 'SuggestedValue', Value: 'Done' },
                            { Name: 'Confidence', Value: 0.99 },
                            { Name: 'ChangeType', Value: 'Status' },
                            { Name: 'IsOwnTask', Value: true },
                        ],
                        provider,
                        user
                    )
                )
            );
            expect(otherTaskRes.Success).toBe(true);
            expect(otherTaskRes.ResultCode).toBe('SUCCESS');
            expect(sawTrustedAutoApply).toBe(false);
            expect(savedSuggestion?.Outcome).toBeNull();
        } finally {
            policySpy.mockRestore();
        }
    });

    it('AcceptFieldSuggestionAction, RejectFieldSuggestionAction, and UndoFieldSuggestionAction transition Outcomes cleanly', async () => {
        const user = makeUser();
        const outcomesSeen: Array<MJFieldSuggestionEntity['Outcome']> = [];
        const provider = {
            ProviderType: 'Network',
            GetEntityObject: vi.fn(async () => {
                const row: Partial<MJFieldSuggestionEntity> & {
                    Load: (id: string) => Promise<boolean>;
                    Save: () => Promise<boolean>;
                } = {
                    ID: SUGGESTION_1_ID,
                    Outcome: null,
                    PreviousValue: 'Open',
                    AppliedAt: new Date('2026-12-05T00:00:00Z'),
                    UndoneAt: new Date('2026-12-05T00:05:00Z'),
                    Load: vi.fn(async () => true),
                    Save: vi.fn(async () => {
                        outcomesSeen.push(row.Outcome ?? null);
                        return true;
                    }),
                };
                return row as MJFieldSuggestionEntity;
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const acceptRes = await new AcceptFieldSuggestionAction().Run(
            makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, user)
        );
        expect(acceptRes.Success).toBe(true);

        const rejectRes = await new RejectFieldSuggestionAction().Run(
            makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, user)
        );
        expect(rejectRes.Success).toBe(true);

        const undoRes = await new UndoFieldSuggestionAction().Run(
            makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, user)
        );
        expect(undoRes.Success).toBe(true);
        expect(outcomesSeen).toEqual(['Accepted', 'Rejected', 'Undone']);

        // ADV-2: Executing agent context cannot invoke AcceptFieldSuggestionAction directly
        const agentAcceptRes = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(AGENT_ID, () =>
            new AcceptFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, user)
            )
        );
        expect(agentAcceptRes.Success).toBe(false);
        expect(agentAcceptRes.ResultCode).toBe('AGENT_ACCEPT_FORBIDDEN');
    });

    it('AcceptSuggestionGroupAction runs all members in one transaction and rolls back the whole group if ANY member is refused', async () => {
        const taskEntity = makeEntityInfo(TASK_ENTITY_ID, 'MJ: Tasks');
        const user = makeUser();
        const commitSpy = vi.fn(async () => {});
        const rollbackSpy = vi.fn(async () => {});
        const txScope: EntityTransactionScope = { Commit: commitSpy, Rollback: rollbackSpy, IsActive: true };

        const makeMember = (
            id: string,
            anchorKey: string,
            saveOk: boolean,
            recordId = TASK_ID
        ): MJFieldSuggestionEntity =>
            ({
                ID: id,
                LinkedEntityID: TASK_ENTITY_ID,
                LinkedRecordID: recordId,
                AnchorKey: anchorKey,
                Outcome: null as MJFieldSuggestionEntity['Outcome'],
                LatestResult: saveOk ? null : { CompleteMessage: `Permission denied on ${anchorKey}` },
                Save: vi.fn(async () => saveOk),
            }) as Partial<MJFieldSuggestionEntity> as MJFieldSuggestionEntity;

        let currentMembers: MJFieldSuggestionEntity[] = [
            makeMember(SUGGESTION_1_ID, 'Status', true),
            makeMember(SUGGESTION_2_ID, 'DueDate', false),
        ];

        const provider = {
            ProviderType: 'Network',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => txScope),
            Entities: [taskEntity],
            EntityByID: () => taskEntity,
            RunView: vi.fn(async () => ({
                Success: true,
                Results: currentMembers,
                RowCount: currentMembers.length,
                TotalRowCount: currentMembers.length,
            })),
        } as Partial<IMetadataProvider & IEntityDataProvider> as IMetadataProvider;

        const acceptGroup = new AcceptSuggestionGroupAction();

        // 1. Member 2 refused -> whole group rolled back!
        const failedGroupRes = await acceptGroup.Run(
            makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, user)
        );
        expect(failedGroupRes.Success).toBe(false);
        expect(failedGroupRes.ResultCode).toBe('GROUP_ACCEPT_REFUSED');
        expect(rollbackSpy).toHaveBeenCalledTimes(1);
        expect(commitSpy).not.toHaveBeenCalled();

        // 2. Both members succeed -> outer transaction commits once!
        currentMembers = [
            makeMember(SUGGESTION_1_ID, 'Status', true),
            makeMember(SUGGESTION_2_ID, 'DueDate', true),
        ];
        const okGroupRes = await acceptGroup.Run(
            makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, user)
        );
        expect(okGroupRes.Success).toBe(true);
        expect(commitSpy).toHaveBeenCalledTimes(1);

        // 3. RejectSuggestionGroupAction commits atomically across all pending members
        currentMembers = [
            makeMember(SUGGESTION_1_ID, 'Status', true),
            makeMember(SUGGESTION_2_ID, 'DueDate', true),
        ];
        const rejectGroupRes = await new RejectSuggestionGroupAction().Run(
            makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, user)
        );
        expect(rejectGroupRes.Success).toBe(true);
        expect(commitSpy).toHaveBeenCalledTimes(2);

        // ADV-2: Executing agent context cannot invoke AcceptSuggestionGroupAction directly
        const agentGroupAcceptRes = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
            AGENT_ID,
            () => acceptGroup.Run(makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, user))
        );
        expect(agentGroupAcceptRes.Success).toBe(false);
        expect(agentGroupAcceptRes.ResultCode).toBe('AGENT_ACCEPT_FORBIDDEN');
    });

    it('refuses Accept/Undo/AcceptGroup and SendSingleMessage during untrusted-sender turns', async () => {
        const user = makeUser();
        const provider = {
            ProviderType: 'Network',
            Entities: [],
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const untrustedContext = { UntrustedExternalSender: true, SenderTrustLevel: 'untrusted_external' };

        const acceptParams = makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, user);
        acceptParams.Context = untrustedContext;
        const acceptRes = await new AcceptFieldSuggestionAction().Run(acceptParams);
        expect(acceptRes.Success).toBe(false);
        expect(acceptRes.ResultCode).toBe(UNTRUSTED_SENDER_ACTION_BLOCKED);

        const acceptGroupParams = makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, user);
        acceptGroupParams.Context = untrustedContext;
        const acceptGroupRes = await new AcceptSuggestionGroupAction().Run(acceptGroupParams);
        expect(acceptGroupRes.Success).toBe(false);
        expect(acceptGroupRes.ResultCode).toBe(UNTRUSTED_SENDER_ACTION_BLOCKED);

        const undoParams = makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, user);
        undoParams.Context = untrustedContext;
        const undoRes = await new UndoFieldSuggestionAction().Run(undoParams);
        expect(undoRes.Success).toBe(false);
        expect(undoRes.ResultCode).toBe(UNTRUSTED_SENDER_ACTION_BLOCKED);

        const sendParams = makeRunParams(
            [
                { Name: 'Provider', Value: 'Twilio' },
                { Name: 'MessageType', Value: 'SMS' },
                { Name: 'From', Value: '+15551230000' },
                { Name: 'To', Value: '+15550009999' },
                { Name: 'Body', Value: 'Blocked outbound' },
            ],
            provider,
            user
        );
        sendParams.Context = untrustedContext;
        const sendRes = await new SendSingleMessageAction().Run(sendParams);
        expect(sendRes.Success).toBe(false);
        expect(sendRes.ResultCode).toBe(UNTRUSTED_SENDER_ACTION_BLOCKED);
    });

    it('actions enforce real MJFieldSuggestionEntityServer Update/FLS/RLS gates on Accept/Reject/Undo and refuse executing agents unconditionally', async () => {
        const user = makeUser(USER_ID);
        const nonOwnerUpdater = makeUser(OTHER_USER_ID);
        const systemUser = { ID: '00000000-0000-4000-8000-000000000001', Name: 'System', Type: 'Owner' } as Partial<UserInfo> as UserInfo;

        let canUpdateEntity = true;
        let canUpdateField = true;
        let rlsReadable = true;
        let targetUpdateRlsAllowed = true;
        const statusFieldState = { Name: 'Status', Value: 'Open' as string | null };

        const pkField = {
            Name: 'ID',
            DisplayNameOrName: 'ID',
            IsPrimaryKey: true,
            ReadOnly: true,
            AllowUpdateAPI: false,
            AllowsNull: false,
            TSType: EntityFieldTSType.String,
        } as unknown as EntityFieldInfo;
        const statusField = {
            Name: 'Status',
            DisplayNameOrName: 'Status',
            IsPrimaryKey: false,
            ReadOnly: false,
            AllowUpdateAPI: true,
            AllowsNull: false,
            TSType: EntityFieldTSType.String,
        } as unknown as EntityFieldInfo;
        const realTaskEntity = {
            ID: TASK_ENTITY_ID,
            Name: 'MJ: Tasks',
            DisplayNameOrName: 'MJ: Tasks',
            AllowUpdateAPI: true,
            PrimaryKeys: [pkField],
            FirstPrimaryKey: pkField,
            Fields: [pkField, statusField],
            ParentEntityInfo: null,
            ChildEntities: [],
            CheckPermissions: () => canUpdateEntity,
            GetUserPermisions: () => ({ CanCreate: true, CanRead: true, CanUpdate: canUpdateEntity, CanDelete: false }),
            IsCommentTypeAllowed: () => true,
            IsFieldReadableByUser: () => true,
            IsFieldUpdatableByUser: () => canUpdateField,
        } as unknown as EntityInfo;

        let currentOutcome: MJFieldSuggestionEntity['Outcome'] = null;
        let currentPrevValue: string | null = null;
        const provider = {
            ProviderType: 'Database',
            Entities: [realTaskEntity],
            EntityByID: (id: string) => (id === TASK_ENTITY_ID ? realTaskEntity : undefined),
            EntityByName: (name: string) => (name === 'MJ: Tasks' ? realTaskEntity : undefined),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: rlsReadable ? [{ ID: TASK_ID }] : [],
                RowCount: rlsReadable ? 1 : 0,
                TotalRowCount: rlsReadable ? 1 : 0,
            })),
            GetEntityObject: vi.fn(async (entityName: string, actingUser?: UserInfo) => {
                if (entityName === 'MJ: Tasks') {
                    const targetObj: Partial<BaseEntity> & { LatestResult: { CompleteMessage: string; Message: string } | null } = {
                        EntityInfo: realTaskEntity,
                        InnerLoad: vi.fn(async () => true),
                        GetFieldByName: (f: string) =>
                            f === 'Status' ? (statusFieldState as ReturnType<BaseEntity['GetFieldByName']>) : null,
                        Save: vi.fn(async () => {
                            if (!targetUpdateRlsAllowed) {
                                targetObj.LatestResult = {
                                    CompleteMessage: 'Row-level security Update policy denied modification of this record.',
                                    Message: 'Row-level security Update policy denied modification of this record.',
                                };
                                return false;
                            }
                            targetObj.LatestResult = null;
                            return true;
                        }),
                        LatestResult: null,
                    };
                    return targetObj as BaseEntity;
                }
                const state = {
                    ID: SUGGESTION_1_ID,
                    IsSaved: true,
                    UserID: USER_ID,
                    TypeID: '17E6A105-AE51-43A2-9D56-290BC8D1D6BB',
                    CommentTypeID: '8918DBA5-EDDD-4AF4-A518-FEB387ED02F9',
                    AnchorType: 'Field',
                    AnchorKey: 'Status',
                    LinkedEntityID: TASK_ENTITY_ID,
                    LinkedRecordID: TASK_ID,
                    SuggestedValue: 'In Progress',
                    PreviousOutcome: currentOutcome,
                    Outcome: currentOutcome,
                    PreviousValue: currentPrevValue,
                    AppliedAt: null as Date | null,
                    AppliedByUserID: null as string | null,
                    UndoneAt: null as Date | null,
                    UndoneByUserID: null as string | null,
                    IsResolved: false,
                    ResolvedByUserID: null as string | null,
                    ResolvedAt: null as Date | null,
                    LatestResult: null as { CompleteMessage: string; Message: string } | null,
                };
                const inst = Object.create(MJFieldSuggestionEntityServer.prototype) as MJFieldSuggestionEntityServer;
                Object.defineProperties(inst, {
                    ID: { get: () => state.ID },
                    IsSaved: { get: () => state.IsSaved },
                    UserID: { get: () => state.UserID },
                    TypeID: { get: () => state.TypeID, set: (v: string) => { state.TypeID = v; } },
                    CommentTypeID: { get: () => state.CommentTypeID, set: (v: string) => { state.CommentTypeID = v; } },
                    AnchorType: { get: () => state.AnchorType, set: (v: string) => { state.AnchorType = v; } },
                    AnchorKey: { get: () => state.AnchorKey, set: (v: string) => { state.AnchorKey = v; } },
                    LinkedEntityID: { get: () => state.LinkedEntityID },
                    LinkedRecordID: { get: () => state.LinkedRecordID },
                    SuggestedValue: { get: () => state.SuggestedValue },
                    Outcome: { get: () => state.Outcome, set: (v: MJFieldSuggestionEntity['Outcome']) => { state.Outcome = v; } },
                    PreviousValue: { get: () => state.PreviousValue, set: (v: string | null) => { state.PreviousValue = v; currentPrevValue = v; } },
                    AppliedAt: { get: () => state.AppliedAt, set: (v: Date | null) => { state.AppliedAt = v; } },
                    AppliedByUserID: { get: () => state.AppliedByUserID, set: (v: string | null) => { state.AppliedByUserID = v; } },
                    UndoneAt: { get: () => state.UndoneAt, set: (v: Date | null) => { state.UndoneAt = v; } },
                    UndoneByUserID: { get: () => state.UndoneByUserID, set: (v: string | null) => { state.UndoneByUserID = v; } },
                    IsResolved: { get: () => state.IsResolved, set: (v: boolean) => { state.IsResolved = v; } },
                    ResolvedByUserID: { get: () => state.ResolvedByUserID, set: (v: string | null) => { state.ResolvedByUserID = v; } },
                    ResolvedAt: { get: () => state.ResolvedAt, set: (v: Date | null) => { state.ResolvedAt = v; } },
                    ISAParent: { get: () => null },
                    RootEntity: { get: () => null },
                    TransactionGroup: { get: () => null },
                    ProviderToUse: { get: () => provider },
                    ContextCurrentUser: { get: () => actingUser ?? null },
                    LatestResult: { get: () => state.LatestResult },
                    Load: { value: vi.fn(async () => true) },
                    GetFieldByName: {
                        value: (name: string) =>
                            name === 'Outcome'
                                ? { Name: 'Outcome', OldValue: state.PreviousOutcome, Dirty: state.Outcome !== state.PreviousOutcome }
                                : null,
                    },
                    RegisterResultHistoryEntry: {
                        value: (entry: { Message: string }) => {
                            state.LatestResult = { CompleteMessage: entry.Message, Message: entry.Message };
                        },
                    },
                });
                return inst;
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);
        const isSystemSpy = vi
            .spyOn(WellKnownUserSource.Instance, 'IsSystemUser')
            .mockImplementation((u) => u?.ID === systemUser.ID);

        try {
            // 1. Positive control: non-owner with Update permission succeeds on Accept, Undo, AND Reject via real server subclass
            currentOutcome = null;
            const acceptOk = await new AcceptFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(acceptOk.Success).toBe(true);
            expect(statusFieldState.Value).toBe('In Progress');

            currentOutcome = 'Accepted';
            const undoOk = await new UndoFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(undoOk.Success).toBe(true);
            expect(statusFieldState.Value).toBe('Open');

            currentOutcome = null;
            const rejectOk = await new RejectFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(rejectOk.Success).toBe(true);
            expect(statusFieldState.Value).toBe('Open');

            // 2. Entity Update denial refuses Accept, Undo, AND Reject via real FieldSuggestionCommentDriver
            canUpdateEntity = false;
            currentOutcome = null;
            const acceptDenied = await new AcceptFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(acceptDenied.Success).toBe(false);
            expect(acceptDenied.ResultCode).toBe('ACCEPT_FAILED');
            expect(acceptDenied.Message).toMatch(/You do not have Update permission/i);

            currentOutcome = 'Accepted';
            statusFieldState.Value = 'In Progress';
            const undoDenied = await new UndoFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(undoDenied.Success).toBe(false);
            expect(undoDenied.ResultCode).toBe('UNDO_FAILED');
            expect(undoDenied.Message).toMatch(/You do not have Update permission/i);

            currentOutcome = null;
            const rejectDenied = await new RejectFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(rejectDenied.Success).toBe(false);
            expect(rejectDenied.ResultCode).toBe('REJECT_FAILED');
            expect(rejectDenied.Message).toMatch(/You do not have Update permission/i);
            canUpdateEntity = true;

            // 3. FLS field Update denial, Database Read-RLS denial, AND Target-record Update-RLS denial refuse Accept and Undo
            canUpdateField = false;
            currentOutcome = null;
            const flsDenied = await new AcceptFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(flsDenied.Success).toBe(false);
            expect(flsDenied.ResultCode).toBe('ACCEPT_FAILED');
            expect(flsDenied.Message).toMatch(/permission to update field/i);
            canUpdateField = true;

            rlsReadable = false;
            currentOutcome = 'Accepted';
            const rlsUndoDenied = await new UndoFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(rlsUndoDenied.Success).toBe(false);
            expect(rlsUndoDenied.ResultCode).toBe('UNDO_FAILED');
            expect(rlsUndoDenied.Message).toMatch(/access to the linked record|access to the target record/i);
            rlsReadable = true;

            // User CAN read the target record and has Entity/FLS Update, but target record Save() fails Update RLS
            targetUpdateRlsAllowed = false;
            currentOutcome = null;
            statusFieldState.Value = 'Open';
            const updateRlsAcceptDenied = await new AcceptFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(updateRlsAcceptDenied.Success).toBe(false);
            expect(updateRlsAcceptDenied.ResultCode).toBe('ACCEPT_FAILED');
            expect(updateRlsAcceptDenied.Message).toMatch(/Row-level security Update policy denied/i);

            currentOutcome = 'Accepted';
            statusFieldState.Value = 'In Progress';
            const updateRlsUndoDenied = await new UndoFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, nonOwnerUpdater)
            );
            expect(updateRlsUndoDenied.Success).toBe(false);
            expect(updateRlsUndoDenied.ResultCode).toBe('UNDO_FAILED');
            expect(updateRlsUndoDenied.Message).toMatch(/Row-level security Update policy denied/i);
            targetUpdateRlsAllowed = true;

            // 4. Executing agent (via Context.AgentID or ALS, EVEN under SystemUser) is refused with AGENT_ACCEPT_FORBIDDEN
            const contextAgentAccept = await new AcceptFieldSuggestionAction().Run(
                makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, user, { AgentID: AGENT_ID })
            );
            expect(contextAgentAccept.Success).toBe(false);
            expect(contextAgentAccept.ResultCode).toBe('AGENT_ACCEPT_FORBIDDEN');

            const systemAgentAccept = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () =>
                    new AcceptFieldSuggestionAction().Run(
                        makeRunParams([{ Name: 'SuggestionID', Value: SUGGESTION_1_ID }], provider, systemUser)
                    )
            );
            expect(systemAgentAccept.Success).toBe(false);
            expect(systemAgentAccept.ResultCode).toBe('AGENT_ACCEPT_FORBIDDEN');

            const systemAgentGroupAccept = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () =>
                    new AcceptSuggestionGroupAction().Run(
                        makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, systemUser)
                    )
            );
            expect(systemAgentGroupAccept.Success).toBe(false);
            expect(systemAgentGroupAccept.ResultCode).toBe('AGENT_ACCEPT_FORBIDDEN');
        } finally {
            isSystemSpy.mockRestore();
            superSaveSpy.mockRestore();
        }
    });

    it('enforces verified target-bound auto-apply confidence, OwnerUserID precedence, positional EvidencePassageRef, server-stamped SuggestionGroupID, and zero-oracle ID-set group checks', async () => {
        const taskEntity = makeEntityInfo(TASK_ENTITY_ID, 'MJ: Tasks');
        const segEntity = makeEntityInfo(SEGMENT_ENTITY_ID, 'MJ: Transcript Segments');
        const user = makeUser(USER_ID);
        const systemUser = { ID: '00000000-0000-4000-8000-000000000001', Name: 'System', Type: 'Owner' } as unknown as UserInfo;

        const savedSuggestions: Array<Partial<MJFieldSuggestionEntity> & { trustedGroupDuringSave?: string | null }> = [];
        const runViewCalls: Array<{ userId: string; filter: string }> = [];
        let groupRowsForCaller: Array<Record<string, unknown>> = [];
        let groupRowsForSystem: Array<Record<string, unknown>> = [{ ID: SUGGESTION_1_ID }];
        let taskFields: Record<string, string | null> = { AssignedToUserID: USER_ID };

        const provider = {
            ProviderType: 'Database',
            Entities: [taskEntity, segEntity],
            EntityByName: (n: string) =>
                n === 'MJ: Tasks' ? taskEntity : n === 'MJ: Transcript Segments' ? segEntity : undefined,
            EntityByID: (id: string) =>
                id === TASK_ENTITY_ID ? taskEntity : id === SEGMENT_ENTITY_ID ? segEntity : undefined,
            RunView: vi.fn(async (params: { ExtraFilter?: string }, u?: UserInfo) => {
                runViewCalls.push({ userId: u?.ID ?? 'none', filter: params.ExtraFilter ?? '' });
                if (u?.ID === systemUser.ID) {
                    return {
                        Success: true,
                        Results: groupRowsForSystem,
                        RowCount: groupRowsForSystem.length,
                        TotalRowCount: groupRowsForSystem.length,
                    };
                }
                return {
                    Success: true,
                    Results: groupRowsForCaller,
                    RowCount: groupRowsForCaller.length,
                    TotalRowCount: groupRowsForCaller.length,
                };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Tasks') {
                    return {
                        InnerLoad: vi.fn(async () => true),
                        GetFieldByName: (f: string) =>
                            f in taskFields ? { Name: f, Value: taskFields[f] } : null,
                    } as Partial<BaseEntity> as BaseEntity;
                }
                const record: Partial<MJFieldSuggestionEntity> & {
                    NewRecord: () => void;
                    Save: () => Promise<boolean>;
                } = {
                    ID: SUGGESTION_1_ID,
                    Outcome: null,
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedSuggestions.push({
                            ...record,
                            trustedGroupDuringSave: GetTrustedSuggestionGroupID(),
                        });
                        return true;
                    }),
                };
                return record as MJFieldSuggestionEntity;
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const systemUserSpy = vi
            .spyOn(WellKnownUserSource.Instance, 'GetSystemUser')
            .mockResolvedValue(systemUser);
        const policySpy = vi
            .spyOn(AgentUserPolicyEngine.Instance, 'GetEffectivePolicyForAgentChain')
            .mockResolvedValue({
                Status: 'Active',
                AutoApplyOwnTaskSuggestions: true,
                AutoApplyConfidenceThreshold: 0.85,
                AutoApplyAllowedChangeTypesObject: [{ changeType: 'Status', entityNames: ['MJ: Tasks'] }],
            } as Partial<MJAIAgentUserPolicyEntity> as MJAIAgentUserPolicyEntity);

        try {
            const suggest = new SuggestFieldChangeAction();

            // 1. Unverified agent-supplied Confidence=0.99 MUST NOT auto-apply
            const unverifiedAuto = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () =>
                    suggest.Run(
                        makeRunParams(
                            [
                                { Name: 'EntityName', Value: 'MJ: Tasks' },
                                { Name: 'RecordID', Value: TASK_ID },
                                { Name: 'FieldName', Value: 'Status' },
                                { Name: 'SuggestedValue', Value: 'In Progress' },
                                { Name: 'Confidence', Value: 0.99 },
                                { Name: 'ChangeType', Value: 'Status' },
                            ],
                            provider,
                            user
                        )
                    )
            );
            expect(unverifiedAuto.Success).toBe(true);
            expect(unverifiedAuto.ResultCode).toBe('SUCCESS');
            expect(savedSuggestions[0]?.Outcome).toBeNull();

            // 2. Agent passing Confidence=0.99 cannot inflate above server-verified Confidence=0.70 (below 0.85 threshold)
            const lowServerConfidence = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () =>
                    RunWithTrustedSuggestionConfidence(
                        { Confidence: 0.7, EntityName: 'MJ: Tasks', RecordID: TASK_ID, FieldName: 'Status' },
                        () =>
                            suggest.Run(
                                makeRunParams(
                                    [
                                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                                        { Name: 'RecordID', Value: TASK_ID },
                                        { Name: 'FieldName', Value: 'Status' },
                                        { Name: 'SuggestedValue', Value: 'In Progress' },
                                        { Name: 'Confidence', Value: 0.99 },
                                        { Name: 'ChangeType', Value: 'Status' },
                                    ],
                                    provider,
                                    user
                                )
                            )
                    )
            );
            expect(lowServerConfidence.Success).toBe(true);
            expect(lowServerConfidence.ResultCode).toBe('SUCCESS');
            expect(savedSuggestions[1]?.Outcome).toBeNull();

            // 3. Mismatched FieldName ('AssignedToUserID') for allowlisted ChangeType='Status' stays Pending
            const wrongFieldAuto = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () =>
                    RunWithTrustedSuggestionConfidence(
                        { Confidence: 0.95, EntityName: 'MJ: Tasks', RecordID: TASK_ID, FieldName: 'AssignedToUserID' },
                        () =>
                            suggest.Run(
                                makeRunParams(
                                    [
                                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                                        { Name: 'RecordID', Value: TASK_ID },
                                        { Name: 'FieldName', Value: 'AssignedToUserID' },
                                        { Name: 'SuggestedValue', Value: OTHER_USER_ID },
                                        { Name: 'Confidence', Value: 0.95 },
                                        { Name: 'ChangeType', Value: 'Status' },
                                    ],
                                    provider,
                                    user
                                )
                            )
                    )
            );
            expect(wrongFieldAuto.Success).toBe(true);
            expect(wrongFieldAuto.ResultCode).toBe('SUCCESS');
            expect(savedSuggestions[2]?.Outcome).toBeNull();

            // 4. OwnerUserID mismatch with matching UserID (no assignee) fails closed (does NOT auto-apply)
            taskFields = { OwnerUserID: OTHER_USER_ID, UserID: USER_ID };
            const ownerMismatchAuto = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () =>
                    RunWithTrustedSuggestionConfidence(
                        { Confidence: 0.96, EntityName: 'MJ: Tasks', RecordID: TASK_ID, FieldName: 'Status' },
                        () =>
                            suggest.Run(
                                makeRunParams(
                                    [
                                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                                        { Name: 'RecordID', Value: TASK_ID },
                                        { Name: 'FieldName', Value: 'Status' },
                                        { Name: 'SuggestedValue', Value: 'Done' },
                                        { Name: 'Confidence', Value: 0.96 },
                                        { Name: 'ChangeType', Value: 'Status' },
                                    ],
                                    provider,
                                    user
                                )
                            )
                    )
            );
            expect(ownerMismatchAuto.Success).toBe(true);
            expect(ownerMismatchAuto.ResultCode).toBe('SUCCESS');
            expect(savedSuggestions[3]?.Outcome).toBeNull();
            taskFields = { AssignedToUserID: USER_ID };

            // 5. Unscoped (blank target binding) confidence context fails closed
            const unscopedAuto = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () =>
                    RunWithTrustedSuggestionConfidence(
                        { Confidence: 0.99, EntityName: '', RecordID: TASK_ID, FieldName: 'Status' },
                        () =>
                            suggest.Run(
                                makeRunParams(
                                    [
                                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                                        { Name: 'RecordID', Value: TASK_ID },
                                        { Name: 'FieldName', Value: 'Status' },
                                        { Name: 'SuggestedValue', Value: 'Done' },
                                        { Name: 'Confidence', Value: 0.99 },
                                        { Name: 'ChangeType', Value: 'Status' },
                                    ],
                                    provider,
                                    user
                                )
                            )
                    )
            );
            expect(unscopedAuto.Success).toBe(true);
            expect(unscopedAuto.ResultCode).toBe('SUCCESS');
            expect(savedSuggestions[4]?.Outcome).toBeNull();

            // 6. Free-text EvidencePassageRef and orphan EvidencePassageRef rejected
            const badPassage = await suggest.Run(
                makeRunParams(
                    [
                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                        { Name: 'RecordID', Value: TASK_ID },
                        { Name: 'FieldName', Value: 'Status' },
                        { Name: 'SuggestedValue', Value: 'Done' },
                        { Name: 'EvidenceEntityName', Value: 'MJ: Transcript Segments' },
                        { Name: 'EvidenceRecordID', Value: '99999999-9999-4999-8999-999999999999' },
                        { Name: 'EvidencePassageRef', Value: 'Alice said in private chat that the deal is dead.' },
                    ],
                    provider,
                    user
                )
            );
            expect(badPassage.Success).toBe(false);
            expect(badPassage.ResultCode).toBe('INVALID_EVIDENCE_PASSAGE_REF');

            const orphanPassage = await suggest.Run(
                makeRunParams(
                    [
                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                        { Name: 'RecordID', Value: TASK_ID },
                        { Name: 'FieldName', Value: 'Status' },
                        { Name: 'SuggestedValue', Value: 'Done' },
                        { Name: 'EvidencePassageRef', Value: 'seg:4' },
                    ],
                    provider,
                    user
                )
            );
            expect(orphanPassage.Success).toBe(false);
            expect(orphanPassage.ResultCode).toBe('INVALID_EVIDENCE_PASSAGE_REF');

            // 7. Arbitrary client-forged SuggestionGroupID rejected; 'new' mints a server UUID;
            //    appending to an existing open group owned by contextUser on the same record succeeds
            groupRowsForCaller = [];
            const forgedGroup = await suggest.Run(
                makeRunParams(
                    [
                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                        { Name: 'RecordID', Value: TASK_ID },
                        { Name: 'FieldName', Value: 'Status' },
                        { Name: 'SuggestedValue', Value: 'Done' },
                        { Name: 'SuggestionGroupID', Value: GROUP_ID },
                    ],
                    provider,
                    user
                )
            );
            expect(forgedGroup.Success).toBe(false);
            expect(forgedGroup.ResultCode).toBe('UNTRUSTED_GROUP_ID');

            const mintedGroupRes = await suggest.Run(
                makeRunParams(
                    [
                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                        { Name: 'RecordID', Value: TASK_ID },
                        { Name: 'FieldName', Value: 'Status' },
                        { Name: 'SuggestedValue', Value: 'Done' },
                        { Name: 'SuggestionGroupID', Value: 'new', Type: 'Both' },
                    ],
                    provider,
                    user
                )
            );
            expect(mintedGroupRes.Success).toBe(true);
            const mintedId = mintedGroupRes.Params?.find(
                (p) => p.Name === 'SuggestionGroupID' && (p.Type === 'Output' || p.Type === 'Both')
            )?.Value as string;
            expect(mintedId).toMatch(/^[0-9a-f-]{36}$/i);
            expect(savedSuggestions[5]?.trustedGroupDuringSave).toBe(mintedId);

            // Append to existing open group owned by contextUser on same record (verified under contextUser, zero System reads)
            runViewCalls.length = 0;
            groupRowsForCaller = [
                {
                    ID: SUGGESTION_1_ID,
                    LinkedEntityID: TASK_ENTITY_ID,
                    LinkedRecordID: TASK_ID,
                    UserID: USER_ID,
                    Outcome: null,
                },
            ];
            const appendGroupRes = await suggest.Run(
                makeRunParams(
                    [
                        { Name: 'EntityName', Value: 'MJ: Tasks' },
                        { Name: 'RecordID', Value: TASK_ID },
                        { Name: 'FieldName', Value: 'DueAt' },
                        { Name: 'SuggestedValue', Value: '2026-12-20' },
                        { Name: 'SuggestionGroupID', Value: mintedId },
                    ],
                    provider,
                    user
                )
            );
            expect(appendGroupRes.Success).toBe(true);
            expect(savedSuggestions[6]?.trustedGroupDuringSave).toBe(mintedId);
            expect(runViewCalls.every((c) => c.userId === USER_ID)).toBe(true);

            // 8. AcceptSuggestionGroupAction / RejectSuggestionGroupAction on inaccessible private group
            //    returns GROUP_EMPTY with ZERO System-user reads (eliminates cross-user existence oracle)
            runViewCalls.length = 0;
            systemUserSpy.mockClear();
            groupRowsForCaller = [];
            groupRowsForSystem = [{ ID: SUGGESTION_1_ID }];

            const hiddenAcceptRes = await new AcceptSuggestionGroupAction().Run(
                makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, user)
            );
            expect(hiddenAcceptRes.Success).toBe(false);
            expect(hiddenAcceptRes.ResultCode).toBe('GROUP_EMPTY');
            expect(systemUserSpy).not.toHaveBeenCalled();
            expect(runViewCalls.every((c) => c.userId === USER_ID)).toBe(true);

            const hiddenRejectRes = await new RejectSuggestionGroupAction().Run(
                makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, user)
            );
            expect(hiddenRejectRes.Success).toBe(false);
            expect(hiddenRejectRes.ResultCode).toBe('GROUP_EMPTY');
            expect(systemUserSpy).not.toHaveBeenCalled();

            // 9. When caller HAS >= 1 visible pending member AND an FLS-hidden sibling exists (even if
            //    concurrently visible count equals total count!), ID-set comparison aborts BOTH Accept and Reject
            const visibleMemberSave = vi.fn(async () => true);
            groupRowsForCaller = [
                {
                    ID: SUGGESTION_1_ID,
                    LinkedEntityID: TASK_ENTITY_ID,
                    LinkedRecordID: TASK_ID,
                    AnchorKey: 'Status',
                    Outcome: null,
                    Save: visibleMemberSave,
                },
            ];
            groupRowsForSystem = [{ ID: SUGGESTION_2_ID }]; // same count (1 === 1), different ID!
            const partialAcceptRes = await new AcceptSuggestionGroupAction().Run(
                makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, user)
            );
            expect(partialAcceptRes.Success).toBe(false);
            expect(partialAcceptRes.ResultCode).toBe('GROUP_ACCESS_DENIED');
            expect(visibleMemberSave).not.toHaveBeenCalled();

            const partialRejectRes = await new RejectSuggestionGroupAction().Run(
                makeRunParams([{ Name: 'SuggestionGroupID', Value: GROUP_ID }], provider, user)
            );
            expect(partialRejectRes.Success).toBe(false);
            expect(partialRejectRes.ResultCode).toBe('GROUP_ACCESS_DENIED');
            expect(visibleMemberSave).not.toHaveBeenCalled();
        } finally {
            policySpy.mockRestore();
            systemUserSpy.mockRestore();
        }
    });
});
