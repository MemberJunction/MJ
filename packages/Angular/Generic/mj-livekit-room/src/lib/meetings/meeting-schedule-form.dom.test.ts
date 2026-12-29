import fs from 'node:fs';
import path from 'node:path';
import { ChangeDetectorRef } from '@angular/core';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import {
  GraphQLMeetingClient,
  type CreateMeetingInput,
  type MeetingInfo,
  type UpdateMeetingInput,
} from '@memberjunction/graphql-dataprovider';
import { FormatMeetingRange, GetLocalTimeZone, LocalDateTimeInTimeZoneToUtc } from '@memberjunction/livekit-room-core';
import {
  BuildMeetingIcsFileName,
  MJMeetingScheduleFormComponent,
  ResolveScheduleInvitees,
} from './meeting-schedule-form.component';
import type { MeetAgentOption } from './meet-agent-catalog';
import type { MeetIcsInviteDeliveryResult, MeetJoinRequestedEventArgs } from '../widgets/meet-widget-events';

async function settle(f: { detectChanges: () => void; whenStable: () => Promise<void> }): Promise<void> {
  await Promise.resolve();
  f.detectChanges();
  await f.whenStable();
  f.detectChanges();
}

describe('MJMeetingScheduleFormComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders AccessPolicy, ScreenSharePolicy, WaitingRoomEnabled, and toggles Passcode input for external access policies', async () => {
    vi.spyOn(GraphQLMeetingClient.prototype, 'AvailableDialInPhoneNumbers').mockResolvedValue([]);

    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {});
    await settle(f);

    const accessSelect = f.nativeElement.querySelector('[data-testid="schedule-access-policy"]') as HTMLSelectElement;
    const shareSelect = f.nativeElement.querySelector('[data-testid="schedule-share-policy"]') as HTMLSelectElement;
    const wrToggle = f.nativeElement.querySelector('[data-testid="schedule-waiting-room-toggle"]') as HTMLInputElement;

    expect(accessSelect).not.toBeNull();
    expect(shareSelect).not.toBeNull();
    expect(wrToggle).not.toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="schedule-passcode-input"]')).toBeNull();

    f.componentInstance.AccessPolicy = 'Passcode';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    await settle(f);

    expect(f.nativeElement.querySelector('[data-testid="schedule-passcode-input"]')).not.toBeNull();
  });

  it('submits CreateMeeting with AccessPolicy, ScreenSharePolicy, WaitingRoomEnabled, and Passcode', async () => {
    vi.spyOn(GraphQLMeetingClient.prototype, 'AvailableDialInPhoneNumbers').mockResolvedValue([]);
    const createSpy = vi.spyOn(GraphQLMeetingClient.prototype, 'CreateMeeting').mockResolvedValue({
      Success: true,
      Meeting: {
        ID: 'mtg-sched-1',
        Title: 'Partner Briefing',
        HostUserID: 'u-1',
        Status: 'Scheduled',
        AccessPolicy: 'Passcode',
        ScreenSharePolicy: 'HostOnly',
        WaitingRoomEnabled: true,
        HasPasscode: true,
        ChatPolicy: 'Everyone',
        LockState: 'Unlocked',
        RecordingPolicy: 'Off',
        AllowPhoneDialIn: false,
      },
    });

    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {});
    await settle(f);

    f.componentInstance.Title = 'Partner Briefing';
    f.componentInstance.AccessPolicy = 'Passcode';
    f.componentInstance.ScreenSharePolicy = 'HostOnly';
    f.componentInstance.WaitingRoomEnabled = true;
    f.componentInstance.Passcode = '8421';

    await f.componentInstance.OnSubmit();

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        Title: 'Partner Briefing',
        AccessPolicy: 'Passcode',
        ScreenSharePolicy: 'HostOnly',
        WaitingRoomEnabled: true,
        Passcode: '8421',
      }),
    );
  });

  it('uses semantic --mj-* CSS tokens without raw color literals in component styles', () => {
    const source = fs.readFileSync(path.join(__dirname, 'meeting-schedule-form.component.ts'), 'utf-8');
    const rawHexOrRgb = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g;
    expect(source.match(rawHexOrRgb)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// MJ Meet 2.0: unified Create / Edit + rich confirmation (never a forced lobby)
// ---------------------------------------------------------------------------

function meetingInfo(overrides: Partial<MeetingInfo> = {}): MeetingInfo {
  return {
    ID: 'mtg-unified-1',
    Title: 'Q1 Architecture & AI Roadmap',
    HostUserID: 'u-host',
    HostUserName: 'Elena Vance',
    RoomName: 'mj-mtg-unified-1',
    Status: 'Scheduled',
    ScheduledStartAt: '2026-12-17T20:00:00.000Z',
    ScheduledEndAt: '2026-12-17T20:45:00.000Z',
    AllowPhoneDialIn: false,
    RecordingPolicy: 'Allowed',
    ChatPolicy: 'Everyone',
    AccessPolicy: 'Open',
    WaitingRoomEnabled: true,
    JoinCode: 'ROADMAP2026',
    CreatedAt: '2026-12-16T12:00:00.000Z',
    UpdatedAt: '2026-12-16T12:00:00.000Z',
    ...overrides,
  };
}

function fakeClient(overrides: Partial<Record<'CreateMeeting' | 'UpdateMeeting' | 'AvailableDialInPhoneNumbers', ReturnType<typeof vi.fn>>> = {}) {
  const client = {
    CreateMeeting: overrides.CreateMeeting ?? vi.fn().mockResolvedValue({ Success: true, Meeting: meetingInfo() }),
    UpdateMeeting: overrides.UpdateMeeting ?? vi.fn().mockResolvedValue({ Success: true, Meeting: meetingInfo() }),
    AvailableDialInPhoneNumbers: overrides.AvailableDialInPhoneNumbers ?? vi.fn().mockResolvedValue([]),
  };
  type ClientDouble = Pick<GraphQLMeetingClient, 'CreateMeeting' | 'UpdateMeeting' | 'AvailableDialInPhoneNumbers'>;
  const double: ClientDouble = client;
  return { client, override: double as GraphQLMeetingClient };
}

const AGENT_OPTIONS: MeetAgentOption[] = [{ ID: 'AGENT-SAGE', Name: 'Sage' }];

describe('MJMeetingScheduleFormComponent — unified Create & Edit (MJ Meet 2.0)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('create mode: calm plain-language header with no internal jargon, local zone default, and constrained width', async () => {
    const { override } = fakeClient();
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, { inputs: { MeetingClientOverride: override, AgentOptions: AGENT_OPTIONS } });
    await settle(f);
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('Schedule meeting');
    expect(text).not.toContain('Core MJ meeting');
    expect(f.componentInstance.EffectiveMode).toBe('create');
    expect(f.componentInstance.TimeZone).toBe(GetLocalTimeZone() ?? 'UTC');
    expect(f.nativeElement.querySelector('[data-testid="schedule-local-preview"]')).not.toBeNull();
    const source = fs.readFileSync(path.join(__dirname, 'meeting-schedule-form.component.ts'), 'utf-8');
    expect(source).toContain('max-width: 680px');
  });

  it('labels the viewer zone "(local)" and gives the time zone a wide, ellipsizing column so it never clips mid-word', async () => {
    const { override } = fakeClient();
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, { inputs: { MeetingClientOverride: override, AgentOptions: AGENT_OPTIONS } });
    await settle(f);
    const form = f.componentInstance;
    const local = form.LocalTimeZone ?? 'UTC';
    expect(form.TimeZoneOptionLabel(local)).toBe(form.LocalTimeZone ? `${local} (local)` : local);
    expect(form.TimeZoneOptionLabel('Pacific/Auckland')).toBe(local === 'Pacific/Auckland' ? 'Pacific/Auckland (local)' : 'Pacific/Auckland');
    const options = Array.from(f.nativeElement.querySelectorAll('[data-testid="schedule-timezone-select"] option') as NodeListOf<HTMLOptionElement>);
    expect(options.some((o) => o.textContent?.includes('(your zone)'))).toBe(false);
    if (form.LocalTimeZone) {
      expect(options.some((o) => o.textContent?.trim() === `${form.LocalTimeZone} (local)`)).toBe(true);
    }
    const source = fs.readFileSync(path.join(__dirname, 'meeting-schedule-form.component.ts'), 'utf-8');
    expect(source).toContain('grid-template-columns: minmax(0, 1.35fr) minmax(116px, 0.85fr) minmax(0, 1.55fr)');
    const selectRule = source.slice(source.indexOf('select.mj-mtg-form__input {'));
    expect(selectRule.slice(0, selectRule.indexOf('}'))).toMatch(/text-overflow:\s*ellipsis/);
  });

  it('renders the Agenda textarea in the UI font, never the browser monospace default', () => {
    const source = fs.readFileSync(path.join(__dirname, 'meeting-schedule-form.component.ts'), 'utf-8');
    const textareaRule = source.slice(source.indexOf('.mj-mtg-form__textarea {'));
    expect(textareaRule.slice(0, textareaRule.indexOf('}'))).toContain('font-family: inherit');
  });

  it('create mode: converts the wall-clock start in the chosen zone, adds the AI co-host, and keeps the record link', async () => {
    const { client, override } = fakeClient();
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: {
        MeetingClientOverride: override,
        AgentOptions: AGENT_OPTIONS,
        SourceEntityID: 'ENT-DEALS',
        SourceRecordID: 'deal-42',
        SourceEntityName: 'Deals',
        SourceRecordLabel: 'Acme Q4 Renewal',
      },
    });
    await settle(f);
    expect(f.nativeElement.querySelector('[data-testid="schedule-linked-record"]')?.textContent).toContain('Deals: Acme Q4 Renewal');

    const form = f.componentInstance;
    form.Title = 'Q1 Architecture & AI Roadmap';
    form.OnTimeZoneChanged('America/Chicago');
    form.StartAt = '2026-12-17T14:00';
    form.DurationMinutes = 45;
    form.OnCoHostAgentChanged('AGENT-SAGE');
    form.OnCoHostBehaviorChanged('silent_scribe');
    await form.OnSubmit();

    const input = client.CreateMeeting.mock.calls[0][0] as CreateMeetingInput;
    expect(input.ScheduledStartAt?.toISOString()).toBe('2026-12-17T20:00:00.000Z');
    expect(input.ScheduledEndAt?.toISOString()).toBe('2026-12-17T20:45:00.000Z');
    expect(input.SourceEntityID).toBe('ENT-DEALS');
    expect(input.SourceRecordID).toBe('deal-42');
    expect(input.Participants).toEqual([{ AgentID: 'AGENT-SAGE', Role: 'Agent' }]);
  });

  it('create mode: Remove link drops the source record from the persisted meeting', async () => {
    const { client, override } = fakeClient();
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { MeetingClientOverride: override, AgentOptions: [], SourceEntityID: 'ENT-DEALS', SourceRecordID: 'deal-42' },
    });
    await settle(f);
    (f.nativeElement.querySelector('[data-testid="schedule-unlink-record"]') as HTMLButtonElement).click();
    f.componentInstance.Title = 'Unlinked sync';
    await f.componentInstance.OnSubmit();
    const input = client.CreateMeeting.mock.calls[0][0] as CreateMeetingInput;
    expect(input.SourceEntityID).toBeUndefined();
    expect(input.SourceRecordID).toBeUndefined();
  });

  it('edit mode: seeds the same form from ExistingMeeting (times in zone, duration, co-host) and calls UpdateMeeting', async () => {
    const existing = meetingInfo({
      Participants: [
        { ID: 'p-1', MeetingID: 'mtg-unified-1', UserID: 'u-2', UserName: 'Marcus Chen', Role: 'Attendee', InviteStatus: 'Invited' },
        { ID: 'p-2', MeetingID: 'mtg-unified-1', AgentID: 'AGENT-SAGE', AgentName: 'Sage', Role: 'Agent', InviteStatus: 'Accepted' },
      ],
    });
    const { client, override } = fakeClient({ UpdateMeeting: vi.fn().mockResolvedValue({ Success: true, Meeting: existing }) });
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { Mode: 'edit', ExistingMeeting: existing, MeetingClientOverride: override, AgentOptions: AGENT_OPTIONS },
    });
    await settle(f);
    const form = f.componentInstance;
    expect(form.EffectiveMode).toBe('edit');
    expect(f.nativeElement.textContent).toContain('Edit meeting');
    expect(form.Title).toBe('Q1 Architecture & AI Roadmap');
    expect(form.DurationMinutes).toBe(45);
    expect(form.AccessPolicy).toBe('Open');
    expect(form.WaitingRoomEnabled).toBe(true);
    expect(form.CoHostAgentID).toBe('AGENT-SAGE');
    expect(LocalDateTimeInTimeZoneToUtc(form.StartAt, form.TimeZone)?.toISOString()).toBe('2026-12-17T20:00:00.000Z');

    form.Title = 'Q1 Roadmap (moved)';
    await form.OnSubmit();
    expect(client.CreateMeeting).not.toHaveBeenCalled();
    const update = client.UpdateMeeting.mock.calls[0][0] as UpdateMeetingInput;
    expect(update.MeetingID).toBe('mtg-unified-1');
    expect(update.Title).toBe('Q1 Roadmap (moved)');
    expect(update.ScheduledStartAt?.toISOString()).toBe('2026-12-17T20:00:00.000Z');
    // The co-host is already on the roster: no duplicate agent row.
    expect(update.Participants?.filter((p) => p.AgentID)).toHaveLength(1);
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="schedule-confirmation"]')?.textContent).toContain('Changes saved');
  });

  it('edit mode: replacing the AI co-host drops the old agent and asks the server to remove it (H3)', async () => {
    const existing = meetingInfo({
      Participants: [{ ID: 'p-2', MeetingID: 'mtg-unified-1', AgentID: 'AGENT-SAGE', AgentName: 'Sage', Role: 'Agent', InviteStatus: 'Accepted' }],
    });
    const { client, override } = fakeClient({ UpdateMeeting: vi.fn().mockResolvedValue({ Success: true, Meeting: existing }) });
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { Mode: 'edit', ExistingMeeting: existing, MeetingClientOverride: override, AgentOptions: [...AGENT_OPTIONS, { ID: 'AGENT-COACH', Name: 'Coach' }] },
    });
    await settle(f);
    const form = f.componentInstance;
    form.OnCoHostAgentChanged('AGENT-COACH');
    await form.OnSubmit();
    const update = client.UpdateMeeting.mock.calls[0][0] as UpdateMeetingInput;
    expect(update.Participants?.filter((p) => p.AgentID).map((p) => p.AgentID)).toEqual(['AGENT-COACH']);
    expect(update.RemoveAgentIDs).toEqual(['AGENT-SAGE']);
  });

  it('edit mode: choosing no AI co-host removes the seated agent (H3)', async () => {
    const existing = meetingInfo({
      Participants: [{ ID: 'p-2', MeetingID: 'mtg-unified-1', AgentID: 'AGENT-SAGE', AgentName: 'Sage', Role: 'Agent', InviteStatus: 'Accepted' }],
    });
    const { client, override } = fakeClient({ UpdateMeeting: vi.fn().mockResolvedValue({ Success: true, Meeting: existing }) });
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { Mode: 'edit', ExistingMeeting: existing, MeetingClientOverride: override, AgentOptions: AGENT_OPTIONS },
    });
    await settle(f);
    f.componentInstance.OnCoHostAgentChanged('');
    await f.componentInstance.OnSubmit();
    const update = client.UpdateMeeting.mock.calls[0][0] as UpdateMeetingInput;
    expect(update.Participants?.some((p) => p.AgentID)).toBe(false);
    expect(update.RemoveAgentIDs).toEqual(['AGENT-SAGE']);
  });

  it('re-seeds the draft when the edit target changes', async () => {
    const { client, override } = fakeClient();
    const a = meetingInfo({ ID: 'A', Title: 'First' });
    const b = meetingInfo({ ID: 'B', Title: 'Second' });
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: {
        Meeting: a,
        MeetingClientOverride: override,
        AgentOptions: AGENT_OPTIONS,
      },
    });
    await settle(f);
    f.componentRef.setInput('Meeting', b);
    await settle(f);
    await f.componentInstance.OnSubmit();
    expect(client.UpdateMeeting).toHaveBeenCalledWith(
      expect.objectContaining({ MeetingID: 'B', Title: 'Second' }),
    );
  });

  it("re-seeding replaces A's participants, policies and co-host with B's (C3-R2)", async () => {
    const { client, override } = fakeClient();
    const a = meetingInfo({
      ID: 'A',
      Title: 'First',
      AccessPolicy: 'Passcode',
      RecordingPolicy: 'Off',
      Participants: [
        { ID: 'pa-1', MeetingID: 'A', ExternalEmail: 'guest-a@example.com', Role: 'Attendee', InviteStatus: 'Pending' },
        { ID: 'pa-2', MeetingID: 'A', AgentID: 'AGENT-SAGE', AgentName: 'Sage', Role: 'Agent', InviteStatus: 'Accepted' },
      ],
    });
    const b = meetingInfo({ ID: 'B', Title: 'Second', AccessPolicy: 'Open', RecordingPolicy: 'Allowed', Participants: [] });
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { Meeting: a, MeetingClientOverride: override, AgentOptions: AGENT_OPTIONS },
    });
    await settle(f);
    f.componentInstance.Title = 'Edited A title';
    f.componentRef.setInput('Meeting', b);
    await settle(f);
    await f.componentInstance.OnSubmit();
    const update = client.UpdateMeeting.mock.calls[0][0] as UpdateMeetingInput;
    expect(update.MeetingID).toBe('B');
    expect(update.Title).toBe('Second');
    expect(update.AccessPolicy).toBe('Open');
    expect(update.RecordingPolicy).toBe('Allowed');
    expect(update.Participants ?? []).toEqual([]);
    expect(update.RemoveAgentIDs).toBeUndefined();
  });

  it('a save still in flight when the edit target changes never applies its completion to the new meeting (C3-R2)', async () => {
    let resolveUpdate: (value: { Success: boolean; Meeting: MeetingInfo }) => void = () => undefined;
    const a = meetingInfo({ ID: 'A', Title: 'First' });
    const b = meetingInfo({ ID: 'B', Title: 'Second' });
    const update = vi.fn(() => new Promise<{ Success: boolean; Meeting: MeetingInfo }>((res) => (resolveUpdate = res)));
    const { override } = fakeClient({ UpdateMeeting: update });
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { Meeting: a, MeetingClientOverride: override, AgentOptions: AGENT_OPTIONS },
    });
    await settle(f);
    const saved: MeetingInfo[] = [];
    f.componentInstance.MeetingSaved.subscribe((m: MeetingInfo) => saved.push(m));
    const pending = f.componentInstance.OnSubmit();
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ MeetingID: 'A' }));
    f.componentRef.setInput('Meeting', b);
    await settle(f);
    resolveUpdate({ Success: true, Meeting: a });
    await pending;
    await settle(f);
    const form = f.componentInstance;
    expect(form.Phase).toBe('form');
    expect(form.Confirmation).toBeNull();
    expect(form.Title).toBe('Second');
    expect(form.Saving).toBe(false);
    expect(saved).toEqual([]);
  });

  it('edit mode: keeps every agent still on the roster, including one added through the People picker (H3-R2)', async () => {
    const existing = meetingInfo({
      Participants: [
        { ID: 'p-1', MeetingID: 'mtg-unified-1', AgentID: 'AGENT-SAGE', AgentName: 'Sage', Role: 'Agent', InviteStatus: 'Accepted' },
        { ID: 'p-2', MeetingID: 'mtg-unified-1', AgentID: 'AGENT-COACH', AgentName: 'Coach', Role: 'Agent', InviteStatus: 'Accepted' },
      ],
    });
    const { client, override } = fakeClient({ UpdateMeeting: vi.fn().mockResolvedValue({ Success: true, Meeting: existing }) });
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { Mode: 'edit', ExistingMeeting: existing, MeetingClientOverride: override, AgentOptions: AGENT_OPTIONS },
    });
    await settle(f);
    const form = f.componentInstance;
    // The People picker adds a third agent.
    form.OnParticipantsChange([...form.Participants, { AgentID: 'AGENT-SCRIBE', Role: 'Agent' }]);
    await form.OnSubmit();
    const update = client.UpdateMeeting.mock.calls[0][0] as UpdateMeetingInput;
    expect(update.Participants?.filter((p) => p.AgentID).map((p) => p.AgentID)).toEqual(['AGENT-SAGE', 'AGENT-COACH', 'AGENT-SCRIBE']);
    expect(update.RemoveAgentIDs).toBeUndefined();
  });

  it('edit mode: removing one agent in the People picker removes only that agent (H3-R2)', async () => {
    const existing = meetingInfo({
      Participants: [
        { ID: 'p-1', MeetingID: 'mtg-unified-1', AgentID: 'AGENT-SAGE', AgentName: 'Sage', Role: 'Agent', InviteStatus: 'Accepted' },
        { ID: 'p-2', MeetingID: 'mtg-unified-1', AgentID: 'AGENT-COACH', AgentName: 'Coach', Role: 'Agent', InviteStatus: 'Accepted' },
      ],
    });
    const { client, override } = fakeClient({ UpdateMeeting: vi.fn().mockResolvedValue({ Success: true, Meeting: existing }) });
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { Mode: 'edit', ExistingMeeting: existing, MeetingClientOverride: override, AgentOptions: AGENT_OPTIONS },
    });
    await settle(f);
    const form = f.componentInstance;
    form.OnParticipantsChange(form.Participants.filter((p) => p.AgentID !== 'AGENT-COACH'));
    await form.OnSubmit();
    const update = client.UpdateMeeting.mock.calls[0][0] as UpdateMeetingInput;
    expect(update.Participants?.filter((p) => p.AgentID).map((p) => p.AgentID)).toEqual(['AGENT-SAGE']);
    expect(update.RemoveAgentIDs).toEqual(['AGENT-COACH']);
  });

  it('refuses a start time the clocks skip (DST spring-forward) instead of silently moving it (M6)', async () => {
    const { client, override } = fakeClient();
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, { inputs: { MeetingClientOverride: override, AgentOptions: [] } });
    await settle(f);
    const form = f.componentInstance;
    form.Title = 'DST check';
    form.TimeZone = 'America/Chicago';
    form.StartAt = '2027-03-14T02:30';
    expect(form.StartTimeNotice).toContain('does not exist in America/Chicago');
    expect(form.LocalPreviewLabel).toBe('');
    await form.OnSubmit();
    expect(client.CreateMeeting).not.toHaveBeenCalled();
    expect(form.ValidationErrors.join(' ')).toContain('daylight saving');
    form.StartAt = '2027-11-07T01:30';
    expect(form.StartTimeNotice).toContain('first occurrence');
  });

  it('clears its confirmation timer on destroy (L2)', async () => {
    const { override } = fakeClient();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    vi.useFakeTimers();
    try {
      const f = renderComponentFixture(MJMeetingScheduleFormComponent, { inputs: { MeetingClientOverride: override, AgentOptions: [] } });
      f.componentInstance.Title = 'Timer check';
      await f.componentInstance.OnSubmit();
      const before = vi.getTimerCount();
      expect(await f.componentInstance.CopyJoinUrl()).toBe(true);
      expect(vi.getTimerCount()).toBe(before + 1);
      f.destroy();
      expect(vi.getTimerCount()).toBe(before);
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('legacy [Meeting] binding still edits', async () => {
    const { override } = fakeClient();
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, { inputs: { Meeting: meetingInfo(), MeetingClientOverride: override, AgentOptions: [] } });
    await settle(f);
    expect(f.componentInstance.EffectiveMode).toBe('edit');
    expect(f.componentInstance.ExistingMeeting?.ID).toBe('mtg-unified-1');
  });

  it('validates title, passcode length, and duration before saving', async () => {
    const { client, override } = fakeClient();
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, { inputs: { MeetingClientOverride: override, AgentOptions: [] } });
    await settle(f);
    const form = f.componentInstance;
    form.Title = '   ';
    form.AccessPolicy = 'Passcode';
    form.Passcode = '12';
    await form.OnSubmit();
    expect(client.CreateMeeting).not.toHaveBeenCalled();
    expect(form.ValidationErrors.join(' ')).toContain('meeting title');
    expect(form.ValidationErrors.join(' ')).toContain('Passcode must be at least');
  });

  it('honors a canceled BeforeSave', async () => {
    const { client, override } = fakeClient();
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, { inputs: { MeetingClientOverride: override, AgentOptions: [] } });
    await settle(f);
    f.componentInstance.BeforeSave.subscribe((e) => {
      e.Cancel = true;
      e.CancelReason = 'Calendar is locked';
    });
    f.componentInstance.Title = 'Blocked';
    await f.componentInstance.OnSubmit();
    expect(client.CreateMeeting).not.toHaveBeenCalled();
    expect(f.componentInstance.ErrorMessage).toBe('Calendar is locked');
  });

  it('after scheduling shows a rich confirmation (local time, delivery status, join URL, .ics) and NEVER forces the lobby', async () => {
    const created = meetingInfo();
    const { override } = fakeClient({ CreateMeeting: vi.fn().mockResolvedValue({ Success: true, Meeting: created }) });
    let releaseDelivery!: (r: MeetIcsInviteDeliveryResult) => void;
    const sender = vi.fn(() => new Promise<MeetIcsInviteDeliveryResult>((resolve) => (releaseDelivery = resolve)));
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { MeetingClientOverride: override, InviteSender: sender, PublicBaseUrl: 'https://meet.example.org', AgentOptions: [] },
    });
    await settle(f);
    const form = f.componentInstance;
    const done: MeetingInfo[] = [];
    const joins: MeetJoinRequestedEventArgs[] = [];
    const saved: MeetingInfo[] = [];
    form.Done.subscribe((m) => done.push(m));
    form.JoinRequested.subscribe((e) => joins.push(e));
    form.MeetingSaved.subscribe((m) => saved.push(m));

    form.Title = created.Title;
    form.OnTimeZoneChanged('UTC');
    form.StartAt = '2026-12-17T20:00';
    form.DurationMinutes = 45;
    form.KnownUserNames = [{ UserID: 'u-2', Name: 'Marcus Chen' }];
    form.Participants = [
      { UserID: 'u-2', Role: 'Attendee' },
      { ExternalEmail: 'priya@acme.example', ExternalName: 'Priya Nair', Role: 'Attendee' },
    ];
    const pending = form.OnSubmit();
    await vi.waitFor(() => expect(sender).toHaveBeenCalledOnce());
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();

    const conf = f.nativeElement.querySelector('[data-testid="schedule-confirmation"]') as HTMLElement;
    expect(conf).not.toBeNull();
    expect(conf.textContent).toContain('Meeting scheduled');
    expect(conf.querySelector('[data-testid="schedule-confirmation-time"]')?.textContent).toContain(
      FormatMeetingRange('2026-12-17T20:00:00.000Z', '2026-12-17T20:45:00.000Z'),
    );
    expect((conf.querySelector('[data-testid="schedule-confirmation-join-url"]') as HTMLInputElement).value).toBe('https://meet.example.org/meet/ROADMAP2026');
    expect(conf.querySelector('[data-testid="schedule-confirmation-recipient-0"]')?.getAttribute('data-status')).toBe('notified');
    expect(conf.querySelector('[data-testid="schedule-confirmation-recipient-0"]')?.textContent).toContain('Marcus Chen');
    expect(conf.querySelector('[data-testid="schedule-confirmation-recipient-1"]')?.getAttribute('data-status')).toBe('sending');

    releaseDelivery({ Success: true });
    await pending;
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="schedule-confirmation-recipient-1"]')?.getAttribute('data-status')).toBe('sent');
    expect(saved).toHaveLength(1);
    // Saving alone never joins: no JoinRequested until the user clicks Join now.
    expect(joins).toHaveLength(0);

    const icsSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:ics');
    (f.nativeElement.querySelector('[data-testid="schedule-confirmation-ics"]') as HTMLButtonElement).click();
    expect(icsSpy).toHaveBeenCalled();

    (f.nativeElement.querySelector('[data-testid="schedule-confirmation-done"]') as HTMLButtonElement).click();
    expect(done.map((m) => m.ID)).toEqual(['mtg-unified-1']);
    expect(joins).toHaveLength(0);

    (f.nativeElement.querySelector('[data-testid="schedule-confirmation-join"]') as HTMLButtonElement).click();
    expect(joins).toHaveLength(1);
    expect(joins[0].JoinUrl).toBe('https://meet.example.org/meet/ROADMAP2026');
  });

  it('marks external invitees failed when the InviteSender reports a failure', async () => {
    const { override } = fakeClient();
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, {
      inputs: { MeetingClientOverride: override, InviteSender: async () => ({ Success: false, ErrorMessage: 'Mailbox unavailable' }), AgentOptions: [] },
    });
    await settle(f);
    const form = f.componentInstance;
    form.Title = 'Partner sync';
    form.Participants = [{ ExternalEmail: 'marcus@acme.example', Role: 'Attendee' }];
    await form.OnSubmit();
    expect(form.Confirmation?.Recipients[0].Status).toBe('failed');
    expect(form.InviteStatusMessage).toBe('Mailbox unavailable');
  });

  it('copies the join URL from the confirmation', async () => {
    const { override } = fakeClient();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const f = renderComponentFixture(MJMeetingScheduleFormComponent, { inputs: { MeetingClientOverride: override, AgentOptions: [] } });
    await settle(f);
    f.componentInstance.Title = 'Copy check';
    await f.componentInstance.OnSubmit();
    expect(await f.componentInstance.CopyJoinUrl()).toBe(true);
    expect(writeText).toHaveBeenCalledWith('/meet/ROADMAP2026');
    expect(f.componentInstance.JoinUrlCopied).toBe(true);
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('pure helpers: .ics file names and calendar invitees', () => {
    expect(BuildMeetingIcsFileName('Q1 Architecture & AI Roadmap!')).toBe('q1-architecture-ai-roadmap.ics');
    expect(BuildMeetingIcsFileName('   ')).toBe('meeting.ics');
    expect(
      ResolveScheduleInvitees([
        { UserID: 'u-1' },
        { AgentID: 'a-1' },
        { ExternalEmail: 'Priya@Acme.example', ExternalName: 'Priya Nair' },
        { ExternalEmail: 'priya@acme.example' },
      ]),
    ).toEqual([{ Email: 'Priya@Acme.example', DisplayName: 'Priya Nair', Role: 'Attendee' }]);
  });
});
