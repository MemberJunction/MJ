import { describe, expect, it, vi } from 'vitest';
import { MSGraphProvider } from '../MSGraphProvider';
import { BuildGraphEventBody, ToCalendarEvent } from '../calendar';

describe('MSGraphProvider calendar capabilities, ListCalendars, and hardened GetFreeBusy', () => {
  it('declares Teams online meeting, rooms, recurrence, RSVP, and multi-calendar capabilities', () => {
    const provider = new MSGraphProvider();
    const caps = provider.GetCalendarCapabilities();
    expect(provider.SupportsOperation('ListCalendars')).toBe(true);
    expect(caps.SupportsCalendarRead).toBe(true);
    expect(caps.SupportsCalendarWrite).toBe(true);
    expect(caps.SupportsFreeBusy).toBe(true);
    expect(caps.SupportsFindMeetingTimes).toBe(true);
    expect(caps.SupportsRSVP).toBe(true);
    expect(caps.SupportsOnlineMeetingCreation).toBe(true);
    expect(caps.OnlineMeetingProvider).toBe('teams');
    expect(caps.SupportsRoomResources).toBe(true);
    expect(caps.SupportsMultipleCalendars).toBe(true);
  });

  it('ListCalendars normalizes Graph calendars and flags primary vs secondary', async () => {
    const provider = new MSGraphProvider();
    const mockGet = vi.fn().mockResolvedValue({
      value: [
        { id: 'cal-primary', name: 'Calendar', isDefaultCalendar: true, canEdit: true, owner: { address: 'claire.dubois@icf-cheese.org' } },
        { id: 'cal-lyon', name: 'Lyon Cheese Cup', color: 'lightBlue', isDefaultCalendar: false, canEdit: false, owner: { address: 'events@icf-cheese.org' } },
      ],
    });
    const mockSelect = vi.fn().mockReturnValue({ get: mockGet });
    const mockApi = vi.fn().mockReturnValue({ select: mockSelect });
    vi.spyOn(provider as unknown as { getGraphClient: () => unknown }, 'getGraphClient').mockReturnValue({ api: mockApi });

    const res = await provider.ListCalendars(
      { Identifier: 'claire.dubois@icf-cheese.org' },
      { accessToken: 'tok', disableEnvironmentFallback: true },
    );
    expect(res.Success).toBe(true);
    expect(res.Calendars).toHaveLength(2);
    expect(res.Calendars[0]).toMatchObject({ CalendarID: 'cal-primary', IsPrimary: true, CanEdit: true });
    expect(res.Calendars[1]).toMatchObject({ CalendarID: 'cal-lyon', IsPrimary: false, CanEdit: false });
  });

  it('GetFreeBusy reports an error when Graph returns unparseable timestamps instead of pretending free', async () => {
    const provider = new MSGraphProvider();
    const mockPost = vi.fn().mockResolvedValue({
      value: [
        {
          scheduleId: 'claire.dubois@icf-cheese.org',
          scheduleItems: [
            { status: 'busy', start: { dateTime: '2026-10-15T14:00:00', timeZone: 'Europe/Paris' }, end: { dateTime: '2026-10-15T15:00:00', timeZone: 'Europe/Paris' } },
          ],
        },
      ],
    });
    const mockHeader = vi.fn().mockReturnValue({ post: mockPost });
    const mockApi = vi.fn().mockReturnValue({ header: mockHeader });
    vi.spyOn(provider as unknown as { getGraphClient: () => unknown }, 'getGraphClient').mockReturnValue({ api: mockApi });

    const res = await provider.GetFreeBusy(
      {
        Identifier: 'claire.dubois@icf-cheese.org',
        Schedules: ['claire.dubois@icf-cheese.org'],
        StartDateTime: new Date('2026-10-15T08:00:00Z'),
        EndDateTime: new Date('2026-10-15T18:00:00Z'),
      },
      { accessToken: 'tok', disableEnvironmentFallback: true },
    );
    expect(res.Success).toBe(true);
    expect(res.Schedules[0]?.Slots).toHaveLength(0);
    expect(res.Schedules[0]?.Error).toContain('unparseable timestamps');
  });

  it('H6: RespondToCalendarEvent routes secondary CalendarID through /calendars/{id}/events/{eventId}', async () => {
    const provider = new MSGraphProvider();
    const calledPaths: string[] = [];
    const fakeClient = {
      api: (url: string) => {
        calledPaths.push(url);
        return {
          post: async () => ({}),
        };
      },
    };
    (provider as unknown as { getGraphClient: () => unknown }).getGraphClient = () => fakeClient;

    const r1 = await provider.RespondToCalendarEvent(
      { Identifier: 'claire@icf-cheese.org', EventID: 'evt-1', Response: 'Accept', CalendarID: 'cal-shared-99' },
      { accessToken: 'tok', accountEmail: 'claire@icf-cheese.org' },
    );
    expect(r1.Success).toBe(true);
    expect(calledPaths[0]).toContain('/calendars/cal-shared-99/events/evt-1/accept');
  });

  it('H3: ListCalendars follows @odata.nextLink pages and reports HasMore accurately', async () => {
    const provider = new MSGraphProvider();
    const fakeClient = {
      api: (url: string) => ({
        select: () => ({
          get: async () => ({
            value: [{ id: 'cal-1', name: 'Primary', isDefaultCalendar: true, canEdit: true }],
            '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendars?page=2',
          }),
        }),
        get: async () => ({
          value: url.includes('page=2')
            ? [{ id: 'cal-2', name: 'Lyon Shared', isDefaultCalendar: false, canEdit: true }]
            : [],
        }),
      }),
    };
    (provider as unknown as { getGraphClient: () => unknown }).getGraphClient = () => fakeClient;

    const res = await provider.ListCalendars(
      { Identifier: 'claire@icf-cheese.org' },
      { accessToken: 'tok', accountEmail: 'claire@icf-cheese.org' },
    );
    expect(res.Success).toBe(true);
    expect(res.HasMore).toBe(false);
    expect(res.Calendars.map((c) => c.CalendarID)).toEqual(['cal-1', 'cal-2']);
  });

  it('H2 & H5: sets IsPrivate on private/confidential Graph events and preserves all-day civil dates with UTC TimeZone', () => {
    const priv = ToCalendarEvent({
      id: 'ev-priv-1',
      subject: 'Doctor Appointment',
      sensitivity: 'private',
      start: { dateTime: '2027-01-12T10:00:00', timeZone: 'UTC' },
      end: { dateTime: '2027-01-12T11:00:00', timeZone: 'UTC' },
    });
    expect(priv.IsPrivate).toBe(true);

    const normal = ToCalendarEvent({
      id: 'ev-norm-1',
      subject: 'Team Sync',
      sensitivity: 'normal',
      start: { dateTime: '2027-01-12T10:00:00', timeZone: 'UTC' },
      end: { dateTime: '2027-01-12T11:00:00', timeZone: 'UTC' },
    });
    expect(normal.IsPrivate).toBeUndefined();

    const body = BuildGraphEventBody({
      Subject: 'Board Offsite',
      IsAllDay: true,
      Start: new Date('2027-01-12T00:00:00.000Z'),
      End: new Date('2027-01-13T00:00:00.000Z'),
      TimeZone: 'UTC',
    });
    expect(body.start?.dateTime).toBe('2027-01-12T00:00:00');
    expect(body.end?.dateTime).toBe('2027-01-13T00:00:00');
  });
});
