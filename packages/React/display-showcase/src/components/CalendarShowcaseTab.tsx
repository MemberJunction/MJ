import { useMemo, useState } from 'react';
import {
  AnnotateEventsWithConflicts,
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
  CreateIcfFixtureDossier,
  FormatCalendarDateKey,
  type CalendarDatasetSchemaLike,
} from '@memberjunction/calendar-core';
import { MJCalendar } from '@memberjunction/calendar-react';
import type { ShowcaseEventRecord } from './DisplayStage.js';

export interface CalendarShowcaseTabProps {
  OnRecordEvent: (event: ShowcaseEventRecord) => void;
}

const DEMO_SCHEMA: CalendarDatasetSchemaLike = {
  Name: 'ICF Milestones',
  TitleField: 'Title',
  Fields: [
    { Name: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Title', DataType: 'string' },
    { Name: 'StartDate', DataType: 'date', IsDateOnly: true },
    { Name: 'EndDate', DataType: 'date', IsDateOnly: true },
    { Name: 'Category', DataType: 'string' },
  ],
};

const DEMO_RECORDS = [
  { ID: 'm1', Title: 'Lyon Pavilion Buildout', StartDate: '2026-12-14', EndDate: '2026-12-16', Category: 'Expo' },
  { ID: 'm2', Title: 'Q4 Member Renewal Cutoff', StartDate: '2026-12-15', EndDate: '2026-12-15', Category: 'Membership' },
  { ID: 'm3', Title: 'Standards Committee Ballot', StartDate: '2026-12-17', EndDate: '2026-12-18', Category: 'Governance' },
];

/** L5R showcase tab proving ONE `@memberjunction/calendar-react` powers both Data Viewing & Inbox Calendar. */
export function CalendarShowcaseTab(props: CalendarShowcaseTabProps) {
  const [surface, setSurface] = useState<'data' | 'inbox'>('inbox');
  const now = useMemo(() => new Date(2026, 11, 15, 10, 30, 0), []);
  const anchorKey = useMemo(() => FormatCalendarDateKey(now), [now]);
  const sources = useMemo(() => CreateIcfCalendarFixtureSources(), []);
  const events = useMemo(() => AnnotateEventsWithConflicts(CreateIcfCalendarFixtureEvents(anchorKey)), [anchorKey]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          padding: '8px 14px',
          borderBottom: '1px solid var(--mj-border-default)',
          background: 'var(--mj-bg-surface-card)',
        }}
      >
        <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--mj-text-secondary)' }}>
          Unified @memberjunction/calendar-react Mode:
        </span>
        <button
          type="button"
          className="showcase-btn"
          aria-pressed={surface === 'data'}
          onClick={() => setSurface('data')}
          data-testid="calendar-showcase-data-mode-btn"
        >
          Data Viewing (Minimal)
        </button>
        <button
          type="button"
          className="showcase-btn"
          aria-pressed={surface === 'inbox'}
          onClick={() => setSurface('inbox')}
          data-testid="calendar-showcase-inbox-mode-btn"
        >
          Unified Inbox (Multi-Account)
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {surface === 'data' ? (
          <MJCalendar
            Schema={DEMO_SCHEMA}
            Records={DEMO_RECORDS}
            StartField="StartDate"
            EndField="EndDate"
            TitleField="Title"
            ColorByField="Category"
            AnchorDate={now}
            EnableQuickCreate={true}
            OnViewModeChanged={(mode) =>
              props.OnRecordEvent({
                ID: `cal-mode-${Date.now()}`,
                Timestamp: new Date().toLocaleTimeString(),
                Widget: 'Calendar',
                EventName: 'ViewModeChanged',
                Cancelable: false,
                Canceled: false,
                Detail: `Data Calendar mode → ${mode}`,
              })
            }
          />
        ) : (
          <MJCalendar
            Events={events}
            CalendarSources={sources}
            Now={now}
            AnchorDateKey={anchorKey}
            Mode="week"
            ShowCalendarSources={true}
            ShowMiniMonth={true}
            ShowConflictIndicators={true}
            ShowRsvpIndicators={true}
            ShowCurrentTimeLine={true}
            ShowNewEventButton={true}
            ShowTimeZonePill={true}
            ShowDetailDrawer={true}
            Callbacks={{
              OnLoadEventDossier: async (evt) => {
                const src = sources.find((s) => s.SourceID === evt.SourceID) ?? sources[0]!;
                return CreateIcfFixtureDossier(evt, src, events);
              },
              OnEventClick: (evt) =>
                props.OnRecordEvent({
                  ID: `cal-evt-${Date.now()}`,
                  Timestamp: new Date().toLocaleTimeString(),
                  Widget: 'Calendar',
                EventName: 'EventClick',
                  Cancelable: false,
                Canceled: false,
                Detail: `Selected "${evt.Subject}"`,
                }),
            }}
          />
        )}
      </div>
    </div>
  );
}
