import { describe, expect, it, vi } from 'vitest';
import { GmailProvider } from '../GmailProvider';
import { BuildGoogleEventBody, ToCalendarEvent } from '../calendar';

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

  it('H2, H5, H7 & H8: maps private visibility, preserves all-day civil dates, routes explicit secondary CalendarID under delegated OAuth, and omits conferenceData on ordinary updates', async () => {
    const priv = ToCalendarEvent({
      id: 'g-priv-1',
      summary: 'Personal Review',
      visibility: 'private',
      start: { dateTime: '2027-01-12T10:00:00Z' },
      end: { dateTime: '2027-01-12T11:00:00Z' },
    });
    expect(priv.IsPrivate).toBe(true);

    const allDayPatch = BuildGoogleEventBody(
      {
        Subject: 'Lyon Expo',
        IsAllDay: true,
        Start: new Date('2027-01-12T00:00:00.000Z'),
        End: new Date('2027-01-13T00:00:00.000Z'),
        TimeZone: 'UTC',
      },
      true,
    );
    expect(allDayPatch.start?.date).toBe('2027-01-12');
    expect(allDayPatch.end?.date).toBe('2027-01-13');
    // H8: when IsOnlineMeeting is omitted, conferenceData MUST NOT be minted!
    expect(allDayPatch.conferenceData).toBeUndefined();

    // H7: delegated credentials default to 'primary' (IDOR guard), and route explicit CalendarID when allowDelegatedSecondaryCalendar is opted in
    const provider = new GmailProvider();
    const capturedGetCalls: Array<{ calendarId?: string; eventId?: string }> = [];
    vi.spyOn(provider as unknown as { getGmailClient: () => unknown }, 'getGmailClient').mockReturnValue({
      auth: {},
      calendar: {
        events: {
          get: vi.fn().mockImplementation(async (req: { calendarId?: string; eventId?: string }) => {
            capturedGetCalls.push(req);
            return {
              data: {
                id: req.eventId,
                summary: 'Secondary Calendar Event',
                start: { dateTime: '2027-01-12T14:00:00Z' },
                end: { dateTime: '2027-01-12T15:00:00Z' },
              },
            };
          }),
        },
      },
    });

    const secRes = await provider.GetEvent(
      { Target: { Identifier: 'claire@icf-cheese.org', CalendarID: 'lyon-shared@group.calendar.google.com' }, ExternalEventID: 'ev-sec-1' },
      { delegatedAccessToken: 'tok', disableEnvironmentFallback: true, allowDelegatedSecondaryCalendar: true },
    );
    expect(secRes.Success).toBe(true);
    expect(capturedGetCalls[0]?.calendarId).toBe('lyon-shared@group.calendar.google.com');

    const primRes = await provider.GetEvent(
      { Target: { Identifier: 'claire@icf-cheese.org' }, ExternalEventID: 'ev-prim-1' },
      { delegatedAccessToken: 'tok', disableEnvironmentFallback: true, allowDelegatedSecondaryCalendar: true },
    );
    expect(primRes.Success).toBe(true);
    expect(capturedGetCalls[1]?.calendarId).toBe('primary');
  });
});
