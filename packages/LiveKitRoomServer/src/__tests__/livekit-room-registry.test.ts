import { describe, it, expect, beforeEach } from 'vitest';
import {
  ProviderBase,
  type DatasetResultType,
  type DatasetStatusResultType,
  type EntityRecordNameResult,
  type ILocalStorageProvider,
  type IMetadataProvider,
  type PotentialDuplicateResponse,
  type ProviderType,
  type RecordDependency,
  type RecordMergeResult,
  type RunQueryResult,
  type RunViewResult,
  type ScoredCandidate,
  type TransactionGroupBase,
  type UserInfo,
} from '@memberjunction/core';
import {
  DatabaseLiveKitRoomRegistryStore,
  LiveKitRoomRegistryService,
  type LiveKitSqlCapableProvider,
  type LiveKitSqlParam,
  type LiveKitSqlRow,
} from '../livekit-room-registry.js';

interface SimRow {
  ID: string;
  RoomName: string;
  HostInstanceID: string | null;
  OwnerUserID: string | null;
  SessionBridgeCount: number;
  SipClaimedBy: string | null;
  SipClaimExpiresAt: Date | null;
  TurnStateJSON: string | null;
  RoomStateJSON: string | null;
  UpdatedAt: Date;
}

class SimulatedSqlRegistryProvider extends ProviderBase implements LiveKitSqlCapableProvider {
  public readonly Rows = new Map<string, SimRow>();
  private readonly platform: 'postgresql' | 'sqlserver';
  public OnBeforeSelectReturn?: (roomName: string, row: SimRow | null) => Promise<void>;
  public OnBeforeUpdate?: (query: string, params: LiveKitSqlParam[]) => Promise<void>;

  constructor(platform: 'postgresql' | 'sqlserver') {
    super();
    this.platform = platform;
  }

  public override get PlatformKey(): 'postgresql' | 'sqlserver' {
    return this.platform;
  }
  public get ProviderType(): ProviderType { return 'Database'; }
  public get DatabaseConnection(): null { return null; }
  public get InstanceConnectionString(): string { return ''; }
  public get LocalStorageProvider(): ILocalStorageProvider { throw new Error('not used'); }
  protected get AllowRefresh(): boolean { return false; }
  protected get Metadata(): IMetadataProvider { return this; }
  protected async InternalGetEntityRecordName(): Promise<string> { return ''; }
  protected async InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> { return []; }
  public async GetRecordFavoriteStatus(): Promise<boolean> { return false; }
  public async SetRecordFavoriteStatus(): Promise<void> { return; }
  protected async InternalRunView<T>(): Promise<RunViewResult<T>> {
    return { Success: true, Results: [], UserView: null, RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
  }
  protected async InternalRunViews<T>(): Promise<RunViewResult<T>[]> { return []; }
  protected async InternalRunQuery(): Promise<RunQueryResult> {
    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
  }
  protected async InternalRunQueries(): Promise<RunQueryResult[]> { return []; }
  protected async searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> { return []; }
  protected async InternalExecuteQueryFromSpec(): Promise<RunQueryResult> {
    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
  }
  protected async GetCurrentUser(): Promise<UserInfo> { throw new Error('not used'); }
  public async GetRecordDependencies(): Promise<RecordDependency[]> { return []; }
  public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
    return { Status: 'Success', PotentialDuplicateResult: [] };
  }
  public async MergeRecords(): Promise<RecordMergeResult> {
    return { Success: true, OverallStatus: 'Success', RecordStatus: [] };
  }
  public async GetDatasetByName(): Promise<DatasetResultType> { throw new Error('not used'); }
  public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> { throw new Error('not used'); }
  public async CreateTransactionGroup(): Promise<TransactionGroupBase> { throw new Error('not used'); }

  private applySqlStickyE2EE(query: string, currentJson: string | null, nextJson: string | null): string | null {
    if (nextJson === null) {
      return currentJson;
    }
    const hasStickyGuard =
      query.includes("E2EEEnabled") && (query.includes('JSON_MODIFY') || query.includes('::jsonb'));
    if (!hasStickyGuard || !currentJson) {
      return nextJson;
    }
    try {
      const current = JSON.parse(currentJson) as Record<string, unknown>;
      if (current.E2EEEnabled === true) {
        const next = JSON.parse(nextJson) as Record<string, unknown>;
        next.E2EEEnabled = true;
        return JSON.stringify(next);
      }
    } catch {
      // fall through
    }
    return nextJson;
  }

  public async ExecuteSQL<T = LiveKitSqlRow>(
    query: string,
    params: LiveKitSqlParam[] = [],
  ): Promise<T[]> {
    const normalized = query.replace(/\s+/g, ' ').trim();

    if (normalized.startsWith('SELECT ')) {
      const roomName = String(params[0]);
      const existing = this.Rows.get(roomName) ?? null;
      const snapshot = existing ? { ...existing } : null;
      if (this.OnBeforeSelectReturn) {
        await this.OnBeforeSelectReturn(roomName, snapshot);
      }
      return (snapshot ? [snapshot] : []) as T[];
    }

    if (this.OnBeforeUpdate) {
      await this.OnBeforeUpdate(normalized, params);
    }

    if (this.platform === 'postgresql') {
      if (normalized.startsWith('INSERT INTO')) {
        const roomName = String(params[0]);
        const existing = this.Rows.get(roomName);
        if (normalized.includes('ON CONFLICT')) {
          const host = (params[1] as string | null) ?? null;
          const owner = (params[2] as string | null) ?? null;
          const writesRoomState = normalized.includes('"RoomStateJSON"');
          const stateParam = writesRoomState ? ((params[3] as string | null) ?? null) : null;
          if (!existing) {
            const row: SimRow = {
              ID: `row-${roomName}`,
              RoomName: roomName,
              HostInstanceID: host,
              OwnerUserID: owner,
              SessionBridgeCount: 0,
              SipClaimedBy: null,
              SipClaimExpiresAt: null,
              TurnStateJSON: null,
              RoomStateJSON: stateParam,
              UpdatedAt: new Date(),
            };
            this.Rows.set(roomName, row);
            return [{ ...row }] as T[];
          }
          existing.HostInstanceID = host ?? existing.HostInstanceID;
          existing.OwnerUserID = owner ?? existing.OwnerUserID;
          if (writesRoomState && stateParam !== null) {
            existing.RoomStateJSON = this.applySqlStickyE2EE(normalized, existing.RoomStateJSON, stateParam);
          }
          existing.UpdatedAt = new Date();
          return [{ ...existing }] as T[];
        }
        if (existing) {
          throw new Error('duplicate key value violates unique constraint "UQ_LiveKitRoomRegistry_RoomName" (23505)');
        }
        const hasHost = normalized.includes('"HostInstanceID"');
        const row: SimRow = {
          ID: `row-${roomName}`,
          RoomName: roomName,
          HostInstanceID: hasHost ? ((params[1] as string | null) ?? null) : null,
          OwnerUserID: hasHost ? ((params[2] as string | null) ?? null) : null,
          SessionBridgeCount: 0,
          SipClaimedBy: null,
          SipClaimExpiresAt: null,
          TurnStateJSON: null,
          RoomStateJSON: hasHost ? ((params[3] as string | null) ?? null) : ((params[1] as string | null) ?? null),
          UpdatedAt: new Date(),
        };
        this.Rows.set(roomName, row);
        return [{ ...row }] as T[];
      }

      if (normalized.startsWith('UPDATE ')) {
        const roomName = String(params[0]);
        const existing = this.Rows.get(roomName);
        if (!existing) {
          return [];
        }
        // TryMarkEgressProcessed CAS: [roomName, nextJson, expectedPrevJson]
        if (!normalized.includes('"HostInstanceID"') && normalized.includes('IS NOT DISTINCT FROM')) {
          const nextJson = String(params[1]);
          const expectedPrev = (params[2] as string | null) ?? null;
          if (existing.RoomStateJSON !== expectedPrev) {
            return [];
          }
          existing.RoomStateJSON = nextJson;
          existing.UpdatedAt = new Date();
          return [{ ...existing }] as T[];
        }
        // UpsertRoomHost CAS: [roomName, host, owner, nextJson, expectedPrevJson]
        if (normalized.includes('IS NOT DISTINCT FROM')) {
          const host = (params[1] as string | null) ?? null;
          const owner = (params[2] as string | null) ?? null;
          const nextJson = (params[3] as string | null) ?? null;
          const expectedPrev = (params[4] as string | null) ?? null;
          if (existing.RoomStateJSON !== expectedPrev) {
            return [];
          }
          existing.HostInstanceID = host ?? existing.HostInstanceID;
          existing.OwnerUserID = owner ?? existing.OwnerUserID;
          existing.RoomStateJSON = this.applySqlStickyE2EE(normalized, existing.RoomStateJSON, nextJson);
          existing.UpdatedAt = new Date();
          return [{ ...existing }] as T[];
        }
        return [];
      }
    } else {
      // SQL Server simulation
      if (normalized.includes('UPDATE ') && !normalized.includes('INSERT INTO ')) {
        // Distinguish CAS updates vs non-CAS host updates
        const hasHost = normalized.includes('[HostInstanceID] =');
        const hasRoomStateSet = normalized.includes('[RoomStateJSON] =');
        const hasNullCheck = normalized.includes('[RoomStateJSON] IS NULL');
        const hasEqCheck = normalized.includes('AND [RoomStateJSON] = ?');

        if (!hasHost && hasRoomStateSet) {
          // TryMarkEgressProcessed CAS
          const nextJson = String(params[0]);
          const roomName = String(params[1]);
          const existing = this.Rows.get(roomName);
          if (!existing) return [];
          if (hasNullCheck && existing.RoomStateJSON !== null) return [];
          if (hasEqCheck && existing.RoomStateJSON !== (params[2] as string | null)) return [];
          existing.RoomStateJSON = nextJson;
          existing.UpdatedAt = new Date();
          return [{ ...existing }] as T[];
        }

        if (hasHost && !hasRoomStateSet) {
          // Host-only update without touching RoomStateJSON
          const host = (params[0] as string | null) ?? null;
          const owner = (params[1] as string | null) ?? null;
          const roomName = String(params[2]);
          const existing = this.Rows.get(roomName);
          if (!existing) return [];
          existing.HostInstanceID = host ?? existing.HostInstanceID;
          existing.OwnerUserID = owner ?? existing.OwnerUserID;
          existing.UpdatedAt = new Date();
          return [{ ...existing }] as T[];
        }

        if (hasHost && hasRoomStateSet) {
          const host = (params[0] as string | null) ?? null;
          const owner = (params[1] as string | null) ?? null;
          const usesStickyTwoParams = normalized.includes('JSON_MODIFY(?,');
          const nextJson = (params[2] as string | null) ?? null;
          const roomIdx = usesStickyTwoParams ? 4 : 3;
          const roomName = String(params[roomIdx]);
          const existing = this.Rows.get(roomName);
          if (!existing) return [];
          if (hasNullCheck && existing.RoomStateJSON !== null) return [];
          if (hasEqCheck) {
            const expectedPrev = (params[roomIdx + 1] as string | null) ?? null;
            if (existing.RoomStateJSON !== expectedPrev) return [];
          }
          existing.HostInstanceID = host ?? existing.HostInstanceID;
          existing.OwnerUserID = owner ?? existing.OwnerUserID;
          if (nextJson !== null) {
            existing.RoomStateJSON = this.applySqlStickyE2EE(normalized, existing.RoomStateJSON, nextJson);
          }
          existing.UpdatedAt = new Date();
          return [{ ...existing }] as T[];
        }
      }

      if (normalized.includes('INSERT INTO ')) {
        const roomName = String(params[0]);
        if (this.Rows.has(roomName)) {
          throw new Error('Violation of UNIQUE KEY constraint UQ_LiveKitRoomRegistry_RoomName (2627)');
        }
        const hasHost = normalized.includes('[HostInstanceID]');
        const hasRoomState = normalized.includes('[RoomStateJSON]');
        const row: SimRow = {
          ID: `row-${roomName}`,
          RoomName: roomName,
          HostInstanceID: hasHost ? ((params[1] as string | null) ?? null) : null,
          OwnerUserID: hasHost ? ((params[2] as string | null) ?? null) : null,
          SessionBridgeCount: 0,
          SipClaimedBy: null,
          SipClaimExpiresAt: null,
          TurnStateJSON: null,
          RoomStateJSON: hasRoomState ? ((params[hasHost ? 3 : 1] as string | null) ?? null) : null,
          UpdatedAt: new Date(),
        };
        this.Rows.set(roomName, row);
        return [{ ...row }] as T[];
      }
    }

    return [];
  }
}

function makeRow(roomName: string): SimRow {
  return {
    ID: `row-${roomName}`,
    RoomName: roomName,
    HostInstanceID: null,
    OwnerUserID: null,
    SessionBridgeCount: 0,
    SipClaimedBy: null,
    SipClaimExpiresAt: null,
    TurnStateJSON: null,
    RoomStateJSON: null,
    UpdatedAt: new Date(),
  };
}

describe('DatabaseLiveKitRoomRegistryStore RoomStateJSON concurrency', () => {
  let store: DatabaseLiveKitRoomRegistryStore;

  beforeEach(() => {
    store = new DatabaseLiveKitRoomRegistryStore();
  });

  it('PostgreSQL: UpsertRoomHost without RoomStatePatch does not overwrite concurrent SetRoomE2EE(true)', async () => {
    const provider = new SimulatedSqlRegistryProvider('postgresql');
    provider.Rows.set('room-e2ee-1', {
      ID: 'row-room-e2ee-1',
      RoomName: 'room-e2ee-1',
      HostInstanceID: 'host-1',
      OwnerUserID: null,
      SessionBridgeCount: 0,
      SipClaimedBy: null,
      SipClaimExpiresAt: null,
      TurnStateJSON: null,
      RoomStateJSON: JSON.stringify({ HostUpdatedAt: '2026-01-01T00:00:00Z' }),
      UpdatedAt: new Date(),
    });

    // Simulate SetRoomE2EE(true) committing concurrently before UpsertRoomHost writes
    let injected = false;
    provider.OnBeforeUpdate = async () => {
      if (!injected) {
        injected = true;
        const row = provider.Rows.get('room-e2ee-1')!;
        row.RoomStateJSON = JSON.stringify({
          HostUpdatedAt: '2026-01-01T00:00:00Z',
          E2EEEnabled: true,
        });
      }
    };

    const result = await store.UpsertRoomHost(
      { RoomName: 'room-e2ee-1', HostInstanceID: 'host-2' },
      undefined,
      provider,
    );

    expect(result?.HostInstanceID).toBe('host-2');
    const persisted = JSON.parse(provider.Rows.get('room-e2ee-1')!.RoomStateJSON!) as {
      E2EEEnabled?: boolean;
    };
    expect(persisted.E2EEEnabled).toBe(true);
  });

  it('PostgreSQL: UpsertRoomHost with RoomStatePatch retries CAS and preserves concurrent SetRoomE2EE(true)', async () => {
    const provider = new SimulatedSqlRegistryProvider('postgresql');
    provider.Rows.set('room-e2ee-2', {
      ID: 'row-room-e2ee-2',
      RoomName: 'room-e2ee-2',
      HostInstanceID: 'host-1',
      OwnerUserID: null,
      SessionBridgeCount: 0,
      SipClaimedBy: null,
      SipClaimExpiresAt: null,
      TurnStateJSON: null,
      RoomStateJSON: JSON.stringify({ HostUpdatedAt: '2026-01-01T00:00:00Z' }),
      UpdatedAt: new Date(),
    });

    let injected = false;
    provider.OnBeforeSelectReturn = async (roomName) => {
      if (!injected && roomName === 'room-e2ee-2') {
        injected = true;
        const row = provider.Rows.get(roomName)!;
        row.RoomStateJSON = JSON.stringify({
          HostUpdatedAt: '2026-01-01T00:00:00Z',
          E2EEEnabled: true,
        });
      }
    };

    const result = await store.UpsertRoomHost(
      {
        RoomName: 'room-e2ee-2',
        HostInstanceID: 'host-2',
        RoomStatePatch: { HostUpdatedAt: '2026-01-02T00:00:00Z' },
      },
      undefined,
      provider,
    );

    expect(result?.HostInstanceID).toBe('host-2');
    const persisted = JSON.parse(provider.Rows.get('room-e2ee-2')!.RoomStateJSON!) as {
      E2EEEnabled?: boolean;
      HostUpdatedAt?: string;
    };
    expect(persisted.E2EEEnabled).toBe(true);
    expect(persisted.HostUpdatedAt).toBe('2026-01-02T00:00:00Z');
  });

  it('PostgreSQL: RecordEgressOutcome preserves concurrent SetRoomE2EE(true) and TryMarkEgressProcessed', async () => {
    const provider = new SimulatedSqlRegistryProvider('postgresql');
    provider.Rows.set('room-egress-race', {
      ID: 'row-room-egress-race',
      RoomName: 'room-egress-race',
      HostInstanceID: 'host-1',
      OwnerUserID: null,
      SessionBridgeCount: 0,
      SipClaimedBy: null,
      SipClaimExpiresAt: null,
      TurnStateJSON: null,
      RoomStateJSON: null,
      UpdatedAt: new Date(),
    });

    // Interleave SetRoomE2EE(true) and TryMarkEgressProcessed('EG_1') right after RecordEgressOutcome's first read
    let injected = false;
    provider.OnBeforeSelectReturn = async (roomName) => {
      if (!injected && roomName === 'room-egress-race') {
        injected = true;
        const row = provider.Rows.get(roomName)!;
        row.RoomStateJSON = JSON.stringify({
          E2EEEnabled: true,
          ProcessedEgressIDs: ['EG_1'],
        });
      }
    };

    await store.RecordEgressOutcome(
      {
        RoomName: 'room-egress-race',
        Outcome: {
          EgressID: 'EG_2',
          Status: 'completed',
          ProcessedAt: '2026-01-01T00:00:00Z',
        },
      },
      undefined,
      provider,
    );

    const persisted = JSON.parse(provider.Rows.get('room-egress-race')!.RoomStateJSON!) as {
      E2EEEnabled?: boolean;
      ProcessedEgressIDs?: string[];
      LastEgress?: { EgressID: string };
    };
    expect(persisted.E2EEEnabled).toBe(true);
    expect(persisted.ProcessedEgressIDs).toEqual(['EG_1', 'EG_2']);
    expect(persisted.LastEgress?.EgressID).toBe('EG_2');
  });

  it('SQL Server: RecordEgressOutcome and SetRoomE2EE preserve concurrent RoomStateJSON updates via CAS', async () => {
    const provider = new SimulatedSqlRegistryProvider('sqlserver');
    provider.Rows.set('room-mssql-race', {
      ID: 'row-room-mssql-race',
      RoomName: 'room-mssql-race',
      HostInstanceID: 'host-1',
      OwnerUserID: null,
      SessionBridgeCount: 0,
      SipClaimedBy: null,
      SipClaimExpiresAt: null,
      TurnStateJSON: null,
      RoomStateJSON: JSON.stringify({ ProcessedEgressIDs: ['EG_0'] }),
      UpdatedAt: new Date(),
    });

    let injected = false;
    provider.OnBeforeSelectReturn = async (roomName) => {
      if (!injected && roomName === 'room-mssql-race') {
        injected = true;
        const row = provider.Rows.get(roomName)!;
        row.RoomStateJSON = JSON.stringify({
          E2EEEnabled: true,
          ProcessedEgressIDs: ['EG_0', 'EG_1'],
        });
      }
    };

    await store.RecordEgressOutcome(
      {
        RoomName: 'room-mssql-race',
        Outcome: {
          EgressID: 'EG_2',
          Status: 'completed',
          ProcessedAt: '2026-01-01T00:00:00Z',
        },
      },
      undefined,
      provider,
    );

    const persisted = JSON.parse(provider.Rows.get('room-mssql-race')!.RoomStateJSON!) as {
      E2EEEnabled?: boolean;
      ProcessedEgressIDs?: string[];
      LastEgress?: { EgressID: string };
    };
    expect(persisted.E2EEEnabled).toBe(true);
    expect(persisted.ProcessedEgressIDs).toEqual(['EG_0', 'EG_1', 'EG_2']);
    expect(persisted.LastEgress?.EgressID).toBe('EG_2');
  });

  it('LiveKitRoomRegistryService.SetRoomE2EE preserves concurrent HostInstanceID and ProcessedEgressIDs', async () => {
    const provider = new SimulatedSqlRegistryProvider('postgresql');
    provider.Rows.set('room-svc-e2ee', {
      ID: 'row-room-svc-e2ee',
      RoomName: 'room-svc-e2ee',
      HostInstanceID: 'host-initial',
      OwnerUserID: 'owner-1',
      SessionBridgeCount: 0,
      SipClaimedBy: null,
      SipClaimExpiresAt: null,
      TurnStateJSON: null,
      RoomStateJSON: null,
      UpdatedAt: new Date(),
    });

    let injected = false;
    provider.OnBeforeSelectReturn = async (roomName) => {
      if (!injected && roomName === 'room-svc-e2ee') {
        injected = true;
        const row = provider.Rows.get(roomName)!;
        row.HostInstanceID = 'host-updated';
        row.RoomStateJSON = JSON.stringify({ ProcessedEgressIDs: ['EG_1'] });
      }
    };

    const prevStore = LiveKitRoomRegistryService.Instance.GetStore();
    LiveKitRoomRegistryService.Instance.SetStore(store);
    try {
      await LiveKitRoomRegistryService.Instance.SetRoomE2EE('room-svc-e2ee', true, undefined, provider);
      const row = provider.Rows.get('room-svc-e2ee')!;
      expect(row.HostInstanceID).toBe('host-updated');
      const state = JSON.parse(row.RoomStateJSON!) as { E2EEEnabled?: boolean; ProcessedEgressIDs?: string[] };
      expect(state.E2EEEnabled).toBe(true);
      expect(state.ProcessedEgressIDs).toEqual(['EG_1']);
    } finally {
      LiveKitRoomRegistryService.Instance.SetStore(prevStore);
    }
  });

  it('PostgreSQL: gives every state parameter in the sticky E2EE expression an explicit text cast', async () => {
    const provider = new SimulatedSqlRegistryProvider('postgresql');
    provider.Rows.set('room-casts', makeRow('room-casts'));
    const updates: string[] = [];
    provider.OnBeforeUpdate = async (query) => {
      updates.push(query);
    };

    await store.UpsertRoomHost(
      { RoomName: 'room-casts', HostInstanceID: null, OwnerUserID: null, RoomStatePatch: { E2EEEnabled: true } },
      undefined,
      provider,
    );

    const caseExpression = /CASE WHEN .* END/.exec(updates[0])?.[0] ?? '';
    const parameters = caseExpression.match(/\$\d+(::\w+)?/g) ?? [];
    expect(parameters).toEqual(['$4::text', '$4::text']);
  });

  it.each(['postgresql', 'sqlserver'] as const)('%s: rejects with the room name when every compare-and-set round is lost', async (platform) => {
    const provider = new SimulatedSqlRegistryProvider(platform);
    provider.Rows.set('room-contended', makeRow('room-contended'));
    let writes = 0;
    provider.OnBeforeSelectReturn = async (roomName) => {
      provider.Rows.get(roomName)!.RoomStateJSON = JSON.stringify({ ProcessedEgressIDs: [`EG_${writes++}`] });
    };

    await expect(
      store.UpsertRoomHost(
        { RoomName: 'room-contended', HostInstanceID: null, OwnerUserID: null, RoomStatePatch: { E2EEEnabled: true } },
        undefined,
        provider,
      ),
    ).rejects.toThrow(/room-contended/);
  });
});
