import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reflectComponentType, Type } from '@angular/core';
import { By } from '@angular/platform-browser';
import { ComponentFixture } from '@angular/core/testing';
import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { Capture, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { EntityDataGridComponent } from '../../entity-data-grid/entity-data-grid.component';
import { ForeignKeyClickEvent } from '../../entity-data-grid/models/grid-types';
import { ViewRelatedRecordNavigation } from '../view-type.contracts';
import { ChartViewRendererComponent } from './chart-view-renderer.component';
import { DrilldownTabsPaneComponent } from './drilldown-tabs-pane.component';
import { GridViewRendererComponent } from './grid-view-renderer.component';
import { MapViewRendererComponent } from './map-view-renderer.component';
import { TagCloudViewRendererComponent } from './tag-cloud-view-renderer.component';
import { HydratedDrilldownTab } from './drilldown-tabs.helper';
import { PivotViewRendererComponent } from './pivot-view-renderer.component';

/**
 * Regression coverage for drill-down foreign-key navigation: clicking an FK link (e.g. a Person or
 * Organization) in a chart/pivot/map/tag-cloud drill-down grid must bubble up as
 * `OpenRelatedRecordRequested` so EntityViewer → ViewPart / ViewWorkspace can open the record.
 * Previously `<mj-drilldown-tabs-pane>` never bound the grid's `(ForeignKeyClick)`, so the click
 * was silently dropped.
 */

const PERSONS_ENTITY_ID = 'E0000201-0000-0000-0000-000000000201';
const PERSON_RECORD_ID = 'A1B2C3D4-0000-0000-0000-00000000F00D';

function buildMembersEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E0000200-0000-0000-0000-000000000200',
    Name: 'Members',
    Status: 'Active',
    BaseTable: 'Member',
    BaseView: 'vwMembers',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Segment', Type: 'nvarchar', Length: 50, AllowsNull: false, DefaultInView: true, Sequence: 1 },
      {
        ID: 'F3',
        Name: 'PersonID',
        Type: 'uniqueidentifier',
        AllowsNull: true,
        DefaultInView: true,
        Sequence: 2,
        RelatedEntityID: PERSONS_ENTITY_ID,
      },
      { ID: 'F4', Name: 'Dues', Type: 'decimal', AllowsNull: false, DefaultInView: true, Sequence: 3 },
    ],
  });
}

function buildPersonsEntity(): EntityInfo {
  return new EntityInfo({
    ID: PERSONS_ENTITY_ID,
    Name: 'Persons',
    Status: 'Active',
    BaseTable: 'Person',
    BaseView: 'vwPersons',
    Fields: [{ ID: 'P1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }],
  });
}

const MEMBER_RECORDS = [
  { ID: 'm1', Segment: 'Gold', PersonID: PERSON_RECORD_ID, Dues: 500 },
  { ID: 'm2', Segment: 'Gold', PersonID: null, Dues: 300 },
  { ID: 'm3', Segment: 'Silver', PersonID: null, Dues: 100 },
];

function fkClick(overrides: Partial<ForeignKeyClickEvent> = {}): ForeignKeyClickEvent {
  return {
    relatedEntityId: PERSONS_ENTITY_ID,
    recordId: PERSON_RECORD_ID,
    fieldName: 'PersonID',
    relatedEntityName: 'Persons',
    ...overrides,
  };
}

function findDrilldownGrid<T>(fixture: ComponentFixture<T>): EntityDataGridComponent {
  const gridDe = fixture.debugElement.query(By.directive(EntityDataGridComponent));
  expect(gridDe).not.toBeNull();
  return gridDe.componentInstance as EntityDataGridComponent;
}

function renderPane(entity: EntityInfo): ComponentFixture<DrilldownTabsPaneComponent> {
  const tab: HydratedDrilldownTab = {
    Tab: { id: 'segment=gold', label: 'Segment: Gold', filterPredicates: [{ Field: 'Segment', Value: 'Gold' }] },
    Records: MEMBER_RECORDS.slice(0, 2),
  };
  return RenderComponentFixture(DrilldownTabsPaneComponent, {
    imports: [EntityViewerModule],
    setup: (_instance, ref) => {
      ref.setInput('Entity', entity);
      ref.setInput('Tabs', [tab]);
      ref.setInput('ActiveTabId', tab.Tab.id);
      ref.setInput('GridParams', { EntityName: entity.Name });
    },
  });
}

describe('Drill-down foreign-key navigation (DOM)', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = (k: string) => store.get(k);
    mockEngine.SetSettingDebounced = (k: string, v: string) => {
      store.set(k, v);
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);
  });

  describe('DrilldownTabsPaneComponent', () => {
    it('forwards the inner grid (ForeignKeyClick) as OpenRelatedRecordRequested using relatedEntityName', () => {
      const fixture = renderPane(buildMembersEntity());
      const navs = Capture(fixture.componentInstance.OpenRelatedRecordRequested);

      findDrilldownGrid(fixture).ForeignKeyClick.emit(fkClick());

      expect(navs).toEqual<ViewRelatedRecordNavigation[]>([{ entityName: 'Persons', recordKey: PERSON_RECORD_ID }]);
    });

    it('falls back to resolving the entity name from relatedEntityId via the provider (case-insensitive UUID)', () => {
      const fixture = renderPane(buildMembersEntity());
      const pane = fixture.componentInstance;
      const provider = { Entities: [buildMembersEntity(), buildPersonsEntity()] } as IMetadataProvider;
      vi.spyOn(pane, 'ProviderToUse', 'get').mockReturnValue(provider);
      const navs = Capture(pane.OpenRelatedRecordRequested);

      findDrilldownGrid(fixture).ForeignKeyClick.emit(
        fkClick({ relatedEntityName: undefined, relatedEntityId: PERSONS_ENTITY_ID.toLowerCase() })
      );

      expect(navs).toEqual<ViewRelatedRecordNavigation[]>([{ entityName: 'Persons', recordKey: PERSON_RECORD_ID }]);
    });

    it('emits nothing when the related entity cannot be resolved', () => {
      const fixture = renderPane(buildMembersEntity());
      const pane = fixture.componentInstance;
      vi.spyOn(pane, 'ProviderToUse', 'get').mockReturnValue({ Entities: [buildMembersEntity()] } as IMetadataProvider);
      const navs = Capture(pane.OpenRelatedRecordRequested);

      pane.OnForeignKeyClick(fkClick({ relatedEntityName: undefined, relatedEntityId: 'FFFFFFFF-0000-0000-0000-000000000000' }));

      expect(navs).toHaveLength(0);
    });
  });

  describe('ChartViewRendererComponent', () => {
    it('bubbles a drill-down grid FK click out as OpenRelatedRecordRequested', () => {
      const entity = buildMembersEntity();
      const fixture = RenderComponentFixture(ChartViewRendererComponent, {
        imports: [EntityViewerModule],
        setup: (_instance, ref) => {
          ref.setInput('entity', entity);
          ref.setInput('records', MEMBER_RECORDS);
          ref.setInput('config', { chartType: 'pie', categoryField: 'Segment', op: 'count' });
        },
      });
      const navs = Capture(fixture.componentInstance.OpenRelatedRecordRequested);

      fixture.componentInstance.OnCategoryPointClick({
        CategoryIndex: 0,
        SeriesIndex: 0,
        Category: 'Gold',
        SeriesName: 'Count',
        Value: 2,
        Percent: null,
      });
      fixture.detectChanges();

      findDrilldownGrid(fixture).ForeignKeyClick.emit(fkClick());

      expect(navs).toEqual<ViewRelatedRecordNavigation[]>([{ entityName: 'Persons', recordKey: PERSON_RECORD_ID }]);
    });
  });

  describe('PivotViewRendererComponent', () => {
    it('bubbles a drill-down grid FK click out as OpenRelatedRecordRequested', () => {
      const entity = buildMembersEntity();
      const fixture = RenderComponentFixture(PivotViewRendererComponent, {
        imports: [EntityViewerModule],
        setup: (_instance, ref) => {
          ref.setInput('entity', entity);
          ref.setInput('records', MEMBER_RECORDS);
          ref.setInput('config', {
            rowFields: ['Segment'],
            columnFields: [],
            values: [{ field: 'Dues', op: 'sum', label: 'Sum(Dues)' }],
          });
        },
      });
      const navs = Capture(fixture.componentInstance.OpenRelatedRecordRequested);

      const cell = fixture.nativeElement.querySelector('.pivot-data-cell') as HTMLElement | null;
      expect(cell).not.toBeNull();
      cell!.click();
      fixture.detectChanges();

      findDrilldownGrid(fixture).ForeignKeyClick.emit(fkClick());

      expect(navs).toEqual<ViewRelatedRecordNavigation[]>([{ entityName: 'Persons', recordKey: PERSON_RECORD_ID }]);
    });
  });

  describe('PascalCase output naming', () => {
    const drilldownRenderers: ReadonlyArray<[string, Type<object>]> = [
      ['ChartViewRendererComponent', ChartViewRendererComponent],
      ['PivotViewRendererComponent', PivotViewRendererComponent],
      ['MapViewRendererComponent', MapViewRendererComponent],
      ['TagCloudViewRendererComponent', TagCloudViewRendererComponent],
    ];
    it.each(drilldownRenderers)('%s declares only the PascalCase OpenRelatedRecordRequested output', (_name, type) => {
      const outputs = reflectComponentType(type)?.outputs.map(o => o.templateName) ?? [];
      expect(outputs).toContain('OpenRelatedRecordRequested');
      expect(outputs).not.toContain('openRelatedRecordRequested');
    });

    it('GridViewRendererComponent keeps the deprecated camelCase output as an alias of the same emitter', () => {
      const outputs = reflectComponentType(GridViewRendererComponent)?.outputs.map(o => o.templateName) ?? [];
      expect(outputs).toEqual(expect.arrayContaining(['OpenRelatedRecordRequested', 'openRelatedRecordRequested']));
      const fixture = RenderComponentFixture(GridViewRendererComponent, {
        imports: [EntityViewerModule],
        setup: (_instance, ref) => {
          ref.setInput('entity', buildMembersEntity());
          ref.setInput('records', MEMBER_RECORDS);
        },
      });
      const grid = fixture.componentInstance;
      expect(grid.openRelatedRecordRequested).toBe(grid.OpenRelatedRecordRequested);
      const navs = Capture(grid.OpenRelatedRecordRequested);
      grid.OnForeignKeyClick(fkClick());
      expect(navs).toEqual<ViewRelatedRecordNavigation[]>([{ entityName: 'Persons', recordKey: PERSON_RECORD_ID }]);
    });
  });
});
