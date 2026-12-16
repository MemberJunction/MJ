import fs from 'node:fs';
import path from 'node:path';
import { ChangeDetectorRef } from '@angular/core';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { GraphQLMeetingClient } from '@memberjunction/graphql-dataprovider';
import { MJMeetingScheduleFormComponent } from './meeting-schedule-form.component';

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
