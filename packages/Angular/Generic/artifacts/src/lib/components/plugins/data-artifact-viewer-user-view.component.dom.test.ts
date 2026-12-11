import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, type BaseEntity, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MJArtifactVersionEntity, MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { renderComponentFixture, createFakeProvider, query, click, capture } from '@memberjunction/ng-test-utils';
import { ArtifactsModule } from '../../artifacts.module';
import { DataArtifactViewerComponent } from './data-artifact-viewer.component';
import type { NavigationRequest } from '../base-artifact-viewer.component';

function makeAgentsEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E1111111-1111-4111-8111-111111111111',
    Name: 'MJ: AI Agents',
    DisplayName: 'AI Agents',
    BaseTable: 'AIAgent',
    BaseView: 'vwAIAgents',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
      { ID: 'F2', Name: 'Name', Type: 'nvarchar', IsNameField: true, DefaultInView: true, Sequence: 2 },
      { ID: 'F3', Name: 'Status', Type: 'nvarchar', DefaultInView: true, Sequence: 3 },
    ],
  });
}

describe('DataArtifactViewerComponent — Inline User View mode (C11)', () => {
  it('renders a live MJ: User View inline via <mj-entity-viewer> and emits Open in Data Explorer navigation', async () => {
    const viewId = '99999999-1111-4111-8111-111111111111';
    const entity = makeAgentsEntity();

    const fakeView = {
      ID: viewId,
      Name: 'Active AI Agents',
      EntityID: entity.ID,
      Entity: entity.Name,
      Load: vi.fn().mockResolvedValue(true),
    } as unknown as MJUserViewEntityExtended;

    const fakeProvider = createFakeProvider({ entities: [entity] }) as IMetadataProvider & {
      CurrentUser: UserInfo;
      GetEntityObject: <T extends BaseEntity>(name: string) => Promise<T>;
    };
    fakeProvider.CurrentUser = { ID: 'u1', Name: 'Tester', Email: 't@example.com' } as UserInfo;
    fakeProvider.GetEntityObject = vi.fn().mockResolvedValue(fakeView) as unknown as typeof fakeProvider.GetEntityObject;

    const artifactVersion = {
      ID: 'av-1',
      ArtifactID: 'art-1',
      VersionNumber: 1,
      Content: JSON.stringify({
        source: 'view',
        title: 'Active AI Agents',
        userViewId: viewId,
        userViewEntityName: 'MJ: AI Agents',
      }),
    } as unknown as MJArtifactVersionEntity;

    const fixture = renderComponentFixture(DataArtifactViewerComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: fakeProvider,
        artifactVersion,
      },
    });
    const comp = fixture.componentInstance;
    const navEvents = capture<NavigationRequest>(comp.navigationRequest);

    await comp.ngOnInit();
    fixture.detectChanges();

    expect(comp.IsUserViewArtifact).toBe(true);
    expect(comp.hasDisplayContent).toBe(true);
    expect(comp.InlineViewEntity?.ID).toBe(viewId);
    expect(comp.InlineViewEntityInfo?.Name).toBe('MJ: AI Agents');
    expect(query(fixture, '[data-user-view-artifact-toolbar]')).not.toBeNull();
    expect(query(fixture, '[data-user-view-artifact-body] mj-entity-viewer')).not.toBeNull();

    click(fixture, '[data-open-in-data-explorer]');
    expect(navEvents).toEqual([
      {
        appName: 'Data Explorer',
        navItemName: 'Data',
        queryParams: {
          entity: 'MJ: AI Agents',
          viewId,
        },
      },
    ]);
  });

  it('binds userViewExtraFilter via additive [ExtraFilter] so legacy SQL saved views keep view.WhereClause (P2-3 / F3)', async () => {
    const viewId = '88888888-1111-4111-8111-111111111111';
    const entity = makeAgentsEntity();

    const legacyView = {
      ID: viewId,
      Name: 'Legacy SQL Active Agents',
      EntityID: entity.ID,
      Entity: entity.Name,
      WhereClause: "Status = 'Active'",
      FilterState: null,
      FilterStateObject: null,
      CustomWhereClause: false,
      SmartFilterEnabled: false,
      PropertiesObject: null,
      Load: vi.fn().mockResolvedValue(true),
    } as unknown as MJUserViewEntityExtended;

    const fakeProvider = createFakeProvider({ entities: [entity] }) as IMetadataProvider & {
      CurrentUser: UserInfo;
      GetEntityObject: <T extends BaseEntity>(name: string) => Promise<T>;
    };
    fakeProvider.CurrentUser = { ID: 'u1', Name: 'Tester', Email: 't@example.com' } as UserInfo;
    fakeProvider.GetEntityObject = vi.fn().mockResolvedValue(legacyView) as unknown as typeof fakeProvider.GetEntityObject;

    const artifactVersion = {
      ID: 'av-2',
      ArtifactID: 'art-2',
      VersionNumber: 1,
      Content: JSON.stringify({
        source: 'view',
        title: 'Active AI Agents (Filtered)',
        userViewId: viewId,
        userViewEntityName: 'MJ: AI Agents',
        userViewExtraFilter: "Name LIKE 'A%'",
      }),
    } as unknown as MJArtifactVersionEntity;

    const fixture = renderComponentFixture(DataArtifactViewerComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: fakeProvider,
        artifactVersion,
      },
    });
    const comp = fixture.componentInstance;

    await comp.ngOnInit();
    fixture.detectChanges();

    expect(comp.InlineViewExtraFilter).toBe("Name LIKE 'A%'");
    const viewerDebug = fixture.debugElement.query((el) => el.name === 'mj-entity-viewer');
    expect(viewerDebug).not.toBeNull();
    const viewerInstance = viewerDebug.componentInstance as {
      ExtraFilter?: string;
      OverrideWhereClause?: string;
      BuildViewTargetParams: (e: EntityInfo) => { ExtraFilter?: string };
    };
    expect(viewerInstance.ExtraFilter).toBe("Name LIKE 'A%'");
    expect(viewerInstance.OverrideWhereClause).toBeUndefined();
    const planned = viewerInstance.BuildViewTargetParams(entity);
    expect(planned.ExtraFilter).toBe("(Status = 'Active') AND (Name LIKE 'A%')");
  });

  it('deduplicates toolbar controls in inline artifact mode and extracts totalRowCount from DataLoadedEvent', async () => {
    const viewId = '77777777-1111-4111-8111-111111111111';
    const entity = makeAgentsEntity();

    const fakeView = {
      ID: viewId,
      Name: 'Active AI Agents',
      EntityID: entity.ID,
      Entity: entity.Name,
      Load: vi.fn().mockResolvedValue(true),
    } as unknown as MJUserViewEntityExtended;

    const fakeProvider = createFakeProvider({ entities: [entity] }) as IMetadataProvider & {
      CurrentUser: UserInfo;
      GetEntityObject: <T extends BaseEntity>(name: string) => Promise<T>;
    };
    fakeProvider.CurrentUser = { ID: 'u1', Name: 'Tester', Email: 't@example.com' } as UserInfo;
    fakeProvider.GetEntityObject = vi.fn().mockResolvedValue(fakeView) as unknown as typeof fakeProvider.GetEntityObject;

    const artifactVersion = {
      ID: 'av-3',
      ArtifactID: 'art-3',
      VersionNumber: 1,
      Content: JSON.stringify({
        source: 'view',
        title: 'Active AI Agents',
        userViewId: viewId,
        userViewEntityName: 'MJ: AI Agents',
      }),
    } as unknown as MJArtifactVersionEntity;

    const fixture = renderComponentFixture(DataArtifactViewerComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: fakeProvider,
        artifactVersion,
      },
    });
    const comp = fixture.componentInstance;

    await comp.ngOnInit();
    fixture.detectChanges();

    const viewerDebug = fixture.debugElement.query((el) => el.name === 'mj-entity-viewer');
    expect(viewerDebug).not.toBeNull();
    const viewerInstance = viewerDebug.componentInstance as {
      ShowRecycleBin: boolean;
      Config: {
        showFilter?: boolean;
        showViewModeToggle?: boolean;
        showRecordCount?: boolean;
        gridShowToolbar?: boolean;
        gridShowRecycleBin?: boolean;
        gridShowNewButton?: boolean;
        gridShowRefreshButton?: boolean;
      };
    };

    expect(viewerInstance.ShowRecycleBin).toBe(false);
    expect(viewerInstance.Config.showFilter).toBe(true);
    expect(viewerInstance.Config.showViewModeToggle).toBe(true);
    expect(viewerInstance.Config.showRecordCount).toBe(false);
    expect(viewerInstance.Config.gridShowToolbar).toBe(false);
    expect(viewerInstance.Config.gridShowRecycleBin).toBe(false);
    expect(viewerInstance.Config.gridShowNewButton).toBe(false);
    expect(viewerInstance.Config.gridShowRefreshButton).toBe(false);

    // DataLoadedEvent reports totalRowCount (e.g. 250 total vs 100 loaded on page 1)
    comp.OnInlineViewDataLoaded({ totalRowCount: 250, loadedRowCount: 100, loadTime: 12, records: [] });
    fixture.detectChanges();
    expect(comp.InlineViewRowCount).toBe(250);
    expect(query(fixture, '.data-toolbar--user-view .row-count')?.textContent?.trim()).toBe('250 rows');
  });
});
