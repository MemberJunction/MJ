import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    type AuthorizationInfo,
    type IMetadataProvider,
    type RemoteOpServerContext,
    UserInfo,
} from '@memberjunction/core';
import { BULK_EDIT_AUTH_NAMES } from '@memberjunction/core';
import {
    BULK_EDIT_SUGGEST_RULES_KEY,
} from '@memberjunction/viewing-core';
import {
    BulkEditSuggestRulesServerOperation,
    LoadBulkEditSuggestRulesOperation,
    SetBulkEditSuggestRulesRunnerForTest,
    type BulkEditSuggestPromptData,
} from '../operations/BulkEditSuggestRulesOperation.js';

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
        DisplayNameOrName: overrides.Name,
        CodeName: overrides.Name,
        IsPrimaryKey: false,
        Encrypt: false,
        AutoIncrement: false,
        IsVirtual: false,
        AllowUpdateAPI: true,
        ReadOnly: false,
        AllowsNull: true,
        Length: 100,
        Type: 'nvarchar',
        TSType: EntityFieldTSType.String,
        EntityFieldValues: [],
        DeclaredColumnRecord: { Kind: 'None' },
        ...overrides,
    } as EntityFieldInfo;
}

function makeEntityInfo(): EntityInfo {
    const fields = [
        makeField({ Name: 'ID', IsPrimaryKey: true }),
        makeField({ Name: 'Status' }),
        makeField({ Name: 'LastName' }),
        makeField({ Name: 'SecretSalary', TSType: EntityFieldTSType.Number }),
        makeField({ Name: 'LockedTier' }),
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
        CanUpdate: true,
        CanDelete: false,
    });
    const deniedRead = new Set(['secretsalary']);
    entity.GetDeniedReadFields = vi.fn().mockReturnValue(deniedRead);
    entity.GetEffectiveDeniedReadFields = vi.fn().mockReturnValue(deniedRead);
    entity.GetDeniedUpdateFields = vi.fn().mockReturnValue(new Set(['secretsalary', 'lockedtier']));
    return entity;
}

function makeContext(opts: { allowAiAssistant?: boolean; allowRules?: boolean; allowAiRules?: boolean } = {}): RemoteOpServerContext {
    const entity = makeEntityInfo();
    const user = {
        ID: 'user-1',
        Name: 'Analyst',
        IsActive: true,
        UserRoles: [{ RoleID: 'role-1' }],
    } as unknown as UserInfo;
    const authorizations: AuthorizationInfo[] = [
        makeAuth('a-root', BULK_EDIT_AUTH_NAMES.Root, false),
        makeAuth('a-quick', BULK_EDIT_AUTH_NAMES.Quick, true, 'a-root'),
        makeAuth('a-rules', BULK_EDIT_AUTH_NAMES.RulesAndFormulas, opts.allowRules ?? true, 'a-root'),
        makeAuth('a-airules', BULK_EDIT_AUTH_NAMES.AiRules, opts.allowAiRules ?? false, 'a-root'),
        makeAuth('a-aiassist', BULK_EDIT_AUTH_NAMES.AiAssistant, opts.allowAiAssistant ?? true, 'a-root'),
    ];
    const provider: IMetadataProvider = {
        Authorizations: authorizations,
        EntityByName: (name: string) => (name.toLowerCase() === entity.Name.toLowerCase() ? entity : undefined),
    } as unknown as IMetadataProvider;
    return {
        provider,
        user,
        emitProgress: () => undefined,
    };
}

describe('BulkEditSuggestRulesServerOperation ("Just Ask for Bulk Edit")', () => {
    afterEach(() => {
        SetBulkEditSuggestRulesRunnerForTest(null);
    });

    it('requires Bulk Edit: AI Assistant authorization and denies unauthorized callers', async () => {
        LoadBulkEditSuggestRulesOperation();
        const op = new BulkEditSuggestRulesServerOperation();
        expect(op.OperationKey).toBe(BULK_EDIT_SUGGEST_RULES_KEY);
        expect(op.GrantsServerWriteAuthority).toBe(false);

        const res = await op.ExecuteServer(
            { EntityName: 'Contacts', Prompt: 'Set Status to Active' },
            makeContext({ allowAiAssistant: false }),
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('FORBIDDEN');
    });

    it('projects ONLY FLS-permitted fields to the LLM and strips invalid/disallowed/dangerous AI rules server-side', async () => {
        let capturedPromptData: BulkEditSuggestPromptData | null = null;
        SetBulkEditSuggestRulesRunnerForTest(async (data) => {
            capturedPromptData = data;
            return JSON.stringify({
                summary: 'Drafted rules with a mix of valid and invalid suggestions.',
                rules: [
                    // Valid formula rule using LEN + LEFT helper composition
                    { TargetField: 'LastName', Source: { Kind: 'formula', Expression: "IF(fields.LastName.endsWith('-y'), LEFT(fields.LastName, LEN(fields.LastName) - 2), CONCAT(fields.LastName, '-y'))" } },
                    // Invalid: attempts to use forbidden eval()
                    { TargetField: 'Status', Source: { Kind: 'formula', Expression: "eval('Active')" } },
                    // Invalid: attempts to write FLS update-denied field LockedTier
                    { TargetField: 'LockedTier', Source: { Kind: 'static', Value: 'Gold' } },
                    // Disallowed source kind: user lacks Bulk Edit: AI Rules
                    { TargetField: 'Status', Source: { Kind: 'prompt', Prompt: { PromptID: 'p-1' } } },
                ],
                ruleExplanations: ['Append -y to LastName', 'Bad eval', 'Bad FLS', 'Bad prompt'],
                warnings: [],
            });
        });

        const op = new BulkEditSuggestRulesServerOperation();
        const res = await op.ExecuteServer(
            { EntityName: 'Contacts', Prompt: "Append '-y' to LastName and set LockedTier to Gold" },
            makeContext({ allowAiAssistant: true, allowRules: true, allowAiRules: false }),
        );

        expect(res.Success).toBe(true);
        expect(capturedPromptData).not.toBeNull();
        // FLS read-denied field MUST NEVER appear in writable OR readable LLM schema!
        expect(capturedPromptData!.WritableFieldsJson).not.toContain('SecretSalary');
        expect(capturedPromptData!.ReadableFieldsJson).not.toContain('SecretSalary');
        // FLS update-denied field MUST NOT appear in writable LLM schema!
        expect(capturedPromptData!.WritableFieldsJson).not.toContain('LockedTier');
        expect(capturedPromptData!.AllowedSourceKinds).toEqual(['static', 'field', 'formula', 'lookup']);

        // Only the 1 valid, AST-safe, FLS-permitted rule survives!
        expect(res.Output?.RuleSet.Rules).toHaveLength(1);
        expect(res.Output?.RuleSet.Rules[0]?.TargetField).toBe('LastName');
        expect(res.Output?.Warnings.length).toBe(3);
    });

    it('normalizes LLM formula-rule alias keys (Formula, Value, lowercase expression, flat Mode) into valid FieldRules', async () => {
        const fields = [
            makeField({ Name: 'ID', IsPrimaryKey: true }),
            makeField({ Name: 'MiddleName' }),
            makeField({ Name: 'LastName' }),
            makeField({ Name: 'Status' }),
        ];
        const entity = new EntityInfo({ ID: 'ent-people', Name: 'People', AllowUpdateAPI: true });
        Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
        entity.GetUserPermisions = vi.fn().mockReturnValue({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false });
        const emptyDenied = new Set<string>();
        entity.GetDeniedReadFields = vi.fn().mockReturnValue(emptyDenied);
        entity.GetEffectiveDeniedReadFields = vi.fn().mockReturnValue(emptyDenied);
        entity.GetDeniedUpdateFields = vi.fn().mockReturnValue(new Set<string>());

        const ctx = makeContext({ allowAiAssistant: true, allowRules: true, allowAiRules: false });
        ctx.provider.EntityByName = (name: string) => (name.toLowerCase() === 'people' ? entity : undefined);

        SetBulkEditSuggestRulesRunnerForTest(async () =>
            JSON.stringify({
                summary: 'Set MiddleName to jank and append -Z to LastName.',
                rules: [
                    // Flat Mode/Value static rule
                    { TargetField: 'MiddleName', Mode: 'static', Value: 'jank' },
                    // Formula rule using `Value` instead of `Expression`
                    { TargetField: 'LastName', Source: { Kind: 'formula', Value: "CONCAT(fields.LastName, '-Z')" } },
                    // Formula rule using `Formula` key
                    { TargetField: 'Status', Source: { Kind: 'formula', Formula: "UPPER(TRIM(fields.Status))" } },
                ],
                ruleExplanations: [
                    "Set MiddleName to 'jank'.",
                    "Append '-Z' to LastName.",
                    'Uppercase Status.',
                ],
                warnings: [],
            }),
        );

        const op = new BulkEditSuggestRulesServerOperation();
        const res = await op.ExecuteServer(
            {
                EntityName: 'People',
                Prompt: "make middle name jank and make the last name have a Z at end with a dash so like 'CurrentLastName-Z'",
            },
            ctx,
        );

        expect(res.Success).toBe(true);
        expect(res.Output?.Success).toBe(true);
        expect(res.Output?.Warnings).toEqual([]);
        expect(res.Output?.RuleSet.Rules).toEqual([
            { TargetField: 'MiddleName', Source: { Kind: 'static', Value: 'jank' } },
            { TargetField: 'LastName', Source: { Kind: 'formula', Expression: "CONCAT(fields.LastName, '-Z')" } },
            { TargetField: 'Status', Source: { Kind: 'formula', Expression: 'UPPER(TRIM(fields.Status))' } },
        ]);
    });
});
