/**
 * Save/Delete data-path tests — driving the REAL SQLServerDataProvider through the
 * full DatabaseProviderBase.Save()/Delete() orchestration with REAL EntityInfo /
 * BaseEntity fixtures, capturing the stored-procedure invocation the provider
 * constructs at the mocked mssql request boundary.
 *
 * Real code under test: Save()/Delete() orchestration, GenerateSaveSQL (generic
 * layer) + the SQL Server save grammar (CoerceSaveFieldValue, RenderSaveCallBinding,
 * WrapSaveCallForResult, WrapSaveCallWithRecordChange), GetCreateUpdateSPName,
 * GenerateDeleteSQL/GetDeleteSQLWithDetails, ValidateDeleteResult, and the
 * ExecuteSQL → executeSQLCore → mssql.Request pipeline.
 *
 * Only mocked: the mssql module and the entity-action/AI-action engines (no-op'd via
 * a protected-hook override so the hermetic test never reaches those subsystems).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());

import mssql from 'mssql';
import type { EntityInfo, UserInfo } from '@memberjunction/core';
import { BaseEntity, EntityInfo as EntityInfoClass, EntitySaveOptions, EntityDeleteOptions, IsConstraintViolation, IsUniqueViolation, Metadata, TRANSACTION_ROLLED_BACK_MESSAGE } from '@memberjunction/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { EntityActionEngineServer } from '@memberjunction/actions';
import { SQLServerDataProvider } from '../SQLServerDataProvider';
import { SQLServerTransactionGroup } from '../SQLServerTransactionGroup';
import { mssqlState, MockConnectionPool, RecordedInput, RecordedQuery } from './helpers/mock-mssql';
import type { ExecuteSQLOptions } from '../types';
import {
  TEST_USER,
  WIDGET_ENTITY_ID,
  TestEntity,
  makeWidgetEntityInfo,
  makeRecordChangesEntityInfo,
  makeSavedWidgetEntity,
  makeNewWidgetEntity,
  savedWidgetRow,
} from './helpers/entity-fixtures';

interface ProviderPrivateSurface {
  _pool: MockConnectionPool;
  _datetimeOffsetTestComplete: boolean;
  _needsDatetimeOffsetAdjustment: boolean;
}

class SaveDeleteTestProvider extends SQLServerDataProvider {
  public EntityActionInvocations: Array<{ BaseType: string; Before: boolean }> = [];
  private testEntities: EntityInfo[] = [];

  public override get Entities(): EntityInfo[] {
    return this.testEntities;
  }

  // The record-change wrappers resolve the core schema from ConfigData, which only
  // exists after a full Config() (metadata load) — pin it for the hermetic harness.
  public override get MJCoreSchemaName(): string {
    return '__mj';
  }

  public SetTestEntities(entities: EntityInfo[]): void {
    this.testEntities = entities;
  }

  public AttachPool(pool: MockConnectionPool): void {
    const surface = this as unknown as ProviderPrivateSurface;
    surface._pool = pool;
    surface._datetimeOffsetTestComplete = true;
    surface._needsDatetimeOffsetAdjustment = false;
  }

  // Entity actions / AI actions are separate subsystems (EntityActionEngineServer,
  // AIEngine) — no-op them so Save()/Delete() orchestration runs hermetically while
  // still recording that the hooks fired at the right times.
  protected override async HandleEntityActions(
    _entity: BaseEntity,
    baseType: 'save' | 'delete' | 'validate',
    before: boolean,
  ): Promise<never[]> {
    this.EntityActionInvocations.push({ BaseType: baseType, Before: before });
    return [];
  }

  protected override async HandleEntityAIActions(): Promise<void> {
    // no-op — AI engine not under test
  }

  /**
   * The literal form of each statement run (ExecuteSQLOptions.literalSQL): the statement with its
   * values written in, as the SQL log, migration captures and error messages see it.
   */
  public LiteralSQL: string[] = [];

  public override async ExecuteSQL(query: string, parameters: unknown = null, options?: ExecuteSQLOptions, contextUser?: UserInfo): Promise<unknown> {
    if (options?.literalSQL) {
      this.LiteralSQL.push(options.literalSQL);
    }
    return super.ExecuteSQL(query, parameters, options, contextUser);
  }

  /** Exposes the save SQL pair (executed fullSQL, logged simpleSQL) for the replay-guard tests. */
  public async SaveSQLForTest(entity: BaseEntity, isNew: boolean, user: UserInfo, options = new EntitySaveOptions()) {
    return this.GenerateSaveSQL(entity, isNew, user, options);
  }
}

function makeProvider(): SaveDeleteTestProvider {
  const provider = new SaveDeleteTestProvider();
  provider.ConcurrencyCheck = 'off';
  provider.AttachPool(new MockConnectionPool());
  return provider;
}

/** The input bound with `value`, so a test can assert its driver type. */
function inputWithValue(query: RecordedQuery, value: unknown): RecordedInput {
  const input = query.inputs.find((i) => (i.value instanceof Date && value instanceof Date ? i.value.getTime() === value.getTime() : i.value === value));
  expect(input, `expected an input bound to ${String(value)} in ${JSON.stringify(query.inputs.map((i) => i.name))}`).toBeDefined();
  return input as RecordedInput;
}

/** Extracts the PK-hash variable suffix RenderSaveCallBinding appended (e.g. '_a1b2c3d4e5f6' or '_a1b2c3d4e5f6_2'). */
function extractSuffix(sql: string, codeName: string): string {
  const match = new RegExp(`@${codeName}(_[0-9a-f]{12}(?:_[0-9]+)?)`).exec(sql);
  expect(match, `expected a suffixed @${codeName} variable in:\n${sql}`).not.toBeNull();
  return (match as RegExpExecArray)[1];
}

const DUPLICATE_KEY_ERROR =
  "Cannot insert duplicate key row in object 'dbo.Widget' with unique index 'UQ_Widget'. The duplicate key value is (Doomed, stored-secret).";

/** A database error that is not a key violation and echoes a stored value (SQL Server 2628). */
const TRUNCATION_ERROR =
  "String or binary data would be truncated in table 'db.dbo.Widget', column 'Description'. Truncated value: 'stored-secret'.";

/** A Widget entity on which the test user is denied reading one field. */
function restrictedWidgetEntityInfo(options: Parameters<typeof makeWidgetEntityInfo>[0] = {}): EntityInfo {
  const entityInfo = makeWidgetEntityInfo(options);
  vi.spyOn(entityInfo, 'FieldLevelSecurityApplies', 'get').mockReturnValue(true);
  vi.spyOn(entityInfo, 'GetDeniedReadFields').mockReturnValue(new Set(['description']));
  return entityInfo;
}

describe('SQLServerDataProvider save path (real Save() → GenerateSaveSQL → mssql request)', () => {
  beforeEach(() => {
    mssqlState.Reset();
  });

  it('CREATE: emits DECLARE/SET/EXEC spCreateWidget with correctly typed, escaped, coerced parameters', async () => {
    const provider = makeProvider();
    const entityInfo = makeWidgetEntityInfo();
    const entity = makeNewWidgetEntity(entityInfo, TEST_USER);
    entity.Set('Name', "Widget's One");
    entity.Set('Description', 'A test widget');
    entity.Set('IsActive', true);
    entity.Set('LaunchedAt', new Date('2025-04-05T12:00:00.000Z'));
    entity.Set('ExternalID', 'newid()'); // function literal → must be skipped so the DB default fires

    const returnedRow = { ...savedWidgetRow(), Name: "Widget's One" };
    mssqlState.QueueResult({ rows: [returnedRow] });

    const result = await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    expect(mssqlState.Queries).toHaveLength(1);
    // What runs: the same statement with a constant `$` suffix and a typed input per value, so the
    // text repeats for every Widget create with this field set.
    const executed = mssqlState.Queries[0];
    expect(executed.sql).toContain('SET @Name$ = @p$');
    expect(executed.sql).toContain('@Name=@Name$');
    expect(executed.sql).not.toContain("Widget''s One");
    expect(inputWithValue(executed, "Widget's One").type).toEqual(mssql.NVarChar(100));
    expect(inputWithValue(executed, true).type).toEqual(mssql.Bit());
    expect(inputWithValue(executed, '2025-04-05T12:00:00.000Z').type).toEqual(mssql.VarChar(34));

    // What is logged: the literal form, the text the batch has always had.
    const sql = provider.LiteralSQL[0];
    const sfx = extractSuffix(sql, 'Name');

    // Proc name derived from BaseTableCodeName (spCreate is null in metadata)
    expect(sql).toContain(`EXEC [dbo].spCreateWidget `);

    // DECLARE block: typed from real EntityFieldInfo.SQLFullType (uppercased)
    expect(sql).toContain(`@Name${sfx} NVARCHAR(100)`);
    expect(sql).toContain(`@Description${sfx} NVARCHAR(MAX)`);
    expect(sql).toContain(`@IsActive${sfx} BIT`);
    expect(sql).toContain(`@Quantity${sfx} INT`);
    expect(sql).toContain(`@LaunchedAt${sfx} DATETIMEOFFSET`);

    // SET block: string escaping + N prefix, boolean → 1, datetimeoffset → ISO string
    expect(sql).toContain(`SET @Name${sfx} = N'Widget''s One'`);
    expect(sql).toContain(`SET @IsActive${sfx} = 1`);
    expect(sql).toContain(`SET @LaunchedAt${sfx} = '2025-04-05T12:00:00.000Z'`);

    // Null nullable field: declared and passed, but never SET — plus its _Clear companion
    expect(sql).not.toContain(`SET @Quantity${sfx}`);
    expect(sql).toContain(`@Quantity=@Quantity${sfx}`);
    expect(sql).toContain('@Quantity_Clear=1');

    // EXEC args reference the suffixed variables
    expect(sql).toContain(`@Name=@Name${sfx}`);
    expect(sql).toContain(`@IsActive=@IsActive${sfx}`);

    // NewRecord() client-generates a uniqueidentifier PK, so the create binds @ID
    // with a real GUID literal (the DB default never needs to fire here)
    expect(sql).toContain(`@ID=@ID${sfx}`);
    expect(sql).toMatch(new RegExp(`SET @ID${sfx} = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'`));
    // Function-literal uniqueidentifier is skipped entirely
    expect(sql).not.toContain('@ExternalID');
    // Special date fields and virtual fields never appear as SP parameters
    expect(sql).not.toContain('@__mj_CreatedAt');
    expect(sql).not.toContain('@__mj_UpdatedAt');
    expect(sql).not.toContain('@CategoryName');

    // Save() returns the row the proc produced (via the mocked recordset)
    expect(result).toEqual(returnedRow);
  });

  it('CREATE: passes an explicitly assigned PK through to the proc', async () => {
    const provider = makeProvider();
    const entity = makeNewWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('ID', 'w-9999');
    entity.Set('Name', 'Pre-keyed');
    entity.Set('IsActive', false);
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), ID: 'w-9999', Name: 'Pre-keyed' }] });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    const sql = provider.LiteralSQL[0];
    const sfx = extractSuffix(sql, 'ID');
    expect(sql).toContain(`@ID${sfx} UNIQUEIDENTIFIER`);
    expect(sql).toContain(`SET @ID${sfx} = 'w-9999'`);
    expect(sql).toContain(`@ID=@ID${sfx}`);
    expect(sql).toContain(`SET @IsActive${extractSuffix(sql, 'IsActive')} = 0`);
  });

  it('UPDATE: emits EXEC spUpdateWidget with the PK tail-appended from the loaded entity', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    expect(entity.IsSaved).toBe(true);
    entity.Set('Name', 'Renamed Widget');

    const updatedRow = { ...savedWidgetRow(), Name: 'Renamed Widget' };
    mssqlState.QueueResult({ rows: [updatedRow] });

    const result = await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    expect(mssqlState.Queries).toHaveLength(1);
    expect(inputWithValue(mssqlState.Queries[0], 'b0000000-0000-4000-8000-000000000001').type).toEqual(mssql.UniqueIdentifier());
    const sql = provider.LiteralSQL[0];
    const sfx = extractSuffix(sql, 'Name');

    expect(sql).toContain('EXEC [dbo].spUpdateWidget ');
    expect(sql).not.toContain('spCreateWidget');
    expect(sql).toContain(`SET @Name${sfx} = N'Renamed Widget'`);

    // PK is tail-appended by RenderSaveCallBinding from entity.PrimaryKey.KeyValuePairs
    expect(sql).toContain(`@ID${sfx} UNIQUEIDENTIFIER`);
    expect(sql).toContain(`SET @ID${sfx} = 'b0000000-0000-4000-8000-000000000001'`);
    expect(sql).toContain(`@ID=@ID${sfx}`);

    // Untouched nullable field is omitted on delta update (retains stored value via ISNULL in spUpdate)
    expect(sql).not.toContain('@ExternalID_Clear=1');
    expect(sql).not.toContain('@Description=');

    expect(result).toEqual(updatedRow);

    // Hook ordering: validate hook fired via the (no-op'd) entity-action seam
    expect(provider.EntityActionInvocations).toContainEqual({ BaseType: 'validate', Before: false });
  });

  it('CREATE with TrackRecordChanges: wraps the proc call in the @ResultTable + spCreateRecordChange_Internal capture', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entityInfo = makeWidgetEntityInfo({ trackRecordChanges: true });
    const entity = makeNewWidgetEntity(entityInfo, TEST_USER);
    entity.Set('Name', 'Tracked Widget');
    entity.Set('IsActive', true);
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'Tracked Widget' }] });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    expect(mssqlState.Queries).toHaveLength(1);
    // The Record Change values are typed inputs too, from the Record Changes columns.
    const executed = mssqlState.Queries[0];
    expect(executed.sql).toContain('@UserID=@p$');
    expect(executed.sql).toContain('@ChangesJSON=@p$');
    expect(inputWithValue(executed, TEST_USER.ID).type).toEqual(mssql.UniqueIdentifier());
    // The snapshot is built in the batch from the row the procedure returned, not sent from memory.
    expect(executed.sql).toContain('@FullRecordJSON=@__mj_FullRecordJSON');
    expect(executed.sql).toContain('DECLARE @__mj_FullRecordJSON NVARCHAR(MAX) = (SELECT ');
    expect(executed.sql).toContain('FROM @ResultTable FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES)');

    const sql = provider.LiteralSQL[0];

    // Result-capture table declared from the entity's real field metadata
    expect(sql).toContain('DECLARE @ResultTable TABLE');
    expect(sql).toContain('[ID] uniqueidentifier NOT NULL');
    expect(sql).toContain('[Name] nvarchar(100) NOT NULL');
    expect(sql).toContain('[CategoryName] nvarchar(100) NULL'); // virtual → NULL in capture table

    // Positional capture of the proc's SELECT * output
    expect(sql).toContain('INSERT INTO @ResultTable');
    expect(sql).toContain('EXEC [dbo].spCreateWidget');

    // Composite-key-safe @ID extraction + inline record-change EXEC (with @SuppressReturn=1 so
    // SQL Server skips the unused @ResultChangesTable and vwRecordChanges join readback)
    expect(sql).toContain('DECLARE @ID NVARCHAR(MAX)');
    expect(sql).not.toContain('DECLARE @ResultChangesTable TABLE');
    expect(sql).toContain('spCreateRecordChange_Internal');
    expect(sql).toContain(`@EntityName=N'Widgets'`);
    expect(sql).toContain(`@EntityID='${entityInfo.ID}'`);
    expect(sql).toContain(`@UserID='${TEST_USER.ID}'`);
    expect(sql).toContain(`@Type='Create'`);
    expect(sql).toContain('@SuppressReturn=1');

    // Final result projection back to the caller
    expect(sql).toContain('SELECT * FROM @ResultTable');
  });

  it('UPDATE with a restore: the lineage values are typed inputs, and the literal form escapes the reason as before', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true }), TEST_USER);
    const sourceChangeID = 'A1B2C3D4-0000-4000-8000-000000000001';
    entity.SetRestoreContext(sourceChangeID, "Undo O'Neil's edit 😀");
    entity.Set('Name', 'Restored');
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'Restored' }] });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    const executed = mssqlState.Queries[0];
    expect(executed.sql).toContain('@RestoredFromID=@p$');
    expect(executed.sql).toContain('@RestoreReason=@p$');
    expect(inputWithValue(executed, sourceChangeID).type).toEqual(mssql.UniqueIdentifier());
    expect(inputWithValue(executed, "Undo O'Neil's edit 😀").type).toEqual(mssql.NVarChar(mssql.MAX));
    expect(provider.LiteralSQL[0]).toContain(`@RestoredFromID='${sourceChangeID}'`);
    expect(provider.LiteralSQL[0]).toContain("@RestoreReason=N'Undo O''Neil''s edit 😀'");
  });

  it('a failed save reports the literal statement, not parameter references and a parameter dump', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Doomed');
    mssqlState.QueueResult({ error: new Error('Violation of UNIQUE KEY constraint') });

    const error = await provider.Save(entity, TEST_USER, new EntitySaveOptions()).then(
      () => null,
      (e: Error) => e,
    );

    const message = error?.message ?? '';
    expect(message).toContain('Violation of UNIQUE KEY constraint');
    expect(message).toMatch(/SET @Name_[0-9a-f]{12} = N'Doomed'/);
    expect(message).not.toContain('@p$');
    expect(message).toContain('Parameters: None');
  });

  it('a save refused by a trigger THROW reports the raised text alone, with the statement kept on SQLDetail', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Frozen');
    const refusal = 'Widget cannot be changed once it is Confirmed. Use a reversal.';
    mssqlState.QueueResult({ error: Object.assign(new Error(refusal), { number: 51003 }) });

    const error = await provider.Save(entity, TEST_USER, new EntitySaveOptions()).then(
      () => null,
      (e: Error & { SQLDetail?: string }) => e,
    );

    expect(error?.message).toBe(refusal);
    expect(entity.LatestResult?.Message).toBe(refusal);
    expect(error?.SQLDetail).toContain(refusal);
    expect(error?.SQLDetail).toMatch(/Query: [\s\S]*N'Frozen'/);
  });

  it('a save refused by a trigger THROW inside a transaction group reports the raised text alone', async () => {
    const previousProvider = Metadata.Provider;
    try {
      const provider = makeProvider();
      const info = makeWidgetEntityInfo();
      provider.SetTestEntities([info]);
      Metadata.Provider = provider as object as IMetadataProvider;
      const group = new SQLServerTransactionGroup();
      const entity = makeSavedWidgetEntity(info, TEST_USER);
      entity.Set('Name', 'Frozen');
      entity.TransactionGroup = group;
      expect(await provider.Save(entity, TEST_USER, new EntitySaveOptions())).toBeTruthy(); // queued, not run
      const refusal = 'Widget cannot be changed once it is Confirmed. Use a reversal.';
      mssqlState.QueueResult({ error: Object.assign(new Error(refusal), { number: 51003 }) });

      expect(await group.Submit()).toBe(false);

      const message = entity.LatestResult?.Message ?? '';
      expect(message).toContain(refusal);
      expect(message).not.toContain('Query:');
      expect(message).not.toContain("N'Frozen'");
    } finally {
      Metadata.Provider = previousProvider as IMetadataProvider;
    }
  });

  it('an engine error below 50000 keeps the statement in the message', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Doomed');
    mssqlState.QueueResult({ error: Object.assign(new Error('Violation of UNIQUE KEY constraint'), { number: 2627 }) });

    const error = await provider.Save(entity, TEST_USER, new EntitySaveOptions()).then(
      () => null,
      (e: Error) => e,
    );

    expect(error?.message).toContain('Error executing SQL');
    expect(error?.message).toContain('Query:');
  });

  it('a failed save gives a caller denied a field of the entity the message without the SQL or the quoted values', async () => {
    const provider = makeProvider();
    const entityInfo = makeWidgetEntityInfo();
    vi.spyOn(entityInfo, 'FieldLevelSecurityApplies', 'get').mockReturnValue(true);
    vi.spyOn(entityInfo, 'GetDeniedReadFields').mockReturnValue(new Set(['description']));
    const entity = makeSavedWidgetEntity(entityInfo, TEST_USER);
    entity.Set('Name', 'Doomed');
    mssqlState.QueueResult({ error: new Error(TRUNCATION_ERROR) });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions()).catch(() => undefined);

    const message = entity.LatestResult?.Message ?? '';
    expect(message).toContain("column 'Description'");
    expect(message).toContain('(values withheld)');
    expect(message).not.toContain('stored-secret');
    expect(message).not.toContain("N'Doomed'");
  });

  it('a save that returns no rows gives a caller denied a field of the entity the message without the inline SQL', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(restrictedWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Vanished');
    mssqlState.QueueResult({ rows: [] });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions()).catch(() => undefined);

    const message = entity.LatestResult?.Message ?? '';
    expect(message).toMatch(/Error updating record, no MATCHING rows found within the database:$/);
    expect(message).not.toContain("N'Vanished'");
    expect(message).not.toContain('spUpdateWidget');
  });

  it('a save in a transaction group gives a caller denied a field of the entity the redacted message', async () => {
    const previousProvider = Metadata.Provider;
    try {
      const provider = makeProvider();
      const info = restrictedWidgetEntityInfo();
      provider.SetTestEntities([info]);
      Metadata.Provider = provider as object as IMetadataProvider;
      const group = new SQLServerTransactionGroup();
      const entity = makeSavedWidgetEntity(info, TEST_USER);
      entity.Set('Name', 'Doomed');
      entity.TransactionGroup = group;
      expect(await provider.Save(entity, TEST_USER, new EntitySaveOptions())).toBeTruthy(); // queued, not run
      mssqlState.QueueResult({ error: new Error(TRUNCATION_ERROR) });

      expect(await group.Submit()).toBe(false);

      const message = entity.LatestResult?.Message ?? '';
      expect(message).toContain("column 'Description'");
      expect(message).toContain('(values withheld)');
      expect(message).not.toContain('stored-secret');
    } finally {
      Metadata.Provider = previousProvider as IMetadataProvider;
    }
  });

  it('CREATE: throws when the proc returns no rows, including literal SQL instead of @p$ placeholders', async () => {
    const provider = makeProvider();
    const entity = makeNewWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Ghost');
    entity.Set('IsActive', true);
    mssqlState.QueueResult({ rows: [] });

    const error = await provider.Save(entity, TEST_USER, new EntitySaveOptions()).then(
      () => null,
      (e: Error) => e,
    );
    expect(error?.message).toMatch(/Error creating new record, no rows returned/);
    expect(error?.message).toContain("N'Ghost'");
    expect(error?.message).not.toContain('@p$');
  });

  it('UPDATE: throws when the proc returns no rows, including literal SQL instead of @p$ placeholders', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Vanished');
    mssqlState.QueueResult({ rows: [] });

    const error = await provider.Save(entity, TEST_USER, new EntitySaveOptions()).then(
      () => null,
      (e: Error) => e,
    );
    expect(error?.message).toMatch(/Error updating record, no MATCHING rows/);
    expect(error?.message).toContain("N'Vanished'");
    expect(error?.message).not.toContain('@p$');
  });
});

describe('SQLServerDataProvider replay form of a create (Metadata_Sync recordings, #4503)', () => {
  beforeEach(() => {
    mssqlState.Reset();
  });

  it('CREATE: the logged simpleSQL is guarded on the PK and falls back to spUpdate; the executed fullSQL is the plain create', async () => {
    const provider = makeProvider();
    const entity = makeNewWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('ID', '82DFF26B-2ABB-4A69-8718-1FE550B60816');
    entity.Set('Name', 'Azure Blob Storage');
    entity.Set('IsActive', true);

    const { fullSQL, simpleSQL, literalSQL } = await provider.SaveSQLForTest(entity, true, TEST_USER);
    const sfx = extractSuffix(literalSQL!, 'ID');

    expect(fullSQL).toContain('EXEC [dbo].spCreateWidget ');
    expect(fullSQL).not.toContain('IF NOT EXISTS');
    expect(fullSQL).not.toContain('spUpdateWidget');

    expect(simpleSQL).toContain(`IF NOT EXISTS (SELECT 1 FROM [dbo].[Widget] WHERE [ID] = @ID${sfx})`);
    expect(simpleSQL).toContain(`EXEC [dbo].spCreateWidget @ID=@ID${sfx}`);
    expect(simpleSQL).toContain(`EXEC [dbo].spUpdateWidget @ID=@ID${sfx}`);
    // Both branches consume the same DECLARE/SET block, declared once
    expect(simpleSQL!.match(/DECLARE /g)).toHaveLength(1);
    expect(simpleSQL!.match(/SET @ID/g)).toHaveLength(1);
    // The update branch reuses the create's argument list verbatim
    const createArgs = simpleSQL!.split('spCreateWidget ')[1].split('\nEND')[0];
    const updateArgs = simpleSQL!.split('spUpdateWidget ')[1].split('\nEND')[0];
    expect(updateArgs).toBe(createArgs);
  });

  it('CREATE on an entity with no generated update proc: guarded create, no ELSE branch', async () => {
    const provider = makeProvider();
    const entity = makeNewWidgetEntity(makeWidgetEntityInfo({ updateProc: false }), TEST_USER);
    entity.Set('ID', 'A0000000-0000-0000-0000-00000000000A');
    entity.Set('Name', 'No update proc');
    entity.Set('IsActive', true);

    const { simpleSQL } = await provider.SaveSQLForTest(entity, true, TEST_USER);

    expect(simpleSQL).toContain('IF NOT EXISTS (SELECT 1 FROM [dbo].[Widget]');
    expect(simpleSQL).toContain('EXEC [dbo].spCreateWidget');
    expect(simpleSQL).not.toContain('ELSE');
    expect(simpleSQL).not.toContain('spUpdateWidget');
  });

  it('UPDATE: both executed fullSQL and logged simpleSQL carry only the changed field + PK when spUpdateGenerated is true', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Renamed');

    const { fullSQL, simpleSQL, literalSQL } = await provider.SaveSQLForTest(entity, false, TEST_USER);
    const sfx = extractSuffix(literalSQL!, 'Name');

    // Delta-only execution: untouched SP parameters are omitted from fullSQL and literalSQL
    expect(fullSQL).not.toContain('@Description=@Description$');
    expect(literalSQL).not.toContain(`@Description=@Description${sfx}`);
    expect(literalSQL).not.toContain(`@IsActive=@IsActive${sfx}`);
    expect(literalSQL).not.toContain('@ExternalID_Clear=1');
    expect(literalSQL).toContain(`@Name=@Name${sfx}`);
    expect(literalSQL).toContain(`@ID=@ID${sfx}`);

    // Logged form: spUpdate with the changed field and the key, same suffix, nothing else
    expect(simpleSQL).toBe(
      `DECLARE @Name${sfx} NVARCHAR(100),\n        @ID${sfx} UNIQUEIDENTIFIER\n\n` +
        `SET @Name${sfx} = N'Renamed'\nSET @ID${sfx} = 'b0000000-0000-4000-8000-000000000001'\n\n` +
        `EXEC [dbo].spUpdateWidget @Name=@Name${sfx},\n                @ID=@ID${sfx}`,
    );
    expect(simpleSQL).not.toContain('IF NOT EXISTS');
  });

  it('UPDATE: a field changed to NULL is logged with its _Clear companion; untouched NULLs are not', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Description', null);

    const { simpleSQL } = await provider.SaveSQLForTest(entity, false, TEST_USER);

    expect(simpleSQL).toContain('@Description=@Description');
    expect(simpleSQL).toContain('@Description_Clear=1');
    expect(simpleSQL).not.toContain('@Name=');
    expect(simpleSQL).not.toContain('@ExternalID_Clear=1');
  });

  it('UPDATE that changed no proc parameter: logged as a comment, so a replay writes nothing', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);

    const { fullSQL, simpleSQL } = await provider.SaveSQLForTest(entity, false, TEST_USER);

    expect(fullSQL).toContain('EXEC [dbo].spUpdateWidget');
    expect(simpleSQL).toMatch(/^-- Widgets \(.*b0000000-0000-4000-8000-000000000001.*\): saved with no field changes; nothing to replay$/);
    expect(simpleSQL).not.toContain('EXEC');
  });

  it('forced UPDATE (IgnoreDirtyState, e.g. alwaysPush): logs the full row, which is what the caller asked to re-impose', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Renamed');
    const options = Object.assign(new EntitySaveOptions(), { IgnoreDirtyState: true });

    const { simpleSQL, literalSQL } = await provider.SaveSQLForTest(entity, false, TEST_USER, options);

    expect(simpleSQL).toBe(literalSQL);
    expect(simpleSQL).toContain('@Description=@Description');
  });

  it('UPDATE through a hand-written update proc (spUpdateGenerated off): logs the full row, since no ISNULL merge is promised', async () => {
    const provider = makeProvider();
    const info = makeWidgetEntityInfo();
    info.spUpdateGenerated = false;
    const entity = makeSavedWidgetEntity(info, TEST_USER);
    entity.Set('Name', 'Renamed');

    const { simpleSQL, literalSQL } = await provider.SaveSQLForTest(entity, false, TEST_USER);

    expect(simpleSQL).toBe(literalSQL);
    expect(simpleSQL).toContain('@Description=@Description');
  });

  it('UPDATE inside a TransactionGroup: the replay form reuses the save\'s suffix instead of allocating another ordinal', async () => {
    const provider = makeProvider();
    const group = new SQLServerTransactionGroup();
    const first = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    first.Set('Name', 'One');
    first.TransactionGroup = group;
    const second = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    second.Set('Name', 'Two');
    second.TransactionGroup = group;

    const a = await provider.SaveSQLForTest(first, false, TEST_USER);
    const b = await provider.SaveSQLForTest(second, false, TEST_USER);
    const sfxA = extractSuffix(a.fullSQL, 'Name');
    const sfxB = extractSuffix(b.fullSQL, 'Name');

    // Same record twice in one group: the second gets _2 — not _3, which an extra allocation would give
    expect(sfxB).toBe(`${sfxA}_2`);
    expect(a.simpleSQL).toContain(`@Name${sfxA} NVARCHAR(100)`);
    expect(b.simpleSQL).toContain(`@Name${sfxB} NVARCHAR(100)`);
  });

  it('CREATE without TrackRecordChanges: the guarded form still reaches the SQL logger as the fallback', async () => {
    const provider = makeProvider();
    const entity = makeNewWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: false }), TEST_USER);
    entity.Set('Name', 'Plain');
    entity.Set('IsActive', true);
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'Plain' }] });
    const logged: Array<{ query: string; fallback?: string }> = [];
    // Same argument order as executeSQLCore's context.logSqlStatement call
    (provider as unknown as { _logSqlStatement: unknown })._logSqlStatement = async (
      query: string,
      _params: unknown,
      _description: string | undefined,
      _ignoreLogging: boolean | undefined,
      _isMutation: boolean | undefined,
      fallback?: string,
    ) => {
      logged.push({ query, fallback });
    };

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    const save = logged.find((l) => l.query.includes('spCreateWidget'));
    expect(save).toBeDefined();
    expect(save!.query).not.toContain('IF NOT EXISTS');
    expect(save!.fallback).toContain('IF NOT EXISTS (SELECT 1 FROM [dbo].[Widget]');
    expect(save!.fallback).toContain('spUpdateWidget');
  });
});

describe('SQLServerDataProvider delete path (real Delete() → GenerateDeleteSQL → mssql request)', () => {
  beforeEach(() => {
    mssqlState.Reset();
  });

  it('emits the bare EXEC spDeleteWidget call with quoted PK when record changes are off', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    mssqlState.QueueResult({ rows: [{ ID: 'b0000000-0000-4000-8000-000000000001' }] });

    const deleted = await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    expect(deleted).toBe(true);
    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.Queries[0].sql).toBe('EXEC [dbo].[spDeleteWidget] @ID=@p$0');
    expect(mssqlState.Queries[0].inputs).toEqual([{ name: 'p$0', type: mssql.UniqueIdentifier(), value: 'b0000000-0000-4000-8000-000000000001' }]);
    expect(provider.LiteralSQL[0]).toBe(`EXEC [dbo].[spDeleteWidget] @ID='b0000000-0000-4000-8000-000000000001'`);
  });

  it('with TrackRecordChanges: wraps the delete in @ResultTable capture + Delete record-change EXEC', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true }), TEST_USER);
    mssqlState.QueueResult({ rows: [{ ID: 'b0000000-0000-4000-8000-000000000001' }] });

    const deleted = await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    expect(deleted).toBe(true);
    expect(mssqlState.Queries[0].sql).toContain('EXEC [dbo].[spDeleteWidget] @ID=@p$0');
    expect(mssqlState.Queries[0].sql).toContain('@RecordID=@p$1');
    const sql = provider.LiteralSQL[0];
    expect(sql).toContain('DECLARE @ResultTable TABLE');
    expect(sql).toContain(`EXEC [dbo].[spDeleteWidget] @ID='b0000000-0000-4000-8000-000000000001'`);
    expect(sql).toContain('spCreateRecordChange_Internal');
    expect(sql).toContain(`@Type='Delete'`);
    expect(sql).toContain(`@EntityName=N'Widgets'`);
    expect(sql).toContain('SELECT @ID AS [ID]'); // PK echoed back for delete validation
  });

  it('with TrackRecordChanges + CascadeDeletes: runs the proc uncaptured, so cascaded spUpdate rows cannot break an @ResultTable capture', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true, cascadeDeletes: true }), TEST_USER);
    // Real shape: our key first, a cascaded spUpdate full row, the proc's own echo, our key last
    mssqlState.QueueResult({
      recordsets: [[{ ID: 'b0000000-0000-4000-8000-000000000001' }], [{ ID: 'child-1', Name: 'Child', ParentID: null }], [{ ID: 'b0000000-0000-4000-8000-000000000001' }], [{ ID: 'b0000000-0000-4000-8000-000000000001' }]],
    });

    const deleted = await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    expect(deleted).toBe(true);
    // Executed form: the key is bound once and that one parameter is reused by the EXEC, both
    // existence checks and both key selects
    const executed = mssqlState.Queries[0];
    expect(executed.inputs[0]).toEqual({ name: 'p$0', type: mssql.UniqueIdentifier(), value: 'b0000000-0000-4000-8000-000000000001' });
    expect(executed.sql.split('@p$0').length - 1).toBe(5);
    // "Deleted" requires that the row existed first: a key that was never there must not count as
    // a successful delete or write a Delete record change
    expect(executed.sql).toContain('@MJDeleteRowExisted = 1 AND NOT EXISTS (SELECT 1 FROM [dbo].[vwWidgets] WHERE [ID]=@p$0)');
    expect(executed.sql).toContain('SELECT CASE WHEN @MJDeleteRowDeleted = 1 THEN @p$0 END AS [ID]');
    // Rendered (literal) form, the shape a transaction group runs
    const sql = provider.LiteralSQL[0];
    expect(sql).not.toContain('INSERT INTO @ResultTable');
    const rowGone = `NOT EXISTS (SELECT 1 FROM [dbo].[vwWidgets] WHERE [ID]='b0000000-0000-4000-8000-000000000001')`;
    const exec = `EXEC [dbo].[spDeleteWidget] @ID='b0000000-0000-4000-8000-000000000001'`;
    const firstKey = `SELECT CASE WHEN @MJDeleteRowExisted = 1 THEN 'b0000000-0000-4000-8000-000000000001' END AS [ID]`;
    const lastKey = `SELECT CASE WHEN @MJDeleteRowDeleted = 1 THEN 'b0000000-0000-4000-8000-000000000001' END AS [ID]`;
    expect(sql).toContain(rowGone);
    expect(sql).toContain(`@Type='Delete'`);
    // Order: key for transaction groups (first result set) → proc → record change only if the row is gone → key last
    expect(sql.indexOf(firstKey)).toBeGreaterThan(-1);
    expect(sql.indexOf(firstKey)).toBeLessThan(sql.indexOf(exec));
    expect(sql.indexOf(exec)).toBeLessThan(sql.indexOf(rowGone));
    expect(sql.indexOf(rowGone)).toBeLessThan(sql.indexOf('spCreateRecordChange_Internal'));
    expect(sql.trim().endsWith(lastKey)).toBe(true);
    // Runtime logins have no SELECT on base tables, so neither existence check may read one
    expect(sql).not.toContain('[dbo].[Widget]');
  });

  it('with TrackRecordChanges + CascadeDeletes: binds a quoted string key raw and escapes it in every place the literal form inlines it', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = new TestEntity(makeWidgetEntityInfo({ trackRecordChanges: true, cascadeDeletes: true }));
    entity.ContextCurrentUser = TEST_USER;
    entity.SetMany({ ...savedWidgetRow(), ID: "w'0001" }, false, true, true);
    mssqlState.QueueResult({ recordsets: [[{ ID: "w'0001" }], [{ ID: "w'0001" }]] });

    const deleted = await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    expect(deleted).toBe(true);
    expect(mssqlState.Queries[0].inputs[0].value).toBe("w'0001"); // a parameter needs no escaping
    const sql = provider.LiteralSQL[0];
    expect(sql).toContain(`EXEC [dbo].[spDeleteWidget] @ID='w''0001'`);
    expect(sql).toContain(`WHERE [ID]='w''0001'`);
    expect(sql).toContain(`THEN 'w''0001' END AS [ID]`);
    expect(sql).not.toMatch(/[^']'w'0001/);
  });

  it('with TrackRecordChanges + CascadeDeletes: returns false when the row was not deleted (NULL key)', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true, cascadeDeletes: true }), TEST_USER);
    mssqlState.QueueResult({ recordsets: [[{ ID: null }], [{ ID: null }]] });

    const deleted = await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    expect(deleted).toBe(false);
    expect(entity.LatestResult?.Message).toContain('ID=b0000000-0000-4000-8000-000000000001 not found');
  });

  it('returns false when the proc echoes a different PK (delete validation)', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    mssqlState.QueueResult({ rows: [{ ID: 'some-other-record' }] });

    const deleted = await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    expect(deleted).toBe(false);
    expect(entity.LatestResult?.Message).toContain('ID=b0000000-0000-4000-8000-000000000001 not found');
  });

  it('returns false when the proc returns no rows', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    mssqlState.QueueResult({ rows: [] });

    const deleted = await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    expect(deleted).toBe(false);
    expect(entity.LatestResult?.Message).toBe('No result returned from SQL');
  });

  it('a failed delete gives a caller denied a field of the entity the message without the SQL or the quoted values', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(restrictedWidgetEntityInfo({ trackRecordChanges: true }), TEST_USER);
    mssqlState.QueueResult({ error: new Error(TRUNCATION_ERROR) });

    expect(await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER)).toBe(false);

    const message = entity.LatestResult?.Message ?? '';
    expect(message).toContain("column 'Description'");
    expect(message).toContain('(values withheld)');
    expect(message).not.toContain('stored-secret');
    expect(message).not.toContain('spCreateRecordChange_Internal');
  });

  it('a failed delete gives a caller with no denials the database message, values included, but not the SQL', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    mssqlState.QueueResult({ error: new Error(TRUNCATION_ERROR) });

    expect(await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER)).toBe(false);

    expect(entity.LatestResult?.Message).toBe(TRUNCATION_ERROR);
  });

  it('validates against the LAST result set when CASCADE deletes return multiple result sets', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    // First result set: cascade-deleted children; last result set: the record itself
    mssqlState.QueueResult({
      recordsets: [[{ ChildID: 'c-1' }, { ChildID: 'c-2' }], [{ ID: 'b0000000-0000-4000-8000-000000000001' }]],
    });

    const deleted = await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    expect(deleted).toBe(true);
  });
});

describe('SQLServerDataProvider delete inside a TransactionGroup (result callback validates the key)', () => {
  let previousProvider: IMetadataProvider | undefined;
  beforeEach(() => {
    mssqlState.Reset();
    previousProvider = Metadata.Provider;
  });
  afterEach(() => {
    Metadata.Provider = previousProvider as IMetadataProvider;
  });

  async function deleteInGroup(
    info: EntityInfo,
    recordsets: Record<string, string | null>[][],
    expectedSubmitResult = true,
  ): Promise<BaseEntity> {
    const provider = makeProvider();
    provider.SetTestEntities([info, makeRecordChangesEntityInfo()]);
    Metadata.Provider = provider as object as IMetadataProvider;
    const group = new SQLServerTransactionGroup();
    const entity = makeSavedWidgetEntity(info, TEST_USER);
    entity.TransactionGroup = group;
    expect(await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER)).toBe(true); // queued, not run
    mssqlState.QueueResult({ recordsets });
    expect(await group.Submit()).toBe(expectedSubmitResult);
    return entity;
  }

  it('CascadeDeletes: succeeds when the first result set carries the key', async () => {
    const info = makeWidgetEntityInfo({ trackRecordChanges: true, cascadeDeletes: true });
    const entity = await deleteInGroup(info, [[{ ID: 'b0000000-0000-4000-8000-000000000001' }], [{ ID: 'child-1', Name: 'Child', ParentID: null }], [{ ID: 'b0000000-0000-4000-8000-000000000001' }]], true);

    expect(mssqlState.Queries[0].sql).toContain('@MJDeleteRowExisted');
    expect(entity.LatestResult?.Success).toBe(true);
  });

  it('CascadeDeletes: fails and rolls back the group when the row did not exist (NULL key), instead of reporting success', async () => {
    const info = makeWidgetEntityInfo({ trackRecordChanges: true, cascadeDeletes: true });
    const entity = await deleteInGroup(info, [[{ ID: null }], [{ ID: null }]], false);

    expect(mssqlState.EventKinds()).toContain('rollback');
    expect(mssqlState.EventKinds()).not.toContain('commit');
    expect(entity.LatestResult?.Success).toBe(false);
    expect(entity.LatestResult?.Message).toContain('ID=b0000000-0000-4000-8000-000000000001 not found');
  });

  it('a failed delete in a group gives a caller denied a field of the entity the redacted message', async () => {
    const provider = makeProvider();
    const info = restrictedWidgetEntityInfo();
    provider.SetTestEntities([info]);
    Metadata.Provider = provider as object as IMetadataProvider;
    const group = new SQLServerTransactionGroup();
    const entity = makeSavedWidgetEntity(info, TEST_USER);
    entity.TransactionGroup = group;
    expect(await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER)).toBe(true); // queued, not run
    mssqlState.QueueResult({ error: new Error(TRUNCATION_ERROR) });

    expect(await group.Submit()).toBe(false);

    const message = entity.LatestResult?.Message ?? '';
    expect(message).toContain('(values withheld)');
    expect(message).not.toContain('stored-secret');
  });

  it('fails and rolls back the group when the proc echoes a different key', async () => {
    const entity = await deleteInGroup(makeWidgetEntityInfo(), [[{ ID: 'some-other-record' }]], false);

    expect(mssqlState.EventKinds()).toContain('rollback');
    expect(mssqlState.EventKinds()).not.toContain('commit');
    expect(entity.LatestResult?.Success).toBe(false);
    expect(entity.LatestResult?.Message).toContain('ID=b0000000-0000-4000-8000-000000000001 not found');
  });
});

describe('SQLServerDataProvider save-call variable suffix (loom #12 WP3)', () => {
  beforeEach(() => {
    mssqlState.Reset();
  });

  it('same record → same suffix across two independent Save() calls', async () => {
    const info = makeWidgetEntityInfo();
    const a = makeSavedWidgetEntity(info, TEST_USER);
    const b = makeSavedWidgetEntity(info, TEST_USER);
    a.Set('Name', 'Once');
    b.Set('Name', 'Twice');
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'Once' }] });
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'Twice' }] });
    const provider = makeProvider();
    await provider.Save(a, TEST_USER, new EntitySaveOptions());
    await provider.Save(b, TEST_USER, new EntitySaveOptions());
    const sfxA = extractSuffix(provider.LiteralSQL[0], 'Name');
    const sfxB = extractSuffix(provider.LiteralSQL[1], 'Name');
    expect(sfxA).toBe(sfxB);
    expect(sfxA).toMatch(/^_[0-9a-f]{12}$/);
    expect(sfxA).toBe(
      '_' + GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['b0000000-0000-4000-8000-000000000001']),
    );
  });

  it('different records → different suffixes', async () => {
    const info = makeWidgetEntityInfo();
    const a = makeSavedWidgetEntity(info, TEST_USER);
    const b = makeNewWidgetEntity(info, TEST_USER);
    b.Set('ID', 'w-9999');
    b.Set('Name', 'Other');
    b.Set('IsActive', true);
    a.Set('Name', 'First');
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'First' }] });
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), ID: 'w-9999', Name: 'Other' }] });
    const provider = makeProvider();
    await provider.Save(a, TEST_USER, new EntitySaveOptions());
    await provider.Save(b, TEST_USER, new EntitySaveOptions());
    expect(extractSuffix(provider.LiteralSQL[0], 'Name')).not.toBe(extractSuffix(provider.LiteralSQL[1], 'Name'));
  });

  it('what runs is the same text for two records of an entity with the same field set, so SQL Server reuses its plan', async () => {
    const info = makeWidgetEntityInfo();
    const a = makeNewWidgetEntity(info, TEST_USER);
    a.Set('Name', 'First');
    a.Set('IsActive', true);
    const b = makeNewWidgetEntity(info, TEST_USER);
    b.Set('Name', "Second's");
    b.Set('IsActive', false);
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'First' }] });
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: "Second's" }] });
    const provider = makeProvider();
    await provider.Save(a, TEST_USER, new EntitySaveOptions());
    await provider.Save(b, TEST_USER, new EntitySaveOptions());

    expect(mssqlState.Queries[1].sql).toBe(mssqlState.Queries[0].sql);
    expect(mssqlState.Queries[0].inputs.map((i) => i.type)).toEqual(mssqlState.Queries[1].inputs.map((i) => i.type));
    // The literal forms still differ per record: values and the per-record suffix.
    expect(provider.LiteralSQL[0]).not.toBe(provider.LiteralSQL[1]);
  });

  describe('through a REAL SQLServerTransactionGroup (HandleSubmit reads Metadata.Provider)', () => {
    let previousProvider: IMetadataProvider | undefined;
    beforeEach(() => {
      previousProvider = Metadata.Provider;
    });
    afterEach(() => {
      Metadata.Provider = previousProvider as IMetadataProvider;
    });

    /** Every `@name` declared by a T-SQL batch, including comma-separated continuations. */
    function declaredNames(sql: string): string[] {
      return [...sql.matchAll(/(?:DECLARE\s+|,\s*\n\s*)@([A-Za-z0-9_]+)\s+[A-Z]/g)].map((m) => m[1]);
    }

    it('same record twice in one group (sequential path) → _hash then _hash_2, so TransactionGroup is honored at render time', async () => {
      const info = makeWidgetEntityInfo();
      const provider = makeProvider();
      provider.SetTestEntities([info]);
      Metadata.Provider = provider as unknown as IMetadataProvider;
      const group = new SQLServerTransactionGroup();
      const a = makeSavedWidgetEntity(info, TEST_USER);
      const b = makeSavedWidgetEntity(info, TEST_USER);
      a.TransactionGroup = group;
      b.TransactionGroup = group;
      a.Set('Name', 'One');
      b.Set('Name', 'Two');
      const saveA = provider.Save(a, TEST_USER, new EntitySaveOptions());
      const saveB = provider.Save(b, TEST_USER, new EntitySaveOptions());
      mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'One' }] });
      mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'Two' }] });

      expect(await group.Submit()).toBe(true);
      await Promise.all([saveA, saveB]);

      expect(mssqlState.EventKinds()).toEqual(['begin', 'query', 'query', 'commit']);
      // A group item carries the literal form, as before typed parameters: no inputs to bind.
      expect(mssqlState.Queries[0].sql).not.toContain('@p$');
      expect(mssqlState.Queries[0].inputs).toEqual([]);
      const first = extractSuffix(mssqlState.Queries[0].sql, 'Name');
      expect(first).toBe('_' + GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['b0000000-0000-4000-8000-000000000001']));
      expect(extractSuffix(mssqlState.Queries[1].sql, 'Name')).toBe(`${first}_2`);
    });

    it('BatchedSubmit with a repeated hash: one batch, every local unique and item-scoped', async () => {
      const info = makeWidgetEntityInfo();
      const provider = makeProvider();
      provider.SetTestEntities([info]);
      Metadata.Provider = provider as unknown as IMetadataProvider;
      const group = new SQLServerTransactionGroup();
      group.BatchedSubmit = true;
      const same1 = makeSavedWidgetEntity(info, TEST_USER);
      const same2 = makeSavedWidgetEntity(info, TEST_USER);
      const other = makeNewWidgetEntity(info, TEST_USER);
      other.Set('ID', 'w-9999');
      other.Set('Name', 'Other');
      other.Set('IsActive', true);
      for (const e of [same1, same2, other]) e.TransactionGroup = group;
      same1.Set('Name', 'One');
      same2.Set('Name', 'Two');
      const saves: Promise<unknown>[] = [];
      for (const e of [same1, same2, other]) {
        saves.push(provider.Save(e, TEST_USER, new EntitySaveOptions()));
        await Promise.resolve();
      }
      mssqlState.QueueResult({
        recordsets: [
          [{ __mj_batch_item: 0 }], [{ ...savedWidgetRow(), Name: 'One' }],
          [{ __mj_batch_item: 1 }], [{ ...savedWidgetRow(), Name: 'Two' }],
          [{ __mj_batch_item: 2 }], [{ ...savedWidgetRow(), ID: 'w-9999', Name: 'Other' }],
        ],
      });

      expect(await group.Submit()).toBe(true);
      await Promise.all(saves);

      expect(mssqlState.Queries).toHaveLength(1);
      const names = declaredNames(mssqlState.Queries[0].sql);
      expect(names.length).toBeGreaterThan(3);
      expect(new Set(names).size).toBe(names.length);
      // The allocator's ordinal keeps the two same-record items apart …
      const hash = GenericDatabaseProvider.SaveCallVariableHash('dbo', 'Widget', ['b0000000-0000-4000-8000-000000000001']);
      expect(names).toContain(`Name_${hash}_mjb0`);
      expect(names).toContain(`Name_${hash}_2_mjb1`);
      // … and scopeItemVariables scopes EVERY declared local of every item, not just the first.
      expect(names.every((n) => /_mjb[0-2]$/.test(n))).toBe(true);
    });
  });
});

describe('SQLServerDataProvider Record Change text is sent as Unicode (N\'…\') literals', () => {
  // spCreateRecordChange_Internal declares @EntityName, @RecordID, @ChangesJSON, @ChangesDescription
  // and @FullRecordJSON as NVARCHAR. A plain '…' literal is read in the database's code page first,
  // so on a SQL_Latin1_General_CP1 database every character outside code page 1252 (emoji, CJK,
  // Greek, Cyrillic, …) is stored in the audit row as '?'. The record itself saves correctly.
  const UNICODE_NAME = 'Zoë 😀 日本 Ωμέγα';

  beforeEach(() => {
    mssqlState.Reset();
  });

  it('CREATE: every text argument of the record-change EXEC is an N literal and carries the text intact', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeNewWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true }), TEST_USER);
    entity.Set('Name', UNICODE_NAME);
    entity.Set('IsActive', true);
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: UNICODE_NAME }] });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    // What runs binds the record's text as NVARCHAR inputs, so it reaches SQL Server as Unicode; the
    // snapshot is built in the batch from the stored row into an NVARCHAR(MAX) variable.
    const executed = mssqlState.Queries[0];
    expect(executed.sql).toContain(`@EntityName=N'Widgets'`);
    expect(inputWithValue(executed, UNICODE_NAME).type).toEqual(mssql.NVarChar(100));
    expect(executed.sql).toContain('DECLARE @__mj_FullRecordJSON NVARCHAR(MAX)');

    // The literal form (SQL log, migration captures) writes N'…' literals.
    const sql = provider.LiteralSQL[0];
    expect(sql).toContain(`@EntityName=N'Widgets'`);
    expect(sql).toMatch(/@ChangesJSON=N'/);
    expect(sql).toMatch(/@ChangesDescription=N'/);
    expect(sql).toContain('@FullRecordJSON=@__mj_FullRecordJSON');
    expect(sql).not.toMatch(/@(EntityName|ChangesJSON|ChangesDescription|FullRecordJSON)='/);
  });

  it('DELETE: the quoted RecordID and the JSON arguments are N literals', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true }), TEST_USER);
    mssqlState.QueueResult({ rows: [{ ID: 'b0000000-0000-4000-8000-000000000001' }] });

    await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    // What runs binds the record id as an NVARCHAR input; the literal form writes N'…' literals.
    expect(inputWithValue(mssqlState.Queries[0], 'ID|b0000000-0000-4000-8000-000000000001').type).toEqual(mssql.NVarChar(750));
    const sql = provider.LiteralSQL[0];
    expect(sql).toContain(`@EntityName=N'Widgets'`);
    expect(sql).toMatch(/@RecordID=N'ID\|b0000000-0000-4000-8000-000000000001'/);
    expect(sql).toMatch(/@ChangesJSON=N'/);
    expect(sql).toMatch(/@ChangesDescription=N'/);
    expect(sql).toMatch(/@FullRecordJSON=N'/);
    expect(sql).not.toMatch(/@(EntityName|RecordID|ChangesJSON|ChangesDescription|FullRecordJSON)='/);
  });

  it('IS-A sibling propagation: the entity name, record id and change text are N literals', () => {
    const provider = makeProvider();
    const sibling = provider as unknown as {
      BuildSiblingRecordChangeSQL: (varName: string, entityInfo: EntityInfo, changesJSON: string, changesDesc: string, pkValue: string, userId: string) => string;
    };
    const sql = sibling.BuildSiblingRecordChangeSQL('@_rc_prop_0', makeWidgetEntityInfo(), `{"Name":"${UNICODE_NAME}"}`, `Name changed to ${UNICODE_NAME}`, 'b0000000-0000-4000-8000-000000000001', TEST_USER.ID);

    expect(sql).toContain(`@EntityName=N'Widgets'`);
    expect(sql).toContain(`@RecordID=N'ID|b0000000-0000-4000-8000-000000000001'`);
    expect(sql).toContain(`@ChangesJSON=N'{"Name":"${UNICODE_NAME}"}'`);
    expect(sql).toContain(`@ChangesDescription=N'Name changed to ${UNICODE_NAME}'`);
  });

  it('exposes literalSQL and simpleSQL as lazy memoized getters on GenerateSaveSQL, and returns literalSQL from public GetSaveSQL', async () => {
    const provider = makeProvider();
    const entity = makeNewWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Lazy Check');
    entity.Set('IsActive', true);

    const saveSQL = await provider.SaveSQLForTest(entity, true, TEST_USER);
    const literalDesc = Object.getOwnPropertyDescriptor(saveSQL, 'literalSQL');
    const simpleDesc = Object.getOwnPropertyDescriptor(saveSQL, 'simpleSQL');

    expect(typeof literalDesc?.get).toBe('function');
    expect(typeof simpleDesc?.get).toBe('function');
    expect(saveSQL.literalSQL).toBe(saveSQL.literalSQL);
    expect(saveSQL.simpleSQL).toBe(saveSQL.simpleSQL);
    expect(saveSQL.literalSQL).toContain("N'Lazy Check'");
    expect(saveSQL.simpleSQL).toContain("N'Lazy Check'");

    const standaloneSQL = await provider.GetSaveSQL(entity, true, 'spCreateWidget', TEST_USER);
    expect(standaloneSQL).toContain("N'Lazy Check'");
    expect(standaloneSQL).not.toContain('@p$0');
  });

  it('populates extraData.overlappingChangeData.changesJSON with the diff JSON (not fullRecordJSON) on tracked updates', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true }), TEST_USER);
    entity.Set('Name', 'Updated Only Name');

    const saveSQL = await provider.SaveSQLForTest(entity, false, TEST_USER);
    const extraData = (saveSQL as unknown as {
      extraData?: { overlappingChangeData?: { changesJSON: string; changesDescription: string } };
    }).extraData;

    expect(extraData?.overlappingChangeData).toBeDefined();
    const parsedChanges = JSON.parse(extraData!.overlappingChangeData!.changesJSON) as Record<string, unknown>;
    expect(Object.keys(parsedChanges)).toEqual(['Name']);
    expect(parsedChanges['Name']).toMatchObject({
      field: 'Name',
      oldValue: 'Widget One',
      newValue: 'Updated Only Name',
    });
    expect(parsedChanges['IsActive']).toBeUndefined();
  });

  it('does not lock _datetimeOffsetTestComplete on a transient probe error, allowing the next probe to succeed', async () => {
    const provider = makeProvider();
    const surface = provider as unknown as ProviderPrivateSurface & {
      testDatetimeOffsetHandling: () => Promise<void>;
    };
    surface._datetimeOffsetTestComplete = false;
    surface._needsDatetimeOffsetAdjustment = false;

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mssqlState.QueueResult({ error: new Error('Transient pool timeout') });
      await surface.testDatetimeOffsetHandling();

      expect(surface._datetimeOffsetTestComplete).toBe(false);
      expect(surface._needsDatetimeOffsetAdjustment).toBe(true);

      mssqlState.QueueResult({ rows: [{ TestDateTime: new Date('1900-01-01T11:00:00.000Z') }] });
      await surface.testDatetimeOffsetHandling();

      expect(surface._datetimeOffsetTestComplete).toBe(true);
      expect(surface._needsDatetimeOffsetAdjustment).toBe(false);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('backs off after a failed datetimeoffset probe instead of re-probing on every call, then retries', async () => {
    const provider = makeProvider();
    const surface = provider as unknown as ProviderPrivateSurface;
    surface._datetimeOffsetTestComplete = false; // also clears any earlier backoff
    surface._needsDatetimeOffsetAdjustment = false;

    const probeSpy = vi.spyOn(provider, 'ExecuteSQL');
    const probeCount = () => probeSpy.mock.calls.filter((c) => (c[2] as { description?: string } | undefined)?.description === 'DatetimeOffset handling test').length;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let now = 1_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      mssqlState.QueueResult({ error: new Error('Transient pool timeout') });
      expect(await provider.NeedsDatetimeOffsetAdjustment()).toBe(true);
      expect(probeCount()).toBe(1);

      // Within the backoff: the safe default, with no new probe and no new error log.
      now += 29_000;
      expect(await provider.NeedsDatetimeOffsetAdjustment()).toBe(true);
      expect(await provider.NeedsDatetimeOffsetAdjustment()).toBe(true);
      expect(probeCount()).toBe(1);
      expect(errSpy).toHaveBeenCalledTimes(1);

      // After the backoff: probes again, and a success completes the test.
      now += 2_000;
      mssqlState.QueueResult({ rows: [{ TestDateTime: new Date('1900-01-01T11:00:00.000Z') }] });
      expect(await provider.NeedsDatetimeOffsetAdjustment()).toBe(false);
      expect(probeCount()).toBe(2);
      expect(surface._datetimeOffsetTestComplete).toBe(true);
    } finally {
      nowSpy.mockRestore();
      errSpy.mockRestore();
      probeSpy.mockRestore();
      surface._datetimeOffsetTestComplete = false;
    }
  });

  it('HandleEntityActions fast path: runs Active actions when Loaded is true and short-circuits when only Disabled actions exist', async () => {
    const provider = makeProvider();
    const entity = makeNewWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    const engine = EntityActionEngineServer.Instance;
    const realHandle = (GenericDatabaseProvider.prototype as unknown as {
      HandleEntityActions: (
        e: BaseEntity,
        baseType: 'save' | 'delete' | 'validate',
        before: boolean,
        u: UserInfo,
      ) => Promise<unknown[]>;
    }).HandleEntityActions;

    const configSpy = vi.spyOn(engine, 'Config').mockResolvedValue(undefined as never);
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const invTypesSpy = vi
      .spyOn(engine, 'InvocationTypes', 'get')
      .mockReturnValue([{ ID: 'inv-val', Name: 'Validate' }] as never);
    const byNameSpy = vi
      .spyOn(engine, 'GetActionsByEntityName')
      .mockImplementation((_entityName: string, status?: string) =>
        status === 'Active' ? ([{ ID: 'ea-active', Status: 'Active' }] as never) : ([] as never),
      );
    const byInvSpy = vi
      .spyOn(engine, 'GetActionsByEntityNameAndInvocationType')
      .mockReturnValue([{ ID: 'ea-active', Status: 'Active' }] as never);
    const runSpy = vi.spyOn(engine, 'RunEntityAction').mockResolvedValue({ Success: true } as never);

    try {
      const activeResult = await realHandle.call(provider, entity, 'validate', true, TEST_USER);
      expect(configSpy).not.toHaveBeenCalled();
      expect(byNameSpy).toHaveBeenCalledWith('Widgets', 'Active');
      expect(runSpy).toHaveBeenCalledTimes(1);
      expect(activeResult).toHaveLength(1);

      runSpy.mockClear();
      byNameSpy.mockImplementation((_entityName: string, status?: string) =>
        status === 'Disabled' ? ([{ ID: 'ea-disabled', Status: 'Disabled' }] as never) : ([] as never),
      );

      const disabledOnlyResult = await realHandle.call(provider, entity, 'validate', true, TEST_USER);
      expect(disabledOnlyResult).toEqual([]);
      expect(runSpy).not.toHaveBeenCalled();
    } finally {
      configSpy.mockRestore();
      loadedSpy.mockRestore();
      invTypesSpy.mockRestore();
      byNameSpy.mockRestore();
      byInvSpy.mockRestore();
      runSpy.mockRestore();
    }
  });
});

describe("SQLServerDataProvider SaveReturnMode ('datestamps_only')", () => {
  beforeEach(() => {
    mssqlState.Reset();
  });

  it('declares @ResultTable with only PK + datestamps when EntityInfo.SaveReturnMode is datestamps_only and merges returned values onto entity state', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entityInfo = makeWidgetEntityInfo({ trackRecordChanges: true, saveReturnMode: 'datestamps_only' });
    const entity = makeNewWidgetEntity(entityInfo, TEST_USER);
    entity.Set('ID', 'w-ds-01');
    entity.Set('Name', 'High-Volume Step');
    entity.Set('Description', 'Large JSON payload');
    entity.Set('IsActive', true);

    const createdAt = new Date('2026-04-17T10:00:00.000Z');
    const updatedAt = new Date('2026-04-17T10:00:00.000Z');
    mssqlState.QueueResult({
      rows: [{ ID: 'w-ds-01', __mj_CreatedAt: createdAt, __mj_UpdatedAt: updatedAt }],
    });

    const result = await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    const sql = mssqlState.Queries[0].sql;
    // @ResultTable contains ONLY ID, __mj_CreatedAt, __mj_UpdatedAt — NOT Name, Description, CategoryName
    expect(sql).toContain('DECLARE @ResultTable TABLE');
    expect(sql).toContain('[ID] uniqueidentifier NOT NULL');
    expect(sql).toContain('[__mj_CreatedAt] datetimeoffset NOT NULL');
    expect(sql).toContain('[__mj_UpdatedAt] datetimeoffset NOT NULL');
    expect(sql).not.toContain('[Name] nvarchar(100) NOT NULL');
    expect(sql).not.toContain('[CategoryName] nvarchar(100) NULL');
    expect(sql).toContain('SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM @ResultTable;');

    // Returned row merges the DB's ID + datestamps onto the entity's in-memory fields
    expect(result).toMatchObject({
      ID: 'w-ds-01',
      Name: 'High-Volume Step',
      Description: 'Large JSON payload',
      IsActive: true,
      __mj_CreatedAt: createdAt,
      __mj_UpdatedAt: updatedAt,
    });
  });

  it('projects only PK + datestamps from @ResultTable when per-save options.SaveReturnMode is datestamps_only on a full entity', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entityInfo = makeWidgetEntityInfo({ trackRecordChanges: true, saveReturnMode: 'full' });
    const entity = makeSavedWidgetEntity(entityInfo, TEST_USER);
    entity.Set('Name', 'Delta Updated Name');

    const createdAt = new Date('2025-01-01T00:00:00.000Z');
    const updatedAt = new Date('2026-04-17T11:30:00.000Z');
    mssqlState.QueueResult({
      rows: [{ ID: 'b0000000-0000-4000-8000-000000000001', __mj_CreatedAt: createdAt, __mj_UpdatedAt: updatedAt }],
    });

    const saveOpts = new EntitySaveOptions();
    saveOpts.SaveReturnMode = 'datestamps_only';
    const result = await provider.Save(entity, TEST_USER, saveOpts);

    const sql = mssqlState.Queries[0].sql;
    // The stored procedure returns all view columns so @ResultTable still declares all columns,
    // while the final SELECT projects only [ID], [__mj_CreatedAt], [__mj_UpdatedAt] over the wire.
    expect(sql).toContain('[Name] nvarchar(100) NOT NULL');
    expect(sql).toContain('SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM @ResultTable;');
    expect(result).toMatchObject({
      ID: 'b0000000-0000-4000-8000-000000000001',
      Name: 'Delta Updated Name',
      __mj_CreatedAt: createdAt,
      __mj_UpdatedAt: updatedAt,
    });
  });

  it('captures EXEC into @ResultTable and projects only PK + datestamps when TrackRecordChanges is false and per-save options.SaveReturnMode is datestamps_only on a full entity', async () => {
    const provider = makeProvider();
    const entityInfo = makeWidgetEntityInfo({ trackRecordChanges: false, saveReturnMode: 'full' });
    const entity = makeSavedWidgetEntity(entityInfo, TEST_USER);
    entity.Set('Name', 'High-Write Step Update');

    const createdAt = new Date('2025-01-01T00:00:00.000Z');
    const updatedAt = new Date('2026-04-17T11:45:00.000Z');
    mssqlState.QueueResult({
      rows: [{ ID: 'b0000000-0000-4000-8000-000000000001', __mj_CreatedAt: createdAt, __mj_UpdatedAt: updatedAt }],
    });

    const saveOpts = new EntitySaveOptions();
    saveOpts.SaveReturnMode = 'datestamps_only';
    const result = await provider.Save(entity, TEST_USER, saveOpts);

    const sql = mssqlState.Queries[0].sql;
    expect(sql).toContain('DECLARE @ResultTable TABLE');
    expect(sql).toContain('[Name] nvarchar(100) NOT NULL');
    expect(sql).toContain('SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM @ResultTable;');
    expect(result).toMatchObject({
      ID: 'b0000000-0000-4000-8000-000000000001',
      Name: 'High-Write Step Update',
      __mj_CreatedAt: createdAt,
      __mj_UpdatedAt: updatedAt,
    });
  });
});

/**
 * A restricted user's entity object never holds the fields they cannot read. Their Record
 * Changes must still carry the whole record — the audit trail stores full payloads and projects
 * them per reader — so the provider reads the stored row first and widens the snapshot from it.
 */
describe('SQLServerDataProvider Record Change snapshot of a narrowed object', () => {
  beforeEach(() => {
    mssqlState.Reset();
  });

  /**
   * A saved Widget held by a user who may not read Quantity: its hydration source omitted the
   * field, as a restricted user's always does. Only such a user's save reads the stored row; an
   * object that merely lacks a column its user may read is snapshotted as it is.
   */
  function makeNarrowedWidget(): TestEntity {
    const entityInfo = makeWidgetEntityInfo({ trackRecordChanges: true });
    vi.spyOn(entityInfo, 'FieldLevelSecurityApplies', 'get').mockReturnValue(true);
    vi.spyOn(entityInfo, 'GetDeniedReadFields').mockReturnValue(new Set(['quantity']));
    const entity = new TestEntity(entityInfo);
    entity.ContextCurrentUser = TEST_USER;
    const row = savedWidgetRow();
    delete row.Quantity;
    entity.Hydrate(row);
    expect(entity.GetFieldByName('Quantity')?.NotLoaded).toBe(true);
    return entity;
  }

  function fullRecordJSONInput(query: RecordedQuery): Record<string, unknown> {
    const input = query.inputs.find((i) => typeof i.value === 'string' && i.value.startsWith('{"ID"'));
    expect(input, 'expected a FullRecordJSON input').toBeDefined();
    return JSON.parse(String(input?.value)) as Record<string, unknown>;
  }

  /** The batch builds FullRecordJSON from the row the procedure returned. */
  function expectSnapshotFromResultRow(query: RecordedQuery): void {
    expect(query.sql).toContain('@FullRecordJSON=@__mj_FullRecordJSON');
    expect(query.inputs.some((i) => typeof i.value === 'string' && i.value.startsWith('{"ID"'))).toBe(false);
  }

  function changesJSONInput(query: RecordedQuery): Record<string, { oldValue: unknown; newValue: unknown }> {
    const input = query.inputs.find((i) => typeof i.value === 'string' && /^\{"(Description|Quantity)"/.test(i.value));
    expect(input, 'expected a ChangesJSON input').toBeDefined();
    return JSON.parse(String(input?.value)) as Record<string, { oldValue: unknown; newValue: unknown }>;
  }

  it('UPDATE: no stored-row read for a field the object never held; FullRecordJSON comes from the returned row', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeNarrowedWidget();
    entity.Set('Description', 'Second run');
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Quantity: 77, Description: 'Second run' }] }); // the save

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    expect(mssqlState.Queries).toHaveLength(1);
    const save = mssqlState.Queries[0];
    expectSnapshotFromResultRow(save);
    expect(Object.keys(changesJSONInput(save))).toEqual(['Description']);
  });

  it('UPDATE that writes a field the object never held: reads its stored value so the diff shows the real old value', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeNarrowedWidget();
    entity.SetMany({ Quantity: 5 }); // write-only (the resolver-apply path): the saver never saw the stored 77
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Quantity: 77 }] }); // the stored row
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Quantity: 5 }] }); // the save

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    expect(mssqlState.Queries).toHaveLength(2);
    expect(mssqlState.Queries[0].sql).toBe(`SELECT [Quantity] FROM [dbo].[vwWidgets] WHERE [ID]=@mj_p0`);
    expect(inputWithValue(mssqlState.Queries[0], 'b0000000-0000-4000-8000-000000000001').type).toEqual(mssql.UniqueIdentifier());
    const save = mssqlState.Queries[1];
    expectSnapshotFromResultRow(save);
    const changes = changesJSONInput(save);
    expect(changes.Quantity.oldValue).toBe(77);
    expect(changes.Quantity.newValue).toBe(5);
  });

  it('UPDATE by a user denied nothing, of an object loaded without a column: one statement, no stored-row read', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = new TestEntity(makeWidgetEntityInfo({ trackRecordChanges: true }));
    entity.ContextCurrentUser = TEST_USER;
    const row = savedWidgetRow();
    delete row.Quantity;
    entity.Hydrate(row);
    entity.Set('Description', 'Second run');
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Description: 'Second run' }] });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    expect(mssqlState.Queries).toHaveLength(1);
    expectSnapshotFromResultRow(mssqlState.Queries[0]);
  });

  it('UPDATE of a full-width object: one statement, no stored-row read', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true }), TEST_USER);
    entity.Set('Description', 'Second run');
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Description: 'Second run' }] });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    expect(mssqlState.Queries).toHaveLength(1);
    expectSnapshotFromResultRow(mssqlState.Queries[0]);
  });

  it('UPDATE of an entity whose procedure returns datestamps only: FullRecordJSON is the object snapshot, widened as before', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entityInfo = makeWidgetEntityInfo({ trackRecordChanges: true, saveReturnMode: 'datestamps_only' });
    vi.spyOn(entityInfo, 'FieldLevelSecurityApplies', 'get').mockReturnValue(true);
    vi.spyOn(entityInfo, 'GetDeniedReadFields').mockReturnValue(new Set(['quantity']));
    const entity = new TestEntity(entityInfo);
    entity.ContextCurrentUser = TEST_USER;
    const row = savedWidgetRow();
    delete row.Quantity;
    entity.Hydrate(row);
    entity.Set('Description', 'Second run');
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Quantity: 77 }] }); // the stored row
    mssqlState.QueueResult({ rows: [{ ID: 'b0000000-0000-4000-8000-000000000001', __mj_CreatedAt: new Date(), __mj_UpdatedAt: new Date() }] }); // the save

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    expect(mssqlState.Queries).toHaveLength(2);
    const save = mssqlState.Queries[1];
    expect(save.sql).not.toContain('@__mj_FullRecordJSON');
    const full = fullRecordJSONInput(save);
    expect(full.Quantity).toBe(77);
    expect(full.Description).toBe('Second run');
  });

  it('DELETE: the delete snapshot (what a restore brings back) carries the stored value', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeNarrowedWidget();
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Quantity: 77 }] }); // the stored row
    mssqlState.QueueResult({ rows: [{ ID: 'b0000000-0000-4000-8000-000000000001' }] }); // the delete

    const deleted = await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER);

    expect(deleted).toBe(true);
    expect(mssqlState.Queries).toHaveLength(2);
    expect(fullRecordJSONInput(mssqlState.Queries[1]).Quantity).toBe(77);
  });
});

describe('SQLServerDataProvider server-side concurrency check', () => {
  beforeEach(() => {
    mssqlState.Reset();
  });

  it('enforce mode: rejects UPDATE and rolls back when a dirty field changed concurrently in the database', async () => {
    const provider = makeProvider();
    provider.ConcurrencyCheck = 'enforce';
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Writer A Rename');

    // Locked row read returns a concurrent change to Name ('Writer B Rename' != baseline 'Original Widget')
    mssqlState.QueueResult({ rows: [{ Name: 'Writer B Rename' }] });

    const saved = await provider.Save(entity, TEST_USER, new EntitySaveOptions());
    expect(saved).toBe(false);
    expect(entity.LatestResult?.Success).toBe(false);
    expect(entity.LatestResult?.ConcurrencyConflict).toEqual({
      ConflictingFields: ['Name'],
    });
    expect(entity.LatestResult?.Message).toContain('Concurrent modification conflict on Widgets for field(s): Name');
    // Only the locked SELECT ran; spUpdateWidget was never executed
    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.Queries[0].sql).toContain('SELECT [Name] FROM [dbo].[Widget] WITH (UPDLOCK, ROWLOCK)');
    expect(mssqlState.EventKinds()).toEqual(['begin', 'query', 'rollback']);
  });

  it('enforce mode: allows UPDATE when non-overlapping fields changed or concurrent write set the same value', async () => {
    const provider = makeProvider();
    provider.ConcurrencyCheck = 'enforce';
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Converged Rename');

    // Locked row read shows Name was already updated to 'Converged Rename' (idempotent convergence)
    mssqlState.QueueResult({ rows: [{ Name: 'Converged Rename' }] });
    const updatedRow = { ...savedWidgetRow(), Name: 'Converged Rename' };
    mssqlState.QueueResult({ rows: [updatedRow] });

    const saved = await provider.Save(entity, TEST_USER, new EntitySaveOptions());
    expect(saved).toEqual(updatedRow);
    expect(mssqlState.Queries).toHaveLength(2);
    expect(mssqlState.Queries[0].sql).toContain('WITH (UPDLOCK, ROWLOCK)');
    expect(mssqlState.Queries[1].sql).toContain('EXEC [dbo].spUpdateWidget');
    expect(mssqlState.EventKinds()).toEqual(['begin', 'query', 'query', 'commit']);
  });

  it('log mode: logs warning and proceeds with UPDATE when a conflict is detected', async () => {
    const provider = makeProvider();
    provider.ConcurrencyCheck = 'log';
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Writer A Rename');

    mssqlState.QueueResult({ rows: [{ Name: 'Writer B Rename' }] });
    const updatedRow = { ...savedWidgetRow(), Name: 'Writer A Rename' };
    mssqlState.QueueResult({ rows: [updatedRow] });

    const saved = await provider.Save(entity, TEST_USER, new EntitySaveOptions());
    expect(saved).toEqual(updatedRow);
    expect(mssqlState.Queries).toHaveLength(2);
    expect(mssqlState.EventKinds()).toEqual(['begin', 'query', 'query', 'commit']);
  });

  it('SkipOldValuesCheck: skips the locked read and transaction wrapper', async () => {
    const provider = makeProvider();
    provider.ConcurrencyCheck = 'enforce';
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Skipped Check');

    const updatedRow = { ...savedWidgetRow(), Name: 'Skipped Check' };
    mssqlState.QueueResult({ rows: [updatedRow] });

    const opts = new EntitySaveOptions();
    opts.SkipOldValuesCheck = true;
    const saved = await provider.Save(entity, TEST_USER, opts);
    expect(saved).toEqual(updatedRow);
    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.EventKinds()).toEqual(['query']);
  });

  it('defaults to ConcurrencyCheck === "off" and DeltaUpdates === true on a fresh provider (zero extra round-trips on server saves) while honoring per-save EntitySaveOptions.ConcurrencyCheck = "enforce"', async () => {
    const freshProvider = new SaveDeleteTestProvider();
    freshProvider.AttachPool(new MockConnectionPool());
    expect(freshProvider.ConcurrencyCheck).toBe('off');
    expect(freshProvider.DeltaUpdates).toBe(true);

    // 1. Default server-side save: single SQL round-trip (no transaction, no UPDLOCK read), delta-only binding
    const serverEntity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    serverEntity.Set('Name', 'Background Server Update');
    const serverUpdatedRow = { ...savedWidgetRow(), Name: 'Background Server Update' };
    mssqlState.QueueResult({ rows: [serverUpdatedRow] });
    const serverSaved = await freshProvider.Save(serverEntity, TEST_USER, new EntitySaveOptions());
    expect(serverSaved).toEqual(serverUpdatedRow);
    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.EventKinds()).toEqual(['query']);
    expect(mssqlState.Queries[0].sql).toContain('@Name=@Name');
    expect(mssqlState.Queries[0].sql).not.toContain('@Description=');

    // 2. Per-save override (`EntitySaveOptions.ConcurrencyCheck = 'enforce'`, as ResolverBase passes):
    //    opens transaction and runs locked UPDLOCK read + conflict detection
    mssqlState.Reset();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Client Rename');

    // Locked row read returns a concurrent change to Name ('Concurrent DB Rename' != baseline 'Widget One')
    mssqlState.QueueResult({ rows: [{ Name: 'Concurrent DB Rename' }] });

    const opts = new EntitySaveOptions();
    opts.ConcurrencyCheck = 'enforce';
    const saved = await freshProvider.Save(entity, TEST_USER, opts);
    expect(saved).toBe(false);
    expect(entity.LatestResult?.ConcurrencyConflict).toEqual({
      ConflictingFields: ['Name'],
    });
    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.Queries[0].sql).toContain('SELECT [Name] FROM [dbo].[Widget] WITH (UPDLOCK, ROWLOCK)');
  });

  it('DeltaUpdates = false kill-switch restores legacy full-row spUpdate parameter binding', async () => {
    const provider = makeProvider();
    provider.DeltaUpdates = false;

    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Only Name Dirty');

    const saveSQL = await provider.SaveSQLForTest(entity, false, TEST_USER, new EntitySaveOptions());
    // Both dirty Name AND untouched Description/Quantity are bound when DeltaUpdates === false
    expect(saveSQL.fullSQL).toContain('@Name=@Name');
    expect(saveSQL.fullSQL).toContain('@Description=@Description');
    expect(saveSQL.fullSQL).toContain('@Quantity=@Quantity');
  });

  it('flushes @JSONType un-proxied object edits through subclass setters before delta-update binding', async () => {
    interface WidgetPayload {
      Version: number;
      Tags: string[];
    }
    class JsonWidgetEntity extends BaseEntity {
      public SetterCalls = 0;
      public override CheckPermissions(): boolean {
        return true;
      }
      public get Description(): string | null {
        return this.Get('Description');
      }
      public set Description(value: string | null) {
        this.SetterCalls++;
        this.Set('Description', value);
      }
      public get DescriptionObject(): WidgetPayload | null {
        return this.GetJSONFieldObject<WidgetPayload>('Description');
      }
      public set DescriptionObject(value: WidgetPayload | null) {
        this.SetJSONFieldObject<WidgetPayload>('Description', value);
      }
    }

    const provider = makeProvider();
    const info = makeWidgetEntityInfo();
    const entity = new JsonWidgetEntity(info, provider);
    entity.ContextCurrentUser = TEST_USER;
    await entity.LoadFromData(
      {
        ...savedWidgetRow(),
        Description: JSON.stringify({ Version: 1, Tags: ['alpha'] }),
      },
      false,
    );
    entity.SetterCalls = 0;

    // Adopt a plain object, reset counter, then mutate it in-place behind the proxy alongside a dirty scalar field
    const adopted: WidgetPayload = { Version: 1, Tags: ['alpha'] };
    entity.DescriptionObject = adopted;
    entity.SetterCalls = 0;
    adopted.Tags.push('beta');
    expect(entity.SetterCalls).toBe(0); // un-proxied mutation is invisible until FlushJSONFieldObjects on Save()
    entity.Set('Name', 'Renamed Alongside JSON');

    const updatedRow = {
      ...savedWidgetRow(),
      Name: 'Renamed Alongside JSON',
      Description: JSON.stringify({ Version: 1, Tags: ['alpha', 'beta'] }),
    };
    mssqlState.QueueResult({ rows: [updatedRow] });

    expect(await entity.Save()).toBe(true);
    expect(entity.SetterCalls).toBe(1);
    expect(mssqlState.Queries).toHaveLength(1);
    // Delta update includes BOTH @Name AND @Description (flushed via setter), while omitting untouched @Quantity!
    expect(mssqlState.Queries[0].sql).toContain('@Name=@Name$');
    expect(mssqlState.Queries[0].sql).toContain('@Description=@Description$');
    expect(mssqlState.Queries[0].sql).not.toContain('@Quantity=');
    expect(inputWithValue(mssqlState.Queries[0], JSON.stringify({ Version: 1, Tags: ['alpha', 'beta'] })).type).toEqual(
      mssql.NVarChar(mssql.MAX),
    );
  });

  it('ignores untouched fields in ConcurrencyBaseline so concurrent DB edits to untouched columns never trigger false conflicts', async () => {
    const provider = makeProvider();
    provider.ConcurrencyCheck = 'enforce';
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    // Caller only modifies Name; Description is untouched on entity
    entity.Set('Name', 'Client Rename');

    // Locked row read only selects [Name] (which matches baseline 'Widget One'), never [Description]
    mssqlState.QueueResult({ rows: [{ Name: 'Widget One' }] });
    const updatedRow = { ...savedWidgetRow(), Name: 'Client Rename', Description: 'Concurrent Description Edit' };
    mssqlState.QueueResult({ rows: [updatedRow] });

    const opts = new EntitySaveOptions();
    opts.ConcurrencyBaseline = {
      Name: 'Widget One',
      Description: 'First run', // untouched on entity (`entity.Get('Description') === 'First run'`)
    };
    const saved = await provider.Save(entity, TEST_USER, opts);
    expect(saved).toEqual(updatedRow);
    expect(mssqlState.Queries).toHaveLength(2);
    expect(mssqlState.Queries[0].sql).toBe(`SELECT [Name] FROM [dbo].[Widget] WITH (UPDLOCK, ROWLOCK) WHERE [ID]=@mj_p0`);
    expect(inputWithValue(mssqlState.Queries[0], 'b0000000-0000-4000-8000-000000000001').type).toEqual(mssql.UniqueIdentifier());
  });

  it('emits encrypted ciphertext (never plaintext) in simpleSQL (RenderReplayUpdateSQL) on delta updates', async () => {
    const provider = makeProvider();
    const entityInfo = makeWidgetEntityInfo();
    const descField = entityInfo.Fields.find((f) => f.Name === 'Description')!;
    Object.defineProperty(descField, 'Encrypt', { value: true, configurable: true });
    Object.defineProperty(descField, 'EncryptionKeyID', { value: 'K0000000-0000-0000-0000-000000000001', configurable: true });

    const encryptSpy = vi
      .spyOn(
        provider as unknown as {
          EncryptFieldValuesForSave: (
            e: BaseEntity,
            map: Map<unknown, unknown>,
            u: UserInfo,
          ) => Promise<void>;
        },
        'EncryptFieldValuesForSave',
      )
      .mockImplementation(async (_e, map) => {
        if (map.has(descField)) {
          map.set(descField, '$ENC$v1$AES256GCM$ciphertext-payload');
        }
      });

    const entity = makeSavedWidgetEntity(entityInfo, TEST_USER);
    entity.Set('Description', 'top-secret-plaintext-token');

    const saveSQL = await provider.SaveSQLForTest(entity, false, TEST_USER, new EntitySaveOptions());
    expect(saveSQL.simpleSQL).toContain('$ENC$v1$AES256GCM$ciphertext-payload');
    expect(saveSQL.simpleSQL).not.toContain('top-secret-plaintext-token');
    encryptSpy.mockRestore();
  });

  it('passes the primary key to spUpdate when the only changed field holds the masked placeholder', async () => {
    const provider = makeProvider();
    const entityInfo = makeWidgetEntityInfo();
    const descField = entityInfo.Fields.find((f) => f.Name === 'Description')!;
    Object.defineProperty(descField, 'Encrypt', { value: true, configurable: true });
    Object.defineProperty(descField, 'EncryptionKeyID', { value: 'K0000000-0000-0000-0000-000000000001', configurable: true });

    const entity = makeSavedWidgetEntity(entityInfo, TEST_USER);
    entity.Set('Description', '[!ENCRYPTED$]');

    const { fullSQL } = await provider.SaveSQLForTest(entity, false, TEST_USER, new EntitySaveOptions());
    expect(fullSQL).toMatch(/EXEC \[dbo\]\.\[?spUpdateWidget\]?\s+@ID=@ID/);
    expect(fullSQL).not.toContain('[!ENCRYPTED$]');
  });
});

describe('SQLServerDataProvider Record Change snapshot built from the returned row', () => {
  beforeEach(() => {
    mssqlState.Reset();
  });

  /** A Widget field init row of the given SQL type, appended after the standard fields. */
  function extraField(sequence: number, name: string, type: string, length: number): Record<string, unknown> {
    return {
      ID: `F0000000-0000-0000-0000-0000000001${String(sequence).padStart(2, '0')}`,
      EntityID: WIDGET_ENTITY_ID, Sequence: 100 + sequence, Name: name, Type: type, Length: length,
      Precision: 0, Scale: 0, AllowsNull: true, DefaultValue: null, AutoIncrement: false, IsVirtual: false,
      IsPrimaryKey: false, IsUnique: false, AllowUpdateAPI: true, IsComputed: false, Status: 'Active',
    };
  }

  async function snapshotSelectFor(extraFields: Record<string, unknown>[]): Promise<string> {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true, extraFields }), TEST_USER);
    entity.Set('Description', 'Second run');
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Description: 'Second run' }] });
    await provider.Save(entity, TEST_USER, new EntitySaveOptions());
    const sql = mssqlState.Queries[0].sql;
    const start = sql.indexOf('DECLARE @__mj_FullRecordJSON');
    expect(start, 'expected the snapshot to be built in the batch').toBeGreaterThanOrEqual(0);
    return sql.slice(start, sql.indexOf('INCLUDE_NULL_VALUES)', start));
  }

  it('writes date-times as UTC ISO-8601 with milliseconds and Z, as a loaded entity serializes them', async () => {
    const select = await snapshotSelectFor([
      extraField(1, 'RunAt', 'datetime2', 8),
      extraField(2, 'LegacyAt', 'datetime', 8),
      extraField(3, 'DueDate', 'date', 3),
      extraField(4, 'StartsAt', 'time', 5),
    ]);
    expect(select).toContain(
      `CONVERT(nvarchar(19), CAST([RunAt] AS datetime2(7)), 126) + '.' + RIGHT('00' + CONVERT(nvarchar(3), DATEPART(millisecond, CAST([RunAt] AS datetime2(7)))), 3) + 'Z' AS [RunAt]`,
    );
    expect(select).toContain(`CAST([LegacyAt] AS datetime2(3))`);
    expect(select).toContain(`CAST(SWITCHOFFSET([LaunchedAt], '+00:00') AS datetime2(7))`);
    expect(select).toContain(`CONVERT(nvarchar(10), [DueDate], 23) + 'T00:00:00.000Z' AS [DueDate]`);
    expect(select).toContain(`'1970-01-01T' + CONVERT(nvarchar(8), [StartsAt], 108)`);
  });

  it('casts the types FOR JSON cannot serialize, and keeps bigint a string', async () => {
    const select = await snapshotSelectFor([
      extraField(1, 'Location', 'geography', -1),
      extraField(2, 'Node', 'hierarchyid', 892),
      extraField(3, 'Payload', 'xml', -1),
      extraField(4, 'Big', 'bigint', 8),
      extraField(5, 'Blob', 'varbinary', -1),
    ]);
    expect(select).toContain('[Location].ToString() AS [Location]');
    expect(select).toContain('[Node].ToString() AS [Node]');
    expect(select).toContain('CONVERT(nvarchar(max), [Payload]) AS [Payload]');
    expect(select).toContain('CONVERT(nvarchar(20), [Big]) AS [Big]');
    expect(select).toContain('CAST([Blob] AS varbinary(max)) AS [Blob]');
    expect(select).toContain('[Name] AS [Name]');
    expect(select).toContain('[IsActive] AS [IsActive]');
  });

  it('falls back to the object snapshot when a column name contains a dot, which FOR JSON PATH would nest', async () => {
    const provider = makeProvider();
    provider.SetTestEntities([makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo({ trackRecordChanges: true, extraFields: [extraField(1, 'Geo.Lat', 'decimal', 9)] }), TEST_USER);
    entity.Set('Description', 'Second run');
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Description: 'Second run' }] });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions());

    const save = mssqlState.Queries[0];
    expect(save.sql).not.toContain('@__mj_FullRecordJSON');
    expect(save.sql).toContain('@FullRecordJSON=@p$');
  });
});

describe('SQLServerDataProvider concurrency check inside a TransactionGroup', () => {
  let previousProvider: IMetadataProvider | undefined;
  beforeEach(() => {
    mssqlState.Reset();
    previousProvider = Metadata.Provider;
  });
  afterEach(() => {
    Metadata.Provider = previousProvider as IMetadataProvider;
  });

  /** A provider in `mode`, set as the metadata provider the group's submit resolves. */
  function groupProvider(mode: 'off' | 'log' | 'enforce', info: EntityInfo): SaveDeleteTestProvider {
    const provider = makeProvider();
    provider.ConcurrencyCheck = mode;
    provider.SetTestEntities([info]);
    Metadata.Provider = provider as unknown as IMetadataProvider;
    return provider;
  }

  /** Queues a rename of a saved widget and a new widget into `group`. */
  async function queueRenameAndCreate(provider: SaveDeleteTestProvider, info: EntityInfo, group: SQLServerTransactionGroup) {
    const renamed = makeSavedWidgetEntity(info, TEST_USER);
    renamed.TransactionGroup = group;
    renamed.Set('Name', 'Writer A Rename');
    const created = makeNewWidgetEntity(info, TEST_USER);
    created.TransactionGroup = group;
    created.Set('ID', 'w-9999');
    created.Set('Name', 'Created');
    created.Set('IsActive', true);
    expect(await provider.Save(renamed, TEST_USER, new EntitySaveOptions())).toBe(true);
    expect(await provider.Save(created, TEST_USER, new EntitySaveOptions())).toBe(true);
    return { renamed, created };
  }

  it('enforce: a conflicting update rejects the whole group after only the locked read, inside the group transaction', async () => {
    const info = makeWidgetEntityInfo();
    const provider = groupProvider('enforce', info);
    const group = new SQLServerTransactionGroup();
    const { renamed, created } = await queueRenameAndCreate(provider, info, group);
    mssqlState.QueueResult({ rows: [{ Name: 'Writer B Rename' }] });

    expect(await group.Submit()).toBe(false);

    expect(mssqlState.EventKinds()).toEqual(['begin', 'query', 'rollback']);
    expect(mssqlState.Queries[0].sql).toContain('SELECT [Name] FROM [dbo].[Widget] WITH (UPDLOCK, ROWLOCK)');
    expect(mssqlState.Queries[0].viaTransaction).toBe(true);
    expect(renamed.LatestResult?.Success).toBe(false);
    expect(renamed.LatestResult?.ConcurrencyConflict).toEqual({ ConflictingFields: ['Name'] });
    expect(renamed.LatestResult?.Message).toContain('Concurrent modification conflict on Widgets for field(s): Name');
    expect(created.LatestResult?.Success).toBe(false);
  });

  it('enforce: with no conflict, the locked read runs first and the writes still go as one batch', async () => {
    const info = makeWidgetEntityInfo();
    const provider = groupProvider('enforce', info);
    const group = new SQLServerTransactionGroup();
    group.BatchedSubmit = true;
    await queueRenameAndCreate(provider, info, group);
    mssqlState.QueueResult({ rows: [{ Name: 'Widget One' }] });
    mssqlState.QueueResult({
      recordsets: [
        [{ __mj_batch_item: 0 }], [{ ...savedWidgetRow(), Name: 'Writer A Rename' }],
        [{ __mj_batch_item: 1 }], [{ ...savedWidgetRow(), ID: 'w-9999', Name: 'Created' }],
      ],
    });

    expect(await group.Submit()).toBe(true);

    expect(mssqlState.EventKinds()).toEqual(['begin', 'query', 'query', 'commit']);
    expect(mssqlState.Queries[0].sql).toContain('WITH (UPDLOCK, ROWLOCK)');
    expect(mssqlState.Queries[1].sql).toContain('spUpdateWidget');
    expect(mssqlState.Queries[1].sql).toContain('spCreateWidget');
    expect(mssqlState.Queries.every((q) => q.viaTransaction)).toBe(true);
  });

  it('log: a conflict is logged and the group still commits', async () => {
    const info = makeWidgetEntityInfo();
    const provider = groupProvider('log', info);
    const group = new SQLServerTransactionGroup();
    await queueRenameAndCreate(provider, info, group);
    mssqlState.QueueResult({ rows: [{ Name: 'Writer B Rename' }] });
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'Writer A Rename' }] });
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), ID: 'w-9999', Name: 'Created' }] });

    expect(await group.Submit()).toBe(true);

    expect(mssqlState.EventKinds()).toEqual(['begin', 'query', 'query', 'query', 'commit']);
    expect(mssqlState.Queries[0].sql).toContain('WITH (UPDLOCK, ROWLOCK)');
  });

  it('per-save enforce on a provider that defaults to off is honored for a queued update', async () => {
    const info = makeWidgetEntityInfo();
    const provider = groupProvider('off', info);
    const group = new SQLServerTransactionGroup();
    const renamed = makeSavedWidgetEntity(info, TEST_USER);
    renamed.TransactionGroup = group;
    renamed.Set('Name', 'Writer A Rename');
    const opts = new EntitySaveOptions();
    opts.ConcurrencyCheck = 'enforce';
    await provider.Save(renamed, TEST_USER, opts);
    mssqlState.QueueResult({ rows: [{ Name: 'Writer B Rename' }] });

    expect(await group.Submit()).toBe(false);
    expect(mssqlState.EventKinds()).toEqual(['begin', 'query', 'rollback']);
    expect(renamed.LatestResult?.ConcurrencyConflict).toEqual({ ConflictingFields: ['Name'] });
  });

  it('off: no locked read is added to the group', async () => {
    const info = makeWidgetEntityInfo();
    const provider = groupProvider('off', info);
    const group = new SQLServerTransactionGroup();
    await queueRenameAndCreate(provider, info, group);
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'Writer A Rename' }] });
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), ID: 'w-9999', Name: 'Created' }] });

    expect(await group.Submit()).toBe(true);
    expect(mssqlState.EventKinds()).toEqual(['begin', 'query', 'query', 'commit']);
    expect(mssqlState.Queries.some((q) => q.sql.includes('UPDLOCK'))).toBe(false);
  });

  it('compares the values captured when the update was queued, not later edits to the object', async () => {
    const info = makeWidgetEntityInfo();
    const provider = groupProvider('enforce', info);
    const group = new SQLServerTransactionGroup();
    const renamed = makeSavedWidgetEntity(info, TEST_USER);
    renamed.TransactionGroup = group;
    renamed.Set('Name', 'Writer A Rename');
    await provider.Save(renamed, TEST_USER, new EntitySaveOptions());
    renamed.Set('Description', 'edited after queueing');
    mssqlState.QueueResult({ rows: [{ Name: 'Widget One' }] });
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), Name: 'Writer A Rename' }] });

    expect(await group.Submit()).toBe(true);
    expect(mssqlState.Queries[0].sql).toContain('SELECT [Name] FROM [dbo].[Widget] WITH (UPDLOCK, ROWLOCK)');
  });
});

describe('SQLServerDataProvider failed writes: what the caller sees', () => {
  const GADGETS_ENTITY_ID = 'A3000000-0000-0000-0000-000000000003';
  const DUPLICATE_NAME_ERROR =
    "Violation of UNIQUE KEY constraint 'UQ_Widget_Name'. Cannot insert duplicate key in object 'dbo.Widget'. The duplicate key value is (Doomed).";
  const WIDGET_IN_USE_ERROR =
    'The DELETE statement conflicted with the REFERENCE constraint "FK_Gadget_Widget". The conflict occurred in database "MJ", table "dbo.Gadget", column \'WidgetID\'.';
  const CHECK_ERROR = 'The UPDATE statement conflicted with the CHECK constraint "CK_Widget_Quantity". The conflict occurred in database "MJ", table "dbo.Widget", column \'Quantity\'.';

  let previousProvider: IMetadataProvider | undefined;
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    mssqlState.Reset();
    previousProvider = Metadata.Provider;
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    Metadata.Provider = previousProvider as IMetadataProvider;
    consoleError.mockRestore();
  });

  /** Gadgets hold a foreign key (WidgetID, displayed "Widget") to Widgets. */
  function gadgetsEntityInfo(): EntityInfo {
    const fieldBase = { EntityID: GADGETS_ENTITY_ID, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, Status: 'Active' };
    return new EntityInfoClass({
      ID: GADGETS_ENTITY_ID, Name: 'Gadgets', Status: 'Active', SchemaName: 'dbo', BaseTable: 'Gadget', BaseTableCodeName: 'Gadget', BaseView: 'vwGadgets',
      AllowDeleteAPI: true,
      EntityFields: [
        { ...fieldBase, ID: 'F3000000-0000-0000-0000-000000000001', Sequence: 1, Name: 'ID', IsPrimaryKey: true, IsUnique: true },
        { ...fieldBase, ID: 'F3000000-0000-0000-0000-000000000002', Sequence: 2, Name: 'WidgetID', DisplayName: 'Widget', RelatedEntityID: WIDGET_ENTITY_ID },
      ],
      EntityPermissions: [],
    });
  }

  /** A saved Gadget (deletable) pointing at the saved Widget. */
  function savedGadget(): TestEntity {
    const gadget = new TestEntity(gadgetsEntityInfo());
    gadget.ContextCurrentUser = TEST_USER;
    gadget.SetMany({ ID: 'G3000000-0000-0000-0000-000000000001', WidgetID: 'w-0001' }, false, true, true);
    return gadget;
  }

  function widgetWithNameKey(): EntityInfo {
    return makeWidgetEntityInfo({ uniqueKeys: [{ Name: 'UQ_Widget_Name', FieldNames: 'Name' }] });
  }

  /** Everything the server logged through console.error, as one string. */
  function loggedErrors(): string {
    return consoleError.mock.calls.map((args) => args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')).join('\n');
  }

  it('a duplicate key on a save tells a caller with no denials which field, without the SQL; the log keeps the SQL', async () => {
    const provider = makeProvider();
    const info = widgetWithNameKey();
    provider.SetTestEntities([info]);
    const entity = makeSavedWidgetEntity(info, TEST_USER);
    entity.Set('Name', 'Doomed');
    mssqlState.QueueResult({ error: new Error(DUPLICATE_NAME_ERROR) });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions()).catch(() => undefined);

    const result = entity.LatestResult;
    expect(result?.Message).toBe('A Widget with this Name already exists.');
    expect(result?.CompleteMessage).toBe('A Widget with this Name already exists.');
    expect(result?.ConstraintViolation).toEqual({ Kind: 'unique', EntityName: 'Widgets', FieldNames: ['Name'], RelatedEntityName: null });
    expect(result?.Errors?.map((e: { Source: string }) => e.Source)).toEqual(['Name']);
    expect(result?.CompleteMessage).not.toMatch(/Query:|DECLARE|spUpdateWidget|Doomed|UQ_Widget_Name/);
    expect(loggedErrors()).toContain('Query:');
    expect(loggedErrors()).toContain('UQ_Widget_Name');
  });

  it('any other database error on a save reaches a caller with no denials without the SQL', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(makeWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Doomed');
    mssqlState.QueueResult({ error: new Error(CHECK_ERROR) });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions()).catch(() => undefined);

    expect(entity.LatestResult?.CompleteMessage).toBe(CHECK_ERROR);
    expect(entity.LatestResult?.ConstraintViolation).toBeNull();
  });

  it('a duplicate key on a save gives a caller denied a field of the entity a generic sentence', async () => {
    const provider = makeProvider();
    const entity = makeSavedWidgetEntity(restrictedWidgetEntityInfo(), TEST_USER);
    entity.Set('Name', 'Doomed');
    mssqlState.QueueResult({ error: new Error(DUPLICATE_KEY_ERROR) });

    await provider.Save(entity, TEST_USER, new EntitySaveOptions()).catch(() => undefined);

    expect(entity.LatestResult?.CompleteMessage).toBe('A record with these values already exists.');
  });

  it('deleting a referenced record says what still references it, without the SQL; the log keeps the SQL', async () => {
    const provider = makeProvider();
    const info = makeWidgetEntityInfo({ trackRecordChanges: true });
    provider.SetTestEntities([info, gadgetsEntityInfo(), makeRecordChangesEntityInfo()]);
    const entity = makeSavedWidgetEntity(info, TEST_USER);
    mssqlState.QueueResult({ error: new Error(WIDGET_IN_USE_ERROR) });

    expect(await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER)).toBe(false);

    const message = entity.LatestResult?.CompleteMessage ?? '';
    expect(message).toBe("This Widget can't be deleted because other records still reference it (Gadgets via Widget).");
    expect(entity.LatestResult?.ConstraintViolation).toEqual({ Kind: 'referenced', EntityName: 'Widgets', FieldNames: [], RelatedEntityName: 'Gadgets' });
    expect(loggedErrors()).toContain('Query:');
    expect(loggedErrors()).toContain('spCreateRecordChange_Internal');
  });

  it('a duplicate key on a save inside a transaction group gets the same sentence', async () => {
    const provider = makeProvider();
    const info = widgetWithNameKey();
    provider.SetTestEntities([info]);
    Metadata.Provider = provider as object as IMetadataProvider;
    const group = new SQLServerTransactionGroup();
    const entity = makeSavedWidgetEntity(info, TEST_USER);
    entity.Set('Name', 'Doomed');
    entity.TransactionGroup = group;
    expect(await provider.Save(entity, TEST_USER, new EntitySaveOptions())).toBeTruthy(); // queued, not run
    mssqlState.QueueResult({ error: new Error(DUPLICATE_NAME_ERROR) });

    expect(await group.Submit()).toBe(false);

    expect(entity.LatestResult?.CompleteMessage).toBe('A Widget with this Name already exists.');
    expect(IsUniqueViolation(entity.LatestResult)).toBe(true);
    // The group runs its statements itself, so the driver's message (not wrapped with the SQL) is what it logs.
    expect(loggedErrors()).toContain('UQ_Widget_Name');
  });

  it('deleting a referenced record inside a transaction group gets the same sentence', async () => {
    const provider = makeProvider();
    const info = makeWidgetEntityInfo();
    provider.SetTestEntities([info, gadgetsEntityInfo()]);
    Metadata.Provider = provider as object as IMetadataProvider;
    const group = new SQLServerTransactionGroup();
    const entity = makeSavedWidgetEntity(info, TEST_USER);
    entity.TransactionGroup = group;
    expect(await provider.Delete(entity, new EntityDeleteOptions(), TEST_USER)).toBe(true); // queued, not run
    mssqlState.QueueResult({ error: new Error(WIDGET_IN_USE_ERROR) });

    expect(await group.Submit()).toBe(false);

    expect(entity.LatestResult?.CompleteMessage).toBe("This Widget can't be deleted because other records still reference it (Gadgets via Widget).");
    expect(IsConstraintViolation(entity.LatestResult, 'referenced')).toBe(true);
  });

  it("in a transaction group, only the item the violation concerns is told about it; the other was rolled back", async () => {
    const provider = makeProvider();
    const widgetInfo = makeWidgetEntityInfo();
    provider.SetTestEntities([widgetInfo, gadgetsEntityInfo()]);
    Metadata.Provider = provider as object as IMetadataProvider;
    const group = new SQLServerTransactionGroup();
    const widget = makeSavedWidgetEntity(widgetInfo, TEST_USER);
    widget.TransactionGroup = group;
    const gadget = savedGadget();
    gadget.TransactionGroup = group;
    expect(await provider.Delete(widget, new EntityDeleteOptions(), TEST_USER)).toBe(true); // queued
    expect(await provider.Delete(gadget, new EntityDeleteOptions(), TEST_USER)).toBe(true); // queued
    mssqlState.QueueResult({ error: new Error(WIDGET_IN_USE_ERROR) });

    expect(await group.Submit()).toBe(false);

    expect(widget.LatestResult?.CompleteMessage).toBe("This Widget can't be deleted because other records still reference it (Gadgets via Widget).");
    expect(IsConstraintViolation(widget.LatestResult, 'referenced')).toBe(true);
    expect(gadget.LatestResult?.CompleteMessage).toBe(TRANSACTION_ROLLED_BACK_MESSAGE);
    expect(gadget.LatestResult?.ConstraintViolation).toBeNull();
  });

  it('any other database error inside a transaction group reaches the caller without the SQL', async () => {
    const provider = makeProvider();
    const info = makeWidgetEntityInfo();
    provider.SetTestEntities([info]);
    Metadata.Provider = provider as object as IMetadataProvider;
    const group = new SQLServerTransactionGroup();
    const entity = makeSavedWidgetEntity(info, TEST_USER);
    entity.Set('Name', 'Doomed');
    entity.TransactionGroup = group;
    expect(await provider.Save(entity, TEST_USER, new EntitySaveOptions())).toBeTruthy(); // queued, not run
    mssqlState.QueueResult({ error: new Error(CHECK_ERROR) });

    expect(await group.Submit()).toBe(false);

    const message = entity.LatestResult?.CompleteMessage ?? '';
    expect(message).toContain(CHECK_ERROR);
    expect(message).not.toMatch(/Query:|Parameters:|spUpdateWidget|Doomed/);
  });
});
