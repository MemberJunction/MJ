import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import sql from 'mssql';
import {
  DatabaseProviderBase,
  RunView,
  UserInfo,
  type DatasetResultType,
  type DatasetStatusResultType,
  type DeleteSQLResult,
  type EntityRecordNameResult,
  type ILocalStorageProvider,
  type IMetadataProvider,
  type PotentialDuplicateResponse,
  type ProviderType,
  type RecordDependency,
  type RecordMergeResult,
  type RunQueryResult,
  type RunViewParams,
  type RunViewResult,
  type SaveSQLResult,
  type ScoredCandidate,
  type TransactionGroupBase,
} from '@memberjunction/core';
import {
  InMemoryLiveKitRoomRegistryStore,
  LiveKitAgentRoomCoordinator,
  LiveKitParticipantService,
  LiveKitRoomRegistryService,
  RoomAuthorizationService,
} from '@memberjunction/livekit-room-server';
import { RealtimeBridgeResolver } from '../RealtimeBridgeResolver.js';
import type { AppContext } from '../../types.js';

const mockState = vi.hoisted(() => ({
  bridgeRows: new Map<
    string,
    {
      ID: string;
      ExternalConnectionID: string | null;
      BotParticipantID: string | null;
      HostInstanceID: string | null;
      Status: string;
      CloseReason: string | null;
      DisconnectedAt: Date | null;
      Save: () => Promise<boolean>;
      LatestResult?: { CompleteMessage?: string };
    }
  >(),
  lastExtraFilter: '' as string,
  lastBypassCache: false as boolean,
}));

vi.mock('@memberjunction/core', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
  class FakeRunView extends actual.RunView {
    public override async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
      mockState.lastExtraFilter = params.ExtraFilter ?? '';
      mockState.lastBypassCache = Boolean(params.BypassCache);
      const idMatch = /ID='([^']+)'/i.exec(params.ExtraFilter ?? '');
      const id = idMatch ? idMatch[1] : '';
      const row = mockState.bridgeRows.get(id);
      return {
        Success: true,
        Results: (row ? [row] : []) as T[],
        UserView: null,
        RowCount: row ? 1 : 0,
        TotalRowCount: row ? 1 : 0,
        ExecutionTime: 0,
        ErrorMessage: '',
      };
    }
  }
  return {
    ...actual,
    RunView: class extends actual.RunView {
      public static override FromMetadataProvider(): actual.RunView {
        return new FakeRunView();
      }
    },
  };
});

class FakeDatabaseProvider extends DatabaseProviderBase {
  public override get PlatformKey(): 'sqlserver' { return 'sqlserver'; }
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
  protected async InternalRunView<T>(): Promise<RunViewResult<T>> { return { Success: true, Results: [], UserView: null, RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }; }
  protected async InternalRunViews<T>(): Promise<RunViewResult<T>[]> { return []; }
  protected async InternalRunQuery(): Promise<RunQueryResult> { return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }; }
  protected async InternalRunQueries(): Promise<RunQueryResult[]> { return []; }
  protected async searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> { return []; }
  protected async GetCurrentUser(): Promise<UserInfo> { return new UserInfo(); }
  public async GetRecordDependencies(): Promise<RecordDependency[]> { return []; }
  public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { return { Status: 'Success', PotentialDuplicateResult: [] }; }
  public async MergeRecords(): Promise<RecordMergeResult> { return { Success: true, OverallStatus: 'Success', RecordStatus: [] }; }
  public async GetDatasetByName(): Promise<DatasetResultType> { throw new Error('not used'); }
  public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> { throw new Error('not used'); }
  public async CreateTransactionGroup(): Promise<TransactionGroupBase> { throw new Error('not used'); }
  public async BeginTransaction(): Promise<void> { return; }
  public async CommitTransaction(): Promise<void> { return; }
  public async RollbackTransaction(): Promise<void> { return; }
  public async ExecuteSQL<T>(): Promise<Array<T>> { return []; }
  public QuoteIdentifier(name: string): string { return `[${name}]`; }
  public QuoteSchemaAndView(schema: string, name: string): string { return `[${schema}].[${name}]`; }
  protected async InternalExecuteQueryFromSpec(): Promise<RunQueryResult> { return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }; }
  protected BuildChildDiscoverySQL(): string { return ''; }
  protected BuildHardLinkDependencySQL(): string { return ''; }
  protected BuildSoftLinkDependencySQL(): string { return ''; }
  protected async GenerateSaveSQL(): Promise<SaveSQLResult> { throw new Error('not used'); }
  protected GenerateDeleteSQL(): DeleteSQLResult { throw new Error('not used'); }
  protected get UUIDFunctionPattern(): RegExp { return /^newid\(\)$/i; }
  protected get DBDefaultFunctionPattern(): RegExp { return /^getdate\(\)$/i; }
  protected async CheckRecordRLS(): Promise<boolean> { return true; }
  protected async CheckCreateRLS(): Promise<boolean> { return true; }
  protected async CheckUpdateRLSPostImage(): Promise<boolean> { return true; }
  protected BuildRecordChangeSQL(): null { return null; }
  protected BuildSiblingRecordChangeSQL(): string { return ''; }
}

function makeUser(fields: { ID: string; Name: string; Email: string }): UserInfo {
  const user = new UserInfo();
  user.ID = fields.ID;
  user.Name = fields.Name;
  user.Email = fields.Email;
  return user;
}

class TestableRealtimeBridgeResolver extends RealtimeBridgeResolver {
  public TestUser: UserInfo | undefined = makeUser({
    ID: 'user-owner-1',
    Name: 'Owner',
    Email: 'owner@example.com',
  });

  protected override GetUserFromPayload(): UserInfo | undefined {
    return this.TestUser;
  }
}

describe('RealtimeBridgeResolver cross-instance StopLiveKitAgentRoomSession auth & GetLiveKitRoomTurnState fallback', () => {
  let resolver: TestableRealtimeBridgeResolver;
  let store: InMemoryLiveKitRoomRegistryStore;
  const fakeProvider = new FakeDatabaseProvider();
  const ctx: AppContext = {
    dataSource: new sql.ConnectionPool('Server=localhost;Database=test;User Id=u;Password=p;'),
    dataSources: [],
    providers: [{ provider: fakeProvider, type: 'Read-Write' }],
    userPayload: { email: 'owner@example.com', userRecord: null, sessionId: 'test-session' },
  };

  beforeEach(() => {
    resolver = new TestableRealtimeBridgeResolver();
    store = new InMemoryLiveKitRoomRegistryStore();
    LiveKitRoomRegistryService.Instance.SetStore(store);
    mockState.bridgeRows.clear();
    mockState.lastExtraFilter = '';
    mockState.lastBypassCache = false;
    vi.spyOn(LiveKitAgentRoomCoordinator.Instance, 'GetRoomForBridge').mockReturnValue(undefined);
    vi.spyOn(LiveKitAgentRoomCoordinator.Instance, 'GetRoomTurnState').mockReturnValue(null);
    RoomAuthorizationService.Instance.SetAuthorizerForTesting(undefined);
    RealtimeBridgeResolver.SetCrossInstanceParticipantService(undefined);
  });

  it('fails closed when bridgeID is absent from local coordinator AND missing in DB (never skips AuthorizeRoomAccess)', async () => {
    const authSpy = vi.fn(async () => ({ Authorized: true }));
    RoomAuthorizationService.Instance.SetAuthorizerForTesting(authSpy);

    const removeParticipant = vi.fn(async () => undefined);
    RealtimeBridgeResolver.SetCrossInstanceParticipantService(
      new LiveKitParticipantService({ ServerUrl: 'https://lk.test', ApiKey: 'k', ApiSecret: 's' }, {
        updateParticipant: vi.fn(async () => ({})),
        removeParticipant,
      }),
    );

    const stopped = await resolver.StopLiveKitAgentRoomSession('bridge-does-not-exist', ctx);

    expect(stopped).toBe(false);
    expect(mockState.lastBypassCache).toBe(true);
    expect(authSpy).not.toHaveBeenCalled();
    expect(removeParticipant).not.toHaveBeenCalled();
  });

  it('enforces AuthorizeRoomAccess on Instance B when bridge was started on Instance A and denies unauthorized callers', async () => {
    const saveMock = vi.fn(async () => true);
    mockState.bridgeRows.set('bridge-inst-a', {
      ID: 'bridge-inst-a',
      ExternalConnectionID: 'private-meet-99',
      BotParticipantID: 'agent-bot-99',
      HostInstanceID: 'mjapi-a:4001',
      Status: 'Connected',
      CloseReason: null,
      DisconnectedAt: null,
      Save: saveMock,
    });

    const authSpy = vi.fn(async () => ({ Authorized: false, Reason: 'Not a room participant' }));
    RoomAuthorizationService.Instance.SetAuthorizerForTesting(authSpy);

    const removeParticipant = vi.fn(async () => undefined);
    RealtimeBridgeResolver.SetCrossInstanceParticipantService(
      new LiveKitParticipantService({ ServerUrl: 'https://lk.test', ApiKey: 'k', ApiSecret: 's' }, {
        updateParticipant: vi.fn(async () => ({})),
        removeParticipant,
      }),
    );

    const stopped = await resolver.StopLiveKitAgentRoomSession('bridge-inst-a', ctx);

    expect(stopped).toBe(false);
    expect(authSpy).toHaveBeenCalledWith('private-meet-99', resolver.TestUser, fakeProvider);
    expect(removeParticipant).not.toHaveBeenCalled();
    expect(saveMock).not.toHaveBeenCalled();
  });

  it('evicts bot via RoomServiceClient.removeParticipant, marks bridge Disconnected, and decrements registry count for authorized cross-instance stop', async () => {
    await LiveKitRoomRegistryService.Instance.AdjustSessionBridgeCount('private-meet-99', 'mjapi-a:4001', 2, 'user-owner-1');

    const saveMock = vi.fn(async () => true);
    const bridgeRow = {
      ID: 'bridge-inst-a',
      ExternalConnectionID: 'private-meet-99',
      BotParticipantID: 'agent-bot-99',
      HostInstanceID: 'mjapi-a:4001',
      Status: 'Connected',
      CloseReason: null as string | null,
      DisconnectedAt: null as Date | null,
      Save: saveMock,
    };
    mockState.bridgeRows.set('bridge-inst-a', bridgeRow);

    RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({ Authorized: true }));

    const removeParticipant = vi.fn(async () => undefined);
    RealtimeBridgeResolver.SetCrossInstanceParticipantService(
      new LiveKitParticipantService({ ServerUrl: 'https://lk.test', ApiKey: 'k', ApiSecret: 's' }, {
        updateParticipant: vi.fn(async () => ({})),
        removeParticipant,
      }),
    );

    const stopped = await resolver.StopLiveKitAgentRoomSession('bridge-inst-a', ctx);

    expect(stopped).toBe(true);
    expect(removeParticipant).toHaveBeenCalledWith('private-meet-99', 'agent-bot-99');
    expect(bridgeRow.Status).toBe('Disconnected');
    expect(bridgeRow.CloseReason).toBe('Explicit');
    expect(bridgeRow.DisconnectedAt).toBeInstanceOf(Date);
    expect(saveMock).toHaveBeenCalledTimes(1);

    const registryRow = await LiveKitRoomRegistryService.Instance.GetRoomRecord('private-meet-99');
    expect(registryRow?.SessionBridgeCount).toBe(1);

    // Repeated cross-instance stop on an already-Disconnected bridge must not double-decrement SessionBridgeCount
    const repeatedStop = await resolver.StopLiveKitAgentRoomSession('bridge-inst-a', ctx);
    expect(repeatedStop).toBe(true);
    const registryAfterRepeat = await LiveKitRoomRegistryService.Instance.GetRoomRecord('private-meet-99');
    expect(registryAfterRepeat?.SessionBridgeCount).toBe(1);
  });

  it('falls back to LiveKitRoomRegistry TurnStateJSON on Instance B when local GetRoomTurnState is null', async () => {
    RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({ Authorized: true }));
    await LiveKitRoomRegistryService.Instance.SetTurnState('cross-turn-room', 'mjapi-a:4001', {
      V: 1,
      Room: 'cross-turn-room',
      Holder: 'Sage',
      HumanSpeaking: false,
    });

    const result = await resolver.GetLiveKitRoomTurnState('cross-turn-room', ctx);
    expect(result.Success).toBe(true);
    expect(JSON.parse(result.StateJSON ?? '{}')).toMatchObject({ Room: 'cross-turn-room', Holder: 'Sage' });
  });
});
