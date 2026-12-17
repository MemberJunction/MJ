import '../../../MJServer/node_modules/reflect-metadata/Reflect.js';

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '../../../MJCore/dist/index.js';
import {
  E2EERecordingUnsupportedError,
  E2EE_RECORDING_UNSUPPORTED,
  LiveKitEgressService,
  LiveKitWebhookDispatcher,
  type EgressClientLike,
} from '../../../LiveKitRoomServer/dist/index.js';
import { ExecuteMeetingRecordingSegments } from '../../../MJServer/dist/resolvers/meetings/meetingQueries.js';
import {
  RegisterMeetingRecordingFile,
  type MeetingRecordingEgressResult,
} from '../../../MJServer/dist/resolvers/meetingRecordingRegistration.js';
import { WireLiveKitWebhookEgressHandler } from '../../../MJServer/dist/rest/LiveKitWebhookHandler.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const ROOT_ENV_PATH = resolve(REPO_ROOT, '.env');
if (!process.env.DB_DATABASE && existsSync(ROOT_ENV_PATH) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(ROOT_ENV_PATH);
}

function makeUser(id: string, name: string): UserInfo {
  return {
    ID: id,
    Name: name,
    Email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`,
    IsActive: true,
    UserRoles: [],
  } as unknown as UserInfo;
}

describe('P4-A + P4-B Cross-Stack Recording Segments, Idempotent Webhooks & Replay RLS Integration', () => {
  it('runs Start -> Pause -> Resume -> Stop producing 2 ordered segments, AudioOnly support, and E2EE refusal', async () => {
    let callCounter = 0;
    const mockClient: EgressClientLike = {
      startRoomCompositeEgress: vi.fn(async (roomName: string, _output: unknown, opts?: { audioOnly?: boolean }) => {
        callCounter += 1;
        return {
          egressId: `EG_INT_${callCounter}`,
          roomName,
          status: 1,
          fileResults: [
            {
              filename: opts?.audioOnly ? `${roomName}/seg-${callCounter}.m4a` : `${roomName}/seg-${callCounter}.mp4`,
              size: BigInt(1024 * callCounter),
            },
          ],
        } as never;
      }),
      stopEgress: vi.fn(async (egressId: string) => ({
        egressId,
        roomName: 'mj-mtg-int-1',
        status: 3,
        fileResults: [{ filename: `mj-mtg-int-1/${egressId}.mp4`, size: BigInt(4096), duration: BigInt(45_000_000_000) }],
      })) as never,
      listEgress: vi.fn(async () => []) as never,
    };

    const egress = new LiveKitEgressService(
      { ServerUrl: 'wss://livekit.example.test', ApiKey: 'test-key', ApiSecret: 'test-secret' },
      mockClient,
    );

    // 1. E2EE refusal must throw E2EERecordingUnsupportedError without calling LiveKit
    await expect(
      egress.StartRoomRecording({
        RoomName: 'mj-mtg-int-1',
        RecordingMode: 'Composite',
        E2EEEnabled: true,
        Storage: { Kind: 'ServerConfigured' },
      }),
    ).rejects.toMatchObject({ Code: E2EE_RECORDING_UNSUPPORTED });
    expect(mockClient.startRoomCompositeEgress).not.toHaveBeenCalled();

    // 2. Segment 1: Start Composite recording -> Pause
    const seg1 = await egress.StartRoomRecording({
      RoomName: 'mj-mtg-int-1',
      RecordingMode: 'Composite',
      Storage: { Kind: 'ServerConfigured' },
    });
    expect(seg1.EgressID).toBe('EG_INT_1');
    expect(seg1.SegmentIndex).toBe(1);
    expect(seg1.RecordingMode).toBe('Composite');

    const paused = await egress.PauseRecording({ RoomName: 'mj-mtg-int-1', EgressID: seg1.EgressID });
    expect(paused.Paused).toBe(true);
    expect(paused.SegmentIndex).toBe(1);
    expect(paused.NextSegmentIndex).toBe(2);

    // 3. Segment 2: Resume in AudioOnly mode -> Stop
    const seg2 = await egress.ResumeRecording({
      RoomName: 'mj-mtg-int-1',
      RecordingMode: 'AudioOnly',
      Storage: { Kind: 'ServerConfigured' },
    });
    expect(seg2.EgressID).toBe('EG_INT_2');
    expect(seg2.SegmentIndex).toBe(2);
    expect(seg2.RecordingMode).toBe('AudioOnly');
    expect(seg2.MimeType).toBe('audio/mp4');

    const stopped = await egress.StopRecording(seg2.EgressID);
    expect(stopped.EgressID).toBe('EG_INT_2');
    expect(stopped.OutputLocation).toBe('mj-mtg-int-1/EG_INT_2.mp4');

    // Verify AudioOnly flag passed to LiveKit SDK on Resume
    const calls = (mockClient.startRoomCompositeEgress as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1][2]).toMatchObject({ audioOnly: true });
    expect(new E2EERecordingUnsupportedError().Code).toBe(E2EE_RECORDING_UNSUPPORTED);
  });

  it('handles duplicate egress_ended webhooks idempotently via WireLiveKitWebhookEgressHandler', async () => {
    const createdFiles = new Map<string, { FileID: string; SegmentID: string; SegmentIndex: number }>();
    let fileCreates = 0;

    const idempotentRegister = vi.fn(async (egress: MeetingRecordingEgressResult) => {
      const existing = createdFiles.get(egress.EgressID);
      if (existing) {
        return {
          Success: true,
          RecordingFileID: existing.FileID,
          SegmentID: existing.SegmentID,
          SegmentIndex: existing.SegmentIndex,
          ConversationID: 'conv-int-1',
        };
      }
      fileCreates += 1;
      const entry = {
        FileID: `file-int-${fileCreates}`,
        SegmentID: `seg-int-${fileCreates}`,
        SegmentIndex: fileCreates,
      };
      createdFiles.set(egress.EgressID, entry);
      return {
        Success: true,
        RecordingFileID: entry.FileID,
        SegmentID: entry.SegmentID,
        SegmentIndex: entry.SegmentIndex,
        ConversationID: 'conv-int-1',
      };
    });

    const systemUser = makeUser('00000000-0000-0000-0000-000000000001', 'System');
    WireLiveKitWebhookEgressHandler({
      RegisterRecording: idempotentRegister,
      GetSystemUser: () => systemUser,
      GetProvider: () => ({} as IMetadataProvider),
    });

    const webhookEventFirst = {
      Event: 'egress_ended',
      EventID: 'evt-egress-delivery-1',
      RoomName: 'mj-mtg-int-1',
      Egress: {
        EgressID: 'EG_IDEMPOTENT_1',
        RoomName: 'mj-mtg-int-1',
        Status: 'EGRESS_COMPLETE',
        IsCompleted: true,
        IsFailed: false,
        OutputLocation: 'mj-mtg-int-1/seg-1.mp4',
        OutputSizeBytes: 8192,
        OutputDurationMs: 62_000,
      },
    };
    const webhookEventRetryDifferentDeliveryId = {
      ...webhookEventFirst,
      EventID: 'evt-egress-delivery-2',
    };

    const first = await LiveKitWebhookDispatcher.Instance.Dispatch(webhookEventFirst as never);
    const exactDuplicate = await LiveKitWebhookDispatcher.Instance.Dispatch(webhookEventFirst as never);
    const retrySecondDelivery = await LiveKitWebhookDispatcher.Instance.Dispatch(webhookEventRetryDifferentDeliveryId as never);

    expect(first.DispatchedTargets).toContain('egress_ended');
    expect(exactDuplicate.Deduplicated).toBe(true);
    expect(retrySecondDelivery.DispatchedTargets).toContain('egress_ended');
    // Dispatcher + registration layers together guarantee exactly 1 created File/Segment per EgressID
    expect(idempotentRegister.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(fileCreates).toBe(1);

    // Also prove RegisterMeetingRecordingFile itself returns idempotently when an existing Ready segment already has FileID
    const mockProvider = {
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Meeting Recording Segments') {
          return {
            Success: true,
            Results: [
              {
                ID: 'seg-existing-1',
                MeetingID: 'mtg-1',
                FileID: 'file-existing-1',
                SegmentIndex: 1,
                RecordingMode: 'Composite',
                Status: 'Ready',
              },
            ],
          };
        }
        return { Success: true, Results: [{ ID: 'conv-1', RecordingFileID: 'file-existing-1', EgressID: 'EG_IDEMPOTENT_1' }] };
      }),
      GetEntityObject: vi.fn(),
    } as unknown as IMetadataProvider;

    const regOutcome = await RegisterMeetingRecordingFile(
      {
        EgressID: 'EG_IDEMPOTENT_1',
        RoomName: 'mj-mtg-int-1',
        OutputLocation: 'mj-mtg-int-1/seg-1.mp4',
        OutputSizeBytes: 8192,
      },
      systemUser,
      mockProvider,
    );
    expect(regOutcome.Success).toBe(true);
    expect(regOutcome.RecordingFileID).toBe('file-existing-1');
    expect(regOutcome.SegmentID).toBe('seg-existing-1');
    expect(regOutcome.SegmentIndex).toBe(1);
    // Because seg-existing-1 had null DurationSeconds/FileSizeBytes/EndedAt/MimeType, backfill calls GetEntityObject
    // on MJ: Meeting Recording Segments only — NEVER creating a duplicate MJ: Files row!
    const fileCreatesOnBackfill = (mockProvider.GetEntityObject as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => c[0] === 'MJ: Files',
    );
    expect(fileCreatesOnBackfill).toHaveLength(0);
  });

  it('refuses cloud recording via server-side E2EE check even when caller omits E2EEEnabled or sends false (P1-4)', async () => {
    const startMock = vi.fn();
    const mockClient: EgressClientLike = {
      startRoomCompositeEgress: startMock as never,
      stopEgress: vi.fn() as never,
      listEgress: vi.fn() as never,
    };
    const egress = new LiveKitEgressService(
      { ServerUrl: 'wss://livekit.example.test', ApiKey: 'test-key', ApiSecret: 'test-secret' },
      mockClient,
      async (roomName) => roomName === 'mj-mtg-e2ee-int',
    );

    await expect(
      egress.StartRoomRecording({
        RoomName: 'mj-mtg-e2ee-int',
        RecordingMode: 'Composite',
        E2EEEnabled: false,
        Storage: { Kind: 'ServerConfigured' },
      }),
    ).rejects.toMatchObject({ Code: E2EE_RECORDING_UNSUPPORTED });
    expect(startMock).not.toHaveBeenCalled();
  });

  it('enforces strict Host/unbanned-participant authorization on ExecuteMeetingRecordingSegments', async () => {
    const hostUser = makeUser('11111111-1111-1111-1111-111111111111', 'Host User');
    const participantUser = makeUser('22222222-2222-2222-2222-222222222222', 'Attendee User');
    const bannedUser = makeUser('33333333-3333-3333-3333-333333333333', 'Banned User');
    const outsiderUser = makeUser('44444444-4444-4444-4444-444444444444', 'Outsider User');

    const mockProvider = {
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Meetings') {
          return {
            Success: true,
            Results: [{ ID: 'mtg-rls-1', HostUserID: hostUser.ID }],
          };
        }
        if (params.EntityName === 'MJ: Meeting Participants') {
          return {
            Success: true,
            Results: [
              { ID: 'p-1', MeetingID: 'mtg-rls-1', UserID: participantUser.ID, Role: 'Attendee', InviteStatus: 'Accepted', BannedAt: null },
              { ID: 'p-2', MeetingID: 'mtg-rls-1', UserID: bannedUser.ID, Role: 'Attendee', InviteStatus: 'Accepted', BannedAt: new Date() },
            ],
          };
        }
        if (params.EntityName === 'MJ: Meeting Recording Segments') {
          return {
            Success: true,
            Results: [
              {
                ID: 'seg-1',
                MeetingID: 'mtg-rls-1',
                FileID: 'file-1',
                EgressID: 'EG_1',
                SegmentIndex: 1,
                RecordingMode: 'Composite',
                Status: 'Ready',
                StartedAt: new Date('2026-12-15T10:00:00Z'),
                DurationSeconds: 60,
              },
              {
                ID: 'seg-2',
                MeetingID: 'mtg-rls-1',
                FileID: 'file-2',
                EgressID: 'EG_2',
                SegmentIndex: 2,
                RecordingMode: 'AudioOnly',
                Status: 'Ready',
                StartedAt: new Date('2026-12-15T10:02:00Z'),
                DurationSeconds: 45,
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as IMetadataProvider;

    const hostSegments = await ExecuteMeetingRecordingSegments(mockProvider, hostUser, 'mtg-rls-1');
    expect(hostSegments).toHaveLength(2);
    expect(hostSegments[0].SegmentIndex).toBe(1);
    expect(hostSegments[1].SegmentIndex).toBe(2);

    const participantSegments = await ExecuteMeetingRecordingSegments(mockProvider, participantUser, 'mtg-rls-1');
    expect(participantSegments).toHaveLength(2);

    const bannedSegments = await ExecuteMeetingRecordingSegments(mockProvider, bannedUser, 'mtg-rls-1');
    expect(bannedSegments).toEqual([]);

    const outsiderSegments = await ExecuteMeetingRecordingSegments(mockProvider, outsiderUser, 'mtg-rls-1');
    expect(outsiderSegments).toEqual([]);
  });
});
