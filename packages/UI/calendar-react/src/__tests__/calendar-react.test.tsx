import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import {
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
  FormatCalendarDateKey,
  type CalendarDatasetSchemaLike,
} from '@memberjunction/calendar-core';
import {
  MJCalendar,
  MJCalendarEventModal,
  MJCalendarMyDayRail,
  type MJCalendarHandle,
} from '../index.js';

afterEach(() => {
  cleanup();
});

const SCHEMA: CalendarDatasetSchemaLike = {
  Name: 'Tasks',
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Name', DataType: 'string' },
    { Name: 'StartDate', DataType: 'date', IsDateOnly: true },
    { Name: 'EndDate', DataType: 'date', IsDateOnly: true },
  ],
};

describe('@memberjunction/calendar-react (L1R)', () => {
  it('mounts clean Data Viewing <MJCalendar /> with zero Inbox chrome and imperative handle', () => {
    const ref = createRef<MJCalendarHandle>();
    const { container } = render(
      <MJCalendar
        ref={ref}
        Schema={SCHEMA}
        Records={[{ ID: 't1', Name: 'Release Review', StartDate: '2026-12-10', EndDate: '2026-12-11' }]}
        StartField="StartDate"
        EndField="EndDate"
        TitleField="Name"
        AnchorDate={new Date(2026, 11, 1)}
      />,
    );

    expect(container.querySelector('[data-mj-calendar="true"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="cal-sidebar"]')).toBeNull();
    expect(container.querySelector('[data-event-key="t1"]')).not.toBeNull();
    expect(ref.current?.SetMode('agenda')).toBe(true);
    expect(ref.current?.GetState()?.Mode).toBe('agenda');
  });

  it('mounts Multi-Account Inbox <MJCalendar />, <MJCalendarMyDayRail />, and <MJCalendarEventModal />', () => {
    const now = new Date(2026, 11, 15, 10, 0, 0);
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents(FormatCalendarDateKey(now));
    const onToggle = vi.fn();

    const { container } = render(
      <div>
        <MJCalendar
          Events={events}
          CalendarSources={sources}
          Now={now}
          AnchorDateKey={FormatCalendarDateKey(now)}
          ShowCalendarSources={true}
          ShowConflictIndicators={true}
          ShowRsvpIndicators={true}
          ShowCurrentTimeLine={true}
          ShowNewEventButton={true}
          ShowDetailDrawer={true}
          OnToggleCalendarSource={onToggle}
        />
        <MJCalendarMyDayRail Events={events} Now={now} />
        <MJCalendarEventModal />
      </div>,
    );

    expect(container.querySelector('[data-testid="cal-sources-panel"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="cal-new-event-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-my-day-rail"]')).not.toBeNull();
  });
});
