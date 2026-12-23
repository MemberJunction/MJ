// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, type EntityFieldInfo, type EntityRelationshipInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { GridViewConfigSpec } from '@memberjunction/display-core';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import {
  GridViewPropSheetComponent,
  MASTER_DETAIL_DISCOVERY_SETTING_KEY,
} from './grid-view-prop-sheet.component';

function makeEntityWithHierarchyAndRelations(): EntityInfo {
  const fields: Partial<EntityFieldInfo>[] = [
    { Name: 'ID', DisplayName: 'ID', DisplayNameOrName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
    { Name: 'Name', DisplayName: 'Name', DisplayNameOrName: 'Name', Type: 'nvarchar' },
    {
      Name: 'ParentID',
      DisplayName: 'Parent Category',
      DisplayNameOrName: 'Parent Category',
      Type: 'uniqueidentifier',
      RelatedEntity: 'MJ: Query Categories',
    },
  ];
  const relatedEntities: Partial<EntityRelationshipInfo>[] = [
    {
      RelatedEntity: 'MJ: Queries',
      DisplayName: 'Queries',
      RelatedEntityJoinField: 'CategoryID',
    },
    {
      RelatedEntity: 'MJ: Query Permissions',
      DisplayName: 'Query Permissions',
      RelatedEntityJoinField: 'CategoryID',
    },
  ];
  return {
    ID: 'ent-1',
    Name: 'MJ: Query Categories',
    DisplayName: 'Query Categories',
    DisplayNameOrName: 'Query Categories',
    Fields: fields as EntityFieldInfo[],
    PrimaryKeys: [fields[0] as EntityFieldInfo],
    FirstPrimaryKey: fields[0] as EntityFieldInfo,
    RelatedEntities: relatedEntities as EntityRelationshipInfo[],
  } as EntityInfo;
}

describe('GridViewPropSheetComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows first-time discovery spotlight via UserInfoEngine and persists dismissal without localStorage', () => {
    const getSetting = vi.fn().mockReturnValue(undefined);
    const setSetting = vi.fn().mockResolvedValue(true);
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = getSetting;
    mockEngine.SetSetting = setSetting;
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);

    const fixture = renderComponentFixture(GridViewPropSheetComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: makeEntityWithHierarchyAndRelations(),
        Config: {},
        CanEdit: true,
      },
    });

    expect(getSetting).toHaveBeenCalledWith(MASTER_DETAIL_DISCOVERY_SETTING_KEY);
    expect(query(fixture, '[data-testid="master-detail-discovery-banner"]')).not.toBeNull();

    const dismissBtn = query(fixture, '[data-testid="master-detail-discovery-dismiss"]') as HTMLButtonElement;
    dismissBtn.click();
    fixture.detectChanges();

    expect(setSetting).toHaveBeenCalledWith(MASTER_DETAIL_DISCOVERY_SETTING_KEY, 'true');
    expect(query(fixture, '[data-testid="master-detail-discovery-banner"]')).toBeNull();
  });

  it('supports 1-click self-hierarchy preset, related-entity picker with nested expansion, layout, maxDepth, and column filters toggle', () => {
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = vi.fn().mockReturnValue('true');
    mockEngine.SetSetting = vi.fn().mockResolvedValue(true);
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);

    const emitted: GridViewConfigSpec[] = [];
    const fixture = renderComponentFixture(GridViewPropSheetComponent, {
      imports: [EntityViewerModule],
      inputs: {
        Entity: makeEntityWithHierarchyAndRelations(),
        Config: {},
        CanEdit: true,
      },
    });
    const comp = fixture.componentInstance;
    comp.ConfigChange.subscribe((cfg) => emitted.push(cfg));

    // Self-hierarchy 1-click chip detected from ParentID
    const selfBtn = query(fixture, '[data-testid="preset-self-hierarchy-ParentID"]') as HTMLButtonElement;
    expect(selfBtn).not.toBeNull();
    selfBtn.click();
    fixture.detectChanges();

    expect(emitted.at(-1)?.masterDetail?.enabled).toBe(true);
    expect(emitted.at(-1)?.masterDetail?.panels?.[0]).toMatchObject({
      type: 'self-hierarchy',
      parentKeyField: 'ParentID',
    });

    // Open Related Entity picker and add a nested-expansion related view
    const openPickerBtn = query(fixture, '[data-testid="preset-open-related-picker"]') as HTMLButtonElement;
    openPickerBtn.click();
    fixture.detectChanges();

    comp.RelatedDraftViewType = 'Cards';
    comp.RelatedDraftTitle = 'Category Queries';
    comp.RelatedDraftAllowNested = true;
    const confirmBtn = query(fixture, '[data-testid="related-add-confirm-btn"]') as HTMLButtonElement;
    expect(confirmBtn).not.toBeNull();
    confirmBtn.click();
    fixture.detectChanges();

    const panels = emitted.at(-1)?.masterDetail?.panels ?? [];
    expect(panels).toHaveLength(2);
    expect(panels[1]).toMatchObject({
      type: 'related-view',
      title: 'Category Queries',
      relatedEntityName: 'MJ: Queries',
      foreignKeyField: 'CategoryID',
      viewType: 'Cards',
      masterDetail: { enabled: true },
    });

    // Switch layout to Tabbed and adjust MaxDepth
    comp.SetLayout('tabbed');
    comp.OnMaxDepthChange(7);
    expect(emitted.at(-1)?.masterDetail?.layout).toBe('tabbed');
    expect(emitted.at(-1)?.masterDetail?.maxDepth).toBe(7);

    // Column filters default false and toggle cleanly
    expect(comp.ShowColumnFilters).toBe(false);
    comp.OnToggleShowColumnFilters(true);
    expect(emitted.at(-1)?.showColumnFilters).toBe(true);
  });
});
