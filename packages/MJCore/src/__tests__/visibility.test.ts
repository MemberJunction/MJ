import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    BaseVisibilityRule,
    ClearVisibilityAuditSinks,
    FormatVisibilityNodeKey,
    MAX_VISIBILITY_DEPTH,
    RegisterVisibilityAuditSink,
    ResolveVisibility,
    type EntityInfo,
    type IMetadataProvider,
    type RunView,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
    type VisibilityAuditEvent,
    type VisibilityRuleContext,
    type VisibilityRuleInput,
    type VisibilityRuleOutcome,
} from '../index';
import { RegisterClass } from '@memberjunction/global';

function makeUser(id: string, isActive = true): UserInfo {
    return { ID: id, Name: `User ${id}`, Email: `${id}@example.com`, IsActive: isActive, UserRoles: [] } as unknown as UserInfo;
}

function makeEntity(opts: {
    Name: string;
    ID: string;
    ParentID?: string | null;
    CanReadFor?: Record<string, boolean>;
    DeniedFieldsFor?: Record<string, string[]>;
    NameField?: string;
    PrimaryKeys?: string[];
}): EntityInfo {
    const pks = (opts.PrimaryKeys ?? ['ID']).map((Name) => ({ Name }));
    return {
        Name: opts.Name,
        ID: opts.ID,
        ParentID: opts.ParentID ?? null,
        PrimaryKeys: pks,
        FirstPrimaryKey: pks[0],
        NameField: opts.NameField ? { Name: opts.NameField } : { Name: 'Name' },
        GetUserPermisions: (u: UserInfo) => ({ CanRead: opts.CanReadFor?.[u.ID] ?? true }),
        GetEffectiveRowFilterWhereClause: () => '',
        IsFieldReadableByUser: (fieldName: string, u: UserInfo) => {
            const denied = opts.DeniedFieldsFor?.[u.ID] ?? [];
            return !denied.some((d) => d.toLowerCase() === fieldName.toLowerCase());
        },
    } as unknown as EntityInfo;
}

type FakeRow = Record<string, string | number | boolean | null>;

function createFakeEnv(
    entities: EntityInfo[],
    tables: Record<string, FakeRow[]>,
    hiddenKeysByUser: Record<string, string[]> = {},
): { provider: IMetadataProvider; runViewFactory: () => RunView } {
    const byName = new Map(entities.map((e) => [e.Name, e]));
    const byId = new Map(entities.map((e) => [e.ID, e]));
    const provider = {
        EntityByName: (name: string) => byName.get(name),
        EntityByID: (id: string) => byId.get(id),
        Entities: entities,
        ProviderType: 'Network',
        AuditLogTypes: [],
    } as unknown as IMetadataProvider;

    const executeOne = async <T = FakeRow>(params: RunViewParams, user?: UserInfo): Promise<RunViewResult<T>> => {
        const entityName = params.EntityName ?? '';
        const hidden = new Set((user ? hiddenKeysByUser[user.ID] ?? [] : []).map((k) => k.toLowerCase()));
        let rows = (tables[entityName] ?? []).filter((r) => !hidden.has(`${entityName}|${String(r['ID'] ?? '')}`.toLowerCase()));
        const filter = String(params.ExtraFilter ?? '');
        const inMatch = /IN\s*\(([^)]*)\)/i.exec(filter);
        if (inMatch) {
            const ids = Array.from(inMatch[1].matchAll(/'([^']*)'/g), (m) => m[1].toLowerCase());
            rows = rows.filter((r) => ids.includes(String(r['ID'] ?? '').toLowerCase()));
        }
        return {
            Success: true,
            Results: rows as T[],
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };
    };

    const runView = {
        RunView: executeOne,
        RunViews: async <T = FakeRow>(list: RunViewParams[], user?: UserInfo) => Promise.all(list.map((p) => executeOne<T>(p, user))),
    } as unknown as RunView;

    return { provider, runViewFactory: () => runView };
}

@RegisterClass(BaseVisibilityRule, 'Test: Custom Restricted')
export class CustomRestrictedRule extends BaseVisibilityRule {
    public override get DecidingStep() {
        return 'RecordPermission' as const;
    }
    public async Evaluate(nodes: readonly VisibilityRuleInput[], ctx: VisibilityRuleContext): Promise<Map<string, VisibilityRuleOutcome>> {
        const out = new Map<string, VisibilityRuleOutcome>();
        for (const n of nodes) {
            if (n.CanonicalRecordID === 'throw-id') {
                throw new Error('rule exploded');
            }
            if (n.CanonicalRecordID === 'omit-id') {
                continue; // omitted -> must fail closed
            }
            if (n.CanonicalRecordID === 'redact-id') {
                out.set(n.Key, { Outcome: 'Redacted', DecidingStep: 'RecordPermission', Reason: 'partial access' });
            } else if (ctx.Principals.some((p) => p.ID === 'u-blocked')) {
                out.set(n.Key, { Outcome: 'Hidden', DecidingStep: 'AudienceIntersection' });
            } else {
                out.set(n.Key, { Outcome: 'Allowed', DecidingStep: 'Allowed' });
            }
        }
        return out;
    }
}

describe('ResolveVisibility (U3 / D6 core unified visibility resolver)', () => {
    const alice = makeUser('u-alice');
    const bob = makeUser('u-bob');
    const blocked = makeUser('u-blocked');
    const inactive = makeUser('u-inactive', false);
    const auditEvents: VisibilityAuditEvent[] = [];

    beforeEach(() => {
        ClearVisibilityAuditSinks();
        auditEvents.length = 0;
        RegisterVisibilityAuditSink((ev) => {
            auditEvents.push(ev);
        });
    });

    afterEach(() => {
        ClearVisibilityAuditSinks();
        vi.restoreAllMocks();
    });

    it('enforces entity CanRead, RLS, audience intersection, and emits one batched VisibilityAuditEvent', async () => {
        const docsEntity = makeEntity({ Name: 'Test: Docs', ID: 'e-docs', CanReadFor: { 'u-alice': true, 'u-bob': true } });
        const { provider, runViewFactory } = createFakeEnv(
            [docsEntity],
            { 'Test: Docs': [{ ID: 'd-pub' }, { ID: 'd-alice-only' }] },
            { 'u-bob': ['Test: Docs|d-alice-only'] },
        );

        const refs = [
            { EntityName: 'Test: Docs', RecordID: 'd-pub' },
            { EntityName: 'Test: Docs', RecordID: 'd-alice-only' },
        ];
        const single = await ResolveVisibility(refs, alice, { Provider: provider, Caller: 'UnitTest', RunViewFactory: runViewFactory });
        expect(single.get(FormatVisibilityNodeKey(refs[0], provider))?.Outcome).toBe('Allowed');
        expect(single.get(FormatVisibilityNodeKey(refs[1], provider))?.Outcome).toBe('Allowed');

        const audience = await ResolveVisibility(refs, [alice, bob], { Provider: provider, Caller: 'UnitTestAudience', RunViewFactory: runViewFactory });
        expect(audience.get(FormatVisibilityNodeKey(refs[0], provider))?.Outcome).toBe('Allowed');
        const deniedDecision = audience.get(FormatVisibilityNodeKey(refs[1], provider));
        expect(deniedDecision?.Outcome).toBe('Hidden');
        expect(deniedDecision?.DecidingStep).toBe('AudienceIntersection');

        expect(auditEvents).toHaveLength(2);
        expect(auditEvents[1]).toMatchObject({
            Caller: 'UnitTestAudience',
            PrincipalIDs: ['u-alice', 'u-bob'],
            NodeCount: 2,
            AllowedCount: 1,
            RedactedCount: 0,
            HiddenCount: 1,
        });
    });

    it('downgrades to Redacted when FLS hides the NameField and fails closed for inactive principals', async () => {
        const notesEntity = makeEntity({
            Name: 'Test: Notes',
            ID: 'e-notes',
            NameField: 'Title',
            DeniedFieldsFor: { 'u-bob': ['Title', 'Description'] },
        });
        const { provider, runViewFactory } = createFakeEnv([notesEntity], { 'Test: Notes': [{ ID: 'n-1' }] });
        const ref = { EntityName: 'Test: Notes', RecordID: 'n-1' };

        const flsRes = await ResolveVisibility([ref], [alice, bob], {
            Provider: provider,
            CheckFields: ['Title', 'Description'],
            RunViewFactory: runViewFactory,
        });
        const decision = flsRes.get(FormatVisibilityNodeKey(ref, provider));
        expect(decision?.Outcome).toBe('Redacted');
        expect(decision?.DecidingStep).toBe('AudienceIntersection');
        expect(decision?.HiddenFields).toEqual(['Title', 'Description']);

        const inactiveRes = await ResolveVisibility([ref], inactive, { Provider: provider, RunViewFactory: runViewFactory });
        expect(inactiveRes.get(FormatVisibilityNodeKey(ref, provider))?.Outcome).toBe('Hidden');
        expect(inactiveRes.get(FormatVisibilityNodeKey(ref, provider))?.DecidingStep).toBe('EntityPermission');
    });

    it('walks derived content chunks -> split child item -> root item -> ERD -> origin and emits exactly ONE audit event for the whole chain', async () => {
        const entities = [
            makeEntity({ Name: 'MJ: Content Item Chunks', ID: 'e-chunks' }),
            makeEntity({ Name: 'MJ: Content Items', ID: 'e-items' }),
            makeEntity({ Name: 'MJ: Entity Record Documents', ID: 'e-erds' }),
            makeEntity({ Name: 'Test: SecretFiles', ID: 'e-files' }),
        ];
        const { provider, runViewFactory } = createFakeEnv(
            entities,
            {
                'MJ: Content Item Chunks': [
                    { ID: 'chk-pub', ContentItemID: 'item-pub' },
                    { ID: 'chk-split-priv', ContentItemID: 'item-child' },
                ],
                'MJ: Content Items': [
                    { ID: 'item-pub', ParentID: null, RootParentID: 'item-pub', EntityRecordDocumentID: 'erd-pub' },
                    { ID: 'item-child', ParentID: 'item-root', RootParentID: 'item-root', EntityRecordDocumentID: null },
                    { ID: 'item-root', ParentID: null, RootParentID: 'item-root', EntityRecordDocumentID: 'erd-priv' },
                ],
                'MJ: Entity Record Documents': [
                    { ID: 'erd-pub', Entity: 'Test: SecretFiles', RecordID: 'file-pub' },
                    { ID: 'erd-priv', Entity: 'Test: SecretFiles', RecordID: 'file-priv' },
                ],
                'Test: SecretFiles': [{ ID: 'file-pub' }, { ID: 'file-priv' }],
            },
            { 'u-bob': ['Test: SecretFiles|file-priv'] },
        );

        const refs = [
            { EntityName: 'MJ: Content Item Chunks', RecordID: 'chk-pub' },
            { EntityName: 'MJ: Content Item Chunks', RecordID: 'chk-split-priv' },
        ];
        const res = await ResolveVisibility(refs, bob, { Provider: provider, Caller: 'OriginChainTest', RunViewFactory: runViewFactory });
        expect(res.get(FormatVisibilityNodeKey(refs[0], provider))?.Outcome).toBe('Allowed');
        expect(res.get(FormatVisibilityNodeKey(refs[1], provider))?.Outcome).toBe('Hidden');
        expect(res.get(FormatVisibilityNodeKey(refs[1], provider))?.DecidingStep).toBe('DerivedContent');
        // Nested ResolveSubNodes calls MUST NOT spam extra audit events
        expect(auditEvents).toHaveLength(1);
        expect(auditEvents[0].NodeCount).toBe(2);
    });

    it('invokes registered BaseVisibilityRule and fails closed on rule throw, omission, or max depth', async () => {
        void CustomRestrictedRule;
        const entity = makeEntity({ Name: 'Test: Custom Restricted', ID: 'e-custom' });
        const { provider, runViewFactory } = createFakeEnv([entity], {
            'Test: Custom Restricted': [{ ID: 'ok-id' }, { ID: 'redact-id' }, { ID: 'omit-id' }, { ID: 'throw-id' }],
        });

        const normalRefs = [
            { EntityName: 'Test: Custom Restricted', RecordID: 'ok-id' },
            { EntityName: 'Test: Custom Restricted', RecordID: 'redact-id' },
            { EntityName: 'Test: Custom Restricted', RecordID: 'omit-id' },
        ];
        const res = await ResolveVisibility(normalRefs, alice, { Provider: provider, RunViewFactory: runViewFactory });
        expect(res.get(FormatVisibilityNodeKey(normalRefs[0], provider))?.Outcome).toBe('Allowed');
        expect(res.get(FormatVisibilityNodeKey(normalRefs[1], provider))?.Outcome).toBe('Redacted');
        expect(res.get(FormatVisibilityNodeKey(normalRefs[2], provider))?.Outcome).toBe('Hidden');

        const blockedRes = await ResolveVisibility([normalRefs[0]], [alice, blocked], { Provider: provider, RunViewFactory: runViewFactory });
        expect(blockedRes.get(FormatVisibilityNodeKey(normalRefs[0], provider))?.Outcome).toBe('Hidden');

        const thrownRes = await ResolveVisibility([{ EntityName: 'Test: Custom Restricted', RecordID: 'throw-id' }], alice, {
            Provider: provider,
            RunViewFactory: runViewFactory,
        });
        expect(thrownRes.get(FormatVisibilityNodeKey({ EntityName: 'Test: Custom Restricted', RecordID: 'throw-id' }, provider))?.Outcome).toBe('Hidden');
        expect(thrownRes.get(FormatVisibilityNodeKey({ EntityName: 'Test: Custom Restricted', RecordID: 'throw-id' }, provider))?.DecidingStep).toBe('Error');

        const overDepth = await ResolveVisibility([normalRefs[0]], alice, {
            Provider: provider,
            Depth: MAX_VISIBILITY_DEPTH + 1,
            RunViewFactory: runViewFactory,
        });
        expect(overDepth.get(FormatVisibilityNodeKey(normalRefs[0], provider))?.Outcome).toBe('Hidden');
    });

    it('sends only the PK filter in ExtraFilter (never duplicating raw base-table-qualified RLS like [Artifact].Delegate*) when running Step 1 as the principal', async () => {
        const artifactRls =
            '([Artifact].[DelegateEntityID] IS NOT NULL AND [Artifact].[DelegateRecordUUID] IS NOT NULL AND [Artifact].[DelegateRecordID] IS NOT NULL)';
        const artifactEntity = {
            ...makeEntity({ Name: 'MJ: Artifacts', ID: 'e-artifacts', CanReadFor: { 'u-alice': true } }),
            BaseTable: 'Artifact',
            BaseView: 'vwArtifacts',
            GetEffectiveRowFilterWhereClause: () => artifactRls,
        } as unknown as EntityInfo;

        const capturedCalls: Array<{ params: RunViewParams; user?: UserInfo }> = [];
        const provider = {
            EntityByName: (name: string) => (name === 'MJ: Artifacts' ? artifactEntity : undefined),
            EntityByID: (id: string) => (id === 'e-artifacts' ? artifactEntity : undefined),
            Entities: [artifactEntity],
            ProviderType: 'Database',
            AuditLogTypes: [],
        } as unknown as IMetadataProvider;

        const runView = {
            RunViews: async <T = FakeRow>(list: RunViewParams[], user?: UserInfo): Promise<RunViewResult<T>[]> =>
                list.map((p) => {
                    capturedCalls.push({ params: p, user });
                    return {
                        Success: true,
                        Results: [{ ID: 'art-1' }] as T[],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }),
        } as unknown as RunView;

        const ref = { EntityName: 'MJ: Artifacts', RecordID: 'art-1' };
        const res = await ResolveVisibility([ref], alice, {
            Provider: provider,
            Caller: 'DSG4Test',
            RunViewFactory: () => runView,
        });

        expect(res.get(FormatVisibilityNodeKey(ref, provider))?.Outcome).toBe('Allowed');
        expect(capturedCalls).toHaveLength(1);
        expect(capturedCalls[0].user).toBe(alice);
        expect(capturedCalls[0].params.ExtraFilter).toBe("ID IN ('art-1')");
        expect(String(capturedCalls[0].params.ExtraFilter)).not.toContain('[Artifact].');
    });
});
