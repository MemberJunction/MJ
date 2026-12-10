import { describe, expect, it } from 'vitest';
import { capture, renderComponentFixture } from '@memberjunction/ng-test-utils';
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
});
