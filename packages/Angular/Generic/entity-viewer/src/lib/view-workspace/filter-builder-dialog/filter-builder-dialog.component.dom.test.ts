import { describe, expect, it } from 'vitest';
import { capture, click, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { FilterBuilderDialogComponent } from './filter-builder-dialog.component';

describe('FilterBuilderDialogComponent (DOM)', () => {
  it('mounts modal dialog and emits Apply and Close actions cleanly', () => {
    const fixture = renderComponentFixture(FilterBuilderDialogComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Visible = false;
        c.Title = 'Custom Filters';
      },
    });
    const applied = capture(fixture.componentInstance.Apply);
    const closed = capture(fixture.componentInstance.Close);

    fixture.componentInstance.OnApply();
    fixture.componentInstance.OnCancel();
    fixture.detectChanges();

    expect(applied.length).toBe(1);
    expect(closed.length).toBe(1);
  });

  it('displays active AI filter banner with Clear AI Filter button when SmartFilterEnabled is true', () => {
    const fixture = renderComponentFixture(FilterBuilderDialogComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Visible: true,
        SmartFilterEnabled: true,
        SmartFilterPrompt: 'Active AI models created in 2026',
      },
    });
    const cleared = capture(fixture.componentInstance.ClearSmartFilter);

    const banner = query(fixture, '[data-filter-dialog-ai-banner]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Active AI Filter: "Active AI models created in 2026"');
    expect(banner?.textContent).toContain('Visual rules built here will replace the AI filter when applied.');

    click(fixture, '[data-filter-dialog-action="clear-ai-filter"]');
    fixture.detectChanges();
    expect(cleared).toHaveLength(1);
  });
});
