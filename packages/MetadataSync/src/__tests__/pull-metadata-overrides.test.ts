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
  SelectRootOverrideForPull,
  type PullMetadataOverrideRow,
} from '../lib/pull-metadata-overrides';

const PROMPT_ENTITY_ID = '11111111-0000-4000-8000-000000000001';
const OVERRIDE_ENTITY_ID = '11111111-0000-4000-8000-000000000099';
const PROMPT_ENTITY_NAME = 'MJ: AI Prompts';
const RECORD_1_ID = 'A0000000-0000-4000-8000-000000000001';
const RECORD_2_ID = 'A0000000-0000-4000-8000-000000000002';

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

function makePrompt(id: string, fields: { Name: string; Temperature: number | null; IsActive: boolean; Description: string | null }): BaseEntity {
  const entity = new TestPromptEntity(promptEntityInfo);
  entity.Set('ID', id);
  entity.Set('Name', fields.Name);
  entity.Set('Temperature', fields.Temperature);
  entity.Set('IsActive', fields.IsActive);
  entity.Set('Description', fields.Description);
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

  function stubRunView(records: BaseEntity[], overrides: PullMetadataOverrideRow[], overrideQueryFailure?: string) {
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
        return {
          Success: true,
          Results: overrides,
          RowCount: overrides.length,
          TotalRowCount: overrides.length,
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
    overrides: PullMetadataOverrideRow[],
    extraOptions: Partial<PullOptions> = {},
    overrideQueryFailure?: string,
  ) {
    const spy = stubRunView(records, overrides, overrideQueryFailure);
    const result = await service.Pull(
      { entity: PROMPT_ENTITY_NAME, targetDir: dir, ...extraOptions },
      { onWarn: (m) => warnings.push(m) },
    );
    return { result, spy };
  }

  it('substitutes root StoredCoreValue across multi-layer chains (Core -> App1 -> Install) and emits warnings by default', async () => {
    const dir = await createPromptDir(root);
    // DB currently holds the install-layer overridden values.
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
      // Intentionally uses lowercase UUID in RecordID to verify UUID-case-insensitive matching.
      {
        ID: 'B0000000-0000-4000-8000-000000000001',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID.toLowerCase()}`,
        FieldName: 'Name',
        StoredCoreValue: 'Core Name',
        Status: 'Active',
      },
      {
        ID: 'B0000000-0000-4000-8000-000000000002',
        ParentID: 'b0000000-0000-4000-8000-000000000001',
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'Name',
        StoredCoreValue: 'App1 Name',
        Status: 'Active',
      },
      // CoreChanged numeric override
      {
        ID: 'B0000000-0000-4000-8000-000000000003',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'Temperature',
        StoredCoreValue: '0.35',
        Status: 'CoreChanged',
      },
      // Invalid boolean override (still protected!)
      {
        ID: 'B0000000-0000-4000-8000-000000000004',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'IsActive',
        StoredCoreValue: 'true',
        Status: 'Invalid',
      },
      // Conflict override whose root StoredCoreValue is SQL NULL
      {
        ID: 'B0000000-0000-4000-8000-000000000005',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'Description',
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
        StoredCoreValue: 'Should Not Be Used (Disabled)',
        Status: 'Disabled',
      },
      {
        ID: 'B0000000-0000-4000-8000-000000000007',
        ParentID: null,
        RecordID: `ID|${RECORD_2_ID}`,
        FieldName: 'Temperature',
        StoredCoreValue: '0.99',
        Status: 'Orphaned',
      },
    ];

    const { spy } = await pullPrompts(dir, [prompt1, prompt2], overrides);

    // Only ONE override query for the entity across all records.
    const overrideCalls = spy.mock.calls.filter(([p]) => p.EntityName === 'MJ: Metadata Overrides');
    expect(overrideCalls).toHaveLength(1);

    const written: RecordData[] = await fs.readJson(path.join(dir, '.prompts.json'));
    expect(written).toHaveLength(2);

    const exported1 = written.find((r) => r.primaryKey?.ID === RECORD_1_ID);
    const exported2 = written.find((r) => r.primaryKey?.ID === RECORD_2_ID);

    // Prompt 1 exports ROOT StoredCoreValue for all 4 participating overridden fields.
    expect(exported1?.fields.Name).toBe('Core Name');
    expect(exported1?.fields.Temperature).toBe(0.35);
    expect(exported1?.fields.IsActive).toBe(true);
    expect(exported1?.fields.Description).toBeNull();

    // Prompt 2 ignores Disabled & Orphaned overrides and exports DB values.
    expect(exported2?.fields.Name).toBe('Unmodified Core Prompt');
    expect(exported2?.fields.Temperature).toBe(0.2);

    // Source BaseEntity objects were NOT mutated in-place.
    expect(prompt1.Get('Name')).toBe('Install Overridden Name');

    // Clear warning emitted for each substituted field.
    const overrideWarnings = warnings.filter((w) => w.includes('Pull kept root StoredCoreValue'));
    expect(overrideWarnings).toHaveLength(4);
    expect(overrideWarnings.some((w) => w.includes(`${PROMPT_ENTITY_NAME}[${RECORD_1_ID}].Name`))).toBe(true);
    expect(overrideWarnings.some((w) => w.includes(`${PROMPT_ENTITY_NAME}[${RECORD_1_ID}].Temperature`))).toBe(true);
    expect(overrideWarnings.some((w) => w.includes(`${PROMPT_ENTITY_NAME}[${RECORD_1_ID}].IsActive`))).toBe(true);
    expect(overrideWarnings.some((w) => w.includes(`${PROMPT_ENTITY_NAME}[${RECORD_1_ID}].Description`))).toBe(true);
  });

  it('exports effective database values without querying overrides when includeOverrides is true', async () => {
    const dir = await createPromptDir(root);
    const prompt1 = makePrompt(RECORD_1_ID, {
      Name: 'Install Overridden Name',
      Temperature: 0.95,
      IsActive: false,
      Description: 'Install Description',
    });

    const overrides: PullMetadataOverrideRow[] = [
      {
        ID: 'B0000000-0000-4000-8000-000000000001',
        ParentID: null,
        RecordID: `ID|${RECORD_1_ID}`,
        FieldName: 'Name',
        StoredCoreValue: 'Core Name',
        Status: 'Active',
      },
    ];

    const { spy } = await pullPrompts(dir, [prompt1], overrides, { includeOverrides: true });

    const overrideCalls = spy.mock.calls.filter(([p]) => p.EntityName === 'MJ: Metadata Overrides');
    expect(overrideCalls).toHaveLength(0);

    const written: RecordData[] = await fs.readJson(path.join(dir, '.prompts.json'));
    expect(written[0]?.fields.Name).toBe('Install Overridden Name');
    expect(written[0]?.fields.Temperature).toBe(0.95);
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

  it('fails closed when the Metadata Overrides lookup fails or StoredCoreValue is corrupt', async () => {
    const dir = await createPromptDir(root);
    const prompt1 = makePrompt(RECORD_1_ID, {
      Name: 'Overridden Name',
      Temperature: 0.5,
      IsActive: true,
      Description: null,
    });

    // 1. Query failure fails closed (never leaks OverrideValue into files).
    await expect(
      pullPrompts(dir, [prompt1], [], {}, 'Permission denied'),
    ).rejects.toThrow(/Failed to load Metadata Overrides/);
    expect(await fs.pathExists(path.join(dir, '.prompts.json'))).toBe(false);

    // 2. Corrupt StoredCoreValue on a numeric column fails closed.
    await expect(
      pullPrompts(dir, [prompt1], [
        {
          ID: 'B0000000-0000-4000-8000-000000000011',
          ParentID: null,
          RecordID: `ID|${RECORD_1_ID}`,
          FieldName: 'Temperature',
          StoredCoreValue: 'not-a-number',
          Status: 'Active',
        },
      ]),
    ).rejects.toThrow(/invalid StoredCoreValue/);
  });

  it('canonicalizes composite primary keys regardless of segment order and picks deterministic root on sibling conflict', () => {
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
      'KeyName|alpha||EntityID|A0000000-0000-4000-8000-000000000001',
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
        StoredCoreValue: 'Older Core',
        Status: 'Conflict',
        __mj_UpdatedAt: '2026-12-01T00:00:00Z',
      },
      {
        ID: 'C0000000-0000-4000-8000-000000000002',
        ParentID: null,
        RecordID: 'ID|1',
        FieldName: 'Name',
        StoredCoreValue: 'Newer Core',
        Status: 'Conflict',
        __mj_UpdatedAt: '2026-12-07T00:00:00Z',
      },
    ]);
    expect(winner?.ID).toBe('C0000000-0000-4000-8000-000000000002');
    expect(winner?.StoredCoreValue).toBe('Newer Core');
  });
});
