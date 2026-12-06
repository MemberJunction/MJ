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
import { EntityFieldTSType } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity, MJFieldSuggestionEntity } from '@memberjunction/core-entities';
import { IsTrustedSuggestionAutoApplyActive } from '@memberjunction/core-entities-server';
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
    user = makeUser()
): RunActionParams {
    return {
        Action: {} as RunActionParams['Action'],
        ContextUser: user,
        Provider: provider,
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

            // 1. Own task + high confidence + allowed ChangeType inside executing agent context -> Auto Applied under trusted scope
            const autoRes = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(AGENT_ID, () =>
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
});
