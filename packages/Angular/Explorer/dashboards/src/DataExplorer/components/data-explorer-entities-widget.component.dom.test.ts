import { describe, expect, it, vi } from 'vitest';
import type { EntityInfo, RunViewParams } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { BaseDashboardPart } from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import { createFakeProvider, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import {
  DATA_EXPLORER_ENTITIES_WIDGET_CLASS,
  DataExplorerEntitiesWidgetComponent,
  LoadDataExplorerEntitiesWidget,
} from './data-explorer-entities-widget.component';

async function flushWidgetLoad(detect: () => void): Promise<void> {
  await Promise.resolve();
  for (let i = 0; i < 6; i++) {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  detect();
}

describe('DataExplorerEntitiesWidgetComponent (DOM & RunView Integration)', () => {
  it('renders surface, stat tile, entity cards/rows, schema badges, and opens Data Explorer on click', async () => {
    LoadDataExplorerEntitiesWidget();
    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, DATA_EXPLORER_ENTITIES_WIDGET_CLASS);
    expect(reg?.SubClass).toBe(DataExplorerEntitiesWidgetComponent);

    const entityDef: Partial<EntityInfo> = { Name: 'MJ: Entities', Fields: [] };
    const provider = createFakeProvider({
      entities: [entityDef],
      entityByName: (name: string) => (name === 'MJ: Entities' ? (entityDef as EntityInfo) : undefined),
      runViewResults: (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Entities') {
          return [
            { ID: 'ent-1', Name: 'Customers', DisplayName: 'Customers', SchemaName: 'crm', IncludeInAPI: true },
            { ID: 'ent-2', Name: 'Orders', DisplayName: 'Customer Orders', SchemaName: 'sales', IncludeInAPI: true },
            { ID: 'ent-3', Name: 'Audit Logs', DisplayName: 'Audit Logs', SchemaName: '__mj', IncludeInAPI: false },
          ];
        }
        return [];
      },
    });
    // Force RunView fallback path so RunView query execution is exercised directly.
    Object.defineProperty(provider, 'Entities', { get: () => [] });

    const navSpy = {
      SwitchToApp: vi.fn().mockResolvedValue(undefined),
    };

    const fixture = renderComponentFixture(DataExplorerEntitiesWidgetComponent, {
      imports: [DataExplorerEntitiesWidgetComponent],
      providers: [{ provide: NavigationService, useValue: navSpy }],
      inputs: {
        Provider: provider,
        MaxEntities: 4,
      },
    });

    await flushWidgetLoad(() => fixture.detectChanges(false));

    expect(queryAll(fixture, 'mj-surface.dew-kpi-strip')).toHaveLength(1);
    expect(queryAll(fixture, 'mj-stat-tile.dew-kpi-tile')).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('Accessible Entities');
    expect(fixture.nativeElement.textContent).toContain('2');
    expect(fixture.nativeElement.textContent).toContain('2 schemas');

    const rows = queryAll(fixture, 'mj-row.dew-row');
    expect(rows).toHaveLength(2);
    expect(queryAll(fixture, 'mj-card.dew-list')).toHaveLength(1);
    expect(queryAll(fixture, 'mj-badge').length).toBeGreaterThanOrEqual(2);
    expect(fixture.nativeElement.textContent).toContain('Customer Orders');

    const comp = fixture.componentInstance;
    comp.OnOpenEntity(comp.Entities[1]);
    expect(navSpy.SwitchToApp).toHaveBeenCalledWith('Data Explorer', undefined, { entity: 'Orders' });
  });
});
