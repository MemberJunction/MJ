import { Component, EventEmitter, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EntityInfo,
  type CompositeKey,
  type IMetadataProvider,
  type IRunViewProvider,
  type RunViewParams,
  type RunViewResult,
  UserInfo,
} from '@memberjunction/core';
import {
  ArtifactPermissionEngine,
  DocumentLiveBlockEngine,
  MJArtifactVersionEntity,
  MJUserViewEntityExtended,
  type FrozenBlockSnapshot,
} from '@memberjunction/core-entities';
import { CompareSnapshotRows } from '@memberjunction/artifacts-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import type {
  BuiltInViewTypeName,
  EmbedContractSpec,
  EmbedDisplayMode,
} from '@memberjunction/viewing-core';
import {
  ArtifactEmbedFrameComponent,
  type EmbedOpenInTabEvent,
} from './artifact-embed-frame.component';
import {
  UniversalEmbedPickerComponent,
  type UniversalEmbedCatalogItem,
  type UniversalEmbedSelectionEvent,
} from '../universal-embed-picker/universal-embed-picker.component';
import {
  MJ_EMBEDDED_ARTIFACT_ANCESTORS,
  MJ_MAX_EMBED_DEPTH,
} from '../artifact-type-plugin-viewer.component';
import { DocumentCollaborationService } from '../../services/document-collaboration.service';
import { MarkdownArtifactViewerComponent } from '../plugins/markdown-artifact-viewer.component';
import { SpreadsheetArtifactViewerComponent } from '../plugins/spreadsheet-artifact-viewer.component';
import { SlideDeckArtifactViewerComponent } from '../plugins/slide-deck-artifact-viewer.component';
import { SlideDeckEngine, SpreadsheetEngine } from '@memberjunction/core-entities';

@Component({
  standalone: true,
  selector: 'mj-entity-viewer',
  template: `<div data-testid="stub-entity-viewer" [attr.data-entity]="Entity?.Name" [attr.data-view-type-id]="ViewTypeID"></div>`,
})
class StubEntityViewerComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() Entity: EntityInfo | null = null;
  @Input() ViewEntity: MJUserViewEntityExtended | null = null;
  @Input() ViewTypeID: string | null = null;
  @Input() ViewTypeConfigs: ArtifactEmbedFrameComponent['EmbeddedViewTypeConfigs'] = null;
  @Input() ExtraFilter?: string;
  @Input() AutoSaveView = false;
  @Input() ShowRecycleBin = false;
  @Input() Config: Record<string, unknown> = {};
  @Output() DataLoadStarted = new EventEmitter<void>();
  @Output() DataLoadError = new EventEmitter<Error>();
  @Output() DataLoaded = new EventEmitter<{ loadedRowCount: number }>();
  @Output() RecordOpened = new EventEmitter<unknown>();
}

@Component({
  standalone: true,
  selector: 'mj-artifact-type-plugin-viewer',
  template: `<div data-testid="stub-artifact-plugin" [attr.data-type]="ArtifactTypeName" [attr.data-version]="artifactVersion?.ID"></div>`,
})
class StubArtifactPluginViewerComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() artifactVersion: MJArtifactVersionEntity | null = null;
  @Input() ArtifactTypeName = '';
  @Input() DriverClass?: string;
  @Input() AncestorArtifactIDs?: ReadonlySet<string>;
  @Input() readonly = true;
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
  @Output() navigationRequest = new EventEmitter<unknown>();
  @Output() ContentCommitted = new EventEmitter<string>();
}

@Component({
  standalone: true,
  selector: 'mj-query-viewer',
  template: `<div data-testid="stub-query-viewer" [attr.data-query-id]="QueryId" [attr.data-mapped-params]="SerializedParams"></div>`,
})
class StubQueryViewerComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() QueryId: string | null = null;
  @Input() MappedParameters: Record<string, unknown> | null = null;
  @Input() AutoRun = true;
  @Input() ShowToolbar = true;
  @Input() PersistState = false;
  @Input() PersistParameters = false;
  @Output() QueryStart = new EventEmitter<void>();
  @Output() QueryError = new EventEmitter<Error>();
  @Output() QueryComplete = new EventEmitter<{ Results: Array<{ Name: string }> }>();
  @Output() EntityLinkClick = new EventEmitter<unknown>();

  public get SerializedParams(): string {
    return this.MappedParameters ? JSON.stringify(this.MappedParameters) : '';
  }
}

@Component({
  standalone: true,
  selector: 'mj-react-component',
  template: `<div data-testid="stub-react-component" [attr.data-component-name]="component?.name || ''" [attr.data-has-provider]="Provider ? 'true' : 'false'" [attr.data-component-props]="ComponentProps ? (ComponentProps | json) : ''"></div>`,
  imports: [CommonModule],
})
class StubReactComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() component: { name?: string; code?: string } | null = null;
  @Input() ComponentProps: Record<string, unknown> | null = null;
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; key: CompositeKey }>();
}

afterEach(() => {
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

function createMockUser(): UserInfo {
  const user = new UserInfo();
  user.ID = '11111111-1111-4111-8111-111111111111';
  user.Name = 'Alex Analyst';
  user.Email = 'alex@example.com';
  user.IsActive = true;
  return user;
}

function createMockEntity(name = 'Orders'): EntityInfo {
  const entity = new EntityInfo({
    ID: 'e0000000-0000-4000-8000-000000000001',
    Name: name,
    DisplayName: name,
    SchemaName: 'dbo',
    BaseTable: name,
    Fields: [
      { Name: 'ID', DisplayName: 'ID', IsPrimaryKey: true, DefaultInView: true, Type: 'uniqueidentifier' },
      { Name: 'Name', DisplayName: 'Name', IsNameField: true, DefaultInView: true, Type: 'nvarchar' },
    ],
  });
  entity.GetUserPermisions = () => ({
    ID: 'p-1',
    Entity: entity,
    User: createMockUser(),
    CanRead: true,
    CanCreate: false,
    CanUpdate: false,
    CanDelete: false,
  });
  return entity;
}

function createMockProvider(runViewImpl?: (params: RunViewParams) => Promise<RunViewResult<unknown>>) {
  const user = createMockUser();
  const ordersEntity = createMockEntity('Orders');
  const runViewSpy = vi.fn().mockImplementation(async (params: RunViewParams) => {
    if (runViewImpl) {
      return runViewImpl(params);
    }
    if (params.EntityName === 'MJ: View Types') {
      return {
        Success: true,
        Results: [
          { ID: 'vt-grid', Name: 'Grid' },
          { ID: 'vt-chart', Name: 'Chart' },
          { ID: 'vt-pivot', Name: 'Pivot' },
          { ID: 'vt-kanban', Name: 'Kanban' },
        ],
      };
    }
    if (params.EntityName === 'MJ: User Views') {
      const view = Object.create(MJUserViewEntityExtended.prototype) as MJUserViewEntityExtended;
      Object.defineProperties(view, {
        ID: { value: 'view-orders-chart', enumerable: true },
        Name: { value: 'Orders by Channel', enumerable: true },
        EntityID: { value: ordersEntity.ID, enumerable: true },
        ViewTypeID: { value: 'vt-chart', enumerable: true },
      });
      return { Success: true, Results: [view] };
    }
    return { Success: true, Results: [] };
  });

  const provider = {
    CurrentUser: user,
    Entities: [ordersEntity],
    EntityByName: (n: string) => (n === 'Orders' ? ordersEntity : undefined),
    RunView: runViewSpy,
    RunViews: vi.fn().mockImplementation(async (batch: RunViewParams[]) => {
      const results = [];
      for (const p of batch) {
        results.push(await runViewSpy(p));
      }
      return results;
    }),
  } as unknown as IMetadataProvider & IRunViewProvider;

  return { provider, runViewSpy, ordersEntity };
}

describe('ArtifactEmbedFrameComponent (<mj-artifact-embed-frame>)', () => {
  it('mounts <mj-entity-viewer> for user_view embeds and applies ViewTypeOverride across built-in ViewTypes', async () => {
    const { provider } = createMockProvider();
    const spec: EmbedContractSpec = {
      SourceKind: 'user_view',
      TargetId: 'view-orders-chart',
      DisplayMode: 'live',
      ViewTypeOverride: 'Pivot',
    };

    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: spec,
        Editable: true,
      },
    });

    await vi.waitFor(() => {
      f.detectChanges();
      expect(query(f, '[data-testid="stub-entity-viewer"]')).not.toBeNull();
    });

    const viewerEl = query(f, '[data-testid="stub-entity-viewer"]') as HTMLElement;
    expect(viewerEl.getAttribute('data-entity')).toBe('Orders');
    expect(viewerEl.getAttribute('data-view-type-id')).toBe('vt-pivot');
    expect(query(f, '[data-testid="embed-frame-type-badge"]')?.textContent?.trim()).toBe('Pivot');
    expect(query(f, '[data-testid="embed-frame-status-pill"]')?.textContent?.trim()).toContain('Live');
    const viewer = () => f.debugElement.query(By.directive(StubEntityViewerComponent)).injector.get(StubEntityViewerComponent);
    const stale = viewer();
    const completed = vi.fn();
    f.componentInstance.ViewerCompleted.subscribe(completed);
    f.componentRef.setInput('RefreshTrigger', 2);
    await vi.waitFor(() => {
      f.detectChanges();
      const refreshed = query(f, '[data-testid="stub-entity-viewer"]');
      expect(refreshed).not.toBeNull();
      expect(refreshed).not.toBe(viewerEl);
    });
    stale.DataLoaded.emit({ loadedRowCount: 3 });
    expect(completed).not.toHaveBeenCalled();
    viewer().DataLoaded.emit({ loadedRowCount: 3 });
    expect(completed).toHaveBeenCalledWith(expect.objectContaining({ Generation: 2, RowCount: 3 }));
    stale.DataLoadError.emit(new Error('Superseded'));
    expect(completed).toHaveBeenCalledTimes(1);
    viewer().DataLoadStarted.emit();
    expect(completed).toHaveBeenLastCalledWith({ Generation: 2, Loading: true });
    viewer().DataLoadError.emit(new Error('Page failed'));
    expect(completed).toHaveBeenLastCalledWith({ Generation: 2, ErrorMessage: 'Page failed' });
    viewer().DataLoaded.emit({ loadedRowCount: 0 });
    expect(completed).toHaveBeenLastCalledWith(expect.objectContaining({ Generation: 2, RowCount: 0 }));
  });

  it.each([true, false])('applies compact defaults without mutating saved view configs (explicit options %s)', async explicit => {
    const { provider, ordersEntity } = createMockProvider();
    const saved = {
      Chart: {
        chartType: 'combo', categoryField: 'Month', valueField: 'Revenue',
        ...(explicit ? { showPeakCallouts: false, showReferenceLine: false, legendPosition: 'bottom' } : {}),
      },
      'vt-pivot': { rowFields: ['Region'], ...(explicit ? { hideEmptyRows: false } : {}) },
    };
    const original = JSON.stringify(saved);
    const view = Object.create(MJUserViewEntityExtended.prototype) as MJUserViewEntityExtended;
    Object.defineProperties(view, {
      ID: { value: 'view-orders-chart' }, Name: { value: 'Orders' }, EntityID: { value: ordersEntity.ID },
      ViewTypeID: { value: 'vt-chart' }, DisplayStateObject: { value: { viewTypeConfigs: saved } },
    });
    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [CommonModule, FormsModule, MJButtonDirective, StubEntityViewerComponent,
        StubArtifactPluginViewerComponent, StubQueryViewerComponent],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider, ViewEntity: view, ShowHeader: false, Compact: true,
        Spec: { SourceKind: 'user_view', TargetId: 'view-orders-chart', DisplayMode: 'live' },
      },
    });
    await vi.waitFor(() => {
      f.detectChanges();
      expect(query(f, '[data-testid="stub-entity-viewer"]')).not.toBeNull();
    });
    const viewer = f.debugElement.query(de => de.componentInstance instanceof StubEntityViewerComponent)
      .injector.get(StubEntityViewerComponent);
    const configs = viewer.ViewTypeConfigs;
    expect(configs?.find(entry => entry.viewTypeId === 'vt-chart')?.config).toMatchObject({
      categoryField: 'Month', valueField: 'Revenue', hideSummaryVisually: true,
      legendPosition: explicit ? 'bottom' : 'top', showPeakCallouts: !explicit, showReferenceLine: !explicit,
    });
    f.componentInstance.OnViewTypeOverrideSelect('Pivot');
    f.detectChanges();
    expect(viewer.ViewTypeID).toBe('vt-pivot');
    expect(viewer.ViewTypeConfigs).toBe(configs);
    expect(configs?.find(entry => entry.viewTypeId === 'vt-pivot')?.config).toMatchObject({
      rowFields: ['Region'], hideToolbarTitle: true, hideEmptyRows: !explicit,
    });
    expect(JSON.stringify(saved)).toBe(original);
  });

  it('delegates artifact embeds to <mj-artifact-type-plugin-viewer> respecting VersionId pinning', async () => {
    const pinnedVer = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
    Object.defineProperties(pinnedVer, {
      ID: { value: 'ver-pinned-3', enumerable: true },
      ArtifactID: { value: 'art-scorecard', enumerable: true },
      VersionNumber: { value: 3, enumerable: true },
      Name: { value: 'Executive Scorecard', enumerable: true },
      Content: { value: '{"name":"Scorecard"}', enumerable: true },
    });

    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: 'art-scorecard',
      CanRead: true,
      CanEdit: false,
      CanDelete: false,
      CanShare: false,
      Source: 'Owner',
      Reason: 'Artifact owner',
    });

    const { provider } = createMockProvider(async (params) => {
      if (params.EntityName === 'MJ: Artifacts') {
        return { Success: true, Results: [{ ID: 'art-scorecard', Name: 'Executive Scorecard', Type: 'Component' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
      }
      if (params.EntityName === 'MJ: Artifact Versions') {
        expect(String(params.ExtraFilter)).toContain("ID='ver-pinned-3'");
        return { Success: true, Results: [pinnedVer], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
      }
      return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    });

    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: {
          SourceKind: 'artifact',
          TargetId: 'art-scorecard',
          VersionId: 'ver-pinned-3',
          DisplayMode: 'live',
        },
      },
    });

    await vi.waitFor(() => {
      f.detectChanges();
      expect(query(f, '[data-testid="stub-artifact-plugin"]')).not.toBeNull();
    });

    const pluginEl = query(f, '[data-testid="stub-artifact-plugin"]') as HTMLElement;
    expect(pluginEl.getAttribute('data-version')).toBe('ver-pinned-3');
    expect(query(f, '[data-testid="embed-frame-status-pill"]')?.textContent?.trim()).toContain('Pinned v3');
  });

  it('delegates saved_query embeds to <mj-query-viewer>', async () => {
    const queryUuid = '55555555-5555-4555-8555-555555555555';
    const { provider } = createMockProvider();
    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: {
          SourceKind: 'saved_query',
          TargetId: queryUuid,
          DisplayMode: 'live',
          TitleOverride: 'Revenue by Month',
        },
      },
    });
    await vi.waitFor(() => {
      f.detectChanges();
      expect(query(f, '[data-testid="stub-query-viewer"]')).not.toBeNull();
    });

    const qv = query(f, '[data-testid="stub-query-viewer"]') as HTMLElement | null;
    expect(qv).not.toBeNull();
    expect(qv?.getAttribute('data-query-id')).toBe(queryUuid);
    const viewer = () => f.debugElement.query(By.directive(StubQueryViewerComponent)).injector.get(StubQueryViewerComponent);
    const stale = viewer();
    const completed = vi.fn();
    f.componentInstance.ViewerCompleted.subscribe(completed);
    f.componentRef.setInput('RefreshTrigger', 2);
    await vi.waitFor(() => {
      f.detectChanges();
      const refreshed = query(f, '[data-testid="stub-query-viewer"]');
      expect(refreshed).not.toBeNull();
      expect(refreshed).not.toBe(qv);
    });
    stale.QueryComplete.emit({ Results: [{ Name: 'West' }] });
    expect(completed).not.toHaveBeenCalled();
    viewer().QueryComplete.emit({ Results: [{ Name: 'West' }] });
    expect(completed).toHaveBeenCalledWith(expect.objectContaining({ Generation: 2, RowCount: 1 }));
    stale.QueryStart.emit();
    stale.QueryError.emit(new Error('Superseded'));
    expect(completed).toHaveBeenCalledTimes(1);
    viewer().QueryStart.emit();
    expect(completed).toHaveBeenLastCalledWith({ Generation: 2, Loading: true });

    const child = f.debugElement.query(By.directive(StubQueryViewerComponent));
    child.triggerEventHandler('QueryError', new Error('Refresh failed'));
    f.detectChanges();

    expect(completed).toHaveBeenLastCalledWith(
      expect.objectContaining({
        Generation: 2,
        ErrorMessage: 'Refresh failed',
      }),
    );
    viewer().QueryComplete.emit({ Results: [] });
    expect(completed).toHaveBeenLastCalledWith(expect.objectContaining({ Generation: 2, RowCount: 0 }));
    child.triggerEventHandler('QueryComplete', { Success: false, ErrorMessage: 'No access', Results: [] });
    expect(completed).toHaveBeenLastCalledWith({ Generation: 2, ErrorMessage: 'No access' });
  });

  it('rejects live dashboard parts explicitly without falling back to an artifact', () => {
    const { provider, runViewSpy } = createMockProvider();
    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [CommonModule, FormsModule, MJButtonDirective, StubEntityViewerComponent,
        StubArtifactPluginViewerComponent, StubQueryViewerComponent, StubReactComponent],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: { Provider: provider, Spec: {
        SourceKind: 'dashboard_part', TargetId: 'dash', DashboardID: 'dash', DashboardPartID: 'tile', DisplayMode: 'live',
      } },
    });
    f.detectChanges();
    expect(query(f, '[data-testid="embed-error-state"]')?.textContent).toContain('dashboard parts are unsupported');
    expect(query(f, '[data-testid="embed-frame-type-badge"]')?.textContent).toContain('Dashboard Part');
    expect(runViewSpy).not.toHaveBeenCalled();
    const opened = vi.fn();
    f.componentInstance.OpenInTabRequested.subscribe(opened);
    f.componentInstance.OnOpenInTabClick();
    expect(opened).toHaveBeenCalledWith(expect.objectContaining({ DashboardID: 'dash', DashboardPartID: 'tile' }));
  });

  it('blocks circular embeds via MJ_EMBEDDED_ARTIFACT_ANCESTORS and enforces MJ_MAX_EMBED_DEPTH = 3', () => {
    const { provider, runViewSpy } = createMockProvider();

    // 1. Direct circular reference (art-loop already in ancestor chain)
    const fCycle = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      providers: [{ provide: MJ_EMBEDDED_ARTIFACT_ANCESTORS, useValue: new Set(['art-loop']) }],
      inputs: {
        Provider: provider,
        Spec: { SourceKind: 'artifact', TargetId: 'ART-LOOP', DisplayMode: 'live' },
      },
    });
    fCycle.detectChanges();

    expect(fCycle.componentInstance.CycleBlocked).toBe(true);
    expect(query(fCycle, '[data-testid="embed-cycle-guard"]')?.textContent).toContain('Circular Embed Blocked');
    expect(runViewSpy).not.toHaveBeenCalled();

    TestBed.resetTestingModule();

    // 2. Max depth exceeded (3 ancestors already active)
    const deepAncestors = new Set(['art-1', 'art-2', 'art-3']);
    expect(deepAncestors.size).toBe(MJ_MAX_EMBED_DEPTH);
    const fDepth = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        AncestorArtifactIDs: deepAncestors,
        Spec: { SourceKind: 'artifact', TargetId: 'art-4', DisplayMode: 'live' },
      },
    });
    fDepth.detectChanges();

    expect(fDepth.componentInstance.DepthBlocked).toBe(true);
    expect(query(fDepth, '[data-testid="embed-cycle-guard"]')?.textContent).toContain('Maximum Embed Depth Reached');
    expect(runViewSpy).not.toHaveBeenCalled();
  });

  it('renders zero-network frozen snapshots preserving Chart/Kanban/Pivot visual types and auto-freezes in PresentationMode', () => {
    const { provider, runViewSpy } = createMockProvider();
    const frozenSnap: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-10T15:00:00Z',
      FrozenByUserID: 'u-1',
      FrozenByUserName: 'Alice VP',
      EntityName: 'Orders',
      ViewName: 'Orders by Channel',
      ViewTypeName: 'Chart',
      Columns: [
        { Name: 'Channel', DisplayName: 'Channel', Type: 'string' },
        { Name: 'Revenue', DisplayName: 'Revenue', Type: 'number' },
      ],
      Rows: [
        { Channel: 'Enterprise', Revenue: 1200000 },
        { Channel: 'Specialty', Revenue: 640000 },
      ],
      TotalRowCount: 2,
      SecurityWarningAcknowledged: true,
    };

    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: {
          SourceKind: 'user_view',
          TargetId: 'view-orders-chart',
          DisplayMode: 'live', // PresentationMode MUST override to snapshot!
        },
        FrozenSnapshot: frozenSnap,
        SnapshotVerified: true,
        PresentationMode: true,
      },
    });
    f.detectChanges();

    // Zero network queries fired during Presentation Mode!
    expect(runViewSpy).not.toHaveBeenCalled();
    expect(f.componentInstance.EffectiveDisplayMode).toBe('snapshot');
    expect(query(f, '[data-testid="embed-frame-status-pill"]')?.textContent?.trim()).toContain('Presentation Frozen');
    expect(query(f, '[data-testid="embed-snapshot-chart"]')).not.toBeNull();
    expect(query(f, '[data-testid="embed-snapshot-verified"]')?.textContent).toContain('Verified HMAC');
    f.componentRef.setInput('ShowSnapshotBar', false);
    f.detectChanges();
    expect(query(f, '.mj-embed-frame__snapshot-bar')).toBeNull();
    expect(query(f, '[data-testid="embed-snapshot-chart"]')).not.toBeNull();
  });

  it('emits DisplayModeChanged, ViewTypeOverrideChanged, OpenInTabRequested, and RemoveRequested', () => {
    const { provider } = createMockProvider();
    const modes: EmbedDisplayMode[] = [];
    const overrides: Array<BuiltInViewTypeName | null> = [];
    const opens: EmbedOpenInTabEvent[] = [];
    let removed = 0;

    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: { SourceKind: 'user_view', TargetId: 'v-1', DisplayMode: 'card' },
        Editable: true,
      },
    });
    f.componentInstance.DisplayModeChanged.subscribe((m) => modes.push(m));
    f.componentInstance.ViewTypeOverrideChanged.subscribe((v) => overrides.push(v));
    f.componentInstance.OpenInTabRequested.subscribe((o) => opens.push(o));
    f.componentInstance.RemoveRequested.subscribe(() => removed++);
    f.detectChanges();

    expect(query(f, '[data-testid="embed-card-view"]')).not.toBeNull();
    (query(f, '[data-testid="embed-mode-snapshot"]') as HTMLButtonElement).click();
    f.componentInstance.OnViewTypeOverrideSelect('Kanban');
    (query(f, '[data-testid="embed-open-tab-btn"]') as HTMLButtonElement).click();
    (query(f, '[data-testid="embed-remove-btn"]') as HTMLButtonElement).click();

    expect(modes).toEqual(['snapshot']);
    expect(overrides).toEqual(['Kanban']);
    expect(opens).toHaveLength(1);
    expect(opens[0].TargetId).toBe('v-1');
    expect(removed).toBe(1);
  });

  it('P0 #2: suppresses FrozenByUserName attribution whenever SnapshotVerified !== true and shows attribution only when verified', () => {
    const { provider } = createMockProvider();
    const snap: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00Z',
      FrozenByUserID: 'u-spoof',
      FrozenByUserName: 'Spoofed CFO',
      EntityName: 'Orders',
      ViewTypeName: 'Grid',
      Columns: [{ Name: 'Name', DisplayName: 'Name', Type: 'string' }],
      Rows: [{ Name: 'Alpha' }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
    };

    const fUnverified = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: { SourceKind: 'user_view', TargetId: 'view-1', DisplayMode: 'snapshot' },
        FrozenSnapshot: snap,
        SnapshotVerified: false,
      },
    });
    fUnverified.detectChanges();
    const unverifiedEl = fUnverified.nativeElement as HTMLElement;
    expect(unverifiedEl.textContent).not.toContain('Spoofed CFO');
    expect(query(fUnverified, '[data-testid="embed-snapshot-verified"]')).toBeNull();
    expect(query(fUnverified, '[data-testid="embed-snapshot-unverified"]')?.textContent).toContain('Signature invalid');

    fUnverified.componentInstance.SnapshotVerified = true;
    fUnverified.detectChanges();
    expect(query(fUnverified, '[data-testid="embed-snapshot-verified"]')?.textContent).toContain('Verified HMAC');
    expect(query(fUnverified, '[data-testid="embed-snapshot-attribution"]')?.textContent).toContain('Spoofed CFO');
  });

  it('P0 #1: ArtifactEmbedFrame projects frozen rows via viewer FLS and fails closed when entity metadata is unresolved', () => {
    const { provider, ordersEntity } = createMockProvider();
    // The entity's own field security is off: InternalMargin is a declared column whose source is closed.
    Object.defineProperty(ordersEntity, 'FieldLevelSecurityApplies', { value: false, configurable: true });
    Object.defineProperty(ordersEntity, 'EffectiveReadFieldSecurityApplies', { value: true, configurable: true });
    ordersEntity.GetDeniedReadFields = () => new Set<string>();
    ordersEntity.GetEffectiveDeniedReadFields = () => new Set(['internalmargin']);

    const snap: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00Z',
      FrozenByUserID: 'u-admin',
      FrozenByUserName: 'Admin Alice',
      EntityName: 'Orders',
      ViewTypeName: 'Grid',
      Columns: [
        { Name: 'Name', DisplayName: 'Name', Type: 'string' },
        { Name: 'InternalMargin', DisplayName: 'Internal Margin', Type: 'number' },
      ],
      Rows: [{ Name: 'Deal 1', InternalMargin: 0.42 }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
    };

    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: { SourceKind: 'user_view', TargetId: 'view-1', DisplayMode: 'snapshot' },
        FrozenSnapshot: snap,
        SnapshotVerified: true,
      },
    });
    f.detectChanges();

    const tableText = query(f, '[data-testid="embed-snapshot-table"]')?.textContent ?? '';
    expect(tableText).toContain('Deal 1');
    expect(tableText).not.toContain('Internal Margin');
    expect(tableText).not.toContain('0.42');

    // A column that closes later drops the cached projection.
    ordersEntity.GetEffectiveDeniedReadFields = () => new Set(['internalmargin', 'name']);
    expect(f.componentInstance.EffectiveFrozenSnapshot?.Columns ?? []).toEqual([]);
    ordersEntity.GetEffectiveDeniedReadFields = () => new Set(['internalmargin']);

    // Unresolved entity metadata MUST fail closed
    f.componentInstance.FrozenSnapshot = { ...snap, EntityName: 'BogusEntity' };
    f.detectChanges();
    expect(query(f, '[data-testid="embed-snapshot-table"]')).toBeNull();
    expect(query(f, '[data-testid="embed-snapshot-fls-blocked"]')).not.toBeNull();
  });

  it('P1 #6: eliminates live embed reload storm on repeated Angular change detection and cancels stale in-flight loads when switching to snapshot', async () => {
    let resolveDelayedView: ((val: RunViewResult<unknown>) => void) | null = null;
    let userViewCalls = 0;
    const { provider, ordersEntity } = createMockProvider(async (params) => {
      if (params.EntityName === 'MJ: View Types') {
        return { Success: true, Results: [{ ID: 'vt-chart', Name: 'Chart' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
      }
      if (params.EntityName === 'MJ: User Views') {
        userViewCalls++;
        if (userViewCalls === 1) {
          const view = Object.create(MJUserViewEntityExtended.prototype) as MJUserViewEntityExtended;
          Object.defineProperties(view, {
            ID: { value: 'view-orders-chart', enumerable: true },
            Name: { value: 'Orders by Channel', enumerable: true },
            EntityID: { value: ordersEntity.ID, enumerable: true },
            ViewTypeID: { value: 'vt-chart', enumerable: true },
          });
          return { Success: true, Results: [view], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
        }
        return new Promise<RunViewResult<unknown>>((resolve) => {
          resolveDelayedView = resolve;
        });
      }
      return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    });

    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        AncestorArtifactIDs: new Set(['art-root']),
        Spec: { SourceKind: 'user_view', TargetId: 'view-orders-chart', DisplayMode: 'live' },
      },
    });

    await vi.waitFor(() => {
      f.detectChanges();
      expect(userViewCalls).toBe(1);
    });

    // Repeated CD cycles supplying brand-new Set instances with the same contents MUST trigger ZERO reloads!
    for (let i = 0; i < 5; i++) {
      f.componentInstance.AncestorArtifactIDs = new Set(['ART-ROOT']);
      f.detectChanges();
    }
    expect(userViewCalls).toBe(1);

    // Start a second slow live load, then immediately switch to snapshot mode -> stale in-flight response MUST be ignored!
    f.componentInstance.ResolvedViewEntity = null;
    f.componentInstance.Spec = { SourceKind: 'user_view', TargetId: 'view-second-slow', DisplayMode: 'live' };
    await vi.waitFor(() => expect(userViewCalls).toBe(2));

    f.componentInstance.OnDisplayModeSelect('snapshot');
    f.detectChanges();
    expect(f.componentInstance.IsLoading).toBe(false);

    const lateView = Object.create(MJUserViewEntityExtended.prototype) as MJUserViewEntityExtended;
    Object.defineProperties(lateView, {
      ID: { value: 'view-second-slow', enumerable: true },
      Name: { value: 'Stale Late View', enumerable: true },
      EntityID: { value: ordersEntity.ID, enumerable: true },
      ViewTypeID: { value: 'vt-chart', enumerable: true },
    });
    resolveDelayedView!({ Success: true, Results: [lateView], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' });
    await Promise.resolve();
    await Promise.resolve();

    expect(f.componentInstance.ResolvedViewEntity).toBeNull();
    expect(f.componentInstance.IsLoading).toBe(false);
  });

  function frozenChartFixture() {
    const { provider } = createMockProvider();

    // 1. Frozen Chart honoring signed DisplayState (avg Margin by Region, NOT sum of Sales by Name)
    const chartSnap: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00Z',
      FrozenByUserID: 'u-1',
      FrozenByUserName: 'Alice',
      EntityName: 'Orders',
      ViewTypeID: 'vt-chart',
      ViewTypeName: 'Chart',
      DisplayState: JSON.stringify({
        viewTypeConfigs: [
          {
            viewTypeId: 'vt-chart',
            config: { chartType: 'bar', categoryField: 'Region', valueField: 'Margin', op: 'avg', sortBy: 'value_desc' },
          },
        ],
      }),
      Columns: [
        { Name: 'OrderName', DisplayName: 'Order Name', Type: 'string' },
        { Name: 'Region', DisplayName: 'Region', Type: 'string' },
        { Name: 'Sales', DisplayName: 'Sales', Type: 'number' },
        { Name: 'Margin', DisplayName: 'Margin', Type: 'number' },
      ],
      Rows: [
        { OrderName: 'O1', Region: 'West', Sales: 1000, Margin: 40 },
        { OrderName: 'O2', Region: 'West', Sales: 2000, Margin: 60 },
        { OrderName: 'O3', Region: 'East', Sales: 5000, Margin: 20 },
      ],
      TotalRowCount: 3,
      SecurityWarningAcknowledged: true,
    };

    const f = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: { SourceKind: 'user_view', TargetId: 'v-chart', DisplayMode: 'snapshot' },
        FrozenSnapshot: chartSnap,
        SnapshotVerified: true,
      },
    });
    f.detectChanges();

    return { f, provider, chartSnap };
  }

  it('uses the authenticated legacy Orders binding to compare hidden primary keys', () => {
    const { provider, chartSnap } = frozenChartFixture();
    const engine = DocumentLiveBlockEngine.Instance;
    const legacy = {
      ...chartSnap,
      EntityName: undefined,
      Binding: { SourceTargetID: 'orders' },
      Columns: [{ Name: 'Region', DisplayName: 'Region' }],
      Rows: [{ OrderNo: 'A', Region: 'West' }],
      TotalRowCount: 1,
    };
    vi.spyOn(provider, 'EntityByName').mockReturnValue(new EntityInfo({
      Name: 'Orders',
      Fields: [{ Name: 'OrderNo', IsPrimaryKey: true, Type: 'nvarchar' }],
    }));
    const projected = engine.ProjectFrozenSnapshotForViewer(
      { Kind: 'EntityView', EntityName: 'Orders', FrozenSnapshot: legacy },
      provider.CurrentUser, provider,
    );
    const snapshot = projected.Snapshot!;
    const diff = CompareSnapshotRows(
      snapshot,
      { ...snapshot, Rows: [{ OrderNo: 'B', Region: 'West' }] },
      engine.GetSnapshotPrimaryKeyFields(snapshot, provider),
    );
    expect.soft(diff.Complete && diff.UnchangedRows === 1).toBe(false);
    expect(snapshot.EntityName).toBe('Orders');
    expect(diff).toMatchObject({ Complete: true, AddedRows: 1, RemovedRows: 1 });
    expect(engine.GetSnapshotPrimaryKeyFields(legacy, provider)).toEqual(['OrderNo']);
  });

  it('P1 #7: frozen Chart, Kanban, and Pivot honor signed DisplayState and compute full 7x1=7 Pivot totals BEFORE capping columns', () => {
    const { f, chartSnap } = frozenChartFixture();
    const bars = f.componentInstance.FrozenChartBars;
    expect(bars.map((b) => ({ Label: b.Label, Value: b.Value }))).toEqual([
      { Label: 'West', Value: 50 },
      { Label: 'East', Value: 20 },
    ]);

    f.componentInstance.FrozenSnapshot = {
      ...chartSnap,
      DisplayState: JSON.stringify({
        viewTypeConfigs: [{
          viewTypeId: 'vt-chart',
          config: {
            chartType: 'combo', categoryField: 'Region', valueField: 'Sales', op: 'sum',
            secondaryValueField: 'Margin', secondaryOp: 'avg',
          },
        }],
      }),
    };
    const west = f.componentInstance.FrozenChartBars.find(bar => bar.Label === 'West');
    expect(west?.Value).toBe(3000);
    f.detectChanges();
    expect(query(f, '.mj-chart-combo-dot[data-category="West"]')?.getAttribute('aria-label')).toContain('50');
    expect(query(f, '.mj-chart-reference-line')).not.toBeNull();
    const v = f.componentInstance;
    const combo = v.FrozenSnapshot!;

    v.FrozenSnapshot = {
      ...combo,
      Rows: [combo.Rows[0], { Region: 'East', Margin: 20 }],
      TotalRowCount: 2,
    };
    expect.soft(v.FrozenAnalyticsWarning).toContain('Sales');
    v.FrozenSnapshot = {
      ...combo,
      Rows: [combo.Rows[0], { Region: 'East', Margin: 20, Sales: null }],
      TotalRowCount: 2,
    };
    expect(v.FrozenAnalyticsWarning).toBeNull();

    v.FrozenSnapshot = {
      ...combo,
      ViewTypeID: 'vt-grid',
      ViewTypeName: 'Grid',
      ViewTypeOverride: 'Chart',
      DisplayState: JSON.stringify({
        viewTypeConfigs: [
          { viewTypeId: 'Chart', config: { chartType: 'bar', categoryField: 'Region', valueField: 'Margin' } },
          {
            viewTypeId: 'aaaaaaaa-1111-4111-8111-111111111111',
            config: {
              chartType: 'combo', categoryField: 'Region', valueField: 'Sales', secondaryValueField: 'Margin',
              op: 'sum', secondaryOp: 'avg',
            },
          },
        ],
      }),
    };
    f.detectChanges();
    expect.soft(query(f, '.mj-chart-combo-dot')).not.toBeNull();

    v.FrozenSnapshot = {
      ...combo, ViewTypeID: 'vt-grid', ViewTypeName: 'Grid', ViewTypeOverride: 'Pivot',
      DisplayState: JSON.stringify({ viewTypeConfigs: {
        Pivot: { rowFields: ['Region'], values: [{ field: 'Margin', op: 'sum' }] },
        'bbbbbbbb-1111-4111-8111-111111111111': { rowFields: ['Region'], values: [{ field: 'Sales', op: 'sum' }] },
      } }),
    };
    expect.soft(v.FrozenPivotMatrix?.RawGrandTotal).toBe(8000);
    v.FrozenSnapshot = { ...v.FrozenSnapshot, Rows: [combo.Rows[0], { Region: 'East', Margin: 20 }], TotalRowCount: 2 };
    expect.soft(v.FrozenAnalyticsWarning).toContain('Sales');

    v.FrozenSnapshot = {
      ...combo,
      ViewTypeID: 'vt-grid',
      ViewTypeName: 'Grid',
      ViewTypeOverride: 'Chart',
      DisplayState: JSON.stringify({
        viewTypeConfigs: [
          { viewTypeId: 'vt-grid', config: {} },
          {
            viewTypeId: 'vt-chart',
            config: {
              chartType: 'combo',
              categoryField: 'Region',
              valueField: 'Sales',
              op: 'sum',
              secondaryValueField: 'Margin',
              secondaryOp: 'avg',
            },
          },
        ],
      }),
    };
    f.detectChanges();
    expect.soft(query(f, '.mj-chart-combo-dot')).not.toBeNull();

    v.FrozenSnapshot = { ...combo, TotalRowCount: 4 };
    f.detectChanges();
    expect(query(f, '.mj-chart-bar')).toBeNull();
    const warning = () => query(f, '[data-testid="frozen-analytics-incomplete-warning"]');
    expect(warning()?.textContent).toContain('Snapshot contains 3 of 4 rows');
    expect(v.FrozenChartBars).toEqual([]);
    for (const missing of ['Sales', 'Margin', 'Region']) {
      v.FrozenSnapshot = {
        ...combo,
        Columns: combo.Columns.filter(column => column.Name !== missing),
        Rows: combo.Rows.map(row => {
          const copy = { ...row };
          delete copy[missing];
          return copy;
        }),
      };
      f.detectChanges();
      expect(query(f, '.mj-chart-bar')).toBeNull();
      expect(warning()?.textContent).toContain(missing);
    }

    v.FrozenSnapshot = { ...combo, Columns: combo.Columns.filter(column => column.Name !== 'Sales') };
    f.detectChanges();
    expect(query(f, '.mj-chart-combo-dot')).not.toBeNull();
    v.FrozenSnapshot = { ...combo, Rows: [{ Region: 'West', Margin: 40 }], TotalRowCount: 1 };
    f.detectChanges();
    expect(warning()?.textContent).toContain('Sales');

    f.componentInstance.FrozenSnapshot = {
      ...combo,
      Rows: [...chartSnap.Rows, { OrderName: 'O4', Region: 'North', Sales: 1500, Margin: 90 }],
      TotalRowCount: 4,
    };
    f.detectChanges();
    expect(query(f, '.mj-chart-peak-callout')).not.toBeNull();

    // 2. Frozen Kanban honoring signed DisplayState (groupByField: 'Owner', titleField: 'OrderName', summaryField: 'Sales', wipLimits)
    const kanbanSnap: FrozenBlockSnapshot = {
      ...chartSnap,
      ViewTypeID: 'vt-kanban',
      ViewTypeName: 'Kanban',
      DisplayState: JSON.stringify({
        viewTypeConfigs: [
          {
            viewTypeId: 'vt-kanban',
            config: {
              groupByField: 'Owner',
              titleField: 'OrderName',
              summaryField: 'Sales',
              summaryOp: 'sum',
              wipLimits: { Alice: 1 },
            },
          },
        ],
      }),
      Columns: [
        { Name: 'OrderName', DisplayName: 'Order Name', Type: 'string' },
        { Name: 'Owner', DisplayName: 'Owner', Type: 'string' },
        { Name: 'Sales', DisplayName: 'Sales', Type: 'number' },
      ],
      Rows: [
        { OrderName: 'Alpha Deal', Owner: 'Alice', Sales: 1200 },
        { OrderName: 'Beta Deal', Owner: 'Alice', Sales: 800 },
        { OrderName: 'Gamma Deal', Owner: 'Bob', Sales: 500 },
      ],
    };
    f.componentInstance.FrozenSnapshot = kanbanSnap;
    f.detectChanges();

    const cols = f.componentInstance.FrozenKanbanColumns;
    const aliceCol = cols.find((c) => c.Stage === 'Alice');
    expect(aliceCol?.Count).toBe(2);
    expect(aliceCol?.CardTitles).toEqual(['Alpha Deal', 'Beta Deal']);
    expect(aliceCol?.SummaryLabel).toBe('2.0K');
    expect(aliceCol?.IsOverWipLimit).toBe(true);

    // 3. Frozen Pivot: Astra's EXACT 7 columns of 1 -> MUST display total 7 (NOT 6!) with '+1 more col'
    const pivotSnap: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00Z',
      FrozenByUserID: 'u-1',
      FrozenByUserName: 'Alice',
      EntityName: 'Orders',
      ViewTypeID: 'vt-pivot',
      ViewTypeName: 'Pivot',
      DisplayState: JSON.stringify({
        viewTypeConfigs: [
          {
            viewTypeId: 'vt-pivot',
            config: {
              rowFields: ['Region'],
              columnFields: ['Month'],
              values: [{ field: 'Units', op: 'sum' }],
            },
          },
        ],
      }),
      Columns: [
        { Name: 'Region', DisplayName: 'Region', Type: 'string' },
        { Name: 'Month', DisplayName: 'Month', Type: 'string' },
        { Name: 'Units', DisplayName: 'Units', Type: 'number' },
      ],
      Rows: ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7'].map((m) => ({
        Region: 'North',
        Month: m,
        Units: 1,
      })),
      TotalRowCount: 7,
      SecurityWarningAcknowledged: true,
    };
    f.componentInstance.FrozenSnapshot = pivotSnap;
    f.detectChanges();

    const pivot = f.componentInstance.FrozenPivotMatrix;
    expect(pivot).not.toBeNull();
    expect(pivot?.ColHeaders).toHaveLength(6);
    expect(pivot?.TruncatedColumnCount).toBe(1);
    expect(pivot?.Rows[0].RawTotal).toBe(7);
    expect(pivot?.Rows[0].Total).toBe('7');
    expect(pivot?.RawGrandTotal).toBe(7);
    const root = f.nativeElement as HTMLElement;
    expect(root.querySelectorAll('tbody .mj-pivot-cell')).toHaveLength(7);
    expect(query(f, '.mj-pivot-row-total')?.textContent?.trim()).toBe('7');

    const host = root.querySelector<HTMLElement>('[data-testid="embed-snapshot-pivot"]')!;
    const cell = host.querySelector('.mj-pivot-cell');
    const scroller = host.querySelector<HTMLElement>('.mj-pivot-scroll')!;
    scroller.scrollTop = 100;
    v.FrozenSnapshot = { ...pivotSnap, Rows: pivotSnap.Rows.map(row => ({ ...row })) };
    v.Spec = { ...v.Spec! };
    f.detectChanges();
    expect(root.querySelector('[data-testid="embed-snapshot-pivot"]')).toBe(host);
    expect(root.querySelector('.mj-pivot-cell')).toBe(cell);
    expect(root.querySelector('.mj-pivot-scroll')).toBe(scroller);
    expect(scroller.scrollTop).toBe(100);

    v.FrozenSnapshot = {
      ...pivotSnap, ViewTypeID: 'vt-grid', ViewTypeName: 'Grid', ViewTypeOverride: 'Pivot',
      DisplayState: JSON.stringify({ viewTypeConfigs: {
        'vt-grid': {}, 'vt-pivot': { rowFields: ['Region'], values: [{ field: 'Profit', op: 'sum' }] },
      } }),
    };
    f.detectChanges();
    expect(warning()?.textContent).toContain('Profit');
    expect(v.FrozenPivotMatrix).toBeNull();
    v.FrozenSnapshot = { ...pivotSnap, TotalRowCount: 8 };
    f.detectChanges();
    expect(query(f, '.mj-pivot-cell')).toBeNull();
    expect(warning()?.textContent).toContain('7 of 8 rows');

    f.componentInstance.FrozenSnapshot = {
      ...pivotSnap,
      Columns: [...pivotSnap.Columns, { Name: 'Cost', DisplayName: 'Cost', Type: 'number' }],
      Rows: [
        { Region: 'North', Month: 'M1', Units: 0, Cost: null },
        { Region: 'South', Month: 'M2', Units: 3, Cost: 25 },
      ],
      TotalRowCount: 2,
      DisplayState: JSON.stringify({ viewTypeConfigs: [{ viewTypeId: 'vt-pivot', config: {
        rowFields: ['Region'], columnFields: ['Month'],
        values: [{ field: 'Units', op: 'sum' }, { field: 'Cost', op: 'avg', format: 'currency' }],
      } }] }),
    };
    f.detectChanges();
    const values = Array.from(root.querySelectorAll('tbody .mj-pivot-cell .mj-pivot-cell-value'), el => el.textContent);
    expect(values).toEqual(['0', '—', '—', '—', '—', '—', '3', '$25.00']);
    expect(f.componentInstance.FrozenPivotMatrix?.Rows[0].Cells).toEqual(['0', '—', '—', '—']);
  });

  it('P1 #15: loads component_spec from MJ: Components into <mj-react-component>, forwards MappedParameters, and resolves name-only queries', async () => {
    const compId = '66666666-6666-4666-8666-666666666666';
    const resolvedQueryId = '77777777-7777-4777-8777-777777777777';
    const queriedEntities: string[] = [];

    const { provider } = createMockProvider(async (params) => {
      queriedEntities.push(params.EntityName ?? '');
      if (params.EntityName === 'MJ: Components') {
        return {
          Success: true,
          Results: [
            {
              ID: compId,
              Name: 'ExecutiveScorecard',
              Title: 'Executive Revenue Scorecard',
              Specification: JSON.stringify({
                name: 'ExecutiveScorecard',
                code: 'function ExecutiveScorecard() { return null; }',
              }),
            },
          ],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 0,
          ErrorMessage: '',
        };
      }
      if (params.EntityName === 'MJ: Queries') {
        expect(String(params.ExtraFilter)).toContain("Name='Quarterly Revenue Query'");
        return {
          Success: true,
          Results: [{ ID: resolvedQueryId, Name: 'Quarterly Revenue Query' }],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 0,
          ErrorMessage: '',
        };
      }
      return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    });

    // 1. component_spec loads from MJ: Components (NOT MJ: Artifacts!) and renders <mj-react-component>
    const fComp = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: { SourceKind: 'component_spec', TargetId: compId, DisplayMode: 'live' },
        QueryParameters: { CompanyID: 'comp-1', ForecastRunID: 'run-1' },
      },
    });

    await vi.waitFor(() => {
      fComp.detectChanges();
      expect(query(fComp, '[data-testid="stub-react-component"]')).not.toBeNull();
    });
    expect(query(fComp, '[data-testid="stub-react-component"]')?.getAttribute('data-component-name')).toBe(
      'ExecutiveScorecard',
    );
    const forwardedProps = JSON.parse(
      query(fComp, '[data-testid="stub-react-component"]')?.getAttribute('data-component-props') || '{}',
    ) as { Parameters?: Record<string, unknown>; Input?: Record<string, unknown> };
    expect(forwardedProps.Parameters).toEqual({ CompanyID: 'comp-1', ForecastRunID: 'run-1' });
    expect(forwardedProps.Input).toEqual({ CompanyID: 'comp-1', ForecastRunID: 'run-1' });
    expect(queriedEntities).toContain('MJ: Components');
    expect(queriedEntities).not.toContain('MJ: Artifacts');
    expect(queriedEntities).not.toContain('MJ: Artifact Versions');

    TestBed.resetTestingModule();

    // 2. saved_query with name-only TargetId resolves UUID from MJ: Queries AND forwards QueryParameters -> MappedParameters
    const fQuery = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        Spec: { SourceKind: 'saved_query', TargetId: 'Quarterly Revenue Query', DisplayMode: 'live' },
        QueryParameters: { Region: 'West', Year: 2026 },
      },
    });

    await vi.waitFor(() => {
      fQuery.detectChanges();
      expect(query(fQuery, '[data-testid="stub-query-viewer"]')).not.toBeNull();
    });
    const qvEl = query(fQuery, '[data-testid="stub-query-viewer"]') as HTMLElement;
    expect(qvEl.getAttribute('data-query-id')).toBe(resolvedQueryId);
    expect(JSON.parse(qvEl.getAttribute('data-mapped-params') ?? '{}')).toEqual({ Region: 'West', Year: 2026 });
  });
});

describe('UniversalEmbedPickerComponent (<mj-universal-embed-picker>)', () => {
  const sampleCatalog: UniversalEmbedCatalogItem[] = [
    {
      Id: 'uv-pivot-1',
      Tab: 'user_views',
      SourceKind: 'user_view',
      Title: 'Revenue Cross-Tab by Region',
      Subtitle: 'Pivot · Orders',
      Icon: 'fa-solid fa-table-cells',
      Badge: 'Pivot',
      EntityName: 'Orders',
      ViewName: 'Revenue Cross-Tab by Region',
      ViewTypeID: 'vt-pivot',
      ViewTypeName: 'Pivot',
    },
    {
      Id: 'uv-kanban-1',
      Tab: 'user_views',
      SourceKind: 'user_view',
      Title: 'Cold-Chain Order Pipeline',
      Subtitle: 'Kanban · Orders',
      Icon: 'fa-solid fa-columns',
      Badge: 'Kanban',
      EntityName: 'Orders',
      ViewName: 'Cold-Chain Order Pipeline',
      ViewTypeID: 'vt-kanban',
      ViewTypeName: 'Kanban',
    },
    {
      Id: 'art-self',
      Tab: 'artifacts',
      SourceKind: 'artifact',
      Title: 'Current Host Document',
      Subtitle: 'Markdown',
      Icon: 'fa-solid fa-file-lines',
      Badge: 'Markdown',
      ArtifactTypeName: 'Markdown',
    },
    {
      Id: 'comp-scorecard',
      Tab: 'components',
      SourceKind: 'component_spec',
      Title: 'Executive Revenue Scorecard',
      Subtitle: 'MJ Component · ExecutiveScorecard',
      Icon: 'fa-solid fa-bolt',
      Badge: 'Component',
      ComponentName: 'ExecutiveScorecard',
      ArtifactTypeName: 'Component',
    },
    {
      Id: 'q-rev',
      Tab: 'queries_sheets',
      SourceKind: 'saved_query',
      Title: 'Quarterly Revenue Query',
      Subtitle: 'Saved Query · Finance',
      Icon: 'fa-solid fa-database',
      Badge: 'Query',
      QueryName: 'Quarterly Revenue Query',
    },
  ];

  it('filters by tab, ViewType chip, search query, excludes self artifacts, and emits strongly-typed EmbedContractSpec', () => {
    const emitted: UniversalEmbedSelectionEvent[] = [];

    const f = renderComponentFixture(UniversalEmbedPickerComponent, {
      imports: [CommonModule, FormsModule, MJButtonDirective],
      declarations: [UniversalEmbedPickerComponent],
      inputs: {
        Visible: true,
        CatalogItems: sampleCatalog,
        ExcludeArtifactIDs: new Set(['art-self']),
      },
    });
    f.componentInstance.EmbedSelected.subscribe((e) => emitted.push(e));
    f.detectChanges();

    // User Views tab shows both Pivot & Kanban initially
    expect(f.componentInstance.FilteredItems.map((i) => i.Id)).toEqual(['uv-pivot-1', 'uv-kanban-1']);

    // ViewType filter chip narrows to Kanban
    (query(f, '[data-testid="embed-picker-vt-Kanban"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.FilteredItems.map((i) => i.Id)).toEqual(['uv-kanban-1']);

    // Excluded host artifact is filtered out on Artifacts tab
    (query(f, '[data-testid="embed-picker-tab-artifacts"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.FilteredItems).toHaveLength(0);

    // Switch back to User Views, pick Pivot, override to Chart, pick Snapshot mode, and confirm
    (query(f, '[data-testid="embed-picker-tab-user_views"]') as HTMLButtonElement).click();
    f.detectChanges();
    (query(f, '[data-testid="embed-picker-item-uv-pivot-1"]') as HTMLButtonElement).click();
    f.componentInstance.SelectedViewTypeOverride = 'Chart';
    (query(f, '[data-testid="embed-picker-mode-snapshot"]') as HTMLButtonElement).click();
    f.detectChanges();
    (query(f, '[data-testid="embed-picker-confirm-btn"]') as HTMLButtonElement).click();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].Spec).toEqual({
      SourceKind: 'user_view',
      TargetId: 'uv-pivot-1',
      VersionId: null,
      DisplayMode: 'snapshot',
      ViewTypeOverride: 'Chart',
      TitleOverride: null,
      RefreshPolicy: 'manual',
    });
    expect(emitted[0].EntityName).toBe('Orders');
    expect(emitted[0].ViewTypeName).toBe('Chart');
    f.componentInstance.SelectItem({ ...sampleCatalog[0], SourceKind: 'dashboard_part', DashboardID: 'dash', DashboardPartID: 'tile' });
    f.componentInstance.OnConfirm();
    expect(emitted[1].Spec).toMatchObject({ SourceKind: 'dashboard_part', TargetId: 'dash', DashboardID: 'dash', DashboardPartID: 'tile' });
  });

  it('registers /embed and /view slash commands in DocumentCollaborationService', () => {
    const svc = new DocumentCollaborationService();
    const embedMatches = svc.GetSlashCommands('/embed');
    const viewMatches = svc.GetSlashCommands('/view');

    expect(embedMatches.some((c) => c.Command === '/embed')).toBe(true);
    expect(viewMatches.some((c) => c.Command === '/view')).toBe(true);
  });
});

describe('Docs, Sheets & Slides Universal Embed Wiring', () => {
  it('Docs: /embed opens universal picker and OnUniversalEmbedSelected inserts canonical :::mj-block directive with ViewTypeOverride', () => {
    const svc = new DocumentCollaborationService();
    const embedCmd = svc.GetSlashCommands('/embed').find((c) => c.Command === '/embed')!;
    const mockComp = Object.create(MarkdownArtifactViewerComponent.prototype) as MarkdownArtifactViewerComponent;
    const inserted: string[] = [];
    Object.assign(mockComp, {
      ShowSlashMenu: true,
      SlashMenuHighlightIndex: 0,
      ShowUniversalEmbedPicker: false,
      UniversalEmbedPickerInitialTab: 'user_views',
      StatusBannerMessage: '',
      cdr: { markForCheck: vi.fn() },
      insertMarkdownAtTargetSegment: (md: string) => inserted.push(md),
    });

    mockComp.ExecuteSlashCommand(embedCmd);
    expect(mockComp.ShowUniversalEmbedPicker).toBe(true);

    mockComp.OnUniversalEmbedSelected({
      Spec: {
        SourceKind: 'user_view',
        TargetId: 'view-chart-1',
        DisplayMode: 'live',
        ViewTypeOverride: 'Chart',
      },
      Label: 'Orders by Channel',
      EntityName: 'Orders',
      ViewName: 'Orders by Channel',
      ViewTypeID: 'vt-chart',
      ViewTypeName: 'Chart',
    });

    expect(mockComp.ShowUniversalEmbedPicker).toBe(false);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toContain(':::mj-block');
    expect(inserted[0]).toContain('"ViewID": "view-chart-1"');
    expect(inserted[0]).toContain('"ViewTypeOverride": "Chart"');
    expect(inserted[0]).toContain('"EmbedDisplayMode": "live"');
  });

  it('Sheets: OnSheetUniversalEmbedSelected adds floating User View embed and OnLiveTableSavedViewSelected populates saved ViewID/ViewName', () => {
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Margin Model');
    const mockSheet = Object.create(SpreadsheetArtifactViewerComponent.prototype) as SpreadsheetArtifactViewerComponent;
    Object.defineProperty(mockSheet, 'CanEdit', { get: () => true });
    Object.defineProperty(mockSheet, 'ActiveSheet', { get: () => wb.Worksheets[0] });
    Object.defineProperty(mockSheet, 'ActiveCellAddress', { get: () => 'E2' });
    Object.assign(mockSheet, {
      Workbook: wb,
      ShowUniversalEmbedPicker: true,
      EmbeddedArtifactVersions: {},
      sheetEmbedSpecCache: new Map(),
      SourceJsonText: '',
      AvailableSavedViewsForLiveTable: [
        { ID: 'view-q3-orders', Name: 'Q3 Wholesale Orders', Entity: 'Orders' },
      ],
      NewLiveTableViewID: '',
      NewLiveTableViewName: '',
      NewLiveTableEntityName: '',
      NewLiveTableTitle: '',
      cdr: { markForCheck: vi.fn() },
    });

    mockSheet.OnSheetUniversalEmbedSelected({
      Spec: {
        SourceKind: 'user_view',
        TargetId: 'view-pivot-1',
        DisplayMode: 'live',
        ViewTypeOverride: 'Pivot',
      },
      Label: 'Revenue Cross-Tab',
      EntityName: 'Orders',
      ViewName: 'Revenue Cross-Tab',
      ViewTypeName: 'Pivot',
    });

    expect(mockSheet.ShowUniversalEmbedPicker).toBe(false);
    expect(mockSheet.ActiveSheet.EmbeddedArtifacts).toHaveLength(1);
    const added = mockSheet.ActiveSheet.EmbeddedArtifacts![0];
    expect(added.SourceKind).toBe('user_view');
    expect(added.TargetID).toBe('view-pivot-1');
    expect(added.ViewTypeOverride).toBe('Pivot');
    expect(mockSheet.IsUniversalFrameEmbed(added)).toBe(true);
    expect(mockSheet.GetEmbedSpecForSheetEmbed(added).ViewTypeOverride).toBe('Pivot');

    mockSheet.OnLiveTableSavedViewSelected('view-q3-orders');
    expect(mockSheet.NewLiveTableViewID).toBe('view-q3-orders');
    expect(mockSheet.NewLiveTableViewName).toBe('Q3 Wholesale Orders');
    expect(mockSheet.NewLiveTableEntityName).toBe('Orders');
    mockSheet.OnSheetUniversalEmbedSelected({
      Spec: { SourceKind: 'dashboard_part', TargetId: 'dash', DashboardPartID: 'tile', DisplayMode: 'live' }, Label: 'Dashboard',
    });
    expect(mockSheet.ActiveSheet.EmbeddedArtifacts).toHaveLength(1);
    expect(mockSheet.StatusBannerMessage).toMatch(/cannot embed dashboard parts/i);
  });

  it('Slides: OnSlideUniversalEmbedSelected embeds User View on slide region and PresentationMode auto-switches to snapshot', () => {
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Q3 Board Deck', 'deck-1');
    const targetRegion = deck.Slides[0].Regions[0];
    const mockSlides = Object.create(SlideDeckArtifactViewerComponent.prototype) as SlideDeckArtifactViewerComponent;
    Object.defineProperty(mockSlides, 'IsEditable', { get: () => true });
    Object.assign(mockSlides, {
      providerIds: new WeakMap(),
      providerSequence: 0,
      pageIndexes: new WeakMap(),
      loadedBlockSpecs: new Map(),
      Deck: deck,
      WorkspaceMode: 'edit',
      ShowUniversalEmbedPicker: false,
      slideEmbedSpecCache: new Map(),
      cdr: { markForCheck: vi.fn() },
      CanEditRegion: () => true,
      buildLockContext: () => ({ ActorUserID: 'u-1', OwnerUserID: 'u-1', IsEditor: true }),
      syncRawDeckJson: vi.fn(),
      ExecuteSlideRegionBlock: vi.fn().mockResolvedValue(undefined),
    });
    Object.defineProperty(mockSlides, 'ActiveSlide', { get: () => mockSlides.Deck.Slides[0] });
    Object.defineProperty(mockSlides, 'IsPresentationActive', {
      get: () => mockSlides.WorkspaceMode === 'present' || mockSlides.WorkspaceMode === 'presenter',
    });

    mockSlides.OpenUniversalEmbedPicker(targetRegion);
    expect(mockSlides.ShowUniversalEmbedPicker).toBe(true);

    mockSlides.OnSlideUniversalEmbedSelected({
      Spec: {
        SourceKind: 'user_view',
        TargetId: 'view-donut-1',
        DisplayMode: 'live',
        ViewTypeOverride: 'Chart',
      },
      Label: 'Channel Mix',
      EntityName: 'Orders',
      ViewName: 'Channel Mix',
      ViewTypeID: 'vt-chart',
      ViewTypeName: 'Chart',
    });

    expect(mockSlides.ShowUniversalEmbedPicker).toBe(false);
    const updatedRegion = mockSlides.Deck.Slides[0].Regions.find((r) => r.RegionID === targetRegion.RegionID)!;
    expect(updatedRegion.Kind).toBe('mj-block');
    expect(updatedRegion.BlockSpec?.ViewID).toBe('view-donut-1');
    expect(updatedRegion.BlockSpec?.ViewTypeOverride).toBe('Chart');

    // In Edit mode -> live
    expect(mockSlides.GetEmbedSpecForSlideBlock(updatedRegion.BlockSpec!).DisplayMode).toBe('live');

    // In Presentation mode -> auto-switched to snapshot!
    mockSlides.WorkspaceMode = 'present';
    expect(mockSlides.GetEmbedSpecForSlideBlock(updatedRegion.BlockSpec!).DisplayMode).toBe('snapshot');
    mockSlides.WorkspaceMode = 'edit';
    mockSlides.OpenUniversalEmbedPicker(updatedRegion);
    const spec: EmbedContractSpec = {
      SourceKind: 'dashboard_part', TargetId: 'dash', DashboardID: 'dash', DashboardPartID: 'tile', DisplayMode: 'live',
    };
    mockSlides.OnSlideUniversalEmbedSelected({ Spec: spec, Label: 'Dashboard' });
    const inserted = mockSlides.Deck.Slides[0].Regions.find(r => r.RegionID === updatedRegion.RegionID)!.BlockSpec!;
    expect(inserted).toMatchObject({ Kind: 'DashboardPart', DashboardID: 'dash', DashboardPartID: 'tile' });
    expect(inserted.ArtifactID).toBeUndefined();
    expect(mockSlides.GetEmbedSpecForSlideBlock(inserted)).toMatchObject(spec);
  });

  it('P1 #5 & P1 #6: Docs, Slides, and Sheets route Frozen Snapshot picker selection through acknowledged server freeze workflow before committing, and memoize ancestor Sets', async () => {
    const signedSnap: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: 'u-1',
      FrozenByUserName: 'Alice',
      EntityName: 'Orders',
      ViewID: 'view-snap-1',
      Columns: [{ Name: 'Name', DisplayName: 'Name', Type: 'string' }],
      Rows: [{ Name: 'Signed Row' }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      SnapshotContentHash: 'hmac-sha256:' + 'a'.repeat(64),
    };
    const { provider } = createMockProvider();

    // --- 1. DOCS ---
    const mockDocs = Object.create(MarkdownArtifactViewerComponent.prototype) as MarkdownArtifactViewerComponent;
    const docsInserted: string[] = [];
    const docsFreezeSpy = vi.fn().mockImplementation(async (spec) => ({
      Success: true,
      UpdatedSpec: { ...spec, Mode: 'Frozen', FrozenSnapshot: signedSnap },
    }));
    Object.defineProperty(mockDocs, 'CanUserEdit', { get: () => true });
    Object.assign(mockDocs, {
      ShowUniversalEmbedPicker: true,
      MarkdownContent: '# Doc',
      StatusBannerMessage: '',
      PendingFreezeBlock: null,
      FreezeWarningAcknowledged: false,
      pendingFreezeInsertNewBlock: false,
      cachedEffectiveAncestorIdsKey: '',
      cachedEffectiveAncestorIds: new Set<string>(),
      artifactVersion: { ArtifactID: 'art-doc-1' },
      blockResults: new Map(),
      frozenBlockDriftMap: new Map(),
      collabService: { FreezeLiveBlockOnServer: docsFreezeSpy },
      cdr: { markForCheck: vi.fn() },
      findSegmentForBlockId: () => undefined,
      getSafeCurrentUser: () => provider.CurrentUser,
      getSafeProvider: () => provider,
      notifyError: vi.fn(),
      insertMarkdownAtTargetSegment: (md: string) => docsInserted.push(md),
    });

    // Memoization check (P1 #6)
    expect(mockDocs.EffectiveAncestorArtifactIDs).toBe(mockDocs.EffectiveAncestorArtifactIDs);

    // Selecting DisplayMode: 'snapshot' MUST NOT insert an empty Mode:'Frozen' block yet!
    mockDocs.OnUniversalEmbedSelected({
      Spec: { SourceKind: 'user_view', TargetId: 'view-snap-1', DisplayMode: 'snapshot' },
      Label: 'Signed Orders',
      EntityName: 'Orders',
    });
    expect(docsInserted).toHaveLength(0);
    expect(mockDocs.PendingFreezeBlock).not.toBeNull();
    expect(mockDocs.PendingFreezeBlock?.Mode).toBe('Live');

    // Confirming after acknowledgement runs server freeze and THEN commits signed FrozenSnapshot!
    mockDocs.SetFreezeWarningAcknowledged(true);
    await mockDocs.ConfirmFreezeBlock();
    expect(docsFreezeSpy).toHaveBeenCalledTimes(1);
    expect(docsInserted).toHaveLength(1);
    expect(docsInserted[0]).toContain('"Mode": "Frozen"');
    expect(docsInserted[0]).toContain('"SnapshotContentHash"');

    // --- 2. SLIDES ---
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Snapshot Deck', 'deck-snap-1');
    const slideRegion = deck.Slides[0].Regions[0];
    const mockSlides = Object.create(SlideDeckArtifactViewerComponent.prototype) as SlideDeckArtifactViewerComponent;
    const slidePatched: unknown[] = [];
    const slidesFreezeSpy = vi.fn().mockImplementation(async (spec) => ({
      Success: true,
      UpdatedSpec: { ...spec, Mode: 'Frozen', FrozenSnapshot: signedSnap },
    }));
    Object.defineProperty(mockSlides, 'IsEditable', { get: () => true });
    Object.defineProperty(mockSlides, 'ActiveSlide', { get: () => mockSlides.Deck.Slides[0] });
    Object.assign(mockSlides, {
      providerIds: new WeakMap(),
      providerSequence: 0,
      pageIndexes: new WeakMap(),
      loadedBlockSpecs: new Map(),
      Deck: deck,
      ShowUniversalEmbedPicker: true,
      targetUniversalEmbedRegionID: slideRegion.RegionID,
      PendingFreezeRegion: null,
      PendingFreezeBlock: null,
      cachedEffectiveAncestorIdsKey: '',
      cachedEffectiveAncestorIds: new Set<string>(),
      cachedChildEmbedAncestorIdsKey: '',
      cachedChildEmbedAncestorIds: new Set<string>(),
      artifactVersion: { ArtifactID: 'art-slide-1' },
      collabService: { FreezeLiveBlockOnServer: slidesFreezeSpy },
      cdr: { markForCheck: vi.fn() },
      CanEditRegion: () => true,
      getSafeProvider: () => provider,
      notifyError: vi.fn(),
      refreshDriftSummariesForActiveSlide: vi.fn(),
      applySingleSlideRegionPatch: (_sid: string, patch: unknown) => slidePatched.push(patch),
    });

    // Memoization check (P1 #6)
    expect(mockSlides.ChildEmbedAncestorIds).toBe(mockSlides.ChildEmbedAncestorIds);

    mockSlides.OnSlideUniversalEmbedSelected({
      Spec: { SourceKind: 'user_view', TargetId: 'view-snap-1', DisplayMode: 'snapshot' },
      Label: 'Signed Slide Orders',
      EntityName: 'Orders',
    });
    // MUST NOT mutate slide deck with empty frozen block before server freeze!
    expect(slidePatched).toHaveLength(0);
    expect(mockSlides.PendingFreezeBlock).not.toBeNull();

    await mockSlides.FreezeLiveBlock(mockSlides.PendingFreezeRegion!, mockSlides.PendingFreezeBlock!);
    expect(slidesFreezeSpy).toHaveBeenCalledTimes(1);
    expect(slidePatched).toHaveLength(1);
    const patchedSpec = (slidePatched[0] as { BlockSpec: { Mode: string; FrozenSnapshot?: FrozenBlockSnapshot } }).BlockSpec;
    expect(patchedSpec.Mode).toBe('Frozen');
    expect(patchedSpec.FrozenSnapshot?.SnapshotContentHash).toBe(signedSnap.SnapshotContentHash);

    // --- 3. SHEETS ---
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Snapshot Sheet');
    const mockSheets = Object.create(SpreadsheetArtifactViewerComponent.prototype) as SpreadsheetArtifactViewerComponent;
    const sheetsFreezeSpy = vi.fn().mockImplementation(async (spec) => ({
      Success: true,
      UpdatedSpec: { ...spec, Mode: 'Frozen', FrozenSnapshot: signedSnap },
    }));
    Object.defineProperty(mockSheets, 'CanEdit', { get: () => true });
    Object.defineProperty(mockSheets, 'ActiveSheet', { get: () => wb.Worksheets[0] });
    Object.defineProperty(mockSheets, 'ActiveCellAddress', { get: () => 'B2' });
    Object.assign(mockSheets, {
      Workbook: wb,
      ShowUniversalEmbedPicker: true,
      PendingFreezeSheetEmbed: null,
      PendingFreezeSheetEmbedIsNew: false,
      FreezeSheetEmbedAcknowledged: false,
      cachedEffectiveAncestorIdsKey: '',
      cachedEffectiveAncestorIds: new Set<string>(),
      artifactVersion: { ArtifactID: 'art-sheet-1' },
      SourceJsonText: '',
      collaborationService: { FreezeLiveBlock: sheetsFreezeSpy },
      cdr: { markForCheck: vi.fn() },
      getSafeProvider: () => provider,
      notifyError: vi.fn(),
    });

    // Memoization check (P1 #6)
    expect(mockSheets.EffectiveAncestorArtifactIDs).toBe(mockSheets.EffectiveAncestorArtifactIDs);

    mockSheets.OnSheetUniversalEmbedSelected({
      Spec: { SourceKind: 'user_view', TargetId: 'view-snap-1', DisplayMode: 'snapshot' },
      Label: 'Signed Sheet Orders',
      EntityName: 'Orders',
    });
    // MUST NOT push an empty snapshot embed before freeze confirmation!
    expect(mockSheets.ActiveSheet.EmbeddedArtifacts ?? []).toHaveLength(0);
    expect(mockSheets.PendingFreezeSheetEmbed).not.toBeNull();

    mockSheets.FreezeSheetEmbedAcknowledged = true;
    await mockSheets.ConfirmFreezeSheetEmbed();
    expect(sheetsFreezeSpy).toHaveBeenCalledTimes(1);
    expect(mockSheets.ActiveSheet.EmbeddedArtifacts).toHaveLength(1);
    expect(mockSheets.ActiveSheet.EmbeddedArtifacts![0].DisplayMode).toBe('snapshot');
    expect(mockSheets.ActiveSheet.EmbeddedArtifacts![0].FrozenSnapshot?.SnapshotContentHash).toBe(
      signedSnap.SnapshotContentHash,
    );
  });

  it('P1-A: binds [Provider]="ProviderToUse" onto <mj-react-component> so React embeds execute against the scoped provider', async () => {
    const compId = '66666666-6666-4666-8666-666666666699';
    const { provider: scopedProvider } = createMockProvider(async (params) => {
      if (params.EntityName === 'MJ: Components') {
        return {
          Success: true,
          Results: [
            {
              ID: compId,
              Name: 'ScopedWidget',
              Title: 'Scoped Widget',
              Specification: JSON.stringify({
                name: 'ScopedWidget',
                code: 'export default function ScopedWidget() { return null; }',
              }),
            },
          ],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 0,
          ErrorMessage: '',
        };
      }
      return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
    });

    const fixture = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: scopedProvider,
        Spec: {
          SourceKind: 'component_spec',
          TargetId: compId,
          DisplayMode: 'live',
        } satisfies EmbedContractSpec,
      },
    });
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    const reactDebugEl = fixture.debugElement.query((de) => de.componentInstance instanceof StubReactComponent);
    expect(reactDebugEl).not.toBeNull();
    const stubInstance = reactDebugEl.componentInstance as StubReactComponent;
    expect(stubInstance.Provider).toBe(scopedProvider);
    expect(stubInstance.component?.name).toBe('ScopedWidget');
  });

  it('P1-E: captures originating worksheet before awaiting freeze (mid-freeze tab switch) and preserves frozen artifact embeds on reopen without live latest-version fallback', async () => {
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('MultiTab Embeds', ['OriginTab', 'OtherTab']);
    const sheet1 = wb.Worksheets[0];
    const sheet2 = wb.Worksheets[1];
    let currentSheet = sheet1;

    const signedSnap: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: 'u-1',
      FrozenByUserName: 'Alex',
      EntityName: 'Orders',
      Columns: [{ Name: 'Name', DisplayName: 'Name', Type: 'string' }],
      Rows: [{ Name: 'Frozen Row' }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      SnapshotContentHash: `hmac-sha256:${'c'.repeat(64)}`,
    };

    const runViewSpy = vi.fn().mockResolvedValue({ Success: true, Results: [], TotalRowCount: 0 });
    const provider = {
      CurrentUser: createMockUser(),
      Entities: [],
      EntityByName: () => undefined,
      EntityByID: () => undefined,
      RunView: runViewSpy,
    } as unknown as IMetadataProvider & IRunViewProvider;

    let resolveFreeze!: (val: unknown) => void;
    const freezeSpy = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFreeze = resolve;
        }),
    );
    const updateWorksheetSpy = vi.fn();

    const mockSheets = Object.create(SpreadsheetArtifactViewerComponent.prototype) as SpreadsheetArtifactViewerComponent;
    Object.defineProperty(mockSheets, 'CanEdit', { get: () => true });
    Object.defineProperty(mockSheets, 'ActiveSheet', { get: () => currentSheet });
    Object.defineProperty(mockSheets, 'ActiveCellAddress', { get: () => 'B2' });
    Object.defineProperty(mockSheets, 'isGuestSnapshotMode', { get: () => false });
    Object.assign(mockSheets, {
      Workbook: wb,
      ShowUniversalEmbedPicker: true,
      PendingFreezeSheetEmbed: null,
      PendingFreezeSheetEmbedIsNew: false,
      FreezeSheetEmbedAcknowledged: false,
      EmbeddedArtifactVersions: {},
      EmbeddedArtifactErrors: {},
      sheetEmbedSpecCache: new Map(),
      cachedEffectiveAncestorIdsKey: '',
      cachedEffectiveAncestorIds: new Set<string>(),
      isComponentDestroyed: false,
      sessionInitGeneration: 1,
      artifactVersion: { ArtifactID: '11111111-1111-4111-8111-111111111111' },
      SourceJsonText: '',
      CollaborationSession: { UpdateWorksheetStructure: updateWorksheetSpy },
      collaborationService: { FreezeLiveBlock: freezeSpy },
      cdr: { markForCheck: vi.fn() },
      getSafeProvider: () => provider,
      resolveCurrentUser: () => provider.CurrentUser,
      notifyError: vi.fn(),
    });

    // 1. Mid-freeze worksheet switch: start on OriginTab, switch to OtherTab while FreezeLiveBlock is in-flight
    mockSheets.OnSheetUniversalEmbedSelected({
      Spec: { SourceKind: 'user_view', TargetId: 'view-1', DisplayMode: 'snapshot' },
      Label: 'Frozen Orders',
      EntityName: 'Orders',
    });
    mockSheets.FreezeSheetEmbedAcknowledged = true;
    const freezePromise = mockSheets.ConfirmFreezeSheetEmbed();

    // User switches tabs mid-freeze!
    currentSheet = sheet2;

    resolveFreeze({
      Success: true,
      UpdatedSpec: {
        BlockID: 'emb-1',
        Kind: 'EntityView',
        Mode: 'Frozen',
        FrozenSnapshot: signedSnap,
      },
    });
    await freezePromise;

    // Must insert into OriginTab (sheet1), NEVER OtherTab (sheet2)!
    expect(sheet1.EmbeddedArtifacts).toHaveLength(1);
    expect(sheet2.EmbeddedArtifacts ?? []).toHaveLength(0);
    expect(updateWorksheetSpy).toHaveBeenCalledWith(sheet1, wb);

    // 2. Reopening an existing frozen artifact embed MUST NOT query live latest version or bypass frozen snapshot
    const frozenArtifactEmbed = {
      EmbedID: 'emb-frozen-art-1',
      Title: 'Frozen Whiteboard Snapshot',
      ArtifactID: '22222222-2222-4222-8222-222222222222',
      ArtifactTypeName: 'Whiteboard',
      AnchorCell: 'D2',
      WidthPx: 500,
      HeightPx: 360,
      AllowInlineEdit: false,
      SourceKind: 'artifact' as const,
      TargetID: '22222222-2222-4222-8222-222222222222',
      DisplayMode: 'snapshot' as const,
      FrozenSnapshot: signedSnap,
    };
    sheet1.EmbeddedArtifacts = [frozenArtifactEmbed];
    runViewSpy.mockClear();

    await (mockSheets as unknown as { hydrateEmbeddedArtifactVersions: () => Promise<void> })
      .hydrateEmbeddedArtifactVersions();

    expect(runViewSpy).not.toHaveBeenCalled();
    expect(mockSheets.EmbeddedArtifactVersions['emb-frozen-art-1']).toBeUndefined();
    expect(mockSheets.IsUniversalFrameEmbed(frozenArtifactEmbed)).toBe(true);
    expect(mockSheets.GetEmbedSpecForSheetEmbed(frozenArtifactEmbed).DisplayMode).toBe('snapshot');
  });

  it('P1-F: frozen Chart honors signed hiddenSeries, frozen Pivot honors explicitly empty columnFields:[], and frozen Pivot formats percentage ShowAs GrandTotal as 100.0%', () => {
    const user = createMockUser();
    const entity = {
      ID: 'e0000000-0000-4000-8000-000000000088',
      Name: 'Sales',
      DisplayNameOrName: 'Sales',
      Fields: [
        { Name: 'Region', DisplayNameOrName: 'Region', Type: 'nvarchar', IsPrimaryKey: false },
        { Name: 'Segment', DisplayNameOrName: 'Segment', Type: 'nvarchar', IsPrimaryKey: false },
        { Name: 'Department', DisplayNameOrName: 'Department', Type: 'nvarchar', IsPrimaryKey: false },
        { Name: 'Amount', DisplayNameOrName: 'Amount', Type: 'decimal', IsPrimaryKey: false },
      ],
      FieldLevelSecurityApplies: false,
      EffectiveReadFieldSecurityApplies: false,
      GetUserPermisions: () => ({ CanRead: true }),
      GetDeniedReadFields: () => new Set<string>(),
      GetEffectiveDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;
    const provider = {
      CurrentUser: user,
      Entities: [entity],
      EntityByName: (name: string) => (name === 'Sales' ? entity : undefined),
      EntityByID: (id: string) => (id === entity.ID ? entity : undefined),
    } as unknown as IMetadataProvider;

    const fixture = renderComponentFixture(ArtifactEmbedFrameComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        StubEntityViewerComponent,
        StubArtifactPluginViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
      ],
      declarations: [ArtifactEmbedFrameComponent],
      inputs: {
        Provider: provider,
        EntityName: 'Sales',
        Spec: {
          SourceKind: 'user_view',
          TargetId: 'view-sales-1',
          DisplayMode: 'snapshot',
        } satisfies EmbedContractSpec,
      },
    });
    const comp = fixture.componentInstance;

    // 1. Frozen Chart with hiddenSeries: ['Hidden'] excludes 22 and yields 3 (not 25)
    comp.FrozenSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: user.ID,
      FrozenByUserName: user.Name,
      EntityName: 'Sales',
      ViewTypeName: 'Chart',
      DisplayState: JSON.stringify({
        viewTypeConfigs: [
          {
            viewTypeName: 'Chart',
            config: {
              chartType: 'bar',
              categoryField: 'Region',
              valueField: 'Amount',
              seriesField: 'Segment',
              op: 'sum',
              hiddenSeries: ['Hidden'],
            },
          },
        ],
      }),
      Columns: [
        { Name: 'Region', DisplayName: 'Region', Type: 'string' },
        { Name: 'Segment', DisplayName: 'Segment', Type: 'string' },
        { Name: 'Amount', DisplayName: 'Amount', Type: 'number' },
      ],
      Rows: [
        { Region: 'West', Segment: 'Visible', Amount: 3 },
        { Region: 'West', Segment: 'Hidden', Amount: 22 },
      ],
      TotalRowCount: 2,
      SecurityWarningAcknowledged: true,
    };
    const chartBars = comp.FrozenChartBars;
    expect(chartBars).toHaveLength(1);
    expect(chartBars[0].Label).toBe('West');
    expect(chartBars[0].Value).toBe(3);

    // 2. Frozen Pivot with explicitly empty columnFields: [] + percent_of_total ShowAs (raw sum 36 -> 100.0%, NOT 3600.0%)
    comp.FrozenSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: user.ID,
      FrozenByUserName: user.Name,
      EntityName: 'Sales',
      ViewTypeName: 'Pivot',
      DisplayState: JSON.stringify({
        viewTypeConfigs: [
          {
            viewTypeName: 'Pivot',
            config: {
              rowFields: ['Region'],
              columnFields: [],
              values: [{ field: 'Amount', op: 'sum', showAs: 'percent_of_total' }],
            },
          },
        ],
      }),
      Columns: [
        { Name: 'Region', DisplayName: 'Region', Type: 'string' },
        { Name: 'Department', DisplayName: 'Department', Type: 'string' },
        { Name: 'Amount', DisplayName: 'Amount', Type: 'number' },
      ],
      Rows: [
        { Region: 'West', Department: 'Enterprise', Amount: 12 },
        { Region: 'East', Department: 'SMB', Amount: 24 },
      ],
      TotalRowCount: 2,
      SecurityWarningAcknowledged: true,
    };
    const pivot = comp.FrozenPivotMatrix;
    expect(pivot).not.toBeNull();
    // Must honor explicitly empty columnFields: [] -> single 'Total' column, NOT ['Enterprise', 'SMB']!
    expect(pivot!.ColHeaders).toEqual(['Total']);
    // Raw grand total is 36, but percentage display grand total MUST be '100.0%' (never '3600.0%')!
    expect(pivot!.RawGrandTotal).toBe(36);
    expect(pivot!.GrandTotal).toBe('100.0%');
  });
});
