import fs from 'node:fs';
import path from 'node:path';
import { ChangeDetectorRef } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewResult } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { GraphQLMeetingClient, type MeetingInfo } from '@memberjunction/graphql-dataprovider';
import { BaseDashboardPart } from '@memberjunction/ng-dashboard-viewer';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { AfterScheduleMeetingEventArgs } from '@memberjunction/ng-livekit-room';
import { MJMeetSchedulePanelComponent } from './meet-schedule-panel.component';
import { MJMeetEmbedCardComponent } from './meet-embed-card.component';
import { MeetQuickLaunchWidgetComponent } from './meet-quick-launch-widget.component';
import { MeetUpcomingMeetingsWidgetComponent } from './meet-upcoming-meetings-widget.component';
import {
  LoadMeetDashboardWidgets,
  type AfterMeetSchedulePersistEventArgs,
  type MeetAttachRequestedEventArgs,
  type MeetIcsInviteDeliveryRequest,
  type MeetJoinRequestedEventArgs,
} from './index';

/** The `GraphQLMeetingClient` methods these widget specs stub. */
type MeetingClientMethods = Pick<GraphQLMeetingClient, 'CreateMeeting' | 'Meeting' | 'CreateInstantMeeting' | 'MeetingRecordingSegments'>;

/** A typed `GraphQLMeetingClient` test double exposing only the stubbed methods (no `unknown` double assertion). */
function meetingClientDouble(methods: Partial<MeetingClientMethods>): GraphQLMeetingClient {
  return methods as GraphQLMeetingClient;
}

async function settle(f: { detectChanges: () => void; whenStable: () => Promise<void> }): Promise<void> {
  await Promise.resolve();
  f.detectChanges();
  await f.whenStable();
  f.detectChanges();
}

function makeMeetingInfo(overrides: Partial<MeetingInfo> = {}): MeetingInfo {
  return {
    ID: 'mtg-l2-1',
    Title: 'Executive Roadmap Sync',
    HostUserID: 'u-1',
    HostUserName: 'Alice Host',
    RoomName: 'mj-meet-room-1',
    Status: 'Scheduled',
    ScheduledStartAt: '2026-12-20T15:00:00.000Z',
    ScheduledEndAt: '2026-12-20T15:45:00.000Z',
    AllowPhoneDialIn: true,
    DialInPhoneNumber: '+15552345678',
    DialInCode: '654321',
    RecordingPolicy: 'Allowed',
    ChatPolicy: 'Everyone',
    JoinCode: 'ABCD234567',
    AccessPolicy: 'Open',
    WaitingRoomEnabled: true,
    HasPasscode: false,
    CreatedAt: '2026-12-15T12:00:00.000Z',
    UpdatedAt: '2026-12-15T12:00:00.000Z',
    ...overrides,
  };
}

describe('L2 Meeting Widgets & BaseDashboardPart Registrations (@memberjunction/ng-mj-livekit-room)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('<mj-meet-schedule-panel> persists Core MJ: Meetings with SourceEntityID/SourceRecordID, generates .ics, and invokes InviteSender', async () => {
    const createdMeeting = makeMeetingInfo({
      SourceEntityID: 'ent-crm-deal',
      SourceRecordID: 'deal-42',
    });
    const createSpy = vi.fn().mockResolvedValue({ Success: true, Meeting: createdMeeting });
    const fakeClient = meetingClientDouble({ CreateMeeting: createSpy });

    const deliveredRequests: MeetIcsInviteDeliveryRequest[] = [];
    const afterEvents: AfterMeetSchedulePersistEventArgs[] = [];

    const f = renderComponentFixture(MJMeetSchedulePanelComponent, {
      inputs: {
        SourceEntityID: 'ent-crm-deal',
        SourceRecordID: 'deal-42',
        PublicBaseUrl: 'https://app.mj.dev',
        MeetingClientOverride: fakeClient,
        InviteSender: async (req: MeetIcsInviteDeliveryRequest) => {
          deliveredRequests.push(req);
          return { Success: true };
        },
      },
    });
    await settle(f);

    f.componentInstance.AfterSchedule.subscribe((e) => afterEvents.push(e));

    const start = new Date('2026-12-20T15:00:00.000Z');
    const end = new Date('2026-12-20T15:45:00.000Z');
    await f.componentInstance.OnL1ScheduleSubmitted(
      new AfterScheduleMeetingEventArgs(
        {
          Title: 'Executive Roadmap Sync',
          Description: 'Review Q1 milestones.',
          StartAt: start.toISOString(),
          DurationMinutes: 45,
          TimeZone: 'UTC',
          AccessPolicy: 'Open',
          WaitingRoomEnabled: true,
          RecordingPolicy: 'Allowed',
          Invitees: [{ Email: 'bob@mj.dev', DisplayName: 'Bob' }],
        },
        start,
        end,
      ),
    );
    await settle(f);

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        Title: 'Executive Roadmap Sync',
        SourceEntityID: 'ent-crm-deal',
        SourceRecordID: 'deal-42',
      }),
    );
    expect(deliveredRequests).toHaveLength(1);
    expect(deliveredRequests[0].IcsContent).toContain('BEGIN:VCALENDAR\r\n');
    expect(deliveredRequests[0].IcsContent).toContain('https://app.mj.dev/meet/ABCD234567');
    expect(afterEvents).toHaveLength(1);
    expect(afterEvents[0].InviteSent).toBe(true);
    expect(afterEvents[0].SourceRecordID).toBe('deal-42');
    expect(f.nativeElement.querySelector('[data-testid="schedule-confirmation"]')).not.toBeNull();
  });

  it('<mj-meet-schedule-panel> strips Passcode when policy is not Passcode, clamps external Host role, and still emits AfterSchedule when InviteSender throws (P2)', async () => {
    const createdMeeting = makeMeetingInfo({ AccessPolicy: 'AuthenticatedOnly' });
    const createSpy = vi.fn().mockResolvedValue({ Success: true, Meeting: createdMeeting });
    const fakeClient = meetingClientDouble({ CreateMeeting: createSpy });
    const afterEvents: AfterMeetSchedulePersistEventArgs[] = [];

    const f = renderComponentFixture(MJMeetSchedulePanelComponent, {
      inputs: {
        MeetingClientOverride: fakeClient,
        InviteSender: async () => {
          throw new Error('SMTP gateway temporarily unavailable');
        },
      },
    });
    await settle(f);
    f.componentInstance.AfterSchedule.subscribe((e) => afterEvents.push(e));

    const start = new Date('2026-12-20T15:00:00.000Z');
    const end = new Date('2026-12-20T15:30:00.000Z');
    await f.componentInstance.OnL1ScheduleSubmitted(
      new AfterScheduleMeetingEventArgs(
        {
          Title: 'Hardened Schedule',
          StartAt: start.toISOString(),
          DurationMinutes: 30,
          TimeZone: 'UTC',
          AccessPolicy: 'AuthenticatedOnly',
          Passcode: 'leftover-secret',
          WaitingRoomEnabled: false,
          RecordingPolicy: 'Allowed',
          Invitees: [{ Email: 'ext@example.com', DisplayName: 'External', Role: 'Host' }],
        },
        start,
        end,
      ),
    );
    await settle(f);

    const submittedInput = createSpy.mock.calls[0][0] as {
      Passcode?: string;
      Participants?: Array<{ ExternalEmail?: string; Role?: string }>;
    };
    expect(submittedInput.Passcode).toBeUndefined();
    expect(submittedInput.Participants?.[0]?.Role).toBe('Attendee');
    expect(afterEvents).toHaveLength(1);
    expect(afterEvents[0].InviteSent).toBe(false);
    expect(f.componentInstance.InviteStatusMessage).toContain('SMTP gateway temporarily unavailable');
  });

  it('<mj-meet-embed-card> handles unattached state and loads/renders attached meeting with JoinRequested intent', async () => {
    const attachEvents: MeetAttachRequestedEventArgs[] = [];
    const joinEvents: MeetJoinRequestedEventArgs[] = [];

    const f = renderComponentFixture(MJMeetEmbedCardComponent, {
      inputs: {
        SourceEntityID: 'ent-task',
        SourceRecordID: 'task-9',
      },
    });
    await settle(f);

    f.componentInstance.AttachMeetingRequested.subscribe((e) => attachEvents.push(e));
    f.componentInstance.JoinRequested.subscribe((e) => joinEvents.push(e));

    // Unattached empty state renders Attach CTA
    const attachBtn = f.nativeElement.querySelector('[data-testid="meet-embed-attach-btn"]') as HTMLButtonElement | null;
    expect(attachBtn).not.toBeNull();
    attachBtn?.click();
    expect(attachEvents).toHaveLength(1);
    expect(attachEvents[0].SourceRecordID).toBe('task-9');

    // Provide preloaded Meeting and verify card renders + emits JoinRequested
    f.componentInstance.Meeting = makeMeetingInfo({ Status: 'Live' });
    f.componentInstance.PublicBaseUrl = 'https://app.mj.dev';
    f.componentInstance.ngOnChanges({
      Meeting: { currentValue: f.componentInstance.Meeting, previousValue: null, firstChange: false, isFirstChange: () => false },
    });
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    await settle(f);

    const joinBtn = f.nativeElement.querySelector('[data-testid="meeting-card-join-btn"]') as HTMLButtonElement | null;
    expect(joinBtn).not.toBeNull();
    joinBtn?.click();
    expect(joinEvents).toHaveLength(1);
    expect(joinEvents[0].MeetingID).toBe('mtg-l2-1');
    expect(joinEvents[0].JoinUrl).toBe('https://app.mj.dev/meet/ABCD234567');
  });

  it('<mj-meet-embed-card> avoids double load on initial mount and discards stale responses on rapid MeetingID change (P2)', async () => {
    let resolveFirst!: (m: MeetingInfo) => void;
    let resolveSecond!: (m: MeetingInfo) => void;
    const meetingSpy = vi.fn((id: string) => {
      if (id === 'mtg-first') {
        return new Promise<MeetingInfo>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise<MeetingInfo>((resolve) => {
        resolveSecond = resolve;
      });
    });
    const fakeClient = meetingClientDouble({ Meeting: meetingSpy });

    const f = renderComponentFixture(MJMeetEmbedCardComponent, {
      inputs: {
        MeetingID: 'mtg-first',
        MeetingClientOverride: fakeClient,
      },
    });
    f.detectChanges();
    await Promise.resolve();
    // Only ONE load on initial mount (ngOnChanges before ngOnInit must not double-load)
    expect(meetingSpy).toHaveBeenCalledTimes(1);
    expect(meetingSpy).toHaveBeenCalledWith('mtg-first');

    // Rapidly switch to mtg-second before mtg-first finishes
    f.componentInstance.MeetingID = 'mtg-second';
    f.componentInstance.ngOnChanges({
      MeetingID: { currentValue: 'mtg-second', previousValue: 'mtg-first', firstChange: false, isFirstChange: () => false },
    });
    expect(meetingSpy).toHaveBeenCalledTimes(2);

    // Second resolves first, then stale first resolves later
    resolveSecond(makeMeetingInfo({ ID: 'mtg-second', Title: 'Second Meeting' }));
    await Promise.resolve();
    await Promise.resolve();
    expect(f.componentInstance.ActiveMeeting?.ID).toBe('mtg-second');

    resolveFirst(makeMeetingInfo({ ID: 'mtg-first', Title: 'Stale First Meeting' }));
    await settle(f);
    // Stale first response must NOT overwrite the newer second meeting
    expect(f.componentInstance.ActiveMeeting?.ID).toBe('mtg-second');
    expect(f.componentInstance.ResolvedViewModel?.Title).toBe('Second Meeting');
  });

  it('<mj-meet-schedule-panel> wraps the shared schedule form, stays on its confirmation, and only joins on an explicit click', async () => {
    const created = makeMeetingInfo();
    const fakeClient = meetingClientDouble({ CreateMeeting: vi.fn().mockResolvedValue({ Success: true, Meeting: created }) });
    const f = renderComponentFixture(MJMeetSchedulePanelComponent, {
      inputs: { MeetingClientOverride: fakeClient, AgentOptions: [], ShowCancelButton: true },
    });
    await settle(f);
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('mj-meeting-schedule-form')).not.toBeNull();
    expect(el.textContent).not.toContain('Core MJ meeting');

    const done: MeetingInfo[] = [];
    const joins: MeetJoinRequestedEventArgs[] = [];
    const cancels = vi.fn();
    f.componentInstance.Done.subscribe((m) => done.push(m));
    f.componentInstance.JoinRequested.subscribe((e) => joins.push(e));
    f.componentInstance.CancelRequested.subscribe(cancels);

    const start = new Date('2026-12-20T15:00:00.000Z');
    await f.componentInstance.SubmitDraft(
      { Title: 'Roadmap', StartAt: start.toISOString(), DurationMinutes: 30, TimeZone: 'UTC', AccessPolicy: 'AuthenticatedOnly', WaitingRoomEnabled: false, RecordingPolicy: 'Allowed', Invitees: [] },
      start,
      new Date('2026-12-20T15:30:00.000Z'),
    );
    await settle(f);
    expect(f.componentInstance.CreatedMeeting?.ID).toBe('mtg-l2-1');
    expect(joins).toHaveLength(0);
    (el.querySelector('[data-testid="schedule-confirmation-done"]') as HTMLButtonElement).click();
    expect(done.map((m) => m.ID)).toEqual(['mtg-l2-1']);
    expect(joins).toHaveLength(0);
    (el.querySelector('[data-testid="schedule-confirmation-join"]') as HTMLButtonElement).click();
    expect(joins).toHaveLength(1);
  });

  it('<mj-meet-embed-card> offers replay only with playable media: probes recording segments for ended meetings', async () => {
    const segmentsSpy = vi.fn().mockResolvedValue([
      { ID: 's1', MeetingID: 'mtg-l2-1', FileID: 'file-1', EgressID: 'EG', SegmentIndex: 1, RecordingMode: 'Composite', Status: 'Ready', StartedAt: '2026-12-20T15:00:00Z' },
    ]);
    const ended = makeMeetingInfo({ Status: 'Ended', EndedAt: '2026-12-20T15:45:00.000Z', TranscriptID: 'tr-1' });
    const f = renderComponentFixture(MJMeetEmbedCardComponent, {
      inputs: { Meeting: ended, MeetingClientOverride: meetingClientDouble({ MeetingRecordingSegments: segmentsSpy }) },
    });
    await settle(f);
    await settle(f);
    expect(segmentsSpy).toHaveBeenCalledWith('mtg-l2-1');
    expect(f.componentInstance.ResolvedViewModel?.CanOpenReplay).toBe(true);
    expect(f.componentInstance.ResolvedViewModel?.ArtifactBadgeKind).toBe('video_recap');
  });

  it('<mj-meet-embed-card> is honest for notes-only and processing meetings and honors host ArtifactFlags', async () => {
    const ended = makeMeetingInfo({ Status: 'Ended', EndedAt: '2026-12-20T15:45:00.000Z', TranscriptID: 'tr-1' });
    const none = vi.fn().mockResolvedValue([]);
    const notes = renderComponentFixture(MJMeetEmbedCardComponent, {
      inputs: { Meeting: ended, MeetingClientOverride: meetingClientDouble({ MeetingRecordingSegments: none }) },
    });
    await settle(notes);
    await settle(notes);
    const vm = notes.componentInstance.ResolvedViewModel;
    expect(vm?.CanOpenReplay).toBe(false);
    expect(vm?.CanOpenRecap).toBe(true);
    expect(vm?.ArtifactBadgeLabel).toBe('Notes only');

    const processing = vi.fn().mockResolvedValue([
      { ID: 's1', MeetingID: 'mtg-l2-1', EgressID: 'EG', SegmentIndex: 1, RecordingMode: 'Composite', Status: 'Processing', StartedAt: '2026-12-20T15:00:00Z' },
    ]);
    const proc = renderComponentFixture(MJMeetEmbedCardComponent, {
      inputs: { Meeting: ended, MeetingClientOverride: meetingClientDouble({ MeetingRecordingSegments: processing }) },
    });
    await settle(proc);
    await settle(proc);
    expect(proc.componentInstance.ResolvedViewModel?.ArtifactBadgeKind).toBe('processing');
    expect(proc.componentInstance.ResolvedViewModel?.CanOpenReplay).toBe(false);

    const probe = vi.fn();
    const host = renderComponentFixture(MJMeetEmbedCardComponent, {
      inputs: {
        Meeting: makeMeetingInfo({ Status: 'Ended', EndedAt: '2026-12-20T15:45:00.000Z' }),
        ArtifactFlags: { HasRecording: false, HasSummary: true, HasWhiteboard: true },
        MeetingClientOverride: meetingClientDouble({ MeetingRecordingSegments: probe }),
      },
    });
    await settle(host);
    expect(probe).not.toHaveBeenCalled();
    expect(host.componentInstance.ResolvedViewModel?.HasSummary).toBe(true);
    expect(host.componentInstance.ResolvedViewModel?.CanOpenReplay).toBe(false);
    expect(host.componentInstance.ResolvedViewModel?.ArtifactBadgeLabel).toBe('Notes only');
  });

  it('MeetQuickLaunchWidget registers under BaseDashboardPart and launches instant meetings via GraphQLMeetingClient', async () => {
    LoadMeetDashboardWidgets();
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseDashboardPart,
      'MeetQuickLaunchWidget',
    );
    expect(registration).toBeDefined();
    expect(MeetQuickLaunchWidgetComponent.WidgetDiscoveryMetadata.CompiledWidgetClassName).toBe('MeetQuickLaunchWidget');

    const instantSpy = vi.fn().mockResolvedValue({
      Success: true,
      Meeting: makeMeetingInfo({ ID: 'mtg-instant-1', Status: 'Live', JoinCode: 'INST123456' }),
    });
    const fakeClient = meetingClientDouble({ CreateInstantMeeting: instantSpy });

    const f = renderComponentFixture(MeetQuickLaunchWidgetComponent, {
      inputs: {
        Panel: { id: 'panel-quick-launch' } as MeetQuickLaunchWidgetComponent['Panel'],
        MeetingClientOverride: fakeClient,
        PublicBaseUrl: 'https://app.mj.dev',
      },
    });
    await settle(f);

    const joined: MeetJoinRequestedEventArgs[] = [];
    const navEvents: Array<{ request?: { queryParams?: Record<string, string> } }> = [];
    f.componentInstance.JoinRequested.subscribe((e) => joined.push(e));
    f.componentInstance.NavigationRequested.subscribe((e) =>
      navEvents.push({ request: { queryParams: 'queryParams' in e.request ? e.request.queryParams : undefined } }),
    );

    (f.nativeElement.querySelector('[data-testid="quick-meet-now-btn"]') as HTMLButtonElement).click();
    await settle(f);

    expect(instantSpy).toHaveBeenCalledTimes(1);
    expect(joined).toHaveLength(1);
    expect(joined[0].MeetingID).toBe('mtg-instant-1');
    expect(joined[0].JoinCode).toBe('INST123456');

    // Schedule button sends phase: 'schedule' matching MeetingsResource (P1-6)
    (f.nativeElement.querySelector('[data-testid="quick-meet-schedule-btn"]') as HTMLButtonElement).click();
    const scheduleNav = navEvents.at(-1);
    expect(scheduleNav?.request?.queryParams).toEqual({ phase: 'schedule' });
  });

  it('MeetUpcomingMeetingsWidget registers under BaseDashboardPart and loads upcoming MJ: Meetings via RunView ResultType simple', async () => {
    LoadMeetDashboardWidgets();
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseDashboardPart,
      'MeetUpcomingMeetingsWidget',
    );
    expect(registration).toBeDefined();
    expect(MeetUpcomingMeetingsWidgetComponent.WidgetDiscoveryMetadata.CompiledWidgetClassName).toBe(
      'MeetUpcomingMeetingsWidget',
    );

    const runViewSpy = vi.fn().mockResolvedValue({
      Success: true,
      Results: [
        {
          ID: 'mtg-up-1',
          Title: 'Sprint Planning',
          Status: 'Scheduled',
          ScheduledStartAt: '2026-12-20T16:00:00.000Z',
          ScheduledEndAt: '2026-12-20T17:00:00.000Z',
          HostUser: 'Scrum Master',
          JoinCode: 'SPRT234567',
          AllowPhoneDialIn: true,
          DialInPhoneNumber: '+15552345678',
          DialInCode: '112233',
          WaitingRoomEnabled: false,
          TranscriptID: null,
        },
      ],
    } as RunViewResult);

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
    } as Pick<RunView, 'RunView'> as RunView);

    const fakeProvider = { CurrentUser: { ID: 'u-1', Email: 'u@mj.dev' } } as IMetadataProvider;
    const f = renderComponentFixture(MeetUpcomingMeetingsWidgetComponent, {
      inputs: {
        Panel: { id: 'panel-upcoming' } as MeetUpcomingMeetingsWidgetComponent['Panel'],
        Provider: fakeProvider,
        PublicBaseUrl: 'https://app.mj.dev',
      },
    });
    await settle(f);

    expect(runViewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        EntityName: 'MJ: Meetings',
        ResultType: 'simple',
      }),
      fakeProvider.CurrentUser,
    );
    // P1-7: ExtraFilter bounds Scheduled rows to active/future end/start times
    const calledFilter = (runViewSpy.mock.calls[0][0] as { ExtraFilter: string }).ExtraFilter;
    expect(calledFilter).toContain("Status = 'Live'");
    expect(calledFilter).toContain("Status = 'Scheduled'");
    expect(calledFilter).toContain('ScheduledEndAt >=');
    expect(calledFilter).toContain('ScheduledEndAt IS NULL AND ScheduledStartAt >=');

    expect(f.componentInstance.UpcomingCards).toHaveLength(1);
    expect(f.nativeElement.textContent).toContain('Sprint Planning');

    // P1-6: Schedule and Replay navigation send phase: 'schedule' and phase: 'replay'
    const navEvents: Array<{ request?: { queryParams?: Record<string, string> } }> = [];
    f.componentInstance.NavigationRequested.subscribe((e) =>
      navEvents.push({ request: { queryParams: 'queryParams' in e.request ? e.request.queryParams : undefined } }),
    );
    f.componentInstance.OnScheduleClicked();
    expect(navEvents.at(-1)?.request?.queryParams).toEqual({ phase: 'schedule' });
    f.componentInstance.OnReplayClicked({ MeetingID: 'mtg-up-1' });
    expect(navEvents.at(-1)?.request?.queryParams).toEqual({ meetingId: 'mtg-up-1', phase: 'replay' });
  });

  it('enforces semantic --mj-* tokens, zero .mj-btn overrides, and L2 layer purity across all L2 widget files', () => {
    const files = [
      'meet-schedule-panel.component.ts',
      'meet-embed-card.component.ts',
      'meet-quick-launch-widget.component.ts',
      'meet-upcoming-meetings-widget.component.ts',
    ];
    for (const file of files) {
      const source = fs.readFileSync(path.join(__dirname, file), 'utf-8');
      const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(codeOnly.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g)).toBeNull();
      expect(codeOnly).not.toContain('.mj-btn');
      expect(codeOnly).not.toMatch(/from\s+['"]@angular\/router['"]/);
      expect(codeOnly).not.toMatch(/from\s+['"]@memberjunction\/ng-shared['"]/);
      expect(codeOnly).not.toContain('new RunView(');
      expect(codeOnly).not.toContain('new Metadata(');
    }
  });
});
