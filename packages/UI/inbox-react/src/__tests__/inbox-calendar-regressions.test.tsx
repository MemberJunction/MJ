import { describe, expect, it } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import {
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
} from '@memberjunction/calendar-core';
import { MJInboxCalendarWorkspace } from '../components/inbox-calendar-react-wrappers.js';

describe('MJInboxCalendarWorkspace Astra R1 Regressions (H12, M9)', () => {
  it('H12: forwards IncompleteSources and renders cal-incomplete-banner', () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const { container } = render(
      <MJInboxCalendarWorkspace
        Sources={sources}
        Events={events}
        IncompleteSources={[
          { SourceID: 'icf-google::primary', DisplayName: 'Google — Board & Advisory', ErrorMessage: 'Timeout' },
        ]}
        AnchorDateKey="2026-10-15"
      />,
    );
    const banner = container.querySelector('[data-testid="cal-incomplete-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Google — Board & Advisory');
  });

  it('M9: uncontrolled mode switch to Month persists across unrelated parent re-renders', () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const { container, rerender } = render(
      <MJInboxCalendarWorkspace
        Sources={sources}
        Events={events}
        AnchorDateKey="2026-10-15"
      />,
    );
    const monthBtn = container.querySelector<HTMLButtonElement>('[data-testid="cal-view-month-btn"]')!;
    fireEvent.click(monthBtn);
    expect(container.querySelector('[data-testid="cal-month-view"]')).not.toBeNull();

    // Unrelated re-render with updated Events reference must NOT revert Month back to Week!
    rerender(
      <MJInboxCalendarWorkspace
        Sources={sources}
        Events={[...events]}
        AnchorDateKey="2026-10-15"
      />,
    );
    expect(container.querySelector('[data-testid="cal-month-view"]')).not.toBeNull();
  });
});
