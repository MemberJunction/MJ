import { cleanup, render, screen } from '@testing-library/react';
import type { DisplayRecord, IDatasetSchema } from '@memberjunction/display-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DisplayStage } from '../components/DisplayStage.js';

const SAMPLE_SCHEMA: IDatasetSchema = {
  Name: 'Tasks',
  DisplayName: 'Tasks',
  KeyFields: ['ID'],
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string' },
  ],
};

const SAMPLE_ROWS: DisplayRecord[] = [
  { ID: '1', Name: 'Alpha Task', Status: 'Open' },
  { ID: '2', Name: 'Beta Task', Status: 'Done' },
];

describe('DisplayStage', () => {
  afterEach(() => {
    cleanup();
  });

  it('remounts CardGallery and updates the DOM when Cards layout changes', () => {
    const onRecordEvent = vi.fn();
    const { container, rerender } = render(
      <DisplayStage
        ActiveViewType="Cards"
        HierarchyMode="canvas"
        Rows={SAMPLE_ROWS}
        Schema={SAMPLE_SCHEMA}
        ViewConfig={{ layout: 'magazine', titleField: 'Name' }}
        CancelBeforeEvents={false}
        OnRecordEvent={onRecordEvent}
      />,
    );

    expect(container.querySelector('.mj-card-gallery-grid--magazine')).toBeTruthy();
    expect(container.querySelector('.mj-card-gallery-grid--compact')).toBeNull();
    expect(screen.getByRole('button', { name: 'Magazine' }).getAttribute('aria-pressed')).toBe('true');

    rerender(
      <DisplayStage
        ActiveViewType="Cards"
        HierarchyMode="canvas"
        Rows={SAMPLE_ROWS}
        Schema={SAMPLE_SCHEMA}
        ViewConfig={{ layout: 'compact', titleField: 'Name' }}
        CancelBeforeEvents={false}
        OnRecordEvent={onRecordEvent}
      />,
    );

    expect(container.querySelector('.mj-card-gallery-grid--compact')).toBeTruthy();
    expect(container.querySelector('.mj-card-gallery-grid--magazine')).toBeNull();
    expect(screen.getByRole('button', { name: 'Compact' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('remounts CalendarDisplay when Calendar mode changes', () => {
    const onRecordEvent = vi.fn();
    const { rerender } = render(
      <DisplayStage
        ActiveViewType="Calendar"
        HierarchyMode="canvas"
        Rows={SAMPLE_ROWS}
        Schema={SAMPLE_SCHEMA}
        ViewConfig={{ mode: 'month', titleField: 'Name' }}
        CancelBeforeEvents={false}
        OnRecordEvent={onRecordEvent}
      />,
    );

    expect(screen.getByRole('button', { name: /month/i }).getAttribute('aria-pressed')).toBe('true');

    rerender(
      <DisplayStage
        ActiveViewType="Calendar"
        HierarchyMode="canvas"
        Rows={SAMPLE_ROWS}
        Schema={SAMPLE_SCHEMA}
        ViewConfig={{ mode: 'agenda', titleField: 'Name' }}
        CancelBeforeEvents={false}
        OnRecordEvent={onRecordEvent}
      />,
    );

    expect(screen.getByRole('button', { name: /agenda/i }).getAttribute('aria-pressed')).toBe('true');
  });
});
