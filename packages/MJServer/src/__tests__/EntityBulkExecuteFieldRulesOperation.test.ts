import { describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    type AuthorizationInfo,
    type IMetadataProvider,
    type RemoteOpProgress,
    type RemoteOpServerContext,
    UserInfo,
} from '@memberjunction/core';
import { BULK_EDIT_AUTH_NAMES } from '@memberjunction/core';
import {
    ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
    type BulkExecuteFieldRulesInput,
} from '@memberjunction/viewing-core';
import {
    EntityBulkExecuteFieldRulesServerOperation,
    LoadEntityBulkExecuteFieldRulesOperation,
    RegisterBulkEditPreviewTokenKeyMaterial,
} from '../operations/EntityBulkExecuteFieldRulesOperation.js';

function makeAuth(id: string, name: string, allowed: boolean, parentId: string | null = null): AuthorizationInfo {
    return {
        ID: id,
        Name: name,
        ParentID: parentId,
        IsActive: true,
        UserCanExecute: () => allowed,
    } as unknown as AuthorizationInfo;
}

function makeField(overrides: Partial<EntityFieldInfo> & { Name: string }): EntityFieldInfo {
    return {
        DisplayName: overrides.Name,
        CodeName: overrides.Name,
        IsPrimaryKey: false,
        Encrypt: false,
        AutoIncrement: false,
        IsVirtual: false,
        AllowUpdateAPI: true,
        ReadOnly: false,
        TSType: EntityFieldTSType.String,
        DeclaredColumnRecord: { Kind: 'None' },
        ...overrides,
    } as EntityFieldInfo;
}

function makeEntityInfo(opts: { deniedRead?: string[]; deniedUpdate?: string[]; canUpdate?: boolean } = {}): EntityInfo {
    const fields = [
        makeField({ Name: 'ID', IsPrimaryKey: true }),
        makeField({ Name: 'LastName' }),
        makeField({ Name: 'Status' }),
        makeField({ Name: 'SecretSalary', TSType: EntityFieldTSType.Number }),
    ];
    const entity = new EntityInfo({
        ID: 'ent-contacts',
        Name: 'Contacts',
        AllowUpdateAPI: true,
    });
    Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
    entity.GetUserPermisions = vi.fn().mockReturnValue({
        CanCreate: true,
        CanRead: true,
        CanUpdate: opts.canUpdate ?? true,
        CanDelete: false,
    });
    entity.GetDeniedReadFields = vi.fn().mockReturnValue(new Set((opts.deniedRead ?? []).map((f) => f.toLowerCase())));
    entity.GetDeniedUpdateFields = vi.fn().mockReturnValue(new Set((opts.deniedUpdate ?? []).map((f) => f.toLowerCase())));
    return entity;
}

function makeUser(overrides: Partial<UserInfo> = {}): UserInfo {
    return {
        ID: 'user-001',
        Name: 'Analyst',
        IsActive: true,
        IsMagicLinkAnonymous: false,
        UserRoles: [{ RoleID: 'role-1' }],
        ...overrides,
    } as unknown as UserInfo;
}

function makeMockRecord(entityInfo: EntityInfo, user: UserInfo, initial: Record<string, unknown>) {
    const state: Record<string, unknown> = { ...initial };
    const saveSpy = vi.fn().mockResolvedValue(true);
    const mock = {
        EntityInfo: entityInfo,
        ContextCurrentUser: user,
        LatestResult: { CompleteMessage: '' },
        InnerLoad: vi.fn().mockResolvedValue(true),
        GetAll: () => ({ ...state }),
        Set: (field: string, val: unknown) => {
            state[field] = val;
        },
        Save: saveSpy,
        State: state,
    };
    return mock as unknown as BaseEntity & { Save: ReturnType<typeof vi.fn>; State: Record<string, unknown> };
}

function makeContext(opts: {
    entity?: EntityInfo;
    user?: UserInfo;
    allowQuick?: boolean;
    allowRules?: boolean;
    allowAiRules?: boolean;
    allowHighVolume?: boolean;
    records?: Map<string, ReturnType<typeof makeMockRecord>>;
} = {}): { ctx: RemoteOpServerContext; progressEvents: RemoteOpProgress[] } {
    const entity = opts.entity ?? makeEntityInfo();
    const user = opts.user ?? makeUser();
    const progressEvents: RemoteOpProgress[] = [];
    const authorizations: AuthorizationInfo[] = [
        makeAuth('a-root', BULK_EDIT_AUTH_NAMES.Root, false),
        makeAuth('a-quick', BULK_EDIT_AUTH_NAMES.Quick, opts.allowQuick ?? true, 'a-root'),
        makeAuth('a-rules', BULK_EDIT_AUTH_NAMES.RulesAndFormulas, opts.allowRules ?? true, 'a-root'),
        makeAuth('a-ai', BULK_EDIT_AUTH_NAMES.AiRules, opts.allowAiRules ?? false, 'a-root'),
        makeAuth('a-hv', BULK_EDIT_AUTH_NAMES.HighVolume, opts.allowHighVolume ?? false, 'a-root'),
    ];
    const provider: IMetadataProvider = {
        Authorizations: authorizations,
        EntityByName: (name: string) => (name.toLowerCase() === entity.Name.toLowerCase() ? entity : undefined),
        EntityByID: (id: string) => (id === entity.ID ? entity : undefined),
        GetEntityObject: vi.fn(async () => {
            const next = opts.records?.values().next().value;
            if (next) return next;
            return makeMockRecord(entity, user, { ID: 'c-1', LastName: 'Chen', Status: 'Lead' });
        }),
    } as unknown as IMetadataProvider;

    return {
        progressEvents,
        ctx: {
            provider,
            user,
            handle: 'handle-1',
            emitProgress: (p: RemoteOpProgress) => progressEvents.push(p),
        },
    };
}

describe('EntityBulkExecuteFieldRulesServerOperation', () => {
    it('declares strict non-escalation Remote Operation metadata', async () => {
        LoadEntityBulkExecuteFieldRulesOperation();
        const op = new EntityBulkExecuteFieldRulesServerOperation();
        expect(op.OperationKey).toBe(ENTITY_BULK_EXECUTE_FIELD_RULES_KEY);
        expect(op.ExecutionMode).toBe('LongRunning');
        expect(op.GrantsServerWriteAuthority).toBe(false);
        expect(op.AllowScopeLimitedPrincipals).toBe(false);
        expect(op.DisallowMagicLinkScope).toBe(true);
        expect(await op.GetScopeResourceIds({
            EntityName: 'Contacts',
            RecordKeys: ['1'],
            RuleSet: { Rules: [] },
            Mode: 'preview',
        })).toEqual(['Contacts']);
    });

    it('rejects callers missing Bulk Edit: Rules & Formulas when submitting a formula rule', async () => {
        const op = new EntityBulkExecuteFieldRulesServerOperation();
        const { ctx } = makeContext({ allowQuick: true, allowRules: false });
        const res = await op.ExecuteServer(
            {
                EntityName: 'Contacts',
                RecordKeys: ['c-1'],
                Mode: 'preview',
                RuleSet: {
                    Rules: [{ TargetField: 'LastName', Source: { Kind: 'formula', Expression: "fields.LastName + '-y'" } }],
                },
            },
            ctx,
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('FORBIDDEN');
    });

    it('previews non-mutating diffs with a signed PreviewToken, rejects apply without token, and applies with valid token', async () => {
        const entity = makeEntityInfo();
        const user = makeUser();
        const rec = makeMockRecord(entity, user, { ID: 'c-1', LastName: 'Chen', Status: 'Lead' });
        const { ctx, progressEvents } = makeContext({
            entity,
            user,
            allowQuick: true,
            allowRules: true,
            records: new Map([['c-1', rec]]),
        });

        const op = new EntityBulkExecuteFieldRulesServerOperation();
        const baseInput: Omit<BulkExecuteFieldRulesInput, 'Mode'> = {
            EntityName: 'Contacts',
            RecordKeys: ['c-1'],
            RuleSet: {
                Rules: [
                    { TargetField: 'LastName', Source: { Kind: 'formula', Expression: "CONCAT(fields.LastName, '-y')" } },
                    { TargetField: 'Status', Source: { Kind: 'static', Value: 'Active' } },
                ],
            },
        };

        // 1. Applying formula without PreviewToken MUST fail
        const unpreviewedApply = await op.ExecuteServer({ ...baseInput, Mode: 'apply' }, ctx);
        expect(unpreviewedApply.Output?.Success).toBe(false);
        expect(unpreviewedApply.Output?.ErrorMessage).toContain('Preview confirmation token');
        expect(rec.Save).not.toHaveBeenCalled();

        // 2. Preview returns diffs + signed PreviewToken and does NOT save
        const preview = await op.ExecuteServer({ ...baseInput, Mode: 'preview' }, ctx);
        expect(preview.Success).toBe(true);
        expect(preview.Output?.Success).toBe(true);
        expect(preview.Output?.PreviewToken).toBeTruthy();
        expect(preview.Output?.ChangedRecordCount).toBe(1);
        expect(preview.Output?.Diffs).toHaveLength(2);
        expect(preview.Output?.Diffs[0]?.NewValue).toBe('Chen-y');
        expect(rec.Save).not.toHaveBeenCalled();

        // 3. Tampered token is rejected
        const tampered = await op.ExecuteServer(
            { ...baseInput, Mode: 'apply', PreviewToken: `${preview.Output?.PreviewToken}x` },
            ctx,
        );
        expect(tampered.Output?.Success).toBe(false);
        expect(rec.Save).not.toHaveBeenCalled();

        // 4. Valid token executes and saves under caller FLS/RLS
        const applied = await op.ExecuteServer(
            { ...baseInput, Mode: 'apply', PreviewToken: preview.Output?.PreviewToken },
            ctx,
        );
        expect(applied.Success).toBe(true);
        expect(applied.Output?.Success).toBe(true);
        expect(applied.Output?.UpdatedCount).toBe(1);
        expect(rec.Save).toHaveBeenCalledTimes(1);
        expect(rec.State['LastName']).toBe('Chen-y');
        expect(rec.State['Status']).toBe('Active');
        expect(progressEvents.length).toBeGreaterThan(0);
    });

    it('rejects FLS update-denied target fields before touching any records', async () => {
        const entity = makeEntityInfo({ deniedUpdate: ['SecretSalary'], deniedRead: ['SecretSalary'] });
        const { ctx } = makeContext({ entity, allowQuick: true, allowRules: true });
        const op = new EntityBulkExecuteFieldRulesServerOperation();

        const res = await op.ExecuteServer(
            {
                EntityName: 'Contacts',
                RecordKeys: ['c-1'],
                Mode: 'preview',
                RuleSet: {
                    Rules: [{ TargetField: 'SecretSalary', Source: { Kind: 'static', Value: 999999 } }],
                },
            },
            ctx,
        );
        expect(res.Output?.Success).toBe(false);
        expect(res.Output?.ValidationErrors.length).toBeGreaterThan(0);
    });

    it('blocks PreviewToken replay and concurrent record modification (F-4) and derives stable key via config (F-5)', async () => {
        RegisterBulkEditPreviewTokenKeyMaterial({ ConfiguredSecret: 'multi-node-shared-secret-value-123456' });
        const entity = makeEntityInfo();
        const user = makeUser();
        const rec = makeMockRecord(entity, user, { ID: 'c-1', LastName: 'Chen', Status: 'Lead', __mj_UpdatedAt: '2026-12-24T10:00:00Z' });
        const { ctx } = makeContext({ entity, user, allowQuick: true, allowRules: true, records: new Map([['c-1', rec]]) });
        const op = new EntityBulkExecuteFieldRulesServerOperation();

        const baseInput: Omit<BulkExecuteFieldRulesInput, 'Mode'> = {
            EntityName: 'Contacts',
            RecordKeys: ['c-1'],
            RuleSet: {
                Rules: [{ TargetField: 'LastName', Source: { Kind: 'formula', Expression: "CONCAT(fields.LastName, '-y')" } }],
            },
        };

        const preview = await op.ExecuteServer({ ...baseInput, Mode: 'preview' }, ctx);
        expect(preview.Output?.PreviewToken).toBeTruthy();

        // First apply succeeds
        const firstApply = await op.ExecuteServer({ ...baseInput, Mode: 'apply', PreviewToken: preview.Output?.PreviewToken }, ctx);
        expect(firstApply.Output?.Success).toBe(true);
        expect(rec.State['LastName']).toBe('Chen-y');

        // Replaying the exact same PreviewToken MUST fail (both state hash changed & jti consumed)
        const replay = await op.ExecuteServer({ ...baseInput, Mode: 'apply', PreviewToken: preview.Output?.PreviewToken }, ctx);
        expect(replay.Output?.Success).toBe(false);
        expect(replay.Output?.ErrorMessage).toContain('unconsumed');
        expect(rec.Save).toHaveBeenCalledTimes(1);
    });

    it('rejects invalid/cross-entity TemplateRecordProcessID (F-3) and malformed rules missing Source (F-9)', async () => {
        const entity = makeEntityInfo();
        const user = makeUser();
        const { ctx } = makeContext({ entity, user, allowQuick: true, allowRules: true });
        (ctx.provider.GetEntityObject as ReturnType<typeof vi.fn>).mockImplementation(async (name: string) => {
            if (name === 'MJ: Record Processes') {
                return {
                    ID: 'rp-other',
                    EntityID: 'ent-DIFFERENT',
                    WorkType: 'FieldRules',
                    Load: vi.fn().mockResolvedValue(true),
                };
            }
            return makeMockRecord(entity, user, { ID: 'c-1', LastName: 'Chen', Status: 'Lead' });
        });

        const op = new EntityBulkExecuteFieldRulesServerOperation();

        // F-3: Template targeting wrong entity is rejected
        const wrongTpl = await op.ExecuteServer(
            {
                EntityName: 'Contacts',
                RecordKeys: ['c-1'],
                Mode: 'preview',
                TemplateRecordProcessID: 'rp-other',
                RuleSet: { Rules: [{ TargetField: 'Status', Source: { Kind: 'static', Value: 'Active' } }] },
            },
            ctx,
        );
        expect(wrongTpl.Output?.Success).toBe(false);
        expect(wrongTpl.Output?.ErrorMessage).toContain('does not target entity');

        // F-9: Malformed rule missing Source fails cleanly with FORBIDDEN (never throws EXECUTION_ERROR)
        const malformed = await op.ExecuteServer(
            {
                EntityName: 'Contacts',
                RecordKeys: ['c-1'],
                Mode: 'preview',
                RuleSet: { Rules: [{ TargetField: 'Status' } as unknown as { TargetField: string; Source: { Kind: 'static'; Value: string } }] },
            },
            ctx,
        );
        expect(malformed.Success).toBe(false);
        expect(malformed.ResultCode).toBe('FORBIDDEN');
    });
});
