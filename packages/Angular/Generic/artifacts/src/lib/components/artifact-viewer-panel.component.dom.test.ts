import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TestBed } from '@angular/core/testing';
import { MJArtifactSlideoverComponent } from './mj-artifact-slideover/mj-artifact-slideover.component';
import { MJArtifactSlideoverService } from '../services/mj-artifact-slideover.service';
import type { CompositeKey, IEntityDataProvider, IMetadataProvider, IRunViewProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { ConversationEngine, type ConversationScope, MJArtifactEntity, MJArtifactVersionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ArtifactFileService } from '../services/artifact-file.service';
import { ArtifactIconService } from '../services/artifact-icon.service';
import { renderComponentFixture, query, queryAll, text, capture, StubEmptyStateComponent, overlayQuery, overlayQueryAll, clearOverlayContainers } from '@memberjunction/ng-test-utils';
import { MJButtonDirective, MJMenuComponent, MJMenuItemComponent, MJMenuTriggerDirective } from '@memberjunction/ng-ui-components';
import { PublishArtifactToPageDialogComponent } from './publish-artifact-to-page/publish-artifact-to-page-dialog.component';
import { ArtifactViewerPanelComponent } from './artifact-viewer-panel.component';
import type { ArtifactExportOption, ArtifactNavigationAnchor, ArtifactSelectionAnchor, ArtifactViewerTab, ArtifactViewerViewMode, NavigationRequest, PreVerifiedFrozenSnapshotEntry } from './base-artifact-viewer.component';
import type { InteractiveFormApplyResult } from '../services/interactive-form-apply.service';
import { DocumentCollaborationService, type LivingReportScheduleSummary } from '../services/document-collaboration.service';
import { ArtifactVersionCompareComponent } from './version-diff/artifact-version-compare.component';
import { ArtifactTransferDialogComponent } from './office-transfer/artifact-transfer-dialog.component';
import { OpenHtmlInSandboxedWindow, SanitizeHtmlForSandboxedFrame } from '../utils/html-sandbox.util';

/**
 * DOM coverage for <mj-artifact-viewer-panel> — the artifact viewer with header, version selector and
 * plugin/code/markdown content (~8×). Content loading (ngOnInit) is stubbed and the plugin/editor
 * children are stubbed; these cover the panel chrome driven by public state: the loading state, the
 * error state, the header (title, version, close → closed), and the showHeader gate.
 */

@Component({ standalone: true, selector: 'mj-artifact-type-plugin-viewer', template: '<div data-testid="plugin-viewer-stub" [attr.data-readonly]="readonly"></div>' })
class PluginViewerStub {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() artifactTypeName = '';
  @Input() DriverClass: string | null = null;
  @Input() artifactVersion: MJArtifactVersionEntity | null = null;
  @Input() IsHistoricalVersion = false;
  @Input() contentType = '';
  @Input() readonly = false;
  @Input() ShowToolbar = true;
  @Input() VisibleVersionNumbers: ReadonlyArray<number> | null = null;
  @Input() PreVerifiedFrozenSnapshots: Record<string, PreVerifiedFrozenSnapshotEntry> | null = null;
  @Input('ViewMode') SyncViewMode: ArtifactViewerViewMode | null = null;
  @Input() NavigationAnchor: ArtifactNavigationAnchor | null = null;
  @Input() CanRunGeneration: boolean | null = null;
  @Output() applyFormRequested = new EventEmitter<InteractiveFormApplyResult>();
  @Output() navigationRequest = new EventEmitter<NavigationRequest>();
  @Output() openEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
  @Output() pluginLoaded = new EventEmitter<boolean>();
  @Output() tabsChanged = new EventEmitter<ArtifactViewerTab[]>();
  @Output() ContentCommitted = new EventEmitter<string>();
  @Output() SelectionChanged = new EventEmitter<ArtifactSelectionAnchor>();
  @Output() GenerationRequested = new EventEmitter<unknown>();
  @Output() Published = new EventEmitter<unknown>();
}
@Component({ standalone: true, selector: 'mj-code-editor', template: '' })
class CodeEditorStub { @Input() language = ''; @Input() lineWrapping = false; @Input() readonly = false; @Input() value = ''; }
@Component({ standalone: true, selector: 'mj-markdown', template: '' })
class MarkdownStub { @Input() data = ''; @Input() enableCollapsibleHeadings = false; @Input() enableHtml = false; @Input() enableLineNumbers = false; @Input() enableSmartypants = false; }

function stubEntity<T extends object>(fields: Partial<T>): T {
  return Object.assign(Object.create(null) as T, fields);
}

const CHILDREN = [FormsModule, PublishArtifactToPageDialogComponent, PluginViewerStub, CodeEditorStub, MarkdownStub, StubEmptyStateComponent, ArtifactVersionCompareComponent, ArtifactTransferDialogComponent, MJMenuComponent, MJMenuItemComponent, MJMenuTriggerDirective];
const ARTIFACT = stubEntity<MJArtifactEntity>({ Name: 'Q3 Report', Description: 'Quarterly numbers' });
const VERSION = stubEntity<MJArtifactVersionEntity>({ ID: 'v1', VersionNumber: 2 });

interface State { isLoading?: boolean; error?: string | null; artifact?: MJArtifactEntity | null; allVersions?: MJArtifactVersionEntity[]; selectedVersionNumber?: number; artifactVersion?: MJArtifactVersionEntity | null; activeTab?: string; driverClass?: string | null; displayMarkdown?: string | null; displayHtml?: string | null; activeLivingReportSchedule?: LivingReportScheduleSummary | null; showLivingReportModal?: boolean }
function render(state: State = {}, inputs: Record<string, string | number | boolean | object | null | undefined> = {}) {
  vi.spyOn(ArtifactViewerPanelComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
  return renderComponentFixture(ArtifactViewerPanelComponent, {
    imports: CHILDREN,
    declarations: [ArtifactViewerPanelComponent],
    providers: [
      { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      { provide: ArtifactFileService, useValue: fileServiceStub },
    ],
    inputs: { artifactId: 'a1', ...inputs },
    setup: (c) => {
      c.isLoading = state.isLoading ?? false;
      c.error = state.error ?? null;
      c.artifact = state.artifact ?? ARTIFACT;
      c.allVersions = state.allVersions ?? [VERSION];
      c.selectedVersionNumber = state.selectedVersionNumber ?? 2;
      if (state.artifactVersion !== undefined) c.artifactVersion = state.artifactVersion;
      if (state.activeTab) c.activeTab = state.activeTab;
      if (state.driverClass !== undefined) {
        (Object.assign(c) as { artifactTypeDriverClass: string | null }).artifactTypeDriverClass = state.driverClass;
      }
      if (state.displayMarkdown !== undefined) c.displayMarkdown = state.displayMarkdown;
      if (state.displayHtml !== undefined) c.DisplayHtml = state.displayHtml;
      if (state.activeLivingReportSchedule !== undefined) c.ActiveLivingReportSchedule = state.activeLivingReportSchedule;
      if (state.showLivingReportModal !== undefined) c.ShowLivingReportModal = state.showLivingReportModal;
    },
  });
}

const fileServiceStub = {
  GetDownloadUrl: vi.fn(async () => 'https://storage.example/exam.csv'),
  getDownloadUrl: vi.fn(async () => 'https://storage.example/exam.csv'),
  dataUrlToArrayBuffer: (dataUrl: string) => Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (c) => c.charCodeAt(0)).buffer,
  dataUrlToObjectUrl: () => 'blob:stub',
};

afterEach(() => {
  vi.restoreAllMocks();
  clearOverlayContainers();
});

function openMoreActions(fixture: ReturnType<typeof render>): void {
  (query(fixture, '[data-testid="panel-more-actions-btn"]') as HTMLButtonElement).click();
  fixture.detectChanges();
  expect(overlayQuery('.panel-actions-menu')).not.toBeNull();
}

describe('ArtifactViewerPanelComponent (DOM) — no viewer plugin fallback', () => {
  const csvVersion = stubEntity<MJArtifactVersionEntity>({
    ID: 'v-csv', VersionNumber: 1, ContentMode: 'Text', MimeType: 'text/csv', FileName: 'exam.csv',
    Content: `data:text/csv;base64,${btoa('Number,Question\n1,What is a quorum?')}`,
  });
  const csvArtifact = stubEntity<MJArtifactEntity>({ Name: 'exam.csv', Type: 'CSV' });

  it('shows a file card with a Download action for a type with no plugin, instead of an empty pane', () => {
    const f = render({ artifact: csvArtifact, allVersions: [csvVersion], selectedVersionNumber: 1, artifactVersion: csvVersion, activeTab: 'display', driverClass: null });
    expect(query(f, '[data-testid="file-fallback"]')).not.toBeNull();
    expect(text(f, '.file-fallback-name')).toContain('exam.csv');
    expect(query(f, '.file-fallback button')).not.toBeNull();
  });

  it('is not shown when a plugin exists', () => {
    const f = render({ artifact: csvArtifact, allVersions: [csvVersion], selectedVersionNumber: 1, artifactVersion: csvVersion, activeTab: 'display', driverClass: 'SomePlugin' });
    expect(query(f, '[data-testid="file-fallback"]')).toBeNull();
  });

  it('is not shown when extracted markdown is available', () => {
    const f = render({ artifact: csvArtifact, allVersions: [csvVersion], selectedVersionNumber: 1, artifactVersion: csvVersion, activeTab: 'display', driverClass: null, displayMarkdown: '# extracted' });
    expect(query(f, '[data-testid="file-fallback"]')).toBeNull();
  });
});

describe('ArtifactViewerPanelComponent (DOM)', () => {
  it('shows the loading state while loading', () => {
    expect(query(render({ isLoading: true }), '.loading-state')).not.toBeNull();
  });

  it('shows the error empty-state when a load error occurred', () => {
    const f = render({ isLoading: false, error: 'Failed to load artifact' });
    expect(query(f, 'mj-empty-state')).not.toBeNull();
  });

  it('renders the header with the artifact display name', () => {
    const f = render({ isLoading: false });
    expect(query(f, '.panel-header')).not.toBeNull();
    expect(text(f, '.panel-header h3')).toContain('Q3 Report');
  });

  it('projects slideover title, history and controls onto the real panel header with no second row', () => {
    vi.spyOn(ArtifactViewerPanelComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    const f = renderComponentFixture(MJArtifactSlideoverComponent, {
      imports: [...CHILDREN, MJButtonDirective],
      declarations: [MJArtifactSlideoverComponent, ArtifactViewerPanelComponent],
      providers: [
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
        { provide: ArtifactFileService, useValue: fileServiceStub },
      ],
    });
    const service = TestBed.inject(MJArtifactSlideoverService);
    service.Open({ ArtifactID: 'brief', Title: 'Brief', CanShare: true });
    f.detectChanges();
    (query(f, '[data-testid="panel-more-actions-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(overlayQuery('[data-testid="guest-share-btn"]')).not.toBeNull();
    for (const selector of ['.save-to-collection-btn', '.share-btn', '.analyze-btn']) {
      expect(overlayQuery(selector)).toBeNull();
    }
    (query(f, '[data-testid="panel-more-actions-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    service.NavigateToLink({ Type: 'artifact', ArtifactID: 'report', Title: 'Report' });
    f.detectChanges();
    expect(queryAll(f, '.mj-artifact-slideover-drawer header')).toHaveLength(1);
    expect(text(f, '.panel-header h3')).toBe('Report');
    expect(query(f, '.panel-header [data-testid="artifact-slideover-readonly-badge"]')).not.toBeNull();
    expect(query(f, '.panel-header [data-testid="artifact-slideover-maximize-btn"]')).not.toBeNull();
    expect(query(f, '.panel-header .maximize-btn')).toBeNull();
    expect(query(f, '.panel-header .close-btn')).toBeNull();
    const styles = Array.from(document.querySelectorAll('style'), el => el.textContent).join('');
    expect(styles).toMatch(/\.mj-artifact-slideover-body[^{}]*\{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*mj-artifact-host/);
    (query(f, '.panel-header [data-testid="artifact-slideover-back-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(text(f, '.panel-header h3')).toBe('Brief');
    (query(f, '.panel-header [data-testid="artifact-slideover-close-btn"]') as HTMLButtonElement).click();
    expect(service.IsOpen).toBe(false);
  });

  it('keeps a long title in one 48px row and preserves the full version description in Details', () => {
    const description = 'A detailed financial narrative. '.repeat(30);
    const version = stubEntity<MJArtifactVersionEntity>({ Name: 'Report '.repeat(60), Description: description });
    const f = render({
      artifact: stubEntity<MJArtifactEntity>({ Name: 'Report' }),
      artifactVersion: version,
      activeTab: 'details',
    });
    expect(queryAll(f, '.panel-header')).toHaveLength(1);
    expect(query(f, '.header-description')).toBeNull();
    expect(query(f, 'h3')?.getAttribute('title')).toContain(description);
    expect(text(f, '.details-content')).toContain(description.trim());
    expect(getComputedStyle(query(f, '.panel-header')!).height).toBe('48px');
    expect(getComputedStyle(query(f, '.panel-title')!).textOverflow).toBe('ellipsis');
    expect(getComputedStyle(query(f, '.tab-navigation')!).height).toBe('32px');
    const styles = Array.from(document.querySelectorAll('style'), el => el.textContent).join('');
    expect(styles).toMatch(/\.artifact-viewer-panel[^{}]*\{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*mj-artifact-host/);
    expect(styles).toContain('@container mj-artifact-host (max-width: 780px)');
  });

  it('groups secondary actions in the More menu and routes sharing through the existing output', () => {
    const f = render({}, { canShare: true, HasConnectedDriveLink: true });
    const shares = capture(f.componentInstance.ShareRequested);
    capture(f.componentInstance.SaveToCollectionRequested);
    capture(f.componentInstance.ConnectedDriveSyncRequested);
    f.detectChanges();
    expect(query(f, '.panel-header-right .share-btn')).toBeNull();
    openMoreActions(f);
    expect(overlayQuery('.save-to-collection-btn')).not.toBeNull();
    expect(overlayQuery('[data-testid="connected-drive-push-btn"]')).not.toBeNull();
    expect(overlayQuery('[data-testid="connected-drive-pull-btn"]')).not.toBeNull();
    expect(overlayQuery('[data-testid="guest-share-btn"]')).not.toBeNull();
    expect(overlayQuery('.analyze-btn')).toBeNull();
    (overlayQuery('.share-btn') as HTMLElement).click();
    f.detectChanges();
    expect(shares).toEqual(['a1']);
    expect(overlayQuery('.panel-actions-menu')).toBeNull();
  });

  it('keeps Export to Drive available for hosts even without plugin formats and uses the displayed version', () => {
    const f = render({ selectedVersionNumber: 3 });
    const versions = capture(f.componentInstance.ExportToDriveRequested);
    f.componentRef.setInput('ShowDriveExport', true);
    f.detectChanges();
    (query(f, '.export-btn') as HTMLButtonElement).click();
    f.detectChanges();
    (overlayQuery('[data-testid="full-canvas-export-drive-btn"]') as HTMLElement).click();
    expect(versions).toEqual([3]);
  });

  it('shows the selected version number in the version selector', () => {
    expect(text(render({ isLoading: false, selectedVersionNumber: 2 }), '.version-label')).toBe('v2');
  });

  it('hides the header when showHeader is false', () => {
    expect(query(render({ isLoading: false }, { showHeader: false }), '.panel-header')).toBeNull();
  });

  it('emits closed when the close button is clicked', () => {
    const f = render({ isLoading: false }, { showCloseButton: true });
    const out = capture(f.componentInstance.closed);
    (query(f, '.close-btn') as HTMLElement).click();
    expect(out.length).toBe(1);
  });
});

// ─── Versions in a conversation scope ───────────────────────────────────────────────────────────

const CONVERSATION_ID = '11111111-1111-1111-1111-111111111111';
const BRANCH_ID = '22222222-2222-2222-2222-222222222222';
const SCOPE: ConversationScope = {
  ConversationID: CONVERSATION_ID,
  BranchID: BRANCH_ID,
  Branches: [{ ID: BRANCH_ID, ConversationID: CONVERSATION_ID, ParentBranchID: null, ForkFromSequence: 2, Name: null }],
};

interface VersionRow { ID: string; ArtifactID: string; VersionNumber: number; Name: string | null; Content: string; __mj_CreatedAt: Date }
interface LinkRow { ID: string; ConversationDetailID: string; ArtifactVersionID: string; Direction: 'Input' | 'Output' }
type LoadSeam = { loadArtifact: (targetVersionNumber?: number) => Promise<void> };
type ReloadSeam = { loadCollectionAssociations: () => Promise<void>; loadLinksData: () => Promise<void> };

interface ProviderOptions {
  BeforeVersionLoad?: (id: string) => Promise<void>;
  /** Every version of the artifact, when the scoped list holds fewer. Defaults to the listed rows. */
  EveryVersion?: VersionRow[];
  /** Fails a whole batch, as the API's clause screen does, when one filter in it reads the Artifact Versions base view. */
  ScreenBaseViewReads?: boolean;
  /** Rejects the batch that carries the collection and link queries. */
  ThrowOnChildBatch?: boolean;
}

function versionRows(numbers: number[]): VersionRow[] {
  return [...numbers]
    .sort((a, b) => b - a)
    .map((n) => ({ ID: `ver-${n}`, ArtifactID: 'a1', VersionNumber: n, Name: null, Content: '{}', __mj_CreatedAt: new Date('2026-10-01') }));
}

/**
 * A provider whose RunViews returns `rows` for the MJ: Artifact Versions list (and `EveryVersion`
 * for its ID-only read), `links` for MJ: Conversation Detail Artifacts and nothing else, and records
 * every batch and every single RunView. GetEntityObject hands back load-only stubs for the artifact
 * and its versions; any other record fails to load.
 */
function versionsProvider(
  rows: VersionRow[],
  links: LinkRow[] = [],
  options: ProviderOptions = {}
): { Provider: IMetadataProvider; Batches: RunViewParams[][]; Singles: RunViewParams[] } {
  const batches: RunViewParams[][] = [];
  const singles: RunViewParams[] = [];
  const toResult = <T>(results: T[]): RunViewResult<T> =>
    Object.assign(Object.create(null) as RunViewResult<T>, {
      Success: true, Results: results, RowCount: results.length, TotalRowCount: results.length,
    });
  const refused = (): RunViewResult =>
    Object.assign(Object.create(null) as RunViewResult, {
      Success: false, Results: [], RowCount: 0, TotalRowCount: 0,
      ErrorMessage: "Invalid ExtraFilter: entity 'MJ: Artifact Versions' is row-level-security filtered for you",
    });
  const readsProtectedBaseView = (p: RunViewParams) =>
    /vwArtifactVersions|vwConversationDetails/i.test(String(p.ExtraFilter ?? ''));
  const fakeProvider = Object.assign(Object.create(null) as IMetadataProvider, {
    CurrentUser: { ID: 'test-user-id' },
    Entities: [],
    Roles: [],
    EntityByName: () => undefined,
    RunView: async (p: RunViewParams) => {
      singles.push(p);
      return options.ScreenBaseViewReads && readsProtectedBaseView(p) ? refused() : toResult([]);
    },
    RunViews: async (list: RunViewParams[]) => {
      batches.push(list);
      if (options.ScreenBaseViewReads && list.some(readsProtectedBaseView)) {
        return list.map(refused);
      }
      if (options.ThrowOnChildBatch && list.some((p) => p.EntityName === 'MJ: Collection Artifacts')) {
        throw new Error('network down');
      }
      return list.map((p) => {
        if (p.EntityName === 'MJ: Artifact Versions') {
          return toResult(options.EveryVersion ?? rows);
        }
        if (p.EntityName === 'MJ: Conversation Details') {
          return toResult([{ ID: 'detail-1' }]);
        }
        return toResult(p.EntityName === 'MJ: Conversation Detail Artifacts' ? links : []);
      });
    },
    GetEntityObject: async (entityName: string) => {
      if (entityName === 'MJ: Artifacts') {
        return { ID: 'a1', Name: 'Q3 Report', Description: null, Type: null, Load: async () => true };
      }
      const version: Partial<VersionRow> & { Load: (id: string) => Promise<boolean> } = {
        Load: async (id: string) => {
          await options.BeforeVersionLoad?.(id);
          const row = rows.find((r) => r.ID === id);
          if (row) Object.assign(version, row);
          return !!row;
        },
      };
      return version;
    },
  });
  return { Provider: fakeProvider, Batches: batches, Singles: singles };
}

async function renderLoaded(
  numbers: number[],
  inputs: Record<string, string | number | boolean | object | null | undefined>,
  targetVersionNumber?: number,
  links: LinkRow[] = [],
  options: ProviderOptions = {},
) {
  vi.spyOn(ArtifactViewerPanelComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
  const { Provider, Batches, Singles } = versionsProvider(versionRows(numbers), links, options);
  const f = renderComponentFixture(ArtifactViewerPanelComponent, {
    imports: CHILDREN,
    declarations: [ArtifactViewerPanelComponent],
    providers: [
      { provide: MJNotificationService, useValue: {} },
      { provide: ArtifactFileService, useValue: fileServiceStub },
      { provide: ArtifactIconService, useValue: { getArtifactIcon: () => 'fa-file' } },
    ],
    inputs: { artifactId: 'a1', Provider, ...inputs },
  });
  await (Object.assign(f.componentInstance) as LoadSeam).loadArtifact(targetVersionNumber);
  f.detectChanges();
  return { f, Batches, Singles };
}

function dropdownLabels(f: ReturnType<typeof renderComponentFixture<ArtifactViewerPanelComponent>>): string[] {
  f.componentInstance.ShowVersionDropdown = true;
  f.componentRef.changeDetectorRef.markForCheck();
  f.detectChanges();
  return queryAll(f, '.version-option .version-number').map((el) => el.textContent?.trim() ?? '');
}

describe('ArtifactViewerPanelComponent — versions in a conversation scope', () => {
  it('reads versions with ArtifactID and scopes via first-class MJ: Conversation Details RunView without base-view subqueries', async () => {
    const { Batches } = await renderLoaded([1, 2, 4], { Scope: SCOPE, viewContext: 'conversation' }, undefined, [], {
      ScreenBaseViewReads: true,
    });
    expect(Batches[0][0].EntityName).toBe('MJ: Artifact Versions');
    expect(Batches[0][0].ExtraFilter).toBe("ArtifactID='a1'");
    expect(Batches[0][1].EntityName).toBe('MJ: Conversation Details');
    expect(Batches[0][1].ExtraFilter).toBe(ConversationEngine.ScopeFilter(SCOPE));
    expect(Batches[0][1].Fields).toEqual(['ID']);
  });

  it('reads every version of the artifact without a scope', async () => {
    const { Batches } = await renderLoaded([1, 2, 3], { viewContext: 'conversation' });
    expect(Batches[0]).toHaveLength(1);
    expect(Batches[0][0].ExtraFilter).toBe("ArtifactID='a1'");
  });

  it('reads the collection and link rows of every version of the artifact, and filters out sibling-branch versions in memory', async () => {
    const offBranchLink: LinkRow = {
      ID: 'cda-off',
      ConversationDetailID: 'other-branch-detail',
      ArtifactVersionID: 'ver-3',
      Direction: 'Output',
    };
    const { f, Batches } = await renderLoaded([1, 2, 4], { Scope: SCOPE, viewContext: 'conversation' }, undefined, [offBranchLink], {
      EveryVersion: versionRows([1, 2, 3, 4]),
    });
    expect(Batches[0].map((p) => p.EntityName)).toEqual(['MJ: Artifact Versions', 'MJ: Conversation Details']);
    expect(Batches[0][0].ExtraFilter).toBe("ArtifactID='a1'");
    expect(Batches[0][1].ExtraFilter).toBe(ConversationEngine.ScopeFilter(SCOPE));
    expect(Batches[1].map((p) => p.EntityName)).toEqual(['MJ: Collection Artifacts', 'MJ: Conversation Detail Artifacts']);
    expect(Batches[1][0].ExtraFilter).toBe("ArtifactVersionID IN ('ver-4','ver-3','ver-2','ver-1')");
    expect(Batches[1][1].ExtraFilter).toBe("ArtifactVersionID IN ('ver-4','ver-3','ver-2','ver-1')");
    expect(f.componentInstance.AllVersions.map((v) => v.ID)).toEqual(['ver-4', 'ver-2', 'ver-1']);
  });

  it('labels a version that follows a gap with the visible version before it', async () => {
    const { f } = await renderLoaded([1, 2, 4], { Scope: SCOPE, viewContext: 'conversation' });
    expect(dropdownLabels(f)).toEqual(['v4 · from v2', 'v2', 'v1']);
  });

  it('labels consecutive versions with their number only', async () => {
    const { f } = await renderLoaded([1, 2, 3], { Scope: SCOPE, viewContext: 'conversation' });
    expect(dropdownLabels(f)).toEqual(['v3', 'v2', 'v1']);
  });

  it('does not label gaps without a scope', async () => {
    const { f } = await renderLoaded([1, 2, 4], { viewContext: 'conversation' });
    expect(dropdownLabels(f)).toEqual(['v4', 'v2', 'v1']);
  });

  it('shows the newest visible version and a notice when the requested version is not visible', async () => {
    const { f } = await renderLoaded([1, 2, 4], { Scope: SCOPE, viewContext: 'conversation' }, 3);
    expect(f.componentInstance.SelectedVersionNumber).toBe(4);
    expect(f.componentInstance.artifactVersion?.ID).toBe('ver-4');
    expect(f.componentInstance.ScopeNotice).toBe('Version 3 is on another branch; showing v4.');
    expect(text(f, '.scope-notice')).toBe('Version 3 is on another branch; showing v4.');
  });

  it('shows the requested version without a notice when it is visible', async () => {
    const { f } = await renderLoaded([1, 2, 4], { Scope: SCOPE, viewContext: 'conversation' }, 2);
    expect(f.componentInstance.SelectedVersionNumber).toBe(2);
    expect(f.componentInstance.ScopeNotice).toBeNull();
    expect(query(f, '.scope-notice')).toBeNull();
  });

  it('clears the notice on the next load', async () => {
    const { f } = await renderLoaded([1, 2, 4], { Scope: SCOPE, viewContext: 'conversation' }, 3);
    expect(f.componentInstance.ScopeNotice).not.toBeNull();
    await (Object.assign(f.componentInstance) as LoadSeam).loadArtifact(2);
    f.detectChanges();
    expect(f.componentInstance.ScopeNotice).toBeNull();
    expect(query(f, '.scope-notice')).toBeNull();
  });

  it('ignores the scope in collection context', async () => {
    const { f, Batches } = await renderLoaded([1, 2, 4], { Scope: SCOPE, viewContext: 'collection' }, 3);
    expect(Batches[0][0].ExtraFilter).toBe("ArtifactID='a1'");
    expect(f.componentInstance.SelectedVersionNumber).toBe(4);
    expect(f.componentInstance.ScopeNotice).toBeNull();
    expect(f.componentInstance.PluginVisibleVersionNumbers).toBeNull();
  });

  it('shows a version whose only link from the path is an Input link, without a notice or error', async () => {
    // An attachment's version is linked to its message with Direction='Input' only; the scoped read returns it.
    const inputLink: LinkRow = { ID: 'cda-1', ConversationDetailID: 'detail-1', ArtifactVersionID: 'ver-1', Direction: 'Input' };
    const { f, Batches } = await renderLoaded([1], { Scope: SCOPE, viewContext: 'conversation' }, 1, [inputLink]);
    expect(Batches[0][0].ExtraFilter).toBe("ArtifactID='a1'");
    expect(Batches[0][1].EntityName).toBe('MJ: Conversation Details');
    expect(f.componentInstance.error).toBeNull();
    expect(f.componentInstance.ScopeNotice).toBeNull();
    expect(f.componentInstance.SelectedVersionNumber).toBe(1);
    expect(f.componentInstance.artifactVersion?.ID).toBe('ver-1');
    expect(query(f, '.scope-notice')).toBeNull();
    expect(queryAll(f, 'mj-empty-state').map((el) => el.getAttribute('title'))).not.toContain("Couldn't load artifact");
  });

  it('reports that no version is on the current path when all versions belong to sibling branches', async () => {
    const offBranchLink: LinkRow = {
      ID: 'cda-off',
      ConversationDetailID: 'other-branch-detail',
      ArtifactVersionID: 'ver-3',
      Direction: 'Output',
    };
    const { f } = await renderLoaded([3], { Scope: SCOPE, viewContext: 'conversation' }, 3, [offBranchLink]);
    expect(f.componentInstance.error).toBe('No version of this artifact is on the current path.');
    expect(queryAll(f, 'mj-empty-state').map((el) => el.getAttribute('title'))).toContain("Couldn't load artifact");
  });

  it('keeps the latest visible revision out of a newer sibling branch’s live room', async () => {
    const links: LinkRow[] = [
      { ID: 'off-path', ConversationDetailID: 'sibling', ArtifactVersionID: 'ver-3', Direction: 'Output' },
      { ID: 'on-path', ConversationDetailID: 'detail-1', ArtifactVersionID: 'ver-2', Direction: 'Output' },
    ];
    const { f } = await renderLoaded([1, 2], {
      Scope: SCOPE, viewContext: 'conversation', DriverClass: 'MarkdownArtifactViewerPlugin',
    }, 2, links, { EveryVersion: versionRows([1, 2, 3]) });
    expect(f.componentInstance.SelectedVersionNumber).toBe(2);
    expect(f.componentInstance.IsHistoricalVersion).toBe(true);
    const viewer = f.debugElement.query(el => el.componentInstance instanceof PluginViewerStub);
    expect(viewer.injector.get(PluginViewerStub).IsHistoricalVersion).toBe(true);
  });

  it('shows a saved revision and rejoins the latest version on the return trip', async () => {
    const { f } = await renderLoaded([1, 2], { viewContext: 'conversation', canEdit: true });
    const panel = f.componentInstance;
    const [latest, previous] = panel.AllVersions;
    expect(panel.IsHistoricalVersion).toBe(false);
    await panel.SelectVersion(previous);
    expect(text(f, '.version-label')).toBe('v1');
    expect(panel.artifactVersion?.ID).toBe(previous.ID);
    expect(panel.IsHistoricalVersion).toBe(true);
    await panel.SelectVersion(latest);
    expect(text(f, '.version-label')).toBe('v2');
    expect(panel.IsHistoricalVersion).toBe(false);
  });

  it('ignores an older response after selecting the cached live version again', async () => {
    let finishLoad!: () => void;
    const delayed = new Promise<void>(resolve => { finishLoad = resolve; });
    const { f } = await renderLoaded([1, 2], { viewContext: 'conversation' }, 2, [], {
      BeforeVersionLoad: id => id === 'ver-1' ? delayed : Promise.resolve(),
    });
    const panel = f.componentInstance;
    const [latest, previous] = panel.AllVersions;
    const pending = panel.SelectVersion(previous);
    expect(panel.SelectedVersionNumber).toBe(2);
    await panel.SelectVersion(latest);
    finishLoad();
    await pending;
    expect(panel.artifactVersion?.ID).toBe(latest.ID);
    expect(panel.SelectedVersionNumber).toBe(2);
    expect(panel.IsHistoricalVersion).toBe(false);
  });

  it('hands the visible version numbers to the viewer plugin with a scope', async () => {
    const { f } = await renderLoaded([1, 2, 4], { Scope: SCOPE, viewContext: 'conversation' });
    expect(f.componentInstance.PluginVisibleVersionNumbers).toEqual([4, 2, 1]);
  });

  it('hands no version numbers to the viewer plugin without a scope', async () => {
    const { f } = await renderLoaded([1, 2, 4], { viewContext: 'conversation' });
    expect(f.componentInstance.PluginVisibleVersionNumbers).toBeNull();
  });
});

describe('ArtifactViewerPanelComponent — collection and link rows by version ID', () => {
  const ID_LIST = "ArtifactVersionID IN ('ver-3','ver-2','ver-1')";
  /** The single reads keyed by version ID; the load also reads the selected version's attributes on its own. */
  const childReads = (singles: RunViewParams[]) =>
    singles.filter((p) => p.EntityName === 'MJ: Collection Artifacts' || p.EntityName === 'MJ: Conversation Detail Artifacts');

  it('reads the version list alone, then the collection and link rows by the IDs it returned', async () => {
    const { Batches } = await renderLoaded([1, 2, 3], { viewContext: 'collection' });
    expect(Batches[0].map((p) => p.EntityName)).toEqual(['MJ: Artifact Versions']);
    expect(Batches[1].map((p) => p.EntityName)).toEqual(['MJ: Collection Artifacts', 'MJ: Conversation Detail Artifacts']);
    expect(Batches[1].map((p) => p.ExtraFilter)).toEqual([ID_LIST, ID_LIST]);
    expect(Batches.length).toBe(2);
  });

  it('opens the artifact for a user whose read of Artifact Versions is row-filtered', async () => {
    // The API refuses a client filter that reads the base view of a row-filtered entity, and the refusal fails the whole batch.
    const { f, Batches, Singles } = await renderLoaded([1, 2, 3], { viewContext: 'collection' }, undefined, [], { ScreenBaseViewReads: true });
    expect(f.componentInstance.error).toBeNull();
    expect(f.componentInstance.artifactVersion?.ID).toBe('ver-3');
    expect([...Batches.flat(), ...Singles].map((p) => String(p.ExtraFilter)).filter((filter) => /\bSELECT\b/i.test(filter))).toEqual([]);
  });

  it('reloads the collection and link rows by version ID', async () => {
    const { f, Singles } = await renderLoaded([1, 2, 3], { viewContext: 'collection' });
    const reload = Object.assign(f.componentInstance) as ReloadSeam;
    expect(childReads(Singles)).toEqual([]);
    await reload.loadCollectionAssociations();
    await reload.loadLinksData();
    expect(childReads(Singles).map((p) => p.EntityName)).toEqual(['MJ: Collection Artifacts', 'MJ: Collection Artifacts', 'MJ: Conversation Detail Artifacts']);
    expect(childReads(Singles).map((p) => p.ExtraFilter)).toEqual([ID_LIST, ID_LIST, ID_LIST]);
  });

  it('still opens the artifact when the collection and link batch fails, and reads those rows one entity at a time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { f, Singles } = await renderLoaded([1, 2, 3], { viewContext: 'collection' }, undefined, [], { ThrowOnChildBatch: true });
    expect(f.componentInstance.error).toBeNull();
    expect(f.componentInstance.artifactVersion?.ID).toBe('ver-3');
    expect(childReads(Singles).map((p) => p.EntityName).sort()).toEqual(['MJ: Collection Artifacts', 'MJ: Collection Artifacts', 'MJ: Conversation Detail Artifacts']);
    expect(childReads(Singles).map((p) => p.ExtraFilter)).toEqual([ID_LIST, ID_LIST, ID_LIST]);
  });
});

describe('ArtifactViewerPanelComponent (DOM) — Export menu', () => {
  type PluginViewerLike = { GetExportOptions: () => ArtifactExportOption[]; RunExport: (key: string) => Promise<void> };
  const QUERY_OPTIONS: ArtifactExportOption[] = [
    { Key: 'excel', Label: 'Excel (.xlsx)', Icon: 'fa-solid fa-file-excel', Group: 'Results' },
    { Key: 'csv', Label: 'CSV (.csv)', Icon: 'fa-solid fa-file-csv', Group: 'Results' },
    { Key: 'sql', Label: 'SQL (.sql)', Icon: 'fa-solid fa-database', Group: 'Query' },
  ];
  function renderWithPlugin(plugin: PluginViewerLike, notification = { CreateSimpleNotification: vi.fn() }) {
    vi.spyOn(ArtifactViewerPanelComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const f = renderComponentFixture(ArtifactViewerPanelComponent, {
      imports: CHILDREN,
      declarations: [ArtifactViewerPanelComponent],
      providers: [{ provide: MJNotificationService, useValue: notification }, { provide: ArtifactFileService, useValue: fileServiceStub }],
      inputs: { artifactId: 'a1' },
      setup: (c) => {
        c.isLoading = false; c.error = null; c.artifact = ARTIFACT; c.allVersions = [VERSION]; c.selectedVersionNumber = 2;
        // The real plugin viewer is stubbed out, so the @ViewChild finds nothing: pin a plugin that supports
        // PDF export before the first render, and ignore the query's own (empty) assignment.
        Object.defineProperty(c, 'PluginViewer', { configurable: true, get: () => plugin, set: () => undefined });
      },
    });
    return { f, notification };
  }

  it('shows no Export button when the plugin offers no export options', () => {
    const { f } = renderWithPlugin({ GetExportOptions: () => [], RunExport: vi.fn(async () => undefined) });
    expect(query(f, '.export-btn')).toBeNull();
  });

  it('shows the Export button, with its menu closed, when the plugin offers export options', () => {
    const { f } = renderWithPlugin({ GetExportOptions: () => QUERY_OPTIONS, RunExport: vi.fn(async () => undefined) });
    expect(query(f, '.export-btn')).not.toBeNull();
    expect(overlayQuery('mj-menu')).toBeNull();
  });

  it('lists the options under their group labels and runs the chosen one', async () => {
    const runExport = vi.fn(async () => undefined);
    const { f } = renderWithPlugin({ GetExportOptions: () => QUERY_OPTIONS, RunExport: runExport });
    (query(f, '.export-btn') as HTMLButtonElement).click();
    f.detectChanges();
    expect(overlayQueryAll('.export-group-label').map((label) => label.textContent?.trim())).toEqual(['Results', 'Query']);
    const items = overlayQueryAll('mj-menu-item') as HTMLElement[];
    expect(items.map((item) => item.querySelector('.export-option-label')?.textContent?.trim())).toEqual(['Excel (.xlsx)', 'CSV (.csv)', 'SQL (.sql)']);
    items[1].click();
    f.detectChanges();
    await f.whenStable();
    expect(runExport).toHaveBeenCalledWith('csv');
    expect(overlayQuery('mj-menu')).toBeNull();
    expect(f.componentInstance.IsExporting).toBe(false);
  });

  it('does not run an unavailable option when the handler is called directly', async () => {
    const runExport = vi.fn(async () => undefined);
    const sheet: ArtifactExportOption = { Key: 'live-sheet', Label: 'Live Sheet', Icon: 'fa-solid fa-table-cells', Group: 'Save as', DisabledReason: 'Save the query first' };
    const { f } = renderWithPlugin({ GetExportOptions: () => [...QUERY_OPTIONS, sheet], RunExport: runExport });
    await f.componentInstance.OnExport(sheet);
    expect(runExport).not.toHaveBeenCalled();
  });

  /** A keydown as a browser sends it: the CDK menu reads the legacy `keyCode`. */
  function key(target: HTMLElement, name: 'ArrowDown'): void {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'keyCode', { value: 40 });
    target.dispatchEvent(event);
  }

  it('moves between the export options with the arrow keys', () => {
    const { f } = renderWithPlugin({ GetExportOptions: () => QUERY_OPTIONS, RunExport: vi.fn(async () => undefined) });
    const trigger = query(f, '.export-btn') as HTMLButtonElement;
    trigger.focus();
    key(trigger, 'ArrowDown');
    f.detectChanges();
    const items = overlayQueryAll('mj-menu-item') as HTMLElement[];
    expect(document.activeElement).toBe(items[0]);
    key(items[0], 'ArrowDown');
    expect(document.activeElement).toBe(items[1]);
  });

  it('lets the keyboard reach an unavailable option and read its reason, but does not run it', async () => {
    const runExport = vi.fn(async () => undefined);
    const options: ArtifactExportOption[] = [
      ...QUERY_OPTIONS,
      { Key: 'live-sheet', Label: 'Live Sheet', Icon: 'fa-solid fa-table-cells', Description: 'Spreadsheet that stays current', Group: 'Save as', DisabledReason: 'Save the query first' },
    ];
    const { f } = renderWithPlugin({ GetExportOptions: () => options, RunExport: runExport });
    const trigger = query(f, '.export-btn') as HTMLButtonElement;
    trigger.focus();
    key(trigger, 'ArrowDown');
    f.detectChanges();
    const items = overlayQueryAll('mj-menu-item') as HTMLElement[];
    for (const item of items.slice(0, 3)) {
      key(item, 'ArrowDown');
    }
    const sheet = items[3];
    expect(document.activeElement).toBe(sheet);
    expect(sheet.getAttribute('aria-disabled')).toBe('true');
    expect(sheet.querySelector('.export-option-desc')?.textContent?.trim()).toBe('Save the query first');
    sheet.click();
    f.detectChanges();
    await f.whenStable();
    expect(runExport).not.toHaveBeenCalled();
  });

  it('reports a failed export and re-enables the button', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { f, notification } = renderWithPlugin({ GetExportOptions: () => QUERY_OPTIONS, RunExport: vi.fn(async () => { throw new Error('query failed'); }) });
    await f.componentInstance.OnExport(QUERY_OPTIONS[0]);
    expect(notification.CreateSimpleNotification).toHaveBeenCalledWith(expect.stringContaining('Could not export Excel (.xlsx)'), 'error', 5000);
    expect(f.componentInstance.IsExporting).toBe(false);
  });
});

describe('ArtifactViewerPanelComponent (DOM) — Version Compare entry in version selector', () => {
  it('surfaces "Compare Versions…" at the bottom of the version dropdown without cluttering tabs', async () => {
    const { f } = await renderLoaded([1, 2, 3], { viewContext: 'conversation' });
    // Tab strip stays clean (no permanent Compare tab)
    expect(f.componentInstance.AllTabs).not.toContain('Compare');

    // Open version selector dropdown
    (query(f, '.version-selector') as HTMLElement).click();
    f.detectChanges();

    const compareTrigger = query(f, '[data-testid="open-version-compare-option"]') as HTMLButtonElement | null;
    expect(compareTrigger).not.toBeNull();
    expect(compareTrigger?.textContent?.trim()).toContain('Compare Versions…');

    // Click Compare Versions -> defaults to immediate predecessor v2 -> v3
    compareTrigger!.click();
    await f.whenStable();
    f.detectChanges();

    expect(f.componentInstance.IsCompareMode).toBe(true);
    expect(f.componentInstance.CompareBaseVersionNumber).toBe(2);
    expect(f.componentInstance.CompareTargetVersionNumber).toBe(3);
    expect(text(f, '.version-label')).toBe('v2 → v3');
    expect(query(f, '[data-testid="artifact-version-compare-workspace"]')).not.toBeNull();

    // Exit Compare returns immediately to normal Display mode
    (query(f, '[data-testid="exit-compare-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.IsCompareMode).toBe(false);
    expect(text(f, '.version-label')).toBe('v3');
  });
});

describe('ArtifactViewerPanelComponent (DOM) — default read-only security (B3) & MAX(VersionNumber) commit (B5)', () => {
  it('defaults canEdit to false, passes readonly=true to plugin viewer, and blocks OnPluginContentCommitted when canEdit is omitted', async () => {
    const markdownArtifact = stubEntity<MJArtifactEntity>({ Name: 'Q3 Report', Description: 'Quarterly numbers', Type: 'Markdown' });
    const f = render({
      isLoading: false,
      artifact: markdownArtifact,
      allVersions: [VERSION],
      selectedVersionNumber: 2,
      artifactVersion: VERSION,
      activeTab: 'display',
      driverClass: 'MarkdownArtifactViewerPlugin',
    });

    expect(f.componentInstance.canEdit).toBe(false);
    const stubEl = query(f, '[data-testid="plugin-viewer-stub"]');
    expect(stubEl?.getAttribute('data-readonly')).toBe('true');

    const saveSpy = vi.fn();
    f.componentInstance.CurrentUser = stubEntity<NonNullable<ArtifactViewerPanelComponent['CurrentUser']>>({ ID: 'u-1' });
    f.componentInstance.Provider = stubEntity<IMetadataProvider>({
      GetEntityObject: saveSpy,
    });

    await f.componentInstance.OnPluginContentCommitted('# Blocked edit');
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('queries unscoped MAX(VersionNumber) and honors Save() return value in OnPluginContentCommitted when canEdit=true', async () => {
    const savedRecords: Array<{ VersionNumber: number; Name: string; Content: string }> = [];
    let shouldSaveSucceed = false;

    const mockProvider = stubEntity<IMetadataProvider & IRunViewProvider & IEntityDataProvider>({
      CurrentUser: stubEntity<IMetadataProvider['CurrentUser']>({ ID: 'u-1' }),
      Entities: [],
      Roles: [],
      EntityByName: () => undefined,
      RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifact Versions' && params.MaxRows === 1) {
          return stubEntity<RunViewResult<T>>({
            Success: true,
            Results: [Object.assign(Object.create(null), { ID: 'ver-unscoped-5', VersionNumber: 5 })],
            RowCount: 1,
            TotalRowCount: 1,
          });
        }
        return stubEntity<RunViewResult<T>>({
          Success: true,
          Results: [Object.assign(Object.create(null), { ID: 'v1', VersionNumber: 2 })],
          RowCount: 1,
          TotalRowCount: 1,
        });
      },
      GetEntityObject: async () => {
        const rec = {
          ID: 'ver-new-6',
          ArtifactID: '',
          UserID: '',
          VersionNumber: 0,
          Name: '',
          Content: '',
          LatestResult: { Message: 'Database rejected write' },
          NewRecord: () => undefined,
          Save: async () => {
            if (!shouldSaveSucceed) {
              return false;
            }
            savedRecords.push({
              VersionNumber: rec.VersionNumber,
              Name: rec.Name,
              Content: rec.Content,
            });
            return true;
          },
        };
        return rec;
      },
    });

    const notification = { CreateSimpleNotification: vi.fn() };
    vi.spyOn(ArtifactViewerPanelComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const f = renderComponentFixture(ArtifactViewerPanelComponent, {
      imports: CHILDREN,
      declarations: [ArtifactViewerPanelComponent],
      providers: [
        { provide: MJNotificationService, useValue: notification },
        { provide: ArtifactFileService, useValue: fileServiceStub },
      ],
      inputs: { artifactId: 'a1', canEdit: true, Provider: mockProvider },
      setup: (c) => {
        c.isLoading = false;
        c.error = null;
        c.artifact = stubEntity<MJArtifactEntity>({ ID: 'a1', Name: 'Q3 Report' });
        c.allVersions = [VERSION];
        c.selectedVersionNumber = 2;
        c.artifactVersion = stubEntity<MJArtifactVersionEntity>({ ID: 'v1', VersionNumber: 2, Name: 'Q3 Report' });
        c.CurrentUser = stubEntity<NonNullable<ArtifactViewerPanelComponent['CurrentUser']>>({ ID: 'u-1' });
      },
    });

    // 1. Save() === false -> does NOT advance SelectedVersionNumber and notifies error
    await f.componentInstance.OnPluginContentCommitted('# Failed save');
    expect(f.componentInstance.SelectedVersionNumber).toBe(2);
    expect(savedRecords).toHaveLength(0);
    expect(notification.CreateSimpleNotification).toHaveBeenCalled();

    // 2. Save() === true -> uses dbMax (5) + 1 = v6 instead of local 2 + 1 = v3
    shouldSaveSucceed = true;
    await f.componentInstance.OnPluginContentCommitted('# Succeeded save');
    expect(savedRecords).toHaveLength(1);
    expect(savedRecords[0].VersionNumber).toBe(6);
    expect(f.componentInstance.SelectedVersionNumber).toBe(6);
  });

  it('serializes overlapping OnPluginContentCommitted calls with latest-wins semantics and unique ascending VersionNumbers while preserving Configuration', async () => {
    let highestDbVersion = 5;
    let releaseFirstSave!: () => void;
    const firstSaveGate = new Promise<void>((resolve) => {
      releaseFirstSave = resolve;
    });
    const savedRecords: Array<{ VersionNumber: number; Content: string; Configuration: string | null }> = [];
    let saveCallIndex = 0;

    const mockProvider = stubEntity<IMetadataProvider & IRunViewProvider & IEntityDataProvider>({
      CurrentUser: stubEntity<IMetadataProvider['CurrentUser']>({ ID: 'u-1' }),
      Entities: [],
      Roles: [],
      EntityByName: () => undefined,
      RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifact Versions' && params.MaxRows === 1) {
          return stubEntity<RunViewResult<T>>({
            Success: true,
            Results: [
              Object.assign(Object.create(null), {
                ID: `ver-db-${highestDbVersion}`,
                VersionNumber: highestDbVersion,
              }),
            ],
            RowCount: 1,
            TotalRowCount: 1,
          });
        }
        return stubEntity<RunViewResult<T>>({
          Success: true,
          Results: [Object.assign(Object.create(null), { ID: 'v1', VersionNumber: 2 })],
          RowCount: 1,
          TotalRowCount: 1,
        });
      },
      GetEntityObject: async () => {
        const callNum = ++saveCallIndex;
        const rec: {
          ID: string;
          ArtifactID: string;
          UserID: string;
          VersionNumber: number;
          Name: string;
          Content: string;
          Configuration: string | null;
          NewRecord: () => void;
          Save: () => Promise<boolean>;
        } = {
          ID: `ver-saved-${callNum}`,
          ArtifactID: '',
          UserID: '',
          VersionNumber: 0,
          Name: '',
          Content: '',
          Configuration: null,
          NewRecord: () => undefined,
          Save: async () => {
            if (callNum === 1) {
              await firstSaveGate;
            }
            highestDbVersion = Math.max(highestDbVersion, rec.VersionNumber);
            savedRecords.push({
              VersionNumber: rec.VersionNumber,
              Content: rec.Content,
              Configuration: rec.Configuration,
            });
            return true;
          },
        };
        return rec;
      },
    });

    const notification = { CreateSimpleNotification: vi.fn() };
    const initialConfig = JSON.stringify({
      suggestions: [{ SuggestionID: 'sug-keep', Status: 'Rejected' }],
    });
    vi.spyOn(ArtifactViewerPanelComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const f = renderComponentFixture(ArtifactViewerPanelComponent, {
      imports: CHILDREN,
      declarations: [ArtifactViewerPanelComponent],
      providers: [
        { provide: MJNotificationService, useValue: notification },
        { provide: ArtifactFileService, useValue: fileServiceStub },
      ],
      inputs: { artifactId: 'a1', canEdit: true, Provider: mockProvider },
      setup: (c) => {
        c.isLoading = false;
        c.error = null;
        c.artifact = stubEntity<MJArtifactEntity>({ ID: 'a1', Name: 'Q3 Report' });
        c.allVersions = [VERSION];
        c.selectedVersionNumber = 2;
        c.artifactVersion = stubEntity<MJArtifactVersionEntity>({
          ID: 'v1',
          VersionNumber: 2,
          Name: 'Q3 Report',
          Configuration: initialConfig,
        });
        c.CurrentUser = stubEntity<NonNullable<ArtifactViewerPanelComponent['CurrentUser']>>({ ID: 'u-1' });
      },
    });

    // Trigger three overlapping commits while the first save is paused mid-flight
    const p1 = f.componentInstance.OnPluginContentCommitted('# Edit 1');
    const p2 = f.componentInstance.OnPluginContentCommitted('# Edit 2 (superseded)');
    const p3 = f.componentInstance.OnPluginContentCommitted('# Edit 3 (latest)');

    releaseFirstSave();
    await Promise.all([p1, p2, p3]);

    // First save writes v6 (# Edit 1), then latest-wins drains v7 (# Edit 3) — zero duplicate VersionNumbers!
    expect(savedRecords.map((r) => r.VersionNumber)).toEqual([6, 7]);
    expect(savedRecords.map((r) => r.Content)).toEqual(['# Edit 1', '# Edit 3 (latest)']);
    expect(savedRecords[0].Configuration).toContain('sug-keep');
    expect(savedRecords[1].Configuration).toContain('sug-keep');
    expect(f.componentInstance.SelectedVersionNumber).toBe(7);
  });

  it('F-7: reports a version conflict instead of silently discarding a user edit when a newer visible version has different content, and adopts it only on exact content match', async () => {
    let newestDbContent = '{"agentUpdate":"v3-from-agent"}';
    const saveSpy = vi.fn().mockResolvedValue(true);

    const mockProvider = stubEntity<IMetadataProvider & IRunViewProvider & IEntityDataProvider>({
      CurrentUser: stubEntity<IMetadataProvider['CurrentUser']>({ ID: 'u-1' }),
      Entities: [],
      Roles: [],
      EntityByName: () => undefined,
      RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifact Versions' && params.MaxRows === 1) {
          return stubEntity<RunViewResult<T>>({
            Success: true,
            Results: [Object.assign(Object.create(null), { ID: 'v3-agent', VersionNumber: 3 })],
            RowCount: 1,
            TotalRowCount: 1,
          });
        }
        return stubEntity<RunViewResult<T>>({
          Success: true,
          Results: [
            Object.assign(Object.create(null), { ID: 'v3-agent', VersionNumber: 3 }),
            Object.assign(Object.create(null), { ID: 'v1', VersionNumber: 2 }),
          ],
          RowCount: 2,
          TotalRowCount: 2,
        });
      },
      GetEntityObject: async () => ({
        ID: 'v3-agent',
        VersionNumber: 3,
        Content: newestDbContent,
        Configuration: null,
        NewRecord: () => undefined,
        Load: async (id: string) => {
          return id === 'v3-agent';
        },
        Save: saveSpy,
      }),
    });

    const notification = { CreateSimpleNotification: vi.fn() };
    vi.spyOn(ArtifactViewerPanelComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const f = renderComponentFixture(ArtifactViewerPanelComponent, {
      imports: CHILDREN,
      declarations: [ArtifactViewerPanelComponent],
      providers: [
        { provide: MJNotificationService, useValue: notification },
        { provide: ArtifactFileService, useValue: fileServiceStub },
      ],
      inputs: { artifactId: 'a1', canEdit: true, Provider: mockProvider },
      setup: (c) => {
        c.isLoading = false;
        c.error = null;
        c.artifact = stubEntity<MJArtifactEntity>({ ID: 'a1', Name: 'Media Spec', Type: 'Video Production' });
        c.allVersions = [VERSION];
        c.selectedVersionNumber = 2;
        c.artifactVersion = stubEntity<MJArtifactVersionEntity>({
          ID: 'v1',
          VersionNumber: 2,
          Name: 'Media Spec',
          Content: '{"initial":"v2"}',
        });
        c.CurrentUser = stubEntity<NonNullable<ArtifactViewerPanelComponent['CurrentUser']>>({ ID: 'u-1' });
      },
    });

    const savedEvents = capture(f.componentInstance.VersionSaved);

    // 1. User commits edit that differs from agent-created v3 -> conflict reported, NOT silently adopted
    await f.componentInstance.OnPluginContentCommitted('{"userEdit":"local-change"}');
    f.detectChanges();

    expect(saveSpy).not.toHaveBeenCalled();
    expect(savedEvents).toHaveLength(0);
    expect(f.componentInstance.SelectedVersionNumber).toBe(2);
    expect(f.componentInstance.VersionConflictMessage).toContain('v3');
    expect(query(f, '[data-testid="panel-version-conflict-banner"]')).not.toBeNull();
    expect(query(f, '[data-testid="panel-version-conflict-reload-btn"]')).not.toBeNull();
    expect(notification.CreateSimpleNotification).toHaveBeenCalledWith(
      expect.stringContaining('v3'),
      'warning',
      6000,
    );

    // 2. Self-saving plugin already saved exact matching content -> adopts v3 cleanly without conflict
    newestDbContent = '{"selfSavedPluginContent":true}';
    // Clear internal cache entry from step 1 so loadVersionContent reloads the matching content
    (f.componentInstance as unknown as { fullVersionCache: Map<string, MJArtifactVersionEntity> })
      .fullVersionCache.clear();
    await f.componentInstance.OnPluginContentCommitted('{"selfSavedPluginContent":true}');
    f.detectChanges();

    expect(saveSpy).not.toHaveBeenCalled();
    expect(f.componentInstance.VersionConflictMessage).toBeNull();
    expect(f.componentInstance.SelectedVersionNumber).toBe(3);
    expect(savedEvents).toHaveLength(1);
    expect(savedEvents[0].VersionNumber).toBe(3);
  });

  it('P0-19: OnPrintDisplayContent isolates DisplayMarkdown in sandbox="allow-modals allow-scripts" iframe with CSP nonce and without document.write or window.open', () => {
    const windowOpenSpy = vi.spyOn(window, 'open');
    const f = render({
      displayHtml: null,
      displayMarkdown: '<script>alert(1)</script><img src=x onerror=alert(2)>',
      activeTab: 'display',
    });

    f.componentInstance.OnPrintDisplayContent();

    expect(windowOpenSpy).not.toHaveBeenCalled();
    const iframe = document.body.querySelector('iframe[sandbox="allow-modals allow-scripts"]') as HTMLIFrameElement | null;
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('sandbox')).toBe('allow-modals allow-scripts');
    expect(iframe?.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe?.srcdoc).toContain('Content-Security-Policy');
    expect(iframe?.srcdoc).toContain("script-src 'nonce-");
    expect(iframe?.srcdoc).toContain("connect-src 'none'");
    expect(iframe?.srcdoc).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(iframe?.srcdoc).not.toContain('<script>alert(1)</script>');
    iframe?.remove();
  });

  it('P0-19: SanitizeHtmlForSandboxedFrame strips scripts, meta refresh, base, style, SVG set/animate, and active URIs; OpenHtmlInSandboxedWindow uses noopener,noreferrer', () => {
    const malicious =
      '<meta http-equiv="refresh" content="0;url=https://evil.test">' +
      '<base href="https://evil.test">' +
      '<style>body{background:url(javascript:alert(1))}</style>' +
      '<svg><set attributeName="onmouseover" to="alert(1)"/><animate href="javascript:alert(1)"/></svg>' +
      '<img src="data:image/svg+xml;base64,PHN2Zz4=" onclick="alert(1)" />' +
      '<a href="javascript:alert(1)">Click</a><p>Safe text</p>';

    const clean = SanitizeHtmlForSandboxedFrame(malicious);
    expect(clean).not.toMatch(/<meta/i);
    expect(clean).not.toMatch(/<base/i);
    expect(clean).not.toMatch(/<style/i);
    expect(clean).not.toMatch(/<set\b/i);
    expect(clean).not.toMatch(/<animate/i);
    expect(clean).not.toMatch(/onclick=/i);
    expect(clean).not.toContain('data:image/svg+xml');
    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('<p>Safe text</p>');

    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sandbox-preview');
    expect(OpenHtmlInSandboxedWindow('<p>Hi</p>', 'Preview')).toBe(true);
    expect(openSpy).toHaveBeenCalledWith('blob:sandbox-preview', '_blank', 'noopener,noreferrer');
    expect(createUrlSpy).toHaveBeenCalled();
  });

  it('CopyGuestShareUrl awaits clipboard promise and notifies error on rejection', async () => {
    const notification = { CreateSimpleNotification: vi.fn() };
    vi.spyOn(ArtifactViewerPanelComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    const f = renderComponentFixture(ArtifactViewerPanelComponent, {
      imports: CHILDREN,
      declarations: [ArtifactViewerPanelComponent],
      providers: [
        { provide: MJNotificationService, useValue: notification },
        { provide: ArtifactFileService, useValue: fileServiceStub },
      ],
      inputs: { artifactId: 'a1' },
    });

    const writeText = vi.fn().mockRejectedValueOnce(new Error('NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    await f.componentInstance.CopyGuestShareUrl('https://app.example.com/share/tkt-1');
    expect(writeText).toHaveBeenCalledWith('https://app.example.com/share/tkt-1');
    expect(notification.CreateSimpleNotification).toHaveBeenCalledWith(
      expect.stringContaining('permission denied'),
      'error',
      3500,
    );
  });

  it('resolves guest plugin via explicit [DriverClass] and passes PreVerifiedFrozenSnapshots, ViewMode, NavigationAnchor, and SelectionChanged', () => {
    const snapshots: Record<string, PreVerifiedFrozenSnapshotEntry> = {
      'tbl-1': { Verified: true, FrozenByUserName: 'Alice Reviewer', FrozenAt: '2026-11-15T12:00:00Z' },
    };
    const anchor: ArtifactNavigationAnchor = { Sheet: 'sheet-1', Range: 'B2:C5' };
    const f = render(
      {
        isLoading: false,
        artifact: stubEntity<MJArtifactEntity>({ ID: 'art-guest-1', Name: 'Shared Model' }),
        allVersions: [VERSION],
        selectedVersionNumber: 2,
        artifactVersion: VERSION,
        activeTab: 'display',
        driverClass: null,
      },
      {
        DriverClass: 'SpreadsheetArtifactViewerPlugin',
        PreVerifiedFrozenSnapshots: snapshots,
        ViewMode: 'diff',
        NavigationAnchor: anchor,
      },
    );

    expect(f.componentInstance.HasPlugin).toBe(true);
    expect(query(f, '[data-testid="file-fallback"]')).toBeNull();
    const pluginStubEl = f.debugElement.query((el) => el.componentInstance instanceof PluginViewerStub);
    expect(pluginStubEl).not.toBeNull();
    const stub = pluginStubEl.componentInstance as PluginViewerStub;
    expect(stub.DriverClass).toBe('SpreadsheetArtifactViewerPlugin');
    expect(stub.PreVerifiedFrozenSnapshots).toEqual(snapshots);
    expect(stub.SyncViewMode).toBe('diff');
    expect(stub.NavigationAnchor).toEqual(anchor);

    const emittedSelections = capture(f.componentInstance.SelectionChanged);
    stub.SelectionChanged.emit({ domain: 'spreadsheet', sheet: 'sheet-1', range: 'D10' });
    expect(emittedSelections).toEqual([{ domain: 'spreadsheet', sheet: 'sheet-1', range: 'D10' }]);
  });

  it('hides Living Report refresh & schedule controls on read-only views', () => {
    const readOnly = render(
      {
        isLoading: false,
        artifact: stubEntity<MJArtifactEntity>({ ID: 'art-lr-ro', Name: 'Quarterly Brief' }),
        allVersions: [VERSION],
        selectedVersionNumber: 1,
        artifactVersion: VERSION,
        activeTab: 'display',
        driverClass: 'MarkdownArtifactViewerPlugin',
      },
      { canEdit: false, DriverClass: 'MarkdownArtifactViewerPlugin' },
    );
    expect(query(readOnly, '[data-testid="panel-more-actions-btn"]')).toBeNull();
    expect(overlayQuery('[data-testid="living-report-refresh-btn"]')).toBeNull();
    expect(overlayQuery('[data-testid="living-report-schedule-btn"]')).toBeNull();
  });

  it('shows Living Report refresh, badge, and schedule modal on editable Docs/Slides/Sheets', () => {
    const editable = render(
      {
        isLoading: false,
        artifact: stubEntity<MJArtifactEntity>({ ID: 'art-lr-edit', Name: 'Quarterly Brief' }),
        allVersions: [VERSION],
        selectedVersionNumber: 1,
        artifactVersion: VERSION,
        activeTab: 'display',
        driverClass: 'MarkdownArtifactViewerPlugin',
        activeLivingReportSchedule: {
          ScheduleID: 'sched-99',
          Name: 'Daily Executive Brief',
          CronExpression: '0 0 8 * * *',
          Timezone: 'Asia/Tokyo',
          Status: 'Active',
          Enabled: true,
          ForceSaveIfUnchanged: false,
          RunCount: 2,
          SuccessCount: 2,
          FailureCount: 0,
          IsCallerScheduleOwner: true,
          CanDelete: true,
        },
        showLivingReportModal: true,
      },
      { canEdit: true, DriverClass: 'MarkdownArtifactViewerPlugin' },
    );
    openMoreActions(editable);
    expect(overlayQuery('[data-testid="living-report-refresh-btn"]')).not.toBeNull();
    expect(overlayQuery('[data-testid="living-report-schedule-btn"]')).not.toBeNull();
    expect(overlayQuery('[data-testid="living-report-status-badge"]')?.textContent).toContain('Scheduled');
    expect(query(editable, '[data-testid="living-report-schedule-modal"]')).not.toBeNull();
    expect(query(editable, '[data-testid="living-report-remove-btn"]')).not.toBeNull();
    expect(editable.componentInstance.LivingReportTimezoneOptions).toContain('Asia/Tokyo');
  });

  it('hides Living Report controls on Frozen guest snapshot views even if canEdit=true', () => {
    const guestView = render(
      {
        isLoading: false,
        artifact: stubEntity<MJArtifactEntity>({ ID: 'art-lr-guest', Name: 'Quarterly Brief' }),
        allVersions: [VERSION],
        selectedVersionNumber: 1,
        artifactVersion: VERSION,
        activeTab: 'display',
        driverClass: 'MarkdownArtifactViewerPlugin',
      },
      {
        canEdit: true,
        DriverClass: 'MarkdownArtifactViewerPlugin',
        PreVerifiedFrozenSnapshots: { b1: { Verified: true } },
      },
    );
    expect(query(guestView, '[data-testid="panel-more-actions-btn"]')).toBeNull();
    expect(overlayQuery('[data-testid="living-report-refresh-btn"]')).toBeNull();
    expect(overlayQuery('[data-testid="living-report-schedule-btn"]')).toBeNull();
  });

  it('OnRefreshLivingArtifactNow reloads target version, advances token, and emits VersionSaved', async () => {
    const refreshSpy = vi
      .spyOn(DocumentCollaborationService.prototype, 'RefreshLivingArtifactNow')
      .mockResolvedValue({
        HandledByServer: true,
        Success: true,
        Changed: true,
        SavedNewVersion: true,
        ArtifactVersionID: 'ver-2',
        VersionNumber: 2,
        DiffSummary: 'ARR updated 500 -> 750',
        HighlightLines: ['ARR -> 750'],
      });

    const fixture = render(
      {
        isLoading: false,
        artifact: stubEntity<MJArtifactEntity>({ ID: 'art-lr-emit', Name: 'ARR Report' }),
        allVersions: [VERSION],
        selectedVersionNumber: 1,
        artifactVersion: VERSION,
        activeTab: 'display',
        driverClass: 'MarkdownArtifactViewerPlugin',
      },
      { canEdit: true, DriverClass: 'MarkdownArtifactViewerPlugin' },
    );
    const comp = fixture.componentInstance;
    comp.artifactId = 'art-lr-emit';

    const emitted: Array<{ ArtifactID: string; VersionID?: string; VersionNumber?: number }> = [];
    const sub = comp.VersionSaved.subscribe((evt) => emitted.push(evt));

    const internal = Object.assign(comp) as {
      artifactLoadToken: number;
      loadArtifact: (versionNumber?: number) => Promise<void>;
    };
    vi.spyOn(internal, 'loadArtifact').mockImplementation(async (versionNumber?: number) => {
      // Simulate real loadArtifact incrementing the private artifactLoadToken once
      internal.artifactLoadToken += 1;
      comp.selectedVersionNumber = versionNumber ?? 2;
      comp.artifactVersion = stubEntity<MJArtifactVersionEntity>({ ID: 'ver-2', VersionNumber: 2 });
    });

    await comp.OnRefreshLivingArtifactNow();
    sub.unsubscribe();

    expect(refreshSpy).toHaveBeenCalledWith(
      'art-lr-emit',
      expect.objectContaining({ ForceSaveIfUnchanged: false }),
      undefined,
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual(
      expect.objectContaining({
        ArtifactID: 'art-lr-emit',
        VersionID: 'ver-2',
        VersionNumber: 2,
      }),
    );
    expect(comp.LivingReportRefreshing).toBe(false);
  });
});

describe('Page publication eligibility', () => {
  it('pins the selected version and hides the command in guest or read-only contexts', () => {
    const user = { ID: 'user', IsActive: true, Type: 'User' };
    const artifact = stubEntity<MJArtifactEntity>({ ID: 'a1', Name: 'Report', Type: 'Markdown Document' });
    const version = stubEntity<MJArtifactVersionEntity>({ ID: 'selected', ArtifactID: 'a1', VersionNumber: 2 });
    const f = render({ artifact, artifactVersion: version }, { CurrentUser: user, canEdit: true, canShare: true });
    const panel = f.componentInstance;
    expect(panel.CanPublishToPage).toBe(true);
    panel.OpenPagePublisher();
    panel.artifactVersion = stubEntity<MJArtifactVersionEntity>({ ID: 'other', ArtifactID: 'a1', VersionNumber: 3 });
    expect(panel.PageSource?.VersionID).toBe('selected');
    panel.canShare = false;
    expect(panel.CanPublishToPage).toBe(false);
    panel.canShare = true;
    panel.CanEdit = false;
    expect(panel.CanPublishToPage).toBe(false);
    panel.CanEdit = true;
    panel.PreVerifiedFrozenSnapshots = {};
    expect(panel.CanPublishToPage).toBe(false);
    panel.PreVerifiedFrozenSnapshots = null;
    Object.assign(user, { IsMagicLinkAnonymous: true });
    expect(panel.CanPublishToPage).toBe(false);
    f.destroy();
  });
});
