import { describe, expect, it, vi } from 'vitest';
import {
  FormatMeetCallElapsed,
  MEET_APPLICATION_ID,
  MeetActiveSessionService,
} from '../../public-api';

describe('MeetActiveSessionService', () => {
  it('exposes the canonical MEET_APPLICATION_ID matching .meet-application.json', () => {
    expect(MEET_APPLICATION_ID).toBe('4FBD1C76-BE86-448D-815F-42100DCEC010');
  });

  it('tracks active session start, partial updates, callbacks, and guarded ClearSession', async () => {
    const svc = new MeetActiveSessionService();
    const toggleMic = vi.fn(async () => undefined);
    const toggleCam = vi.fn(async () => undefined);
    const leaveCall = vi.fn(async () => undefined);

    expect(svc.HasActiveCall).toBe(false);
    expect(svc.Current).toBeNull();

    svc.StartSession(
      {
        SessionId: 'mtg-1',
        RoomName: 'mj-mtg-1',
        MeetingId: 'mtg-1',
        Title: 'Weekly Sync',
        SourceDriverClass: 'MeetingsResource',
        MicrophoneEnabled: true,
        CameraEnabled: false,
        ScreenShareEnabled: false,
        ActiveSpeakerName: null,
        ParticipantCount: 3,
        PreviewVideoStream: null,
      },
      {
        ToggleMicrophone: toggleMic,
        ToggleCamera: toggleCam,
        LeaveCall: leaveCall,
      }
    );

    expect(svc.HasActiveCall).toBe(true);
    expect(svc.Current?.RoomName).toBe('mj-mtg-1');
    expect(svc.Current?.DocumentPipOpen).toBe(false);

    svc.UpdateSession({ ActiveSpeakerName: 'Ada', ParticipantCount: 4 });
    svc.SetDocumentPipOpen(true);
    expect(svc.Current?.ActiveSpeakerName).toBe('Ada');
    expect(svc.Current?.ParticipantCount).toBe(4);
    expect(svc.Current?.DocumentPipOpen).toBe(true);

    await svc.ToggleMicrophone();
    await svc.ToggleCamera();
    expect(toggleMic).toHaveBeenCalledTimes(1);
    expect(toggleCam).toHaveBeenCalledTimes(1);

    // Mismatched sessionId must NOT clear the active call
    svc.ClearSession('other-mtg');
    expect(svc.HasActiveCall).toBe(true);

    // LeaveCall triggers callback and clears session
    await svc.LeaveCall();
    expect(leaveCall).toHaveBeenCalledTimes(1);
    expect(svc.HasActiveCall).toBe(false);
    expect(svc.Current).toBeNull();
  });

  it('formats elapsed call duration as MM:SS or H:MM:SS cleanly', () => {
    expect(FormatMeetCallElapsed(0)).toBe('00:00');
    expect(FormatMeetCallElapsed(65)).toBe('01:05');
    expect(FormatMeetCallElapsed(3661)).toBe('1:01:01');
    expect(FormatMeetCallElapsed(-5)).toBe('00:00');
  });
});
