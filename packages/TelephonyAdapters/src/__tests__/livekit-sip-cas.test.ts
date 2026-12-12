import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  DEFAULT_EXTENSION_LEASE_TTL_MS,
  InMemoryLiveKitRoomRegistryStore,
  LIVEKIT_SIP_WATCHER_LEASE_KEY,
  LiveKitRoomRegistryService,
  type LiveKitRoomWebhookEvent,
  type LiveKitSipService,
} from '@memberjunction/livekit-room-server';
import { LiveKitSipTelephonyService } from '../telephony/LiveKitSipTelephonyService.js';

function createFakeSipService(): LiveKitSipService {
  return {
    ListRooms: vi.fn(async () => []),
    ListParticipants: vi.fn(async () => []),
    RemoveParticipant: vi.fn(async () => undefined),
    HangUp: vi.fn(async () => undefined),
    IsConfigured: true,
  } as unknown as LiveKitSipService;
}

describe('LiveKit SIP & extension multi-instance CAS leasing via LiveKitRoomRegistry', () => {
  let store: InMemoryLiveKitRoomRegistryStore;
  const user = { ID: '00000000-0000-0000-0000-000000000010', Email: 'sip-runner@example.com' } as UserInfo;
  const provider = {} as IMetadataProvider;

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
