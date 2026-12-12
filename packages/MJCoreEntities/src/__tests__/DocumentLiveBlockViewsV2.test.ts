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
});
