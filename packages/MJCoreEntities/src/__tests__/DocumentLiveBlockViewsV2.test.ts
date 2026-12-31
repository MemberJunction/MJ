import { describe, it, expect, vi } from 'vitest';
import {
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  IMetadataProvider,
  UserInfo,
  type RunViewParams,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
  BuildBlockIdentityBinding,
  BuildFrozenSnapshotCacheKey,
  BuildFrozenSnapshotCanonicalPayload,
  ComputeFrozenSnapshotHash,
  DocumentLiveBlockEngine,
  LoadDocumentLiveBlocks,
  ValidateFrozenBlockSnapshot,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '../custom/DocumentLiveBlockEngine';
import { SlideDeckEngine } from '../custom/SlideDeckEngine';
import {
  BuildLiveTableFrozenSnapshotCacheKey,
  BuildLiveTableIdentityBinding,
  SpreadsheetEngine,
  type SpreadsheetLiveTableSpec,
} from '../custom/SpreadsheetEngine';

LoadDocumentLiveBlocks();

const TEST_HMAC_SECRET = 'views-v2-phase3-hmac-test-secret-at-least-32-bytes!!';
DocumentLiveBlockEngine.Instance.SetSigningSecret(TEST_HMAC_SECRET);

function makeUser(id: string, name: string): UserInfo {
  const user = new UserInfo();
  user.ID = id;
  user.Name = name;
  user.Email = `${id}@example.com`;
  user.IsActive = true;
  return user;
}

/**
 * @param withheldByUserId - when given, the entity has NO field security of its own and these
 *   declared columns are withheld per user: only the effective denied set names them.
 */
function makeOrderEntityInfo(deniedFieldsByUserId: Record<string, string[]>, withheldByUserId?: Record<string, string[]>): EntityInfo {
  const fields: Partial<EntityFieldInfo>[] = [
    { Name: 'ID', DisplayNameOrName: 'ID', IsPrimaryKey: true, DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.String },
    { Name: 'OrderName', DisplayNameOrName: 'Order Name', IsNameField: true, DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.String },
    { Name: 'Channel', DisplayNameOrName: 'Channel', DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.String },
    { Name: 'TotalAmount', DisplayNameOrName: 'Total Amount', DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.Number },
    { Name: 'InternalMargin', DisplayNameOrName: 'Internal Margin', DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.Number },
  ];

  const entity = {
    ID: 'e0000000-0000-4000-8000-000000000001',
    Name: 'Orders',
    DisplayNameOrName: 'Orders',
    Icon: 'fa-solid fa-box',
    Fields: fields,
    PrimaryKeys: [fields[0]],
    FirstPrimaryKey: fields[0],
    FieldLevelSecurityApplies: !withheldByUserId,
    EffectiveReadFieldSecurityApplies: true,
    GetEffectiveDeniedReadFields: (u: UserInfo) =>
      withheldByUserId
        ? new Set((withheldByUserId[u.ID] ?? []).map((f) => f.trim().toLowerCase()))
        : new Set((deniedFieldsByUserId[u.ID] ?? []).map((f) => f.trim().toLowerCase())),
    GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
    GetDeniedReadFields: (u: UserInfo) =>
      withheldByUserId ? new Set<string>() : new Set((deniedFieldsByUserId[u.ID] ?? []).map((f) => f.trim().toLowerCase())),
  };
  return entity as unknown as EntityInfo;
}

describe('DocumentLiveBlockEngine — Phase 3 Views v2 Visual Metadata & FLS Scrubbing', () => {
  const adminUser = makeUser('10000000-0000-4000-8000-000000000001', 'Admin Alice');
  const restrictedUser = makeUser('20000000-0000-4000-8000-000000000002', 'Analyst Bob');
  const viewId = '30000000-0000-4000-8000-000000000003';
  const chartViewTypeId = '40000000-0000-4000-8000-000000000004';
  const displayStateJson = JSON.stringify({
    viewTypeConfigs: [
      {
        viewTypeId: chartViewTypeId,
        config: { chartType: 'bar', categoryField: 'Channel', valueField: 'TotalAmount', op: 'sum' },
      },
    ],
  });

  function createMockProvider(deniedFieldsByUserId: Record<string, string[]> = {}, withheldByUserId?: Record<string, string[]>): {
    provider: IMetadataProvider;
    runViewSpy: ReturnType<typeof vi.fn>;
  } {
    const orderEntity = makeOrderEntityInfo(deniedFieldsByUserId, withheldByUserId);
    const runViewSpy = vi.fn().mockImplementation(async (params: RunViewParams, contextUser?: UserInfo) => {
      if (params.EntityName === 'MJ: User Views') {
        return {
          Success: true,
          Results: [
            {
              ID: viewId,
              Name: 'Orders by Channel',
              Entity: 'Orders',
              EntityID: orderEntity.ID,
              ViewTypeID: chartViewTypeId,
              DisplayState: displayStateJson,
            },
          ],
        };
      }
      if (params.EntityName === 'MJ: View Types') {
        return {
          Success: true,
          Results: [{ ID: chartViewTypeId, Name: 'Chart' }],
        };
      }
      if (params.EntityName === 'Orders') {
        return {
          Success: true,
          TotalRowCount: 2,
          Results: [
            { ID: 'o1', OrderName: 'Midwest Q3', Channel: 'Enterprise', TotalAmount: 120000, InternalMargin: 0.42 },
            { ID: 'o2', OrderName: 'East Q3', Channel: 'Specialty', TotalAmount: 85000, InternalMargin: 0.37 },
          ],
          // Verify caller passes contextUser
          _contextUserId: contextUser?.ID,
        };
      }
      return { Success: true, Results: [] };
    });

    const provider = {
      Entities: [orderEntity],
      EntityByName: (name: string) => (name === 'Orders' ? orderEntity : undefined),
      EntityByID: (id: string) => (UUIDsEqual(id, orderEntity.ID) ? orderEntity : undefined),
      RunView: runViewSpy,
    } as unknown as IMetadataProvider;

    return { provider, runViewSpy };
  }

  it('loads ViewTypeID, ViewTypeName, DisplayState, EntityName, ViewName, ViewTypeOverride, and EmbedDisplayMode in live execution with contextUser', async () => {
    const { provider, runViewSpy } = createMockProvider();
    const spec: DocumentBlockSpec = {
      BlockID: 'blk-orders-chart',
      Kind: 'EntityView',
      Mode: 'Live',
      ViewID: viewId,
      ViewTypeOverride: 'Pivot',
      EmbedDisplayMode: 'live',
    };

    const result = await DocumentLiveBlockEngine.Instance.ExecuteBlock(spec, adminUser, provider);

    expect(result.Success).toBe(true);
    expect(result.DescriptorFingerprint).toEqual(expect.any(String));
    expect(result.EntityName).toBe('Orders');
    expect(result.ViewID).toBe(viewId);
    expect(result.ViewName).toBe('Orders by Channel');
    expect(result.ViewTypeID).toBe(chartViewTypeId);
    expect(result.ViewTypeName).toBe('Chart');
    expect(result.DisplayState).toBe(displayStateJson);
    expect(result.ViewTypeOverride).toBe('Pivot');
    expect(result.EmbedDisplayMode).toBe('live');

    // Verify every RunView call forwarded contextUser
    for (const call of runViewSpy.mock.calls) {
      expect(call[1]).toBe(adminUser);
    }
  });

  it('preserves ViewTypeID, ViewTypeName, DisplayState, EntityName, ViewName, and ViewTypeOverride inside HMAC-signed FrozenSnapshot and rejects tampering', async () => {
    const { provider } = createMockProvider();
    const spec: DocumentBlockSpec = {
      BlockID: 'blk-freeze-chart',
      Kind: 'EntityView',
      Mode: 'Live',
      ViewID: viewId,
      ViewTypeOverride: 'Chart',
      EmbedDisplayMode: 'snapshot',
    };

    const frozen = await DocumentLiveBlockEngine.Instance.FreezeBlock(
      spec,
      adminUser,
      true,
      provider,
      TEST_HMAC_SECRET,
      '50000000-0000-4000-8000-000000000005',
    );

    expect(frozen.Success).toBe(true);
    const snap = frozen.UpdatedSpec?.FrozenSnapshot;
    expect(snap).toBeDefined();
    expect(snap?.EntityName).toBe('Orders');
    expect(snap?.ViewID).toBe(viewId);
    expect(snap?.ViewName).toBe('Orders by Channel');
    expect(snap?.ViewTypeID).toBe(chartViewTypeId);
    expect(snap?.ViewTypeName).toBe('Chart');
    expect(snap?.DisplayState).toBe(displayStateJson);
    expect(snap?.ViewTypeOverride).toBe('Chart');
    expect(snap?.EmbedDisplayMode).toBe('snapshot');
    expect(snap?.SnapshotContentHash).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);

    // Valid snapshot passes HMAC verification
    const validCheck = ValidateFrozenBlockSnapshot(
      snap,
      TEST_HMAC_SECRET,
      BuildBlockIdentityBinding(frozen.UpdatedSpec!, '50000000-0000-4000-8000-000000000005'),
    );
    expect(validCheck.Valid).toBe(true);
    expect(validCheck.SnapshotVerified).toBe(true);

    // Tampering with DisplayState breaks HMAC signature
    const tamperedDisplayState: FrozenBlockSnapshot = {
      ...snap!,
      DisplayState: '{"viewTypeConfigs":[{"viewTypeId":"evil"}]}',
    };
    const tamperedDisplayCheck = ValidateFrozenBlockSnapshot(tamperedDisplayState, TEST_HMAC_SECRET);
    expect(tamperedDisplayCheck.Valid).toBe(false);
    expect(tamperedDisplayCheck.SnapshotVerified).toBe(false);

    // Tampering with ViewTypeName breaks HMAC signature
    const tamperedViewType: FrozenBlockSnapshot = {
      ...snap!,
      ViewTypeName: 'Grid',
    };
    const tamperedTypeCheck = ValidateFrozenBlockSnapshot(tamperedViewType, TEST_HMAC_SECRET);
    expect(tamperedTypeCheck.Valid).toBe(false);
    expect(tamperedTypeCheck.SnapshotVerified).toBe(false);
  });

  it('scrubs FLS-denied fields in BOTH live execution and when a restricted viewer reads a FrozenSnapshot', async () => {
    const deniedByUser = {
      [adminUser.ID]: [],
      [restrictedUser.ID]: ['InternalMargin'],
    };
    const { provider } = createMockProvider(deniedByUser);

    // 1. Live execution as restrictedUser never leaks InternalMargin
    const liveSpec: DocumentBlockSpec = {
      BlockID: 'blk-fls-live',
      Kind: 'EntityView',
      Mode: 'Live',
      ViewID: viewId,
      EntityName: 'Orders',
    };
    const liveResult = await DocumentLiveBlockEngine.Instance.ExecuteBlock(liveSpec, restrictedUser, provider);
    expect(liveResult.Success).toBe(true);
    expect(liveResult.Columns.map((c) => c.Name)).not.toContain('InternalMargin');
    for (const row of liveResult.Rows) {
      expect(Object.prototype.hasOwnProperty.call(row, 'InternalMargin')).toBe(false);
    }

    // 2. Admin freezes the block (snapshot contains InternalMargin for admin)
    const freezeRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
      liveSpec,
      adminUser,
      true,
      provider,
      TEST_HMAC_SECRET,
    );
    expect(freezeRes.Success).toBe(true);
    expect(freezeRes.UpdatedSpec?.FrozenSnapshot?.Columns.map((c) => c.Name)).toContain('InternalMargin');

    // 3. Restricted viewer executes the Frozen block: FLS scrubs InternalMargin from Columns and Rows!
    const frozenResultForRestricted = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
      freezeRes.UpdatedSpec!,
      restrictedUser,
      provider,
    );
    expect(frozenResultForRestricted.Success).toBe(true);
    expect(frozenResultForRestricted.ViewTypeID).toBe(chartViewTypeId);
    expect(frozenResultForRestricted.ViewTypeName).toBe('Chart');
    expect(frozenResultForRestricted.DisplayState).toBe(displayStateJson);
    expect(frozenResultForRestricted.Columns.map((c) => c.Name)).not.toContain('InternalMargin');
    for (const row of frozenResultForRestricted.Rows) {
      expect(Object.prototype.hasOwnProperty.call(row, 'InternalMargin')).toBe(false);
      expect(row['TotalAmount']).toBeTypeOf('number');
    }

    // 4. Admin reading the same frozen block still sees InternalMargin
    const frozenResultForAdmin = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
      freezeRes.UpdatedSpec!,
      adminUser,
      provider,
    );
    expect(frozenResultForAdmin.Success).toBe(true);
    expect(frozenResultForAdmin.Columns.map((c) => c.Name)).toContain('InternalMargin');
    expect(frozenResultForAdmin.Rows[0]['InternalMargin']).toBe(0.42);
  });

  it('withholds a declared column from the live column list and from a frozen snapshot read by a restricted viewer', async () => {
    // Channel stands for an FK name column that copies a declared column the restricted
    // viewer may not see. Orders has no field security of its own here.
    const { provider } = createMockProvider({}, { [adminUser.ID]: [], [restrictedUser.ID]: ['Channel'] });
    const liveSpec: DocumentBlockSpec = { BlockID: 'blk-rn-live', Kind: 'EntityView', Mode: 'Live', ViewID: viewId, EntityName: 'Orders' };

    const liveResult = await DocumentLiveBlockEngine.Instance.ExecuteBlock(liveSpec, restrictedUser, provider);
    expect(liveResult.Success).toBe(true);
    expect(liveResult.Columns.map((c) => c.Name)).not.toContain('Channel');
    expect(JSON.stringify(liveResult.Rows)).not.toContain('Enterprise');

    const freezeRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(liveSpec, adminUser, true, provider, TEST_HMAC_SECRET);
    expect(freezeRes.UpdatedSpec?.FrozenSnapshot?.Columns.map((c) => c.Name)).toContain('Channel');

    const frozenForRestricted = await DocumentLiveBlockEngine.Instance.ExecuteBlock(freezeRes.UpdatedSpec!, restrictedUser, provider);
    expect(frozenForRestricted.Success).toBe(true);
    expect(frozenForRestricted.Columns.map((c) => c.Name)).not.toContain('Channel');
    expect(JSON.stringify(frozenForRestricted.Rows)).not.toContain('Enterprise');
  });

  it('maintains 100% HMAC backward compatibility for legacy FrozenBlockSnapshots without ViewType/DisplayState fields', () => {
    const legacySnap: FrozenBlockSnapshot = {
      FrozenAt: '2026-01-15T12:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      Columns: [{ Name: 'Name', DisplayName: 'Name' }],
      Rows: [{ Name: 'Alpha' }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
    };
    const hash = ComputeFrozenSnapshotHash(legacySnap, TEST_HMAC_SECRET);
    const signed: FrozenBlockSnapshot = { ...legacySnap, SnapshotContentHash: hash };
    const result = ValidateFrozenBlockSnapshot(signed, TEST_HMAC_SECRET);
    expect(result.Valid).toBe(true);
    expect(result.SnapshotVerified).toBe(true);
  });

  it('P0 #1: binds BOTH ViewID and EntityName in BuildBlockIdentityBinding, rejects unsigned outer EntityName tampering, and fails closed when FLS projection cannot be established', async () => {
    const deniedByUser = {
      [adminUser.ID]: [],
      [restrictedUser.ID]: ['InternalMargin'],
    };
    const { provider } = createMockProvider(deniedByUser);
    const hostArtifactId = '50000000-0000-4000-8000-000000000005';

    const liveSpec: DocumentBlockSpec = {
      BlockID: 'blk-p0-1-view',
      Kind: 'EntityView',
      Mode: 'Live',
      ViewID: viewId,
    };

    const freezeRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
      liveSpec,
      adminUser,
      true,
      provider,
      TEST_HMAC_SECRET,
      hostArtifactId,
    );
    expect(freezeRes.Success).toBe(true);
    const frozenSpec = freezeRes.UpdatedSpec!;
    const snap = frozenSpec.FrozenSnapshot!;

    // 1. Binding authenticates BOTH ViewID and EntityName
    expect(snap.Binding?.SourceTargetID).toBe(`entity-view:${viewId}|orders`);

    // 2. Astra repro: attacker mutates outer spec.EntityName to a bogus/unresolved entity while keeping ViewID & HMAC intact
    const tamperedOuterEntitySpec: DocumentBlockSpec = {
      ...frozenSpec,
      EntityName: 'NonExistentBogusEntity',
    };
    const tamperedValidation = ValidateFrozenBlockSnapshot(
      tamperedOuterEntitySpec.FrozenSnapshot,
      TEST_HMAC_SECRET,
      BuildBlockIdentityBinding(tamperedOuterEntitySpec, hostArtifactId),
    );
    expect(tamperedValidation.Valid).toBe(false);
    expect(tamperedValidation.SnapshotVerified).toBe(false);

    const tamperedExec = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
      tamperedOuterEntitySpec,
      restrictedUser,
      provider,
    );
    expect(tamperedExec.Success).toBe(false);
    expect(tamperedExec.Columns).toEqual([]);
    expect(tamperedExec.Rows).toEqual([]);

    // 3. ProjectFrozenSnapshotForViewer also rejects outer vs signed EntityName conflict (fail closed)
    const conflictProj = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
      tamperedOuterEntitySpec,
      restrictedUser,
      provider,
    );
    expect(conflictProj.Allowed).toBe(false);
    expect(conflictProj.Columns).toEqual([]);
    expect(conflictProj.Rows).toEqual([]);
    expect(conflictProj.ErrorMessage).toMatch(/mismatch/i);

    // 4. Fail closed when entity metadata cannot be resolved from provider
    const emptyProvider = {
      Entities: [],
      EntityByName: () => undefined,
      EntityByID: () => undefined,
    } as unknown as IMetadataProvider;
    const unresolvedProj = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
      frozenSpec,
      restrictedUser,
      emptyProvider,
    );
    expect(unresolvedProj.Allowed).toBe(false);
    expect(unresolvedProj.Columns).toEqual([]);
    expect(unresolvedProj.Rows).toEqual([]);

    // 5. Fail closed when viewerUser is missing
    const noUserProj = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
      frozenSpec,
      null,
      provider,
    );
    expect(noUserProj.Allowed).toBe(false);
    expect(noUserProj.Columns).toEqual([]);
    expect(noUserProj.Rows).toEqual([]);

    // 6. Valid restricted viewer receives FLS-projected rows without InternalMargin
    const validRestrictedProj = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
      frozenSpec,
      restrictedUser,
      provider,
    );
    expect(validRestrictedProj.Allowed).toBe(true);
    expect(validRestrictedProj.Columns.map((c) => c.Name)).not.toContain('InternalMargin');
    for (const row of validRestrictedProj.Rows) {
      expect(Object.prototype.hasOwnProperty.call(row, 'InternalMargin')).toBe(false);
    }
  });

  it('P0 #2: BuildFrozenSnapshotCacheKey shares canonical signed payload and changes whenever ANY HMAC-covered field is mutated', async () => {
    const { provider } = createMockProvider();
    const hostArtifactId = '50000000-0000-4000-8000-000000000005';
    const freezeRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
      {
        BlockID: 'blk-p0-2-cache',
        Kind: 'EntityView',
        Mode: 'Live',
        ViewID: viewId,
      },
      adminUser,
      true,
      provider,
      TEST_HMAC_SECRET,
      hostArtifactId,
    );
    const frozenSpec = freezeRes.UpdatedSpec!;
    const baseSnap = frozenSpec.FrozenSnapshot!;

    const basePayload = BuildFrozenSnapshotCanonicalPayload(baseSnap);
    expect(basePayload).toContain('"ViewTypeName":"Chart"');
    expect(basePayload).toContain('"DisplayState"');

    const baseKey = BuildFrozenSnapshotCacheKey(frozenSpec, hostArtifactId);
    expect(baseKey).toContain('blk-p0-2-cache:sha256:');

    // Changing ViewTypeName from Chart -> Pivot MUST change cache key (Astra's exact P0 #2 repro)
    const pivotSpec: DocumentBlockSpec = {
      ...frozenSpec,
      FrozenSnapshot: { ...baseSnap, ViewTypeName: 'Pivot' },
    };
    expect(BuildFrozenSnapshotCacheKey(pivotSpec, hostArtifactId)).not.toBe(baseKey);

    // Changing DisplayState MUST change cache key
    const alteredDisplaySpec: DocumentBlockSpec = {
      ...frozenSpec,
      FrozenSnapshot: { ...baseSnap, DisplayState: '{"viewTypeConfigs":[]}' },
    };
    expect(BuildFrozenSnapshotCacheKey(alteredDisplaySpec, hostArtifactId)).not.toBe(baseKey);

    // Changing ViewTypeOverride MUST change cache key
    const alteredOverrideSpec: DocumentBlockSpec = {
      ...frozenSpec,
      FrozenSnapshot: { ...baseSnap, ViewTypeOverride: 'Kanban' },
    };
    expect(BuildFrozenSnapshotCacheKey(alteredOverrideSpec, hostArtifactId)).not.toBe(baseKey);

    // Changing hostArtifactId MUST change cache key
    expect(BuildFrozenSnapshotCacheKey(frozenSpec, '60000000-0000-4000-8000-000000000006')).not.toBe(baseKey);
  });

  it('P0-A (PPTX & Sheets): scrubs FLS-denied Salary field from signed Employees frozen snapshot in PPTX XML (table + native chart) and Sheets RefreshLiveTables', async () => {
    const empFields: Partial<EntityFieldInfo>[] = [
      { Name: 'ID', DisplayNameOrName: 'ID', IsPrimaryKey: true, DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.String },
      { Name: 'Name', DisplayNameOrName: 'Name', IsNameField: true, DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.String },
      { Name: 'Salary', DisplayNameOrName: 'Salary', DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.Number },
    ];
    const employeesEntity = {
      ID: 'e0000000-0000-4000-8000-000000000099',
      Name: 'Employees',
      DisplayNameOrName: 'Employees',
      Fields: empFields,
      PrimaryKeys: [empFields[0]],
      FirstPrimaryKey: empFields[0],
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
      GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
      GetDeniedReadFields: (u: UserInfo) =>
        UUIDsEqual(u.ID, restrictedUser.ID) ? new Set(['salary']) : new Set<string>(),
    } as unknown as EntityInfo;

    const empProvider = {
      Entities: [employeesEntity],
      EntityByName: (name: string) => (name.toLowerCase() === 'employees' ? employeesEntity : undefined),
      EntityByID: (id: string) => (UUIDsEqual(id, employeesEntity.ID) ? employeesEntity : undefined),
    } as unknown as IMetadataProvider;

    const columns = [
      { Name: 'Name', DisplayName: 'Name', Type: 'string' },
      { Name: 'Salary', DisplayName: 'Salary', Type: 'number' },
    ];
    const rows = [{ Name: 'Alex', Salary: 821731 }];

    // 1. PPTX Table + Chart export
    const tableBlockBase: DocumentBlockSpec = {
      BlockID: 'blk-emp-table',
      Kind: 'EntityView',
      Mode: 'Frozen',
      Title: 'Employee Directory',
      EntityName: 'Employees',
      DisplayMode: 'table',
    };
    const tableSnapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Employees',
      Columns: columns,
      Rows: rows,
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: BuildBlockIdentityBinding(tableBlockBase),
    };
    const tableBlock: DocumentBlockSpec = {
      ...tableBlockBase,
      FrozenSnapshot: {
        ...tableSnapBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(tableSnapBase, TEST_HMAC_SECRET),
      },
    };

    const chartBlockBase: DocumentBlockSpec = {
      BlockID: 'blk-emp-chart',
      Kind: 'EntityView',
      Mode: 'Frozen',
      Title: 'Compensation Chart',
      EntityName: 'Employees',
      DisplayMode: 'chart',
      ChartType: 'bar',
    };
    const chartSnapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Employees',
      Columns: columns,
      Rows: rows,
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: BuildBlockIdentityBinding(chartBlockBase),
    };
    const chartBlock: DocumentBlockSpec = {
      ...chartBlockBase,
      FrozenSnapshot: {
        ...chartSnapBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(chartSnapBase, TEST_HMAC_SECRET),
      },
    };

    let deck = SlideDeckEngine.Instance.CreateDefaultDeck('Employees FLS Deck', 'deck-emp-fls');
    deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[0].SlideID, {
      RegionID: 'r-emp-table',
      Kind: 'mj-block',
      Label: 'Employees Table',
      MarkdownContent: '',
      BlockSpec: tableBlock,
    }).Deck;
    deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[1].SlideID, {
      RegionID: 'r-emp-chart',
      Kind: 'mj-block',
      Label: 'Employees Chart',
      MarkdownContent: '',
      BlockSpec: chartBlock,
    }).Deck;

    const restrictedPptx = SlideDeckEngine.Instance.ExportDeckToPptxBytes(deck, {
      ContextUser: restrictedUser,
      Provider: empProvider,
    });
    const restrictedEntries = SpreadsheetEngine.Instance.ExtractZipArchive(restrictedPptx);
    const decoder = new TextDecoder();
    const allRestrictedXml = Array.from(restrictedEntries.values())
      .map((b) => decoder.decode(b))
      .join('\n');
    expect(allRestrictedXml).toContain('Alex');
    expect(allRestrictedXml).not.toContain('Salary');
    expect(allRestrictedXml).not.toContain('821731');

    // Fail closed when ContextUser is omitted on entity-backed frozen snapshot
    const anonPptx = SlideDeckEngine.Instance.ExportDeckToPptxBytes(deck, { Provider: empProvider });
    const anonXml = Array.from(SpreadsheetEngine.Instance.ExtractZipArchive(anonPptx).values())
      .map((b) => decoder.decode(b))
      .join('\n');
    expect(anonXml).not.toContain('821731');
    expect(anonXml).not.toContain('Salary');

    // Admin viewer still sees Salary
    const adminPptx = SlideDeckEngine.Instance.ExportDeckToPptxBytes(deck, {
      ContextUser: adminUser,
      Provider: empProvider,
    });
    const adminXml = Array.from(SpreadsheetEngine.Instance.ExtractZipArchive(adminPptx).values())
      .map((b) => decoder.decode(b))
      .join('\n');
    expect(adminXml).toContain('Alex');
    expect(adminXml).toContain('821731');

    // 2. Sheets RefreshLiveTables frozen FLS projection
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Employees FLS Sheet');
    const ws = wb.Worksheets[0];
    const tableSpec = {
      TableID: 'tbl-emp-frozen',
      Title: 'Frozen Employees',
      SourceType: 'EntityView' as const,
      EntityName: 'Employees',
      Mode: 'Frozen' as const,
      AnchorCell: 'A1',
      IncludeHeaders: true,
    };
    const sheetSnapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Employees',
      Columns: columns,
      Rows: rows,
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: BuildLiveTableIdentityBinding(tableSpec),
    };
    ws.LiveTables.push({
      ...tableSpec,
      FrozenSnapshot: {
        ...sheetSnapBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(sheetSnapBase, TEST_HMAC_SECRET),
      },
    });

    const refreshRes = await SpreadsheetEngine.Instance.RefreshLiveTables(wb, restrictedUser, empProvider);
    expect(refreshRes['tbl-emp-frozen']?.Success).toBe(true);
    expect(refreshRes['tbl-emp-frozen']?.Columns.map((c) => c.Name)).toEqual(['Name']);
    expect(refreshRes['tbl-emp-frozen']?.Rows).toEqual([{ Name: 'Alex' }]);
    const cellValues = Object.values(ws.Cells).map((c) => String(c.DisplayValue ?? c.ComputedValue ?? ''));
    expect(cellValues).toContain('Alex');
    expect(cellValues.join(' ')).not.toContain('Salary');
    expect(cellValues.join(' ')).not.toContain('821731');
  });

  it('P1-B: accepts legacy Round-1 ViewID-only normalized UUID binding when ViewID matches and entity is consistent, rejects conflicting outer EntityName, and retains resolved EntityName on ViewID-only presentation freeze', () => {
    const legacySnapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-01-15T12:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Orders',
      ViewID: viewId,
      Columns: [{ Name: 'OrderName', DisplayName: 'Order Name' }],
      Rows: [{ OrderName: 'ORD-Legacy' }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: {
        BlockID: 'blk-legacy-r1',
        Kind: 'EntityView',
        // Legacy Round-1 format: bare normalized ViewID UUID (no `entity-view:` prefix)
        SourceTargetID: viewId.toUpperCase(),
      },
    };
    const legacySignedSnap: FrozenBlockSnapshot = {
      ...legacySnapBase,
      SnapshotContentHash: ComputeFrozenSnapshotHash(legacySnapBase, TEST_HMAC_SECRET),
    };

    // 1. Valid against ViewID-only outer spec
    const viewOnlySpec: DocumentBlockSpec = {
      BlockID: 'blk-legacy-r1',
      Kind: 'EntityView',
      Mode: 'Frozen',
      ViewID: viewId,
      FrozenSnapshot: legacySignedSnap,
    };
    expect(
      ValidateFrozenBlockSnapshot(
        legacySignedSnap,
        TEST_HMAC_SECRET,
        BuildBlockIdentityBinding(viewOnlySpec),
      ),
    ).toEqual({ Valid: true, SnapshotVerified: true });

    // 2. Valid against matching outer EntityName + ViewID
    const matchingEntitySpec: DocumentBlockSpec = {
      ...viewOnlySpec,
      EntityName: 'Orders',
    };
    expect(
      ValidateFrozenBlockSnapshot(
        legacySignedSnap,
        TEST_HMAC_SECRET,
        BuildBlockIdentityBinding(matchingEntitySpec),
      ),
    ).toEqual({ Valid: true, SnapshotVerified: true });

    // 3. Conflicting outer EntityName MUST still be rejected
    const conflictingEntitySpec: DocumentBlockSpec = {
      ...viewOnlySpec,
      EntityName: 'Contacts',
    };
    const conflictValidation = ValidateFrozenBlockSnapshot(
      legacySignedSnap,
      TEST_HMAC_SECRET,
      BuildBlockIdentityBinding(conflictingEntitySpec),
    );
    expect(conflictValidation.Valid).toBe(false);
    expect(conflictValidation.SnapshotVerified).toBe(false);

    // 4. Presentation freeze of ViewID-only live block populates resolved EntityName and retains rows under FLS
    const { provider } = createMockProvider({ [restrictedUser.ID]: ['InternalMargin'] });
    let deck = SlideDeckEngine.Instance.CreateDefaultDeck('ViewID Presentation Deck', 'deck-viewid-pres');
    deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[0].SlideID, {
      RegionID: 'r-viewid-only',
      Kind: 'mj-block',
      Label: 'Orders ViewID Only',
      MarkdownContent: '',
      BlockSpec: {
        BlockID: 'blk-viewid-pres',
        Kind: 'EntityView',
        Mode: 'Live',
        Title: 'Orders View',
        ViewID: viewId,
      },
    }).Deck;

    const liveResults = new Map<string, DocumentBlockExecutionResult>([
      [
        'blk-viewid-pres',
        {
          BlockID: 'blk-viewid-pres',
          Kind: 'EntityView',
          Mode: 'Live',
          Success: true,
          EntityName: 'Orders',
          ViewID: viewId,
          ViewName: 'Q4 Orders',
          Columns: [
            { Name: 'OrderName', DisplayName: 'Order Name', Type: 'string' },
            { Name: 'TotalAmount', DisplayName: 'Total Amount', Type: 'number' },
          ],
          Rows: [{ OrderName: 'ORD-101', TotalAmount: 2500 }],
          TotalRowCount: 1,
        },
      ],
    ]);

    const frozenDeck = SlideDeckEngine.Instance.FreezeDeckLiveBlocksForPresentation(
      deck,
      liveResults,
      restrictedUser,
      { SigningSecret: TEST_HMAC_SECRET },
    );
    const frozenRegion = frozenDeck.Slides[0].Regions.find((r) => r.RegionID === 'r-viewid-only');
    const frozenBlock = frozenRegion ? SlideDeckEngine.Instance.ExtractRegionBlockSpec(frozenRegion) : null;
    expect(frozenBlock?.EntityName).toBe('Orders');
    expect(frozenBlock?.FrozenSnapshot?.EntityName).toBe('Orders');
    expect(frozenBlock?.FrozenSnapshot?.ViewID).toBe(viewId);

    // ProjectFrozenSnapshotForViewer MUST succeed and retain rows (never drop as empty!)
    const proj = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
      frozenBlock!,
      restrictedUser,
      provider,
    );
    expect(proj.Allowed).toBe(true);
    expect(proj.Rows).toEqual([{ OrderName: 'ORD-101', TotalAmount: 2500 }]);
  });

  it('P1-C: canonicalizes JS Date row values to ISO strings before HMAC so verification passes both before and after JSON round-trip', () => {
    const createdDate = new Date('2026-06-15T14:30:00.123Z');
    const snapWithDates: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Orders',
      Columns: [
        { Name: 'OrderName', DisplayName: 'Order Name', Type: 'string' },
        { Name: 'CreatedAt', DisplayName: 'Created At', Type: 'date' },
      ],
      Rows: [
        {
          OrderName: 'ORD-Date-1',
          CreatedAt: createdDate,
          InvalidDate: new Date('not-a-valid-date'),
        },
      ],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
    };

    const hash = ComputeFrozenSnapshotHash(snapWithDates, TEST_HMAC_SECRET);
    const signedBeforeJson: FrozenBlockSnapshot = {
      ...snapWithDates,
      SnapshotContentHash: hash,
    };

    // Passes BEFORE JSON round-trip (while rows contain live Date instances)
    expect(ValidateFrozenBlockSnapshot(signedBeforeJson, TEST_HMAC_SECRET)).toEqual({
      Valid: true,
      SnapshotVerified: true,
    });

    // Passes AFTER JSON round-trip (Date -> ISO string, invalid Date -> null)
    const roundTripped = JSON.parse(JSON.stringify(signedBeforeJson)) as FrozenBlockSnapshot;
    expect(roundTripped.Rows[0]['CreatedAt']).toBe('2026-06-15T14:30:00.123Z');
    expect(roundTripped.Rows[0]['InvalidDate']).toBeNull();
    expect(ValidateFrozenBlockSnapshot(roundTripped, TEST_HMAC_SECRET)).toEqual({
      Valid: true,
      SnapshotVerified: true,
    });

    // Cache keys also stay identical before and after JSON round-trip
    const specBefore: DocumentBlockSpec = {
      BlockID: 'blk-date-hmac',
      Kind: 'EntityView',
      Mode: 'Frozen',
      EntityName: 'Orders',
      FrozenSnapshot: signedBeforeJson,
    };
    const specAfter: DocumentBlockSpec = {
      ...specBefore,
      FrozenSnapshot: roundTripped,
    };
    expect(BuildFrozenSnapshotCacheKey(specAfter, '50000000-0000-4000-8000-000000000005')).toBe(
      BuildFrozenSnapshotCacheKey(specBefore, '50000000-0000-4000-8000-000000000005'),
    );
  });

  it('P0-1 (XLSX _mj_sheets_meta & Direct SlideDeckEngine.RenderPrintHtml FLS): scrubs Salary/821731 from EVERY .xml entry in .xlsx (refreshed AND failed-refresh) and from direct RenderPrintHtml', async () => {
    const empEntity = {
      ID: 'e0000000-0000-4000-8000-000000000066',
      Name: 'Employees',
      DisplayNameOrName: 'Employees',
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
      GetUserPermisions: () => ({ CanRead: true }),
      GetDeniedReadFields: (user: UserInfo) =>
        UUIDsEqual(user.ID, restrictedUser.ID) ? new Set(['salary']) : new Set<string>(),
      Fields: [
        { Name: 'Name', IsPrimaryKey: false, DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.String },
        { Name: 'Salary', IsPrimaryKey: false, DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.Number },
      ] as unknown as EntityFieldInfo[],
    } as unknown as EntityInfo;

    const empProvider = {
      Entities: [empEntity],
      EntityByName: (name: string) => (name.toLowerCase() === 'employees' ? empEntity : undefined),
      EntityByID: (id: string) => (UUIDsEqual(id, empEntity.ID) ? empEntity : undefined),
    } as unknown as IMetadataProvider;

    const columns = [
      { Name: 'Name', DisplayName: 'Name', Type: 'string' },
      { Name: 'Salary', DisplayName: 'Salary', Type: 'number' },
    ];
    const rows = [{ Name: 'Alex', Salary: 821731 }];

    // 1. XLSX archive with signed Employees frozen table
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Employees XLSX FLS');
    const ws = wb.Worksheets[0];
    const tableBase: SpreadsheetLiveTableSpec = {
      TableID: 'tbl-emp-xlsx-fls',
      Title: 'Frozen Employees',
      SourceType: 'EntityView',
      EntityName: 'Employees',
      Mode: 'Frozen',
      AnchorCell: 'A1',
      IncludeHeaders: true,
    };
    const snapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Employees',
      Columns: columns,
      Rows: rows,
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: BuildLiveTableIdentityBinding(tableBase),
    };
    const signedSnap: FrozenBlockSnapshot = {
      ...snapBase,
      SnapshotContentHash: ComputeFrozenSnapshotHash(snapBase, TEST_HMAC_SECRET),
    };
    ws.LiveTables.push({ ...tableBase, FrozenSnapshot: signedSnap });

    const decoder = new TextDecoder();
    const assertNoDeniedInAnyXmlEntry = (xlsxBytes: Uint8Array, expectAlex: boolean): void => {
      const entries = SpreadsheetEngine.Instance.ExtractZipArchive(xlsxBytes);
      const xmlEntries = Array.from(entries.entries()).filter(([name]) => name.toLowerCase().endsWith('.xml'));
      expect(xmlEntries.length).toBeGreaterThanOrEqual(2);
      let combinedXml = '';
      for (const [entryName, data] of xmlEntries) {
        const xml = decoder.decode(data);
        combinedXml += `\n<!-- ${entryName} -->\n${xml}`;
        expect(xml, `Denied field 'Salary' leaked in ${entryName}`).not.toContain('Salary');
        expect(xml, `Denied value '821731' leaked in ${entryName}`).not.toContain('821731');
      }
      if (expectAlex) {
        expect(combinedXml).toContain('Alex');
      }
    };

    // 1a. Refreshed for restricted viewer -> Alex present, Salary & 821731 absent from EVERY .xml entry (sheet1.xml, sheet2.xml _mj_sheets_meta, etc.)
    const refreshRes = await SpreadsheetEngine.Instance.RefreshLiveTables(wb, restrictedUser, empProvider);
    expect(refreshRes['tbl-emp-xlsx-fls']?.Success).toBe(true);
    const refreshedXlsx = SpreadsheetEngine.Instance.ExportToXlsxBytes(wb, true, {
      ContextUser: restrictedUser,
      Provider: empProvider,
    });
    assertNoDeniedInAnyXmlEntry(refreshedXlsx, true);

    // 1b. Missing viewer context on entity-backed frozen table -> fails closed in EVERY .xml entry
    const anonXlsx = SpreadsheetEngine.Instance.ExportToXlsxBytes(wb, true, { Provider: empProvider });
    assertNoDeniedInAnyXmlEntry(anonXlsx, false);

    // 1c. Frozen refresh FAILED without a signing secret (even if ws.Cells previously held admin cells!)
    await SpreadsheetEngine.Instance.RefreshLiveTables(wb, adminUser, empProvider);
    expect(Object.values(ws.Cells).map((c) => String(c.ComputedValue ?? '')).join(' ')).toContain('821731');

    const prevEnvMain = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
    const prevEnvAlt = process.env.MJ_FROZEN_SNAPSHOT_SECRET;
    try {
      DocumentLiveBlockEngine.Instance.SetSigningSecret(null);
      delete process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
      delete process.env.MJ_FROZEN_SNAPSHOT_SECRET;

      const failedRefresh = await SpreadsheetEngine.Instance.RefreshLiveTables(wb, restrictedUser, empProvider);
      expect(failedRefresh['tbl-emp-xlsx-fls']?.Success).toBe(false);

      const failedRefreshXlsx = SpreadsheetEngine.Instance.ExportToXlsxBytes(wb, true, {
        ContextUser: restrictedUser,
        Provider: empProvider,
      });
      assertNoDeniedInAnyXmlEntry(failedRefreshXlsx, false);
    } finally {
      DocumentLiveBlockEngine.Instance.SetSigningSecret(TEST_HMAC_SECRET);
      if (prevEnvMain !== undefined) process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = prevEnvMain;
      if (prevEnvAlt !== undefined) process.env.MJ_FROZEN_SNAPSHOT_SECRET = prevEnvAlt;
    }

    // 2. Direct SlideDeckEngine.RenderPrintHtml FLS enforcement
    const slideBlockBase: DocumentBlockSpec = {
      BlockID: 'blk-emp-print-html',
      Kind: 'EntityView',
      Mode: 'Frozen',
      Title: 'Employees Print HTML',
      EntityName: 'Employees',
      DisplayMode: 'table',
    };
    const slideSnapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Employees',
      Columns: columns,
      Rows: rows,
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: BuildBlockIdentityBinding(slideBlockBase),
    };
    const slideBlock: DocumentBlockSpec = {
      ...slideBlockBase,
      FrozenSnapshot: {
        ...slideSnapBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(slideSnapBase, TEST_HMAC_SECRET),
      },
    };
    let deck = SlideDeckEngine.Instance.CreateDefaultDeck('Employees Direct Print HTML', 'deck-direct-print-fls');
    deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[0].SlideID, {
      RegionID: 'r-emp-print',
      Kind: 'mj-block',
      Label: 'Employees Table',
      MarkdownContent: '',
      BlockSpec: slideBlock,
    }).Deck;

    // 2a. Restricted viewer sees Alex, NEVER Salary / 821731
    const restrictedHtml = SlideDeckEngine.Instance.RenderPrintHtml(deck, {
      ContextUser: restrictedUser,
      Provider: empProvider,
    });
    expect(restrictedHtml).toContain('Alex');
    expect(restrictedHtml).not.toContain('Salary');
    expect(restrictedHtml).not.toContain('821731');

    // 2b. Calling RenderPrintHtml without viewer context on entity-backed snapshot fails closed
    const anonHtml = SlideDeckEngine.Instance.RenderPrintHtml(deck);
    expect(anonHtml).not.toContain('Alex');
    expect(anonHtml).not.toContain('Salary');
    expect(anonHtml).not.toContain('821731');

    // 2c. Admin viewer still sees both Alex and 821731
    const adminHtml = SlideDeckEngine.Instance.RenderPrintHtml(deck, {
      ContextUser: adminUser,
      Provider: empProvider,
    });
    expect(adminHtml).toContain('Alex');
    expect(adminHtml).toContain('821731');
  });

  it('P1-13 (Sheets Frozen Reopen): honors host-bound payload-matched server verification verdict without local HMAC secret, scrubs FLS, and fails closed on mutation', async () => {
    const hostArtifactId = '60000000-0000-4000-8000-000000000006';
    const empEntity = {
      ID: 'e0000000-0000-4000-8000-000000000067',
      Name: 'Employees',
      DisplayNameOrName: 'Employees',
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
      GetUserPermisions: () => ({ CanRead: true }),
      GetDeniedReadFields: (user: UserInfo) =>
        UUIDsEqual(user.ID, restrictedUser.ID) ? new Set(['salary']) : new Set<string>(),
      Fields: [
        { Name: 'Name', IsPrimaryKey: false, DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.String },
        { Name: 'Salary', IsPrimaryKey: false, DefaultInView: true, IsBinaryFieldType: false, TSType: EntityFieldTSType.Number },
      ] as unknown as EntityFieldInfo[],
    } as unknown as EntityInfo;

    const empProvider = {
      Entities: [empEntity],
      EntityByName: (name: string) => (name.toLowerCase() === 'employees' ? empEntity : undefined),
      EntityByID: (id: string) => (UUIDsEqual(id, empEntity.ID) ? empEntity : undefined),
    } as unknown as IMetadataProvider;

    const wbOrig = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Browser Reopen Sheet');
    const tableSpec: SpreadsheetLiveTableSpec = {
      TableID: 'tbl-emp-reopen',
      Title: 'Employees Frozen',
      SourceType: 'EntityView',
      EntityName: 'Employees',
      Mode: 'Frozen',
      AnchorCell: 'A1',
      IncludeHeaders: true,
    };
    const snapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Employees',
      Columns: [
        { Name: 'Name', DisplayName: 'Name', Type: 'string' },
        { Name: 'Salary', DisplayName: 'Salary', Type: 'number' },
      ],
      Rows: [{ Name: 'Alex', Salary: 821731 }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: BuildLiveTableIdentityBinding(tableSpec, hostArtifactId),
    };
    const signedTable: SpreadsheetLiveTableSpec = {
      ...tableSpec,
      FrozenSnapshot: {
        ...snapBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(snapBase, TEST_HMAC_SECRET),
      },
    };
    wbOrig.Worksheets[0].LiveTables.push(signedTable);

    // Serialize and reopen as a browser would
    const serialized = SpreadsheetEngine.Instance.SerializeWorkbook(wbOrig);
    const reopened = SpreadsheetEngine.Instance.ParseWorkbook(serialized);
    const reopenedTable = reopened.Worksheets[0].LiveTables[0];
    const serverVerifiedKey = BuildLiveTableFrozenSnapshotCacheKey(reopenedTable, hostArtifactId);
    expect(serverVerifiedKey).toBeTruthy();

    const prevEnvMain = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
    const prevEnvAlt = process.env.MJ_FROZEN_SNAPSHOT_SECRET;
    try {
      // Simulate browser runtime with NO local HMAC secret
      DocumentLiveBlockEngine.Instance.SetSigningSecret(null);
      delete process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
      delete process.env.MJ_FROZEN_SNAPSHOT_SECRET;

      // 1. With host-bound, payload-matched server verdict -> succeeds, renders Alex (NOT #MJ_ACCESS_DENIED!), scrubs Salary
      const okRes = await SpreadsheetEngine.Instance.RefreshLiveTables(reopened, restrictedUser, empProvider, {
        HostArtifactID: hostArtifactId,
        VerifiedFrozenSnapshotKeys: new Set([serverVerifiedKey]),
      });
      expect(okRes['tbl-emp-reopen']?.Success).toBe(true);
      expect(okRes['tbl-emp-reopen']?.FrozenMetadata?.SnapshotVerified).toBe(true);
      expect(okRes['tbl-emp-reopen']?.Columns.map((c) => c.Name)).toEqual(['Name']);
      expect(okRes['tbl-emp-reopen']?.Rows).toEqual([{ Name: 'Alex' }]);
      const okCellText = Object.values(reopened.Worksheets[0].Cells)
        .map((c) => String(c.DisplayValue ?? c.ComputedValue ?? ''))
        .join(' ');
      expect(okCellText).toContain('Alex');
      expect(okCellText).not.toContain('#MJ_ACCESS_DENIED!');
      expect(okCellText).not.toContain('Salary');
      expect(okCellText).not.toContain('821731');

      // 2. Mutating payload invalidates canonical cache key -> fails closed with #MJ_ACCESS_DENIED!
      reopenedTable.FrozenSnapshot!.Rows[0]['Name'] = 'Tampered';
      const tamperedRes = await SpreadsheetEngine.Instance.RefreshLiveTables(reopened, restrictedUser, empProvider, {
        HostArtifactID: hostArtifactId,
        VerifiedFrozenSnapshotKeys: new Set([serverVerifiedKey]),
      });
      expect(tamperedRes['tbl-emp-reopen']?.Success).toBe(false);
      expect(reopened.Worksheets[0].Cells['A1']?.ComputedValue).toBe('#MJ_ACCESS_DENIED!');
    } finally {
      DocumentLiveBlockEngine.Instance.SetSigningSecret(TEST_HMAC_SECRET);
      if (prevEnvMain !== undefined) process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = prevEnvMain;
      if (prevEnvAlt !== undefined) process.env.MJ_FROZEN_SNAPSHOT_SECRET = prevEnvAlt;
    }
  });
});
