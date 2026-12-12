import '../../../MJServer/node_modules/reflect-metadata/Reflect.js';

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '../../../MJCore/dist/index.js';
import {
  HandleLiveKitWebhookHttp,
  HTTP_STATUS_OK,
  InMemoryLiveKitRoomRegistryStore,
  LiveKitAgentRoomCoordinator,
  LiveKitParticipantService,
  LiveKitRoomRegistryService,
  LiveKitWebhookDispatcher,
  LiveKitWebhookParser,
  RoomAuthorizationService,
  type LiveKitWebhookHttpResponse,
} from '../../../LiveKitRoomServer/dist/index.js';
import { LiveKitSipTelephonyService } from '../../../TelephonyAdapters/dist/telephony/LiveKitSipTelephonyService.js';
import { RealtimeBridgeResolver } from '../../../MJServer/dist/resolvers/RealtimeBridgeResolver.js';
import { countLiveKitRoomRegistryWorldRecords, LIVEKIT_ROOM_REGISTRY_WORLD } from '../../world/livekit-room-registry-world.mjs';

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

    const hostUser = {
      ID: LIVEKIT_ROOM_REGISTRY_WORLD.Users[0].ID,
      Name: LIVEKIT_ROOM_REGISTRY_WORLD.Users[0].Name,
      Email: LIVEKIT_ROOM_REGISTRY_WORLD.Users[0].Email,
    } as UserInfo;
    const provider = {} as IMetadataProvider;

    const noopSip = {
      ListRooms: vi.fn(async () => []),
      ListParticipants: vi.fn(async () => []),
      RemoveParticipant: vi.fn(async () => undefined),
      HangUp: vi.fn(async () => undefined),
      IsConfigured: true,
    } as unknown as ConstructorParameters<typeof LiveKitSipTelephonyService>[1]['sip'];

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
    const turnResult = await resolverB.GetLiveKitRoomTurnState(LIVEKIT_ROOM_REGISTRY_WORLD.Rooms[1].RoomName, {
      providers: [],
      userPayload: { email: hostUser.Email },
    } as never);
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
