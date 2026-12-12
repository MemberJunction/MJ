import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  ProviderBase,
  UserInfo,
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
} from '@memberjunction/core';
import {
  DEFAULT_EXTENSION_LEASE_TTL_MS,
  InMemoryLiveKitRoomRegistryStore,
  LIVEKIT_SIP_WATCHER_LEASE_KEY,
  LiveKitRoomRegistryService,
  LiveKitSipService,
  type LiveKitRoomWebhookEvent,
  type RoomServiceClientLike,
} from '@memberjunction/livekit-room-server';
import { LiveKitSipTelephonyService } from '../telephony/LiveKitSipTelephonyService.js';

class TestMetadataProvider extends ProviderBase {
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
  protected async GetCurrentUser(): Promise<UserInfo> { return new UserInfo(); }
  public async GetRecordDependencies(): Promise<RecordDependency[]> { return []; }
  public async GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { return { Status: 'Success', PotentialDuplicateResult: [] }; }
  public async MergeRecords(): Promise<RecordMergeResult> { return { Success: true, OverallStatus: 'Success', RecordStatus: [] }; }
  public async GetDatasetByName(): Promise<DatasetResultType> { throw new Error('not used'); }
  public async GetDatasetStatusByName(): Promise<DatasetStatusResultType> { throw new Error('not used'); }
  public async CreateTransactionGroup(): Promise<TransactionGroupBase> { throw new Error('not used'); }
}

function createFakeSipService(): LiveKitSipService {
  const rooms: RoomServiceClientLike = {
    listRooms: vi.fn(async () => []),
    listParticipants: vi.fn(async () => []),
    removeParticipant: vi.fn(async () => undefined),
  };
  return new LiveKitSipService({ ServerUrl: 'https://lk.test', ApiKey: 'k', ApiSecret: 's' }, undefined, rooms);
}

function makeUser(fields: { ID: string; Email: string }): UserInfo {
  const user = new UserInfo();
  user.ID = fields.ID;
  user.Email = fields.Email;
  return user;
}

describe('LiveKit SIP & extension multi-instance CAS leasing via LiveKitRoomRegistry', () => {
  let store: InMemoryLiveKitRoomRegistryStore;
  const user = makeUser({ ID: '00000000-0000-0000-0000-000000000010', Email: 'sip-runner@example.com' });
  const provider: IMetadataProvider = new TestMetadataProvider();

  beforeEach(() => {
    store = new InMemoryLiveKitRoomRegistryStore();
    LiveKitRoomRegistryService.Instance.SetStore(store);
  });

  it('prevents split-brain duplicate SIP room claims across two MJAPI instances and allows takeover after release', async () => {
    const svcA = new LiveKitSipTelephonyService(
      { roomPrefix: 'call-' },
      { sip: createFakeSipService(), registry: LiveKitRoomRegistryService.Instance, instanceId: 'mjapi-a:4001' },
    );
    const svcB = new LiveKitSipTelephonyService(
      { roomPrefix: 'call-' },
      { sip: createFakeSipService(), registry: LiveKitRoomRegistryService.Instance, instanceId: 'mjapi-b:4001' },
    );

    const [winA, winB] = await Promise.all([
      svcA.ClaimRoom('call-inbound-777', user, provider),
      svcB.ClaimRoom('call-inbound-777', user, provider),
    ]);

    expect([winA, winB].filter(Boolean)).toHaveLength(1);
    const winner = winA ? 'mjapi-a:4001' : 'mjapi-b:4001';
    const loserSvc = winA ? svcB : svcA;
    const winnerSvc = winA ? svcA : svcB;

    const record = await LiveKitRoomRegistryService.Instance.GetRoomRecord('call-inbound-777', user, provider);
    expect(record?.SipClaimedBy).toBe(winner);

    // Same loser tries HandleWebhookEvent while winner holds lease -> rejected as already handled
    const loserRes = await loserSvc.HandleWebhookEvent(
      {
        Event: 'participant_joined',
        RoomName: 'call-inbound-777',
        ParticipantIdentity: 'sip_+15551234',
        IsSipParticipant: true,
        CallerNumber: '+15551234',
        DialedNumber: '+18005550100',
      } as LiveKitRoomWebhookEvent,
      user,
      provider,
    );
    expect(loserRes).toEqual({ accepted: false, reason: 'already handled' });

    // Winner finishes room -> releases CAS claim so another instance can claim if a future call uses the room
    await winnerSvc.HandleWebhookEvent(
      { Event: 'room_finished', RoomName: 'call-inbound-777', ParticipantIdentity: '', IsSipParticipant: false },
      user,
      provider,
    );

    const afterRelease = await LiveKitRoomRegistryService.Instance.GetRoomRecord('call-inbound-777', user, provider);
    expect(afterRelease?.SipClaimedBy).toBeNull();

    const reclaimedByB = await loserSvc.ClaimRoom('call-inbound-777', user, provider);
    expect(reclaimedByB).toBe(true);
  });

  it('enforces exclusive extension watcher leadership lease across instances with TTL failover', async () => {
    const acquiredA = await LiveKitRoomRegistryService.Instance.TryAcquireWatcherLease('mjapi-ext-a', user, {
      leaseKey: LIVEKIT_SIP_WATCHER_LEASE_KEY,
      leaseTtlMs: DEFAULT_EXTENSION_LEASE_TTL_MS,
      provider,
    });
    expect(acquiredA).toBe(true);

    const acquiredB = await LiveKitRoomRegistryService.Instance.TryAcquireWatcherLease('mjapi-ext-b', user, {
      leaseKey: LIVEKIT_SIP_WATCHER_LEASE_KEY,
      leaseTtlMs: DEFAULT_EXTENSION_LEASE_TTL_MS,
      provider,
    });
    expect(acquiredB).toBe(false);

    expect(
      await LiveKitRoomRegistryService.Instance.RenewWatcherLease('mjapi-ext-b', user, {
        leaseKey: LIVEKIT_SIP_WATCHER_LEASE_KEY,
        provider,
      }),
    ).toBe(false);

    await LiveKitRoomRegistryService.Instance.ReleaseWatcherLease('mjapi-ext-a', user, {
      leaseKey: LIVEKIT_SIP_WATCHER_LEASE_KEY,
      provider,
    });

    const acquiredBAfterRelease = await LiveKitRoomRegistryService.Instance.TryAcquireWatcherLease('mjapi-ext-b', user, {
      leaseKey: LIVEKIT_SIP_WATCHER_LEASE_KEY,
      leaseTtlMs: DEFAULT_EXTENSION_LEASE_TTL_MS,
      provider,
    });
    expect(acquiredBAfterRelease).toBe(true);
  });
});
