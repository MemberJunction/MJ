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
    const fakeClient = { CreateMeeting: createSpy } as unknown as GraphQLMeetingClient;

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
    expect(f.nativeElement.querySelector('[data-testid="meet-schedule-confirmation"]')).not.toBeNull();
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
    const fakeClient = { CreateInstantMeeting: instantSpy } as unknown as GraphQLMeetingClient;

    const f = renderComponentFixture(MeetQuickLaunchWidgetComponent, {
      inputs: {
        MeetingClientOverride: fakeClient,
        PublicBaseUrl: 'https://app.mj.dev',
      },
    });
    await settle(f);

    const joined: MeetJoinRequestedEventArgs[] = [];
    f.componentInstance.JoinRequested.subscribe((e) => joined.push(e));

    (f.nativeElement.querySelector('[data-testid="quick-meet-now-btn"]') as HTMLButtonElement).click();
    await settle(f);

    expect(instantSpy).toHaveBeenCalledTimes(1);
    expect(joined).toHaveLength(1);
    expect(joined[0].MeetingID).toBe('mtg-instant-1');
    expect(joined[0].JoinCode).toBe('INST123456');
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
    } as unknown as RunView);

    const fakeProvider = { CurrentUser: { ID: 'u-1', Email: 'u@mj.dev' } } as unknown as IMetadataProvider;
    const f = renderComponentFixture(MeetUpcomingMeetingsWidgetComponent, {
      inputs: {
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
    expect(f.componentInstance.UpcomingCards).toHaveLength(1);
    expect(f.nativeElement.textContent).toContain('Sprint Planning');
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
