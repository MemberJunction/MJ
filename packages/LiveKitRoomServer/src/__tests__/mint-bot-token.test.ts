import { describe, expect, it, vi } from 'vitest';
import type { IRealtimeSession } from '@memberjunction/ai';
import { AIBridgeEngine, type BridgeOps } from '@memberjunction/ai-bridge-server';
import { LiveKitAgentRoomCoordinator } from '../livekit-agent-room-coordinator';
import { LiveKitParticipantService, type ParticipantUpdateClientLike } from '../livekit-participant-service';
import { LiveKitTokenService } from '../livekit-token-service';

const CONFIG = {
  ServerUrl: 'wss://livekit.example.com',
  ApiKey: 'devkey-1234567890abcdef',
  ApiSecret: 'devsecret-1234567890abcdef1234567890abcdef',
};

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const [, body] = jwt.split('.');
  return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('LiveKit server protocol & D7/E2EE/Mute security (F3, F4, F5 repro-first)', () => {
  it('selectively grants canUpdateOwnMetadata:true ONLY to bot/agent tokens (D7) and locks down humans/hosts', async () => {
    const svc = new LiveKitTokenService(CONFIG);
    const bot = decodeJwtPayload((await svc.MintBotToken('room-d7', 'agent-1', 'Sage', { 'lk.agent.state': 'initializing' })).Token);
    expect((bot.video as Record<string, unknown>).canUpdateOwnMetadata).toBe(true);

    const participant = decodeJwtPayload((await svc.MintClientToken('room-d7', 'user-1', 'Ada')).Token);
    expect((participant.video as Record<string, unknown>).canUpdateOwnMetadata).toBeUndefined();

    const host = decodeJwtPayload((await svc.MintToken({ RoomName: 'room-d7', Identity: 'host-1', DisplayName: 'Host', Role: 'host' })).Token);
    expect((host.video as Record<string, unknown>).canUpdateOwnMetadata).toBeUndefined();
  });

  it('refuses MintBotToken and StartAgentRoomSession when the room uses E2EE (F4)', async () => {
    const svc = new LiveKitTokenService(CONFIG);
    await expect(
      svc.MintBotToken('e2ee-room', 'agent-1', 'Sage', undefined, { E2EEEnabled: true }),
    ).rejects.toThrow(/E2EE/i);

    const coordinator = LiveKitAgentRoomCoordinator.Instance;

    const fakeSessionFactory = vi.fn(async () => ({}) as IRealtimeSession);
    const fakeBridgeOps: Pick<BridgeOps, 'Config' | 'ProviderByDriverClass' | 'StartBridgeSession' | 'EndBridgeSession'> = {
      Config: vi.fn(async () => undefined),
      ProviderByDriverClass: vi.fn(() => undefined),
      StartBridgeSession: vi.fn(),
      EndBridgeSession: vi.fn(async () => undefined),
    };
    const updateParticipant: ParticipantUpdateClientLike['updateParticipant'] = vi.fn(async () => ({}) as never);
    const listRooms: NonNullable<ParticipantUpdateClientLike['listRooms']> = vi.fn(async () => [
      { name: 'e2ee-secret-room', metadata: JSON.stringify({ e2eeEnabled: true }) } as never,
    ]);
    const fakeParticipantSvc = new LiveKitParticipantService(CONFIG, { updateParticipant, listRooms });

    coordinator.SetSessionFactory(fakeSessionFactory);
    coordinator.SetTokenService(svc);
    coordinator.SetBridgeOps(fakeBridgeOps as BridgeOps);
    coordinator.SetParticipantService(fakeParticipantSvc);

    try {
      // Simulate active LiveKit provider so E2EE gate specifically rejects it before opening model session
      vi.mocked(fakeBridgeOps.ProviderByDriverClass).mockReturnValue({
        ID: 'prov-1',
        Name: 'LiveKit',
        DriverClass: 'LiveKitBridge',
      } as ReturnType<BridgeOps['ProviderByDriverClass']>);

      await expect(
        coordinator.StartAgentRoomSession({
          AgentSessionID: 'sess-e2ee-1',
          RoomName: 'e2ee-secret-room',
          AgentName: 'Sage',
        }),
      ).rejects.toThrow(/E2EE|end-to-end/i);
      // Session factory should NOT even be called when room is E2EE
      expect(fakeSessionFactory).not.toHaveBeenCalled();

      await expect(
        coordinator.StartAgentRoomSession({
          AgentSessionID: 'sess-e2ee-2',
          RoomName: 'plain-name-with-e2ee-flag',
          E2EEEnabled: true,
        }),
      ).rejects.toThrow(/E2EE|end-to-end/i);
    } finally {
      coordinator.SetBridgeOps(AIBridgeEngine.Instance);
      coordinator.SetTokenService(new LiveKitTokenService());
    }
  });

  it('mutes a participant audio track server-side via RoomServiceClient.mutePublishedTrack (F5)', async () => {
    const mutePublishedTrack = vi.fn(async () => ({ sid: 'TR_MIC_1', muted: true }) as never);
    const getParticipant = vi.fn(async () => ({
      identity: 'user-alice',
      tracks: [
        { sid: 'TR_CAM_1', type: 1 /* VIDEO */, source: 1 /* CAMERA */ },
        { sid: 'TR_MIC_1', type: 0 /* AUDIO */, source: 2 /* MICROPHONE */ },
      ],
    }) as never);

    const svc = new LiveKitParticipantService(CONFIG, {
      updateParticipant: vi.fn(async () => ({}) as never),
      mutePublishedTrack,
      getParticipant,
    });

    const result = await svc.MuteParticipantAudio('room-42', 'user-alice', true);
    expect(result.Success).toBe(true);
    expect(getParticipant).toHaveBeenCalledWith('room-42', 'user-alice');
    expect(mutePublishedTrack).toHaveBeenCalledWith('room-42', 'user-alice', 'TR_MIC_1', true);
  });
});
