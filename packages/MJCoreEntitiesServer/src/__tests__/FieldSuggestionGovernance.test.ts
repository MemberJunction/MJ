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
} from '@memberjunction/core';
import {
    BUILT_IN_COMMENT_TYPE_IDS,
    BUILT_IN_CONVERSATION_TYPE_IDS,
    MJFieldSuggestionEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import {
    FieldSuggestionCommentDriver,
    IsSuggestionUndoInFlight,
    RunWithTrustedSuggestionAutoApply,
    RunWithTrustedSuggestionSource,
} from '../custom/ConversationAndCommentDrivers';
import { MJFieldSuggestionEntityServer } from '../custom/MJFieldSuggestionEntityServer.server';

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

function makeEntityInfo(id: string, name: string, opts?: { allowsNullHours?: boolean; deniedUpdate?: boolean }): EntityInfo {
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
        CheckPermissions: () => true,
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
    DirtyFields: Set<string>;
}

function buildServerSuggestion(
    provider: IMetadataProvider,
    user: UserInfo,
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
        UserID: user.ID,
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
        SuggestionGroupID: { get: () => state.SuggestionGroupID },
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
        ISAParent: { get: () => null },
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
            EvidencePassageRef: 'Line 1\nLine 2 quoted prose',
        });
        expect(await quoteProse.entity.Save()).toBe(false);
        expect(quoteProse.results[0]?.Message).toMatch(/single-line reference/);

        // 3. AIPromptRunID owned by another user rejected
        const wrongPromptRun = buildServerSuggestion(dbProvider, user, {
            AIPromptRunID: PROMPT_RUN_ID,
        });
        expect(await wrongPromptRun.entity.Save()).toBe(false);
        expect(wrongPromptRun.results[0]?.Message).toMatch(/belongs to a different user/);

        // 4. SuggestionGroupID targeting a different record rejected
        const crossRecordGroup = buildServerSuggestion(dbProvider, user, {
            SuggestionGroupID: GROUP_ID,
        });
        expect(await crossRecordGroup.entity.Save()).toBe(false);
        expect(crossRecordGroup.results[0]?.Message).toMatch(/must target the same entity record/);
    });
});
