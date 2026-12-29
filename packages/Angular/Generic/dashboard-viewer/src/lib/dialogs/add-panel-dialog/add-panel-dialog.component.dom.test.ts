import { describe, it, expect } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJDashboardPartTypeEntity } from '@memberjunction/core-entities';
import type { ViewQueryItemKind, ViewQueryPickerMode, ViewQueryPickerSelectionEvent } from '@memberjunction/ng-entity-viewer';
import { MJAccordionModule } from '@memberjunction/ng-ui-components';
import { RenderComponentFixture, Query, Capture, Click } from '@memberjunction/ng-test-utils';
import { AddPanelDialogComponent, type AddPanelResult } from './add-panel-dialog.component';
import { ViewConfigPanelComponent } from '../../config-panels/view-config-panel.component';
import { QueryConfigPanelComponent } from '../../config-panels/query-config-panel.component';

/** Inert double for `<mj-view-query-picker>` matching bindings used by the add-panel dialog and config panels. */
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

function makePartType(id: string, name: string, configDialogClass: string): MJDashboardPartTypeEntity {
  return {
    ID: id,
    Name: name,
    Icon: name === 'View' ? 'fa-solid fa-table' : 'fa-solid fa-flask',
    Description: `${name} part`,
    ConfigDialogClass: configDialogClass,
    SortOrder: name === 'View' ? 1 : 2,
    IsActive: true,
  } as unknown as MJDashboardPartTypeEntity;
}

const VIEW_TYPE = makePartType('pt-view', 'View', 'ViewPanelConfigDialog');
const QUERY_TYPE = makePartType('pt-query', 'Query', 'QueryPanelConfigDialog');

function makePickerEvent(kind: 'view' | 'query', id: string, name: string, entityName: string): ViewQueryPickerSelectionEvent {
  return {
    Kind: kind,
    Id: id,
    Name: name,
    EntityName: entityName,
    Item: {
      Id: id,
      Kind: kind,
      Name: name,
      Description: '',
      EntityId: entityName ? 'ent-1' : null,
      EntityName: entityName,
      CategoryId: null,
      CategoryName: 'Sales',
      ViewTypeId: 'vt-grid',
      ViewTypeName: 'Grid',
      ViewTypeDisplayName: 'Grid',
      PreviewBadgeLabel: 'Grid',
      PreviewSvg: '',
      Icon: kind === 'view' ? 'fa-solid fa-table' : 'fa-solid fa-flask',
      IsOwned: true,
      IsShared: false,
      SearchText: name.toLowerCase(),
      MatchType: 'none',
      MatchScore: 0,
    },
  };
}

async function settle(f: ComponentFixture<AddPanelDialogComponent>): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await f.whenStable();
  f.detectChanges();
}

describe('AddPanelDialogComponent (DOM — quick-pick preset flow)', () => {
  function render(): ComponentFixture<AddPanelDialogComponent> {
    return RenderComponentFixture(AddPanelDialogComponent, {
      imports: [FormsModule, MJAccordionModule, StubViewQueryPickerComponent],
      declarations: [AddPanelDialogComponent, ViewConfigPanelComponent, QueryConfigPanelComponent],
      inputs: { PartTypes: [VIEW_TYPE, QUERY_TYPE], Visible: true },
      autoDetect: true,
    });
  }

  it('enables Add Part and preserves the picked view name as title after quick-picking a view', async () => {
    const f = render();
    await settle(f);

    const added = Capture<AddPanelResult>(f.componentInstance.PanelAdded);
    f.componentInstance.OnQuickPickerSelected(makePickerEvent('view', 'uv-42', 'High-Value Renewals', 'Opportunities'));
    await settle(f);

    const panel = f.debugElement.query(By.directive(ViewConfigPanelComponent))?.componentInstance as ViewConfigPanelComponent;
    const addButton = Query(f, 'button.btn-primary') as HTMLButtonElement;

    expect(f.componentInstance.Step).toBe('configure');
    expect(f.componentInstance.CanAddPart).toBe(true);
    expect(addButton.disabled).toBe(false);
    expect(panel.ViewId).toBe('uv-42');
    expect(panel.ViewName).toBe('High-Value Renewals');
    expect(panel.entityName).toBe('Opportunities');
    expect(panel.title).toBe('High-Value Renewals');
    expect(f.componentInstance.CurrentResult?.title).toBe('High-Value Renewals');

    Click(f, 'button.btn-primary');
    expect(added).toHaveLength(1);
    expect(added[0].Title).toBe('High-Value Renewals');
    expect(added[0].Config['viewId']).toBe('uv-42');
    expect(added[0].Config['entityName']).toBe('Opportunities');
  });

  it('enables Add Part and preserves the picked query name as title after quick-picking a query', async () => {
    const f = render();
    await settle(f);

    const added = Capture<AddPanelResult>(f.componentInstance.PanelAdded);
    f.componentInstance.OnQuickPickerSelected(makePickerEvent('query', 'q-77', 'Monthly ARR Breakdown', ''));
    await settle(f);

    const panel = f.debugElement.query(By.directive(QueryConfigPanelComponent))?.componentInstance as QueryConfigPanelComponent;
    const addButton = Query(f, 'button.btn-primary') as HTMLButtonElement;

    expect(f.componentInstance.Step).toBe('configure');
    expect(f.componentInstance.CanAddPart).toBe(true);
    expect(addButton.disabled).toBe(false);
    expect(panel.QueryId).toBe('q-77');
    expect(panel.QueryName).toBe('Monthly ARR Breakdown');
    expect(panel.title).toBe('Monthly ARR Breakdown');
    expect(f.componentInstance.CurrentResult?.title).toBe('Monthly ARR Breakdown');

    Click(f, 'button.btn-primary');
    expect(added).toHaveLength(1);
    expect(added[0].Title).toBe('Monthly ARR Breakdown');
    expect(added[0].Config['queryId']).toBe('q-77');
    expect(added[0].Config['queryName']).toBe('Monthly ARR Breakdown');
  });
});
