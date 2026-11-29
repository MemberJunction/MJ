import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type DatasetResultType,
  type DatasetStatusResultType,
  type EntityRecordNameResult,
  type ILocalStorageProvider,
  type IMetadataProvider,
  type PlatformSQL,
  type PotentialDuplicateResponse,
  type ProviderType,
  type RecordDependency,
  type RecordMergeResult,
  type RunQueryResult,
  type RunViewResult,
  type ScoredCandidate,
  type TransactionGroupBase,
  ProviderBase,
  UserInfo,
} from '@memberjunction/core';

interface MockComponentRow {
  ID: string;
  Version?: string;
  VersionSequence?: number;
}

interface CapturedRunViewCall {
  EntityName: string;
  ExtraFilter: string | PlatformSQL;
  OrderBy?: string;
  MaxRows?: number;
  SkipTotalRowCount?: boolean;
  ResultType?: string;
  contextUser?: UserInfo;
  provider?: IMetadataProvider;
}

const { calls, mockState } = vi.hoisted(() => ({
  calls: [] as CapturedRunViewCall[],
  mockState: {
    nextResults: [{ ID: 'COMP-1', VersionSequence: 1 }] as MockComponentRow[],
    nextSuccess: true,
  },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();

  class StubRunView {
    private readonly boundProvider?: IMetadataProvider;

    constructor(provider?: IMetadataProvider) {
      this.boundProvider = provider;
    }

    public static FromMetadataProvider(provider: IMetadataProvider): StubRunView {
      return new StubRunView(provider);
    }

    public async RunView(
      params: {
        EntityName: string;
        ExtraFilter: string | PlatformSQL;
        OrderBy?: string;
        MaxRows?: number;
        SkipTotalRowCount?: boolean;
        ResultType?: string;
      },
      contextUser?: UserInfo
    ) {
      calls.push({
        ...params,
        contextUser,
        provider: this.boundProvider,
      });
      return {
        Success: mockState.nextSuccess,
        Results: mockState.nextResults,
      };
    }
  }

  return { ...actual, RunView: StubRunView };
});

import { ComponentMetadataEngine, FindComponentOptions } from '../engines/component-metadata';

function unsupportedTestProviderMethod(): Error {
  return new Error('TestMetadataProvider: unexpected method invocation');
}

class TestMetadataProvider extends ProviderBase {
  public override get ProviderType(): ProviderType {
    return 'Database';
  }
  public override get DatabaseConnection(): null {
    return null;
  }
  public override get InstanceConnectionString(): string {
    return 'custom-tenant-db';
  }
  public override get LocalStorageProvider(): ILocalStorageProvider {
    throw unsupportedTestProviderMethod();
  }
  protected override get AllowRefresh(): boolean {
    return false;
  }
  protected override get Metadata(): IMetadataProvider {
    return this;
  }
  protected override InternalGetEntityRecordName(): Promise<string> {
    throw unsupportedTestProviderMethod();
  }
  protected override InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> {
    throw unsupportedTestProviderMethod();
  }
  public override GetRecordFavoriteStatus(): Promise<boolean> {
    throw unsupportedTestProviderMethod();
  }
  public override SetRecordFavoriteStatus(): Promise<void> {
    throw unsupportedTestProviderMethod();
  }
  protected override InternalRunView<T>(): Promise<RunViewResult<T>> {
    throw unsupportedTestProviderMethod();
  }
  protected override InternalRunViews<T>(): Promise<RunViewResult<T>[]> {
    throw unsupportedTestProviderMethod();
  }
  protected override InternalRunQuery(): Promise<RunQueryResult> {
    throw unsupportedTestProviderMethod();
  }
  protected override InternalRunQueries(): Promise<RunQueryResult[]> {
    throw unsupportedTestProviderMethod();
  }
  protected override searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> {
    throw unsupportedTestProviderMethod();
  }
  protected override InternalExecuteQueryFromSpec(): Promise<RunQueryResult> {
    throw unsupportedTestProviderMethod();
  }
  protected override GetCurrentUser(): Promise<UserInfo> {
    throw unsupportedTestProviderMethod();
  }
  public override GetRecordDependencies(): Promise<RecordDependency[]> {
    throw unsupportedTestProviderMethod();
  }
  public override GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
    throw unsupportedTestProviderMethod();
  }
  public override MergeRecords(): Promise<RecordMergeResult> {
    throw unsupportedTestProviderMethod();
  }
  public override GetDatasetByName(): Promise<DatasetResultType> {
    throw unsupportedTestProviderMethod();
  }
  public override GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
    throw unsupportedTestProviderMethod();
  }
  public override CreateTransactionGroup(): Promise<TransactionGroupBase> {
    throw unsupportedTestProviderMethod();
  }
}

describe('ComponentMetadataEngine.FindComponent (options + backward compatibility)', () => {
  beforeEach(() => {
    calls.length = 0;
    mockState.nextSuccess = true;
    mockState.nextResults = [{ ID: 'COMP-1', VersionSequence: 1 }];
  });

  it('supports exact version matching with SQL literal escaping in both dialects', async () => {
    await ComponentMetadataEngine.Instance.FindComponent('Revenue Card', {
      namespace: 'dashboards/finance',
      registry: 'MJ Central',
      version: "2.1.0-rc'1",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      EntityName: 'MJ: Components',
      MaxRows: 1,
      SkipTotalRowCount: true,
      ResultType: 'entity_object',
    });
    expect(calls[0].ExtraFilter).toEqual({
      default:
        "Name='Revenue Card' AND Namespace='dashboards/finance' AND SourceRegistry='MJ Central' AND Version='2.1.0-rc''1'",
      sqlserver:
        "Name=N'Revenue Card' AND Namespace='dashboards/finance' AND SourceRegistry='MJ Central' AND Version='2.1.0-rc''1'",
    });
    // Exact version lookup defaults orderByLatestVersion to false unless explicitly requested
    expect(calls[0].OrderBy).toBeUndefined();
  });

  it('orders by VersionSequence DESC when orderByLatestVersion is active and picks highest sequence deterministically', async () => {
    mockState.nextResults = [
      { ID: 'COMP-V1', Version: '1.0.0', VersionSequence: 1 },
      { ID: 'COMP-V3', Version: '3.0.0', VersionSequence: 3 },
      { ID: 'COMP-V2', Version: '2.0.0', VersionSequence: 2 },
    ];

    const latest = await ComponentMetadataEngine.Instance.FindComponent('SalesChart', {
      namespace: 'dashboards/sales',
      approvalStatus: 'Approved',
      orderByLatestVersion: true,
    });

    expect(calls[0].OrderBy).toBe('VersionSequence DESC');
    expect(calls[0].ExtraFilter).toEqual({
      default: "Name='SalesChart' AND Namespace='dashboards/sales' AND ApprovalStatus='Approved'",
      sqlserver: "Name=N'SalesChart' AND Namespace='dashboards/sales' AND ApprovalStatus='Approved'",
    });
    expect(latest).toMatchObject({ ID: 'COMP-V3', VersionSequence: 3 });
  });

  it('supports ApprovalStatus filtering for Approved, Pending, Rejected, and Any', async () => {
    await ComponentMetadataEngine.Instance.FindComponent('WidgetA', { approvalStatus: 'Pending' });
    await ComponentMetadataEngine.Instance.FindComponent('WidgetB', { approvalStatus: 'Rejected' });
    await ComponentMetadataEngine.Instance.FindComponent('WidgetC', { approvalStatus: 'Any' });

    expect(calls[0].ExtraFilter).toEqual({
      default: "Name='WidgetA' AND ApprovalStatus='Pending'",
      sqlserver: "Name=N'WidgetA' AND ApprovalStatus='Pending'",
    });
    expect(calls[1].ExtraFilter).toEqual({
      default: "Name='WidgetB' AND ApprovalStatus='Rejected'",
      sqlserver: "Name=N'WidgetB' AND ApprovalStatus='Rejected'",
    });
    expect(calls[2].ExtraFilter).toEqual({
      default: "Name='WidgetC'",
      sqlserver: "Name=N'WidgetC'",
    });
    // Options mode without exact version defaults orderByLatestVersion to true
    expect(calls[2].OrderBy).toBe('VersionSequence DESC');
  });

  it('honors orderByLatestVersion: false when explicitly disabled', async () => {
    await ComponentMetadataEngine.Instance.FindComponent('WidgetD', {
      approvalStatus: 'Approved',
      orderByLatestVersion: false,
    });

    expect(calls[0].OrderBy).toBeUndefined();
  });

  it('routes through custom IMetadataProvider and forwards contextUser', async () => {
    const customProvider: IMetadataProvider = new TestMetadataProvider();
    const mockUser = new UserInfo(customProvider, {
      ID: 'USER-1',
      Name: 'Analyst',
      Email: 'analyst@example.com',
      UserRoles: [],
    });

    const opts: FindComponentOptions = {
      namespace: 'analytics',
      approvalStatus: 'Approved',
      provider: customProvider,
      contextUser: mockUser,
    };
    await ComponentMetadataEngine.Instance.FindComponent('PipelineKPI', opts);

    expect(calls[0].provider).toBe(customProvider);
    expect(calls[0].contextUser).toBe(mockUser);
  });

  it('falls back to engine ProviderToUse when options.provider is omitted', async () => {
    const engine = ComponentMetadataEngine.Instance;
    const engineProvider = new TestMetadataProvider();
    const prevProvider = Reflect.get(engine, '_provider');
    Reflect.set(engine, '_provider', engineProvider);
    try {
      await engine.FindComponent('TenantWidget', { approvalStatus: 'Approved' });
      expect(calls).toHaveLength(1);
      expect(calls[0].provider).toBe(engineProvider);
    } finally {
      Reflect.set(engine, '_provider', prevProvider);
    }
  });

  it('preserves 100% backward compatibility with legacy positional arguments and returns undefined when missing or failed', async () => {
    const mockUser = new UserInfo(null, {
      ID: 'USER-2',
      Name: 'LegacyUser',
      Email: 'legacy@example.com',
      UserRoles: [],
    });
    await ComponentMetadataEngine.Instance.FindComponent('LegacyCard', 'legacy/ns', 'LocalReg', mockUser);

    expect(calls[0].provider).toBeUndefined();
    expect(calls[0].contextUser).toBe(mockUser);
    expect(calls[0].OrderBy).toBeUndefined();
    expect(calls[0].ExtraFilter).toEqual({
      default: "Name='LegacyCard' AND Namespace='legacy/ns' AND SourceRegistry='LocalReg'",
      sqlserver: "Name=N'LegacyCard' AND Namespace='legacy/ns' AND SourceRegistry='LocalReg'",
    });

    mockState.nextResults = [];
    expect(await ComponentMetadataEngine.Instance.FindComponent('Missing')).toBeUndefined();

    mockState.nextSuccess = false;
    mockState.nextResults = [{ ID: 'IGNORED' }];
    expect(await ComponentMetadataEngine.Instance.FindComponent('Failed')).toBeUndefined();
  });

  it('rejects invalid approvalStatus values at runtime', async () => {
    const badOptions: FindComponentOptions = {};
    Reflect.set(badOptions, 'approvalStatus', 'InvalidStatus');
    await expect(
      ComponentMetadataEngine.Instance.FindComponent('WidgetE', badOptions)
    ).rejects.toThrow(/Invalid FindComponentOptions.approvalStatus/);
  });

  it('returns undefined for empty/whitespace component names and ignores whitespace-only filters', async () => {
    expect(await ComponentMetadataEngine.Instance.FindComponent('   ')).toBeUndefined();
    expect(calls).toHaveLength(0);

    await ComponentMetadataEngine.Instance.FindComponent('WidgetF', {
      namespace: '   ',
      registry: '   ',
      version: '   ',
      approvalStatus: 'Approved',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].ExtraFilter).toEqual({
      default: "Name='WidgetF' AND ApprovalStatus='Approved'",
      sqlserver: "Name=N'WidgetF' AND ApprovalStatus='Approved'",
    });
    expect(calls[0].OrderBy).toBe('VersionSequence DESC');
  });
});
