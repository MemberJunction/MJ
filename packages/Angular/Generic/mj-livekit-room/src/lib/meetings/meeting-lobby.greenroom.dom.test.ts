import '@angular/compiler';
import { ChangeDetectorRef } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import type { MeetingInfo, RealtimeModelVoices } from '@memberjunction/graphql-dataprovider';
import {
  FormatMeetingRange,
  MapMeetAgentBehaviorToTurnSettings,
  type ILiveKitPreviewBackgroundEffects,
  type LiveKitBackgroundEffect,
  type LiveKitPreviewEffectResult,
} from '@memberjunction/livekit-room-core';
import {
  GREEN_ROOM_PREVIEW_EFFECTS_FACTORY,
  MJMeetingLobbyComponent,
  ResolveLobbyRecordingBadge,
  type MJMeetingLobbyJoinPrefs,
} from './meeting-lobby.component';
import type { MeetAgentOption } from './meet-agent-catalog';

const AGENTS: MeetAgentOption[] = [
  { ID: 'AGENT-SAGE', Name: 'Sage', Description: 'Meeting co-host', AllowModelOverride: true, DefaultModelId: null },
  { ID: 'AGENT-LOCKED', Name: 'Locked Analyst', Description: 'No model override', AllowModelOverride: false },
];

const MODELS: RealtimeModelVoices[] = [
  {
    ModelID: 'MODEL-LIVE',
    ModelName: 'Live Native Audio',
    Voices: [
      { ID: 'aoede', Name: 'Aoede' },
      { ID: 'puck', Name: 'Puck' },
    ],
  },
  { ModelID: 'MODEL-RT', ModelName: 'Realtime Voice', Voices: [{ ID: 'echo', Name: 'Echo' }] },
];

function makeMeeting(overrides: Partial<MeetingInfo> = {}): MeetingInfo {
  return {
    ID: 'mtg-gr-2',
    Title: 'Acme Corp — Q4 Enterprise Renewal',
    Description: 'Seat count, SSO and rollout plan.',
    HostUserID: 'user-host',
    HostUserName: 'Elena Vance',
    RoomName: 'mj-mtg-gr-2',
    Status: 'Scheduled',
    ScheduledStartAt: '2026-12-17T20:00:00.000Z',
    ScheduledEndAt: '2026-12-17T20:45:00.000Z',
    AllowPhoneDialIn: false,
    RecordingPolicy: 'Allowed',
    ChatPolicy: 'Everyone',
    SourceRecordID: 'deal-42',
    CreatedAt: '2026-12-15T12:00:00.000Z',
    UpdatedAt: '2026-12-15T12:00:00.000Z',
    Participants: [
      { ID: 'p-1', MeetingID: 'mtg-gr-2', UserID: 'user-host', UserName: 'Elena Vance', Role: 'Host', InviteStatus: 'Accepted' },
      { ID: 'p-2', MeetingID: 'mtg-gr-2', UserID: 'user-2', UserName: 'Marcus Chen', Role: 'Attendee', InviteStatus: 'Invited' },
      { ID: 'p-3', MeetingID: 'mtg-gr-2', ExternalEmail: 'priya@acme.example', Role: 'Guest', InviteStatus: 'Invited' },
    ],
    ...overrides,
  };
}

/** Records effect requests and returns a processed stream for every non-`none` effect on a live track. */
class RecordingEffects implements ILiveKitPreviewBackgroundEffects {
  public readonly Calls: LiveKitBackgroundEffect[] = [];
  public readonly Dispose = vi.fn(async () => undefined);
  public async Apply(raw: MediaStreamTrack | null, effect: LiveKitBackgroundEffect): Promise<LiveKitPreviewEffectResult> {
    this.Calls.push(effect);
    return raw && effect.Kind !== 'none' ? { Stream: { id: 'processed' } as MediaStream, Status: 'applied' } : { Stream: null, Status: 'none' };
  }
}

function render(inputs: Record<string, unknown>, effects?: ILiveKitPreviewBackgroundEffects) {
  return renderComponentFixture(MJMeetingLobbyComponent, {
    providers: effects ? [{ provide: GREEN_ROOM_PREVIEW_EFFECTS_FACTORY, useValue: () => effects }] : [],
    inputs: { Meeting: makeMeeting(), ...inputs },
  });
}

function rerender(f: ReturnType<typeof render>): void {
  f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
  f.detectChanges();
}

describe('MJMeetingLobbyComponent — MJ Meet 2.0 Green Room (DOM)', () => {
  beforeEach(() => {
    const settings = new Map<string, string>();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => settings.get(key));
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation((key: string, value: string) => {
      settings.set(key, value);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the balanced two-column layout: 16:9 preview with round Mic/Cam overlay, pills, and a 3-column device row', () => {
    const f = render({});
    expect(query(f, '[data-testid="greenroom-preview"]')).not.toBeNull();
    const mic = query(f, '[data-testid="greenroom-mic-toggle"]') as HTMLButtonElement;
    const cam = query(f, '[data-testid="greenroom-cam-toggle"]') as HTMLButtonElement;
    expect(mic.classList.contains('mj-btn--circle')).toBe(true);
    expect(cam.classList.contains('mj-btn--circle')).toBe(true);
    expect(mic.closest('[data-testid="greenroom-preview"]')).not.toBeNull();

    const pills = ['greenroom-bg-none', 'greenroom-bg-blur', 'greenroom-bg-studio'].map(
      (id) => (query(f, `[data-testid="${id}"]`) as HTMLButtonElement).textContent?.trim(),
    );
    expect(pills).toEqual(['Off', 'Soft Blur', 'Studio']);

    const row = query(f, '[data-testid="greenroom-device-row"]') as HTMLElement;
    expect(row.querySelector('[data-testid="greenroom-mic-select"]')).not.toBeNull();
    expect(row.querySelector('[data-testid="greenroom-cam-select"]')).not.toBeNull();
    expect(row.querySelector('[data-testid="greenroom-speaker-select"]')).not.toBeNull();
    expect(query(f, '[data-testid="greenroom-test-speaker"]')).not.toBeNull();

    expect(query(f, '[data-testid="greenroom-join-btn"]')?.textContent).toContain('Join meeting now');
    expect(query(f, '[data-testid="greenroom-invite-btn"]')?.textContent).toContain('Invite people or copy guest link');
  });

  it('applies Soft Blur and Studio live through the preview effects pipeline (Studio = first studio backdrop)', async () => {
    const effects = new RecordingEffects();
    const f = render({}, effects);
    const lobby = f.componentInstance;

    (query(f, '[data-testid="greenroom-bg-blur"]') as HTMLButtonElement).click();
    expect(lobby.BackgroundMode).toBe('blur');
    expect(lobby.CurrentJoinPrefs.backgroundEffect).toEqual({ Kind: 'blur' });

    (query(f, '[data-testid="greenroom-bg-studio"]') as HTMLButtonElement).click();
    expect(lobby.BackgroundMode).toBe('image');
    expect(lobby.CurrentJoinPrefs.backgroundEffect).toEqual({ Kind: 'image', ImageUrl: lobby.VirtualBackgroundPresets[0].ImageUrl });
    rerender(f);
    expect(queryAll(f, '[data-testid="greenroom-bg-presets"] button').length).toBe(lobby.VirtualBackgroundPresets.length);

    (query(f, '[data-testid="greenroom-bg-none"]') as HTMLButtonElement).click();
    expect(lobby.CurrentJoinPrefs.backgroundEffect).toEqual({ Kind: 'none' });
    rerender(f);
    expect(query(f, '[data-testid="greenroom-bg-none"]')?.getAttribute('aria-checked')).toBe('true');
  });

  it('shows the meeting title, participant / status chips, linked record chip, and local-time schedule', () => {
    const f = render({ SourceEntityName: 'Deals', SourceRecordLabel: 'Acme Q4 Renewal' });
    expect(query(f, '[data-testid="greenroom-title"]')?.textContent).toContain('Acme Corp — Q4 Enterprise Renewal');
    expect(query(f, '[data-testid="greenroom-participant-chip"]')?.textContent).toContain('3 invited');
    expect(query(f, '[data-testid="greenroom-status-chip"]')?.textContent).toContain('Scheduled');
    expect(query(f, '[data-testid="greenroom-linked-record-chip"]')?.textContent).toContain('Deals: Acme Q4 Renewal');
    const expected = FormatMeetingRange('2026-12-17T20:00:00.000Z', '2026-12-17T20:45:00.000Z');
    expect(query(f, '[data-testid="greenroom-schedule-label"]')?.textContent?.trim()).toBe(expected);
  });

  it('reports live presence when participants are in the room', () => {
    const live = makeMeeting({
      Status: 'Live',
      Participants: [
        { ID: 'p-1', MeetingID: 'm', UserID: 'u1', Role: 'Host', InviteStatus: 'Accepted', JoinedAt: '2026-12-16T10:00:00Z' },
        { ID: 'p-2', MeetingID: 'm', UserID: 'u2', Role: 'Attendee', InviteStatus: 'Accepted', JoinedAt: '2026-12-16T10:01:00Z' },
        { ID: 'p-3', MeetingID: 'm', UserID: 'u3', Role: 'Attendee', InviteStatus: 'Accepted', JoinedAt: '2026-12-16T10:01:00Z', LeftAt: '2026-12-16T10:05:00Z' },
      ],
    });
    const f = render({ Meeting: live });
    expect(query(f, '[data-testid="greenroom-participant-chip"]')?.textContent).toContain('2 participants in the room');
    expect(query(f, '[data-testid="greenroom-status-chip"]')?.textContent).toContain('Live now');
  });

  it('renders the honest recording-policy badge for every policy', () => {
    expect(ResolveLobbyRecordingBadge('Allowed').Label).toBe('Recording allowed');
    expect(ResolveLobbyRecordingBadge('Automatic').Label).toBe('Automatic recording');
    expect(ResolveLobbyRecordingBadge('Off').Label).toBe('Recording off');
    expect(ResolveLobbyRecordingBadge(undefined).Label).toBe('Recording off');

    const f = render({ Meeting: makeMeeting({ RecordingPolicy: 'Automatic' }) });
    expect(query(f, '[data-testid="greenroom-recording-badge"]')?.textContent).toContain('Automatic recording');
  });

  it('hides the AI co-host card when no agents are offered and none is preselected', () => {
    const f = render({});
    expect(query(f, '[data-testid="greenroom-ai-card"]')).toBeNull();
    const prefs = f.componentInstance.CurrentJoinPrefs;
    expect(prefs.AgentID).toBeNull();
    expect(prefs.BehaviorMode).toBe('on_cue');
  });

  it('offers the three intent-first behavior chips (On Cue default) and emits agent, behavior, turn settings, model and voice on join', () => {
    const f = render({ AgentOptions: AGENTS, SelectedAgentID: 'AGENT-SAGE', RealtimeModels: MODELS, CanPickModelVoice: true });
    const lobby = f.componentInstance;
    expect(query(f, '[data-testid="greenroom-ai-card"]')?.textContent).toContain('AI Co-Host: Sage');

    const chips = queryAll(f, '[data-testid="greenroom-behavior-group"] button') as HTMLButtonElement[];
    expect(chips.map((c) => c.querySelector('.mj-mtg-lobby__behavior-label')?.textContent?.trim())).toEqual(['On Cue', 'Silent Scribe', 'Co-Host']);
    expect(chips.map((c) => c.querySelector('.mj-mtg-lobby__behavior-hint')?.textContent?.trim())).toEqual([
      'Speaks when named',
      'Notes & tasks; voice muted for you',
      'Proactive partner',
    ]);
    expect(query(f, '[data-testid="greenroom-behavior-on_cue"]')?.getAttribute('aria-checked')).toBe('true');
    expect(query(f, '[data-testid="greenroom-behavior-on_cue"]')?.classList.contains('mj-btn--primary')).toBe(true);
    expect(query(f, '[data-testid="greenroom-behavior-silent_scribe"]')?.classList.contains('mj-btn--secondary')).toBe(true);
    expect(query(f, '[data-testid="greenroom-behavior-co_host"]')?.classList.contains('mj-btn--secondary')).toBe(true);

    const behaviorChanges: string[] = [];
    lobby.BehaviorModeChange.subscribe((m) => behaviorChanges.push(m));
    (query(f, '[data-testid="greenroom-behavior-silent_scribe"]') as HTMLButtonElement).click();
    rerender(f);
    expect(behaviorChanges).toEqual(['silent_scribe']);
    expect(query(f, '[data-testid="greenroom-behavior-silent_scribe"]')?.getAttribute('aria-checked')).toBe('true');
    expect(query(f, '[data-testid="greenroom-behavior-on_cue"]')?.classList.contains('mj-btn--secondary')).toBe(true);
    expect(query(f, '[data-testid="greenroom-behavior-silent_scribe"]')?.classList.contains('mj-btn--primary')).toBe(true);

    lobby.OnModelPicked('MODEL-LIVE');
    lobby.OnVoicePicked(MODELS[0].Voices[0]);

    const joined: MJMeetingLobbyJoinPrefs[] = [];
    lobby.JoinPrefsConfirmed.subscribe((p) => joined.push(p));
    (query(f, '[data-testid="greenroom-join-btn"]') as HTMLButtonElement).click();
    expect(joined).toHaveLength(1);
    expect(joined[0]).toEqual(
      expect.objectContaining({
        AgentID: 'AGENT-SAGE',
        BehaviorMode: 'silent_scribe',
        TurnSettings: MapMeetAgentBehaviorToTurnSettings('silent_scribe'),
        ModelId: 'MODEL-LIVE',
        Voice: MODELS[0].Voices[0],
      }),
    );
    expect(joined[0].TurnSettings.MuteVoiceOutput).toBe(true);
  });

  it('keeps model & voice selection functional in a collapsible tuning row hosting <mj-meet-model-voice-picker>', () => {
    const f = render({ AgentOptions: AGENTS, SelectedAgentID: 'AGENT-SAGE', RealtimeModels: MODELS, CanPickModelVoice: true });
    const lobby = f.componentInstance;
    const toggle = query(f, '[data-testid="greenroom-tuning-toggle"]') as HTMLButtonElement;
    expect(toggle.textContent).toContain('Default model · Default voice');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(query(f, 'mj-meet-model-voice-picker')).toBeNull();

    toggle.click();
    rerender(f);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(query(f, '[data-testid="greenroom-tuning-box"] mj-meet-model-voice-picker')).not.toBeNull();
    const modelSelect = query(f, '[data-testid="mj-mvp-model"]') as HTMLSelectElement;
    expect(modelSelect).not.toBeNull();

    const modelEvents: Array<string | null> = [];
    lobby.ModelIdChange.subscribe((m) => modelEvents.push(m));
    modelSelect.value = 'MODEL-RT';
    modelSelect.dispatchEvent(new Event('change'));
    rerender(f);
    expect(modelEvents).toEqual(['MODEL-RT']);
    expect(lobby.ModelId).toBe('MODEL-RT');
    expect(toggle.textContent).toContain('Realtime Voice · Default voice');
  });

  it('drops a model override when switching to an agent that forbids it, and clears model/voice for people-only', () => {
    const f = render({ AgentOptions: AGENTS, SelectedAgentID: 'AGENT-SAGE', RealtimeModels: MODELS, CanPickModelVoice: true });
    const lobby = f.componentInstance;
    lobby.OnModelPicked('MODEL-LIVE');
    lobby.OnVoicePicked(MODELS[0].Voices[1]);

    const agentEvents: Array<string | null> = [];
    lobby.SelectedAgentIDChange.subscribe((a) => agentEvents.push(a));
    lobby.OnAgentSelected('AGENT-LOCKED');
    expect(agentEvents).toEqual(['AGENT-LOCKED']);
    expect(lobby.ModelId).toBeNull();
    expect(lobby.Voice).toBeNull();
    expect(lobby.EffectiveShowModelPicker).toBe(false);

    lobby.OnAgentSelected(null);
    rerender(f);
    expect(query(f, '[data-testid="greenroom-behavior-group"]')).toBeNull();
    const prefs = lobby.CurrentJoinPrefs;
    expect(prefs.AgentID).toBeNull();
    expect(prefs.ModelId).toBeNull();
    expect(prefs.Voice).toBeNull();
  });

  it('emits InvitePeopleRequested with the meeting and keeps the existing JoinConfirmed payload narrow', () => {
    const f = render({});
    const lobby = f.componentInstance;
    const invites: MeetingInfo[] = [];
    lobby.InvitePeopleRequested.subscribe((m) => invites.push(m));
    (query(f, '[data-testid="greenroom-invite-btn"]') as HTMLButtonElement).click();
    expect(invites.map((m) => m.ID)).toEqual(['mtg-gr-2']);

    const joined: Array<Record<string, boolean>> = [];
    lobby.JoinConfirmed.subscribe((e) => joined.push({ ...e }));
    lobby.OnJoin();
    expect(Object.keys(joined[0]).sort()).toEqual(['startWithAudio', 'startWithVideo']);
  });

  it('hides the invite button when ShowInviteButton is false', () => {
    const f = render({ ShowInviteButton: false });
    expect(query(f, '[data-testid="greenroom-invite-btn"]')).toBeNull();
  });
});
