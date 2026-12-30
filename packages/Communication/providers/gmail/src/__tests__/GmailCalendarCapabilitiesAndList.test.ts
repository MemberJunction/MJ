import { describe, expect, it, vi } from 'vitest';
import { GmailProvider } from '../GmailProvider';

describe('GmailProvider calendar capabilities, ListCalendars, and hardened GetFreeBusy', () => {
  it('declares Google Meet capability, hides rooms and FindMeetingTimes', () => {
    const provider = new GmailProvider();
    const caps = provider.GetCalendarCapabilities();
    expect(provider.SupportsOperation('ListCalendars')).toBe(true);
    expect(caps.SupportsCalendarRead).toBe(true);
    expect(caps.SupportsCalendarWrite).toBe(true);
    expect(caps.SupportsFreeBusy).toBe(true);
    expect(caps.SupportsFindMeetingTimes).toBe(false);
    expect(caps.SupportsRSVP).toBe(true);
    expect(caps.SupportsOnlineMeetingCreation).toBe(true);
    expect(caps.OnlineMeetingProvider).toBe('google_meet');
    expect(caps.SupportsRoomResources).toBe(false);
  });

  it('ListCalendars maps Google calendarList entries accurately', async () => {
    const provider = new GmailProvider();
    vi.spyOn(provider as unknown as { createCalendarClient: () => unknown }, 'createCalendarClient').mockReturnValue({
      calendarList: {
        list: vi.fn().mockResolvedValue({
          data: {
            items: [
              { id: 'claire.dubois.icf@gmail.com', summary: 'Board & Advisory', primary: true, accessRole: 'owner' },
              { id: 'icf-holidays@group.calendar.google.com', summary: 'ICF Holidays', primary: false, accessRole: 'reader' },
            ],
          },
        }),
      },
    });

    const res = await provider.ListCalendars(
      { Identifier: 'claire.dubois.icf@gmail.com' },
      { accessToken: 'tok', disableEnvironmentFallback: true },
    );
    expect(res.Success).toBe(true);
    expect(res.Calendars).toHaveLength(2);
    expect(res.Calendars[0]).toMatchObject({ IsPrimary: true, CanEdit: true });
    expect(res.Calendars[1]).toMatchObject({ IsPrimary: false, CanEdit: false });
  });

  it('GetFreeBusy marks missing calendar entries in Google response as unchecked error instead of free', async () => {
    const provider = new GmailProvider();
    vi.spyOn(provider as unknown as { createCalendarClient: () => unknown }, 'createCalendarClient').mockReturnValue({
      freebusy: {
        query: vi.fn().mockResolvedValue({
          data: { calendars: {} }, // Google omitted requested calendar!
        }),
      },
    });

    const res = await provider.GetFreeBusy(
      {
        Schedules: ['claire.dubois.icf@gmail.com'],
        StartDateTime: new Date('2026-10-15T08:00:00Z'),
        EndDateTime: new Date('2026-10-15T18:00:00Z'),
      },
      { accessToken: 'tok', disableEnvironmentFallback: true },
    );
    expect(res.Success).toBe(true);
    expect(res.Schedules[0]?.Error).toContain('omitted from Google free/busy response');
  });

  it('H6: RespondToCalendarEvent routes explicit secondary CalendarID instead of hardcoded primary', async () => {
    const provider = new GmailProvider();
    const seenCalendarIds: string[] = [];
    const fakeCal = {
      events: {
        get: async (args: { calendarId: string }) => {
          seenCalendarIds.push(args.calendarId);
          return { data: { attendees: [{ email: 'claire@icf.org', self: true, responseStatus: 'needsAction' }] } };
        },
        patch: async (args: { calendarId: string }) => {
          seenCalendarIds.push(args.calendarId);
          return { data: {} };
        },
      },
    };
    (provider as unknown as { createCalendarClient: () => unknown }).createCalendarClient = () => fakeCal;

    const res = await provider.RespondToCalendarEvent(
      { Identifier: 'claire@icf.org', CalendarID: 'board-shared@group.calendar.google.com', EventID: 'g-evt-1', Response: 'Accept' },
      { accessToken: 'tok' },
    );
    expect(res.Success).toBe(true);
    expect(seenCalendarIds).toEqual([
      'board-shared@group.calendar.google.com',
      'board-shared@group.calendar.google.com',
    ]);
  });
});
