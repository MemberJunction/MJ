import { describe, expect, it, vi } from 'vitest';
import {
  CreateMeetSessionOwnerToken,
  FormatMeetCallElapsed,
  MEET_APPLICATION_ID,
  MeetActiveSessionService,
  type MeetActiveSessionRegistration,
} from '../../public-api';

/** A registration snapshot for `sessionId` with sensible defaults. */
function registration(sessionId: string, overrides: Partial<MeetActiveSessionRegistration> = {}): MeetActiveSessionRegistration {
  return {
    SessionId: sessionId,
    RoomName: `mj-${sessionId}`,
    MeetingId: sessionId,
    Title: 'Acme Corp sync',
    SourceDriverClass: 'MeetingsResource',
    MicrophoneEnabled: true,
    CameraEnabled: false,
    ScreenShareEnabled: false,
    ActiveSpeakerName: null,
    ParticipantCount: 2,
    PreviewVideoStream: null,
    ...overrides,
  };
}

describe('MeetActiveSessionService', () => {
  it('exposes the canonical MEET_APPLICATION_ID matching .meet-application.json', () => {
    expect(MEET_APPLICATION_ID).toBe('4FBD1C76-BE86-448D-815F-42100DCEC010');
  });

  it('mints unique owner tokens', () => {
    const a = CreateMeetSessionOwnerToken();
    const b = CreateMeetSessionOwnerToken();
    expect(a).not.toBe(b);
  });

  it('tracks registration, owner-scoped partial updates, callbacks, and owner-scoped unregister', async () => {
    const svc = new MeetActiveSessionService();
    const owner = CreateMeetSessionOwnerToken();
    const toggleMic = vi.fn(async () => undefined);
    const toggleCam = vi.fn(async () => undefined);
    const leaveCall = vi.fn(async () => undefined);

    expect(svc.HasActiveCall).toBe(false);
    expect(svc.HasActiveSession()).toBe(false);
    expect(svc.Current).toBeNull();

    const registered = svc.RegisterSession(registration('mtg-1', { Title: 'Weekly Sync', ParticipantCount: 3 }), owner, {
      ToggleMicrophone: toggleMic,
      ToggleCamera: toggleCam,
      LeaveCall: leaveCall,
    });

    expect(registered).toBe(true);
    expect(svc.HasActiveSession()).toBe(true);
    expect(svc.IsSessionOwner(owner)).toBe(true);
    expect(svc.Current?.RoomName).toBe('mj-mtg-1');
    expect(svc.Current?.DocumentPipOpen).toBe(false);

    expect(svc.UpdateSession({ ActiveSpeakerName: 'Ada', ParticipantCount: 4 }, owner)).toBe(true);
    svc.SetDocumentPipOpen(true);
    expect(svc.Current?.ActiveSpeakerName).toBe('Ada');
    expect(svc.Current?.ParticipantCount).toBe(4);
    expect(svc.Current?.DocumentPipOpen).toBe(true);

    await svc.ToggleMicrophone();
    await svc.ToggleCamera();
    expect(toggleMic).toHaveBeenCalledTimes(1);
    expect(toggleCam).toHaveBeenCalledTimes(1);

    // A foreign token must NOT clear the active call
    expect(svc.UnregisterSession('someone-else')).toBe(false);
    expect(svc.HasActiveCall).toBe(true);

    // LeaveCall triggers callback and clears session
    await svc.LeaveCall();
    expect(leaveCall).toHaveBeenCalledTimes(1);
    expect(svc.HasActiveCall).toBe(false);
    expect(svc.Current).toBeNull();
  });

  describe('single-call ownership', () => {
    it('refuses registering B while A is active, and B can never hijack A', async () => {
      const svc = new MeetActiveSessionService();
      const ownerA = CreateMeetSessionOwnerToken('a');
      const ownerB = CreateMeetSessionOwnerToken('b');
      const toggleA = vi.fn();
      const toggleB = vi.fn();

      expect(svc.RegisterSession(registration('mtg-a', { Title: 'A' }), ownerA, { ToggleMicrophone: toggleA })).toBe(true);
      expect(svc.SetImmersive(true, ownerA)).toBe(true);

      // B cannot register over A
      expect(svc.RegisterSession(registration('mtg-b', { Title: 'B' }), ownerB, { ToggleMicrophone: toggleB })).toBe(false);
      expect(svc.Current?.Title).toBe('A');
      expect(svc.Current?.MeetingId).toBe('mtg-a');

      // B's updates, immersive changes and unregistration are strict no-ops
      expect(svc.UpdateSession({ Title: 'B', MicrophoneEnabled: false }, ownerB)).toBe(false);
      expect(svc.SetImmersive(false, ownerB)).toBe(false);
      expect(svc.UnregisterSession(ownerB)).toBe(false);
      expect(svc.Current?.Title).toBe('A');
      expect(svc.Current?.MicrophoneEnabled).toBe(true);
      expect(svc.ImmersiveModeActive).toBe(true);
      expect(svc.HasActiveSession()).toBe(true);

      // The PiP's controls still drive A, never B
      await svc.ToggleMicrophone();
      expect(toggleA).toHaveBeenCalledTimes(1);
      expect(toggleB).not.toHaveBeenCalled();

      // A's own updates still apply
      expect(svc.UpdateSession({ MicrophoneEnabled: false }, ownerA)).toBe(true);
      expect(svc.Current?.MicrophoneEnabled).toBe(false);

      // Once A unregisters, B may register
      expect(svc.UnregisterSession(ownerA)).toBe(true);
      expect(svc.ImmersiveModeActive).toBe(false);
      expect(svc.RegisterSession(registration('mtg-b', { Title: 'B' }), ownerB)).toBe(true);
      expect(svc.Current?.Title).toBe('B');
    });

    it('lets the same owner re-register (reconnect) without being refused', () => {
      const svc = new MeetActiveSessionService();
      const owner = CreateMeetSessionOwnerToken();
      expect(svc.RegisterSession(registration('mtg-1'), owner)).toBe(true);
      expect(svc.RegisterSession(registration('mtg-1', { Title: 'Renamed' }), owner)).toBe(true);
      expect(svc.Current?.Title).toBe('Renamed');
    });

    it('rejects an empty owner token', () => {
      const svc = new MeetActiveSessionService();
      expect(svc.RegisterSession(registration('mtg-1'), '')).toBe(false);
      expect(svc.HasActiveSession()).toBe(false);
    });

    it('ForceClearSession clears any owner (global sign-out)', () => {
      const svc = new MeetActiveSessionService();
      const owner = CreateMeetSessionOwnerToken();
      svc.RegisterSession(registration('mtg-1'), owner);
      svc.SetImmersive(true, owner);
      svc.ForceClearSession();
      expect(svc.HasActiveSession()).toBe(false);
      expect(svc.ImmersiveModeActive).toBe(false);
      expect(svc.IsSessionOwner(owner)).toBe(false);
    });
  });

  describe('ImmersiveModeActive$', () => {
    it('starts false and emits only on change', () => {
      const svc = new MeetActiveSessionService();
      const owner = CreateMeetSessionOwnerToken();
      svc.RegisterSession(registration('mtg-1'), owner);
      const seen: boolean[] = [];
      const sub = svc.ImmersiveModeActive$.subscribe((v) => seen.push(v));
      expect(svc.ImmersiveModeActive).toBe(false);
      svc.SetImmersive(true, owner);
      svc.SetImmersive(true, owner);
      svc.SetImmersive(false, owner);
      sub.unsubscribe();
      expect(seen).toEqual([false, true, false]);
    });

    it('cannot be set without an owned session', () => {
      const svc = new MeetActiveSessionService();
      expect(svc.SetImmersive(true, 'nobody')).toBe(false);
      expect(svc.ImmersiveModeActive).toBe(false);
    });

    it('minimizing (immersive off) keeps the call alive', () => {
      const svc = new MeetActiveSessionService();
      const owner = CreateMeetSessionOwnerToken();
      svc.RegisterSession(registration('mtg-1'), owner);
      svc.SetImmersive(true, owner);
      svc.SetImmersive(false, owner);
      expect(svc.HasActiveCall).toBe(true);
      expect(svc.ImmersiveModeActive).toBe(false);
    });

    it('resets to false when the owner unregisters', () => {
      const svc = new MeetActiveSessionService();
      const owner = CreateMeetSessionOwnerToken();
      svc.RegisterSession(registration('mtg-1'), owner);
      svc.SetImmersive(true, owner);
      svc.UnregisterSession('other');
      expect(svc.ImmersiveModeActive).toBe(true);
      svc.UnregisterSession(owner);
      expect(svc.ImmersiveModeActive).toBe(false);
    });

    it('resets to false on LeaveCall, even when the leave callback throws', async () => {
      const svc = new MeetActiveSessionService();
      const owner = CreateMeetSessionOwnerToken();
      svc.RegisterSession(registration('mtg-2'), owner, { LeaveCall: () => Promise.reject(new Error('network')) });
      svc.SetImmersive(true, owner);
      await expect(svc.LeaveCall()).rejects.toThrow('network');
      expect(svc.ImmersiveModeActive).toBe(false);
      expect(svc.HasActiveCall).toBe(false);
    });

    it("ReturnToCall asks the call host to bring the call back on screen (the PiP's Return)", async () => {
      const svc = new MeetActiveSessionService();
      const owner = CreateMeetSessionOwnerToken();
      await svc.ReturnToCall();
      const restore = vi.fn(() => {
        svc.SetImmersive(true, owner);
      });
      svc.RegisterSession(registration('mtg-3'), owner, { RestoreCall: restore });
      await svc.ReturnToCall();
      expect(restore).toHaveBeenCalledTimes(1);
      expect(svc.ImmersiveModeActive).toBe(true);
    });

    it('carries the optional AI status and stage mode on the snapshot', () => {
      const svc = new MeetActiveSessionService();
      const owner = CreateMeetSessionOwnerToken();
      svc.RegisterSession(registration('mtg-1'), owner);
      svc.UpdateSession({ AiAgentStatus: 'Sage is taking notes', StageMode: 'whiteboard' }, owner);
      expect(svc.Current?.AiAgentStatus).toBe('Sage is taking notes');
      expect(svc.Current?.StageMode).toBe('whiteboard');
    });
  });

  it('formats elapsed call duration as MM:SS or H:MM:SS cleanly', () => {
    expect(FormatMeetCallElapsed(0)).toBe('00:00');
    expect(FormatMeetCallElapsed(65)).toBe('01:05');
    expect(FormatMeetCallElapsed(3661)).toBe('1:01:01');
    expect(FormatMeetCallElapsed(-5)).toBe('00:00');
  });
});
