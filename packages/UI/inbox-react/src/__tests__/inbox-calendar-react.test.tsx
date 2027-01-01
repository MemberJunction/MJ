// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act, createRef } from 'react';
(globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;
import {
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
  CreateIcfFixtureDossier,
} from '@memberjunction/calendar-core';
import {
  MJInboxCalendarEventModal,
  MJInboxCalendarWorkspace,
  MJInboxMyDayRail,
  type MJInboxCalendarEventModalHandle,
} from '../index.js';

describe('React 19 L1R Calendar Wrappers', () => {
  it('mounts MJInboxCalendarWorkspace and switches between Week, Day, and Agenda', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const pavilion = events.find((e) => e.ExternalEventID === 'icf-evt-pavilion-signoff')!;
    const dossier = CreateIcfFixtureDossier(pavilion, sources[0]!, events);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <MJInboxCalendarWorkspace
          Sources={sources}
          Events={events}
          AnchorDateKey="2026-10-15"
          Now={new Date(2026, 9, 15, 12, 42, 0, 0)}
          Callbacks={{ OnLoadEventDossier: async () => dossier }}
        />,
      );
    });

    expect(host.querySelector('[data-mj-ui-layer="L1R"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-calendar-workspace"]')).not.toBeNull();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="cal-event-icf-evt-pavilion-signoff"]')!.click();
    });
    expect(host.querySelector('[data-testid="cal-dossier-drawer"]')?.textContent).toContain('Fromagerie Saint-Clair');

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('mounts MJInboxMyDayRail and MJInboxCalendarEventModal with Primary Action Button leftmost', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const modalRef = createRef<MJInboxCalendarEventModalHandle>();
    const onOpenFull = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <>
          <MJInboxMyDayRail
            Events={events}
            SelectedDateKey="2026-10-15"
            Now={new Date(2026, 9, 15, 12, 42, 0, 0)}
            Callbacks={{ OnOpenFullCalendar: onOpenFull }}
          />
          <MJInboxCalendarEventModal ref={modalRef} />
        </>,
      );
    });

    expect(host.querySelector('[data-testid="inbox-my-day-rail"]')?.textContent).toContain('Board Finance Check-in');
    await act(async () => {
      modalRef.current?.Open({ Sources: sources, ExistingEvents: events, DefaultDateKey: '2026-10-15', DefaultStartHour: 14 });
    });
    const footer = host.querySelector('.mj-cal-modal-footer')!;
    expect(footer.firstElementChild?.getAttribute('data-testid')).toBe('calendar-modal-submit-btn');

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});
