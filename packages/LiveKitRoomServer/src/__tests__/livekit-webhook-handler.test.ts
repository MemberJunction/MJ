import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EgressStatus, ParticipantInfo } from 'livekit-server-sdk';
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
  BuildCompactTurnSnapshot,
  DatabaseLiveKitRoomRegistryStore,
  HandleLiveKitWebhookHttp,
  HTTP_STATUS_BAD_REQUEST,
  HTTP_STATUS_OK,
  HTTP_STATUS_UNAUTHORIZED,
  InMemoryLiveKitRoomRegistryStore,
  LIVEKIT_TURN_ATTRIBUTE_KEY,
  LiveKitAgentRoomCoordinator,
  LiveKitParticipantService,
  LiveKitRoomRegistryService,
  LiveKitWebhookDispatcher,
  LiveKitWebhookParser,
  SerializeCompactTurnSnapshot,
  type LiveKitSqlCapableProvider,
  type LiveKitSqlParam,
  type LiveKitSqlRow,
  type LiveKitWebhookHttpResponse,
  type LiveKitWebhookResponsePayload,
  type ParticipantUpdateClientLike,
  type WebhookReceiverLike,
} from '../index';

function createResponseDouble(): {
  res: LiveKitWebhookHttpResponse;
  statusCode: () => number;
  jsonBody: () => LiveKitWebhookResponsePayload | undefined;
} {
  let code = 0;
  let body: LiveKitWebhookResponsePayload | undefined;
  const res: LiveKitWebhookHttpResponse = {
    status(nextCode: number) {
      code = nextCode;
      return res;
    },
    json(payload: LiveKitWebhookResponsePayload) {
      body = payload;
      return res;
    },
  };
  return {
    res,
    statusCode: () => code,
    jsonBody: () => body,
  };
}

describe('LiveKit webhook handler & mj.turn snapshot push', () => {
  let store: InMemoryLiveKitRoomRegistryStore;

  beforeEach(() => {
    store = new InMemoryLiveKitRoomRegistryStore();
    LiveKitRoomRegistryService.Instance.SetStore(store);
    LiveKitWebhookDispatcher.Instance.ResetForTesting();
  });

  it('rejects invalid WebhookReceiver signatures with HTTP 401 and dispatches nothing', async () => {
    const sipHandler = vi.fn();
    LiveKitWebhookDispatcher.Instance.SetSipHandler(sipHandler);

    const rejectingReceiver: WebhookReceiverLike = {
      receive: vi.fn(async () => {
        throw new Error('invalid JWT signature');
      }),
    };
    const parser = new LiveKitWebhookParser(undefined, rejectingReceiver);
    const { res, statusCode, jsonBody } = createResponseDouble();

    const accepted = await HandleLiveKitWebhookHttp(
      {
        body: Buffer.from('{"event":"room_started"}'),
        headers: { authorization: 'Bearer forged' },
      },
      res,
      { Parser: parser, DispatchAsync: false },
    );

    expect(accepted).toBe(false);
    expect(statusCode()).toBe(HTTP_STATUS_UNAUTHORIZED);
    expect(jsonBody()).toMatchObject({ error: expect.stringMatching(/signature/i) });
    expect(sipHandler).not.toHaveBeenCalled();
  });

  it('rejects non-raw JSON bodies with HTTP 400 so signature verification is never bypassed', async () => {
    const parser = new LiveKitWebhookParser(undefined, {
      receive: vi.fn(async () => ({ event: 'room_started' })),
    });
    const { res, statusCode } = createResponseDouble();

    const accepted = await HandleLiveKitWebhookHttp(
      { body: { alreadyParsed: true }, headers: { authorization: 'Bearer ok' } },
      res,
      { Parser: parser, DispatchAsync: false },
    );

    expect(accepted).toBe(false);
    expect(statusCode()).toBe(HTTP_STATUS_BAD_REQUEST);
  });

  it('responds 200 immediately before slow downstream async dispatch finishes', async () => {
    let releaseHandler!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });
    const listenerDone = vi.fn();
    LiveKitWebhookDispatcher.Instance.AddListener('slow', async () => {
      await gate;
      listenerDone();
    });

    const parser = new LiveKitWebhookParser(undefined, {
      receive: vi.fn(async () => ({ id: 'evt-fast-1', event: 'room_started', room: { name: 'room-fast' } })),
    });
    const { res, statusCode, jsonBody } = createResponseDouble();

    const ok = await HandleLiveKitWebhookHttp(
      { body: '{"event":"room_started"}', headers: { authorization: 'Bearer valid' } },
      res,
      { Parser: parser, DispatchAsync: true },
    );

    expect(ok).toBe(true);
    expect(statusCode()).toBe(HTTP_STATUS_OK);
    expect(jsonBody()).toEqual({ received: true, event: 'room_started', eventId: 'evt-fast-1' });
    expect(listenerDone).not.toHaveBeenCalled();

    releaseHandler();
    await new Promise((r) => setTimeout(r, 10));
    expect(listenerDone).toHaveBeenCalledTimes(1);
  });

  it('dispatches egress_ended idempotently (including across instances) via RegisterMeetingRecordingFile hook', async () => {
    const registerCalls: Array<{ EgressID: string; RoomName: string; Location?: string }> = [];
    LiveKitWebhookDispatcher.Instance.SetEgressEndedHandler(async (_ev, egress) => {
      registerCalls.push({
        EgressID: egress.EgressID,
        RoomName: egress.RoomName,
        Location: egress.OutputLocation,
      });
      return { Success: true, RecordingFileID: 'file-uuid-1', ConversationID: 'convo-uuid-1' };
    });

    const parser = new LiveKitWebhookParser(undefined, {
      receive: vi.fn(async () => ({
        id: 'evt-egress-1',
        event: 'egress_ended',
        room: { name: 'meet-room-42' },
        egressInfo: {
          egressId: 'EG_123',
          roomName: 'meet-room-42',
          status: EgressStatus.EGRESS_COMPLETE,
          fileResults: [{ location: 's3://mj-recordings/meet-room-42.mp4', size: 4096, duration: 15_000_000_000 }],
        },
      })),
    });

    // First delivery on Instance A
    const r1 = createResponseDouble();
    await HandleLiveKitWebhookHttp(
      { body: Buffer.from('{}'), headers: { authorization: 'Bearer valid' } },
      r1.res,
      { Parser: parser, DispatchAsync: false },
    );

    // Simulate duplicate webhook delivery arriving on Instance B (new event ID, local dispatcher cache reset, shared DB store)
    LiveKitWebhookDispatcher.Instance.ResetForTesting();
    LiveKitWebhookDispatcher.Instance.SetEgressEndedHandler(async (_ev, egress) => {
      registerCalls.push({
        EgressID: egress.EgressID,
        RoomName: egress.RoomName,
        Location: egress.OutputLocation,
      });
      return { Success: true, RecordingFileID: 'file-uuid-1', ConversationID: 'convo-uuid-1' };
    });

    const parserRetry = new LiveKitWebhookParser(undefined, {
      receive: vi.fn(async () => ({
        id: 'evt-egress-2-retry',
        event: 'egress_ended',
        room: { name: 'meet-room-42' },
        egressInfo: {
          egressId: 'EG_123',
          roomName: 'meet-room-42',
          status: EgressStatus.EGRESS_COMPLETE,
          fileResults: [{ location: 's3://mj-recordings/meet-room-42.mp4' }],
        },
      })),
    });
    const r2 = createResponseDouble();
    await HandleLiveKitWebhookHttp(
      { body: Buffer.from('{}'), headers: { authorization: 'Bearer valid' } },
      r2.res,
      { Parser: parserRetry, DispatchAsync: false },
    );

    expect(registerCalls).toHaveLength(1);
    expect(registerCalls[0]).toEqual({
      EgressID: 'EG_123',
      RoomName: 'meet-room-42',
      Location: 's3://mj-recordings/meet-room-42.mp4',
    });

    const stored = await LiveKitRoomRegistryService.Instance.GetRoomRecord('meet-room-42');
    const parsedState = JSON.parse(stored?.RoomStateJSON ?? '{}') as { LastEgress?: { Status: string; RecordingFileID?: string } };
    expect(parsedState.LastEgress?.Status).toBe('completed');
    expect(parsedState.LastEgress?.RecordingFileID).toBe('file-uuid-1');
  });

  it('records failed egress_ended outcome into LiveKitRoomRegistry without throwing', async () => {
    const parser = new LiveKitWebhookParser(undefined, {
      receive: vi.fn(async () => ({
        id: 'evt-egress-fail',
        event: 'egress_ended',
        room: { name: 'meet-room-fail' },
        egressInfo: {
          egressId: 'EG_FAIL',
          roomName: 'meet-room-fail',
          status: EgressStatus.EGRESS_FAILED,
          error: 'S3 credentials missing',
        },
      })),
    });

    const { res, statusCode } = createResponseDouble();
    await HandleLiveKitWebhookHttp(
      { body: '{}', headers: { authorization: 'Bearer valid' } },
      res,
      { Parser: parser, DispatchAsync: false },
    );

    expect(statusCode()).toBe(HTTP_STATUS_OK);
    const stored = await LiveKitRoomRegistryService.Instance.GetRoomRecord('meet-room-fail');
    const parsedState = JSON.parse(stored?.RoomStateJSON ?? '{}') as { LastEgress?: { Status: string; Error?: string } };
    expect(parsedState.LastEgress).toMatchObject({ Status: 'failed', Error: 'S3 credentials missing' });
  });

  it.each([
    { name: 'failed', status: EgressStatus.EGRESS_FAILED },
    { name: 'completed', status: EgressStatus.EGRESS_COMPLETE },
  ])('runs the egress handler once and stores no second outcome when the $name outcome cannot be stored', async ({ name, status }) => {
    const record = vi.spyOn(store, 'RecordEgressOutcome').mockRejectedValueOnce(new Error('room state write lost'));
    const handler = vi.fn(async () => ({ Success: true }));
    LiveKitWebhookDispatcher.Instance.SetEgressEndedHandler(handler);
    const parser = new LiveKitWebhookParser(undefined, {
      receive: vi.fn(async () => ({
        id: `evt-store-${name}`,
        event: 'egress_ended',
        room: { name: 'meet-room-store' },
        egressInfo: { egressId: `EG_STORE_${name}`, roomName: 'meet-room-store', status },
      })),
    });

    await HandleLiveKitWebhookHttp(
      { body: '{}', headers: { authorization: 'Bearer valid' } },
      createResponseDouble().res,
      { Parser: parser, DispatchAsync: false },
    );

    expect(handler).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('pushes compact mj.turn attribute snapshot via ParticipantService and removes participants on cross-instance stop', async () => {
    const updateParticipant = vi.fn(async (room: string, identity: string) => new ParticipantInfo({ identity, name: room }));
    const removeParticipant = vi.fn(async () => undefined);
    const fakeClient: ParticipantUpdateClientLike = {
      updateParticipant,
      removeParticipant,
    };
    const svc = new LiveKitParticipantService({ ServerUrl: 'https://lk.test', ApiKey: 'k', ApiSecret: 's' }, fakeClient);

    const compact = BuildCompactTurnSnapshot({
      RoomName: 'turn-room-1',
      FloorHolderName: 'Sage',
      HumanSpeaking: true,
      UpdatedAt: '2026-12-12T12:00:00.000Z',
    });
    const serialized = SerializeCompactTurnSnapshot(compact);
    expect(serialized).toContain('"Holder":"Sage"');

    const updateRes = await svc.SetParticipantTurnSnapshot('turn-room-1', 'agent-sage', compact);
    expect(updateRes.Success).toBe(true);
    expect(updateParticipant).toHaveBeenCalledWith('turn-room-1', 'agent-sage', {
      attributes: { [LIVEKIT_TURN_ATTRIBUTE_KEY]: serialized },
    });

    const removeRes = await svc.RemoveParticipant('turn-room-1', 'agent-sage');
    expect(removeRes.Success).toBe(true);
    expect(removeParticipant).toHaveBeenCalledWith('turn-room-1', 'agent-sage');

    // Coordinator pushes mj.turn snapshot + persists TurnStateJSON when turn snapshot exists
    LiveKitAgentRoomCoordinator.Instance.SetParticipantService(svc);
    LiveKitAgentRoomCoordinator.Instance.SetTurnStateSource(() => ({
      RoomId: 'turn-room-1',
      AgentSessionIds: ['AS-1'],
      FacilitatorAgentSessionId: null,
      FloorHolderAgentSessionId: 'AS-1',
      FloorHeldSinceMs: 1000,
      HumanSpeaking: false,
      Agents: [
        {
          AgentSessionID: 'AS-1',
          SessionBridgeID: 'BR-1',
          Names: ['Sage'],
          TurnMode: 'Active',
          Addressing: 'ModelSide',
          FullDuplex: false,
        },
      ],
    }));

    await LiveKitAgentRoomCoordinator.Instance.PublishRoomTurnSnapshot('turn-room-1', 'agent-sage');
    expect(updateParticipant).toHaveBeenCalledTimes(2);
    const persistedTurn = await LiveKitRoomRegistryService.Instance.GetTurnState<{ FloorHolderAgentSessionId: string }>('turn-room-1');
    expect(persistedTurn?.FloorHolderAgentSessionId).toBe('AS-1');
  });

  it('retries TryMarkEgressProcessed CAS when a concurrent writer updates a different egress ID', async () => {
    let roomStateJson: string | null = null;
    let simulatedRaceDone = false;
    const storeDb = new DatabaseLiveKitRoomRegistryStore();

    class MockPgSqlProvider extends ProviderBase implements LiveKitSqlCapableProvider {
      public override get PlatformKey(): 'postgresql' { return 'postgresql'; }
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
      protected async InternalExecuteQueryFromSpec(): Promise<RunQueryResult> { return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }; }
      protected async GetCurrentUser(): Promise<UserInfo> { throw new Error('not used'); }
      public async GetRecordDependencies(): Promise<RecordDependency[]> { return []; }
      public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { return { Status: 'Success', PotentialDuplicateResult: [] }; }
      public async MergeRecords(): Promise<RecordMergeResult> { return { Success: true, OverallStatus: 'Success', RecordStatus: [] }; }
      public async GetDatasetByName(): Promise<DatasetResultType> { throw new Error('not used'); }
      public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> { throw new Error('not used'); }
      public async CreateTransactionGroup(): Promise<TransactionGroupBase> { throw new Error('not used'); }

      public async ExecuteSQL<T = LiveKitSqlRow>(query: string, params: LiveKitSqlParam[] = []): Promise<T[]> {
        if (query.startsWith('SELECT')) {
          return (roomStateJson === null
            ? []
            : [{ ID: 'row-1', RoomName: String(params[0]), SessionBridgeCount: 0, RoomStateJSON: roomStateJson, UpdatedAt: new Date() }]) as T[];
        }
        if (query.startsWith('INSERT INTO')) {
          if (!simulatedRaceDone) {
            simulatedRaceDone = true;
            // Concurrent writer inserts a DIFFERENT egress ID first, triggering 23505 unique conflict
            roomStateJson = JSON.stringify({ ProcessedEgressIDs: ['EG_OTHER'] });
            throw new Error('duplicate key value violates unique constraint (23505)');
          }
          roomStateJson = String(params[1]);
          return [{ ID: 'row-1' }] as T[];
        }
        if (query.startsWith('UPDATE')) {
          const nextJson = String(params[1]);
          const prevJson = params[2] as string | null;
          if (roomStateJson === prevJson) {
            roomStateJson = nextJson;
            return [{ ID: 'row-1' }] as T[];
          }
          return [];
        }
        return [];
      }
    }

    const mockSqlProvider = new MockPgSqlProvider();
    const firstClaim = await storeDb.TryMarkEgressProcessed('race-room', 'EG_TARGET', undefined, mockSqlProvider);
    expect(firstClaim).toBe(true);
    expect(JSON.parse(roomStateJson ?? '{}')).toEqual({ ProcessedEgressIDs: ['EG_OTHER', 'EG_TARGET'] });

    const duplicateClaim = await storeDb.TryMarkEgressProcessed('race-room', 'EG_TARGET', undefined, mockSqlProvider);
    expect(duplicateClaim).toBe(false);
  });
});
