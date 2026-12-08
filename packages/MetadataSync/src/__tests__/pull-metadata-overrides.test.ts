import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { BaseEntity, EntityInfo, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { PullService, PullOptions } from '../services/PullService';
import { SyncEngine, RecordData } from '../lib/sync-engine';
import { resetMissingEntitySubclassWarnings } from '../lib/entity-subclass-guard';
import {
  CanonicalizePullRecordKey,
  MetadataOverridePullError,
  ResolvePullOverrideFieldEntry,
  SelectRootOverrideForPull,
  type PullMetadataOverrideRow,
} from '../lib/pull-metadata-overrides';

const PROMPT_ENTITY_ID = '11111111-0000-4000-8000-000000000001';
const SUBTYPE_ENTITY_ID = '11111111-0000-4000-8000-000000000002';
const EMBED_ENTITY_ID = '11111111-0000-4000-8000-000000000003';
const OVERRIDE_ENTITY_ID = '11111111-0000-4000-8000-000000000099';
const PROMPT_ENTITY_NAME = 'MJ: AI Prompts';
const SUBTYPE_ENTITY_NAME = 'MJ: Specialized Prompts';
const EMBED_ENTITY_NAME = 'MJ: Prompt Profiles';
const RECORD_1_ID = 'A0000000-0000-4000-8000-000000000001';
const RECORD_2_ID = 'A0000000-0000-4000-8000-000000000002';
const EMBED_1_ID = 'A0000000-0000-4000-8000-000000000050';

class TestPromptEntity extends BaseEntity {}

const promptEntityInfo = new EntityInfo({
  ID: PROMPT_ENTITY_ID,
  Name: PROMPT_ENTITY_NAME,
  BaseTable: 'AIPrompt',
  BaseView: 'vwAIPrompts',
  Status: 'Active',
  AllowMetadataOverrides: true,
  Fields: [
    { ID: 'f-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
    { ID: 'f-name', Name: 'Name', Type: 'nvarchar', AllowsNull: false, Status: 'Active' },
    { ID: 'f-temp', Name: 'Temperature', Type: 'float', AllowsNull: true, Status: 'Active' },
    { ID: 'f-active', Name: 'IsActive', Type: 'bit', AllowsNull: false, Status: 'Active' },
    { ID: 'f-desc', Name: 'Description', Type: 'nvarchar', AllowsNull: true, Status: 'Active' },
    {
      ID: 'f-profile',
      Name: 'ProfileID',
      Type: 'uniqueidentifier',
      AllowsNull: true,
      Status: 'Active',
      RelatedEntity: EMBED_ENTITY_NAME,
    },
  ],
});

const subtypeEntityInfo = new EntityInfo({
  ID: SUBTYPE_ENTITY_ID,
  Name: SUBTYPE_ENTITY_NAME,
  BaseTable: 'SpecializedPrompt',
  BaseView: 'vwSpecializedPrompts',
  Status: 'Active',
  AllowMetadataOverrides: true,
  Fields: [
    { ID: 'sf-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
    { ID: 'sf-tuning', Name: 'TuningNotes', Type: 'nvarchar', AllowsNull: true, Status: 'Active' },
  ],
});

const embedEntityInfo = new EntityInfo({
  ID: EMBED_ENTITY_ID,
  Name: EMBED_ENTITY_NAME,
  BaseTable: 'PromptProfile',
  BaseView: 'vwPromptProfiles',
  Status: 'Active',
  AllowMetadataOverrides: true,
  Fields: [
    { ID: 'ef-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
    { ID: 'ef-label', Name: 'ProfileLabel', Type: 'nvarchar', AllowsNull: false, Status: 'Active' },
  ],
});

const metadataOverrideEntityInfo = new EntityInfo({
  ID: OVERRIDE_ENTITY_ID,
  Name: 'MJ: Metadata Overrides',
  BaseTable: 'MetadataOverride',
  BaseView: 'vwMetadataOverrides',
  Status: 'Active',
  AllowMetadataOverrides: false,
  Fields: [
    { ID: 'mo-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
  ],
});

function makePrompt(
  id: string,
  fields: { Name: string; Temperature: number | null; IsActive: boolean; Description: string | null; ProfileID?: string | null },
): BaseEntity {
  const entity = new TestPromptEntity(promptEntityInfo);
  entity.Set('ID', id);
  entity.Set('Name', fields.Name);
  entity.Set('Temperature', fields.Temperature);
  entity.Set('IsActive', fields.IsActive);
  entity.Set('Description', fields.Description);
  if (fields.ProfileID !== undefined) {
    entity.Set('ProfileID', fields.ProfileID);
  }
  return entity;
}

async function createPromptDir(root: string): Promise<string> {
  const dir = path.join(root, 'prompts');
  await fs.ensureDir(dir);
  await fs.writeJson(path.join(dir, '.mj-sync.json'), {
    entity: PROMPT_ENTITY_NAME,
    filePattern: '.*.json',
    pull: {
      createNewFileIfNotFound: true,
      newFileName: '.prompts.json',
      appendRecordsToExistingFile: true,
      updateExistingRecords: true,
      mergeStrategy: 'overwrite',
      backupBeforeUpdate: false,
    },
  });
  return dir;
}

describe('PullService Metadata Override export protection (Slice 5)', () => {
  const originalCwd = process.cwd();
  let root: string;
  let service: PullService;
  let syncEngine: SyncEngine;
  let warnings: string[];

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'mj-pull-overrides-'));
    resetMissingEntitySubclassWarnings();
    const user = new UserInfo(null, { ID: 'user-1', Name: 'Admin', Email: 'admin@example.com' });
    syncEngine = new SyncEngine(user);
    vi.spyOn(syncEngine, 'getEntityInfo').mockImplementation((name: string) => {
      if (name === PROMPT_ENTITY_NAME) return promptEntityInfo;
      if (name === SUBTYPE_ENTITY_NAME) return subtypeEntityInfo;
      if (name === EMBED_ENTITY_NAME) return embedEntityInfo;
      if (name === 'MJ: Metadata Overrides') return metadataOverrideEntityInfo;
      return null;
    });
    service = new PullService(syncEngine, user);
    warnings = [];
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    vi.restoreAllMocks();
    await fs.remove(root);
  });

  function stubRunView(
    records: BaseEntity[],
    overridesByEntityId: Record<string, PullMetadataOverrideRow[]>,
    overrideQueryFailure?: string,
  ) {
    return vi.spyOn(RunView.prototype, 'RunView').mockImplementation((async (params: RunViewParams) => {
      if (params.EntityName === 'MJ: Metadata Overrides') {
        if (overrideQueryFailure) {
          return {
            Success: false,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: overrideQueryFailure,
          } as RunViewResult<PullMetadataOverrideRow>;
        }
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        const matched = Object.entries(overridesByEntityId)
          .filter(([entityId]) => filter.toLowerCase().includes(entityId.toLowerCase()))
          .flatMap(([, rows]) => rows);
        return {
          Success: true,
          Results: matched,
          RowCount: matched.length,
          TotalRowCount: matched.length,
          ExecutionTime: 0,
          ErrorMessage: '',
        } as RunViewResult<PullMetadataOverrideRow>;
      }
      return {
        Success: true,
        Results: records,
        RowCount: records.length,
        TotalRowCount: records.length,
        ExecutionTime: 0,
        ErrorMessage: '',
      } as RunViewResult<BaseEntity>;
    }) as typeof RunView.prototype.RunView);
  }

  async function pullPrompts(
    dir: string,
    records: BaseEntity[],
    overrides: PullMetadataOverrideRow[] | Record<string, PullMetadataOverrideRow[]>,
    extraOptions: Partial<PullOptions> = {},
    overrideQueryFailure?: string,
  ) {
    const map = Array.isArray(overrides) ? { [PROMPT_ENTITY_ID]: overrides } : overrides;
    const spy = stubRunView(records, map, overrideQueryFailure);
    const result = await service.Pull(
      { entity: PROMPT_ENTITY_NAME, targetDir: dir, ...extraOptions },
      { onWarn: (m) => warnings.push(m) },
    );
    return { result, spy };
  }

  it('substitutes root StoredCoreValue across multi-layer chains when DB holds OverrideValue, ignores Disabled/Orphaned, and emits warnings', async () => {
    const dir = await createPromptDir(root);
    const prompt1 = makePrompt(RECORD_1_ID, {
      Name: 'Install Overridden Name',
      Temperature: 0.95,
      IsActive: false,
      Description: 'Install Description',
    });
    const prompt2 = makePrompt(RECORD_2_ID, {
      Name: 'Unmodified Core Prompt',
      Temperature: 0.2,
      IsActive: true,
      Description: null,
    });

    const overrides: PullMetadataOverrideRow[] = [
      // Multi-layer chain on Name: Core ("Core Name") -> App1 ("App1 Name") -> Install ("Install Overridden Name")
      {
        ID: 'B0000000-0000-4000-8000-000000000001',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID.toLowerCase()}`,
        FieldName: 'Name',
        OverrideValue: 'App1 Name',
        StoredCoreValue: 'Core Name',
        Status: 'Active',
      },
      {
        ID: 'B0000000-0000-4000-8000-000000000002',
        ParentID: 'b0000000-0000-4000-8000-000000000001',
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'Name',
        OverrideValue: 'Install Overridden Name',
        StoredCoreValue: 'App1 Name',
        Status: 'Active',
      },
      // CoreChanged numeric override materialized at 0.95 -> restore Core 0.35
      {
        ID: 'B0000000-0000-4000-8000-000000000003',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'Temperature',
        OverrideValue: '0.95',
        StoredCoreValue: '0.35',
        Status: 'CoreChanged',
      },
      // Invalid boolean override whose DB value matches OverrideValue (false) -> restore Core (true)
      {
        ID: 'B0000000-0000-4000-8000-000000000004',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'IsActive',
        OverrideValue: 'false',
        StoredCoreValue: 'true',
        Status: 'Invalid',
      },
      // Conflict override whose root StoredCoreValue is SQL NULL
      {
        ID: 'B0000000-0000-4000-8000-000000000005',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'Description',
        OverrideValue: 'Install Description',
        StoredCoreValue: null,
        Status: 'Conflict',
        __mj_UpdatedAt: '2026-12-07T12:00:00Z',
      },
      // Disabled & Orphaned overrides on Prompt 2 must be ignored
      {
        ID: 'B0000000-0000-4000-8000-000000000006',
        ParentID: null,
        RecordID: `ID|${RECORD_2_ID}`,
        FieldName: 'Name',
        OverrideValue: 'Unmodified Core Prompt',
        StoredCoreValue: 'Should Not Be Used (Disabled)',
        Status: 'Disabled',
      },
      {
        ID: 'B0000000-0000-4000-8000-000000000007',
        ParentID: null,
        RecordID: `ID|${RECORD_2_ID}`,
        FieldName: 'Temperature',
        OverrideValue: '0.2',
        StoredCoreValue: '0.99',
        Status: 'Orphaned',
      },
    ];

    const { spy } = await pullPrompts(dir, [prompt1, prompt2], overrides);

    const overrideCalls = spy.mock.calls.filter(([p]) => p.EntityName === 'MJ: Metadata Overrides');
    expect(overrideCalls).toHaveLength(1);

    const written: RecordData[] = await fs.readJson(path.join(dir, '.prompts.json'));
    const exported1 = written.find((r) => r.primaryKey?.ID === RECORD_1_ID);
    const exported2 = written.find((r) => r.primaryKey?.ID === RECORD_2_ID);

    expect(exported1?.fields.Name).toBe('Core Name');
    expect(exported1?.fields.Temperature).toBe(0.35);
    expect(exported1?.fields.IsActive).toBe(true);
    expect(exported1?.fields.Description).toBeNull();

    expect(exported2?.fields.Name).toBe('Unmodified Core Prompt');
    expect(exported2?.fields.Temperature).toBe(0.2);

    // Source BaseEntity objects were NOT mutated in-place.
    expect(prompt1.Get('Name')).toBe('Install Overridden Name');

    const overrideWarnings = warnings.filter((w) => w.includes('Pull kept root StoredCoreValue'));
    expect(overrideWarnings).toHaveLength(4);
  });

  it('Blocker 1: skips substitution/warning when live DB already matches Core (e.g. Invalid at Core) and preserves unreconciled CoreNew values with warning', async () => {
    const dir = await createPromptDir(root);
    // Name: Invalid override was rejected on apply, so DB stayed at Core ('Core Name') -> NO substitution & NO warning!
    // Description: Unreconciled Core update ('CoreNew Value') matches neither StoredCoreValue ('CoreOld') nor OverrideValue ('LocalOverride') -> KEEP 'CoreNew Value' + warn!
    const prompt1 = makePrompt(RECORD_1_ID, {
      Name: 'Core Name',
      Temperature: 0.4,
      IsActive: true,
      Description: 'CoreNew Value',
    });

    const overrides: PullMetadataOverrideRow[] = [
      {
        ID: 'B0000000-0000-4000-8000-000000000021',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'Name',
        OverrideValue: 'Bad Invalid Value',
        StoredCoreValue: 'Core Name',
        Status: 'Invalid',
      },
      {
        ID: 'B0000000-0000-4000-8000-000000000022',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'Description',
        OverrideValue: 'LocalOverride',
        StoredCoreValue: 'CoreOld',
        Status: 'Active',
      },
    ];

    await pullPrompts(dir, [prompt1], overrides);

    const written: RecordData[] = await fs.readJson(path.join(dir, '.prompts.json'));
    expect(written[0]?.fields.Name).toBe('Core Name');
    // Unreconciled CoreNew value is NOT overwritten with stale CoreOld!
    expect(written[0]?.fields.Description).toBe('CoreNew Value');

    // Zero false warning for Name (already at Core); clear unreconciled warning for Description!
    expect(warnings.some((w) => w.includes('.Name'))).toBe(false);
    expect(warnings.some((w) => w.includes('.Description') && w.includes('Pull kept live DB value'))).toBe(true);
  });

  it('Blocker 2: resolves multi-branch Conflict leaf-first to winning branch root and bridges across Disabled ancestors', () => {
    // Multi-branch Conflict: RootA (T1) -> ChildA (T3, winning leaf) vs RootB (T2, losing root leaf).
    // Leaf-first MUST pick ChildA (T3 > T2) and walk up to RootA (NOT RootB)!
    const conflictEntry = ResolvePullOverrideFieldEntry([
      {
        ID: 'C0000000-0000-4000-8000-000000000001',
        ParentID: null,
        RecordID: 'ID|1',
        FieldName: 'Name',
        OverrideValue: 'AppA',
        StoredCoreValue: 'CoreFromBranchA',
        Status: 'CoreChanged',
        __mj_UpdatedAt: '2026-12-01T00:00:00Z',
      },
      {
        ID: 'C0000000-0000-4000-8000-000000000002',
        ParentID: 'C0000000-0000-4000-8000-000000000001',
        RecordID: 'ID|1',
        FieldName: 'Name',
        OverrideValue: 'InstallOnA',
        StoredCoreValue: 'AppA',
        Status: 'Conflict',
        __mj_UpdatedAt: '2026-12-08T00:00:00Z',
      },
      {
        ID: 'C0000000-0000-4000-8000-000000000003',
        ParentID: null,
        RecordID: 'ID|1',
        FieldName: 'Name',
        OverrideValue: 'AppB',
        StoredCoreValue: 'StaleCoreFromBranchB',
        Status: 'Conflict',
        __mj_UpdatedAt: '2026-12-05T00:00:00Z',
      },
    ]);
    expect(conflictEntry?.WinningLeafOverride.ID).toBe('C0000000-0000-4000-8000-000000000002');
    expect(conflictEntry?.RootOverride.ID).toBe('C0000000-0000-4000-8000-000000000001');
    expect(conflictEntry?.RootOverride.StoredCoreValue).toBe('CoreFromBranchA');

    // Disabled bridge: Root(Active) -> Mid(Disabled) -> Leaf(Active) MUST bridge back to Root!
    const bridgedEntry = ResolvePullOverrideFieldEntry([
      {
        ID: 'D0000000-0000-4000-8000-000000000001',
        ParentID: null,
        RecordID: 'ID|1',
        FieldName: 'Name',
        OverrideValue: 'RootVal',
        StoredCoreValue: 'TrueOriginalCore',
        Status: 'Active',
      },
      {
        ID: 'D0000000-0000-4000-8000-000000000002',
        ParentID: 'D0000000-0000-4000-8000-000000000001',
        RecordID: 'ID|1',
        FieldName: 'Name',
        OverrideValue: 'MidDisabledVal',
        StoredCoreValue: 'RootVal',
        Status: 'Disabled',
      },
      {
        ID: 'D0000000-0000-4000-8000-000000000003',
        ParentID: 'D0000000-0000-4000-8000-000000000002',
        RecordID: 'ID|1',
        FieldName: 'Name',
        OverrideValue: 'LeafVal',
        StoredCoreValue: 'MidDisabledVal',
        Status: 'Active',
      },
    ]);
    expect(bridgedEntry?.WinningLeafOverride.ID).toBe('D0000000-0000-4000-8000-000000000003');
    expect(bridgedEntry?.RootOverride.ID).toBe('D0000000-0000-4000-8000-000000000001');
    expect(bridgedEntry?.RootOverride.StoredCoreValue).toBe('TrueOriginalCore');
  });

  it('Blocker 3: protects processExtension (IsA child) and processEmbeds (1:1 embed) fields on pull', async () => {
    const dir = await createPromptDir(root);
    const parent = makePrompt(RECORD_1_ID, {
      Name: 'Core Prompt',
      Temperature: 0.5,
      IsActive: true,
      Description: null,
      ProfileID: EMBED_1_ID,
    });

    // Attach an IsA child extension whose TuningNotes column is overridden in DB.
    const childExtension = new TestPromptEntity(subtypeEntityInfo);
    childExtension.Set('ID', RECORD_1_ID);
    childExtension.Set('TuningNotes', 'Overridden Extension Notes');
    Object.defineProperty(parent, 'ISAChild', { value: childExtension, configurable: true });

    // Attach a 1:1 embedded Profile object whose ProfileLabel column is overridden in DB.
    const embeddedProfile = new TestPromptEntity(embedEntityInfo);
    embeddedProfile.Set('ID', EMBED_1_ID);
    embeddedProfile.Set('ProfileLabel', 'Overridden Embed Label');
    (parent as unknown as Record<string, unknown>)['ProfileID_Object'] = embeddedProfile;

    await pullPrompts(dir, [parent], {
      [PROMPT_ENTITY_ID]: [],
      [SUBTYPE_ENTITY_ID]: [
        {
          ID: 'E0000000-0000-4000-8000-000000000001',
          ParentID: null,
          RecordID: `ID|${RECORD_1_ID}`,
          FieldName: 'TuningNotes',
          OverrideValue: 'Overridden Extension Notes',
          StoredCoreValue: 'Core Extension Notes',
          Status: 'Active',
        },
      ],
      [EMBED_ENTITY_ID]: [
        {
          ID: 'E0000000-0000-4000-8000-000000000002',
          ParentID: null,
          RecordID: `ID|${EMBED_1_ID}`,
          FieldName: 'ProfileLabel',
          OverrideValue: 'Overridden Embed Label',
          StoredCoreValue: 'Core Embed Label',
          Status: 'Active',
        },
      ],
    });

    const written: RecordData[] = await fs.readJson(path.join(dir, '.prompts.json'));
    const extFields = (written[0]?.extension?.fields ?? {}) as Record<string, unknown>;
    expect(extFields['TuningNotes']).toBe('Core Extension Notes');
    expect(written[0]?.embeds?.ProfileID?.fields?.ProfileLabel).toBe('Core Embed Label');
    expect(warnings.some((w) => w.includes(`${SUBTYPE_ENTITY_NAME}[${RECORD_1_ID}].TuningNotes`))).toBe(true);
    expect(warnings.some((w) => w.includes(`${EMBED_ENTITY_NAME}[${EMBED_1_ID}].ProfileLabel`))).toBe(true);
  });

  it('exports effective database values without querying overrides when includeOverrides is true', async () => {
    const dir = await createPromptDir(root);
    const prompt1 = makePrompt(RECORD_1_ID, {
      Name: 'Install Overridden Name',
      Temperature: 0.95,
      IsActive: false,
      Description: 'Install Description',
    });

    const { spy } = await pullPrompts(
      dir,
      [prompt1],
      [
        {
          ID: 'B0000000-0000-4000-8000-000000000001',
          ParentID: null,
          RecordID: `ID|${RECORD_1_ID}`,
          FieldName: 'Name',
          OverrideValue: 'Install Overridden Name',
          StoredCoreValue: 'Core Name',
          Status: 'Active',
        },
      ],
      { includeOverrides: true },
    );

    const overrideCalls = spy.mock.calls.filter(([p]) => p.EntityName === 'MJ: Metadata Overrides');
    expect(overrideCalls).toHaveLength(0);

    const written: RecordData[] = await fs.readJson(path.join(dir, '.prompts.json'));
    expect(written[0]?.fields.Name).toBe('Install Overridden Name');
    expect(warnings.some((w) => w.includes('StoredCoreValue'))).toBe(false);
  });

  it('protects multi-file pulls identically to single-file pulls', async () => {
    const dir = await createPromptDir(root);
    const prompt1 = makePrompt(RECORD_1_ID, {
      Name: 'Overridden MultiFile Name',
      Temperature: 0.8,
      IsActive: true,
      Description: 'Desc',
    });

    await pullPrompts(
      dir,
      [prompt1],
      [
        {
          ID: 'B0000000-0000-4000-8000-000000000010',
          ParentID: null,
          RecordID: `ID|${RECORD_1_ID}`,
          FieldName: 'Name',
          OverrideValue: 'Overridden MultiFile Name',
          StoredCoreValue: 'Core MultiFile Name',
          Status: 'Active',
        },
      ],
      { multiFile: '.all-prompts.json' },
    );

    const written: RecordData[] = await fs.readJson(path.join(dir, '.all-prompts.json'));
    expect(written[0]?.fields.Name).toBe('Core MultiFile Name');
    expect(warnings.some((w) => w.includes('Pull kept root StoredCoreValue'))).toBe(true);
  });

  it('fails closed when override metadata is missing, lookup fails, or StoredCoreValue is corrupt', async () => {
    const dir = await createPromptDir(root);
    const prompt1 = makePrompt(RECORD_1_ID, {
      Name: 'Overridden Name',
      Temperature: 0.5,
      IsActive: true,
      Description: null,
    });

    // 1. Query failure fails closed.
    await expect(
      pullPrompts(dir, [prompt1], [], {}, 'Permission denied'),
    ).rejects.toThrow(/Failed to load Metadata Overrides/);
    expect(await fs.pathExists(path.join(dir, '.prompts.json'))).toBe(false);

    // 2. Corrupt StoredCoreValue on a materialized numeric override fails closed.
    await expect(
      pullPrompts(dir, [prompt1], [
        {
          ID: 'B0000000-0000-4000-8000-000000000011',
          ParentID: null,
          RecordID: `ID|${RECORD_1_ID}`,
          FieldName: 'Temperature',
          OverrideValue: '0.5',
          StoredCoreValue: 'not-a-number',
          Status: 'Active',
        },
      ]),
    ).rejects.toThrow(/invalid StoredCoreValue/);

    // 3. Nit: Missing 'MJ: Metadata Overrides' metadata on an allowlisted entity fails closed.
    vi.spyOn(syncEngine, 'getEntityInfo').mockImplementation((name: string) =>
      name === PROMPT_ENTITY_NAME ? promptEntityInfo : null,
    );
    await expect(pullPrompts(dir, [prompt1], [])).rejects.toThrow(/metadata is unavailable/i);
  });

  it('propagates MetadataOverridePullError from pull.relatedEntities instead of swallowing it', async () => {
    const dir = path.join(root, 'prompts-with-related');
    await fs.ensureDir(dir);
    await fs.writeJson(path.join(dir, '.mj-sync.json'), {
      entity: PROMPT_ENTITY_NAME,
      filePattern: '.*.json',
      pull: {
        createNewFileIfNotFound: true,
        newFileName: '.prompts.json',
        appendRecordsToExistingFile: true,
        updateExistingRecords: true,
        mergeStrategy: 'overwrite',
        backupBeforeUpdate: false,
        relatedEntities: {
          [EMBED_ENTITY_NAME]: {
            entity: EMBED_ENTITY_NAME,
            foreignKey: 'PromptID',
          },
        },
      },
    });

    const relatedEntityInfo = new EntityInfo({
      ID: EMBED_ENTITY_ID,
      Name: EMBED_ENTITY_NAME,
      BaseTable: 'PromptProfile',
      BaseView: 'vwPromptProfiles',
      Status: 'Active',
      AllowMetadataOverrides: true,
      Fields: [
        { ID: 'ef-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
        { ID: 'ef-prompt', Name: 'PromptID', Type: 'uniqueidentifier', AllowsNull: false, Status: 'Active' },
        { ID: 'ef-label', Name: 'ProfileLabel', Type: 'nvarchar', AllowsNull: false, Status: 'Active' },
        { ID: 'ef-weight', Name: 'Weight', Type: 'float', AllowsNull: true, Status: 'Active' },
      ],
    });

    vi.spyOn(syncEngine, 'getEntityInfo').mockImplementation((name: string) => {
      if (name === PROMPT_ENTITY_NAME) return promptEntityInfo;
      if (name === EMBED_ENTITY_NAME) return relatedEntityInfo;
      if (name === 'MJ: Metadata Overrides') return metadataOverrideEntityInfo;
      return null;
    });

    const parent = makePrompt(RECORD_1_ID, {
      Name: 'Core Prompt',
      Temperature: 0.5,
      IsActive: true,
      Description: null,
    });
    const child = new TestPromptEntity(relatedEntityInfo);
    child.Set('ID', EMBED_1_ID);
    child.Set('PromptID', RECORD_1_ID);
    child.Set('ProfileLabel', 'Child Profile');
    child.Set('Weight', 1.5);

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation((async (params: RunViewParams) => {
      if (params.EntityName === 'MJ: Metadata Overrides') {
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        if (filter.toLowerCase().includes(EMBED_ENTITY_ID.toLowerCase())) {
          return {
            Success: true,
            Results: [
              {
                ID: 'F0000000-0000-4000-8000-000000000001',
                ParentID: null,
                RecordID: `ID|${EMBED_1_ID}`,
                FieldName: 'Weight',
                OverrideValue: '1.5',
                StoredCoreValue: 'not-a-valid-float',
                Status: 'Active',
              },
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
          } as RunViewResult<PullMetadataOverrideRow>;
        }
        return {
          Success: true,
          Results: [],
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 1,
          ErrorMessage: '',
        } as RunViewResult<PullMetadataOverrideRow>;
      }
      if (params.EntityName === EMBED_ENTITY_NAME) {
        return {
          Success: true,
          Results: [child],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 1,
          ErrorMessage: '',
        } as RunViewResult<BaseEntity>;
      }
      return {
        Success: true,
        Results: [parent],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      } as RunViewResult<BaseEntity>;
    }) as typeof RunView.prototype.RunView);

    await expect(
      service.Pull({ entity: PROMPT_ENTITY_NAME, targetDir: dir }),
    ).rejects.toThrow(/invalid StoredCoreValue/);
    expect(await fs.pathExists(path.join(dir, '.prompts.json'))).toBe(false);
    expect(new MetadataOverridePullError('test')).toBeInstanceOf(MetadataOverridePullError);
  });

  it('canonicalizes composite primary keys (with trimming) and selects deterministic root on sibling conflict', () => {
    const compositeInfo = new EntityInfo({
      ID: '11111111-0000-4000-8000-000000000055',
      Name: 'Test: Composite',
      BaseTable: 'Composite',
      BaseView: 'vwComposites',
      Status: 'Active',
      AllowMetadataOverrides: true,
      Fields: [
        { ID: 'c1', Name: 'EntityID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
        { ID: 'c2', Name: 'KeyName', Type: 'nvarchar', IsPrimaryKey: true, AllowsNull: false, Status: 'Active' },
      ],
    });

    const fromRecordId = CanonicalizePullRecordKey(
      compositeInfo,
      ' KeyName|alpha ||EntityID| A0000000-0000-4000-8000-000000000001 ',
    );
    const fromPrimaryKey = CanonicalizePullRecordKey(compositeInfo, {
      EntityID: 'a0000000-0000-4000-8000-000000000001',
      KeyName: 'alpha',
    });
    expect(fromRecordId).toBe(fromPrimaryKey);

    const winner = SelectRootOverrideForPull([
      {
        ID: 'C0000000-0000-4000-8000-000000000001',
        ParentID: null,
        RecordID: 'ID|1',
        FieldName: 'Name',
        OverrideValue: 'App1',
        StoredCoreValue: 'Older Core',
        Status: 'Conflict',
        __mj_UpdatedAt: '2026-12-01T00:00:00Z',
      },
      {
        ID: 'C0000000-0000-4000-8000-000000000002',
        ParentID: null,
        RecordID: 'ID|1',
        FieldName: 'Name',
        OverrideValue: 'App2',
        StoredCoreValue: 'Newer Core',
        Status: 'Conflict',
        __mj_UpdatedAt: '2026-12-07T00:00:00Z',
      },
    ]);
    expect(winner?.ID).toBe('C0000000-0000-4000-8000-000000000002');
    expect(winner?.StoredCoreValue).toBe('Newer Core');
  });
});
