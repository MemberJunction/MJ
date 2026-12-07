import { describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    EntityTransactionScope,
    IEntityDataProvider,
    IMetadataProvider,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BUILT_IN_COMMENT_TYPE_IDS,
    BUILT_IN_CONVERSATION_TYPE_IDS,
    MJFieldSuggestionEntity,
    ResourcePermissionEngine,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import {
    FieldSuggestionCommentDriver,
    IsSuggestionUndoInFlight,
    RunWithTrustedSuggestionAutoApply,
    RunWithTrustedSuggestionGroup,
    RunWithTrustedSuggestionSource,
} from '../custom/ConversationAndCommentDrivers';
import {
    IsValidEvidencePassageRef,
    MJFieldSuggestionEntityServer,
} from '../custom/MJFieldSuggestionEntityServer.server';
import { MJCommentEntityServer } from '../custom/MJCommentEntityServer.server';
import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';
import type { GuardedTransactionGroup } from '../custom/anonymousOwnershipKeyGuard';

const TARGET_ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ENTITY_ID = '11111111-1111-4111-8111-222222222222';
const EVIDENCE_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const TARGET_RECORD_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_RECORD_ID = '33333333-3333-4333-8333-444444444444';
const EVIDENCE_RECORD_ID = '44444444-4444-4444-8444-444444444444';
const SUGGESTION_ID = '55555555-5555-4555-8555-555555555555';
const GROUP_ID = '66666666-6666-4666-8666-666666666666';
const PROMPT_RUN_ID = '77777777-7777-4777-8777-777777777777';
const USER_ID = '88888888-8888-4888-8888-888888888888';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const AGENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeEntityInfo(
    id: string,
    name: string,
    opts?: { allowsNullHours?: boolean; deniedUpdate?: boolean; canUpdateEntity?: boolean }
): EntityInfo {
    const pkField = {
        Name: 'ID',
        DisplayNameOrName: 'ID',
        IsPrimaryKey: true,
        ReadOnly: true,
        AllowUpdateAPI: false,
        AllowsNull: false,
        TSType: EntityFieldTSType.String,
    } as unknown as EntityFieldInfo;

    const hoursField = {
        Name: 'HoursEstimated',
        DisplayNameOrName: 'Hours Estimated',
        IsPrimaryKey: false,
        ReadOnly: false,
        AllowUpdateAPI: true,
        AllowsNull: opts?.allowsNullHours ?? true,
        TSType: EntityFieldTSType.Number,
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

    return {
        ID: id,
        Name: name,
        DisplayNameOrName: name,
        AllowUpdateAPI: true,
        Fields: [pkField, hoursField, statusField],
        PrimaryKeys: [pkField],
        FirstPrimaryKey: pkField,
        ParentEntityInfo: null,
        ChildEntities: [],
        CheckPermissions: () => opts?.canUpdateEntity ?? true,
        GetUserPermisions: () => ({
            CanCreate: true,
            CanRead: true,
            CanUpdate: opts?.canUpdateEntity ?? true,
            CanDelete: false,
        }),
        IsCommentTypeAllowed: () => true,
        IsFieldReadableByUser: () => true,
        IsFieldUpdatableByUser: () => !(opts?.deniedUpdate ?? false),
    } as unknown as EntityInfo;
}

function makeUser(id = USER_ID): UserInfo {
    return { ID: id, Name: 'Alice', Email: 'alice@example.com', Type: 'User', UserRoles: [] } as unknown as UserInfo;
}

interface MockSuggestionState {
    ID: string;
    IsSaved: boolean;
    TypeID: string | null;
    CommentTypeID: string | null;
    AnchorType: string | null;
    AnchorKey: string | null;
    LinkedEntityID: string | null;
    LinkedRecordID: string | null;
    SuggestedValue: string | null;
    Source: MJFieldSuggestionEntity['Source'];
    Confidence: number | null;
    Outcome: MJFieldSuggestionEntity['Outcome'];
    PreviousOutcome: MJFieldSuggestionEntity['Outcome'];
    SuggestionGroupID: string | null;
    EvidenceEntityID: string | null;
    EvidenceRecordID: string | null;
    EvidencePassageRef: string | null;
    AIPromptRunID: string | null;
    PreviousValue: string | null;
    AppliedAt: Date | null;
    AppliedByUserID: string | null;
    UndoneAt: Date | null;
    UndoneByUserID: string | null;
    IsResolved: boolean;
    ResolvedByUserID: string | null;
    ResolvedAt: Date | null;
    UserID: string | null;
    Status?: string | null;
    DirtyFields: Set<string>;
    TransactionGroup?: GuardedTransactionGroup | null;
    ISAParent?: BaseEntity | null;
}

function buildServerSuggestion(
    provider: IMetadataProvider,
    user: UserInfo | null,
    overrides?: Partial<MockSuggestionState>
): { entity: MJFieldSuggestionEntityServer; state: MockSuggestionState; results: Array<{ Message: string }> } {
    const state: MockSuggestionState = {
        ID: SUGGESTION_ID,
        IsSaved: false,
        TypeID: BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT,
        CommentTypeID: BUILT_IN_COMMENT_TYPE_IDS.FIELD_SUGGESTION,
        AnchorType: 'Field',
        AnchorKey: 'HoursEstimated',
        LinkedEntityID: TARGET_ENTITY_ID,
        LinkedRecordID: TARGET_RECORD_ID,
        SuggestedValue: '8',
        Source: 'Agent',
        Confidence: 0.92,
        Outcome: null,
        PreviousOutcome: null,
        SuggestionGroupID: null,
        EvidenceEntityID: null,
        EvidenceRecordID: null,
        EvidencePassageRef: null,
        AIPromptRunID: null,
        PreviousValue: null,
        AppliedAt: null,
        AppliedByUserID: null,
        UndoneAt: null,
        UndoneByUserID: null,
        IsResolved: false,
        ResolvedByUserID: null,
        ResolvedAt: null,
        UserID: user?.ID ?? null,
        Status: 'Active',
        DirtyFields: new Set<string>(),
        ...overrides,
    };

    const results: Array<{ Message: string }> = [];
    const inst = Object.create(MJFieldSuggestionEntityServer.prototype) as MJFieldSuggestionEntityServer;
    Object.defineProperties(inst, {
        ID: { get: () => state.ID },
        IsSaved: { get: () => state.IsSaved },
        TypeID: { get: () => state.TypeID, set: (v: string | null) => { state.TypeID = v; } },
        CommentTypeID: { get: () => state.CommentTypeID, set: (v: string | null) => { state.CommentTypeID = v; } },
        AnchorType: { get: () => state.AnchorType, set: (v: string | null) => { state.AnchorType = v; } },
        AnchorKey: { get: () => state.AnchorKey, set: (v: string | null) => { state.AnchorKey = v; } },
        LinkedEntityID: { get: () => state.LinkedEntityID },
        LinkedRecordID: { get: () => state.LinkedRecordID },
        SuggestedValue: { get: () => state.SuggestedValue },
        Source: { get: () => state.Source, set: (v: MJFieldSuggestionEntity['Source']) => { state.Source = v; } },
        Confidence: { get: () => state.Confidence },
        Outcome: { get: () => state.Outcome, set: (v: MJFieldSuggestionEntity['Outcome']) => { state.Outcome = v; } },
        SuggestionGroupID: { get: () => state.SuggestionGroupID, set: (v: string | null) => { state.SuggestionGroupID = v; } },
        EvidenceEntityID: { get: () => state.EvidenceEntityID },
        EvidenceRecordID: { get: () => state.EvidenceRecordID },
        EvidencePassageRef: { get: () => state.EvidencePassageRef },
        AIPromptRunID: { get: () => state.AIPromptRunID },
        PreviousValue: { get: () => state.PreviousValue, set: (v: string | null) => { state.PreviousValue = v; } },
        AppliedAt: { get: () => state.AppliedAt, set: (v: Date | null) => { state.AppliedAt = v; } },
        AppliedByUserID: { get: () => state.AppliedByUserID, set: (v: string | null) => { state.AppliedByUserID = v; } },
        UndoneAt: { get: () => state.UndoneAt, set: (v: Date | null) => { state.UndoneAt = v; } },
        UndoneByUserID: { get: () => state.UndoneByUserID, set: (v: string | null) => { state.UndoneByUserID = v; } },
        IsResolved: { get: () => state.IsResolved, set: (v: boolean) => { state.IsResolved = v; } },
        ResolvedByUserID: { get: () => state.ResolvedByUserID, set: (v: string | null) => { state.ResolvedByUserID = v; } },
        ResolvedAt: { get: () => state.ResolvedAt, set: (v: Date | null) => { state.ResolvedAt = v; } },
        UserID: { get: () => state.UserID },
        Status: { get: () => state.Status ?? null, set: (v: string | null) => { state.Status = v; } },
        ISAParent: { get: () => state.ISAParent ?? null },
        RootEntity: { get: () => state.ISAParent ?? null },
        TransactionGroup: { get: () => state.TransactionGroup ?? null },
        ProviderToUse: { get: () => provider },
        ContextCurrentUser: { get: () => user },
        GetFieldByName: {
            value: (name: string) => {
                if (name === 'Outcome') {
                    return {
                        Name: 'Outcome',
                        OldValue: state.PreviousOutcome,
                        Dirty: state.Outcome !== state.PreviousOutcome || state.DirtyFields.has('Outcome'),
                    };
                }
                if (state.DirtyFields.has(name)) {
                    return { Name: name, Dirty: true };
                }
                return null;
            },
        },
        RegisterResultHistoryEntry: {
            value: (entry: { Message: string }) => {
                results.push(entry);
            },
        },
    });

    return { entity: inst, state, results };
}

describe('MJFieldSuggestionEntityServer Wave 4b Governance, Grouping, Provenance & Undo', () => {
    const driver = new FieldSuggestionCommentDriver();

    it('snapshots PreviousValue + AppliedAt/AppliedByUserID on OnAccept and restores PreviousValue on OnUndo', async () => {
        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const hoursFieldState = { Name: 'HoursEstimated', Value: 3 as number | null };
        let undoInFlightSeen = false;
        const targetRecord = {
            EntityInfo: targetEntityInfo,
            InnerLoad: vi.fn(async (_ck: CompositeKey) => true),
            GetFieldByName: (name: string) => (name === 'HoursEstimated' ? hoursFieldState : null),
            Save: vi.fn(async () => {
                if (IsSuggestionUndoInFlight(SUGGESTION_ID)) {
                    undoInFlightSeen = true;
                }
                return true;
            }),
            LatestResult: null,
        } as Partial<BaseEntity> as BaseEntity;

        const provider = {
            ProviderType: 'Network',
            Entities: [targetEntityInfo],
            EntityByID: (id: string) => (id === TARGET_ENTITY_ID ? targetEntityInfo : undefined),
            GetEntityObject: vi.fn(async () => targetRecord),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const user = makeUser();
        const { entity: suggestion, state } = buildServerSuggestion(provider, user, {
            SuggestedValue: '8',
        });

        await driver.OnAccept({ Provider: provider, ContextUser: user, Comment: null, ExtensionEntity: suggestion });
        expect(hoursFieldState.Value).toBe(8);
        expect(state.PreviousValue).toBe('3');
        expect(state.AppliedAt).toBeInstanceOf(Date);
        expect(state.AppliedByUserID).toBe(USER_ID);
        expect(state.IsResolved).toBe(true);

        await driver.OnUndo({ Provider: provider, ContextUser: user, Comment: null, ExtensionEntity: suggestion });
        expect(hoursFieldState.Value).toBe(3);
        expect(undoInFlightSeen).toBe(true);
        expect(IsSuggestionUndoInFlight(SUGGESTION_ID)).toBe(false);
        expect(state.UndoneAt).toBeInstanceOf(Date);
        expect(state.UndoneByUserID).toBe(USER_ID);
    });

    it('ADV-1: refuses OnUndo when target field changed after accept or when a second accepted suggestion overwrote it', async () => {
        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const hoursFieldState = { Name: 'HoursEstimated', Value: 3 as number | null };
        const targetRecord = {
            EntityInfo: targetEntityInfo,
            InnerLoad: vi.fn(async (_ck: CompositeKey) => true),
            GetFieldByName: (name: string) => (name === 'HoursEstimated' ? hoursFieldState : null),
            Save: vi.fn(async () => true),
            LatestResult: null,
        } as Partial<BaseEntity> as BaseEntity;

        const provider = {
            ProviderType: 'Network',
            Entities: [targetEntityInfo],
            EntityByID: (id: string) => (id === TARGET_ENTITY_ID ? targetEntityInfo : undefined),
            GetEntityObject: vi.fn(async () => targetRecord),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const user = makeUser();
        // S1: 3 -> 8
        const s1 = buildServerSuggestion(provider, user, { SuggestedValue: '8' });
        await driver.OnAccept({ Provider: provider, ContextUser: user, Comment: null, ExtensionEntity: s1.entity });
        expect(hoursFieldState.Value).toBe(8);

        // Case 1: Direct user edit changes field 8 -> 12; undoing S1 must fail instead of clobbering 12 back to 3!
        hoursFieldState.Value = 12;
        await expect(
            driver.OnUndo({ Provider: provider, ContextUser: user, Comment: null, ExtensionEntity: s1.entity })
        ).rejects.toThrow(/has changed since this suggestion was applied/);
        expect(hoursFieldState.Value).toBe(12);

        // Case 2: Out-of-order undo of two accepted suggestions (S1: 3->8, S2: 8->10):
        // Undoing S1 while field holds 10 fails; undoing S2 succeeds (10->8); then undoing S1 succeeds (8->3).
        hoursFieldState.Value = 8;
        const s2 = buildServerSuggestion(provider, user, {
            ID: '55555555-5555-4555-8555-555555555556',
            SuggestedValue: '10',
        });
        await driver.OnAccept({ Provider: provider, ContextUser: user, Comment: null, ExtensionEntity: s2.entity });
        expect(hoursFieldState.Value).toBe(10);

        await expect(
            driver.OnUndo({ Provider: provider, ContextUser: user, Comment: null, ExtensionEntity: s1.entity })
        ).rejects.toThrow(/has changed since this suggestion was applied/);

        await driver.OnUndo({ Provider: provider, ContextUser: user, Comment: null, ExtensionEntity: s2.entity });
        expect(hoursFieldState.Value).toBe(8);

        await driver.OnUndo({ Provider: provider, ContextUser: user, Comment: null, ExtensionEntity: s1.entity });
        expect(hoursFieldState.Value).toBe(3);
    });

    it('server-stamps Source from execution context (Person / Agent / TrustedSource)', async () => {
        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const provider = {
            ProviderType: 'Network',
            Entities: [targetEntityInfo],
            EntityByID: () => targetEntityInfo,
        } as Partial<IMetadataProvider> as IMetadataProvider;
        const user = makeUser();

        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);

        try {
            // 1. Direct human user trying to spoof Source='System' gets stamped 'Person'
            const human = buildServerSuggestion(provider, user, { Source: 'System' });
            expect(await human.entity.Save()).toBe(true);
            expect(human.state.Source).toBe('Person');

            // 2. Inside executing agent context gets stamped 'Agent'
            const agentCase = buildServerSuggestion(provider, user, { Source: 'Person' });
            await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(AGENT_ID, async () => {
                expect(await agentCase.entity.Save()).toBe(true);
            });
            expect(agentCase.state.Source).toBe('Agent');

            // 3. Inside trusted integration source scope gets stamped 'Integration'
            const integrationCase = buildServerSuggestion(provider, user, { Source: 'Person' });
            await RunWithTrustedSuggestionSource('Integration', async () => {
                expect(await integrationCase.entity.Save()).toBe(true);
            });
            expect(integrationCase.state.Source).toBe('Integration');
        } finally {
            superSaveSpy.mockRestore();
        }
    });

    it('blocks direct client writes to server-only lifecycle fields and post-create immutable fields', async () => {
        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const provider = {
            ProviderType: 'Network',
            Entities: [targetEntityInfo],
            EntityByID: () => targetEntityInfo,
        } as Partial<IMetadataProvider> as IMetadataProvider;
        const user = makeUser();

        // Forging PreviousValue on create is denied
        const forgedCreate = buildServerSuggestion(provider, user, { PreviousValue: 'hacked' });
        expect(await forgedCreate.entity.Save()).toBe(false);
        expect(forgedCreate.results[0]?.Message).toMatch(/PreviousValue/);

        // Forging AppliedAt on update is denied
        const forgedUpdate = buildServerSuggestion(provider, user, {
            IsSaved: true,
            DirtyFields: new Set(['AppliedAt']),
        });
        expect(await forgedUpdate.entity.Save()).toBe(false);
        expect(forgedUpdate.results[0]?.Message).toMatch(/AppliedAt/);

        // Mutating SuggestionGroupID after create is denied even for the author
        const mutatedGroup = buildServerSuggestion(provider, user, {
            IsSaved: true,
            DirtyFields: new Set(['SuggestionGroupID']),
        });
        expect(await mutatedGroup.entity.Save()).toBe(false);
        expect(mutatedGroup.results[0]?.Message).toMatch(/immutable after creation/);

        // Mutating EvidencePassageRef after create is denied even for the author
        const mutatedEvidence = buildServerSuggestion(provider, user, {
            IsSaved: true,
            DirtyFields: new Set(['EvidencePassageRef']),
        });
        expect(await mutatedEvidence.entity.Save()).toBe(false);
        expect(mutatedEvidence.results[0]?.Message).toMatch(/immutable after creation/);
    });

    it('enforces Outcome state machine: gates Auto Applied behind trusted scope and runs Undo inside BeginEntityTransaction', async () => {
        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const hoursFieldState = { Name: 'HoursEstimated', Value: 5 };
        const targetRecord = {
            EntityInfo: targetEntityInfo,
            InnerLoad: vi.fn(async () => true),
            GetFieldByName: () => hoursFieldState,
            Save: vi.fn(async () => true),
            LatestResult: null,
        } as Partial<BaseEntity> as BaseEntity;

        const commitSpy = vi.fn(async () => {});
        const rollbackSpy = vi.fn(async () => {});
        const txScope: EntityTransactionScope = { Commit: commitSpy, Rollback: rollbackSpy, IsActive: true };
        const txProvider = {
            ProviderType: 'Network',
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => txScope),
            Entities: [targetEntityInfo],
            EntityByID: () => targetEntityInfo,
            GetEntityObject: vi.fn(async () => targetRecord),
        } as Partial<IMetadataProvider & IEntityDataProvider> as IMetadataProvider;

        const user = makeUser();

        // Untrusted Auto Applied is refused
        const untrustedAuto = buildServerSuggestion(txProvider, user, { Outcome: 'Auto Applied' });
        expect(await untrustedAuto.entity.Save()).toBe(false);
        expect(untrustedAuto.results[0]?.Message).toMatch(/server-trusted auto-apply/);

        // Trusted Auto Applied succeeds transactionally
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValueOnce(true)  // trusted Auto Applied
            .mockResolvedValueOnce(false) // Undo rollback test
            .mockResolvedValueOnce(true); // Undo commit test

        try {
            const trustedAuto = buildServerSuggestion(txProvider, user, {
                Outcome: 'Auto Applied',
                SuggestedValue: '9',
            });
            const autoSaved = await RunWithTrustedSuggestionAutoApply(trustedAuto.entity, () =>
                trustedAuto.entity.Save()
            );
            expect(autoSaved).toBe(true);
            expect(hoursFieldState.Value).toBe(9);
            expect(trustedAuto.state.PreviousValue).toBe('5');
            expect(commitSpy).toHaveBeenCalledTimes(1);

            // ADV-4: A different suggestion inside the trusted scope cannot inherit 'Auto Applied'
            const bystanderAuto = buildServerSuggestion(txProvider, user, {
                ID: '55555555-5555-4555-8555-555555555559',
                Outcome: 'Auto Applied',
                SuggestedValue: '99',
            });
            const bystanderSaved = await RunWithTrustedSuggestionAutoApply(trustedAuto.entity, () =>
                bystanderAuto.entity.Save()
            );
            expect(bystanderSaved).toBe(false);
            expect(bystanderAuto.results[0]?.Message).toMatch(/server-trusted auto-apply/);

            // ADV-2: Executing agent context cannot transition pending -> 'Accepted' directly
            const agentAcceptAttempt = buildServerSuggestion(txProvider, user, {
                IsSaved: true,
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '99',
            });
            const agentAccepted = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () => agentAcceptAttempt.entity.Save()
            );
            expect(agentAccepted).toBe(false);
            expect(agentAcceptAttempt.results[0]?.Message).toMatch(/Executing agents cannot accept/);

            // Undo rolls back when super.Save returns false (field currently holds 9 == SuggestedValue)
            const undoFail = buildServerSuggestion(txProvider, user, {
                IsSaved: true,
                PreviousOutcome: 'Auto Applied',
                Outcome: 'Undone',
                SuggestedValue: '9',
                PreviousValue: '5',
            });
            expect(await undoFail.entity.Save()).toBe(false);
            expect(rollbackSpy).toHaveBeenCalledTimes(1);

            // Undo commits when super.Save returns true
            hoursFieldState.Value = 9;
            const undoOk = buildServerSuggestion(txProvider, user, {
                IsSaved: true,
                PreviousOutcome: 'Accepted',
                Outcome: 'Undone',
                SuggestedValue: '9',
                PreviousValue: '5',
            });
            expect(await undoOk.entity.Save()).toBe(true);
            expect(hoursFieldState.Value).toBe(5);
            expect(commitSpy).toHaveBeenCalledTimes(2);

            // Rejected -> Undone is refused
            const invalidUndo = buildServerSuggestion(txProvider, user, {
                IsSaved: true,
                PreviousOutcome: 'Rejected',
                Outcome: 'Undone',
            });
            expect(await invalidUndo.entity.Save()).toBe(false);
            expect(invalidUndo.results[0]?.Message).toMatch(/cannot be changed to 'Undone'/);
        } finally {
            superSaveSpy.mockRestore();
        }
    });

    it('validates EvidenceEntityID/EvidenceRecordID pair, opaque EvidencePassageRef, AIPromptRunID ownership, and SuggestionGroupID same-record invariant', async () => {
        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const evidenceEntityInfo = makeEntityInfo(EVIDENCE_ENTITY_ID, 'MJ: Transcript Segments');
        const user = makeUser();

        const runViewMock = vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: AI Prompt Runs') {
                return {
                    Success: true,
                    Results: [{ ID: PROMPT_RUN_ID, UserID: OTHER_USER_ID, AgentID: null }],
                    RowCount: 1,
                    TotalRowCount: 1,
                };
            }
            if (params.EntityName === 'MJ: Field Suggestions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: '55555555-5555-4555-8555-999999999999',
                            LinkedEntityID: OTHER_ENTITY_ID,
                            LinkedRecordID: OTHER_RECORD_ID,
                            UserID: USER_ID,
                            Outcome: null,
                        },
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        });

        const dbProvider = {
            ProviderType: 'Database',
            Entities: [targetEntityInfo, evidenceEntityInfo],
            EntityByID: (id: string) =>
                id === TARGET_ENTITY_ID
                    ? targetEntityInfo
                    : id === EVIDENCE_ENTITY_ID
                      ? evidenceEntityInfo
                      : undefined,
            RunView: runViewMock,
        } as Partial<IMetadataProvider> as IMetadataProvider;

        // 1. Half-set evidence pair rejected
        const halfEvidence = buildServerSuggestion(dbProvider, user, {
            EvidenceEntityID: EVIDENCE_ENTITY_ID,
            EvidenceRecordID: null,
        });
        expect(await halfEvidence.entity.Save()).toBe(false);
        expect(halfEvidence.results[0]?.Message).toMatch(/both be specified or both be null/);

        // 2. Multiline quoted prose in EvidencePassageRef rejected
        const quoteProse = buildServerSuggestion(dbProvider, user, {
            EvidenceEntityID: EVIDENCE_ENTITY_ID,
            EvidenceRecordID: EVIDENCE_RECORD_ID,
            EvidencePassageRef: 'Line 1\nLine 2 quoted prose',
        });
        expect(await quoteProse.entity.Save()).toBe(false);
        expect(quoteProse.results[0]?.Message).toMatch(/positional locator/i);

        // 3. AIPromptRunID owned by another user rejected
        const wrongPromptRun = buildServerSuggestion(dbProvider, user, {
            AIPromptRunID: PROMPT_RUN_ID,
        });
        expect(await wrongPromptRun.entity.Save()).toBe(false);
        expect(wrongPromptRun.results[0]?.Message).toMatch(/belongs to a different user/);

        // 4. SuggestionGroupID targeting a different record rejected (even inside trusted group scope)
        const crossRecordGroup = buildServerSuggestion(dbProvider, user, {
            SuggestionGroupID: GROUP_ID,
        });
        const crossRecordSaved = await RunWithTrustedSuggestionGroup(GROUP_ID, () =>
            crossRecordGroup.entity.Save()
        );
        expect(crossRecordSaved).toBe(false);
        expect(crossRecordGroup.results[0]?.Message).toMatch(/must target the same entity record/);
    });

    it('permits Accept, Reject, and Undo for any authorized updater (including Database RLS), refuses users without Update/FLS/Update-RLS permission, and refuses agent self-accept even under SystemUser', async () => {
        const writableEntity = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks', { canUpdateEntity: true });
        const noEntityUpdateInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks', { canUpdateEntity: false });
        const flsDeniedInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks', {
            canUpdateEntity: true,
            deniedUpdate: true,
        });

        const hoursFieldState = { Name: 'HoursEstimated', Value: 4 as number | null };
        let targetUpdateRlsAllowed = true;
        const makeTargetRecord = (entityInfo: EntityInfo): BaseEntity => {
            const record: Partial<BaseEntity> & { LatestResult: { CompleteMessage: string; Message: string } | null } = {
                EntityInfo: entityInfo,
                InnerLoad: vi.fn(async () => true),
                GetFieldByName: (name: string) =>
                    name === 'HoursEstimated' ? (hoursFieldState as ReturnType<BaseEntity['GetFieldByName']>) : null,
                Save: vi.fn(async () => {
                    if (!targetUpdateRlsAllowed) {
                        record.LatestResult = {
                            CompleteMessage: 'Row-level security Update policy denied modification of this record.',
                            Message: 'Row-level security Update policy denied modification of this record.',
                        };
                        return false;
                    }
                    record.LatestResult = null;
                    return true;
                }),
                LatestResult: null,
            };
            return record as BaseEntity;
        };

        let rlsReadable = true;
        const commitSpy = vi.fn(async () => {});
        const rollbackSpy = vi.fn(async () => {});
        const txScope: EntityTransactionScope = { Commit: commitSpy, Rollback: rollbackSpy, IsActive: true };
        const makeDbProvider = (entityInfo: EntityInfo): IMetadataProvider =>
            ({
                ProviderType: 'Database',
                SupportsEntityTransactions: true,
                BeginEntityTransaction: vi.fn(async () => txScope),
                Entities: [entityInfo],
                EntityByID: (id: string) => (id === TARGET_ENTITY_ID ? entityInfo : undefined),
                GetEntityObject: vi.fn(async () => makeTargetRecord(entityInfo)),
                RunView: vi.fn(async () => ({
                    Success: true,
                    Results: rlsReadable ? [{ ID: TARGET_RECORD_ID }] : [],
                    RowCount: rlsReadable ? 1 : 0,
                    TotalRowCount: rlsReadable ? 1 : 0,
                })),
            }) as Partial<IMetadataProvider & IEntityDataProvider> as IMetadataProvider;

        const nonOwnerUpdater = makeUser(OTHER_USER_ID);
        const systemUser = { ID: '00000000-0000-4000-8000-000000000001', Name: 'System', Type: 'Owner' } as Partial<UserInfo> as UserInfo;
        const isSystemSpy = vi
            .spyOn(WellKnownUserSource.Instance, 'IsSystemUser')
            .mockImplementation((u) => u?.ID === systemUser.ID);
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);

        try {
            // 1. Positive control: non-owner user WITH Update permission & Database RLS access can Accept, Undo, AND Reject
            //    a suggestion authored by USER_ID
            rlsReadable = true;
            targetUpdateRlsAllowed = true;
            const authorizedAccept = buildServerSuggestion(makeDbProvider(writableEntity), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '9',
            });
            expect(await authorizedAccept.entity.Save()).toBe(true);
            expect(hoursFieldState.Value).toBe(9);
            expect(authorizedAccept.state.AppliedByUserID).toBe(OTHER_USER_ID);

            const authorizedUndo = buildServerSuggestion(makeDbProvider(writableEntity), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: 'Accepted',
                Outcome: 'Undone',
                SuggestedValue: '9',
                PreviousValue: '4',
            });
            expect(await authorizedUndo.entity.Save()).toBe(true);
            expect(hoursFieldState.Value).toBe(4);
            expect(authorizedUndo.state.UndoneByUserID).toBe(OTHER_USER_ID);

            const authorizedReject = buildServerSuggestion(makeDbProvider(writableEntity), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: null,
                Outcome: 'Rejected',
                SuggestedValue: '9',
            });
            expect(await authorizedReject.entity.Save()).toBe(true);
            expect(hoursFieldState.Value).toBe(4);
            expect(authorizedReject.state.IsResolved).toBe(true);
            expect(authorizedReject.state.ResolvedByUserID).toBe(OTHER_USER_ID);

            // 2. Target-record Database Read-RLS denial refuses Accept, Undo, AND Reject
            rlsReadable = false;
            const rlsDeniedAccept = buildServerSuggestion(makeDbProvider(writableEntity), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '9',
            });
            expect(await rlsDeniedAccept.entity.Save()).toBe(false);
            expect(rlsDeniedAccept.results[0]?.Message).toMatch(/access to the linked record|access to the target record/i);

            hoursFieldState.Value = 9;
            const rlsDeniedUndo = buildServerSuggestion(makeDbProvider(writableEntity), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: 'Accepted',
                Outcome: 'Undone',
                SuggestedValue: '9',
                PreviousValue: '4',
            });
            expect(await rlsDeniedUndo.entity.Save()).toBe(false);
            expect(rlsDeniedUndo.results[0]?.Message).toMatch(/access to the linked record|access to the target record/i);
            rlsReadable = true;

            // 2b. Target-record Update-RLS denial (user CAN read the target record, has Entity + FLS Update,
            //     but target record Save() is refused by Update RLS) rolls back and refuses BOTH Accept AND Undo
            targetUpdateRlsAllowed = false;
            commitSpy.mockClear();
            rollbackSpy.mockClear();
            hoursFieldState.Value = 4;
            const updateRlsDeniedAccept = buildServerSuggestion(makeDbProvider(writableEntity), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '9',
            });
            expect(await updateRlsDeniedAccept.entity.Save()).toBe(false);
            expect(updateRlsDeniedAccept.results[0]?.Message).toMatch(/Row-level security Update policy denied/i);
            expect(updateRlsDeniedAccept.state.AppliedByUserID).toBeNull();
            expect(rollbackSpy).toHaveBeenCalledTimes(1);
            expect(commitSpy).not.toHaveBeenCalled();

            hoursFieldState.Value = 9;
            const updateRlsDeniedUndo = buildServerSuggestion(makeDbProvider(writableEntity), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: 'Accepted',
                Outcome: 'Undone',
                SuggestedValue: '9',
                PreviousValue: '4',
            });
            expect(await updateRlsDeniedUndo.entity.Save()).toBe(false);
            expect(updateRlsDeniedUndo.results[0]?.Message).toMatch(/Row-level security Update policy denied/i);
            expect(updateRlsDeniedUndo.state.UndoneByUserID).toBeNull();
            expect(rollbackSpy).toHaveBeenCalledTimes(2);
            expect(commitSpy).not.toHaveBeenCalled();
            targetUpdateRlsAllowed = true;

            // 3. User WITHOUT entity Update permission is refused on Accept, Undo, AND Reject
            const noUpdateAccept = buildServerSuggestion(makeDbProvider(noEntityUpdateInfo), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '9',
            });
            expect(await noUpdateAccept.entity.Save()).toBe(false);
            expect(noUpdateAccept.results[0]?.Message).toMatch(/You do not have Update permission/i);

            const noUpdateUndo = buildServerSuggestion(makeDbProvider(noEntityUpdateInfo), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: 'Accepted',
                Outcome: 'Undone',
                SuggestedValue: '9',
                PreviousValue: '4',
            });
            expect(await noUpdateUndo.entity.Save()).toBe(false);
            expect(noUpdateUndo.results[0]?.Message).toMatch(/You do not have Update permission/i);

            const noUpdateReject = buildServerSuggestion(makeDbProvider(noEntityUpdateInfo), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: null,
                Outcome: 'Rejected',
                SuggestedValue: '9',
            });
            expect(await noUpdateReject.entity.Save()).toBe(false);
            expect(noUpdateReject.results[0]?.Message).toMatch(/You do not have Update permission/i);

            // 4. User WITHOUT FLS field Update permission is refused on Accept AND Undo
            const flsDeniedAccept = buildServerSuggestion(makeDbProvider(flsDeniedInfo), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '9',
            });
            expect(await flsDeniedAccept.entity.Save()).toBe(false);
            expect(flsDeniedAccept.results[0]?.Message).toMatch(/You do not have permission to update field/i);

            const flsDeniedUndo = buildServerSuggestion(makeDbProvider(flsDeniedInfo), nonOwnerUpdater, {
                IsSaved: true,
                UserID: USER_ID,
                PreviousOutcome: 'Accepted',
                Outcome: 'Undone',
                SuggestedValue: '9',
                PreviousValue: '4',
            });
            expect(await flsDeniedUndo.entity.Save()).toBe(false);
            expect(flsDeniedUndo.results[0]?.Message).toMatch(/You do not have permission to update field/i);

            // 5. Executing agent CANNOT accept its own suggestion (even as ContextUser with Update permission OR SystemUser)
            const agentOwnSuggestion = buildServerSuggestion(makeDbProvider(writableEntity), makeUser(USER_ID), {
                IsSaved: true,
                UserID: USER_ID,
                Source: 'Agent',
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '9',
            });
            const agentSelfAccepted = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () => agentOwnSuggestion.entity.Save()
            );
            expect(agentSelfAccepted).toBe(false);
            expect(agentOwnSuggestion.results[0]?.Message).toMatch(/Executing agents cannot accept field suggestions directly/i);

            const systemAgentSuggestion = buildServerSuggestion(makeDbProvider(writableEntity), systemUser, {
                IsSaved: true,
                UserID: USER_ID,
                Source: 'Agent',
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '9',
            });
            const systemAgentAccepted = await AgentUserPolicyEngine.Instance.RunWithExecutingAgentContext(
                AGENT_ID,
                () => systemAgentSuggestion.entity.Save()
            );
            expect(systemAgentAccepted).toBe(false);
            expect(systemAgentSuggestion.results[0]?.Message).toMatch(/Executing agents cannot accept field suggestions directly/i);
        } finally {
            isSystemSpy.mockRestore();
            superSaveSpy.mockRestore();
        }
    });

    it('enforces positions-only EvidencePassageRef, server-stamped SuggestionGroupID, non-oracle cross-user/null-author checks, TransactionVariable guards, and strict Delete auth', async () => {
        // Direct grammar checks for IsValidEvidencePassageRef
        for (const valid of [
            'seg:4',
            'seg:4-7',
            'char:0-120',
            'ms:12000-18500',
            '00:00:57-00:01:15',
            '01:02:03.500-01:02:10.250',
            't:00:00:57-00:01:15',
            'L12-L18',
            'page:2;line:10-14',
            'cell:B12',
            'CELL:A1:C5',
            'seg:4;char:0-42',
            EVIDENCE_RECORD_ID,
            `seg:${EVIDENCE_RECORD_ID}`,
        ]) {
            expect(IsValidEvidencePassageRef(valid), `expected valid ref: ${valid}`).toBe(true);
        }
        for (const invalid of [
            'The CEO confirmed the Q4 acquisition closes Friday at noon.',
            'Line 1\nLine 2 quoted prose',
            'seg:4 "quoted text"',
            'seg:secret_salary_250k',
            'char:100-50',
            '00:02:00-00:01:00',
            '00:99:99',
            'cell:B5:A1',
            'cell:A10:A2',
            'cell:A0',
            'L0',
            'page:0',
            'line:0',
            'row:0',
            'seg:1;seg:2;seg:3;seg:4;seg:5',
            `seg:${'1'.repeat(130)}`,
        ]) {
            expect(IsValidEvidencePassageRef(invalid), `expected invalid ref: ${invalid}`).toBe(false);
        }

        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const evidenceEntityInfo = makeEntityInfo(EVIDENCE_ENTITY_ID, 'MJ: Transcript Segments');
        const user = makeUser(USER_ID);
        const systemBootUser = { ID: '00000000-0000-4000-8000-000000000001', Type: 'Owner' } as unknown as UserInfo;

        let groupQueryResult: Array<{
            ID: string;
            LinkedEntityID: string;
            LinkedRecordID: string;
            UserID: string | null;
            Outcome: MJFieldSuggestionEntity['Outcome'];
        }> = [];
        const runViewSpy = vi.fn(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Transcript Segments') {
                return { Success: true, Results: [{ ID: EVIDENCE_RECORD_ID }], RowCount: 1, TotalRowCount: 1 };
            }
            if (params.EntityName === 'MJ: Field Suggestions') {
                return {
                    Success: true,
                    Results: groupQueryResult,
                    RowCount: groupQueryResult.length,
                    TotalRowCount: groupQueryResult.length,
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        });

        const dbProvider = {
            ProviderType: 'Database',
            CurrentUser: systemBootUser,
            Entities: [targetEntityInfo, evidenceEntityInfo],
            EntityByID: (id: string) =>
                id === TARGET_ENTITY_ID
                    ? targetEntityInfo
                    : id === EVIDENCE_ENTITY_ID
                      ? evidenceEntityInfo
                      : undefined,
            RunView: runViewSpy,
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);

        try {
            // 1. Single-line free-text excerpt in EvidencePassageRef rejected before any DB read
            const freeTextRef = buildServerSuggestion(dbProvider, user, {
                EvidenceEntityID: EVIDENCE_ENTITY_ID,
                EvidenceRecordID: EVIDENCE_RECORD_ID,
                EvidencePassageRef: 'The CEO confirmed the Q4 acquisition closes Friday at noon.',
            });
            expect(await freeTextRef.entity.Save()).toBe(false);
            expect(freeTextRef.results[0]?.Message).toMatch(/positional locator/i);
            expect(runViewSpy).not.toHaveBeenCalled();

            // 2. Orphan EvidencePassageRef without EvidenceEntityID/EvidenceRecordID rejected
            const orphanRef = buildServerSuggestion(dbProvider, user, {
                EvidenceEntityID: null,
                EvidenceRecordID: null,
                EvidencePassageRef: 'seg:4',
            });
            expect(await orphanRef.entity.Save()).toBe(false);
            expect(orphanRef.results[0]?.Message).toMatch(/requires both EvidenceEntityID and EvidenceRecordID/i);

            // 3. Whitespace-only SuggestionGroupID and AIPromptRunID rejected before any DB read
            runViewSpy.mockClear();
            const wsGroup = buildServerSuggestion(dbProvider, user, { SuggestionGroupID: '   ' });
            expect(await wsGroup.entity.Save()).toBe(false);
            expect(wsGroup.results[0]?.Message).toMatch(/valid UUID/i);
            const wsPrompt = buildServerSuggestion(dbProvider, user, { AIPromptRunID: '   ' });
            expect(await wsPrompt.entity.Save()).toBe(false);
            expect(wsPrompt.results[0]?.Message).toMatch(/valid UUID/i);
            expect(runViewSpy).not.toHaveBeenCalled();

            // 4. Valid positional EvidencePassageRef paired with readable evidence record succeeds
            const validRef = buildServerSuggestion(dbProvider, user, {
                EvidenceEntityID: EVIDENCE_ENTITY_ID,
                EvidenceRecordID: EVIDENCE_RECORD_ID,
                EvidencePassageRef: '00:00:57-00:01:15',
            });
            expect(await validRef.entity.Save()).toBe(true);

            // 5. Untrusted client-supplied SuggestionGroupID rejected BEFORE any DB query
            runViewSpy.mockClear();
            const clientForgedGroup = buildServerSuggestion(dbProvider, user, {
                SuggestionGroupID: GROUP_ID,
            });
            expect(await clientForgedGroup.entity.Save()).toBe(false);
            expect(clientForgedGroup.results[0]?.Message).toMatch(/server-stamped/i);
            expect(runViewSpy).not.toHaveBeenCalled();

            // 6. Server-trusted RunWithTrustedSuggestionGroup stamps empty SuggestionGroupID & blocks mismatch
            const stampedGroup = buildServerSuggestion(dbProvider, user, { SuggestionGroupID: null });
            const stampedOk = await RunWithTrustedSuggestionGroup(GROUP_ID, () => stampedGroup.entity.Save());
            expect(stampedOk).toBe(true);
            expect(stampedGroup.state.SuggestionGroupID).toBe(GROUP_ID);

            const mismatchedGroup = buildServerSuggestion(dbProvider, user, {
                SuggestionGroupID: '66666666-6666-4666-8666-666666666669',
            });
            const mismatchOk = await RunWithTrustedSuggestionGroup(GROUP_ID, () => mismatchedGroup.entity.Save());
            expect(mismatchOk).toBe(false);
            expect(mismatchedGroup.results[0]?.Message).toMatch(/does not match the active server-stamped/i);

            // 7. Cross-user AND null-author group collisions return uniform non-oracle refusal
            groupQueryResult = [
                {
                    ID: '55555555-5555-4555-8555-999999999998',
                    LinkedEntityID: OTHER_ENTITY_ID,
                    LinkedRecordID: OTHER_RECORD_ID,
                    UserID: OTHER_USER_ID,
                    Outcome: 'Accepted',
                },
            ];
            const crossUserDiffRec = buildServerSuggestion(dbProvider, user, { SuggestionGroupID: GROUP_ID });
            expect(await RunWithTrustedSuggestionGroup(GROUP_ID, () => crossUserDiffRec.entity.Save())).toBe(false);

            groupQueryResult = [
                {
                    ID: '55555555-5555-4555-8555-999999999997',
                    LinkedEntityID: TARGET_ENTITY_ID,
                    LinkedRecordID: TARGET_RECORD_ID,
                    UserID: null,
                    Outcome: 'Accepted',
                },
            ];
            const nullAuthorGroup = buildServerSuggestion(dbProvider, user, { SuggestionGroupID: GROUP_ID });
            expect(await RunWithTrustedSuggestionGroup(GROUP_ID, () => nullAuthorGroup.entity.Save())).toBe(false);
            expect(crossUserDiffRec.results[0]?.Message).toBe(nullAuthorGroup.results[0]?.Message);
            expect(nullAuthorGroup.results[0]?.Message).toMatch(/not available for this record and user/i);

            // 8. TransactionVariable ('Use') on Create, Update, and IS-A parent is refused
            const createTxVar = buildServerSuggestion(dbProvider, user, {});
            createTxVar.state.TransactionGroup = {
                Variables: [{ EntityObject: createTxVar.entity, Type: 'Use', FieldName: 'SuggestionGroupID' }],
            };
            expect(await createTxVar.entity.Save()).toBe(false);
            expect(createTxVar.results[0]?.Message).toMatch(/TransactionVariable/i);

            const updateTxVar = buildServerSuggestion(dbProvider, user, { IsSaved: true });
            updateTxVar.state.TransactionGroup = {
                Variables: [{ EntityObject: updateTxVar.entity, Type: 'Use', FieldName: 'Outcome' }],
            };
            expect(await updateTxVar.entity.Save()).toBe(false);
            expect(updateTxVar.results[0]?.Message).toMatch(/TransactionVariable/i);

            const fakeParent = {} as BaseEntity & { TransactionGroup?: GuardedTransactionGroup | null };
            fakeParent.TransactionGroup = {
                Variables: [{ EntityObject: fakeParent, Type: 'Use', FieldName: 'AnchorKey' }],
            };
            const parentTxVar = buildServerSuggestion(dbProvider, user, { IsSaved: true, ISAParent: fakeParent });
            expect(await parentTxVar.entity.Save()).toBe(false);
            expect(parentTxVar.results[0]?.Message).toMatch(/TransactionVariable/i);

            // Direct MJConversationEntityServer anchor TransactionVariable guard (including via ISAChild MJCommentEntityServer)
            const conv = Object.create(MJConversationEntityServer.prototype) as MJConversationEntityServer;
            const convTxGroup: GuardedTransactionGroup = {
                Variables: [{ EntityObject: conv, Type: 'Use', FieldName: 'AnchorMetadata' }],
            };
            Object.defineProperties(conv, {
                IsSaved: { get: () => true },
                AnchorType: { get: () => 'Field' },
                LinkedEntityID: { get: () => TARGET_ENTITY_ID },
                LinkedRecordID: { get: () => TARGET_RECORD_ID },
                ContextCurrentUser: { get: () => user },
                TransactionGroup: { get: () => convTxGroup },
                ISAParent: { get: () => null },
                ISAChild: { get: () => null },
                RootEntity: { get: () => null },
                GetFieldByName: { value: () => null },
            });
            const superValidateSpy = vi
                .spyOn(Object.getPrototypeOf(MJConversationEntityServer.prototype) as BaseEntity, 'Validate')
                .mockReturnValue({ Success: true, Errors: [] });
            try {
                const convVal = conv.Validate();
                expect(convVal.Success).toBe(false);
                expect(convVal.Errors.some((e) => /TransactionVariable/i.test(e.Message))).toBe(true);

                // MJCommentEntityServer Create (CommentTypeID) and Update (ID) TransactionVariable tampering refused
                const commentCreateResults: Array<{ Message: string }> = [];
                const commentCreate = Object.create(MJCommentEntityServer.prototype) as MJCommentEntityServer;
                let createTypeId: string | null = BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT;
                let createCommentTypeId: string | null = BUILT_IN_COMMENT_TYPE_IDS.COMMENT;
                const commentCreateTxGroup: GuardedTransactionGroup = {
                    Variables: [{ EntityObject: commentCreate, Type: 'Use', FieldName: 'CommentTypeID' }],
                };
                Object.defineProperties(commentCreate, {
                    IsSaved: { get: () => false },
                    TypeID: { get: () => createTypeId, set: (v: string | null) => { createTypeId = v; } },
                    CommentTypeID: { get: () => createCommentTypeId, set: (v: string | null) => { createCommentTypeId = v; } },
                    AnchorType: { get: () => 'Record' },
                    LinkedEntityID: { get: () => TARGET_ENTITY_ID },
                    ContextCurrentUser: { get: () => user },
                    ProviderToUse: { get: () => dbProvider },
                    TransactionGroup: { get: () => commentCreateTxGroup },
                    ISAParent: { get: () => null },
                    ISAChild: { get: () => null },
                    RootEntity: { get: () => null },
                    RegisterResultHistoryEntry: { value: (entry: { Message: string }) => commentCreateResults.push(entry) },
                });
                expect(await commentCreate.Save()).toBe(false);
                expect(commentCreateResults[0]?.Message).toMatch(/TransactionVariable/i);

                const commentUpdateResults: Array<{ Message: string }> = [];
                const commentUpdate = Object.create(MJCommentEntityServer.prototype) as MJCommentEntityServer;
                let updateTypeId: string | null = BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT;
                let updateCommentTypeId: string | null = BUILT_IN_COMMENT_TYPE_IDS.COMMENT;
                const commentUpdateTxGroup: GuardedTransactionGroup = {
                    Variables: [{ EntityObject: commentUpdate, Type: 'Use', FieldName: 'ID' }],
                };
                Object.defineProperties(commentUpdate, {
                    IsSaved: { get: () => true },
                    TypeID: { get: () => updateTypeId, set: (v: string | null) => { updateTypeId = v; } },
                    CommentTypeID: { get: () => updateCommentTypeId, set: (v: string | null) => { updateCommentTypeId = v; } },
                    AnchorType: { get: () => 'Record' },
                    LinkedEntityID: { get: () => TARGET_ENTITY_ID },
                    ContextCurrentUser: { get: () => user },
                    ProviderToUse: { get: () => dbProvider },
                    TransactionGroup: { get: () => commentUpdateTxGroup },
                    ISAParent: { get: () => null },
                    ISAChild: { get: () => null },
                    RootEntity: { get: () => null },
                    RegisterResultHistoryEntry: { value: (entry: { Message: string }) => commentUpdateResults.push(entry) },
                });
                expect(await commentUpdate.Save()).toBe(false);
                expect(commentUpdateResults[0]?.Message).toMatch(/TransactionVariable/i);

                // Parent MJConversationEntityServer.Validate() sees Use variable attached to ISAChild MJCommentEntityServer
                const parentWithChildTx = Object.create(MJConversationEntityServer.prototype) as MJConversationEntityServer;
                Object.defineProperties(parentWithChildTx, {
                    IsSaved: { get: () => true },
                    AnchorType: { get: () => 'Field' },
                    LinkedEntityID: { get: () => TARGET_ENTITY_ID },
                    LinkedRecordID: { get: () => TARGET_RECORD_ID },
                    ContextCurrentUser: { get: () => user },
                    TransactionGroup: { get: () => null },
                    ISAParent: { get: () => null },
                    ISAChild: { get: () => commentUpdate },
                    RootEntity: { get: () => null },
                    GetFieldByName: { value: () => null },
                });
                const parentChildVal = parentWithChildTx.Validate();
                expect(parentChildVal.Success).toBe(false);
                expect(parentChildVal.Errors.some((e) => /TransactionVariable/i.test(e.Message))).toBe(true);
            } finally {
                superValidateSpy.mockRestore();
            }

            // 9. Database provider with missing ContextCurrentUser fails closed; null-UserID and ReplayOnly Delete() also refuse non-authors
            const noUserSave = buildServerSuggestion(dbProvider, null, {});
            expect(await noUserSave.entity.Save()).toBe(false);
            expect(noUserSave.results[0]?.Message).toMatch(/authenticated user context is required/i);
            expect(await noUserSave.entity.Delete()).toBe(false);
            expect(noUserSave.results[1]?.Message).toMatch(/authenticated user context is required/i);

            const nullOwnerDelete = buildServerSuggestion(dbProvider, user, { UserID: null });
            expect(await nullOwnerDelete.entity.Delete()).toBe(false);
            expect(nullOwnerDelete.results[0]?.Message).toMatch(/Only the author or a system administrator/i);

            const replayOnlyDelete = buildServerSuggestion(dbProvider, user, { UserID: OTHER_USER_ID });
            expect(await replayOnlyDelete.entity.Delete({ ReplayOnly: true })).toBe(false);
            expect(replayOnlyDelete.results[0]?.Message).toMatch(/Only the author or a system administrator/i);
        } finally {
            superSaveSpy.mockRestore();
        }
    });

    it('allows saving existing legacy rows with free-text EvidencePassageRef or half-set evidence pair when only Status or Outcome changes, while still rejecting dirty evidence edits', async () => {
        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const hoursFieldState = { Name: 'HoursEstimated', Value: 4 as number | null };
        const targetRecord = {
            EntityInfo: targetEntityInfo,
            InnerLoad: vi.fn(async () => true),
            GetFieldByName: (name: string) =>
                name === 'HoursEstimated' ? (hoursFieldState as ReturnType<BaseEntity['GetFieldByName']>) : null,
            Save: vi.fn(async () => true),
            LatestResult: null,
        } as Partial<BaseEntity> as BaseEntity;

        const provider = {
            ProviderType: 'Network',
            Entities: [targetEntityInfo],
            EntityByID: (id: string) => (id === TARGET_ENTITY_ID ? targetEntityInfo : undefined),
            GetEntityObject: vi.fn(async () => targetRecord),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const user = makeUser(USER_ID);
        const superValidateSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'Validate')
            .mockReturnValue({ Success: true, Errors: [] });
        const superValidateAsyncSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'ValidateAsync')
            .mockResolvedValue({ Success: true, Errors: [] });
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);

        try {
            // 1. Legacy saved row with free-text EvidencePassageRef and only Status changed passes Validate, ValidateAsync, and Save
            const legacyStatusOnly = buildServerSuggestion(provider, user, {
                IsSaved: true,
                EvidenceEntityID: EVIDENCE_ENTITY_ID,
                EvidenceRecordID: EVIDENCE_RECORD_ID,
                EvidencePassageRef: 'The CEO confirmed Q4 closes Friday at noon.',
                Status: 'Archived',
                DirtyFields: new Set(['Status']),
            });
            expect(legacyStatusOnly.entity.Validate().Success).toBe(true);
            expect((await legacyStatusOnly.entity.ValidateAsync()).Success).toBe(true);
            expect(await legacyStatusOnly.entity.Save()).toBe(true);

            // 2. Legacy saved row with free-text EvidencePassageRef can still be Accepted, Rejected, and Undone
            const legacyAccept = buildServerSuggestion(provider, user, {
                IsSaved: true,
                EvidenceEntityID: EVIDENCE_ENTITY_ID,
                EvidenceRecordID: EVIDENCE_RECORD_ID,
                EvidencePassageRef: 'Legacy quoted prose excerpt',
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '9',
            });
            expect(legacyAccept.entity.Validate().Success).toBe(true);
            expect(await legacyAccept.entity.Save()).toBe(true);
            expect(hoursFieldState.Value).toBe(9);

            const legacyUndo = buildServerSuggestion(provider, user, {
                IsSaved: true,
                EvidenceEntityID: EVIDENCE_ENTITY_ID,
                EvidenceRecordID: EVIDENCE_RECORD_ID,
                EvidencePassageRef: 'Legacy quoted prose excerpt',
                PreviousOutcome: 'Accepted',
                Outcome: 'Undone',
                SuggestedValue: '9',
                PreviousValue: '4',
            });
            expect(legacyUndo.entity.Validate().Success).toBe(true);
            expect(await legacyUndo.entity.Save()).toBe(true);
            expect(hoursFieldState.Value).toBe(4);

            const legacyReject = buildServerSuggestion(provider, user, {
                IsSaved: true,
                EvidenceEntityID: EVIDENCE_ENTITY_ID,
                EvidenceRecordID: EVIDENCE_RECORD_ID,
                EvidencePassageRef: 'Legacy quoted prose excerpt',
                PreviousOutcome: null,
                Outcome: 'Rejected',
            });
            expect(legacyReject.entity.Validate().Success).toBe(true);
            expect(await legacyReject.entity.Save()).toBe(true);

            // 3. Legacy saved row with half-set evidence pair passes when only Status changes
            const legacyHalfEvidence = buildServerSuggestion(provider, user, {
                IsSaved: true,
                EvidenceEntityID: EVIDENCE_ENTITY_ID,
                EvidenceRecordID: null,
                Status: 'Archived',
                DirtyFields: new Set(['Status']),
            });
            expect(legacyHalfEvidence.entity.Validate().Success).toBe(true);
            expect(await legacyHalfEvidence.entity.Save()).toBe(true);

            // 4. Dirtying EvidencePassageRef or EvidenceEntityID on an existing row STILL enforces strict validation
            const dirtyPassage = buildServerSuggestion(provider, user, {
                IsSaved: true,
                EvidenceEntityID: EVIDENCE_ENTITY_ID,
                EvidenceRecordID: EVIDENCE_RECORD_ID,
                EvidencePassageRef: 'Edited free text prose',
                DirtyFields: new Set(['EvidencePassageRef']),
            });
            const dirtyPassageVal = dirtyPassage.entity.Validate();
            expect(dirtyPassageVal.Success).toBe(false);
            expect(dirtyPassageVal.Errors.some((e) => /positional locator/i.test(e.Message))).toBe(true);

            const dirtyHalfEvidence = buildServerSuggestion(provider, user, {
                IsSaved: true,
                EvidenceEntityID: EVIDENCE_ENTITY_ID,
                EvidenceRecordID: null,
                DirtyFields: new Set(['EvidenceEntityID']),
            });
            const dirtyHalfVal = dirtyHalfEvidence.entity.Validate();
            expect(dirtyHalfVal.Success).toBe(false);
            expect(dirtyHalfVal.Errors.some((e) => /both be specified or both be null/i.test(e.Message))).toBe(true);
        } finally {
            superSaveSpy.mockRestore();
            superValidateAsyncSpy.mockRestore();
            superValidateSpy.mockRestore();
        }
    });

    it('P6a: scopes field suggestion in-flight authorization strictly to AsyncLocalStorage and exact entity chain so concurrent async contexts cannot inherit it', async () => {
        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const hoursFieldState = { Name: 'HoursEstimated', Value: 4 as number | null };
        const authorUser = makeUser(OTHER_USER_ID);
        const reviewerUser = makeUser(USER_ID);
        const concurrentUser = makeUser('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

        let releaseAcceptTargetSave!: () => void;
        let markAcceptTargetSaveEntered!: () => void;
        const acceptTargetSaveEntered = new Promise<void>((resolve) => {
            markAcceptTargetSaveEntered = resolve;
        });
        const acceptTargetSaveGate = new Promise<void>((resolve) => {
            releaseAcceptTargetSave = resolve;
        });

        const targetRecord = {
            EntityInfo: targetEntityInfo,
            InnerLoad: vi.fn(async () => true),
            GetFieldByName: (name: string) =>
                name === 'HoursEstimated' ? (hoursFieldState as ReturnType<BaseEntity['GetFieldByName']>) : null,
            Save: vi.fn(async () => {
                markAcceptTargetSaveEntered();
                await acceptTargetSaveGate;
                return true;
            }),
            LatestResult: null,
        } as Partial<BaseEntity> as BaseEntity;

        const dbProvider = {
            ProviderType: 'Database',
            Entities: [targetEntityInfo],
            EntityByID: (id: string) => (id === TARGET_ENTITY_ID ? targetEntityInfo : undefined),
            GetEntityObject: vi.fn(async () => targetRecord),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [{ ID: TARGET_RECORD_ID }],
            })),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const buildSavedConversation = (actingUser: UserInfo): {
            conv: MJConversationEntityServer;
            results: Array<{ Message: string }>;
        } => {
            const conv = Object.create(MJConversationEntityServer.prototype) as MJConversationEntityServer;
            const convResults: Array<{ Message: string }> = [];
            Object.defineProperties(conv, {
                ID: { get: () => SUGGESTION_ID },
                IsSaved: { get: () => true },
                TypeID: { get: () => BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT, set: () => undefined },
                UserID: { get: () => authorUser.ID },
                ParentID: { get: () => null },
                LinkedEntityID: { get: () => null },
                LinkedRecordID: { get: () => null },
                AnchorType: { get: () => null },
                AnchorKey: { get: () => null },
                AnchorMetadata: { get: () => null },
                AnchorMetadataObject: { get: () => null },
                ProviderToUse: { get: () => dbProvider },
                ContextCurrentUser: { get: () => actingUser },
                GetFieldByName: {
                    value: (name: string) => {
                        if (name === 'UserID') {
                            return { Name: 'UserID', OldValue: authorUser.ID, Value: authorUser.ID, Dirty: false };
                        }
                        if (name === 'Name') {
                            return { Name: 'Name', OldValue: 'Original', Value: 'Updated', Dirty: true };
                        }
                        return null;
                    },
                },
                RegisterResultHistoryEntry: {
                    value: (entry: { Message: string }) => {
                        convResults.push(entry);
                    },
                },
            });
            return { conv, results: convResults };
        };

        const authorizedParentConv = buildSavedConversation(reviewerUser);
        const unrelatedConcurrentConv = buildSavedConversation(concurrentUser);

        const { entity: suggestion } = buildServerSuggestion(dbProvider, reviewerUser, {
            ID: SUGGESTION_ID,
            IsSaved: true,
            UserID: authorUser.ID,
            PreviousOutcome: null,
            Outcome: 'Accepted',
            SuggestedValue: '10',
            ISAParent: authorizedParentConv.conv,
        });

        const permEngineStub = {
            Config: vi.fn(async () => true),
            Permissions: [],
        } as unknown as ResourcePermissionEngine;
        const permEngineSpy = vi
            .spyOn(ResourcePermissionEngine, 'GetProviderInstance')
            .mockReturnValue(permEngineStub);
        const convSuperSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJConversationEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);
        const suggestionSuperSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'Save')
            .mockImplementation(async () => authorizedParentConv.conv.Save());

        try {
            // Start Context A (legitimate reviewer accept), which pauses inside targetRecord.Save()
            const acceptPromise = suggestion.Save();
            await acceptTargetSaveEntered;

            // Context B: an unrelated concurrent async context saving the SAME conversation ID
            // while Context A is mid-accept MUST be refused (must NOT inherit Context A's in-flight state).
            const concurrentSaved = await new Promise<boolean>((resolve, reject) => {
                setImmediate(() => {
                    unrelatedConcurrentConv.conv.Save().then(resolve, reject);
                });
            });
            expect(concurrentSaved).toBe(false);
            expect(unrelatedConcurrentConv.results[0]?.Message).toMatch(/do not have permission to edit this conversation/i);

            // Resume Context A: its own authorized IS-A parent conversation save MUST succeed.
            releaseAcceptTargetSave();
            expect(await acceptPromise).toBe(true);
            expect(authorizedParentConv.results).toHaveLength(0);
            expect(hoursFieldState.Value).toBe(10);
        } finally {
            suggestionSuperSaveSpy.mockRestore();
            convSuperSaveSpy.mockRestore();
            permEngineSpy.mockRestore();
        }
    });

    it('P6b: refuses Auto Applied transitions for an executing agent under SystemUser without trusted auto-apply scope, while allowing trusted scope', async () => {
        const targetEntityInfo = makeEntityInfo(TARGET_ENTITY_ID, 'MJ: Tasks');
        const hoursFieldState = { Name: 'HoursEstimated', Value: 4 as number | null };
        const systemUser = makeUser('cccccccc-cccc-4ccc-8ccc-cccccccccccc');

        const targetRecord = {
            EntityInfo: targetEntityInfo,
            InnerLoad: vi.fn(async () => true),
            GetFieldByName: (name: string) =>
                name === 'HoursEstimated' ? (hoursFieldState as ReturnType<BaseEntity['GetFieldByName']>) : null,
            Save: vi.fn(async () => true),
            LatestResult: null,
        } as Partial<BaseEntity> as BaseEntity;

        const provider = {
            ProviderType: 'Database',
            Entities: [targetEntityInfo],
            EntityByID: (id: string) => (id === TARGET_ENTITY_ID ? targetEntityInfo : undefined),
            GetEntityObject: vi.fn(async () => targetRecord),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [{ ID: TARGET_RECORD_ID }],
            })),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const isSystemSpy = vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(true);
        const activeAgentSpy = vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActiveExecutingAgentID').mockReturnValue(AGENT_ID);
        const superSaveSpy = vi
            .spyOn(Object.getPrototypeOf(MJFieldSuggestionEntityServer.prototype) as BaseEntity, 'Save')
            .mockResolvedValue(true);

        try {
            // 1. Pending -> 'Auto Applied' by an executing agent under SystemUser WITHOUT trusted scope MUST be refused
            const pendingAutoApply = buildServerSuggestion(provider, systemUser, {
                IsSaved: true,
                PreviousOutcome: null,
                Outcome: 'Auto Applied',
                SuggestedValue: '9',
            });
            expect(await pendingAutoApply.entity.Save()).toBe(false);
            expect(pendingAutoApply.results[0]?.Message).toMatch(/server-trusted auto-apply policy evaluation/i);

            // 2. Create with Outcome = 'Auto Applied' by an executing agent under SystemUser WITHOUT trusted scope MUST be refused
            const createAutoApply = buildServerSuggestion(provider, systemUser, {
                IsSaved: false,
                PreviousOutcome: null,
                Outcome: 'Auto Applied',
                SuggestedValue: '9',
            });
            expect(await createAutoApply.entity.Save()).toBe(false);
            expect(createAutoApply.results[0]?.Message).toMatch(/server-trusted auto-apply policy evaluation/i);

            // 3. Create with Outcome = 'Accepted' by an executing agent under SystemUser MUST be refused
            const createAccepted = buildServerSuggestion(provider, systemUser, {
                IsSaved: false,
                PreviousOutcome: null,
                Outcome: 'Accepted',
                SuggestedValue: '9',
            });
            expect(await createAccepted.entity.Save()).toBe(false);

            // 4. Legitimate trusted auto-apply scope MUST succeed even while executing agent + SystemUser are active
            const trustedPendingAutoApply = buildServerSuggestion(provider, systemUser, {
                IsSaved: true,
                PreviousOutcome: null,
                Outcome: 'Auto Applied',
                SuggestedValue: '9',
            });
            const trustedSaved = await RunWithTrustedSuggestionAutoApply(trustedPendingAutoApply.entity, () =>
                trustedPendingAutoApply.entity.Save()
            );
            expect(trustedSaved).toBe(true);
            expect(hoursFieldState.Value).toBe(9);
        } finally {
            superSaveSpy.mockRestore();
            activeAgentSpy.mockRestore();
            isSystemSpy.mockRestore();
        }
    });
});
