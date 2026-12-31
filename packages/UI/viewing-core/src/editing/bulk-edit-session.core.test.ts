import { describe, expect, it, vi } from 'vitest';
import {
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  RunView,
  type AuthorizationInfo,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { BULK_EDIT_AUTH_NAMES } from '@memberjunction/core';
import { BulkEditAuthPolicy } from './bulk-edit-auth-policy.js';
import { BulkEditSessionCore } from './bulk-edit-session.core.js';
import { ENTITY_BULK_EXECUTE_FIELD_RULES_KEY } from './bulk-execute-field-rules.operation.js';
import { BULK_EDIT_SUGGEST_RULES_KEY } from './bulk-edit-suggest-rules.operation.js';
import type { GridMutationProvider } from './grid-edit-session.util.js';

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

function makeEntity(opts: { deniedRead?: string[]; deniedUpdate?: string[] } = {}): EntityInfo {
  const fields = [
    makeField({ Name: 'ID', IsPrimaryKey: true }),
    makeField({ Name: 'Status', EntityFieldValues: [{ Value: 'Lead' }, { Value: 'Active' }] as EntityFieldInfo['EntityFieldValues'] }),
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
  const deniedRead = new Set((opts.deniedRead ?? []).map((f) => f.toLowerCase()));
  entity.GetDeniedReadFields = vi.fn().mockReturnValue(deniedRead);
  entity.GetEffectiveDeniedReadFields = vi.fn().mockReturnValue(deniedRead);
  entity.GetDeniedUpdateFields = vi.fn().mockReturnValue(new Set((opts.deniedUpdate ?? []).map((f) => f.toLowerCase())));
  return entity;
}

function makeUser(): UserInfo {
  return {
    ID: 'user-1',
    Name: 'Analyst',
    IsActive: true,
    UserRoles: [{ RoleID: 'role-1' }],
  } as unknown as UserInfo;
}

function makeProvider(
  entity: EntityInfo,
  opts: {
    allowRoot?: boolean;
    allowQuick?: boolean;
    allowRules?: boolean;
    allowAiRules?: boolean;
    allowAiAssistant?: boolean;
    routeOp?: ReturnType<typeof vi.fn>;
  } = {},
): GridMutationProvider & IMetadataProvider {
  const authorizations: AuthorizationInfo[] = [
    makeAuth('a-root', BULK_EDIT_AUTH_NAMES.Root, opts.allowRoot ?? false),
    makeAuth('a-quick', BULK_EDIT_AUTH_NAMES.Quick, opts.allowQuick ?? true, 'a-root'),
    makeAuth('a-rules', BULK_EDIT_AUTH_NAMES.RulesAndFormulas, opts.allowRules ?? true, 'a-root'),
    makeAuth('a-airules', BULK_EDIT_AUTH_NAMES.AiRules, opts.allowAiRules ?? false, 'a-root'),
    makeAuth('a-aiassist', BULK_EDIT_AUTH_NAMES.AiAssistant, opts.allowAiAssistant ?? true, 'a-root'),
    makeAuth('a-share', BULK_EDIT_AUTH_NAMES.SaveSharedTemplates, false, 'a-root'),
    makeAuth('a-hv', BULK_EDIT_AUTH_NAMES.HighVolume, false, 'a-root'),
  ];
  return {
    Authorizations: authorizations,
    Entities: [entity],
    EntityByName: (name: string) => (name.toLowerCase() === entity.Name.toLowerCase() ? entity : undefined),
    RouteOperation: opts.routeOp ?? vi.fn(),
    GetEntityObject: vi.fn(),
  } as unknown as GridMutationProvider & IMetadataProvider;
}

describe('BulkEditAuthPolicy & BulkEditSessionCore (L2 pure TS)', () => {
  it('evaluates ancestor inheritance and sibling isolation in BulkEditAuthPolicy', () => {
    const entity = makeEntity();
    const user = makeUser();

    const quickOnlyProvider = makeProvider(entity, { allowQuick: true, allowRules: false, allowAiRules: false, allowAiAssistant: true });
    const capsQuick = BulkEditAuthPolicy.ResolveCapabilities(entity, user, quickOnlyProvider);
    expect(capsQuick.CanQuickEdit).toBe(true);
    expect(capsQuick.CanUseRules).toBe(false);
    expect(capsQuick.CanUseAiRules).toBe(false);
    expect(capsQuick.CanUseAiAssistant).toBe(true);
    expect(capsQuick.MaxRecords).toBe(500);

    const rootProvider = makeProvider(entity, { allowRoot: true, allowQuick: false, allowRules: false, allowAiRules: false });
    const capsRoot = BulkEditAuthPolicy.ResolveCapabilities(entity, user, rootProvider);
    expect(capsRoot.CanQuickEdit).toBe(true);
    expect(capsRoot.CanUseRules).toBe(true);
    expect(capsRoot.CanUseAiRules).toBe(true);
    expect(capsRoot.CanHighVolume).toBe(true);
    expect(capsRoot.MaxRecords).toBe(5000);
  });

  it('filters FLS-denied fields from writable/readable catalogs and computes Row #1 live formula preview locally', async () => {
    const entity = makeEntity({ deniedRead: ['SecretSalary'], deniedUpdate: ['LockedTier', 'SecretSalary'] });
    const user = makeUser();
    const provider = makeProvider(entity);

    const session = new BulkEditSessionCore({
      Entity: entity,
      CurrentUser: user,
      Provider: provider,
      SelectedRows: [
        { ID: 'c-1', LastName: 'Chen', Status: 'Lead', SecretSalary: 250000, LockedTier: 'Gold' },
      ],
    });

    const snap = session.GetSnapshot();
    expect(snap.WritableFields.map((f) => f.Name)).toEqual(['LastName', 'Status']);
    expect(snap.ReadableFields.map((f) => f.Name)).not.toContain('SecretSalary');

    session.SetMode('rules');
    session.SetRules([{
      Id: 'r1',
      TargetField: 'LastName',
      SourceKind: 'formula',
      StaticValue: '',
      SourceField: 'LastName',
      FormulaExpression: "CONCAT(fields.LastName, '-y')",
      LookupEntity: '',
      LookupMatchField: '',
      LookupMatchValueField: '',
      LookupReturnField: '',
      PromptID: '',
      Condition: '',
    }]);

    // Wait a microtask for live preview computation
    await session.RecomputeLiveRowPreviewsAsync();
    const updated = session.GetSnapshot();
    expect(updated.LiveRowPreviews['r1']?.NewValue).toBe('Chen-y');
  });

  it('routes preview/apply via Entity.BulkExecuteFieldRules and binds PreviewToken', async () => {
    const entity = makeEntity();
    const user = makeUser();
    const routeOp = vi.fn(async (key: string, input: Record<string, unknown>) => {
      if (key === ENTITY_BULK_EXECUTE_FIELD_RULES_KEY && input['Mode'] === 'preview') {
        return {
          Success: true,
          Output: {
            Success: true,
            Mode: 'preview',
            PreviewToken: 'signed-tok-123',
            TotalAttempted: 2,
            ChangedRecordCount: 2,
            UpdatedCount: 0,
            SkippedCount: 0,
            FailedCount: 0,
            FailedRecordKeys: [],
            Diffs: [
              { RecordKey: 'ID|c-1', RecordDisplayName: 'Maya', FieldName: 'Status', OldValue: 'Lead', NewValue: 'Active', Status: 'ready' },
            ],
            ValidationErrors: [],
            Warnings: [],
          },
        };
      }
      if (key === ENTITY_BULK_EXECUTE_FIELD_RULES_KEY && input['Mode'] === 'apply') {
        return {
          Success: true,
          Output: {
            Success: true,
            Mode: 'apply',
            ProcessRunID: 'run-999',
            TotalAttempted: 2,
            ChangedRecordCount: 2,
            UpdatedCount: 2,
            SkippedCount: 0,
            FailedCount: 0,
            FailedRecordKeys: [],
            Diffs: [],
            ValidationErrors: [],
            Warnings: [],
          },
        };
      }
      return { Success: false, ErrorMessage: 'Unexpected op' };
    });

    const provider = makeProvider(entity, { routeOp });
    const onApplyCompleted = vi.fn();
    const session = new BulkEditSessionCore({
      Entity: entity,
      CurrentUser: user,
      Provider: provider,
      SelectedRows: [
        { ID: 'c-1', LastName: 'Chen', Status: 'Lead' },
        { ID: 'c-2', LastName: 'Kim', Status: 'Lead' },
      ],
      OnApplyCompleted: onApplyCompleted,
    });

    session.SetRules([{
      Id: 'r1',
      TargetField: 'Status',
      SourceKind: 'static',
      StaticValue: 'Active',
      SourceField: 'Status',
      FormulaExpression: '',
      LookupEntity: '',
      LookupMatchField: '',
      LookupMatchValueField: '',
      LookupReturnField: '',
      PromptID: '',
      Condition: '',
    }]);

    await session.RunPreviewAsync();
    expect(session.GetSnapshot().Preview.HasCompletedPreview).toBe(true);
    expect(session.GetSnapshot().Preview.IsStale).toBe(false);

    await session.ApplyAsync();
    expect(routeOp).toHaveBeenCalledWith(
      ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
      expect.objectContaining({ Mode: 'apply', PreviewToken: 'signed-tok-123' }),
      expect.anything(),
    );
    expect(onApplyCompleted).toHaveBeenCalledTimes(1);
    expect(session.GetSnapshot().Progress.ProcessRunID).toBe('run-999');
  });

  it('hydrates rules from BulkEdit.SuggestRules and auto-triggers read-only Dry-Run Preview (never auto-applies)', async () => {
    const entity = makeEntity();
    const user = makeUser();
    const routeOp = vi.fn(async (key: string, input: Record<string, unknown>) => {
      if (key === BULK_EDIT_SUGGEST_RULES_KEY) {
        return {
          Success: true,
          Output: {
            Success: true,
            RuleSet: {
              Rules: [{ TargetField: 'LastName', Source: { Kind: 'formula', Expression: "fields.LastName + '-y'" } }],
            },
            RuleExplanations: ["Append '-y' to LastName"],
            Summary: "Drafted 1 formula rule appending '-y' to LastName.",
            Warnings: [],
          },
        };
      }
      if (key === ENTITY_BULK_EXECUTE_FIELD_RULES_KEY && input['Mode'] === 'preview') {
        return {
          Success: true,
          Output: {
            Success: true,
            Mode: 'preview',
            PreviewToken: 'tok-ai',
            TotalAttempted: 1,
            ChangedRecordCount: 1,
            UpdatedCount: 0,
            SkippedCount: 0,
            FailedCount: 0,
            FailedRecordKeys: [],
            Diffs: [{ RecordKey: 'ID|c-1', RecordDisplayName: 'Chen', FieldName: 'LastName', OldValue: 'Chen', NewValue: 'Chen-y', Status: 'ready' }],
            ValidationErrors: [],
            Warnings: [],
          },
        };
      }
      throw new Error(`Unexpected op call: ${key} (${String(input['Mode'])})`);
    });

    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const provider = makeProvider(entity, { routeOp });
    const session = new BulkEditSessionCore({
      Entity: entity,
      CurrentUser: user,
      Provider: provider,
      SelectedRows: [{ ID: 'c-1', LastName: 'Chen', Status: 'Lead' }],
    });

    await session.SuggestRulesFromPromptAsync("Append '-y' to LastName");

    expect(session.GetSnapshot().Mode).toBe('rules');
    expect(session.GetSnapshot().Rules[0]?.FormulaExpression).toBe("fields.LastName + '-y'");
    expect(session.GetSnapshot().Preview.HasCompletedPreview).toBe(true);
    // Must NEVER call Mode: 'apply' automatically!
    expect(routeOp).not.toHaveBeenCalledWith(
      ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
      expect.objectContaining({ Mode: 'apply' }),
      expect.anything(),
    );
    rvSpy.mockRestore();
  });

  it('saves and loads templates in canonical top-level FieldRuleSet shape (F-2)', async () => {
    const entity = makeEntity();
    const user = makeUser();
    const rpEntity = makeEntity();
    Object.defineProperty(rpEntity, 'Name', { value: 'MJ: Record Processes', configurable: true });
    let savedConfig = '';
    const provider = makeProvider(entity, { allowRoot: true });
    (provider as unknown as { EntityByName: (n: string) => EntityInfo | undefined }).EntityByName = (n: string) => {
      if (n.toLowerCase() === 'contacts') return entity;
      if (n.toLowerCase() === 'mj: record processes') return rpEntity;
      return undefined;
    };
    (provider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi.fn().mockResolvedValue({
      ID: 'rp-saved-1',
      NewRecord: vi.fn(),
      Save: vi.fn().mockImplementation(async function (this: { Configuration: string }) {
        savedConfig = this.Configuration;
        return true;
      }),
    });

    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation(() => ({
      RunView: vi.fn().mockImplementation(async () => ({
        Success: true,
        Results: savedConfig
          ? [{ ID: 'rp-saved-1', Name: 'Saved Tpl', Description: null, Configuration: savedConfig }]
          : [],
      })),
    }) as unknown as RunView);

    const session = new BulkEditSessionCore({
      Entity: entity,
      CurrentUser: user,
      Provider: provider,
      SelectedRows: [{ ID: 'c-1', LastName: 'Chen', Status: 'Lead' }],
    });
    session.SetRules([{
      Id: 'r1',
      TargetField: 'LastName',
      SourceKind: 'formula',
      StaticValue: '',
      SourceField: 'LastName',
      FormulaExpression: "CONCAT(fields.LastName, '-z')",
      LookupEntity: '',
      LookupMatchField: '',
      LookupMatchValueField: '',
      LookupReturnField: '',
      PromptID: '',
      Condition: '',
    }]);

    const ok = await session.SaveAsTemplateAsync('Saved Tpl');
    expect(ok).toBe(true);
    const parsed = JSON.parse(savedConfig) as { Rules?: unknown[] };
    expect(Array.isArray(parsed.Rules)).toBe(true);
    expect(parsed.Rules).toHaveLength(1);

    // Reloading canonical top-level FieldRuleSet succeeds
    session.SetRules([]);
    expect(session.LoadTemplateById('rp-saved-1')).toBe(true);
    expect(session.GetSnapshot().Rules[0]?.FormulaExpression).toBe("CONCAT(fields.LastName, '-z')");
    rvSpy.mockRestore();
  });

  it('retries failed formula rows by running a scoped Dry-Run Preview first and passing the fresh token (F-1)', async () => {
    const entity = makeEntity();
    const user = makeUser();
    let previewCall = 0;
    let applyCall = 0;
    const routeOp = vi.fn(async (key: string, input: Record<string, unknown>) => {
      if (key === ENTITY_BULK_EXECUTE_FIELD_RULES_KEY && input['Mode'] === 'preview') {
        previewCall++;
        return {
          Success: true,
          Output: {
            Success: true,
            Mode: 'preview',
            PreviewToken: `tok-preview-${previewCall}`,
            TotalAttempted: (input['RecordKeys'] as string[]).length,
            ChangedRecordCount: (input['RecordKeys'] as string[]).length,
            UpdatedCount: 0,
            SkippedCount: 0,
            FailedCount: 0,
            FailedRecordKeys: [],
            Diffs: [],
            ValidationErrors: [],
            Warnings: [],
          },
        };
      }
      if (key === ENTITY_BULK_EXECUTE_FIELD_RULES_KEY && input['Mode'] === 'apply') {
        applyCall++;
        if (applyCall === 1) {
          return {
            Success: true,
            Output: {
              Success: false,
              Mode: 'apply',
              TotalAttempted: 2,
              ChangedRecordCount: 2,
              UpdatedCount: 1,
              SkippedCount: 0,
              FailedCount: 1,
              FailedRecordKeys: ['ID|c-2'],
              Diffs: [],
              ValidationErrors: [],
              Warnings: [],
              ErrorMessage: 'Row c-2 locked',
            },
          };
        }
        return {
          Success: true,
          Output: {
            Success: true,
            Mode: 'apply',
            TotalAttempted: 1,
            ChangedRecordCount: 1,
            UpdatedCount: 1,
            SkippedCount: 0,
            FailedCount: 0,
            FailedRecordKeys: [],
            Diffs: [],
            ValidationErrors: [],
            Warnings: [],
          },
        };
      }
      throw new Error('Unexpected op');
    });

    const provider = makeProvider(entity, { routeOp });
    const session = new BulkEditSessionCore({
      Entity: entity,
      CurrentUser: user,
      Provider: provider,
      SelectedRows: [
        { ID: 'c-1', LastName: 'Chen', Status: 'Lead' },
        { ID: 'c-2', LastName: 'Kim', Status: 'Lead' },
      ],
    });
    session.SetMode('rules');
    session.SetRules([{
      Id: 'r1',
      TargetField: 'LastName',
      SourceKind: 'formula',
      StaticValue: '',
      SourceField: 'LastName',
      FormulaExpression: "CONCAT(fields.LastName, '-y')",
      LookupEntity: '',
      LookupMatchField: '',
      LookupMatchValueField: '',
      LookupReturnField: '',
      PromptID: '',
      Condition: '',
    }]);

    await session.RunPreviewAsync();
    await session.ApplyAsync();
    expect(session.GetSnapshot().Progress.FailedRecordKeys).toEqual(['ID|c-2']);

    const retryOut = await session.RetryFailedAsync();
    expect(retryOut?.Success).toBe(true);
    // Scoped preview ran for failed key only, then apply ran with the fresh scoped token!
    expect(routeOp).toHaveBeenCalledWith(
      ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
      expect.objectContaining({ Mode: 'preview', RecordKeys: ['ID|c-2'] }),
    );
    expect(routeOp).toHaveBeenCalledWith(
      ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
      expect.objectContaining({ Mode: 'apply', RecordKeys: ['ID|c-2'], PreviewToken: 'tok-preview-2' }),
      expect.anything(),
    );
  });

  it('retries small static failures directly without requiring a PreviewToken (F-1)', async () => {
    const entity = makeEntity();
    const user = makeUser();
    let applyCount = 0;
    const routeOp = vi.fn(async (_key: string, input: Record<string, unknown>) => {
      if (input['Mode'] === 'preview') throw new Error('Preview should not be called for small static retry');
      applyCount++;
      if (applyCount === 1) {
        return {
          Success: true,
          Output: {
            Success: false,
            Mode: 'apply',
            TotalAttempted: 2,
            ChangedRecordCount: 2,
            UpdatedCount: 1,
            SkippedCount: 0,
            FailedCount: 1,
            FailedRecordKeys: ['ID|c-2'],
            Diffs: [],
            ValidationErrors: [],
            Warnings: [],
          },
        };
      }
      return {
        Success: true,
        Output: {
          Success: true,
          Mode: 'apply',
          TotalAttempted: 1,
          ChangedRecordCount: 1,
          UpdatedCount: 1,
          SkippedCount: 0,
          FailedCount: 0,
          FailedRecordKeys: [],
          Diffs: [],
          ValidationErrors: [],
          Warnings: [],
        },
      };
    });

    const provider = makeProvider(entity, { routeOp });
    const session = new BulkEditSessionCore({
      Entity: entity,
      CurrentUser: user,
      Provider: provider,
      SelectedRows: [
        { ID: 'c-1', LastName: 'Chen', Status: 'Lead' },
        { ID: 'c-2', LastName: 'Kim', Status: 'Lead' },
      ],
    });
    session.SetRules([{
      Id: 'r1',
      TargetField: 'Status',
      SourceKind: 'static',
      StaticValue: 'Active',
      SourceField: 'Status',
      FormulaExpression: '',
      LookupEntity: '',
      LookupMatchField: '',
      LookupMatchValueField: '',
      LookupReturnField: '',
      PromptID: '',
      Condition: '',
    }]);

    await session.ApplyAsync();
    const retryOut = await session.RetryFailedAsync();
    expect(retryOut?.Success).toBe(true);
    expect(routeOp).toHaveBeenLastCalledWith(
      ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
      expect.objectContaining({ Mode: 'apply', RecordKeys: ['ID|c-2'], PreviewToken: undefined }),
      expect.anything(),
    );
  });

  it('falls back to client SelectedRows multi-field IsNameField display name when server echoes raw RecordKey, and passes PreviewLimit + sampling flags', async () => {
    const fields = [
      makeField({ Name: 'ID', IsPrimaryKey: true, Sequence: 1 }),
      makeField({ Name: 'FirstName', IsNameField: true, Sequence: 2 }),
      makeField({ Name: 'LastName', IsNameField: true, Sequence: 3 }),
      makeField({ Name: 'MiddleName', Sequence: 4 }),
    ];
    const peopleEntity = new EntityInfo({ ID: 'ent-people', Name: 'People', AllowUpdateAPI: true });
    Object.defineProperty(peopleEntity, 'Fields', { value: fields, configurable: true });
    peopleEntity.GetUserPermisions = vi.fn().mockReturnValue({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false });
    const emptyDenied = new Set<string>();
    peopleEntity.GetDeniedReadFields = vi.fn().mockReturnValue(emptyDenied);
    peopleEntity.GetEffectiveDeniedReadFields = vi.fn().mockReturnValue(emptyDenied);
    peopleEntity.GetDeniedUpdateFields = vi.fn().mockReturnValue(new Set<string>());

    const routeOp = vi.fn().mockResolvedValue({
      Success: true,
      Output: {
        Success: true,
        Mode: 'preview',
        PreviewToken: 'tok-sampled',
        TotalAttempted: 120,
        PreviewSampled: true,
        PreviewedRecordCount: 50,
        ChangedRecordCount: 50,
        UpdatedCount: 0,
        SkippedCount: 0,
        FailedCount: 0,
        FailedRecordKeys: [],
        Diffs: [
          { RecordKey: 'ID|p-1', RecordDisplayName: 'ID|p-1', FieldName: 'MiddleName', OldValue: null, NewValue: 'Roberto', Status: 'ready' },
          { RecordKey: 'ID|p-1', RecordDisplayName: 'ID|p-1', FieldName: 'LastName', OldValue: 'Ledoux', NewValue: 'Ledoux-Y', Status: 'ready' },
        ],
        ValidationErrors: [],
        Warnings: [],
      },
    });
    const provider = makeProvider(peopleEntity, { routeOp });
    const session = new BulkEditSessionCore({
      Entity: peopleEntity,
      CurrentUser: makeUser(),
      Provider: provider,
      SelectedRows: [{ ID: 'p-1', FirstName: 'Jarek', LastName: 'Ledoux', MiddleName: null }],
    });

    session.SetRules([{
      Id: 'r1',
      TargetField: 'MiddleName',
      SourceKind: 'static',
      StaticValue: 'Roberto',
      SourceField: 'MiddleName',
      FormulaExpression: '',
      LookupEntity: '',
      LookupMatchField: '',
      LookupMatchValueField: '',
      LookupReturnField: '',
      PromptID: '',
      Condition: '',
    }]);

    await session.RunPreviewAsync();
    expect(routeOp).toHaveBeenCalledWith(
      ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
      expect.objectContaining({ Mode: 'preview', PreviewLimit: 50 }),
    );
    const snap = session.GetSnapshot();
    expect(snap.Preview.PreviewSampled).toBe(true);
    expect(snap.Preview.PreviewedRecordCount).toBe(50);
    expect(snap.Preview.TotalRecordCount).toBe(120);
    expect(snap.Preview.Items.every((i) => i.RecordDisplayName === 'Jarek Ledoux')).toBe(true);
  });

  it('SaveAsTemplateAsync sets ScopeType=Filter + Description, surfaces LatestResult.CompleteMessage on failure, and refreshes Templates on success', async () => {
    const entity = makeEntity();
    const rpEntity = makeEntity();
    Object.defineProperty(rpEntity, 'Name', { value: 'MJ: Record Processes', configurable: true });

    let savedRecord: Record<string, unknown> | null = null;
    let shouldSucceed = false;

    const provider = makeProvider(entity, { allowRoot: true, allowQuick: true, allowRules: true });
    provider.EntityByName = (name: string) => {
      if (name.toLowerCase() === 'mj: record processes') return rpEntity;
      if (name.toLowerCase() === entity.Name.toLowerCase()) return entity;
      return undefined;
    };
    (provider.GetEntityObject as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      const rec: Record<string, unknown> = {
        ID: 'rp-new-1',
        LatestResult: { CompleteMessage: 'DB constraint failure: ScopeType invalid' },
        NewRecord: vi.fn(),
        Save: vi.fn(async () => {
          savedRecord = { ...rec };
          return shouldSucceed;
        }),
      };
      return rec;
    });

    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({
        Success: true,
        Results: [
          {
            ID: 'rp-new-1',
            Name: 'People Cleanup',
            Description: 'Standardizes middle and last name',
            Configuration: JSON.stringify({ Rules: [{ TargetField: 'LastName', Source: { Kind: 'static', Value: 'Chen' } }] }),
          },
        ],
      }),
    } as unknown as RunView);

    const session = new BulkEditSessionCore({
      Entity: entity,
      CurrentUser: makeUser(),
      Provider: provider,
      SelectedRows: [{ ID: '1', LastName: 'Chen', Status: 'Lead' }],
    });

    // Failure case: surfaces exact LatestResult.CompleteMessage instead of failing silently
    const failed = await session.SaveAsTemplateAsync('People Cleanup', 'Standardizes middle and last name');
    expect(failed).toBe(false);
    expect(savedRecord?.['ScopeType']).toBe('Filter');
    expect(savedRecord?.['Description']).toBe('Standardizes middle and last name');
    expect(session.GetSnapshot().TemplateFeedback?.ErrorMessage).toContain('DB constraint failure');

    // Success case: sets ActiveTemplateId, refreshes Templates immediately, sets green StatusMessage
    shouldSucceed = true;
    const ok = await session.SaveAsTemplateAsync('People Cleanup', 'Standardizes middle and last name');
    expect(ok).toBe(true);
    const snap = session.GetSnapshot();
    expect(snap.ActiveTemplateId).toBe('rp-new-1');
    expect(snap.Templates).toHaveLength(1);
    expect(snap.Templates[0]?.Name).toBe('People Cleanup');
    expect(snap.TemplateFeedback?.ErrorMessage).toBeUndefined();
    expect(snap.TemplateFeedback?.StatusMessage).toContain('Saved template "People Cleanup".');

    rvSpy.mockRestore();
  });
});
