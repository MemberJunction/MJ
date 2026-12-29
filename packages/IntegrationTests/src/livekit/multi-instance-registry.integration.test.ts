import '../../../MJServer/node_modules/reflect-metadata/Reflect.js';

import { describe, it, expect, beforeEach, vi } from 'vitest';
import sql from '../../../SQLServerDataProvider/node_modules/mssql/index.js';
import {
  DatabaseProviderBase,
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
  type RunViewResult,
  type SaveSQLResult,
  type ScoredCandidate,
  type TransactionGroupBase,
} from '../../../MJCore/dist/index.js';
import {
  HandleLiveKitWebhookHttp,
  HTTP_STATUS_OK,
  InMemoryLiveKitRoomRegistryStore,
  LiveKitAgentRoomCoordinator,
  LiveKitParticipantService,
  LiveKitRoomRegistryService,
  LiveKitSipService,
  LiveKitWebhookDispatcher,
  LiveKitWebhookParser,
  RoomAuthorizationService,
  type LiveKitWebhookHttpResponse,
  type RoomServiceClientLike,
} from '../../../LiveKitRoomServer/dist/index.js';
import { LiveKitSipTelephonyService } from '../../../TelephonyAdapters/dist/telephony/LiveKitSipTelephonyService.js';
import { RealtimeBridgeResolver } from '../../../MJServer/dist/resolvers/RealtimeBridgeResolver.js';
import type { AppContext } from '../../../MJServer/dist/types.js';
import { countLiveKitRoomRegistryWorldRecords, LIVEKIT_ROOM_REGISTRY_WORLD } from '../../world/livekit-room-registry-world.mjs';

class TestDatabaseProvider extends DatabaseProviderBase {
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

function createResponseCapture(): { res: LiveKitWebhookHttpResponse; status: () => number } {
  let code = 0;
  const res: LiveKitWebhookHttpResponse = {
    status(c: number) {
      code = c;
      return res;
    },
    json() {
      return res;
    },
  };
  return { res, status: () => code };
}

describe('Two-MJAPI multi-instance LiveKitRoomRegistry simulation', () => {
  let sharedStore: InMemoryLiveKitRoomRegistryStore;

  beforeEach(() => {
    sharedStore = new InMemoryLiveKitRoomRegistryStore();
    LiveKitRoomRegistryService.Instance.SetStore(sharedStore);
    LiveKitWebhookDispatcher.Instance.ResetForTesting();
    RoomAuthorizationService.Instance.SetAuthorizerForTesting(undefined);
    RealtimeBridgeResolver.SetCrossInstanceParticipantService(undefined);
  });

  it('verifies realistic multi-entity world density and simulated two-MJAPI CAS, webhook, and cross-instance auth flows', async () => {
    expect(countLiveKitRoomRegistryWorldRecords()).toBeGreaterThanOrEqual(15);

    const hostUser = new UserInfo();
    hostUser.ID = LIVEKIT_ROOM_REGISTRY_WORLD.Users[0].ID;
    hostUser.Name = LIVEKIT_ROOM_REGISTRY_WORLD.Users[0].Name;
    hostUser.Email = LIVEKIT_ROOM_REGISTRY_WORLD.Users[0].Email;
    const provider = new TestDatabaseProvider();

    const roomsClient: RoomServiceClientLike = {
      listRooms: vi.fn(async () => []),
      listParticipants: vi.fn(async () => []),
      removeParticipant: vi.fn(async () => undefined),
    };
    const noopSip = new LiveKitSipService({ ServerUrl: 'https://lk.test', ApiKey: 'k', ApiSecret: 's' }, undefined, roomsClient);

    const svcA = new LiveKitSipTelephonyService(
      { roomPrefix: 'call-' },
      { sip: noopSip, registry: LiveKitRoomRegistryService.Instance, instanceId: LIVEKIT_ROOM_REGISTRY_WORLD.Instances[0].HostInstanceID },
    );
    const svcB = new LiveKitSipTelephonyService(
      { roomPrefix: 'call-' },
      { sip: noopSip, registry: LiveKitRoomRegistryService.Instance, instanceId: LIVEKIT_ROOM_REGISTRY_WORLD.Instances[1].HostInstanceID },
    );

    const sipRoom = LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[0].RoomName;
    const [aWon, bWon] = await Promise.all([svcA.ClaimRoom(sipRoom, hostUser, provider), svcB.ClaimRoom(sipRoom, hostUser, provider)]);
    expect([aWon, bWon].filter(Boolean)).toHaveLength(1);

    // Push mj.turn from Instance A and observe fallback read from Instance B
    await LiveKitRoomRegistryService.Instance.SetTurnState(
      LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[1].RoomName,
      LIVEKIT_ROOM_REGISTRY_WORLD.Instances[0].HostInstanceID,
      { V: 1, Room: LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[1].RoomName, Holder: 'Sage', HumanSpeaking: false },
      hostUser,
      provider,
    );
    RoomAuthorizationService.Instance.SetAuthorizerForTesting(async () => ({ Authorized: true }));
    const resolverB = new (class extends RealtimeBridgeResolver {
      protected override GetUserFromPayload(): UserInfo | undefined {
        return hostUser;
      }
    })();
    vi.spyOn(LiveKitAgentRoomCoordinator.Instance, 'GetRoomTurnState').mockReturnValue(null);
    const ctx: AppContext = {
      dataSource: new sql.ConnectionPool('Server=localhost;Database=test;User Id=u;Password=p;'),
      dataSources: [],
      providers: [{ provider, type: 'Read-Write' }],
      userPayload: { email: hostUser.Email, userRecord: null, sessionId: 'test-session' },
    };
    const turnResult = await resolverB.GetLiveKitRoomTurnState(LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[1].RoomName, ctx);
    expect(turnResult.Success).toBe(true);
    expect(JSON.parse(turnResult.StateJSON ?? '{}')).toMatchObject({ Holder: 'Sage' });

    // Idempotent egress_ended across two webhook deliveries sharing DB store
    const registered = vi.fn(async () => ({ Success: true, RecordingFileID: 'file-1', ConversationID: 'conv-1' }));
    LiveKitWebhookDispatcher.Instance.SetEgressEndedHandler(registered);

    const capture = createResponseCapture();
    const parser = new LiveKitWebhookParser(undefined, {
      receive: vi.fn(async () => ({
        id: 'evt-int-1',
        event: 'egress_ended',
        room: { name: LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[2].RoomName },
        egressInfo: {
          egressId: 'EG_INT_99',
          roomName: LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[2].RoomName,
          status: 3,
          fileResults: [{ location: 's3://recordings/eg_int_99.mp4' }],
        },
      })),
    });

    await HandleLiveKitWebhookHttp({ body: Buffer.from('{}'), headers: { authorization: 'Bearer valid' } }, capture.res, {
      Parser: parser,
      DispatchAsync: false,
    });
    expect(capture.status()).toBe(HTTP_STATUS_OK);

    // Instance B receives retry -> suppressed idempotently via LiveKitRoomRegistry
    LiveKitWebhookDispatcher.Instance.ResetForTesting();
    LiveKitWebhookDispatcher.Instance.SetEgressEndedHandler(registered);
    await HandleLiveKitWebhookHttp(
      { body: Buffer.from('{}'), headers: { authorization: 'Bearer valid' } },
      createResponseCapture().res,
      {
        Parser: new LiveKitWebhookParser(undefined, {
          receive: vi.fn(async () => ({
            id: 'evt-int-2',
            event: 'egress_ended',
            room: { name: LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[2].RoomName },
            egressInfo: {
              egressId: 'EG_INT_99',
              roomName: LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[2].RoomName,
              status: 3,
              fileResults: [{ location: 's3://recordings/eg_int_99.mp4' }],
            },
          })),
        }),
        DispatchAsync: false,
      },
    );
    expect(registered).toHaveBeenCalledTimes(1);

    // Unused import check safeguard for LiveKitParticipantService
    expect(LiveKitParticipantService).toBeDefined();
  });
});
