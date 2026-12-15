import { describe, it, expect, vi } from 'vitest';
import { ParticipantInfo, TwirpError } from 'livekit-server-sdk';
import { LiveKitParticipantService, type ParticipantUpdateClientLike } from '../livekit-participant-service';

const CONFIG = { ServerUrl: 'wss://test.livekit.cloud', ApiKey: 'devkey', ApiSecret: 'devsecretdevsecretdevsecret123456' };

/** A room service client that records each update, or fails with the given error. */
function makeClient(failWith?: Error) {
  const updateParticipant = vi.fn(async (room: string, identity: string) => {
    if (failWith) {
      throw failWith;
    }
    return new ParticipantInfo({ identity, name: room });
  });
  const client = { updateParticipant } satisfies ParticipantUpdateClientLike;
  return { client, updateParticipant };
}

describe('LiveKitParticipantService.SetAgentVision', () => {
  it("sets the person's mj.agentCanSee attribute to 'true' when they allow it", async () => {
    const { client, updateParticipant } = makeClient();
    const result = await new LiveKitParticipantService(CONFIG, client).SetAgentVision('room-1', 'user-u1', true);
    expect(result).toEqual({ Success: true });
    expect(updateParticipant).toHaveBeenCalledWith('room-1', 'user-u1', { attributes: { 'mj.agentCanSee': 'true' } });
  });

  it("removes the attribute ('') when they withdraw it", async () => {
    const { client, updateParticipant } = makeClient();
    await new LiveKitParticipantService(CONFIG, client).SetAgentVision('room-1', 'user-u1', false);
    expect(updateParticipant).toHaveBeenCalledWith('room-1', 'user-u1', { attributes: { 'mj.agentCanSee': '' } });
  });

  it('reports a person who is not in the room, without throwing', async () => {
    const { client } = makeClient(new TwirpError('Not Found', 'participant not found', 404, 'not_found'));
    const result = await new LiveKitParticipantService(CONFIG, client).SetAgentVision('room-1', 'user-u1', true);
    expect(result).toEqual({ Success: false, NotInRoom: true, ErrorMessage: 'user-u1 is not in room room-1.' });
  });

  it('does not take a bare 404 for "not in the room" (more likely a wrong server URL)', async () => {
    const { client } = makeClient(new TwirpError('Not Found', '404 page not found', 404));
    const result = await new LiveKitParticipantService(CONFIG, client).SetAgentVision('room-1', 'user-u1', true);
    expect(result).toEqual({ Success: false, ErrorMessage: '404 page not found' });
  });

  it("reports LiveKit's other refusals as they are, without throwing", async () => {
    const { client } = makeClient(new TwirpError('Unauthorized', 'invalid token', 401, 'unauthenticated'));
    const result = await new LiveKitParticipantService(CONFIG, client).SetAgentVision('room-1', 'user-u1', true);
    expect(result).toEqual({ Success: false, ErrorMessage: 'invalid token' });
  });

  it('refuses without calling LiveKit when the server has no LiveKit credentials', async () => {
    const { client, updateParticipant } = makeClient();
    const result = await new LiveKitParticipantService({ ServerUrl: '', ApiKey: '', ApiSecret: '' }, client).SetAgentVision('room-1', 'user-u1', true);
    expect(result).toEqual({ Success: false, ErrorMessage: 'LiveKit is not configured on this server.' });
    expect(updateParticipant).not.toHaveBeenCalled();
  });
});

describe('LiveKitParticipantService.SetAgentAvatarAudioOnly', () => {
  it("sets the bot's mj.agentAvatar attribute to audio-only with the reason", async () => {
    const { client, updateParticipant } = makeClient();
    const result = await new LiveKitParticipantService(CONFIG, client).SetAgentAvatarAudioOnly('room-1', 'agent-s1', 'publish-failed');
    expect(result).toEqual({ Success: true });
    expect(updateParticipant).toHaveBeenCalledWith('room-1', 'agent-s1', { attributes: { 'mj.agentAvatar': 'audio-only:publish-failed' } });
  });
});

describe('LiveKitParticipantService Host Moderation', () => {
  it('mutes all supplied participant audio tracks and aggregates results without aborting others', async () => {
    const mutePublishedTrack = vi.fn(async () => undefined);
    const getParticipant = vi.fn(async (_room: string, identity: string) =>
      identity === 'user-a'
        ? new ParticipantInfo({ identity, tracks: [{ sid: 'TR_A', type: 0 }] })
        : new ParticipantInfo({ identity, tracks: [] }),
    );
    const client: ParticipantUpdateClientLike = {
      updateParticipant: vi.fn(async () => undefined),
      mutePublishedTrack,
      getParticipant,
    };
    const res = await new LiveKitParticipantService(CONFIG, client).MuteAllParticipantsAudio('room-1', ['user-a', 'user-b']);
    expect(res.Success).toBe(false);
    expect(res.ErrorMessage).toContain('user-b');
    expect(res.MutedIdentities).toEqual(['user-a']);
    expect(res.FailedIdentities).toHaveLength(1);
    expect(mutePublishedTrack).toHaveBeenCalledWith('room-1', 'user-a', 'TR_A', true);
  });

  it('returns Success=true when every participant audio track mutes cleanly', async () => {
    const mutePublishedTrack = vi.fn(async () => undefined);
    const getParticipant = vi.fn(async (_room: string, identity: string) =>
      new ParticipantInfo({ identity, tracks: [{ sid: `TR_${identity}`, type: 0 }] }),
    );
    const client: ParticipantUpdateClientLike = {
      updateParticipant: vi.fn(async () => undefined),
      mutePublishedTrack,
      getParticipant,
    };
    const res = await new LiveKitParticipantService(CONFIG, client).MuteAllParticipantsAudio('room-1', ['user-a', 'guest-direct-1']);
    expect(res.Success).toBe(true);
    expect(res.MutedIdentities).toEqual(['user-a', 'guest-direct-1']);
    expect(res.FailedIdentities).toHaveLength(0);
  });

  it('sends a targeted mj.moderation RequestUnmute data packet', async () => {
    let capturedTopic: string | undefined;
    let capturedBytes: Uint8Array | undefined;
    const sendData: NonNullable<ParticipantUpdateClientLike['sendData']> = async (_room, data, _kind, opts) => {
      capturedTopic = opts.topic;
      capturedBytes = data;
    };
    const client: ParticipantUpdateClientLike = {
      updateParticipant: vi.fn(async () => undefined),
      sendData,
    };
    const res = await new LiveKitParticipantService(CONFIG, client).RequestParticipantUnmute('room-1', 'user-a', 'user-host');
    expect(res).toEqual({ Success: true });
    expect(capturedTopic).toBe('mj.moderation');
    const parsed = JSON.parse(new TextDecoder().decode(capturedBytes)) as { Action: string; TargetIdentity: string };
    expect(parsed.Action).toBe('RequestUnmute');
    expect(parsed.TargetIdentity).toBe('user-a');
  });

  it('enforces screen share permission and room lock metadata updates', async () => {
    const updateParticipant = vi.fn(async () => undefined);
    let capturedMeta = '';
    const updateRoomMetadata = vi.fn(async (_room: string, metadata: string) => {
      capturedMeta = metadata;
    });
    const client: ParticipantUpdateClientLike = {
      updateParticipant,
      listRooms: vi.fn(async () => []),
      updateRoomMetadata,
    };
    const svc = new LiveKitParticipantService(CONFIG, client);
    const shareRes = await svc.SetParticipantScreenSharePermission('room-1', 'user-a', false);
    expect(shareRes).toEqual({ Success: true });
    expect(updateParticipant).toHaveBeenCalledWith(
      'room-1',
      'user-a',
      expect.objectContaining({
        attributes: { 'mj.canShareScreen': 'false' },
        permission: expect.objectContaining({ canPublish: true }),
      }),
    );

    const lockRes = await svc.UpdateRoomLockState('room-1', 'Locked', 'Passcode');
    expect(lockRes).toEqual({ Success: true });
    expect(updateRoomMetadata).toHaveBeenCalledTimes(1);
    const metaPayload = JSON.parse(capturedMeta) as { lockState: string; accessPolicy: string };
    expect(metaPayload.lockState).toBe('Locked');
    expect(metaPayload.accessPolicy).toBe('Passcode');
  });
});
