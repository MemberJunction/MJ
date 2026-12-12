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
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '../custom/DocumentLiveBlockEngine';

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

function makeOrderEntityInfo(deniedFieldsByUserId: Record<string, string[]>): EntityInfo {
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
    FieldLevelSecurityApplies: true,
    GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
    GetDeniedReadFields: (u: UserInfo) => new Set((deniedFieldsByUserId[u.ID] ?? []).map((f) => f.trim().toLowerCase())),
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

  function createMockProvider(deniedFieldsByUserId: Record<string, string[]> = {}): {
    provider: IMetadataProvider;
    runViewSpy: ReturnType<typeof vi.fn>;
  } {
    const orderEntity = makeOrderEntityInfo(deniedFieldsByUserId);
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
});
