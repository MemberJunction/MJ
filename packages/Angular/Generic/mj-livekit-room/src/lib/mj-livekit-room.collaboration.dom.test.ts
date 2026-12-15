import { describe, it, expect, vi, afterEach } from 'vitest';
import { Subject } from 'rxjs';
import { renderComponentFixture, clearOverlayContainers } from '@memberjunction/ng-test-utils';
import { RunView, UserInfo, type IMetadataProvider, type RunViewResult } from '@memberjunction/core';
import { GraphQLFileStorageClient, GraphQLMeetingClient } from '@memberjunction/graphql-dataprovider';
import { LIVEKIT_ROOM_CONTROLLER_FACTORY } from '@memberjunction/ng-livekit-room';
import {
  LiveKitRoomEventBus,
  type ILiveKitRoomController,
  type LiveKitCaptionSegment,
  type LiveKitReactionMessage,
  type LiveKitRoomState,
  type LiveKitTextStreamEvent,
} from '@memberjunction/livekit-room-core';
import { MJLiveKitRoomComponent } from './mj-livekit-room.component';

function fakeRoomController(): ILiveKitRoomController {
  return {
    State: {
      Status: 'connected',
      RoomName: 'mj-collab-room',
      Local: undefined,
      Remote: [],
      LocalMedia: { MicrophoneEnabled: false, CameraEnabled: false, ScreenShareEnabled: false },
      ActiveSpeakerIdentities: [],
      LastSpokeAtByIdentity: {},
      RaisedHands: [],
    },
    Events: new LiveKitRoomEventBus(),
    State$: new Subject<LiveKitRoomState>().asObservable(),
    TextStreams$: new Subject<LiveKitTextStreamEvent>().asObservable(),
    Captions$: new Subject<LiveKitCaptionSegment>().asObservable(),
    Reactions$: new Subject<LiveKitReactionMessage>().asObservable(),
    Connect: vi.fn(async () => true),
    Disconnect: vi.fn(async () => undefined),
    SetMicrophoneEnabled: vi.fn(async () => true),
    SetCameraEnabled: vi.fn(async () => true),
    SetScreenShareEnabled: vi.fn(async () => true),
    SwitchDevice: vi.fn(async () => undefined),
    ListDevices: vi.fn(async () => []),
    GetActiveDeviceId: vi.fn(() => null),
    SendData: vi.fn(async () => true),
    SendText: vi.fn(async () => true),
    SendFile: vi.fn(async () => true),
    RegisterRpcMethod: vi.fn(() => () => undefined),
    UnregisterRpcMethod: vi.fn(),
    PerformRpc: vi.fn(async () => ''),
    StartAudio: vi.fn(async () => undefined),
    SetNoiseFilterEnabled: vi.fn(async () => true),
    SetBackgroundEffect: vi.fn(async () => true),
    Dispose: vi.fn(),
  };
}

describe('MJLiveKitRoomComponent Collaboration Wiring (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearOverlayContainers();
  });

  it('hydrates chat archive via RunView ResultType simple, sends DM/file chat, toggles captions, and saves whiteboard artifact', async () => {
    const user = new UserInfo(undefined, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Host Alice', Email: 'alice@example.test' });
    const savedEntities: Array<{ entityName: string; fields: Record<string, string | number | undefined> }> = [];

    interface MockSavedArtifactRecord {
      ID: string;
      Name?: string;
      TypeID?: string;
      ArtifactID?: string;
      VersionNumber?: number;
      ContentMode?: string;
      Content?: string;
      NewRecord: () => boolean;
      Save: () => Promise<boolean>;
    }

    const mockProvider: Pick<IMetadataProvider, 'CurrentUser' | 'GetEntityObject'> = {
      CurrentUser: user,
      GetEntityObject: (async (entityName: string) => {
        const record: MockSavedArtifactRecord = {
          ID: entityName === 'MJ: Artifacts' ? 'art-wb-1' : 'art-ver-1',
          NewRecord: () => true,
          Save: async () => {
            savedEntities.push({
              entityName,
              fields: {
                Name: record.Name,
                TypeID: record.TypeID,
                ArtifactID: record.ArtifactID,
                VersionNumber: record.VersionNumber,
                ContentMode: record.ContentMode,
                Content: record.Content,
              },
            });
            return true;
          },
        };
        return record;
      }) as IMetadataProvider['GetEntityObject'],
    };

    const runViewCalls: Array<{ EntityName: string; ResultType?: string }> = [];
    const rvMock: Pick<RunView, 'RunView'> = {
      RunView: (async (params: { EntityName: string; ResultType?: string }): Promise<RunViewResult<object>> => {
        runViewCalls.push({ EntityName: params.EntityName, ResultType: params.ResultType });
        if (params.EntityName === 'MJ: Meetings') {
          return {
            Success: true,
            Results: [{ ChatPolicy: 'Everyone', TranscriptID: null, CaptionsFileID: null }],
            UserNotification: null,
            ErrorMessage: '',
            ExecutionTime: 0,
            TotalRowCount: 1,
            RowCount: 1,
          };
        }
        if (params.EntityName === 'MJ: Meeting Chat Messages') {
          return {
            Success: true,
            Results: [
              {
                ID: 'chat-1',
                SenderUserID: user.ID,
                SenderIdentity: `user_${user.ID.toLowerCase()}`,
                SenderDisplayName: 'Host Alice',
                Scope: 'Everyone',
                RecipientUserID: null,
                RecipientIdentity: null,
                ParentMessageID: null,
                Body: 'Welcome to the room archive',
                AttachmentsJSON: JSON.stringify([{ FileID: 'file-1', FileName: 'brief.pdf' }]),
                ReactionsJSON: null,
                SentAt: new Date().toISOString(),
              },
            ],
            UserNotification: null,
            ErrorMessage: '',
            ExecutionTime: 0,
            TotalRowCount: 1,
            RowCount: 1,
          };
        }
        return { Success: true, Results: [], UserNotification: null, ErrorMessage: '', ExecutionTime: 0, TotalRowCount: 0, RowCount: 0 };
      }) as RunView['RunView'],
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rvMock as RunView);

    const sendChatSpy = vi.spyOn(GraphQLMeetingClient.prototype, 'SendMeetingChatMessage').mockResolvedValue({
      Success: true,
      Message: {
        ID: 'chat-2',
        MeetingID: 'mtg-1',
        SenderUserID: user.ID,
        SenderIdentity: `user_${user.ID.toLowerCase()}`,
        SenderDisplayName: 'Host Alice',
        Scope: 'DM',
        RecipientUserID: '22222222-2222-4222-8222-222222222222',
        RecipientIdentity: 'user_22222222-2222-4222-8222-222222222222',
        Body: 'Private note',
        SentAt: new Date().toISOString(),
        IsDeleted: false,
      },
    });

    const startCaptionsSpy = vi.spyOn(GraphQLMeetingClient.prototype, 'StartMeetingCaptions').mockResolvedValue({
      Success: true,
      TranscriptID: 'tr-100',
    });
    const stopCaptionsSpy = vi.spyOn(GraphQLMeetingClient.prototype, 'StopMeetingCaptions').mockResolvedValue({
      Success: true,
      TranscriptID: 'tr-100',
      CaptionsFileID: 'file-vtt-100',
      WebVTTContent: 'WEBVTT\n',
    });

    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: fakeRoomController }],
      inputs: {
        AutoStart: false,
        Mode: 'preview',
        MeetingID: 'mtg-1',
        IsHost: true,
        Provider: mockProvider as IMetadataProvider,
      },
    });
    await f.componentInstance.HydrateChatArchive();

    expect(runViewCalls.find((c) => c.EntityName === 'MJ: Meeting Chat Messages')?.ResultType).toBe('simple');
    expect(runViewCalls.find((c) => c.EntityName === 'MJ: Meetings')?.ResultType).toBe('simple');

    // Composed DM message persists through GraphQLMeetingClient
    await f.componentInstance.OnChatComposed({
      Text: 'Private note',
      Scope: 'DM',
      RecipientIdentity: 'user_22222222-2222-4222-8222-222222222222',
    });
    expect(sendChatSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        MeetingID: 'mtg-1',
        Scope: 'DM',
        RecipientUserID: '22222222-2222-4222-8222-222222222222',
        Body: 'Private note',
      }),
    );

    // Captions start -> stop sets TranscriptID + CaptionsFileID (D9)
    await f.componentInstance.OnCaptionsToggled(true);
    expect(startCaptionsSpy).toHaveBeenCalledWith('mtg-1');
    expect(f.componentInstance.TranscriptID).toBe('tr-100');

    await f.componentInstance.OnCaptionsToggled(false);
    expect(stopCaptionsSpy).toHaveBeenCalledWith('mtg-1');
    expect(f.componentInstance.CaptionsFileID).toBe('file-vtt-100');

    // Whiteboard snapshot save writes MJ: Artifacts + MJ: Artifact Versions
    const artifactSpy = vi.fn();
    f.componentInstance.WhiteboardArtifactSaved.subscribe(artifactSpy);
    const saved = await f.componentInstance.OnSaveWhiteboardArtifact({
      Title: 'Sprint Diagram',
      SnapshotJson: JSON.stringify({ elements: [{ id: 'shape-1' }] }),
    });
    expect(saved).toEqual({ ArtifactID: 'art-wb-1', VersionID: 'art-ver-1' });
    expect(savedEntities.map((s) => s.entityName)).toEqual(['MJ: Artifacts', 'MJ: Artifact Versions']);
    expect(savedEntities[0].fields.TypeID).toBe('D37C0785-C5FD-42B4-9442-D48B076E2BA4');
    expect(savedEntities[1].fields.VersionNumber).toBe(1);
    expect(savedEntities[1].fields.ContentMode).toBe('Text');
    expect(artifactSpy).toHaveBeenCalledWith({
      ArtifactID: 'art-wb-1',
      VersionID: 'art-ver-1',
      Name: 'Sprint Diagram',
    });

    // Chat file upload stages persistent MJ: Files attachment descriptor
    const uploadSpy = vi.spyOn(GraphQLFileStorageClient.prototype, 'UploadFile').mockResolvedValue({
      Success: true,
      FileID: 'file-chat-99',
    });
    const testFile = new File(['hello pdf'], 'agenda.pdf', { type: 'application/pdf' });
    const staged = await f.componentInstance.OnChatFileSelected(testFile);
    expect(uploadSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        FileName: 'agenda.pdf',
        MimeType: 'application/pdf',
        PathPrefix: 'meetings/mtg-1/chat',
      }),
    );
    expect(staged).toMatchObject({ FileID: 'file-chat-99', FileName: 'agenda.pdf' });
    expect(f.componentInstance.PendingChatAttachments).toHaveLength(1);
  });
});
