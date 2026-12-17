import fs from 'node:fs';
import path from 'node:path';
import { ChangeDetectorRef } from '@angular/core';
import { describe, expect, it } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { ResolveMeetingEmbedCardViewModel } from '@memberjunction/livekit-room-core';
import { MJMeetingSchedulerWidgetComponent } from './meeting-scheduler-widget.component';
import { MJMeetingCardWidgetComponent } from './meeting-card-widget.component';
import { MJQuickMeetWidgetComponent } from './quick-meet-widget.component';
import type {
  AfterCopyGuestLinkEventArgs,
  AfterDownloadMeetingIcsEventArgs,
  AfterJoinByCodeEventArgs,
  AfterJoinMeetingEventArgs,
  AfterMeetNowEventArgs,
  AfterOpenReplayEventArgs,
  AfterQuickScheduleEventArgs,
  AfterScheduleMeetingEventArgs,
} from './meeting-widget-events';

async function settle(f: { detectChanges: () => void; whenStable: () => Promise<void> }): Promise<void> {
  await Promise.resolve();
  f.detectChanges();
  await f.whenStable();
  f.detectChanges();
}

describe('L1 Meeting Widgets (@memberjunction/ng-livekit-room)', () => {
  it('<mj-meeting-scheduler-widget> validates, toggles passcode, respects BeforeSchedule cancel, and emits AfterSchedule & .ics', async () => {
    const f = renderComponentFixture(MJMeetingSchedulerWidgetComponent, {});
    await settle(f);

    const beforeEvents: string[] = [];
    const afterEvents: AfterScheduleMeetingEventArgs[] = [];
    const icsEvents: AfterDownloadMeetingIcsEventArgs[] = [];

    let shouldCancel = true;
    f.componentInstance.BeforeSchedule.subscribe((e) => {
      beforeEvents.push(e.Draft.Title);
      if (shouldCancel) {
        e.Cancel = true;
        e.CancelReason = 'Blocked by host policy';
      }
    });
    f.componentInstance.AfterSchedule.subscribe((e) => afterEvents.push(e));
    f.componentInstance.AfterDownloadIcs.subscribe((e) => icsEvents.push(e));

    // Default AccessPolicy is AuthenticatedOnly (P1-1)
    expect(f.componentInstance.Draft.AccessPolicy).toBe('AuthenticatedOnly');

    // Toggle AccessPolicy to Passcode and confirm passcode field renders
    f.componentInstance.Draft.AccessPolicy = 'Passcode';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    await settle(f);
    expect(f.nativeElement.querySelector('[data-testid="scheduler-passcode-input"]')).not.toBeNull();

    // Populate valid draft and verify timezone picker converts wall-clock time to UTC (P1-5)
    f.componentInstance.Draft.Title = 'Architecture Sync';
    f.componentInstance.Draft.Passcode = '8421';
    f.componentInstance.OnTimeZoneChanged('America/Chicago');
    f.componentInstance.OnStartAtLocalChanged('2026-12-15T10:00');
    expect(f.componentInstance.Draft.StartAt).toBe('2026-12-15T16:00:00.000Z');
    f.componentInstance.OnTimeZoneChanged('Europe/London');
    expect(f.componentInstance.Draft.StartAt).toBe('2026-12-15T10:00:00.000Z');
    f.componentInstance.Draft.WaitingRoomEnabled = true;
    f.componentInstance.SelectDuration(45);
    f.componentInstance.NewInviteeEmail = 'alice@mj.dev';
    f.componentInstance.AddInvitee();

    // First submit is vetoed via BeforeSchedule.Cancel = true
    f.componentInstance.SubmitSchedule();
    expect(beforeEvents).toEqual(['Architecture Sync']);
    expect(afterEvents).toHaveLength(0);

    // Second submit succeeds with Europe/London 10:00 -> 10:00Z
    shouldCancel = false;
    f.componentInstance.SubmitSchedule();
    expect(afterEvents).toHaveLength(1);
    expect(afterEvents[0].ResolvedStartUtc.toISOString()).toBe('2026-12-15T10:00:00.000Z');
    expect(afterEvents[0].ResolvedEndUtc.toISOString()).toBe('2026-12-15T10:45:00.000Z');
    expect(afterEvents[0].Draft.DurationMinutes).toBe(45);
    expect(afterEvents[0].Draft.Invitees).toHaveLength(1);

    // Download .ics emits valid RFC-5545 output with converted UTC DTSTART
    f.componentInstance.DownloadIcs();
    expect(icsEvents).toHaveLength(1);
    expect(icsEvents[0].IcsContent).toContain('BEGIN:VCALENDAR\r\n');
    expect(icsEvents[0].IcsContent).toContain('DTSTART:20261215T100000Z\r\n');
    expect(icsEvents[0].IcsContent).toContain('SUMMARY:Architecture Sync\r\n');
    expect(icsEvents[0].FileName).toBe('architecture-sync.ics');
  });

  it('<mj-meeting-card-widget> renders status badge, dial-in tel: pill, and honors cancelable Before*/After* contracts', async () => {
    const liveVm = ResolveMeetingEmbedCardViewModel({
      MeetingID: 'mtg-live-1',
      Title: 'Live Incident Bridge',
      Status: 'Live',
      ScheduledStartAt: '2026-12-15T15:00:00.000Z',
      ScheduledEndAt: '2026-12-15T16:00:00.000Z',
      HostName: 'Ops Lead',
      JoinCode: 'ABCD234567',
      BaseUrl: 'https://app.mj.dev',
      AllowPhoneDialIn: true,
      DialInPhoneNumber: '+1 (555) 234-5678',
      DialInCode: '998877',
      WaitingRoomEnabled: true,
      HasPasscode: true,
      IsRecording: true,
    });

    const f = renderComponentFixture(MJMeetingCardWidgetComponent, {
      inputs: {
        ViewModel: liveVm,
      },
    });
    await settle(f);

    expect(f.nativeElement.querySelector('[data-testid="meeting-card-status-badge"]')?.textContent).toContain('Live Now');
    const dialInLink = f.nativeElement.querySelector('[data-testid="meeting-card-dialin-pill"]') as HTMLAnchorElement | null;
    expect(dialInLink).not.toBeNull();
    expect(dialInLink?.getAttribute('href')).toBe('tel:+15552345678,,998877#');

    const joined: AfterJoinMeetingEventArgs[] = [];
    const copied: AfterCopyGuestLinkEventArgs[] = [];
    f.componentInstance.AfterJoin.subscribe((e) => joined.push(e));
    f.componentInstance.AfterCopyLink.subscribe((e) => copied.push(e));

    // Veto join once
    let cancelJoin = true;
    f.componentInstance.BeforeJoin.subscribe((e) => {
      if (cancelJoin) e.Cancel = true;
    });
    (f.nativeElement.querySelector('[data-testid="meeting-card-join-btn"]') as HTMLButtonElement).click();
    expect(joined).toHaveLength(0);

    // Allow join
    cancelJoin = false;
    (f.nativeElement.querySelector('[data-testid="meeting-card-join-btn"]') as HTMLButtonElement).click();
    expect(joined).toHaveLength(1);
    expect(joined[0].MeetingID).toBe('mtg-live-1');

    // Copy link
    (f.nativeElement.querySelector('[data-testid="meeting-card-copy-link-btn"]') as HTMLButtonElement).click();
    expect(copied).toHaveLength(1);
    expect(copied[0].JoinUrl).toBe('https://app.mj.dev/meet/ABCD234567');

    // Switch to RecordingReady and verify Open Replay CTA
    const replayVm = ResolveMeetingEmbedCardViewModel({
      MeetingID: 'mtg-replay-1',
      Title: 'Recorded Demo',
      Status: 'Ended',
      HasRecording: true,
    });
    const replays: AfterOpenReplayEventArgs[] = [];
    f.componentInstance.AfterOpenReplay.subscribe((e) => replays.push(e));
    f.componentInstance.ViewModel = replayVm;
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    await settle(f);

    const replayBtn = f.nativeElement.querySelector('[data-testid="meeting-card-replay-btn"]') as HTMLButtonElement | null;
    expect(replayBtn).not.toBeNull();
    replayBtn?.click();
    expect(replays).toHaveLength(1);
    expect(replays[0].MeetingID).toBe('mtg-replay-1');
  });

  it('<mj-meeting-card-widget> shows View Recap (not Open Replay) when only notes exist, plus an honest artifact badge', async () => {
    const notesVm = ResolveMeetingEmbedCardViewModel({
      MeetingID: 'mtg-notes-1',
      Title: 'Acme Corp — Q4 Renewal',
      Status: 'Ended',
      HasNotes: true,
    });
    expect(notesVm.CanOpenReplay).toBe(false);
    expect(notesVm.CanOpenRecap).toBe(true);
    const f = renderComponentFixture(MJMeetingCardWidgetComponent, { inputs: { ViewModel: notesVm } });
    await settle(f);
    const replays: AfterOpenReplayEventArgs[] = [];
    f.componentInstance.AfterOpenReplay.subscribe((e) => replays.push(e));

    expect(f.nativeElement.querySelector('[data-testid="meeting-card-replay-btn"]')).toBeNull();
    const recap = f.nativeElement.querySelector('[data-testid="meeting-card-recap-btn"]') as HTMLButtonElement | null;
    expect(recap?.textContent?.trim()).toBe('View Recap');
    expect(f.nativeElement.querySelector('[data-testid="meeting-card-artifact-badge"]')?.textContent?.trim()).toBe(notesVm.ArtifactBadgeLabel);
    recap?.click();
    expect(replays.map((r) => r.MeetingID)).toEqual(['mtg-notes-1']);

    // A playable recording shows Open Replay and no separate recap button.
    f.componentInstance.ViewModel = ResolveMeetingEmbedCardViewModel({ MeetingID: 'mtg-rec-1', Title: 'Recorded', Status: 'Ended', HasRecording: true });
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    await settle(f);
    expect(f.nativeElement.querySelector('[data-testid="meeting-card-replay-btn"]')).not.toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="meeting-card-recap-btn"]')).toBeNull();
  });

  it('<mj-quick-meet-widget> emits Meet Now, Join by Code, and Schedule events with cancelable Before* gates', async () => {
    const f = renderComponentFixture(MJQuickMeetWidgetComponent, {});
    await settle(f);

    const meetNowEvents: AfterMeetNowEventArgs[] = [];
    const joinCodeEvents: AfterJoinByCodeEventArgs[] = [];
    const scheduleEvents: AfterQuickScheduleEventArgs[] = [];

    f.componentInstance.AfterMeetNow.subscribe((e) => meetNowEvents.push(e));
    f.componentInstance.AfterJoinByCode.subscribe((e) => joinCodeEvents.push(e));
    f.componentInstance.AfterSchedule.subscribe((e) => scheduleEvents.push(e));

    (f.nativeElement.querySelector('[data-testid="quick-meet-now-btn"]') as HTMLButtonElement).click();
    expect(meetNowEvents).toHaveLength(1);

    f.componentInstance.JoinCodeInput = 'abcd234567';
    f.componentInstance.TriggerJoinByCode();
    expect(joinCodeEvents).toHaveLength(1);
    expect(joinCodeEvents[0].JoinCode).toBe('ABCD234567');

    (f.nativeElement.querySelector('[data-testid="quick-meet-schedule-btn"]') as HTMLButtonElement).click();
    expect(scheduleEvents).toHaveLength(1);
  });

  it('enforces semantic --mj-* design tokens, zero .mj-btn overrides, and zero MJ/Router imports across L1 widget files', () => {
    const files = [
      'meeting-scheduler-widget.component.ts',
      'meeting-card-widget.component.ts',
      'quick-meet-widget.component.ts',
    ];
    for (const file of files) {
      const source = fs.readFileSync(path.join(__dirname, file), 'utf-8');
      const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(codeOnly.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g)).toBeNull();
      expect(codeOnly).not.toContain('.mj-btn');
      expect(codeOnly).not.toMatch(/from\s+['"]@angular\/router['"]/);
      expect(codeOnly).not.toMatch(/from\s+['"]@memberjunction\/core['"]/);
      expect(codeOnly).not.toMatch(/from\s+['"]@memberjunction\/ng-shared['"]/);
    }
  });
});
