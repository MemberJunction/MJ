// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { DisposeLiveAnnouncer, FlushLiveAnnouncements, GetLastLiveAnnouncement } from '@memberjunction/ui-primitives-core/core';
import { ExpectNoAxeViolations, renderComponentFixture } from '@memberjunction/ng-test-utils';
import type { IDatasetSchema } from '@memberjunction/display-core';
import { MJDataViewerComponent } from '../lib/data-viewer/data-viewer.component';

const SCHEMA: IDatasetSchema = {
  Name: 'Tasks',
  KeyFields: ['ID'],
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsPrimaryKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'category' },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', SemanticRole: 'metric' },
    { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true },
    { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true },
  ],
};

const ROWS = [
  { ID: '1', Name: 'Alpha', Status: 'Open', Amount: 100, StartDate: '2026-05-04', EndDate: '2026-05-08', Latitude: 40.71, Longitude: -74.0, X: 1, Y: 2, Cluster: 0, ParentID: null },
  { ID: '2', Name: 'Beta', Status: 'Done', Amount: 200, StartDate: '2026-05-11', EndDate: '2026-05-15', Latitude: 37.77, Longitude: -122.41, X: 5, Y: 8, Cluster: 1, ParentID: '1' },
];

describe('L2A/L1A Angular <mj-data-viewer> — ExpectNoAxeViolations (Light & Dark) + D1 HideTableToggle', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-theme');
    DisposeLiveAnnouncer(document);
  });

  it('passes ExpectNoAxeViolations in Light and Dark themes, suppresses View-as-table when Grid is available (D1), and announces switches via singleton announcer', async () => {
    for (const theme of ['light', 'dark'] as const) {
      if (theme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');

      const fixture = renderComponentFixture(MJDataViewerComponent, {
        inputs: {
          Data: ROWS,
          Schema: SCHEMA,
          AriaLabel: 'Tasks viewer',
          ActiveViewType: 'Grid',
          ShowToolbar: true,
          ShowViewSwitcher: true,
        },
      });
      const el = fixture.nativeElement as HTMLElement;

      // Zero per-component live regions inside DataViewer or its active L1A widget
      expect(el.querySelector('[aria-live]')).toBeNull();
      await ExpectNoAxeViolations(fixture);

      // Switch to Chart -> announces via shared singleton announcer & hides redundant View as table toggle (D1)
      fixture.componentInstance.SwitchViewType('Chart');
      fixture.detectChanges();
      FlushLiveAnnouncements(document);
      expect(GetLastLiveAnnouncement('polite', document)).toContain('Switched to Chart view');
      expect(el.querySelector('[data-mj-table-toggle="true"]')).toBeNull();
      await ExpectNoAxeViolations(fixture);

      // Switch to Cards & Kanban -> zero axe violations
      fixture.componentInstance.SwitchViewType('Cards');
      fixture.detectChanges();
      await ExpectNoAxeViolations(fixture);

      fixture.componentInstance.SwitchViewType('Kanban');
      fixture.detectChanges();
      await ExpectNoAxeViolations(fixture);

      fixture.destroy();
    }
  }, 30000);
});
