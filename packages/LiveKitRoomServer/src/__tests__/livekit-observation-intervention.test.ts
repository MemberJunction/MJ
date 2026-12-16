import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ParticipantInfo, ParticipantPermission, TrackSource, TwirpError } from 'livekit-server-sdk';
import { DEFAULT_OBSERVER_TTL_SECONDS, LiveKitTokenService } from '../livekit-token-service';
import {
  LiveKitParticipantService,
  type ParticipantUpdateClientLike,
} from '../livekit-participant-service';
import { LIVEKIT_PARTICIPANT_KIND_SIP } from '../livekit-sip-service';
import { RoomAuthorizationService } from '../room-authorization';

const CONFIG = {
  ServerUrl: 'wss://test.livekit.cloud',
  ApiKey: 'devkey',
  ApiSecret: 'devsecretdevsecretdevsecret123456',
};

const HERE = dirname(fileURLToPath(import.meta.url));

interface DecodedVideoGrant {
  roomJoin?: boolean;
  room?: string;
  canPublish?: boolean;
  canPublishData?: boolean;
  canSubscribe?: boolean;
  hidden?: boolean;
}

interface DecodedTokenMetadata {
  mjRole?: string;
  auditScope?: string;
}

interface DecodedJwtPayload {
  video?: DecodedVideoGrant;
  metadata?: string;
  nbf?: number;
  exp?: number;
}

function decodePayload(jwt: string): DecodedJwtPayload {
  const [, payload] = jwt.split('.');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as DecodedJwtPayload;
}

function makeParticipantClient(options?: {
  participants?: ParticipantInfo[];
  getParticipantResult?: ParticipantInfo;
  failGetParticipant?: Error;
  failUpdateParticipant?: Error;
  failUpdateSubscriptions?: Error;
  omitReadMethods?: boolean;
}) {
  const updateParticipant = vi.fn(async (room: string, identity: string) => {
    if (options?.failUpdateParticipant) {
      throw options.failUpdateParticipant;
    }
    return new ParticipantInfo({ identity, name: room });
  });
  const updateSubscriptions = vi.fn(async () => {
    if (options?.failUpdateSubscriptions) {
      throw options.failUpdateSubscriptions;
    }
  });
  const getParticipant =
    options?.omitReadMethods
      ? undefined
      : options?.getParticipantResult || options?.failGetParticipant
        ? vi.fn(async () => {
            if (options?.failGetParticipant) {
              throw options.failGetParticipant;
            }
            return options.getParticipantResult!;
          })
        : undefined;
  const listParticipants =
    options?.omitReadMethods
      ? undefined
      : options?.participants
        ? vi.fn(async () => options.participants ?? [])
        : undefined;

  const client: ParticipantUpdateClientLike = {
    updateParticipant,
    updateSubscriptions,
    ...(getParticipant ? { getParticipant } : {}),
    ...(listParticipants ? { listParticipants } : {}),
  };

  return { client, updateParticipant, updateSubscriptions, getParticipant, listParticipants };
}

describe('LiveKit Room Observation & Intervention Primitives', () => {
  describe('LiveKitTokenService hidden observer support', () => {
    it('maps Hidden: true to VideoGrant.hidden and stamps observer role with no publish grant by default', async () => {
      const svc = new LiveKitTokenService(CONFIG);
      const minted = await svc.MintToken({
        RoomName: 'call-obs-1',
        Identity: 'observer-user-1',
        DisplayName: 'Observer',
        Role: 'observer',
        Hidden: true,
      });

      const payload = decodePayload(minted.Token);
      const video = payload.video ?? {};
      const metadata = JSON.parse(payload.metadata ?? '{}') as DecodedTokenMetadata;

      expect(video.roomJoin).toBe(true);
      expect(video.room).toBe('call-obs-1');
      expect(video.hidden).toBe(true);
      expect(video.canPublish).toBe(false);
      expect(video.canPublishData).toBe(false);
      expect(video.canSubscribe).toBe(true);
      expect(metadata.mjRole).toBe('observer');
    });

    it('MintObserverToken defaults to Hidden: true, subscribe-only, and observer role', async () => {
      const svc = new LiveKitTokenService(CONFIG);
      const minted = await svc.MintObserverToken('room-99', 'obs-2', 'Quality Reviewer', {
        Metadata: { auditScope: 'quality' },
      });

      const payload = decodePayload(minted.Token);
      const video = payload.video ?? {};
      const metadata = JSON.parse(payload.metadata ?? '{}') as DecodedTokenMetadata;

      expect(video.hidden).toBe(true);
      expect(video.canPublish).toBe(false);
      expect(video.canPublishData).toBe(false);
      expect(video.canSubscribe).toBe(true);
      expect(metadata.mjRole).toBe('observer');
      expect(metadata.auditScope).toBe('quality');
      expect(payload.nbf).toBeTypeOf('number');
      expect(payload.exp).toBeTypeOf('number');
      expect((payload.exp ?? 0) - (payload.nbf ?? 0)).toBe(DEFAULT_OBSERVER_TTL_SECONDS);

      const customTtl = decodePayload(
        (await svc.MintObserverToken('room-99', 'obs-3', 'Custom TTL', { TtlSeconds: 120 })).Token,
      );
      expect((customTtl.exp ?? 0) - (customTtl.nbf ?? 0)).toBe(120);
    });

    it('preserves existing host, agent, and participant token defaults without setting hidden', async () => {
      const svc = new LiveKitTokenService(CONFIG);
      const host = decodePayload((await svc.MintToken({ RoomName: 'r1', Identity: 'h1', Role: 'host' })).Token);
      const client = decodePayload((await svc.MintClientToken('r1', 'u1', 'Ada')).Token);
      const bot = decodePayload((await svc.MintBotToken('r1', 'b1', 'Sage')).Token);

      for (const payload of [host, client, bot]) {
        const video = payload.video ?? {};
        expect(video.canPublish).toBe(true);
        expect(video.canPublishData).toBe(true);
        expect(video.canSubscribe).toBe(true);
        expect(video.hidden).toBeUndefined();
      }
    });
  });

  describe('LiveKitParticipantService.UpdateParticipantPermissions (barge promotion / demotion)', () => {
    it('promotes a hidden observer to publish audio and become visible while preserving canSubscribe', async () => {
      const existing = new ParticipantInfo({
        identity: 'observer-user-1',
        permission: {
          canSubscribe: true,
          canPublish: false,
          canPublishData: false,
          canPublishSources: [],
          hidden: true,
          canUpdateMetadata: false,
          canSubscribeMetrics: false,
          canManageAgentSession: false,
        },
      });
      const { client, updateParticipant, getParticipant } = makeParticipantClient({
        getParticipantResult: existing,
      });
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateParticipantPermissions({
        RoomName: 'call-room-1',
        Identity: 'observer-user-1',
        CanPublish: true,
        CanPublishSources: [TrackSource.MICROPHONE],
        Hidden: false,
      });

      expect(result).toEqual({ Success: true });
      expect(getParticipant).toHaveBeenCalledWith('call-room-1', 'observer-user-1');
      expect(updateParticipant).toHaveBeenCalledWith('call-room-1', 'observer-user-1', {
        permission: {
          canSubscribe: true,
          canPublish: true,
          canPublishData: false,
          canPublishSources: [TrackSource.MICROPHONE],
          hidden: false,
          recorder: false,
          canUpdateMetadata: false,
          agent: false,
          canSubscribeMetrics: false,
          canManageAgentSession: false,
        },
      });
    });

    it('demotes a participant back to silent hidden observation while preserving canSubscribe', async () => {
      const existing = new ParticipantInfo({
        identity: 'observer-user-1',
        permission: {
          canSubscribe: true,
          canPublish: true,
          canPublishData: false,
          canPublishSources: [TrackSource.MICROPHONE],
          hidden: false,
          canUpdateMetadata: false,
          canSubscribeMetrics: false,
          canManageAgentSession: false,
        },
      });
      const { client, updateParticipant } = makeParticipantClient({
        getParticipantResult: existing,
      });
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateParticipantPermissions({
        RoomName: 'call-room-1',
        Identity: 'observer-user-1',
        CanPublish: false,
        Hidden: true,
      });

      expect(result).toEqual({ Success: true });
      expect(updateParticipant).toHaveBeenCalledWith('call-room-1', 'observer-user-1', {
        permission: {
          canSubscribe: true,
          canPublish: false,
          canPublishData: false,
          canPublishSources: [TrackSource.MICROPHONE],
          hidden: true,
          recorder: false,
          canUpdateMetadata: false,
          agent: false,
          canSubscribeMetrics: false,
          canManageAgentSession: false,
        },
      });
    });

    it('preserves hidden and canSubscribe on shorter partial updates and falls back to listParticipants', async () => {
      const existing = new ParticipantInfo({
        identity: 'observer-user-1',
        permission: {
          canSubscribe: true,
          canPublish: false,
          canPublishData: false,
          canPublishSources: [],
          hidden: true,
          canUpdateMetadata: false,
          canSubscribeMetrics: false,
          canManageAgentSession: false,
        },
      });
      const { client, updateParticipant, listParticipants } = makeParticipantClient({
        participants: [existing],
      });
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateParticipantPermissions({
        RoomName: 'call-room-1',
        Identity: 'observer-user-1',
        CanPublish: true,
      });

      expect(result).toEqual({ Success: true });
      expect(listParticipants).toHaveBeenCalledWith('call-room-1');
      expect(updateParticipant).toHaveBeenCalledWith('call-room-1', 'observer-user-1', {
        permission: expect.objectContaining({
          canSubscribe: true,
          canPublish: true,
          canPublishData: false,
          canPublishSources: [],
          hidden: true,
          canUpdateMetadata: false,
          canSubscribeMetrics: false,
          canManageAgentSession: false,
        }),
      });
    });

    it('preserves recorder and agent flags alongside all existing ParticipantPermission fields', async () => {
      const existing = new ParticipantInfo({
        identity: 'agent-recorder-1',
        permission: {
          canSubscribe: true,
          canPublish: false,
          canPublishData: true,
          canPublishSources: [TrackSource.MICROPHONE],
          hidden: false,
          recorder: true,
          canUpdateMetadata: false,
          agent: true,
          canSubscribeMetrics: true,
          canManageAgentSession: true,
        },
      });
      const { client, updateParticipant } = makeParticipantClient({
        getParticipantResult: existing,
      });
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateParticipantPermissions({
        RoomName: 'call-room-1',
        Identity: 'agent-recorder-1',
        CanPublish: true,
      });

      expect(result).toEqual({ Success: true });
      expect(updateParticipant).toHaveBeenCalledWith('call-room-1', 'agent-recorder-1', {
        permission: expect.objectContaining({
          canSubscribe: true,
          canPublish: true,
          canPublishData: true,
          canPublishSources: [TrackSource.MICROPHONE],
          hidden: false,
          recorder: true,
          canUpdateMetadata: false,
          agent: true,
          canSubscribeMetrics: true,
          canManageAgentSession: true,
        }),
      });
    });

    it('fails closed when current participant permissions cannot be read and never calls updateParticipant', async () => {
      const { client: noReadClient, updateParticipant: updateNoRead } = makeParticipantClient({
        omitReadMethods: true,
      });
      const noReadResult = await new LiveKitParticipantService(CONFIG, noReadClient).UpdateParticipantPermissions({
        RoomName: 'call-room-1',
        Identity: 'observer-user-1',
        CanPublish: true,
      });
      expect(noReadResult.Success).toBe(false);
      expect(updateNoRead).not.toHaveBeenCalled();

      const { client: errClient, updateParticipant: updateErr } = makeParticipantClient({
        failGetParticipant: new Error('livekit rpc unavailable'),
      });
      const errResult = await new LiveKitParticipantService(CONFIG, errClient).UpdateParticipantPermissions({
        RoomName: 'call-room-1',
        Identity: 'observer-user-1',
        CanPublish: true,
      });
      expect(errResult.Success).toBe(false);
      expect(errResult.ErrorMessage).toContain('livekit rpc unavailable');
      expect(updateErr).not.toHaveBeenCalled();

      const { client: noPermClient, updateParticipant: updateNoPerm } = makeParticipantClient({
        getParticipantResult: new ParticipantInfo({ identity: 'observer-user-1' }),
      });
      const noPermResult = await new LiveKitParticipantService(CONFIG, noPermClient).UpdateParticipantPermissions({
        RoomName: 'call-room-1',
        Identity: 'observer-user-1',
        CanPublish: true,
      });
      expect(noPermResult.Success).toBe(false);
      expect(updateNoPerm).not.toHaveBeenCalled();
    });

    it('returns NotInRoom when LiveKit responds with not_found', async () => {
      const { client } = makeParticipantClient({
        failGetParticipant: new TwirpError('Not Found', 'missing participant', 404, 'not_found'),
      });
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateParticipantPermissions({
        RoomName: 'call-room-1',
        Identity: 'observer-missing',
        CanPublish: true,
      });

      expect(result).toEqual({
        Success: false,
        NotInRoom: true,
        ErrorMessage: 'observer-missing is not in room call-room-1.',
      });
    });

    it('serializes concurrent UpdateParticipantPermissions calls for the same participant without losing either change', async () => {
      for (let trial = 0; trial < 20; trial++) {
        let state = new ParticipantPermission({
          canSubscribe: true,
          canPublish: false,
          canPublishData: false,
          canPublishSources: [],
          hidden: true,
          recorder: false,
          canUpdateMetadata: false,
          agent: false,
          canSubscribeMetrics: false,
          canManageAgentSession: false,
        });
        const client: ParticipantUpdateClientLike = {
          getParticipant: vi.fn(async (_room, identity) => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            return new ParticipantInfo({ identity, permission: state.clone() });
          }),
          updateParticipant: vi.fn(async (_room, identity, options) => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            state = new ParticipantPermission(options.permission);
            return new ParticipantInfo({ identity, permission: state.clone() });
          }),
        };
        const service = new LiveKitParticipantService(CONFIG, client);

        const [pubRes, dataRes] = await Promise.all([
          service.UpdateParticipantPermissions({
            RoomName: `call-room-${trial}`,
            Identity: 'observer-race',
            CanPublish: true,
          }),
          service.UpdateParticipantPermissions({
            RoomName: `call-room-${trial}`,
            Identity: 'observer-race',
            CanPublishData: true,
          }),
        ]);

        expect(pubRes).toEqual({ Success: true });
        expect(dataRes).toEqual({ Success: true });
        expect(state.canPublish).toBe(true);
        expect(state.canPublishData).toBe(true);
        expect(state.canSubscribe).toBe(true);
        expect(state.hidden).toBe(true);
      }
    });

    it('serializes concurrent UpdateParticipantPermissions calls across separate LiveKitParticipantService instances', async () => {
      for (let trial = 0; trial < 20; trial++) {
        let state = new ParticipantPermission({
          canSubscribe: true,
          canPublish: false,
          canPublishData: false,
          canPublishSources: [],
          hidden: true,
          recorder: false,
          canUpdateMetadata: false,
          agent: false,
          canSubscribeMetrics: false,
          canManageAgentSession: false,
        });
        const sharedClient: ParticipantUpdateClientLike = {
          getParticipant: vi.fn(async (_room, identity) => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            return new ParticipantInfo({ identity, permission: state.clone() });
          }),
          updateParticipant: vi.fn(async (_room, identity, options) => {
            await new Promise((resolve) => setTimeout(resolve, 1));
            state = new ParticipantPermission(options.permission);
            return new ParticipantInfo({ identity, permission: state.clone() });
          }),
        };
        const serviceA = new LiveKitParticipantService(CONFIG, sharedClient);
        const serviceB = new LiveKitParticipantService(CONFIG, sharedClient);

        const [pubRes, dataRes] = await Promise.all([
          serviceA.UpdateParticipantPermissions({
            RoomName: `call-room-multi-${trial}`,
            Identity: 'observer-race',
            CanPublish: true,
          }),
          serviceB.UpdateParticipantPermissions({
            RoomName: `call-room-multi-${trial}`,
            Identity: 'observer-race',
            CanPublishData: true,
          }),
        ]);

        expect(pubRes).toEqual({ Success: true });
        expect(dataRes).toEqual({ Success: true });
        expect(state.canPublish).toBe(true);
        expect(state.canPublishData).toBe(true);
        expect(state.canSubscribe).toBe(true);
        expect(state.hidden).toBe(true);
      }
    });

    it('forwards revokeTokenTs when RemoveParticipant is called with RevokeToken or RevokeTokenTs', async () => {
      const removeParticipant = vi.fn<
        (room: string, identity: string, options?: { revokeTokenTs?: bigint }) => Promise<void>
      >(async () => undefined);
      const client: ParticipantUpdateClientLike = {
        updateParticipant: vi.fn(async () => undefined),
        removeParticipant,
      };
      const service = new LiveKitParticipantService(CONFIG, client);

      const plainRes = await service.RemoveParticipant('call-room-1', 'obs-1');
      expect(plainRes).toEqual({ Success: true });
      expect(removeParticipant).toHaveBeenNthCalledWith(1, 'call-room-1', 'obs-1');

      const beforeSec = BigInt(Math.floor(Date.now() / 1000));
      const revokeRes = await service.RemoveParticipant('call-room-1', 'obs-2', { RevokeToken: true });
      const afterSec = BigInt(Math.floor(Date.now() / 1000));
      expect(revokeRes).toEqual({ Success: true });
      const secondCallArgs = removeParticipant.mock.calls[1];
      expect(secondCallArgs?.[0]).toBe('call-room-1');
      expect(secondCallArgs?.[1]).toBe('obs-2');
      const opts = secondCallArgs?.[2];
      expect(typeof opts?.revokeTokenTs).toBe('bigint');
      expect(opts?.revokeTokenTs).toBeGreaterThanOrEqual(beforeSec);
      expect(opts?.revokeTokenTs).toBeLessThanOrEqual(afterSec);

      const explicitRes = await service.RemoveParticipant('call-room-1', 'obs-3', { RevokeTokenTs: 1_700_000_000n });
      expect(explicitRes).toEqual({ Success: true });
      expect(removeParticipant).toHaveBeenNthCalledWith(3, 'call-room-1', 'obs-3', {
        revokeTokenTs: 1_700_000_000n,
      });
    });

    it('rejects invalid RevokeTokenTs values without removing the participant', async () => {
      const removeParticipant = vi.fn<
        (room: string, identity: string, options?: { revokeTokenTs?: bigint }) => Promise<void>
      >(async () => undefined);
      const client: ParticipantUpdateClientLike = {
        updateParticipant: vi.fn(async () => undefined),
        removeParticipant,
      };
      const service = new LiveKitParticipantService(CONFIG, client);

      for (const badTs of [Number.NaN, Number.POSITIVE_INFINITY, -5, -1n]) {
        const res = await service.RemoveParticipant('call-room-1', 'obs-bad', { RevokeTokenTs: badTs });
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toMatch(/RevokeTokenTs/i);
      }
      expect(removeParticipant).not.toHaveBeenCalled();
    });

    it('fails cleanly when no permission fields are provided', async () => {
      const { client, updateParticipant } = makeParticipantClient();
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateParticipantPermissions({
        RoomName: 'call-room-1',
        Identity: 'observer-user-1',
      });

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/at least one permission field/i);
      expect(updateParticipant).not.toHaveBeenCalled();
    });
  });

  describe('LiveKitParticipantService.UpdateTrackSubscriptions (fail-closed SIP whisper gate)', () => {
    const prevEnv = process.env.LIVEKIT_ENABLE_SIP_WHISPER;

    afterEach(() => {
      if (prevEnv === undefined) {
        delete process.env.LIVEKIT_ENABLE_SIP_WHISPER;
      } else {
        process.env.LIVEKIT_ENABLE_SIP_WHISPER = prevEnv;
      }
    });

    it('defaults IsSipWhisperEnabled to false and fails closed for explicit SIP targets', async () => {
      delete process.env.LIVEKIT_ENABLE_SIP_WHISPER;
      const { client, updateSubscriptions } = makeParticipantClient();
      const service = new LiveKitParticipantService(CONFIG, client);

      expect(service.IsSipWhisperEnabled).toBe(false);
      const result = await service.UpdateTrackSubscriptions({
        RoomName: 'call-sip-1',
        Identity: 'sip-caller-1',
        TrackSids: ['TR_obs_audio_1'],
        Subscribe: false,
        TargetParticipantKind: 'sip',
      });

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/disabled by feature gate/i);
      expect(updateSubscriptions).not.toHaveBeenCalled();
    });

    it('fails closed when listParticipants detects a SIP participant even if hint claims standard', async () => {
      const sipParticipant = new ParticipantInfo({
        identity: 'pstn-caller',
        kind: LIVEKIT_PARTICIPANT_KIND_SIP,
      });
      const { client, updateSubscriptions } = makeParticipantClient({
        participants: [sipParticipant],
      });
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateTrackSubscriptions({
        RoomName: 'call-sip-2',
        Identity: 'pstn-caller',
        TrackSids: ['TR_obs_audio_1'],
        Subscribe: false,
        TargetParticipantKind: 'standard',
      });

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/disabled by feature gate/i);
      expect(updateSubscriptions).not.toHaveBeenCalled();
    });

    it('matches target identity exactly and fails closed when standard and SIP participants differ only by case', async () => {
      delete process.env.LIVEKIT_ENABLE_SIP_WHISPER;
      const standardParticipant = new ParticipantInfo({
        identity: 'Caller-1',
        kind: 0,
      });
      const sipParticipant = new ParticipantInfo({
        identity: 'caller-1',
        kind: LIVEKIT_PARTICIPANT_KIND_SIP,
      });
      const { client, updateSubscriptions } = makeParticipantClient({
        participants: [standardParticipant, sipParticipant],
      });
      const service = new LiveKitParticipantService(CONFIG, client);

      // Targeting the SIP participant's exact lowercase identity must not match the earlier standard 'Caller-1'
      const sipTargetResult = await service.UpdateTrackSubscriptions({
        RoomName: 'call-sip-case-collision',
        Identity: 'caller-1',
        TrackSids: ['TR_obs_audio_1'],
        Subscribe: false,
        TargetParticipantKind: 'standard',
      });

      expect(sipTargetResult.Success).toBe(false);
      expect(sipTargetResult.ErrorMessage).toMatch(/disabled by feature gate/i);

      // Targeting the case-colliding standard identity while a case-matching SIP participant is in the room also fails closed
      const standardTargetResult = await service.UpdateTrackSubscriptions({
        RoomName: 'call-sip-case-collision',
        Identity: 'Caller-1',
        TrackSids: ['TR_obs_audio_1'],
        Subscribe: false,
      });

      expect(standardTargetResult.Success).toBe(false);
      expect(standardTargetResult.ErrorMessage).toMatch(/disabled by feature gate/i);
      expect(updateSubscriptions).not.toHaveBeenCalled();
    });

    it('returns NotInRoom when participant identity differs in case from the only matching standard participant', async () => {
      const standardParticipant = new ParticipantInfo({
        identity: 'user-handler-1',
        kind: 0,
      });
      const { client, updateSubscriptions } = makeParticipantClient({
        participants: [standardParticipant],
      });
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateTrackSubscriptions({
        RoomName: 'call-case-miss',
        Identity: 'USER-HANDLER-1',
        TrackSids: ['TR_whisper_1'],
        Subscribe: true,
      });

      expect(result).toEqual({
        Success: false,
        NotInRoom: true,
        ErrorMessage: 'USER-HANDLER-1 is not in room call-case-miss.',
      });
      expect(updateSubscriptions).not.toHaveBeenCalled();
    });

    it('fails closed when participant kind is unverified and listParticipants is unavailable', async () => {
      const { client, updateSubscriptions } = makeParticipantClient();
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateTrackSubscriptions({
        RoomName: 'call-unknown',
        Identity: 'unknown-participant',
        TrackSids: ['TR_1'],
        Subscribe: false,
      });

      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toMatch(/disabled by feature gate/i);
      expect(updateSubscriptions).not.toHaveBeenCalled();
    });

    it('updates selective subscriptions for verified standard non-SIP participants', async () => {
      const standardParticipant = new ParticipantInfo({
        identity: 'user-handler-1',
        kind: 0,
      });
      const { client, updateSubscriptions } = makeParticipantClient({
        participants: [standardParticipant],
      });
      const service = new LiveKitParticipantService(CONFIG, client);

      const result = await service.UpdateTrackSubscriptions({
        RoomName: 'call-room-1',
        Identity: 'user-handler-1',
        TrackSids: ['TR_whisper_1'],
        Subscribe: true,
      });

      expect(result).toEqual({ Success: true });
      expect(updateSubscriptions).toHaveBeenCalledWith('call-room-1', 'user-handler-1', ['TR_whisper_1'], true);
    });

    it('permits SIP selective track subscription only when explicitly opted in via EnableSipWhisper', async () => {
      const sipParticipant = new ParticipantInfo({
        identity: 'sip-caller-1',
        kind: LIVEKIT_PARTICIPANT_KIND_SIP,
      });
      const { client, updateSubscriptions } = makeParticipantClient({
        participants: [sipParticipant],
      });
      const service = new LiveKitParticipantService(CONFIG, client, { EnableSipWhisper: true });

      expect(service.IsSipWhisperEnabled).toBe(true);
      const result = await service.UpdateTrackSubscriptions({
        RoomName: 'call-sip-1',
        Identity: 'sip-caller-1',
        TrackSids: ['TR_obs_audio_1'],
        Subscribe: false,
      });

      expect(result).toEqual({ Success: true });
      expect(updateSubscriptions).toHaveBeenCalledWith('call-sip-1', 'sip-caller-1', ['TR_obs_audio_1'], false);
    });
  });

  describe('RoomAuthorizationService.RegisterObserverAuthorizer & AuthorizeRoomObservation', () => {
    const authService = RoomAuthorizationService.Instance;
    const provider = {} as IMetadataProvider;
    const user = new UserInfo(null, { ID: 'user-obs-1', Name: 'Morgan', Email: 'morgan@example.com' });
    const anonUser = new UserInfo(null, { ID: 'anon-1', Name: 'Anonymous' });
    anonUser.IsMagicLinkAnonymous = true;

    beforeEach(() => {
      authService.RegisterObserverAuthorizer(undefined);
    });

    it('fails closed by default when no observer authorizer hook is registered', async () => {
      const res = await authService.AuthorizeRoomObservation('call-100', user, {
        Mode: 'observe',
        Provider: provider,
      });

      expect(res.Authorized).toBe(false);
      expect(res.Mode).toBe('observe');
      expect(res.Reason).toMatch(/no observer authorizer is registered/i);
    });

    it('fails closed for unauthenticated, anonymous, or empty-room callers even with a permissive hook', async () => {
      const hook = vi.fn(async () => ({ Authorized: true }));
      authService.RegisterObserverAuthorizer(hook);

      const unauthRes = await authService.AuthorizeRoomObservation('call-100', {} as UserInfo);
      const anonRes = await authService.AuthorizeRoomObservation('call-100', anonUser);
      const emptyRoomRes = await authService.AuthorizeRoomObservation('   ', user);

      expect(unauthRes.Authorized).toBe(false);
      expect(anonRes.Authorized).toBe(false);
      expect(emptyRoomRes.Authorized).toBe(false);
      expect(hook).not.toHaveBeenCalled();
    });

    it('delegates to registered observer authorizer hook for approval and denial', async () => {
      authService.RegisterObserverAuthorizer(async (ctx) => {
        if (ctx.Mode === 'observe') {
          return {
            Authorized: true,
            Mode: ctx.Mode,
            GrantedPermissions: { Hidden: true, CanPublish: false, CanSubscribe: true },
          };
        }
        return { Authorized: false, Reason: `Mode ${ctx.Mode} denied by policy.` };
      });

      const observeRes = await authService.AuthorizeRoomObservation('call-100', user, {
        Mode: 'observe',
        Provider: provider,
      });
      expect(observeRes).toEqual({
        Authorized: true,
        Mode: 'observe',
        Reason: undefined,
        GrantedPermissions: { Hidden: true, CanPublish: false, CanSubscribe: true },
      });

      const bargeRes = await authService.AuthorizeRoomObservation('call-100', user, {
        Mode: 'barge',
        TargetParticipantIdentity: 'agent-1',
        Provider: provider,
      });
      expect(bargeRes.Authorized).toBe(false);
      expect(bargeRes.Mode).toBe('barge');
      expect(bargeRes.Reason).toBe('Mode barge denied by policy.');
    });

    it('fails closed when the registered observer authorizer throws, logging internally without leaking error details to callers', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        authService.RegisterObserverAuthorizer(async () => {
          throw new Error('policy backend unreachable: SQL Server connection string secret-host');
        });

        const res = await authService.AuthorizeRoomObservation('call-100', user, { Mode: 'whisper' });
        expect(res.Authorized).toBe(false);
        expect(res.Mode).toBe('whisper');
        expect(res.Reason).toBe('Observer authorization failed.');
        expect(res.Reason).not.toContain('policy backend unreachable');
        expect(res.Reason).not.toContain('secret-host');
        expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('policy backend unreachable'));
      } finally {
        errSpy.mockRestore();
      }
    });
  });

  describe('Domain-neutral invariant: zero hardcoded contact-center role strings', () => {
    it('contains no hardcoded contact-center role identifiers in LiveKitRoomServer observation/intervention sources', () => {
      const files = [
        resolve(HERE, '../livekit-token-service.ts'),
        resolve(HERE, '../livekit-participant-service.ts'),
        resolve(HERE, '../room-authorization.ts'),
      ];
      const forbiddenPattern = /\b(Supervisor|QueueManager|ContactCenter|CallCenterAgent|TeamLead|FloorManager)\b/i;

      for (const filePath of files) {
        const source = readFileSync(filePath, 'utf8');
        expect(source).not.toMatch(forbiddenPattern);
      }
    });
  });
});
