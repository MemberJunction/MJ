import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalJsonCommunicationProvider } from '../LocalJsonCommunicationProvider.js';
import { CalendarEventLinks } from '../CalendarEventLinks.js';
import { CommunicationEngine } from '../Engine.js';
import { RunView } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

describe('LocalJson multi-calendar isolation & CalendarEventLinks AttachExistingEvent/ListLinksForEvents', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('H4 & H6: LocalJson primary GetEvents excludes secondary calendar events, sets HasMore accurately, and scopes RSVP by CalendarID', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-cal-lj-h4-'));
    const fixtureFile = path.join(tmpDir, 'cal.json');
    try {
      const provider = new LocalJsonCommunicationProvider(tmpDir);
      const creds = { FixtureFilePath: fixtureFile };
      const mailbox = 'claire.dubois@icf-cheese.org';

      const createdPrimary = await provider.CreateEvent(
        {
          Target: { Identifier: mailbox, CalendarID: 'primary' },
          Event: {
            Subject: 'Primary Executive Sync',
            Start: new Date('2026-10-15T14:00:00Z'),
            End: new Date('2026-10-15T14:45:00Z'),
          },
        },
        creds,
      );
      expect(createdPrimary.Success).toBe(true);

      const createdSecondary = await provider.CreateEvent(
        {
          Target: { Identifier: mailbox, CalendarID: 'icf-shared' },
          Event: {
            Subject: 'Shared Pavilion Walkthrough',
            Start: new Date('2026-10-15T15:00:00Z'),
            End: new Date('2026-10-15T15:45:00Z'),
          },
        },
        creds,
      );
      expect(createdSecondary.Success).toBe(true);

      const listRes = await provider.ListCalendars({ Identifier: mailbox }, creds);
      expect(listRes.Success).toBe(true);
      expect(listRes.Calendars.map((c) => c.CalendarID)).toEqual(expect.arrayContaining(['primary', 'icf-shared']));

      const primaryEvents = await provider.GetEvents(
        {
          Identifier: mailbox,
          NumEvents: 25,
          StartDateTime: new Date('2026-10-15T00:00:00Z'),
          EndDateTime: new Date('2026-10-16T00:00:00Z'),
        },
        creds,
      );
      expect(primaryEvents.Success).toBe(true);
      expect(primaryEvents.HasMore).toBe(false);
      expect(primaryEvents.Events.map((e) => e.Subject)).toEqual(['Primary Executive Sync']);

      const secondaryEvents = await provider.GetEvents(
        {
          Identifier: mailbox,
          CalendarID: 'icf-shared',
          NumEvents: 25,
          StartDateTime: new Date('2026-10-15T00:00:00Z'),
          EndDateTime: new Date('2026-10-16T00:00:00Z'),
        },
        creds,
      );
      expect(secondaryEvents.Success).toBe(true);
      expect(secondaryEvents.Events.map((e) => e.Subject)).toEqual(['Shared Pavilion Walkthrough']);

      const wrongCalRsvp = await provider.RespondToCalendarEvent(
        {
          Identifier: mailbox,
          CalendarID: 'primary',
          EventID: createdSecondary.Event!.ExternalEventID,
          Response: 'Accept',
        },
        creds,
      );
      expect(wrongCalRsvp.Success).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('M10 & L2: AttachExistingEvent is idempotent, never calls CreateEvent, deduplicates concurrent calls, and ListLinksForEvents batches queries', async () => {
    const storedLinks: Array<Record<string, unknown>> = [];
    let createEventCalls = 0;

    const fakeProvider = {
      GetEvent: vi.fn(async () => ({
        Success: true,
        Event: { ExternalEventID: 'ext-evt-1', ICalUID: 'uid-1@icf.org', Subject: 'Sync' },
      })),
      CreateEvent: vi.fn(async () => {
        createEventCalls++;
        return { Success: true };
      }),
    };

    vi.spyOn(CommunicationEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue(fakeProvider as never);
    Object.defineProperty(CommunicationEngine.Instance, 'Providers', {
      configurable: true,
      get: () => [{ ID: 'prov-1', Name: 'LocalJson' }],
    });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
        const filter = params.ExtraFilter ?? '';
        const matches = storedLinks.filter((l) => {
          if (l['Status'] !== 'Active') return false;
          if (filter.includes("ExternalEventID='ext-evt-1'") || filter.includes("'ext-evt-1'")) {
            return l['ExternalEventID'] === 'ext-evt-1';
          }
          return true;
        });
        return { Success: true, Results: matches };
      }),
    } as never);

    let idSeq = 0;
    const fakeMd = {
      EntityByName: (name: string) =>
        name === 'Orders' ? { ID: 'ent-orders', Name: 'Orders' } : null,
      GetEntityObject: vi.fn(async () => {
        const row: Record<string, unknown> = {
          ID: `00000000-0000-0000-0000-00000000000${++idSeq}`,
          Save: vi.fn(async function (this: Record<string, unknown>) {
            const idx = storedLinks.findIndex((x) => x['ID'] === this['ID']);
            if (idx >= 0) storedLinks[idx] = this;
            else storedLinks.push(this);
            return true;
          }),
        };
        return row;
      }),
    } as unknown as IMetadataProvider;

    const links = new CalendarEventLinks(fakeMd);
    const user = { ID: 'u-1', Email: 'claire@icf-cheese.org' } as UserInfo;
    const recordKey = { ToCompactURLSegment: () => 'ORD-44821' } as never;

    const [c1, c2] = await Promise.all([
      links.AttachExistingEvent(
        {
          ProviderName: 'LocalJson',
          Target: { Identifier: 'claire@icf-cheese.org' },
          ExternalEventID: 'ext-evt-1',
          EntityName: 'Orders',
          RecordKey: recordKey,
          VerifyEventExists: true,
        },
        user,
      ),
      links.AttachExistingEvent(
        {
          ProviderName: 'LocalJson',
          Target: { Identifier: 'claire@icf-cheese.org' },
          ExternalEventID: 'ext-evt-1',
          EntityName: 'Orders',
          RecordKey: recordKey,
          VerifyEventExists: false,
        },
        user,
      ),
    ]);
    expect(c1.Success).toBe(true);
    expect(c2.Success).toBe(true);
    expect(c1.Link?.ID).toBe(c2.Link?.ID);
    expect(createEventCalls).toBe(0);
    expect(storedLinks.filter((l) => l['Status'] === 'Active')).toHaveLength(1);

    const batch = await links.ListLinksForEvents(
      {
        ProviderName: 'LocalJson',
        Target: { Identifier: 'claire@icf-cheese.org' },
        ExternalEventIDs: ['ext-evt-1'],
      },
      user,
    );
    expect(batch).toHaveLength(1);
    expect(batch[0]?.ID).toBe(c1.Link?.ID);
  });
});
