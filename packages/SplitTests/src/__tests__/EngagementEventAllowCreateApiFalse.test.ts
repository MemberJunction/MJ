import { describe, expect, it, vi } from 'vitest';
import {
  BaseEntity,
  CompositeKey,
  EntityInfo,
  EntitySaveOptions,
  ProviderType,
  RunInEntityTransaction,
  UserInfo,
  WellKnownUserSource,
  type IMetadataProvider,
  type IRunViewProvider,
} from '@memberjunction/core';
import { SplitTestEngine } from '../SplitTestEngine.js';
import {
  CreateInMemorySplitTestProvider,
  CreateTestContextUser,
  type InMemorySplitTestProvider,
} from './testProviderHelper.js';

type SqlParam = string | number | boolean | Date | null;

interface RecordedSqlCall {
  SQL: string;
  Params: SqlParam[];
  ContextUser?: UserInfo;
}

interface RecordedSaveCall {
  EntityName: string;
  Options?: EntitySaveOptions;
  ID?: string;
  VisitorID?: string | null;
  Properties?: string | null;
}

interface AdvisoryLockProvider extends InMemorySplitTestProvider {
  PlatformKey?: string;
  ExecuteSQL(
    sql: string,
    params?: SqlParam[],
    opts?: { isMutation?: boolean },
    contextUser?: UserInfo,
  ): Promise<Array<Record<string, SqlParam | undefined>>>;
  BuildParameterPlaceholder(index: number): string;
}

interface MockEntityWithSave {
  ID?: string;
  VisitorID?: string | null;
  Properties?: string | null;
  EntityInfo?: EntityInfo;
  LatestResult?: { CompleteMessage: string };
  NewRecord?: () => void;
  Save?: (options?: EntitySaveOptions) => Promise<boolean>;
}

function roleIdFor(roleName: string): string {
  return `role-${roleName.trim().toLowerCase()}`;
}

function createUserWithRoles(roles: string[]): UserInfo {
  const base = CreateTestContextUser();
  return new UserInfo(undefined, {
    ID: base.ID,
    Name: base.Name,
    Email: base.Email,
    FirstName: base.FirstName,
    LastName: base.LastName,
    IsActive: true,
    UserRoles: roles.map((roleName, idx) => ({
      ID: `role-link-${idx}`,
      UserID: base.ID,
      RoleID: roleIdFor(roleName),
      Role: roleName,
    })),
  });
}

function attachEngagementApiPolicy(
  provider: InMemorySplitTestProvider,
  dialect: 'postgresql' | 'sqlserver',
  options: {
    providerType?: ProviderType;
    canCreateRoles: string[];
    canReadRoles?: string[];
    canUpdateRoles?: string[];
    denyCreateRoles?: string[];
    includeAdvisoryLockSql?: boolean;
    failEngagementSaveWith?: string;
    onEngagementSave?: (entity: MockEntityWithSave, saveOpts?: EntitySaveOptions) => Promise<void> | void;
    onAdvisoryLockSql?: (sql: string, params: SqlParam[]) => Promise<void> | void;
  },
): {
  AdvisoryLockSQL: RecordedSqlCall[];
  EngagementSaves: RecordedSaveCall[];
  AssignmentSaves: RecordedSaveCall[];
  EntityInfo: EntityInfo;
} {
  const advisoryLockSQL: RecordedSqlCall[] = [];
  const engagementSaves: RecordedSaveCall[] = [];
  const assignmentSaves: RecordedSaveCall[] = [];

  if (options.providerType !== undefined) {
    provider.ProviderType = options.providerType;
  }

  const allAllowRoleNames = Array.from(
    new Set([
      ...options.canCreateRoles,
      ...(options.canReadRoles ?? options.canCreateRoles),
      ...(options.canUpdateRoles ?? options.canCreateRoles),
    ]),
  );
  const canCreateSet = new Set(options.canCreateRoles);
  const canReadSet = new Set(options.canReadRoles ?? options.canCreateRoles);
  const canUpdateSet = new Set(options.canUpdateRoles ?? options.canCreateRoles);
  const allowPerms = allAllowRoleNames.map((role, i) => ({
    ID: `perm-allow-${i}`,
    EntityID: '41075ba5-738e-4d08-b910-cbdf6f97ce2a',
    RoleID: roleIdFor(role),
    RoleName: role,
    Type: 'Allow',
    CanRead: canReadSet.has(role),
    CanCreate: canCreateSet.has(role),
    CanUpdate: canUpdateSet.has(role),
    CanDelete: canUpdateSet.has(role),
  }));
  const denyPerms = (options.denyCreateRoles ?? []).map((role, i) => ({
    ID: `perm-deny-${i}`,
    EntityID: '41075ba5-738e-4d08-b910-cbdf6f97ce2a',
    RoleID: roleIdFor(role),
    RoleName: role,
    Type: 'Deny',
    CanRead: false,
    CanCreate: true,
    CanUpdate: false,
    CanDelete: false,
  }));
  const engagementEntityInfo = new EntityInfo({
    ID: '41075ba5-738e-4d08-b910-cbdf6f97ce2a',
    Name: 'MJ: Engagement Events',
    SchemaName: '__mj',
    BaseTable: 'EngagementEvent',
    BaseView: 'vwEngagementEvents',
    IncludeInAPI: true,
    AllowCreateAPI: false,
    AllowUpdateAPI: false,
    AllowDeleteAPI: false,
    EntityFields: [
      { ID: 'ef-1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
      { ID: 'ef-2', Name: 'EventType', Type: 'nvarchar', IsPrimaryKey: false, AllowsNull: false },
      { ID: 'ef-3', Name: 'Channel', Type: 'nvarchar', IsPrimaryKey: false, AllowsNull: false },
      { ID: 'ef-4', Name: 'OccurredAt', Type: 'datetimeoffset', IsPrimaryKey: false, AllowsNull: false },
    ],
    EntityPermissions: [...allowPerms, ...denyPerms],
  });

  const existingEngIdx = provider.Entities.findIndex((e) => e.Name === 'MJ: Engagement Events');
  if (existingEngIdx >= 0) {
    provider.Entities[existingEngIdx] = engagementEntityInfo;
  } else {
    provider.Entities.push(engagementEntityInfo);
  }

  const origGetEntityObject: IMetadataProvider['GetEntityObject'] = provider.GetEntityObject.bind(provider);
  async function wrappedGetEntityObject<T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T>;
  async function wrappedGetEntityObject<T extends BaseEntity>(
    entityName: string,
    loadKey: CompositeKey,
    contextUser?: UserInfo,
  ): Promise<T>;
  async function wrappedGetEntityObject<T extends BaseEntity>(
    entityName: string,
    loadKeyOrUser?: CompositeKey | UserInfo,
    contextUser?: UserInfo,
  ): Promise<T> {
    const activeUser = loadKeyOrUser instanceof CompositeKey ? contextUser : loadKeyOrUser;
    const obj =
      loadKeyOrUser instanceof CompositeKey
        ? await origGetEntityObject<T>(entityName, loadKeyOrUser, contextUser)
        : await origGetEntityObject<T>(entityName, loadKeyOrUser);
    const target = obj as MockEntityWithSave;
    const origSave = target.Save?.bind(target);
    if (entityName === 'MJ: Split Test Assignments' && origSave) {
      target.Save = async (saveOpts?: EntitySaveOptions): Promise<boolean> => {
        assignmentSaves.push({ EntityName: entityName, Options: saveOpts, ID: target.ID });
        return origSave(saveOpts);
      };
    }
    if (entityName === 'MJ: Engagement Events' && origSave) {
      target.EntityInfo = engagementEntityInfo;
      const origNewRecord = target.NewRecord?.bind(target);
      target.NewRecord = () => {
        origNewRecord?.();
        target.EntityInfo = engagementEntityInfo;
      };
      target.Save = async (saveOpts?: EntitySaveOptions): Promise<boolean> => {
        const isUpdate = Boolean(target.ID && provider.GetTableRows('MJ: Engagement Events').some((r) => r['ID'] === target.ID));
        const isDb = provider.ProviderType === ProviderType.Database;
        if (!isUpdate && !engagementEntityInfo.AllowCreateAPI && !(saveOpts?.AllowServerInternalCreate && isDb)) {
          target.LatestResult = { CompleteMessage: 'Create API is disabled for MJ: Engagement Events' };
          return false;
        }
        if (isUpdate && !engagementEntityInfo.AllowUpdateAPI && !(saveOpts?.AllowServerInternalUpdate && isDb)) {
          target.LatestResult = { CompleteMessage: 'Update API is disabled for MJ: Engagement Events' };
          return false;
        }
        if (activeUser) {
          const perms = engagementEntityInfo.GetUserRolePermissions(activeUser);
          if (!isUpdate && !perms.CanCreate) {
            target.LatestResult = { CompleteMessage: `User does not have CanCreate permission on MJ: Engagement Events` };
            return false;
          }
          if (isUpdate && !perms.CanUpdate) {
            target.LatestResult = { CompleteMessage: `User does not have CanUpdate permission on MJ: Engagement Events` };
            return false;
          }
        }
        if (options.failEngagementSaveWith && !isUpdate) {
          target.LatestResult = { CompleteMessage: options.failEngagementSaveWith };
          return false;
        }
        if (options.onEngagementSave) {
          await options.onEngagementSave(target, saveOpts);
        }
        const ok = await origSave(saveOpts);
        if (ok) {
          engagementSaves.push({
            EntityName: entityName,
            Options: saveOpts,
            ID: target.ID,
            VisitorID: target.VisitorID ?? null,
            Properties: target.Properties ?? null,
          });
        }
        return ok;
      };
    }
    return obj;
  }
  provider.GetEntityObject = wrappedGetEntityObject;

  if (options.includeAdvisoryLockSql !== false) {
    const augmented: Partial<AdvisoryLockProvider> & InMemorySplitTestProvider = provider;
    augmented.PlatformKey = dialect;
    augmented.BuildParameterPlaceholder = (index: number) =>
      dialect === 'postgresql' ? `$${index + 1}` : `@p${index}`;
    augmented.ExecuteSQL = async (
      sql: string,
      params: SqlParam[] = [],
      _opts?: { isMutation?: boolean },
      contextUser?: UserInfo,
    ) => {
      advisoryLockSQL.push({ SQL: sql, Params: params, ContextUser: contextUser });
      if (options.onAdvisoryLockSql) {
        await options.onAdvisoryLockSql(sql, params);
      }
      return sql.includes('sp_getapplock') ? [{ LockResult: 0 }] : [];
    };
  }

  return {
    AdvisoryLockSQL: advisoryLockSQL,
    EngagementSaves: engagementSaves,
    AssignmentSaves: assignmentSaves,
    EntityInfo: engagementEntityInfo,
  };
}

async function createRunningSplitTestAndAssignment(
  provider: InMemorySplitTestProvider,
  visitorId: string | null = null,
): Promise<{ SplitTestID: string; AssignmentID: string; VariantID: string }> {
  const splitTestId = '30000000-0000-4000-8000-000000000001';
  const variantId = '30000000-0000-4000-8000-000000000002';
  const assignmentId = '30000000-0000-4000-8000-000000000003';
  provider.InsertRow('MJ: Split Tests', {
    ID: splitTestId,
    Name: 'Exposure AllowCreateAPI Test',
    Slug: 'exposure-allow-create-api-test',
    Status: 'Running',
    TargetKind: 'Web',
    AllocationMode: 'Percentage',
    PartitionStrategy: 'Random',
    HoldoutPct: 0,
    HashSalt: 'test-salt',
  });
  provider.InsertRow('MJ: Split Test Variants', {
    ID: variantId,
    SplitTestID: splitTestId,
    VariantKey: 'treatment',
    Name: 'Treatment',
    IsControl: false,
    IsHoldout: false,
    TrafficWeight: 100,
    Sequence: 1,
  });
  provider.InsertRow('MJ: Split Test Assignments', {
    ID: assignmentId,
    SplitTestID: splitTestId,
    SplitTestVariantID: variantId,
    SubjectKey: visitorId
      ? `v:${visitorId}`
      : 'p:user-ent:11111111-1111-4111-8111-111111111111',
    EntityID: visitorId ? null : '10000000-0000-0000-0000-000000000014',
    RecordID: visitorId ? null : '11111111-1111-4111-8111-111111111111',
    VisitorID: visitorId,
    AssignedAt: new Date(),
    FirstExposedAt: null,
    LastExposedAt: null,
    ExposureCount: 0,
  });
  return { SplitTestID: splitTestId, AssignmentID: assignmentId, VariantID: variantId };
}

describe('PG-BUG-06 & Astra Round 3 H2-H7/M1-M3: SplitTestEngine exposure persistence via BaseEntity.Save + advisory locks', () => {
  it('persists exposure through BaseEntity.Save(AllowServerInternalCreate) and pg_advisory_xact_lock with ZERO raw table DML on PostgreSQL (H2/H3/H4/M3)', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const user = createUserWithRoles(['Developer']);
    const { AdvisoryLockSQL, EngagementSaves, AssignmentSaves } = attachEngagementApiPolicy(provider, 'postgresql', {
      canCreateRoles: ['Developer', 'Integration'],
    });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider);
    const preciseNow = new Date('2026-12-28T16:12:34.456Z');

    const result = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID, Channel: 'Web', Properties: { source: 'pg-test' } },
      { Provider: provider, ContextUser: user, Now: preciseNow },
    );

    expect(result.Recorded).toBe(true);
    expect(result.ExposureCount).toBe(1);
    expect(result.FirstExposedAt?.toISOString()).toBe(preciseNow.toISOString());
    // Assignment persisted through BaseEntity.Save() (preserving Update RLS, FLS, RecordChanges, spUpdateSplitTestAssignment)
    expect(AssignmentSaves).toHaveLength(1);
    // EngagementEvent persisted through BaseEntity.Save({ AllowServerInternalCreate: true }) (invoking spCreateEngagementEvent)
    expect(EngagementSaves).toHaveLength(1);
    expect(EngagementSaves[0].Options?.AllowServerInternalCreate).toBe(true);
    // SQL executed is ONLY bounded SET LOCAL lock_timeout + public-granted transaction advisory lock — zero raw table DML!
    expect(AdvisoryLockSQL).toHaveLength(2);
    expect(AdvisoryLockSQL[0].SQL).toBe("SET LOCAL lock_timeout = '30000ms'");
    expect(AdvisoryLockSQL[1].SQL).toBe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))');
    expect(AdvisoryLockSQL.every((c) => !/\b(INSERT|UPDATE|DELETE)\b/i.test(c.SQL))).toBe(true);
  });

  it('uses sp_getapplock with @LockOwner=Transaction and ZERO raw table DML on SQL Server (H4)', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const user = createUserWithRoles(['Developer']);
    const { AdvisoryLockSQL, EngagementSaves, AssignmentSaves } = attachEngagementApiPolicy(provider, 'sqlserver', {
      canCreateRoles: ['Developer', 'Integration'],
    });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider);

    const result = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID, Channel: 'Web' },
      { Provider: provider, ContextUser: user },
    );

    expect(result.Recorded).toBe(true);
    expect(AssignmentSaves).toHaveLength(1);
    expect(EngagementSaves).toHaveLength(1);
    expect(AdvisoryLockSQL).toHaveLength(1);
    expect(AdvisoryLockSQL[0].SQL).toContain('sp_getapplock');
    expect(AdvisoryLockSQL[0].SQL).toContain("@LockOwner = 'Transaction'");
    expect(AdvisoryLockSQL[0].SQL).toContain('SELECT @rc AS LockResult;');
    expect(AdvisoryLockSQL[0].SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });

  it('fails closed on Network providers, missing ContextUser, UI-only users, Deny-wins roles, and rolls back ExposureCount on save failure', async () => {
    // Network provider rejected
    const netProvider = CreateInMemorySplitTestProvider();
    const devUser = createUserWithRoles(['Developer']);
    attachEngagementApiPolicy(netProvider, 'postgresql', {
      providerType: ProviderType.Network,
      canCreateRoles: ['Developer'],
    });
    const { AssignmentID: netAssignId } = await createRunningSplitTestAndAssignment(netProvider);
    await expect(
      SplitTestEngine.Instance.RecordExposure({ AssignmentID: netAssignId }, { Provider: netProvider, ContextUser: devUser }),
    ).rejects.toThrow(/database provider/i);

    // Missing ContextUser rejected
    const noUserProvider = CreateInMemorySplitTestProvider();
    attachEngagementApiPolicy(noUserProvider, 'postgresql', { canCreateRoles: ['Developer'] });
    const { AssignmentID: noUserAssignId } = await createRunningSplitTestAndAssignment(noUserProvider);
    await expect(
      SplitTestEngine.Instance.RecordExposure(
        { AssignmentID: noUserAssignId },
        // @ts-expect-error Intentional negative test verifying runtime rejection when ContextUser is omitted.
        { Provider: noUserProvider },
      ),
    ).rejects.toThrow(/ContextUser is required/i);

    // UI-only user denied + ExposureCount rolled back to 0
    const uiProvider = CreateInMemorySplitTestProvider();
    const uiUser = createUserWithRoles(['UI']);
    attachEngagementApiPolicy(uiProvider, 'postgresql', { canCreateRoles: ['Developer'] });
    const { AssignmentID: uiAssignId } = await createRunningSplitTestAndAssignment(uiProvider);
    await expect(
      SplitTestEngine.Instance.RecordExposure({ AssignmentID: uiAssignId }, { Provider: uiProvider, ContextUser: uiUser }),
    ).rejects.toThrow(/CanCreate/i);
    expect(uiProvider.GetTableRows('MJ: Split Test Assignments')[0]['ExposureCount']).toBe(0);

    // Deny-wins role denied + ExposureCount rolled back
    const denyProvider = CreateInMemorySplitTestProvider();
    const deniedUser = createUserWithRoles(['Developer', 'BlockedRole']);
    attachEngagementApiPolicy(denyProvider, 'postgresql', {
      canCreateRoles: ['Developer'],
      denyCreateRoles: ['BlockedRole'],
    });
    const { AssignmentID: denyAssignId } = await createRunningSplitTestAndAssignment(denyProvider);
    await expect(
      SplitTestEngine.Instance.RecordExposure({ AssignmentID: denyAssignId }, { Provider: denyProvider, ContextUser: deniedUser }),
    ).rejects.toThrow(/CanCreate/i);
    expect(denyProvider.GetTableRows('MJ: Split Test Assignments')[0]['ExposureCount']).toBe(0);
  });

  it('requires ALL six visitor eligibility columns and rejects malformed Configuration JSON (Astra Round 3 H5)', async () => {
    const provider = CreateInMemorySplitTestProvider({ StrictVisitors: true });
    const user = createUserWithRoles(['Developer']);
    const visitorID = '42000000-0000-4000-8000-000000000002';
    const { EngagementSaves } = attachEngagementApiPolicy(provider, 'postgresql', {
      canCreateRoles: ['Developer'],
    });

    // Incomplete projection missing MergedIntoVisitorID, JurisdictionID, Configuration -> MUST fail closed!
    provider.InsertRow('MJ: Visitors', {
      ID: visitorID,
      IsErased: false,
      TrackingConsentState: 'Granted',
    });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider, visitorID);

    await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID },
      { Provider: provider, ContextUser: user },
    );
    expect(EngagementSaves).toHaveLength(0);

    // Malformed Configuration JSON -> MUST fail closed!
    const badCfgVisitor = '42000000-0000-4000-8000-000000000003';
    provider.InsertRow('MJ: Visitors', {
      ID: badCfgVisitor,
      IsErased: false,
      TrackingConsentState: 'Granted',
      MergedIntoVisitorID: null,
      JurisdictionID: null,
      Configuration: '{not valid json',
    });
    const badAssign = provider.InsertRow('MJ: Split Test Assignments', {
      ID: '30000000-0000-4000-8000-000000000099',
      SplitTestID: '30000000-0000-4000-8000-000000000001',
      SplitTestVariantID: '30000000-0000-4000-8000-000000000002',
      SubjectKey: `v:${badCfgVisitor}`,
      VisitorID: badCfgVisitor,
      AssignedAt: new Date(),
      ExposureCount: 0,
    });
    await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: String(badAssign['ID']) },
      { Provider: provider, ContextUser: user },
    );
    expect(EngagementSaves).toHaveLength(0);
  });

  it('scrubs newly inserted exposure event post-commit when visitor erasure races the insert (Astra Round 3 H6)', async () => {
    const provider = CreateInMemorySplitTestProvider({ StrictVisitors: true });
    const user = createUserWithRoles(['Developer']);
    const visitorID = '42000000-0000-4000-8000-000000000009';
    provider.InsertRow('MJ: Visitors', {
      ID: visitorID,
      IsErased: false,
      TrackingConsentState: 'Granted',
      MergedIntoVisitorID: null,
      JurisdictionID: null,
      Configuration: null,
    });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider, visitorID);

    let erasedDuringInsert = false;
    const { EngagementSaves } = attachEngagementApiPolicy(provider, 'postgresql', {
      canCreateRoles: ['Developer'],
      onEngagementSave: () => {
        // Simulate ForgetVisitor committing right while the exposure INSERT is in flight!
        if (!erasedDuringInsert) {
          erasedDuringInsert = true;
          const v = provider.GetTableRows('MJ: Visitors').find((r) => r['ID'] === visitorID);
          if (v) v['IsErased'] = true;
        }
      },
    });

    await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID, Properties: { pii: 'must-be-scrubbed' } },
      { Provider: provider, ContextUser: user },
    );

    // 1 create + 1 post-commit scrub update (AllowServerInternalUpdate: true)
    expect(EngagementSaves).toHaveLength(2);
    expect(EngagementSaves[0].Options?.AllowServerInternalCreate).toBe(true);
    expect(EngagementSaves[1].Options?.AllowServerInternalUpdate).toBe(true);
    const stored = provider.GetTableRows('MJ: Engagement Events')[0];
    expect(stored['VisitorID']).toBeNull();
    expect(stored['Properties']).toBeNull();
  });

  it('maintains chronological FirstExposedAt/LastExposedAt bounds and isolates unrelated requests from foreign transactions (Astra Round 3 M2/H7)', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const user = createUserWithRoles(['Developer']);
    attachEngagementApiPolicy(provider, 'postgresql', { canCreateRoles: ['Developer'] });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider);

    // M2: Record 10:00:02 first, then 10:00:01 -> FirstExposedAt MUST be 10:00:01, LastExposedAt MUST be 10:00:02!
    const t2 = new Date('2026-12-28T10:00:02.000Z');
    const t1 = new Date('2026-12-28T10:00:01.000Z');
    const first = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID },
      { Provider: provider, ContextUser: user, Now: t2 },
    );
    expect(first.FirstExposedAt?.toISOString()).toBe(t2.toISOString());
    expect(first.LastExposedAt?.toISOString()).toBe(t2.toISOString());

    const second = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID },
      { Provider: provider, ContextUser: user, Now: t1 },
    );
    expect(second.ExposureCount).toBe(2);
    expect(second.FirstExposedAt?.toISOString()).toBe(t1.toISOString());
    expect(second.LastExposedAt?.toISOString()).toBe(t2.toISOString());

    // H7 / Astra Round 4 H1: When shared provider has foreign tx (TransactionDepth=1, IsCallerInTransaction=false),
    // SplitTestEngine mints an independent child and releases THAT child (0-arg) — NEVER calling ReleaseIndependentInstance on the parent!
    let mintedCount = 0;
    let releasedCount = 0;
    let childReleases = 0;
    let childDetaches = 0;
    let parentTxDepth = 1;
    const isolatedProvider = CreateInMemorySplitTestProvider();
    attachEngagementApiPolicy(isolatedProvider, 'postgresql', { canCreateRoles: ['Developer'] });
    const { AssignmentID: isoAssignId } = await createRunningSplitTestAndAssignment(isolatedProvider);
    Object.assign(isolatedProvider, {
      ReleaseIndependentInstance: async (): Promise<void> => {
        childReleases += 1;
      },
      DetachInvalidationListeners: (): void => {
        childDetaches += 1;
      },
    });

    const foreignTxShared = Object.create(provider) as InMemorySplitTestProvider;
    Object.defineProperties(foreignTxShared, {
      TransactionDepth: { get: () => parentTxDepth, configurable: true },
      IsCallerInTransaction: { get: () => false, configurable: true },
      CreateIndependentInstance: {
        value: async (): Promise<IMetadataProvider> => {
          mintedCount += 1;
          return isolatedProvider;
        },
        configurable: true,
      },
      ReleaseIndependentInstance: {
        value: async (): Promise<void> => {
          releasedCount += 1;
          // Real DatabaseProviderBase.ReleaseIndependentInstance rolls back all transactions on `this`!
          parentTxDepth = 0;
        },
        configurable: true,
      },
    });
    // Seed assignment on shared for initial resolve, and on isolated for transactional write
    provider.InsertRow('MJ: Split Test Assignments', {
      ...isolatedProvider.GetTableRows('MJ: Split Test Assignments')[0],
    });
    // Copy test & variant IDs match already
    const resIso = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID: isoAssignId },
      { Provider: foreignTxShared, ContextUser: user },
    );
    expect(resIso.Recorded).toBe(true);
    expect(mintedCount).toBe(1);
    expect([releasedCount, childReleases]).toEqual([0, 1]);
    expect(foreignTxShared.TransactionDepth).toBe(1);
    expect(childDetaches).toBe(1);

    // Meanwhile an outer caller-owned transaction STILL rolls back cleanly on the same provider
    await expect(
      RunInEntityTransaction(provider, async () => {
        await SplitTestEngine.Instance.RecordExposure(
          { AssignmentID },
          { Provider: provider, ContextUser: user },
        );
        throw new Error('caller rollback');
      }),
    ).rejects.toThrow('caller rollback');
    expect(provider.GetTableRows('MJ: Split Test Assignments').find((r) => r['ID'] === AssignmentID)?.['ExposureCount']).toBe(2);
  });

  it('acquires sorted advisory locks for both principal and visitor assignments during PromoteAssignments merge (Astra Round 3 M1)', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const user = createUserWithRoles(['Developer']);
    const { AdvisoryLockSQL } = attachEngagementApiPolicy(provider, 'postgresql', {
      canCreateRoles: ['Developer'],
    });
    const splitTestId = '30000000-0000-4000-8000-000000000001';
    const variantId = '30000000-0000-4000-8000-000000000002';
    const visitorId = '42000000-0000-4000-8000-000000000055';
    const principalRecordId = '52000000-0000-4000-8000-000000000055';
    const userEntityId = '10000000-0000-0000-0000-000000000014';

    provider.InsertRow('MJ: Split Tests', {
      ID: splitTestId,
      Name: 'Promote Lock Test',
      Slug: 'promote-lock-test',
      Status: 'Running',
      TargetKind: 'Web',
      AllocationMode: 'Percentage',
      PartitionStrategy: 'Random',
      HoldoutPct: 0,
      HashSalt: 'test-salt',
    });
    provider.InsertRow('MJ: Split Test Variants', {
      ID: variantId,
      SplitTestID: splitTestId,
      VariantKey: 'control',
      Name: 'Control',
      IsControl: true,
      IsHoldout: false,
      TrafficWeight: 100,
      Sequence: 1,
    });
    const principalAssignId = 'ffffffff-0000-4000-8000-000000000002';
    const visitorAssignId = 'aaaaaaaa-0000-4000-8000-000000000001';
    provider.InsertRow('MJ: Split Test Assignments', {
      ID: principalAssignId,
      SplitTestID: splitTestId,
      SplitTestVariantID: variantId,
      SubjectKind: 'Principal',
      SubjectKey: `p:${userEntityId}:${principalRecordId}`,
      EntityID: userEntityId,
      RecordID: principalRecordId,
      VisitorID: null,
      PromotedFromVisitorID: null,
      AssignedAt: new Date(),
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      ID: visitorAssignId,
      SplitTestID: splitTestId,
      SplitTestVariantID: variantId,
      SubjectKind: 'Visitor',
      SubjectKey: `v:${visitorId}`,
      EntityID: null,
      RecordID: null,
      VisitorID: visitorId,
      PromotedFromVisitorID: null,
      AssignedAt: new Date(),
      ExposureCount: 3,
    });

    await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: visitorId,
        PrincipalEntityID: userEntityId,
        PrincipalRecordID: principalRecordId,
      },
      { Provider: provider, ContextUser: user },
    );

    // Must bound PostgreSQL lock_timeout once, then lock BOTH assignments in ascending canonical UUID order (aaaaaaaa... BEFORE ffffffff...)!
    expect(AdvisoryLockSQL).toHaveLength(3);
    expect(AdvisoryLockSQL[0].SQL).toBe("SET LOCAL lock_timeout = '30000ms'");
    expect(AdvisoryLockSQL[1].Params[0]).toBe(`mj:splittest:assignment:${visitorAssignId}`);
    expect(AdvisoryLockSQL[2].Params[0]).toBe(`mj:splittest:assignment:${principalAssignId}`);
  });

  it('scrubs persisted exposure PII even when Load() returns false during erasure race (Astra Round 4 H2 repro)', async () => {
    const provider = CreateInMemorySplitTestProvider({ StrictVisitors: true });
    const user = createUserWithRoles(['Developer']);
    const visitorID = '42000000-0000-4000-8000-000000000019';
    provider.InsertRow('MJ: Visitors', {
      ID: visitorID,
      IsErased: false,
      TrackingConsentState: 'Granted',
      MergedIntoVisitorID: null,
      JurisdictionID: null,
      Configuration: null,
    });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider, visitorID);

    let erasedDuringInsert = false;
    const { EngagementSaves } = attachEngagementApiPolicy(provider, 'postgresql', {
      canCreateRoles: ['Developer'],
      onEngagementSave: () => {
        if (!erasedDuringInsert) {
          erasedDuringInsert = true;
          const v = provider.GetTableRows('MJ: Visitors').find((r) => r['ID'] === visitorID);
          if (v) v['IsErased'] = true;
          // Exact Astra Round 4 H2 repro: every post-insert Load() returns false (unreadable under caller RLS/perms)
          const get = provider.GetEntityObject.bind(provider);
          Object.assign(provider, {
            GetEntityObject: async <T extends BaseEntity>(name: string, u?: UserInfo): Promise<T> => {
              const row = await get<T>(name, u);
              if (name === 'MJ: Engagement Events') {
                Object.assign(row, { Load: async () => false });
              }
              return row;
            },
          });
        }
      },
    });

    await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID, Properties: { pii: 'must-be-scrubbed-even-if-load-false' } },
      { Provider: provider, ContextUser: user },
    );

    const stored = provider.GetTableRows('MJ: Engagement Events')[0];
    expect(stored['VisitorID']).toBeNull();
    expect(stored['Properties']).toBeNull();
    expect(stored['EventType']).toBe('Split Test Expose');
    expect(EngagementSaves).toHaveLength(2);
    expect(EngagementSaves[1].Options?.AllowServerInternalUpdate).toBe(true);
    expect(EngagementSaves[1].Options?.ConcurrencyCheck).toBe('off');
  });

  it('escalates privacy scrub to server system user when caller has CanCreate-only, and throws when scrub fails (Astra Round 4 H2)', async () => {
    // Part 1: Caller has CanCreate only (no CanRead/CanUpdate), but WellKnownUserSource provides a server system user
    const provider = CreateInMemorySplitTestProvider({ StrictVisitors: true });
    const createOnlyUser = createUserWithRoles(['IngestOnly']);
    const systemUser = createUserWithRoles(['SystemScrub']);
    const visitorID = '42000000-0000-4000-8000-000000000021';
    provider.InsertRow('MJ: Visitors', {
      ID: visitorID,
      IsErased: false,
      TrackingConsentState: 'Granted',
      MergedIntoVisitorID: null,
      JurisdictionID: null,
      Configuration: null,
    });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider, visitorID);

    let erased = false;
    attachEngagementApiPolicy(provider, 'postgresql', {
      canCreateRoles: ['IngestOnly', 'SystemScrub'],
      canReadRoles: ['SystemScrub'],
      canUpdateRoles: ['SystemScrub'],
      onEngagementSave: () => {
        if (!erased) {
          erased = true;
          const v = provider.GetTableRows('MJ: Visitors').find((r) => r['ID'] === visitorID);
          if (v) v['IsErased'] = true;
        }
      },
    });

    const sysUserSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
    try {
      await SplitTestEngine.Instance.RecordExposure(
        { AssignmentID, Properties: { secret: 'scrub-via-system-user' } },
        { Provider: provider, ContextUser: createOnlyUser },
      );
    } finally {
      sysUserSpy.mockRestore();
    }

    const stored = provider.GetTableRows('MJ: Engagement Events')[0];
    expect(stored['VisitorID']).toBeNull();
    expect(stored['Properties']).toBeNull();

    // Part 2: When NO system user is available AND caller lacks CanUpdate, scrub MUST fail loudly (never silently retain PII)
    const providerNoSys = CreateInMemorySplitTestProvider({ StrictVisitors: true });
    providerNoSys.CurrentUser = createOnlyUser;
    const visitorID2 = '42000000-0000-4000-8000-000000000022';
    providerNoSys.InsertRow('MJ: Visitors', {
      ID: visitorID2,
      IsErased: false,
      TrackingConsentState: 'Granted',
      MergedIntoVisitorID: null,
      JurisdictionID: null,
      Configuration: null,
    });
    const { AssignmentID: assignId2 } = await createRunningSplitTestAndAssignment(providerNoSys, visitorID2);
    let erased2 = false;
    attachEngagementApiPolicy(providerNoSys, 'postgresql', {
      canCreateRoles: ['IngestOnly'],
      canReadRoles: [],
      canUpdateRoles: [],
      onEngagementSave: () => {
        if (!erased2) {
          erased2 = true;
          const v = providerNoSys.GetTableRows('MJ: Visitors').find((r) => r['ID'] === visitorID2);
          if (v) v['IsErased'] = true;
        }
      },
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(
        SplitTestEngine.Instance.RecordExposure(
          { AssignmentID: assignId2, Properties: { secret: 'cannot-scrub' } },
          { Provider: providerNoSys, ContextUser: createOnlyUser },
        ),
      ).rejects.toThrow(/CanUpdate|privacy scrub/i);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('acquires transaction-scoped visitor privacy lock and aborts insert if visitor became ineligible before lock acquisition (Astra Round 4 H2)', async () => {
    const provider = CreateInMemorySplitTestProvider({ StrictVisitors: true });
    const user = createUserWithRoles(['Developer']);
    const visitorID = '42000000-0000-4000-8000-000000000025';
    provider.InsertRow('MJ: Visitors', {
      ID: visitorID,
      IsErased: false,
      TrackingConsentState: 'Granted',
      MergedIntoVisitorID: null,
      JurisdictionID: null,
      Configuration: null,
    });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider, visitorID);

    const { AdvisoryLockSQL, EngagementSaves } = attachEngagementApiPolicy(provider, 'postgresql', {
      canCreateRoles: ['Developer'],
      onAdvisoryLockSql: (_sql, params) => {
        // Simulate concurrent ForgetVisitor committing right as the visitor privacy lock is granted
        if (String(params[0] ?? '').includes(`visitor-privacy:${visitorID}`)) {
          const v = provider.GetTableRows('MJ: Visitors').find((r) => r['ID'] === visitorID);
          if (v) v['IsErased'] = true;
        }
      },
    });

    await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID },
      { Provider: provider, ContextUser: user },
    );

    expect(AdvisoryLockSQL.some((c) => c.Params[0] === `mj:visitor-privacy:${visitorID}`)).toBe(true);
    expect(EngagementSaves).toHaveLength(0);
    expect(provider.GetTableRows('MJ: Engagement Events')).toHaveLength(0);
  });

  it('locks both assignments in sorted order and reloads fresh rows during secondary visitor alignment (Astra Round 4 M2)', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const user = createUserWithRoles(['Developer']);
    const splitTestId = '30000000-0000-4000-8000-000000000001';
    const variantId = '30000000-0000-4000-8000-000000000002';
    const firstVisitorId = '42000000-0000-4000-8000-000000000061';
    const secondVisitorId = '42000000-0000-4000-8000-000000000062';
    const principalRecordId = '52000000-0000-4000-8000-000000000066';
    const userEntityId = '10000000-0000-0000-0000-000000000014';

    const principalAssignId = 'ffffffff-0000-4000-8000-000000000022';
    const secondaryVisitorAssignId = '11111111-0000-4000-8000-000000000011';

    let concurrentExposureApplied = false;
    const { AdvisoryLockSQL, AssignmentSaves } = attachEngagementApiPolicy(provider, 'postgresql', {
      canCreateRoles: ['Developer'],
      onAdvisoryLockSql: (_sql, params) => {
        // Simulate a concurrent RecordExposure increasing secondary visitor ExposureCount from 2 -> 3
        // right before the alignment reads under lock.
        if (!concurrentExposureApplied && params[0] === `mj:splittest:assignment:${secondaryVisitorAssignId}`) {
          concurrentExposureApplied = true;
          const row = provider
            .GetTableRows('MJ: Split Test Assignments')
            .find((r) => r['ID'] === secondaryVisitorAssignId);
          if (row) {
            row['ExposureCount'] = 3;
          }
        }
      },
    });

    provider.InsertRow('MJ: Split Tests', {
      ID: splitTestId,
      Name: 'Secondary Alignment Lock Test',
      Slug: 'secondary-alignment-lock-test',
      Status: 'Running',
      TargetKind: 'Web',
      AllocationMode: 'Percentage',
      PartitionStrategy: 'Random',
      HoldoutPct: 0,
      HashSalt: 'test-salt',
    });
    provider.InsertRow('MJ: Split Test Variants', {
      ID: variantId,
      SplitTestID: splitTestId,
      VariantKey: 'control',
      Name: 'Control',
      IsControl: true,
      IsHoldout: false,
      TrafficWeight: 100,
      Sequence: 1,
    });
    // Principal already carries a DIFFERENT PromotedFromVisitorID (firstVisitorId), forcing secondary alignment!
    provider.InsertRow('MJ: Split Test Assignments', {
      ID: principalAssignId,
      SplitTestID: splitTestId,
      SplitTestVariantID: variantId,
      SubjectKind: 'Principal',
      SubjectKey: `p:${userEntityId}:${principalRecordId}`,
      EntityID: userEntityId,
      RecordID: principalRecordId,
      VisitorID: firstVisitorId,
      PromotedFromVisitorID: firstVisitorId,
      AssignedAt: new Date('2026-12-28T09:00:00.000Z'),
      FirstExposedAt: new Date('2026-12-28T09:05:00.000Z'),
      LastExposedAt: new Date('2026-12-28T09:05:00.000Z'),
      ExposureCount: 1,
    });
    provider.InsertRow('MJ: Split Test Assignments', {
      ID: secondaryVisitorAssignId,
      SplitTestID: splitTestId,
      SplitTestVariantID: variantId,
      SubjectKind: 'Visitor',
      SubjectKey: `v:${secondVisitorId}`,
      EntityID: null,
      RecordID: null,
      VisitorID: secondVisitorId,
      PromotedFromVisitorID: null,
      AssignedAt: new Date('2026-12-28T09:01:00.000Z'),
      FirstExposedAt: new Date('2026-12-28T09:02:00.000Z'),
      LastExposedAt: new Date('2026-12-28T09:10:00.000Z'),
      ExposureCount: 2,
    });

    const result = await SplitTestEngine.Instance.PromoteVisitorAssignments(
      {
        VisitorID: secondVisitorId,
        PrincipalEntityID: userEntityId,
        PrincipalRecordID: principalRecordId,
      },
      { Provider: provider, ContextUser: user },
    );

    expect(result.MergedCount).toBe(1);
    // Must bound PostgreSQL lock_timeout once, then acquire BOTH assignment locks in ascending canonical UUID order (11111111... BEFORE ffffffff...)!
    expect(AdvisoryLockSQL).toHaveLength(3);
    expect(AdvisoryLockSQL[0].SQL).toBe("SET LOCAL lock_timeout = '30000ms'");
    expect(AdvisoryLockSQL[1].Params[0]).toBe(`mj:splittest:assignment:${secondaryVisitorAssignId}`);
    expect(AdvisoryLockSQL[2].Params[0]).toBe(`mj:splittest:assignment:${principalAssignId}`);

    // All 3 exposures (including the concurrent increment) must be transferred, and alias zeroed!
    const principalRow = provider.GetTableRows('MJ: Split Test Assignments').find((r) => r['ID'] === principalAssignId);
    const aliasRow = provider
      .GetTableRows('MJ: Split Test Assignments')
      .find((r) => r['ID'] === secondaryVisitorAssignId);
    expect(principalRow?.['ExposureCount']).toBe(4);
    expect(aliasRow?.['ExposureCount']).toBe(0);

    // M3: Both lock-protected saves must pass ConcurrencyCheck = 'off'
    expect(AssignmentSaves).toHaveLength(2);
    expect(AssignmentSaves[0].Options?.ConcurrencyCheck).toBe('off');
    expect(AssignmentSaves[1].Options?.ConcurrencyCheck).toBe('off');
  });

  it('passes ConcurrencyCheck = off on advisory-lock-protected exposure & merge saves (Astra Round 4 M3)', async () => {
    const provider = CreateInMemorySplitTestProvider();
    const user = createUserWithRoles(['Developer']);
    const { AssignmentSaves } = attachEngagementApiPolicy(provider, 'sqlserver', {
      canCreateRoles: ['Developer'],
    });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider);

    await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID, Channel: 'Web' },
      { Provider: provider, ContextUser: user },
    );

    expect(AssignmentSaves).toHaveLength(1);
    expect(AssignmentSaves[0].Options?.ConcurrencyCheck).toBe('off');
  });

  it('uses canonical mj:visitor-privacy:<id> lock key and bounds PostgreSQL advisory waits with SET LOCAL lock_timeout (Opus Round 5 Med #5 & Low #15)', async () => {
    const provider = CreateInMemorySplitTestProvider({ StrictVisitors: true });
    const user = createUserWithRoles(['Developer']);
    const visitorIDLower = '42000000-0000-4000-8000-0000000000ab';
    const visitorIDUpper = visitorIDLower.toUpperCase();
    provider.InsertRow('MJ: Visitors', {
      ID: visitorIDLower,
      IsErased: false,
      TrackingConsentState: 'Granted',
      MergedIntoVisitorID: null,
      JurisdictionID: null,
      Configuration: null,
    });
    const { AssignmentID } = await createRunningSplitTestAndAssignment(provider, visitorIDUpper);

    const { AdvisoryLockSQL } = attachEngagementApiPolicy(provider, 'postgresql', {
      canCreateRoles: ['Developer'],
    });

    const result = await SplitTestEngine.Instance.RecordExposure(
      { AssignmentID, Channel: 'Web' },
      { Provider: provider, ContextUser: user },
    );

    expect(result.Recorded).toBe(true);
    // Assignment lock call + visitor privacy lock call: each PostgreSQL lock batch must set SET LOCAL lock_timeout = '30000ms' before pg_advisory_xact_lock
    const lockTimeoutIdx = AdvisoryLockSQL.findIndex((c) => c.SQL === "SET LOCAL lock_timeout = '30000ms'");
    const privacyLockIdx = AdvisoryLockSQL.findIndex(
      (c) =>
        c.SQL === 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))' &&
        c.Params[0] === `mj:visitor-privacy:${visitorIDLower}`,
    );
    expect(lockTimeoutIdx).toBeGreaterThanOrEqual(0);
    expect(privacyLockIdx).toBeGreaterThan(lockTimeoutIdx);
    // Must NEVER use the old split-tests-only prefix that CoreVisitorService did not share
    expect(AdvisoryLockSQL.some((c) => String(c.Params[0] ?? '').startsWith('mj:splittest:visitor-privacy:'))).toBe(false);
  });

  it('rolls back exposure when PostgreSQL advisory lock hits lock_timeout or SQL Server sp_getapplock returns negative/invalid LockResult (Opus Round 5 Low #15)', async () => {
    // 1. PostgreSQL lock_timeout rejection rolls back assignment increment
    const pgProvider = CreateInMemorySplitTestProvider({ StrictVisitors: true });
    const user = createUserWithRoles(['Developer']);
    const visitorID = '42000000-0000-4000-8000-0000000000ac';
    pgProvider.InsertRow('MJ: Visitors', {
      ID: visitorID,
      IsErased: false,
      TrackingConsentState: 'Granted',
      MergedIntoVisitorID: null,
      JurisdictionID: null,
      Configuration: null,
    });
    const { AssignmentID: pgAssignId } = await createRunningSplitTestAndAssignment(pgProvider, visitorID);
    attachEngagementApiPolicy(pgProvider, 'postgresql', {
      canCreateRoles: ['Developer'],
      onAdvisoryLockSql: (sql, params) => {
        if (sql.includes('pg_advisory_xact_lock') && params[0] === `mj:visitor-privacy:${visitorID}`) {
          throw new Error('canceling statement due to lock timeout');
        }
      },
    });
    await expect(
      SplitTestEngine.Instance.RecordExposure({ AssignmentID: pgAssignId }, { Provider: pgProvider, ContextUser: user }),
    ).rejects.toThrow(/lock timeout/i);
    expect(pgProvider.GetTableRows('MJ: Split Test Assignments')[0]['ExposureCount']).toBe(0);
    expect(pgProvider.GetTableRows('MJ: Engagement Events')).toHaveLength(0);

    // 2. SQL Server sp_getapplock returns SELECT @rc AS LockResult and fails closed on -1, -3, null, and empty result
    for (const badLockResult of [-1, -3, null, undefined] as Array<number | null | undefined>) {
      const ssProvider = CreateInMemorySplitTestProvider();
      const { AssignmentID: ssAssignId } = await createRunningSplitTestAndAssignment(ssProvider);
      const { AdvisoryLockSQL } = attachEngagementApiPolicy(ssProvider, 'sqlserver', {
        canCreateRoles: ['Developer'],
      });
      const lockProv = ssProvider as Partial<AdvisoryLockProvider>;
      lockProv.ExecuteSQL = async (sql: string, params: SqlParam[] = [], _opts?: { isMutation?: boolean }, contextUser?: UserInfo) => {
        AdvisoryLockSQL.push({ SQL: sql, Params: params, ContextUser: contextUser });
        return badLockResult === undefined ? [] : [{ LockResult: badLockResult }];
      };

      await expect(
        SplitTestEngine.Instance.RecordExposure({ AssignmentID: ssAssignId }, { Provider: ssProvider, ContextUser: user }),
      ).rejects.toThrow(/sp_getapplock/i);
      expect(AdvisoryLockSQL[0].SQL).toContain('SELECT @rc AS LockResult;');
      expect(ssProvider.GetTableRows('MJ: Split Test Assignments')[0]['ExposureCount']).toBe(0);
      expect(ssProvider.GetTableRows('MJ: Engagement Events')).toHaveLength(0);
    }
  });
});
