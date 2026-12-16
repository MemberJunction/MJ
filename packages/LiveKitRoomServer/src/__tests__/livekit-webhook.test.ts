import { describe, it, expect, vi } from 'vitest';
import { LiveKitWebhookParser, type WebhookReceiverLike } from '../livekit-webhook';
import { LIVEKIT_PARTICIPANT_KIND_SIP, LIVEKIT_SIP_ATTRIBUTES } from '../livekit-sip-service';
import { RoomAudioPlayer } from '../room-audio/room-audio-player';

function receiver(event: Awaited<ReturnType<WebhookReceiverLike['receive']>>): WebhookReceiverLike {
  return { receive: vi.fn(async () => event) };
}

describe('LiveKitWebhookParser', () => {
  it('reduces a SIP participant_joined event to the caller, the dialed number and the call id', async () => {
    const parser = new LiveKitWebhookParser(undefined, receiver({
      event: 'participant_joined',
      room: { name: 'call-abc' },
      participant: {
        identity: 'sip_+14155550123',
        kind: LIVEKIT_PARTICIPANT_KIND_SIP,
        attributes: {
          [LIVEKIT_SIP_ATTRIBUTES.CallerNumber]: '+14155550123',
          [LIVEKIT_SIP_ATTRIBUTES.DialedNumber]: '+16505550000',
          [LIVEKIT_SIP_ATTRIBUTES.CallID]: 'SCL_1',
        },
      },
    }));
    expect(await parser.Parse('{}', 'jwt')).toEqual({
      Event: 'participant_joined',
      RoomName: 'call-abc',
      ParticipantIdentity: 'sip_+14155550123',
      IsSipParticipant: true,
      CallerNumber: '+14155550123',
      DialedNumber: '+16505550000',
      SipCallID: 'SCL_1',
    });
  });

  it('does not read phone attributes off a participant that is not a phone call', async () => {
    const parser = new LiveKitWebhookParser(undefined, receiver({
      event: 'participant_joined',
      room: { name: 'room' },
      participant: { identity: 'user-1', kind: 0, attributes: { [LIVEKIT_SIP_ATTRIBUTES.CallerNumber]: '+1999' } },
    }));
    const event = await parser.Parse('{}');
    expect(event.IsSipParticipant).toBe(false);
    expect(event.CallerNumber).toBeUndefined();
  });

  it('handles room events that carry no participant', async () => {
    const parser = new LiveKitWebhookParser(undefined, receiver({ event: 'room_started', room: { name: 'r' } }));
    expect(await parser.Parse('{}')).toMatchObject({ Event: 'room_started', RoomName: 'r', ParticipantIdentity: '', IsSipParticipant: false });
  });

  it('passes the raw body and the Authorization header to the signature check, and lets a failed check throw', async () => {
    const rejecting: WebhookReceiverLike = { receive: vi.fn(async () => Promise.reject(new Error('invalid token'))) };
    const parser = new LiveKitWebhookParser(undefined, rejecting);
    await expect(parser.Parse('raw-body', 'Bearer x')).rejects.toThrow('invalid token');
    expect(rejecting.receive).toHaveBeenCalledWith('raw-body', 'Bearer x');
  });

  it('refuses to build an unverifiable parser when credentials are missing', () => {
    expect(() => new LiveKitWebhookParser({ ServerUrl: '', ApiKey: '', ApiSecret: '' })).toThrow(/cannot be verified/);
  });

  it('stops the room audio playing in a room when that room finishes', async () => {
    const stopAll = vi.spyOn(RoomAudioPlayer.Instance, 'StopAllInRoom').mockResolvedValue(1);
    try {
      await new LiveKitWebhookParser(undefined, receiver({ event: 'room_finished', room: { name: 'call-1' } })).Parse('{}');
      await new LiveKitWebhookParser(undefined, receiver({ event: 'room_started', room: { name: 'call-2' } })).Parse('{}');
      expect(stopAll).toHaveBeenCalledTimes(1);
      expect(stopAll).toHaveBeenCalledWith('call-1');
    } finally {
      stopAll.mockRestore();
    }
  });

  it('extracts EgressType, RecordingMode, and TrackID from protobuf-es and plain JSON egress_ended payloads', async () => {
    const trackEvent = await new LiveKitWebhookParser(
      undefined,
      receiver({
        event: 'egress_ended',
        room: { name: 'call-track-1' },
        egressInfo: {
          egressId: 'EG_TRACK_1',
          roomName: 'call-track-1',
          status: 3, // EGRESS_COMPLETE
          request: { case: 'track', value: { trackId: 'TR_caller_1' } },
          fileResults: [{ location: 'tenant-1/call-track-1/tracks/TR_caller_1.ogg', size: 4096 }],
        } as unknown as Parameters<typeof receiver>[0]['egressInfo'],
      }),
    ).Parse('{}');

    expect(trackEvent.Egress).toMatchObject({
      EgressID: 'EG_TRACK_1',
      RoomName: 'call-track-1',
      EgressType: 'track',
      RecordingMode: 'PerTrack',
      TrackID: 'TR_caller_1',
      IsCompleted: true,
    });

    const audioOnlyEvent = await new LiveKitWebhookParser(
      undefined,
      receiver({
        event: 'egress_ended',
        room: { name: 'call-audio-1' },
        egressInfo: {
          egressId: 'EG_AUDIO_1',
          roomName: 'call-audio-1',
          status: 3,
          request: { case: 'roomComposite', value: { audioOnly: true } },
          fileResults: [{ location: 'tenant-1/call-audio-1/audio.ogg', size: 8192 }],
        } as unknown as Parameters<typeof receiver>[0]['egressInfo'],
      }),
    ).Parse('{}');

    expect(audioOnlyEvent.Egress).toMatchObject({
      EgressID: 'EG_AUDIO_1',
      EgressType: 'room_composite',
      RecordingMode: 'AudioOnly',
    });

    const compositeEvent = await new LiveKitWebhookParser(
      undefined,
      receiver({
        event: 'egress_ended',
        room: { name: 'call-comp-1' },
        egressInfo: {
          egressId: 'EG_COMP_1',
          roomName: 'call-comp-1',
          status: 3,
          roomComposite: { audioOnly: false },
          fileResults: [{ location: 'tenant-1/call-comp-1/seg-1.mp4', size: 16384 }],
        } as unknown as Parameters<typeof receiver>[0]['egressInfo'],
      }),
    ).Parse('{}');

    expect(compositeEvent.Egress).toMatchObject({
      EgressID: 'EG_COMP_1',
      EgressType: 'room_composite',
      RecordingMode: 'Composite',
    });
  });
});
