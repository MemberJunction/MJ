import { describe, it, expect } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ComponentFixture } from '@angular/core/testing';
import type { IMetadataProvider } from '@memberjunction/core';
import type { ViewQueryItemKind, ViewQueryPickerMode, ViewQueryPickerSelectionEvent } from '@memberjunction/ng-entity-viewer';
import { MJAccordionModule } from '@memberjunction/ng-ui-components';
import { RenderComponentFixture, Query } from '@memberjunction/ng-test-utils';
import { ViewConfigPanelComponent } from './view-config-panel.component';

/** Inert double for `<mj-view-query-picker>` matching the bindings used by the view config panel. */
@Component({ standalone: true, selector: 'mj-view-query-picker', template: '' })
class StubViewQueryPickerComponent {
  @Input() Mode: ViewQueryPickerMode = 'both';
  @Input() Provider: IMetadataProvider | null = null;
  @Input() SelectedItemId: string | null = null;
  @Input() SelectedItemKind: ViewQueryItemKind | null = null;
  @Input() EntityFilter = '';
  @Input() Placeholder = '';
  @Input() AriaLabel = '';
  @Output() ItemSelected = new EventEmitter<ViewQueryPickerSelectionEvent>();
  @Output() SelectionCleared = new EventEmitter<void>();
}

describe('ViewConfigPanelComponent (DOM)', () => {
  function render(inputs: Record<string, unknown> = {}): ComponentFixture<ViewConfigPanelComponent> {
    return RenderComponentFixture(ViewConfigPanelComponent, {
      imports: [FormsModule, MJAccordionModule, StubViewQueryPickerComponent],
      declarations: [ViewConfigPanelComponent],
      inputs,
      autoDetect: true,
    });
  }

  it('renders the permission-aware <mj-view-query-picker> in views mode', () => {
    const f = render();
    expect(Query(f, 'mj-view-query-picker')).not.toBeNull();
  });

  it('populates ViewId, ViewName, entityName, and smart title when OnPickerViewSelected fires', () => {
    const f = render();
    const cmp = f.componentInstance;
    cmp.OnPickerViewSelected({
      Kind: 'view',
      Id: 'uv-99',
      Name: 'Active Deals Kanban',
      EntityName: 'Deals',
      Item: {
        Id: 'uv-99',
        Kind: 'view',
        Name: 'Active Deals Kanban',
        Description: 'Pipeline',
        EntityId: 'ent-deals',
        EntityName: 'Deals',
        CategoryId: null,
        CategoryName: 'Sales',
        ViewTypeId: 'vt-kanban',
        ViewTypeName: 'Kanban',
        ViewTypeDisplayName: 'Kanban',
        PreviewBadgeLabel: 'Kanban',
        PreviewSvg: '',
        Icon: 'fa-solid fa-columns',
        IsOwned: true,
        IsShared: false,
        SearchText: 'active deals kanban',
        MatchType: 'none',
        MatchScore: 0,
      },
    });
    expect(cmp.ViewId).toBe('uv-99');
    expect(cmp.ViewName).toBe('Active Deals Kanban');
    expect(cmp.entityName).toBe('Deals');
    expect(cmp.title).toBe('Active Deals Kanban');

    cmp.OnPickerViewCleared();
    expect(cmp.ViewId).toBe('');
    expect(cmp.ViewName).toBe('');
  });
});
