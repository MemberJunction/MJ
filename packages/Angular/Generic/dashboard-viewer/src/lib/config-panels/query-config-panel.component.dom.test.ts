import { describe, it, expect } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ComponentFixture } from '@angular/core/testing';
import type { IMetadataProvider } from '@memberjunction/core';
import type { ViewQueryItemKind, ViewQueryPickerMode, ViewQueryPickerSelectionEvent } from '@memberjunction/ng-entity-viewer';
import { MJAccordionModule } from '@memberjunction/ng-ui-components';
import { RenderComponentFixture, Query, QueryAll } from '@memberjunction/ng-test-utils';
import { QueryConfigPanelComponent } from './query-config-panel.component';

/** Inert double for `<mj-view-query-picker>` matching the bindings used by the query config panel. */
@Component({ standalone: true, selector: 'mj-view-query-picker', template: '' })
class StubViewQueryPickerComponent {
  @Input() Mode: ViewQueryPickerMode = 'both';
  @Input() Provider: IMetadataProvider | null = null;
  @Input() SelectedItemId: string | null = null;
  @Input() SelectedItemKind: ViewQueryItemKind | null = null;
  @Input() Placeholder = '';
  @Input() AriaLabel = '';
  @Output() ItemSelected = new EventEmitter<ViewQueryPickerSelectionEvent>();
  @Output() SelectionCleared = new EventEmitter<void>();
}

/**
 * DOM coverage for the fields of `<mj-query-config-panel>` including the wired
 * permission-aware `<mj-view-query-picker>`.
 */
describe('QueryConfigPanelComponent (DOM)', () => {
  function render(inputs: Record<string, unknown> = {}): ComponentFixture<QueryConfigPanelComponent> {
    return RenderComponentFixture(QueryConfigPanelComponent, {
      imports: [FormsModule, MJAccordionModule, StubViewQueryPickerComponent],
      declarations: [QueryConfigPanelComponent],
      inputs,
      autoDetect: true,
    });
  }
  const checkboxLabels = (f: ComponentFixture<QueryConfigPanelComponent>) =>
    QueryAll(f, '.checkbox-label').map(e => e.textContent?.trim());

  it('shows the title, auto refresh and parameter-controls fields by default', () => {
    const f = render();
    expect(Query(f, '#partTitle')).not.toBeNull();
    expect(Query(f, 'select.form-select')).not.toBeNull();
    expect(checkboxLabels(f)).toEqual(['Show Parameter Controls', 'Show Execution Metadata']);
  });

  it('leaves out the fields the part dialog shows, and keeps the view-query picker and its other options', () => {
    const f = render({ ShowCommonFields: false });
    expect(Query(f, '#partTitle')).toBeNull();
    expect(Query(f, 'select.form-select')).toBeNull();
    expect(checkboxLabels(f)).toEqual(['Show Execution Metadata']);
    expect(Query(f, 'mj-view-query-picker')).not.toBeNull();
    expect(QueryAll(f, 'input[type="radio"][name="parameterLayout"]')).toHaveLength(3);
  });

  it('populates QueryId, QueryName, and smart title when OnPickerQuerySelected fires', () => {
    const f = render();
    const cmp = f.componentInstance;
    cmp.OnPickerQuerySelected({
      Kind: 'query',
      Id: 'q-123',
      Name: 'Approved Sales Summary',
      EntityName: '',
      Item: {
        Id: 'q-123',
        Kind: 'query',
        Name: 'Approved Sales Summary',
        Description: '',
        EntityId: null,
        EntityName: '',
        CategoryId: null,
        CategoryName: 'Finance',
        ViewTypeId: null,
        ViewTypeName: 'Chart',
        ViewTypeDisplayName: 'Chart',
        PreviewBadgeLabel: 'Chart · Donut',
        PreviewSvg: '',
        Icon: 'fa-solid fa-chart-column',
        IsOwned: false,
        IsShared: true,
        Status: 'Approved',
        SearchText: 'approved sales summary',
        MatchType: 'none',
        MatchScore: 0,
      },
    });
    expect(cmp.QueryId).toBe('q-123');
    expect(cmp.QueryName).toBe('Approved Sales Summary');
    expect(cmp.title).toBe('Approved Sales Summary');
  });
});
