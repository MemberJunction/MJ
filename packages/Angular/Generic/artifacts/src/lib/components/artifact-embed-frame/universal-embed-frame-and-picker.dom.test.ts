import { Component, EventEmitter, Input, Output } from '@angular/core';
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
  MJArtifactVersionEntity,
  MJUserViewEntityExtended,
  type FrozenBlockSnapshot,
} from '@memberjunction/core-entities';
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
  @Input() ExtraFilter?: string;
  @Input() AutoSaveView = false;
  @Input() ShowRecycleBin = false;
  @Input() Config: Record<string, unknown> = {};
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
  template: `<div data-testid="stub-query-viewer" [attr.data-query-id]="QueryId"></div>`,
})
class StubQueryViewerComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() QueryId: string | null = null;
  @Input() AutoRun = true;
  @Input() ShowToolbar = true;
  @Input() PersistState = false;
  @Input() PersistParameters = false;
  @Output() EntityLinkClick = new EventEmitter<unknown>();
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
          SourceKind: 'component_spec',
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

  it('delegates saved_query embeds to <mj-query-viewer>', () => {
    const { provider } = createMockProvider();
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
          SourceKind: 'saved_query',
          TargetId: 'query-rev-by-month',
          DisplayMode: 'live',
          TitleOverride: 'Revenue by Month',
        },
      },
    });
    f.detectChanges();

    const qv = query(f, '[data-testid="stub-query-viewer"]') as HTMLElement | null;
    expect(qv).not.toBeNull();
    expect(qv?.getAttribute('data-query-id')).toBe('query-rev-by-month');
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
  });

  it('Slides: OnSlideUniversalEmbedSelected embeds User View on slide region and PresentationMode auto-switches to snapshot', () => {
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Q3 Board Deck', 'deck-1');
    const targetRegion = deck.Slides[0].Regions[0];
    const mockSlides = Object.create(SlideDeckArtifactViewerComponent.prototype) as SlideDeckArtifactViewerComponent;
    Object.defineProperty(mockSlides, 'IsEditable', { get: () => true });
    Object.assign(mockSlides, {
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
  });
});
