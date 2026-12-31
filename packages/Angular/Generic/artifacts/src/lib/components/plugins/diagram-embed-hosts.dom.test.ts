import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EntityInfo,
  type CompositeKey,
  type IMetadataProvider,
  type IRunViewProvider,
  UserInfo,
} from '@memberjunction/core';
import {
  BuildBlockIdentityBinding,
  BuildFrozenSnapshotCacheKey,
  ComputeFrozenSnapshotHash,
  ExtractSafeZipArchive,
  ProjectDiagramForFreeze,
  SetFrozenSnapshotSigningSecret,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import {
  ArtifactPermissionEngine,
  DocumentLiveBlockEngine,
  MJArtifactVersionEntity,
  MJUserViewEntityExtended,
  SlideDeckEngine,
  SpreadsheetEngine,
  UserInfoEngine,
  type SlideDeckSpec,
} from '@memberjunction/core-entities';
import type { DiagramDocument } from '@memberjunction/diagram-core';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { MJChartsModule } from '@memberjunction/ng-charts';
import { ComposerModule } from '@memberjunction/ng-composer';
import { CommentComposerComponent, CommentMentionTextComponent } from '@memberjunction/ng-base-forms';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { ArtifactEmbedFrameComponent } from '../artifact-embed-frame/artifact-embed-frame.component';
import { StubUniversalEmbedPickerComponent } from '../artifact-embed-frame/embed-test-stubs';
import { DocumentCollaborationService } from '../../services/document-collaboration.service';
import { DocumentImportExportService } from '../../services/document-import-export.service';
import { SlideDeckExportService } from '../../services/slide-deck-export.service';
import { MarkdownArtifactViewerComponent } from './markdown-artifact-viewer.component';
import { SlideDeckArtifactViewerComponent } from './slide-deck-artifact-viewer.component';
import { SpreadsheetArtifactViewerComponent } from './spreadsheet-artifact-viewer.component';
import { SlideMiniatureComponent } from '../slides/slide-miniature.component';
import { MjContextMenuComponent } from '../context-menu/mj-context-menu.component';
import { ArtifactAgentPresenceBarComponent } from '../presence/artifact-agent-presence-bar.component';
import { ArtifactCommandPaletteComponent } from './artifact-command-palette.component';
import { ArtifactAgentRegionIndicatorComponent } from '../presence/artifact-agent-region-indicator.component';

const TEST_SERVER_SECRET = 'icf-real-host-viewer-hmac-secret-at-least-32-utf8-bytes-2026!';
const HOST_DOC_ID = '11111111-1111-4111-8111-111111111111';
const HOST_DECK_ID = '22222222-2222-4222-8222-222222222222';
const HOST_SHEET_ID = '33333333-3333-4333-8333-333333333333';
const DIAG_ID = '44444444-4444-4444-8444-444444444444';
const DIAG_VER_ID = '55555555-5555-4555-8555-555555555555';
const WF_ID = '66666666-6666-4666-8666-666666666666';
const WF_VER_ID = '77777777-7777-4777-8777-777777777777';

@Component({
  standalone: true,
  selector: 'mj-markdown',
  template: `<div class="stub-mj-markdown">{{ Data ?? data }}</div>`,
})
class StubMarkdownComponent {
  @Input() Data: string | null = null;
  @Input() data: string | null = null;
  @Input() EnableCollapsibleHeadings = false;
  @Input() EnableLineNumbers = false;
  @Input() EnableHighlight = false;
  @Input() EnableSmartypants = false;
  @Input() EnableHtml = false;
  @Input() EnableCodeCopy = false;
  @Input() EnableHeadingIds = false;
}

@Component({
  standalone: true,
  selector: 'mj-entity-viewer',
  template: `<div data-testid="stub-entity-viewer"></div>`,
})
class StubEntityViewerComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() Entity: EntityInfo | null = null;
  @Input() ViewEntity: MJUserViewEntityExtended | null = null;
  @Input() ViewTypeID: string | null = null;
  @Input() ViewTypeConfigs: unknown = null;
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
  selector: 'mj-query-viewer',
  template: `<div data-testid="stub-query-viewer"></div>`,
})
class StubQueryViewerComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() QueryId: string | null = null;
  @Input() MappedParameters: unknown = null;
  @Input() AutoRun = false;
  @Input() ShowToolbar = false;
  @Input() PersistState = false;
  @Input() PersistParameters = false;
  @Output() QueryStart = new EventEmitter<void>();
  @Output() QueryError = new EventEmitter<Error>();
  @Output() QueryComplete = new EventEmitter<unknown>();
  @Output() EntityLinkClick = new EventEmitter<unknown>();
}

@Component({
  standalone: true,
  selector: 'mj-react-component',
  template: `<div data-testid="stub-react-component"></div>`,
})
class StubReactComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() component: unknown = null;
  @Input() ComponentProps: Record<string, unknown> = {};
  @Output() OpenEntityRecord = new EventEmitter<unknown>();
}

@Component({
  standalone: true,
  selector: 'mj-artifact-type-plugin-viewer',
  template: `<div data-testid="stub-plugin-viewer">{{ ArtifactTypeName || artifactTypeName }}</div>`,
})
class StubPluginViewerComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() artifactVersion: MJArtifactVersionEntity | null = null;
  @Input() artifactTypeName = '';
  @Input() ArtifactTypeName = '';
  @Input() DriverClass?: string;
  @Input() AncestorArtifactIDs?: ReadonlySet<string> | null = null;
  @Input() readonly = true;
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
  @Output() navigationRequest = new EventEmitter<unknown>();
  @Output() ContentCommitted = new EventEmitter<string>();
}

@Component({
  standalone: true,
  selector: 'mj-xlsx-preview',
  template: `<div data-testid="xlsx-preview-stub"></div>`,
})
class StubXlsxPreviewComponent {
  @Input() ArrayBuffer: ArrayBuffer | null = null;
}

function makeMultiPageIcfDiagram(): DiagramDocument {
  return {
    SchemaVersion: 2,
    ID: 'icf-multi-page-diag',
    Title: 'ICF Standards Architecture',
    Direction: 'horizontal',
    DefaultRouting: 'orthogonal',
    Pages: [
      { ID: 'page-summary', Name: 'Summary', Order: 0 },
      { ID: 'page-audit', Name: 'Audit Trail', Order: 1 },
    ],
    Layers: [
      { ID: 'layer-1', PageID: 'page-summary', Name: 'Summary Layer', Order: 0, Visible: true, Locked: false },
      { ID: 'layer-2', PageID: 'page-audit', Name: 'Audit Layer', Order: 0, Visible: true, Locked: false },
    ],
    Groups: [],
    Nodes: [
      {
        ID: 'n-summary-card',
        Kind: 'card',
        Label: 'SENTINEL_HOST_CARD_LABEL',
        Status: 'error',
        AccentColor: '#dc2626',
        Position: { X: 40, Y: 40 },
        Size: { Width: 240, Height: 120 },
        Ports: [],
        Card: {
          Kind: 'EntityView',
          ViewID: '99999999-9999-4999-8999-999999999999',
          EntityName: 'ICF: Sponsorships',
          ValueField: 'ConfidentialAmount',
          Display: 'kpi',
        },
        PageID: 'page-summary',
        LayerID: 'layer-1',
        Data: { Amount: 'SENTINEL_HOST_KPI_VALUE' },
      },
      {
        ID: 'n-summary-safe',
        Kind: 'process',
        Label: 'Claire Dubois Summary Gate',
        Position: { X: 320, Y: 40 },
        Size: { Width: 220, Height: 80 },
        Ports: [],
        PageID: 'page-summary',
        LayerID: 'layer-1',
      },
      {
        ID: 'n-audit-card',
        Kind: 'card',
        Label: 'SENTINEL_AUDIT_CARD_LABEL',
        Position: { X: 40, Y: 40 },
        Size: { Width: 240, Height: 120 },
        Ports: [],
        Card: {
          Kind: 'EntityView',
          ViewID: '99999999-9999-4999-8999-999999999999',
          EntityName: 'ICF: Audit Log',
          ValueField: 'RestrictedScore',
          Display: 'kpi',
        },
        PageID: 'page-audit',
        LayerID: 'layer-2',
      },
      {
        ID: 'n-audit-safe',
        Kind: 'process',
        Label: 'ICF Non-First-Page Audit Checkpoint',
        Position: { X: 320, Y: 40 },
        Size: { Width: 240, Height: 80 },
        Ports: [],
        PageID: 'page-audit',
        LayerID: 'layer-2',
      },
    ],
    Edges: [],
    Annotations: [],
  };
}

function makeIcfWorkflowDraft() {
  const draft = CreateWorkflowDraft({ Name: 'ICF Blind Jury Flow', Description: 'SENTINEL_WF_DESC_HOST' });
  draft.StepsByID = {
    'step-intake': {
      Name: 'Blind Intake Seal',
      StepType: 'Prompt',
      StartingStep: true,
      Sequence: 1,
      PromptText: 'SENTINEL_WF_PROMPT_HOST',
      ActionInputMapping: { secret: 'SENTINEL_WF_INPUT_HOST' },
      ActionOutputMapping: { out: 'SENTINEL_WF_OUTPUT_HOST' },
      PositionX: 80,
      PositionY: 60,
      Width: 220,
      Height: 80,
    },
    'step-jury': {
      Name: 'Jury Panel Review',
      StepType: 'Human',
      StartingStep: false,
      Sequence: 2,
      PositionX: 80,
      PositionY: 220,
      Width: 220,
      Height: 80,
    },
  };
  draft.PathsByID = {
    'path-1': {
      OriginStepID: 'step-intake',
      DestinationStepID: 'step-jury',
      Priority: 1,
      Sequence: 1,
      Condition: 'SENTINEL_WF_COND_HOST',
    },
  };
  return draft;
}

function signFrozenBlockOnServer(
  leafType: 'Diagram' | 'Workflow',
  blockId: string,
  hostArtifactId: string,
  sourceArtifactId: string,
  sourceVersionId: string,
  pageId: string,
  versionPinnedByFreeze = true,
): DocumentBlockSpec {
  const scene = ProjectDiagramForFreeze(
    leafType === 'Diagram' ? makeMultiPageIcfDiagram() : makeIcfWorkflowDraft(),
    {
      SourceType: leafType,
      SourceArtifactID: sourceArtifactId,
      SourceVersionID: sourceVersionId,
      PageID: pageId,
      Appearance: 'light',
    },
  );
  const baseSpec: DocumentBlockSpec = {
    BlockID: blockId,
    Kind: 'Artifact',
    Mode: 'Frozen',
    Title: leafType === 'Diagram' ? 'ICF Standards Architecture' : 'ICF Blind Jury Flow',
    ArtifactID: sourceArtifactId,
    ArtifactType: leafType,
    VersionID: sourceVersionId,
    PageID: scene.PageID,
    EmbedMode: 'Link',
    EmbedDisplayMode: 'snapshot',
  };
  const snapBase: FrozenBlockSnapshot = {
    FrozenAt: '2026-12-29T12:00:00.000Z',
    FrozenByUserID: 'user-owner',
    FrozenByUserName: 'Claire Owner',
    Columns: [],
    Rows: [],
    TotalRowCount: 0,
    ArtifactContentSnapshot: JSON.stringify(scene),
    ArtifactTypeSnapshot: leafType,
    SecurityWarningAcknowledged: true,
    EmbedDisplayMode: 'snapshot',
    VersionPinnedByFreeze: versionPinnedByFreeze,
    Binding: BuildBlockIdentityBinding(baseSpec, hostArtifactId),
  };
  const hash = ComputeFrozenSnapshotHash(snapBase, TEST_SERVER_SECRET);
  return {
    ...baseSpec,
    FrozenSnapshot: {
      ...snapBase,
      SnapshotContentHash: hash,
    },
  };
}

function createBrowserMockProvider(
  user: UserInfo,
  handlers: {
    verifyOnServer: (specJson: string, hostArtifactId: string) => boolean;
    freezeOnServer?: (specJson: string, hostArtifactId: string) => DocumentBlockSpec;
    canEdit?: boolean;
  },
): IMetadataProvider & IRunViewProvider {
  const runViewSpy = vi.fn(async () => ({ Success: true, Results: [] }));
  return {
    CurrentUser: user,
    Entities: [],
    EntityByName: () => undefined,
    RunView: runViewSpy,
    RunViews: vi.fn(async (batch: unknown[]) => batch.map(() => ({ Success: true, Results: [] }))),
    ExecuteGQL: vi.fn(async (query: string, vars: Record<string, unknown>) => {
      if (query.includes('ResolveArtifactPermissions')) {
        const artifactId = String(vars['artifactId'] ?? '');
        return {
          ResolveArtifactPermissions: {
            ArtifactID: artifactId,
            CanRead: true,
            CanEdit: Boolean(handlers.canEdit),
            CanDelete: false,
            CanShare: false,
            Source: handlers.canEdit ? 'Owner' : 'Delegate',
            Reason: '',
          },
        };
      }
      if (query.includes('VerifyFrozenBlockSnapshot')) {
        const ok = handlers.verifyOnServer(String(vars['specJson'] ?? ''), String(vars['hostArtifactId'] ?? ''));
        return { VerifyFrozenBlockSnapshot: { Valid: ok, SnapshotVerified: ok } };
      }
      if (query.includes('FreezeDocumentLiveBlock') && handlers.freezeOnServer) {
        const updated = handlers.freezeOnServer(String(vars['specJson'] ?? ''), String(vars['hostArtifactId'] ?? ''));
        return {
          FreezeDocumentLiveBlock: {
            Success: true,
            UpdatedSpecJSON: JSON.stringify(updated),
          },
        };
      }
      return {};
    }),
  } as unknown as IMetadataProvider & IRunViewProvider;
}

function makeArtifactVersion(id: string, artifactId: string, name: string, content: string): MJArtifactVersionEntity {
  const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
  Object.defineProperties(ver, {
    ID: { value: id, enumerable: true },
    ArtifactID: { value: artifactId, enumerable: true },
    Name: { value: name, enumerable: true },
    VersionNumber: { value: 1, enumerable: true },
    ContentMode: { value: 'Text', enumerable: true },
    Configuration: { value: null, enumerable: true },
    Content: { value: content, enumerable: true },
  });
  return ver;
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('Real Docs, Slides & Sheets viewers mounted with real ArtifactEmbedFrameComponent (F-1, F-2, F-7)', () => {
  afterEach(() => {
    SetFrozenSnapshotSigningSecret(null);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('Docs viewer renders frozen Diagram & Workflow through the REAL embed frame with ZERO browser HMAC secret and updates cache key on VersionID/PageID/Host change (F-1)', async () => {
    // Sign on "server", then clear all browser HMAC secrets before mounting the Angular viewer!
    const frozenDiagram = signFrozenBlockOnServer('Diagram', 'blk-doc-diag', HOST_DOC_ID, DIAG_ID, DIAG_VER_ID, 'page-summary');
    const frozenWorkflow = signFrozenBlockOnServer('Workflow', 'blk-doc-wf', HOST_DOC_ID, WF_ID, WF_VER_ID, 'flow');
    SetFrozenSnapshotSigningSecret(null);
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', '');

    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: HOST_DOC_ID,
      CanRead: true,
      CanEdit: false,
      CanDelete: false,
      CanShare: false,
      Source: 'ArtifactPermission',
      Reason: 'Test shared permission',
    });

    const user = Object.assign(new UserInfo(), { ID: 'user-restricted', Name: 'ICF Reader', Email: 'reader@icf.example' });
    const provider = createBrowserMockProvider(user, {
      verifyOnServer: (_specJson, hostId) => hostId === HOST_DOC_ID,
    });

    const markdown = [
      '# ICF Frozen Review Briefing',
      '',
      DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenDiagram),
      '',
      DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenWorkflow),
    ].join('\n');

    const fixture = renderComponentFixture(MarkdownArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        ComposerModule,
        MJButtonDirective,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubMarkdownComponent,
        StubEntityViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
        StubPluginViewerComponent,
        StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [MarkdownArtifactViewerComponent, ArtifactEmbedFrameComponent, MjContextMenuComponent],
      providers: [
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
        { provide: DocumentImportExportService, useValue: {} },
      ],
      inputs: {
        artifactVersion: makeArtifactVersion('doc-ver-1', HOST_DOC_ID, 'ICF Briefing', markdown),
        readonly: true,
        Provider: provider,
      },
    });
    const component = fixture.componentInstance;

    await flushMicrotasks();
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    const svgContainers = hostEl.querySelectorAll('[data-testid="embed-snapshot-diagram-svg"]');
    expect(svgContainers.length).toBe(2);

    const renderedHtml = hostEl.innerHTML;
    expect(renderedHtml).toContain('Claire Dubois Summary Gate');
    expect(renderedHtml).toContain('Restricted card');
    expect(renderedHtml).toContain('Blind Intake Seal');
    expect(renderedHtml).toContain('Jury Panel Review');
    expect(renderedHtml).not.toContain('SENTINEL_HOST_CARD_LABEL');
    expect(renderedHtml).not.toContain('SENTINEL_HOST_KPI_VALUE');
    expect(renderedHtml).not.toContain('SENTINEL_WF_PROMPT_HOST');
    expect(renderedHtml).not.toContain('SENTINEL_WF_INPUT_HOST');

    // Mutating PageID or VersionID MUST bust Docs frozen projection cache and fail closed!
    const validSnap = component.GetFrozenSnapshotForBlock(frozenDiagram);
    expect(validSnap).not.toBeNull();
    const tamperedPage = component.GetFrozenSnapshotForBlock({ ...frozenDiagram, PageID: 'page-audit' });
    expect(tamperedPage).toBeNull();
    const tamperedVersion = component.GetFrozenSnapshotForBlock({
      ...frozenDiagram,
      VersionID: '99999999-9999-4999-8999-999999999999',
    });
    expect(tamperedVersion).toBeNull();
  });

  it('Slides viewer renders frozen Diagram & Workflow through the REAL embed frame with ZERO browser HMAC secret (F-1)', async () => {
    const frozenDiagram = signFrozenBlockOnServer('Diagram', 'blk-slide-diag', HOST_DECK_ID, DIAG_ID, DIAG_VER_ID, 'page-summary');
    const frozenWorkflow = signFrozenBlockOnServer('Workflow', 'blk-slide-wf', HOST_DECK_ID, WF_ID, WF_VER_ID, 'flow');
    SetFrozenSnapshotSigningSecret(null);
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', '');

    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: HOST_DECK_ID,
      CanRead: true,
      CanEdit: false,
      CanDelete: false,
      CanShare: false,
      Source: 'ArtifactPermission',
      Reason: 'Test shared permission',
    });

    const user = Object.assign(new UserInfo(), { ID: 'user-restricted', Name: 'ICF Reader', Email: 'reader@icf.example' });
    const provider = createBrowserMockProvider(user, {
      verifyOnServer: (_specJson, hostId) => hostId === HOST_DECK_ID,
    });

    const baseDeck = SlideDeckEngine.Instance.CreateDefaultDeck('ICF Frozen Slides', HOST_DECK_ID);
    const deck: SlideDeckSpec = {
      ...baseDeck,
      Slides: [
        {
          ...baseDeck.Slides[0],
          Layout: 'Comparison',
          Regions: [
            {
              RegionID: 'reg-diag',
              Label: 'Architecture',
              Kind: 'mj-block',
              MarkdownContent: '',
              BlockSpec: frozenDiagram,
            },
            {
              RegionID: 'reg-wf',
              Label: 'Workflow',
              Kind: 'mj-block',
              MarkdownContent: '',
              BlockSpec: frozenWorkflow,
            },
          ],
        },
      ],
    };

    const fixture = renderComponentFixture(SlideDeckArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubEntityViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
        StubPluginViewerComponent,
        StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [
        SlideDeckArtifactViewerComponent,
        SlideMiniatureComponent,
        ArtifactEmbedFrameComponent,
        MjContextMenuComponent,
      ],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        artifactVersion: makeArtifactVersion(
          'deck-ver-1',
          HOST_DECK_ID,
          'ICF Frozen Slides',
          SlideDeckEngine.Instance.SerializeDeckSpec(deck),
        ),
        readonly: true,
        Provider: provider,
      },
    });

    await flushMicrotasks();
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    const svgContainers = hostEl.querySelectorAll('[data-testid="embed-snapshot-diagram-svg"]');
    expect(svgContainers.length).toBe(2);

    const renderedHtml = hostEl.innerHTML;
    expect(renderedHtml).toContain('Claire Dubois Summary Gate');
    expect(renderedHtml).toContain('Restricted card');
    expect(renderedHtml).toContain('Blind Intake Seal');
    expect(renderedHtml).toContain('Jury Panel Review');
    expect(renderedHtml).not.toContain('SENTINEL_HOST_CARD_LABEL');
    expect(renderedHtml).not.toContain('SENTINEL_WF_PROMPT_HOST');
  });

  it('Sheets viewer freezes a non-first-page Diagram, persists VersionID & PageID, reloads, verifies, renders through the REAL embed frame, and exports verified vector drawings in ExportWorkbookAsXlsx (F-2, F-7)', async () => {
    SetFrozenSnapshotSigningSecret(null);
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', '');

    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: HOST_SHEET_ID,
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: false,
      Source: 'Owner',
      Reason: 'Test owner permission',
    });

    const user = Object.assign(new UserInfo(), { ID: 'user-owner', Name: 'Claire Owner', Email: 'owner@icf.example' });
    const capturedFreezeSpecs: DocumentBlockSpec[] = [];
    const provider = createBrowserMockProvider(user, {
      canEdit: true,
      freezeOnServer: (specJson, hostId) => {
        const incoming = JSON.parse(specJson) as DocumentBlockSpec;
        capturedFreezeSpecs.push(incoming);
        // Server signs the requested non-first page (`page-audit`) using server secret!
        return signFrozenBlockOnServer(
          'Diagram',
          incoming.BlockID,
          hostId,
          incoming.ArtifactID || DIAG_ID,
          DIAG_VER_ID,
          incoming.PageID || 'page-summary',
        );
      },
      verifyOnServer: (specJson, hostId) => {
        const parsed = JSON.parse(specJson) as DocumentBlockSpec;
        return (
          hostId === HOST_SHEET_ID &&
          parsed.PageID === 'page-audit' &&
          parsed.VersionID === DIAG_VER_ID
        );
      },
    });

    // 1. Start with a workbook containing a LIVE non-first-page (`page-audit`) Diagram embed
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('ICF Audit Sheet');
    wb.Worksheets[0].EmbeddedArtifacts.push({
      EmbedID: 'emb-audit-diag',
      Title: 'ICF Audit Trail Diagram',
      ArtifactID: DIAG_ID,
      ArtifactTypeName: 'Diagram',
      DriverClass: 'DiagramArtifactViewerPlugin',
      AnchorCell: 'F2',
      WidthPx: 520,
      HeightPx: 340,
      AllowInlineEdit: false,
      SourceKind: 'artifact',
      TargetID: DIAG_ID,
      PageID: 'page-audit',
      EmbedMode: 'Link',
      DisplayMode: 'live',
    });

    const editFixture = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJChartsModule,
        MJButtonDirective,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubEntityViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
        StubPluginViewerComponent,
        StubUniversalEmbedPickerComponent,
        StubXlsxPreviewComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, ArtifactEmbedFrameComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        artifactVersion: makeArtifactVersion(
          'sheet-ver-1',
          HOST_SHEET_ID,
          'ICF Audit Sheet',
          SpreadsheetEngine.Instance.SerializeWorkbook(wb),
        ),
        readonly: false,
        Provider: provider,
      },
    });
    const editComp = editFixture.componentInstance;
    await flushMicrotasks();
    editFixture.detectChanges();

    // 2. Freeze the non-first-page embed via the real ConfirmFreezeSheetEmbed path
    const targetEmbed = editComp.Workbook.Worksheets[0].EmbeddedArtifacts[0];
    editComp.PromptFreezeSheetEmbed(targetEmbed, false);
    editComp.FreezeSheetEmbedAcknowledged = true;
    await editComp.ConfirmFreezeSheetEmbed();

    // Verify FreezeDocumentLiveBlock received PageID='page-audit' and persisted VersionID + PageID + Mode!
    expect(capturedFreezeSpecs).toHaveLength(1);
    expect(capturedFreezeSpecs[0].PageID).toBe('page-audit');
    expect(targetEmbed.VersionID).toBe(DIAG_VER_ID);
    expect(targetEmbed.ArtifactVersionID).toBe(DIAG_VER_ID);
    expect(targetEmbed.PageID).toBe('page-audit');
    expect(targetEmbed.Mode).toBe('Frozen');
    expect(targetEmbed.DisplayMode).toBe('snapshot');
    expect(targetEmbed.FrozenSnapshot).toBeTruthy();

    const savedJson = editComp.SourceJsonText;
    editFixture.destroy();
    TestBed.resetTestingModule();

    // 3. Reload the saved workbook JSON into a fresh viewer with NO browser HMAC secret and render through REAL embed frame!
    const reloadFixture = renderComponentFixture(
      SpreadsheetArtifactViewerComponent,
      {
        imports: [
          CommonModule,
          FormsModule,
          MJChartsModule,
          MJButtonDirective,
          CommentComposerComponent,
          CommentMentionTextComponent,
          StubEntityViewerComponent,
          StubQueryViewerComponent,
          StubReactComponent,
          StubPluginViewerComponent,
          StubUniversalEmbedPickerComponent,
          StubXlsxPreviewComponent,
          ArtifactAgentPresenceBarComponent,
          ArtifactCommandPaletteComponent,
        ],
        declarations: [SpreadsheetArtifactViewerComponent, ArtifactEmbedFrameComponent, MjContextMenuComponent],
        providers: [
          DocumentCollaborationService,
          { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
        ],
        inputs: {
          artifactVersion: makeArtifactVersion('sheet-ver-2', HOST_SHEET_ID, 'ICF Audit Sheet', savedJson),
          readonly: true,
          Provider: provider,
        },
      },
    );
    const reloadComp = reloadFixture.componentInstance;

    await flushMicrotasks();
    if (!reloadComp.ShowChartsPanel) reloadComp.ToggleChartsPanel();
    reloadFixture.detectChanges();

    const reloadedEmb = reloadComp.Workbook.Worksheets[0].EmbeddedArtifacts[0];
    expect(reloadedEmb.PageID).toBe('page-audit');
    expect(reloadedEmb.VersionID).toBe(DIAG_VER_ID);
    expect(reloadComp.IsSheetEmbedSnapshotVerified(reloadedEmb)).toBe(true);

    const hostEl = reloadFixture.nativeElement as HTMLElement;
    const svgEl = hostEl.querySelector('[data-testid="embed-snapshot-diagram-svg"]');
    expect(svgEl).not.toBeNull();
    expect(hostEl.querySelector('[data-testid="embed-snapshot-fls-blocked"]')).toBeNull();
    const html = svgEl!.innerHTML;
    expect(html).toContain('data-page-id="page-audit"');
    expect(html).toContain('ICF Non-First-Page Audit');
    expect(html).toContain('Checkpoint');
    expect(html).toContain('Restricted card');
    expect(html).not.toContain('Claire Dubois Summary Gate'); // Page 1 content must NOT be captured!
    expect(html).not.toContain('SENTINEL_AUDIT_CARD_LABEL');

    // 4. Production Sheets viewer ExportWorkbookAsXlsx() emits verified OOXML vector drawing parts!
    const exportedBytes = reloadComp.ExportWorkbookAsXlsx();
    const entries = ExtractSafeZipArchive(exportedBytes);
    expect(entries.has('xl/drawings/drawing1.xml')).toBe(true);
    expect(entries.has('xl/drawings/_rels/drawing1.xml.rels')).toBe(true);
    expect(entries.has('xl/media/diagram-vector-1.svg')).toBe(true);
    expect(entries.has('xl/media/diagram-vector-1.png')).toBe(true);
    const exportedSvg = new TextDecoder().decode(entries.get('xl/media/diagram-vector-1.svg')!);
    expect(exportedSvg).toContain('data-page-id="page-audit"');
    expect(exportedSvg).toContain('ICF Non-First-Page Audit');
    expect(exportedSvg).toContain('Checkpoint');
    expect(exportedSvg).toContain('Restricted card');
    expect(exportedSvg).not.toContain('SENTINEL_AUDIT_CARD_LABEL');
  });

  it('Docs viewer re-freezes frozen Diagram after source change, counts only successes in RefreezeAllFrozenBlocks, compares via server ExecuteDocumentLiveBlock + CompareDiagramFrozenScenes, and creates delegated copy for Inline mode (F-3, F-6, F-7)', async () => {
    SetFrozenSnapshotSigningSecret(null);
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', '');
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: HOST_DOC_ID,
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: false,
      Source: 'Owner',
      Reason: 'Test owner permission',
    });

    const user = Object.assign(new UserInfo(), { ID: 'user-owner', Name: 'Claire Owner', Email: 'owner@icf.example' });
    const frozenV1 = signFrozenBlockOnServer('Diagram', 'blk-doc-diag-c3', HOST_DOC_ID, DIAG_ID, DIAG_VER_ID, 'page-summary');
    const frozenFailBlock = signFrozenBlockOnServer('Workflow', 'blk-doc-wf-fail', HOST_DOC_ID, WF_ID, WF_VER_ID, 'flow');

    const updatedDiagramDoc = makeMultiPageIcfDiagram();
    updatedDiagramDoc.Nodes.push({
      ID: 'n-summary-v2',
      Kind: 'process',
      Label: 'Claire Dubois Revised Audit Gate v2',
      Position: { X: 600, Y: 40 },
      Size: { Width: 240, Height: 80 },
      Ports: [],
      PageID: 'page-summary',
      LayerID: 'layer-1',
    });
    const DIAG_VER_2_ID = '55555555-5555-4555-8555-999999999999';
    const liveSceneV2 = ProjectDiagramForFreeze(updatedDiagramDoc, {
      SourceType: 'Diagram',
      SourceArtifactID: DIAG_ID,
      SourceVersionID: DIAG_VER_2_ID,
      PageID: 'page-summary',
      Appearance: 'light',
    });

    const freezeCalls: DocumentBlockSpec[] = [];
    const executeLiveCalls: Array<{ spec: DocumentBlockSpec; hostId: string }> = [];
    const delegatedCopyCalls: Array<Record<string, unknown>> = [];
    const runViewSpy = vi.fn(async (params: { EntityName: string }) => {
      if (params.EntityName === 'MJ: Artifact Versions') {
        return { Success: true, Results: [{ ID: DIAG_VER_2_ID, Content: JSON.stringify(updatedDiagramDoc) }] };
      }
      return { Success: true, Results: [] };
    });

    const provider = {
      CurrentUser: user,
      Entities: [],
      EntityByName: () => undefined,
      RunView: runViewSpy,
      RunViews: vi.fn(async (batch: unknown[]) => batch.map(() => ({ Success: true, Results: [] }))),
      ExecuteGQL: vi.fn(async (query: string, vars: Record<string, unknown>) => {
        if (query.includes('ResolveArtifactPermissions')) {
          return {
            ResolveArtifactPermissions: {
              ArtifactID: String(vars['artifactId'] ?? ''),
              CanRead: true,
              CanEdit: true,
              CanDelete: false,
              CanShare: false,
              Source: 'Owner',
              Reason: '',
            },
          };
        }
        if (query.includes('VerifyFrozenBlockSnapshot')) {
          return { VerifyFrozenBlockSnapshot: { Valid: true, SnapshotVerified: true } };
        }
        if (query.includes('ExecuteDocumentLiveBlock')) {
          const parsed = JSON.parse(String(vars['specJson'] ?? '{}')) as DocumentBlockSpec;
          executeLiveCalls.push({ spec: parsed, hostId: String(vars['hostArtifactId'] ?? '') });
          return {
            ExecuteDocumentLiveBlock: {
              Success: true,
              AccessDenied: false,
              ResultJSON: JSON.stringify({
                BlockID: parsed.BlockID,
                Kind: 'Artifact',
                Mode: 'Live',
                Success: true,
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                ArtifactContent: JSON.stringify(liveSceneV2),
                ArtifactType: 'Diagram',
              }),
            },
          };
        }
        if (query.includes('FreezeDocumentLiveBlock')) {
          const parsed = JSON.parse(String(vars['specJson'] ?? '{}')) as DocumentBlockSpec;
          freezeCalls.push(parsed);
          if (parsed.BlockID === 'blk-doc-wf-fail') {
            return { FreezeDocumentLiveBlock: { Success: false, ErrorMessage: 'Simulated workflow freeze error' } };
          }
          const updatedSpec: DocumentBlockSpec = {
            ...parsed,
            Mode: 'Frozen',
            VersionID: DIAG_VER_2_ID,
            PageID: 'page-summary',
            FrozenSnapshot: {
              FrozenAt: '2026-12-29T13:00:00.000Z',
              FrozenByUserID: user.ID,
              FrozenByUserName: user.Name,
              Columns: [],
              Rows: [],
              TotalRowCount: 0,
              ArtifactContentSnapshot: JSON.stringify(liveSceneV2),
              ArtifactTypeSnapshot: 'Diagram',
              SecurityWarningAcknowledged: true,
              Binding: BuildBlockIdentityBinding(parsed, HOST_DOC_ID),
              SnapshotContentHash: 'hmac-sha256:refrozen',
            },
          };
          return { FreezeDocumentLiveBlock: { Success: true, UpdatedSpecJSON: JSON.stringify(updatedSpec) } };
        }
        if (query.includes('CreateInlineDelegatedArtifact')) {
          delegatedCopyCalls.push(vars);
          return {
            CreateInlineDelegatedArtifact: {
              Success: true,
              ArtifactID: '88888888-8888-4888-8888-888888888888',
              VersionID: '88888888-8888-4888-8888-999999999999',
            },
          };
        }
        return {};
      }),
    } as unknown as IMetadataProvider & IRunViewProvider;

    const md = [
      '# ICF Cycle 3 Verification',
      DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenV1),
      DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenFailBlock),
    ].join('\n\n');

    const fixture = renderComponentFixture(MarkdownArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJChartsModule,
        ComposerModule,
        MJButtonDirective,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubMarkdownComponent,
        StubEntityViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
        StubPluginViewerComponent,
        StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
      ],
      declarations: [MarkdownArtifactViewerComponent, ArtifactEmbedFrameComponent, MjContextMenuComponent],
      providers: [
        DocumentCollaborationService,
        { provide: DocumentImportExportService, useValue: {} },
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      ],
      inputs: {
        artifactVersion: makeArtifactVersion('doc-ver-c3', HOST_DOC_ID, 'ICF Cycle 3 Doc', md),
        readonly: false,
        Provider: provider,
      },
    });
    const comp = fixture.componentInstance;
    await flushMicrotasks();
    fixture.detectChanges();

    // F-6: CompareFrozenBlockWithLive executes server ExecuteDocumentLiveBlock (ZERO local RunView) and detects added node!
    runViewSpy.mockClear();
    await comp.CompareFrozenBlockWithLive(frozenV1);
    expect(executeLiveCalls.length).toBe(1);
    expect(executeLiveCalls[0].hostId).toBe(HOST_DOC_ID);
    expect(executeLiveCalls[0].spec.FrozenSnapshot).toBeUndefined();
    expect(runViewSpy).not.toHaveBeenCalled();

    const drift = comp.GetFrozenDriftComparison('blk-doc-diag-c3');
    expect(drift).toBeDefined();
    expect(drift?.Complete).toBe(true);
    expect(drift?.ErrorMessage).toBeUndefined();
    expect(drift?.AddedRows).toBeGreaterThan(0);
    expect(drift?.LiveRowCount).toBe(liveSceneV2.Nodes.length);
    expect(comp.HasZeroDrift('blk-doc-diag-c3')).toBe(false);

    // F-3: RefreezeAllFrozenBlocks strips stale FrozenSnapshot before FreezeDocumentLiveBlock AND counts ONLY successes!
    await comp.RefreezeAllFrozenBlocks();
    expect(freezeCalls.length).toBe(2);
    expect(freezeCalls[0].FrozenSnapshot).toBeUndefined();
    expect(freezeCalls[0].VersionID).toBeNull();
    expect(comp.StatusBannerMessage).toContain('Re-froze 1 block(s); 1 failed');
    expect(comp.MarkdownContent).toContain('Claire Dubois Revised Audit Gate v2');

    // F-7: Selecting Inline delegated copy calls CreateInlineDelegatedArtifact and stores the NEW child ArtifactID!
    await comp.OnUniversalEmbedSelected({
      Spec: {
        SourceKind: 'artifact',
        TargetId: DIAG_ID,
        VersionId: null,
        DisplayMode: 'live',
        ViewTypeOverride: null,
        TitleOverride: null,
        RefreshPolicy: 'on_open',
      },
      Label: 'Delegated ICF Architecture Copy',
      ArtifactTypeName: 'Diagram',
      EmbedMode: 'Inline',
      PageID: 'page-summary',
    });
    expect(delegatedCopyCalls).toHaveLength(1);
    expect(delegatedCopyCalls[0]['hostArtifactId']).toBe(HOST_DOC_ID);
    expect(delegatedCopyCalls[0]['artifactTypeName']).toBe('Diagram');
    expect(comp.MarkdownContent).toContain('88888888-8888-4888-8888-888888888888');
    expect(comp.MarkdownContent).toContain('"EmbedMode": "Inline"');
  });

  it('Sheets viewer exports live Diagram via ExportWorkbookAsXlsx (vector drawing when authorized, labeled placeholder + warning when denied) and wires Inline delegated copy (F-4, F-7)', async () => {
    SetFrozenSnapshotSigningSecret(null);
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', '');
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: HOST_SHEET_ID,
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: false,
      Source: 'Owner',
      Reason: 'Test owner permission',
    });

    const user = Object.assign(new UserInfo(), { ID: 'user-owner', Name: 'Claire Owner', Email: 'owner@icf.example' });
    const projectedLiveScene = ProjectDiagramForFreeze(makeMultiPageIcfDiagram(), {
      SourceType: 'Diagram',
      SourceArtifactID: DIAG_ID,
      SourceVersionID: DIAG_VER_ID,
      PageID: 'page-summary',
      Appearance: 'light',
    });
    let denyLive = false;
    const delegatedCopyCalls: Array<Record<string, unknown>> = [];

    const provider = {
      CurrentUser: user,
      Entities: [],
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifacts') {
          return { Success: true, Results: [{ ID: DIAG_ID, Name: 'ICF Standards Architecture', Type: 'Diagram' }] };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return { Success: true, Results: [{ ID: DIAG_VER_ID, Content: JSON.stringify(makeMultiPageIcfDiagram()) }] };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn(async (batch: unknown[]) => batch.map(() => ({ Success: true, Results: [] }))),
      ExecuteGQL: vi.fn(async (query: string, vars: Record<string, unknown>) => {
        if (query.includes('ResolveArtifactPermissions')) {
          return {
            ResolveArtifactPermissions: {
              ArtifactID: String(vars['artifactId'] ?? ''),
              CanRead: true,
              CanEdit: true,
              CanDelete: false,
              CanShare: false,
              Source: 'Owner',
              Reason: '',
            },
          };
        }
        if (query.includes('ExecuteDocumentLiveBlock')) {
          if (denyLive) {
            return { ExecuteDocumentLiveBlock: { Success: false, AccessDenied: true, ErrorMessage: 'Access denied' } };
          }
          return {
            ExecuteDocumentLiveBlock: {
              Success: true,
              AccessDenied: false,
              ResultJSON: JSON.stringify({
                BlockID: 'emb-live-sheet-c3',
                Kind: 'Artifact',
                Mode: 'Live',
                Success: true,
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                ArtifactContent: JSON.stringify(projectedLiveScene),
                ArtifactType: 'Diagram',
              }),
            },
          };
        }
        if (query.includes('CreateInlineDelegatedArtifact')) {
          delegatedCopyCalls.push(vars);
          return {
            CreateInlineDelegatedArtifact: {
              Success: true,
              ArtifactID: '77777777-7777-4777-8777-777777777777',
              VersionID: '77777777-7777-4777-8777-888888888888',
            },
          };
        }
        return {};
      }),
    } as unknown as IMetadataProvider & IRunViewProvider;

    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('ICF Live Export Sheet');
    wb.Worksheets[0].EmbeddedArtifacts.push({
      EmbedID: 'emb-live-sheet-c3',
      Title: 'ICF Live Sheet Diagram',
      ArtifactID: DIAG_ID,
      ArtifactTypeName: 'Diagram',
      DriverClass: 'DiagramArtifactViewerPlugin',
      AnchorCell: 'E3',
      WidthPx: 480,
      HeightPx: 300,
      AllowInlineEdit: false,
      SourceKind: 'artifact',
      TargetID: DIAG_ID,
      PageID: 'page-summary',
      EmbedMode: 'Link',
      DisplayMode: 'live',
    });

    const fixture = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJChartsModule,
        MJButtonDirective,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubEntityViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
        StubPluginViewerComponent,
        StubUniversalEmbedPickerComponent,
        StubXlsxPreviewComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, ArtifactEmbedFrameComponent, MjContextMenuComponent],
      providers: [
        DocumentCollaborationService,
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      ],
      inputs: {
        artifactVersion: makeArtifactVersion(
          'sheet-ver-live-c3',
          HOST_SHEET_ID,
          'ICF Live Export Sheet',
          SpreadsheetEngine.Instance.SerializeWorkbook(wb),
        ),
        readonly: false,
        Provider: provider,
      },
    });
    const comp = fixture.componentInstance;
    if (!comp.ShowChartsPanel) comp.ToggleChartsPanel();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    // F-4: Production caller ExportWorkbookAsXlsx exports the live Diagram as vector drawing + SVG + PNG!
    const liveBytes = comp.ExportWorkbookAsXlsx();
    expect(comp.LastXlsxExportWarnings).toEqual([]);
    const liveEntries = ExtractSafeZipArchive(liveBytes);
    expect(liveEntries.has('xl/drawings/drawing1.xml')).toBe(true);
    expect(liveEntries.has('xl/media/diagram-vector-1.svg')).toBe(true);
    expect(liveEntries.has('xl/media/diagram-vector-1.png')).toBe(true);
    const liveSvg = new TextDecoder().decode(liveEntries.get('xl/media/diagram-vector-1.svg')!);
    expect(liveSvg).toContain('Claire Dubois Summary Gate');
    expect(liveSvg).toContain('Restricted card');
    expect(liveSvg).not.toContain('SENTINEL_HOST_CARD_LABEL');

    // F-4 denied branch: revoking live access emits labeled placeholder + warning and zero drawing parts
    denyLive = true;
    comp.OnSheetEmbedLiveSceneResolved(comp.Workbook.Worksheets[0].EmbeddedArtifacts[0], {
      Scene: null,
      ArtifactType: 'Diagram',
      AccessDenied: true,
      ErrorMessage: 'Access denied',
    });
    const deniedBytes = comp.ExportWorkbookAsXlsx();
    expect(comp.LastXlsxExportWarnings.length).toBe(1);
    expect(comp.LastXlsxExportWarnings[0]).toContain('ICF Live Sheet Diagram');
    const deniedEntries = ExtractSafeZipArchive(deniedBytes);
    expect(deniedEntries.has('xl/media/diagram-vector-1.svg')).toBe(false);

    // F-7: Sheets Inline delegated copy calls CreateInlineDelegatedArtifact and stores the NEW child ArtifactID!
    await comp.OnSheetUniversalEmbedSelected({
      Spec: {
        SourceKind: 'artifact',
        TargetId: DIAG_ID,
        VersionId: null,
        DisplayMode: 'live',
        ViewTypeOverride: null,
        TitleOverride: null,
        RefreshPolicy: 'on_open',
      },
      Label: 'Sheet Inline Delegated Diagram',
      ArtifactTypeName: 'Diagram',
      EmbedMode: 'Inline',
      PageID: 'page-summary',
    });
    expect(delegatedCopyCalls).toHaveLength(1);
    const inlineAdded = comp.ActiveSheet.EmbeddedArtifacts?.find((e) => e.Title === 'Sheet Inline Delegated Diagram');
    expect(inlineAdded?.ArtifactID).toBe('77777777-7777-4777-8777-777777777777');
    expect(inlineAdded?.EmbedMode).toBe('Inline');
  });

  it('SlideDeckExportService.ExportToPptxPackage emits verified vector SVGs without browser HMAC secret, preserves slide chrome, and Slides viewer compares drift via ExecuteDocumentLiveBlock + wires Inline copy (F-5, F-6, F-7)', async () => {
    SetFrozenSnapshotSigningSecret(null);
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', '');
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: HOST_DECK_ID,
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: false,
      Source: 'Owner',
      Reason: 'Test owner permission',
    });

    const user = Object.assign(new UserInfo(), { ID: 'user-owner', Name: 'Claire Owner', Email: 'owner@icf.example' });
    const frozenDiagram = signFrozenBlockOnServer('Diagram', 'blk-slide-f5-diag', HOST_DECK_ID, DIAG_ID, DIAG_VER_ID, 'page-summary');
    const tamperedDiagram: DocumentBlockSpec = {
      ...frozenDiagram,
      BlockID: 'blk-slide-f5-tampered',
      PageID: 'page-audit', // Outer selector tampered!
    };
    const liveWorkflow: DocumentBlockSpec = {
      BlockID: 'blk-slide-f5-live-wf',
      Kind: 'Artifact',
      Mode: 'Live',
      Title: 'Live ICF Blind Jury Flow',
      ArtifactID: WF_ID,
      ArtifactType: 'Workflow',
      PageID: 'flow',
      EmbedMode: 'Link',
    };

    const liveWorkflowScene = ProjectDiagramForFreeze(makeIcfWorkflowDraft(), {
      SourceType: 'Workflow',
      SourceArtifactID: WF_ID,
      SourceVersionID: WF_VER_ID,
      PageID: 'flow',
      Appearance: 'light',
    });

    const baseDeck = SlideDeckEngine.Instance.CreateDefaultDeck('ICF Explorer PPTX Deck', HOST_DECK_ID);
    const deck: SlideDeckSpec = {
      ...baseDeck,
      Slides: baseDeck.Slides.map((slide, idx) =>
        idx === 1
          ? {
              ...slide,
              Title: 'ICF Explorer Vector Slide',
              Subtitle: 'Verified without browser HMAC secret',
              Layout: 'Comparison',
              Regions: [
                {
                  RegionID: 'r-narr',
                  Label: 'Briefing Narrative',
                  Kind: 'rich-text',
                  MarkdownContent: 'Board narrative survives intact alongside the vector diagram.',
                },
                {
                  RegionID: 'r-diag',
                  Label: 'Frozen ICF Diagram',
                  Kind: 'mj-block',
                  MarkdownContent: '',
                  BlockSpec: frozenDiagram,
                },
              ],
            }
          : idx === 2
            ? {
                ...slide,
                Title: 'Live Workflow & Tampered Guard',
                Layout: 'Comparison',
                Regions: [
                  {
                    RegionID: 'r-wf',
                    Label: 'Live Workflow',
                    Kind: 'mj-block',
                    MarkdownContent: '',
                    BlockSpec: liveWorkflow,
                  },
                  {
                    RegionID: 'r-tampered',
                    Label: 'Tampered Diagram',
                    Kind: 'mj-block',
                    MarkdownContent: '',
                    BlockSpec: tamperedDiagram,
                  },
                ],
              }
            : slide,
      ),
    };

    const liveResults = new Map<string, DocumentBlockExecutionResult>([
      [
        'blk-slide-f5-live-wf',
        {
          BlockID: 'blk-slide-f5-live-wf',
          Kind: 'Artifact',
          Mode: 'Live',
          Success: true,
          Columns: [],
          Rows: [],
          TotalRowCount: 0,
          ArtifactContent: JSON.stringify(liveWorkflowScene),
          ArtifactType: 'Workflow',
        },
      ],
    ]);

    const verifiedKey = BuildFrozenSnapshotCacheKey(frozenDiagram, HOST_DECK_ID);
    const exportService = new SlideDeckExportService();
    const pkg = exportService.ExportToPptxPackage(deck, liveResults, user, {
      HostArtifactID: HOST_DECK_ID,
      VerifiedSnapshotKeys: new Set([verifiedKey]),
      ContextUser: user,
    });

    const entries = ExtractSafeZipArchive(pkg.Bytes);
    const decoder = new TextDecoder();
    const slide2Xml = decoder.decode(entries.get('ppt/slides/slide2.xml')!);
    expect(slide2Xml).toContain('ICF Explorer Vector Slide');
    expect(slide2Xml).toContain('Board narrative survives intact alongside the vector diagram.');
    expect(slide2Xml).toContain('asvg:svgBlip');

    // Only the 2 authorized diagrams (verified frozen Diagram + live projected Workflow) emit SVG media; tampered diagram does NOT!
    expect(entries.has('ppt/media/diagram-vector-1.svg')).toBe(true);
    expect(entries.has('ppt/media/diagram-vector-2.svg')).toBe(true);
    expect(entries.has('ppt/media/diagram-vector-3.svg')).toBe(false);
    const svg1 = decoder.decode(entries.get('ppt/media/diagram-vector-1.svg')!);
    const svg2 = decoder.decode(entries.get('ppt/media/diagram-vector-2.svg')!);
    expect(svg1).toContain('Claire Dubois Summary Gate');
    expect(svg1).toContain('Restricted card');
    expect(svg1).not.toContain('SENTINEL_HOST_CARD_LABEL');
    expect(svg2).toContain('Blind Intake Seal');
    expect(svg2).not.toContain('SENTINEL_WF_PROMPT_HOST');

    // F-6 & F-7 on Slides viewer: CompareActiveSlideDriftWithLive uses server ExecuteDocumentLiveBlock + CompareDiagramFrozenScenes
    const updatedDiag = makeMultiPageIcfDiagram();
    updatedDiag.Nodes.push({
      ID: 'n-slide-drift-v2',
      Kind: 'process',
      Label: 'Slide Drift New Node',
      Position: { X: 580, Y: 40 },
      Size: { Width: 220, Height: 80 },
      Ports: [],
      PageID: 'page-summary',
      LayerID: 'layer-1',
    });
    const slideLiveSceneV2 = ProjectDiagramForFreeze(updatedDiag, {
      SourceType: 'Diagram',
      SourceArtifactID: DIAG_ID,
      SourceVersionID: '55555555-5555-4555-8555-1234567890ab',
      PageID: 'page-summary',
      Appearance: 'light',
    });
    const slideExecCalls: string[] = [];
    const slideFreezeCalls: DocumentBlockSpec[] = [];
    const slideDelegatedCalls: Array<Record<string, unknown>> = [];
    const origCreateSession = DocumentCollaborationService.prototype.CreateSession;
    vi.spyOn(DocumentCollaborationService.prototype, 'CreateSession').mockImplementation(function (
      this: DocumentCollaborationService,
      artifactId: string,
      initialContent: string,
      collabUser: { id: string; name: string; email?: string; color?: string },
      canEdit?: boolean,
    ) {
      // No live WS server in JSDOM: open a local-synced session so editing & re-freeze are enabled
      // while GraphQL verification, ExecuteDocumentLiveBlock, FreezeDocumentLiveBlock, and CreateInlineDelegatedArtifact still run.
      return origCreateSession.call(this, artifactId, initialContent, collabUser, canEdit, false);
    });
    const slideProvider = {
      CurrentUser: user,
      Entities: [],
      EntityByName: () => undefined,
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Versions') {
          return { Success: true, Results: [{ ID: DIAG_VER_ID, Content: JSON.stringify(updatedDiag) }] };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn(async (batch: unknown[]) => batch.map(() => ({ Success: true, Results: [] }))),
      ExecuteGQL: vi.fn(async (query: string, vars: Record<string, unknown>) => {
        if (query.includes('ResolveArtifactPermissions')) {
          return {
            ResolveArtifactPermissions: {
              ArtifactID: String(vars['artifactId'] ?? ''),
              CanRead: true,
              CanEdit: true,
              CanDelete: false,
              CanShare: false,
              Source: 'Owner',
              Reason: '',
            },
          };
        }
        if (query.includes('VerifyFrozenBlockSnapshot')) {
          return { VerifyFrozenBlockSnapshot: { Valid: true, SnapshotVerified: true } };
        }
        if (query.includes('ExecuteDocumentLiveBlock')) {
          slideExecCalls.push(String(vars['hostArtifactId'] ?? ''));
          return {
            ExecuteDocumentLiveBlock: {
              Success: true,
              AccessDenied: false,
              ResultJSON: JSON.stringify({
                BlockID: 'blk-slide-f5-diag',
                Kind: 'Artifact',
                Mode: 'Live',
                Success: true,
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                ArtifactContent: JSON.stringify(slideLiveSceneV2),
                ArtifactType: 'Diagram',
              }),
            },
          };
        }
        if (query.includes('FreezeDocumentLiveBlock')) {
          const parsed = JSON.parse(String(vars['specJson'] ?? '{}')) as DocumentBlockSpec;
          slideFreezeCalls.push(parsed);
          const refrozenSpec: DocumentBlockSpec = {
            ...parsed,
            Mode: 'Frozen',
            VersionID: '55555555-5555-4555-8555-1234567890ab',
            PageID: 'page-summary',
            FrozenSnapshot: {
              FrozenAt: '2026-12-29T13:15:00.000Z',
              FrozenByUserID: user.ID,
              FrozenByUserName: user.Name,
              Columns: [],
              Rows: [],
              TotalRowCount: 0,
              ArtifactContentSnapshot: JSON.stringify(slideLiveSceneV2),
              ArtifactTypeSnapshot: 'Diagram',
              SecurityWarningAcknowledged: true,
              Binding: BuildBlockIdentityBinding(
                parsed,
                HOST_DECK_ID,
              ),
              SnapshotContentHash: 'hmac-sha256:slide-refrozen',
            },
          };
          return { FreezeDocumentLiveBlock: { Success: true, UpdatedSpecJSON: JSON.stringify(refrozenSpec) } };
        }
        if (query.includes('CreateInlineDelegatedArtifact')) {
          slideDelegatedCalls.push(vars);
          return {
            CreateInlineDelegatedArtifact: {
              Success: true,
              ArtifactID: '66666666-7777-4888-8999-aaaaaaaaaaaa',
              VersionID: '66666666-7777-4888-8999-bbbbbbbbbbbb',
            },
          };
        }
        return {};
      }),
    } as unknown as IMetadataProvider & IRunViewProvider;

    const slideFixture = renderComponentFixture(SlideDeckArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJChartsModule,
        MJButtonDirective,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubEntityViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
        StubPluginViewerComponent,
        StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [SlideDeckArtifactViewerComponent, SlideMiniatureComponent, ArtifactEmbedFrameComponent, MjContextMenuComponent],
      providers: [
        DocumentCollaborationService,
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      ],
      inputs: {
        artifactVersion: makeArtifactVersion('deck-ver-c3', HOST_DECK_ID, 'ICF Drift Deck', JSON.stringify(deck)),
        readonly: false,
        Provider: slideProvider,
      },
    });
    const slideComp = slideFixture.componentInstance;
    await flushMicrotasks();
    slideComp.SelectSlide(deck.Slides[1].SlideID);
    slideFixture.detectChanges();
    await flushMicrotasks();

    await slideComp.CompareActiveSlideDriftWithLive();
    expect(slideExecCalls).toContain(HOST_DECK_ID);
    expect(slideComp.ActiveSlideDriftSummaries).toHaveLength(1);
    expect(slideComp.ActiveSlideDriftSummaries[0].HasDrift).toBe(true);
    expect(slideComp.ActiveSlideDriftSummaries[0].AddedRowCount).toBeGreaterThan(0);

    // F-3 Slides re-freeze strips stale FrozenSnapshot and updates VersionID to v2
    await slideComp.RefreezeAllDriftBlocksOnActiveSlide();
    expect(slideFreezeCalls).toHaveLength(1);
    expect(slideFreezeCalls[0].FrozenSnapshot).toBeUndefined();
    expect(slideFreezeCalls[0].VersionID).toBeNull();
    expect(slideComp.ActiveSlide.Regions[1].BlockSpec?.VersionID).toBe('55555555-5555-4555-8555-1234567890ab');

    // F-7 Slides inline delegated copy creates a new child ArtifactID
    slideComp.OpenUniversalEmbedPicker(slideComp.ActiveSlide.Regions[0]);
    await slideComp.OnSlideUniversalEmbedSelected({
      Spec: {
        SourceKind: 'artifact',
        TargetId: DIAG_ID,
        VersionId: null,
        DisplayMode: 'live',
        ViewTypeOverride: null,
        TitleOverride: null,
        RefreshPolicy: 'on_open',
      },
      Label: 'Slide Delegated Diagram',
      ArtifactTypeName: 'Diagram',
      EmbedMode: 'Inline',
      PageID: 'page-summary',
    });
    expect(slideDelegatedCalls).toHaveLength(1);
    expect(slideComp.ActiveSlide.Regions[0].BlockSpec?.ArtifactID).toBe('66666666-7777-4888-8999-aaaaaaaaaaaa');
    expect(slideComp.ActiveSlide.Regions[0].BlockSpec?.EmbedMode).toBe('Inline');
  });

  it('F-1 & F-4: Docs, Slides, and Sheets restore unpinned VersionID on unfreeze, preserve author-pinned VersionID across freeze/re-freeze/unfreeze, and keep Sheets inline copies unpinned through v2', async () => {
    SetFrozenSnapshotSigningSecret(null);
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', '');
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

    const user = Object.assign(new UserInfo(), { ID: 'user-owner', Name: 'Claire Owner', Email: 'owner@icf.example' });
    const DIAG_VER_1 = DIAG_VER_ID;
    const DIAG_VER_2 = '55555555-5555-4555-8555-222222222222';
    const CHILD_ART_ID = '77777777-7777-4777-8777-111111111111';
    const CHILD_VER_1 = '77777777-7777-4777-8777-222222222222';
    const CHILD_VER_2 = '77777777-7777-4777-8777-333333333333';

    const diagV1 = makeMultiPageIcfDiagram();
    const diagV2 = makeMultiPageIcfDiagram();
    diagV2.Nodes[1].Label = 'Claire Dubois Live v2 Unfrozen Target';

    const childV1 = makeMultiPageIcfDiagram();
    childV1.Nodes[1].Label = 'Delegated Child Copy v1';
    const childV2 = makeMultiPageIcfDiagram();
    childV2.Nodes[1].Label = 'Delegated Child Edit v2';

    const versionsByArtifact = new Map<string, Array<{ ID: string; VersionNumber: number; Content: string }>>([
      [DIAG_ID, [{ ID: DIAG_VER_1, VersionNumber: 1, Content: JSON.stringify(diagV1) }]],
      [CHILD_ART_ID, [{ ID: CHILD_VER_1, VersionNumber: 1, Content: JSON.stringify(childV1) }]],
    ]);

    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(async (_p, artifactId) => ({
      ArtifactID: artifactId ?? '',
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: false,
      Source: 'Owner',
      Reason: 'Test owner permission',
    }));

    const origCreateSession = DocumentCollaborationService.prototype.CreateSession;
    vi.spyOn(DocumentCollaborationService.prototype, 'CreateSession').mockImplementation(function (
      this: DocumentCollaborationService,
      artifactId: string,
      initialContent: string,
      collabUser: { id: string; name: string; email?: string; color?: string },
      canEdit?: boolean,
    ) {
      return origCreateSession.call(this, artifactId, initialContent, collabUser, canEdit, false);
    });

    const serverRunView = vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
      const filter = params.ExtraFilter ?? '';
      if (params.EntityName === 'MJ: Artifacts') {
        const matchId = filter.toLowerCase().includes(CHILD_ART_ID.toLowerCase()) ? CHILD_ART_ID : DIAG_ID;
        return {
          Success: true,
          Results: [{ ID: matchId, Name: matchId === CHILD_ART_ID ? 'Inline Child Diagram' : 'ICF Standards Architecture', Type: 'Diagram' }],
        };
      }
      if (params.EntityName === 'MJ: Artifact Versions') {
        const matchId = filter.toLowerCase().includes(CHILD_ART_ID.toLowerCase()) ? CHILD_ART_ID : DIAG_ID;
        const list = versionsByArtifact.get(matchId) ?? [];
        const idMatch = filter.match(/AND ID='([^']+)'/i);
        const picked = idMatch
          ? list.filter((v) => v.ID.toLowerCase() === idMatch[1].toLowerCase())
          : [...list].sort((a, b) => b.VersionNumber - a.VersionNumber);
        return {
          Success: true,
          Results: picked.slice(0, 1).map((v) => ({
            ID: v.ID,
            ArtifactID: matchId,
            VersionNumber: v.VersionNumber,
            ContentMode: 'Text',
            Content: v.Content,
            Configuration: null,
          })),
        };
      }
      return { Success: true, Results: [] };
    });

    const serverEngineProvider = {
      CurrentUser: user,
      Entities: [],
      EntityByName: () => undefined,
      RunView: serverRunView,
      RunViews: vi.fn(async (batch: Array<{ EntityName: string; ExtraFilter?: string }>) =>
        Promise.all(batch.map((p) => serverRunView(p))),
      ),
    } as unknown as IMetadataProvider & IRunViewProvider;

    const executedSpecs: DocumentBlockSpec[] = [];
    const freezeRequests: DocumentBlockSpec[] = [];

    const clientProvider = {
      CurrentUser: user,
      Entities: [],
      EntityByName: () => undefined,
      RunView: serverRunView,
      RunViews: serverEngineProvider.RunViews,
      ExecuteGQL: vi.fn(async (query: string, vars: Record<string, unknown>) => {
        if (query.includes('ResolveArtifactPermissions')) {
          return {
            ResolveArtifactPermissions: {
              ArtifactID: String(vars['artifactId'] ?? ''),
              CanRead: true,
              CanEdit: true,
              CanDelete: false,
              CanShare: false,
              Source: 'Owner',
              Reason: '',
            },
          };
        }
        if (query.includes('VerifyFrozenBlockSnapshot')) {
          return { VerifyFrozenBlockSnapshot: { Valid: true, SnapshotVerified: true } };
        }
        if (query.includes('FreezeDocumentLiveBlock')) {
          const parsed = JSON.parse(String(vars['specJson'] ?? '{}')) as DocumentBlockSpec;
          freezeRequests.push(parsed);
          const frozenRes = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            parsed,
            user,
            true,
            serverEngineProvider,
            TEST_SERVER_SECRET,
            String(vars['hostArtifactId'] ?? ''),
          );
          return {
            FreezeDocumentLiveBlock: {
              Success: frozenRes.Success,
              ErrorMessage: frozenRes.ErrorMessage,
              UpdatedSpecJSON: frozenRes.UpdatedSpec ? JSON.stringify(frozenRes.UpdatedSpec) : undefined,
            },
          };
        }
        if (query.includes('ExecuteDocumentLiveBlock')) {
          const parsed = JSON.parse(String(vars['specJson'] ?? '{}')) as DocumentBlockSpec;
          executedSpecs.push(parsed);
          const execRes = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
            parsed,
            user,
            serverEngineProvider,
            undefined,
            String(vars['hostArtifactId'] ?? ''),
          );
          return {
            ExecuteDocumentLiveBlock: {
              Success: execRes.Success,
              AccessDenied: execRes.AccessDenied ?? false,
              ErrorMessage: execRes.ErrorMessage,
              ResultJSON: JSON.stringify(execRes),
            },
          };
        }
        if (query.includes('CreateInlineDelegatedArtifact')) {
          return {
            CreateInlineDelegatedArtifact: {
              Success: true,
              ArtifactID: CHILD_ART_ID,
              VersionID: CHILD_VER_1,
            },
          };
        }
        return {};
      }),
    } as unknown as IMetadataProvider & IRunViewProvider;

    // --- 1. DOCS HOST: unpinned + author-pinned freeze -> v2 saved -> unfreeze & re-freeze ---
    const docUnpinned: DocumentBlockSpec = {
      BlockID: 'blk-doc-unpinned',
      Kind: 'Artifact',
      Mode: 'Live',
      Title: 'Doc Unpinned Diagram',
      ArtifactID: DIAG_ID,
      ArtifactType: 'Diagram',
      VersionID: null,
      PageID: 'page-summary',
      EmbedMode: 'Link',
    };
    const docPinned: DocumentBlockSpec = {
      BlockID: 'blk-doc-pinned',
      Kind: 'Artifact',
      Mode: 'Live',
      Title: 'Doc Author-Pinned Diagram',
      ArtifactID: DIAG_ID,
      ArtifactType: 'Diagram',
      VersionID: DIAG_VER_1,
      PageID: 'page-summary',
      EmbedMode: 'Link',
    };
    const docMd = [
      '# ICF Unfreeze Doc',
      DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(docUnpinned),
      DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(docPinned),
    ].join('\n\n');

    const docFixture = renderComponentFixture(MarkdownArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJChartsModule,
        ComposerModule,
        MJButtonDirective,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubMarkdownComponent,
        StubEntityViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
        StubPluginViewerComponent,
        StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
      ],
      declarations: [MarkdownArtifactViewerComponent, ArtifactEmbedFrameComponent, MjContextMenuComponent],
      providers: [
        DocumentCollaborationService,
        { provide: DocumentImportExportService, useValue: {} },
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      ],
      inputs: {
        artifactVersion: makeArtifactVersion('doc-ver-f1', HOST_DOC_ID, 'ICF Unfreeze Doc', docMd),
        readonly: false,
        Provider: clientProvider,
      },
    });
    const docComp = docFixture.componentInstance;
    await flushMicrotasks();
    docFixture.detectChanges();

    expect(await docComp.FreezeLiveBlock(docUnpinned)).toBe(true);
    expect(await docComp.FreezeLiveBlock(docPinned)).toBe(true);
    const docFrozenBlocks = docComp.FrozenBlocksInDocument;
    const docFrozenUnpinned = docFrozenBlocks.find((b) => b.BlockID === 'blk-doc-unpinned')!;
    const docFrozenPinned = docFrozenBlocks.find((b) => b.BlockID === 'blk-doc-pinned')!;
    expect(docFrozenUnpinned.VersionID).toBe(DIAG_VER_1);
    expect(docFrozenUnpinned.FrozenSnapshot?.VersionPinnedByFreeze).toBe(true);
    expect(docFrozenPinned.VersionID).toBe(DIAG_VER_1);
    expect(docFrozenPinned.FrozenSnapshot?.VersionPinnedByFreeze).toBe(false);

    // Save v2 on the source Diagram BEFORE unfreezing/re-freezing
    versionsByArtifact.get(DIAG_ID)!.push({ ID: DIAG_VER_2, VersionNumber: 2, Content: JSON.stringify(diagV2) });

    // Re-freeze author-pinned block: must stay on v1 (never silently unpin!)
    expect(await docComp.FreezeLiveBlock(docFrozenPinned)).toBe(true);
    const docRefrozenPinned = docComp.FrozenBlocksInDocument.find((b) => b.BlockID === 'blk-doc-pinned')!;
    expect(docRefrozenPinned.VersionID).toBe(DIAG_VER_1);
    expect(docRefrozenPinned.FrozenSnapshot?.VersionPinnedByFreeze).toBe(false);

    // Unfreeze both blocks
    docComp.UnfreezeLiveBlock(docFrozenUnpinned);
    docComp.UnfreezeLiveBlock(docRefrozenPinned);
    await flushMicrotasks();
    docFixture.detectChanges();

    const docAfterBlocks = DocumentLiveBlockEngine.Instance
      .ParseMarkdownDirectives(docComp.MarkdownContent)
      .map((s) => s.BlockSpec)
      .filter((b): b is DocumentBlockSpec => Boolean(b));
    const docLiveUnpinned = docAfterBlocks.find((b) => b.BlockID === 'blk-doc-unpinned')!;
    const docLivePinned = docAfterBlocks.find((b) => b.BlockID === 'blk-doc-pinned')!;
    expect(docLiveUnpinned.Mode).toBe('Live');
    expect(docLiveUnpinned.VersionID).toBeNull();
    expect(docLiveUnpinned.EmbedDisplayMode).toBe('live');
    expect(docComp.GetEmbedSpecForBlock(docLiveUnpinned).VersionId).toBeNull();
    expect(docComp.GetEmbedSpecForBlock(docLiveUnpinned).DisplayMode).toBe('live');

    expect(docLivePinned.Mode).toBe('Live');
    expect(docLivePinned.VersionID).toBe(DIAG_VER_1);
    expect(docComp.GetEmbedSpecForBlock(docLivePinned).VersionId).toBe(DIAG_VER_1);

    const docUnpinnedLiveRes = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
      docLiveUnpinned,
      user,
      serverEngineProvider,
      undefined,
      HOST_DOC_ID,
    );
    expect(docUnpinnedLiveRes.ArtifactContent).toContain('Claire Dubois Live v2 Unfrozen Target');
    expect(docUnpinnedLiveRes.CanEditArtifact).toBe(true);

    const docPinnedLiveRes = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
      docLivePinned,
      user,
      serverEngineProvider,
      undefined,
      HOST_DOC_ID,
    );
    expect(docPinnedLiveRes.ArtifactContent).toContain('Claire Dubois Summary Gate');
    expect(docPinnedLiveRes.ArtifactContent).not.toContain('Claire Dubois Live v2 Unfrozen Target');
    expect(docPinnedLiveRes.CanEditArtifact).toBe(false);
    docFixture.destroy();
    TestBed.resetTestingModule();

    // --- 2. SLIDES HOST: unpinned + author-pinned freeze at v1 -> v2 saved -> unfreeze & re-freeze ---
    versionsByArtifact.set(DIAG_ID, [{ ID: DIAG_VER_1, VersionNumber: 1, Content: JSON.stringify(diagV1) }]);
    const baseSlideDeck = SlideDeckEngine.Instance.CreateDefaultDeck('ICF Unfreeze Deck', HOST_DECK_ID);
    const slideDeck: SlideDeckSpec = {
      ...baseSlideDeck,
      Slides: [
        {
          ...baseSlideDeck.Slides[0],
          SlideID: 'slide-1',
          Layout: 'Comparison',
          Title: 'Unfreeze Parity',
          Regions: [
            {
              RegionID: 'r-unpinned',
              Label: 'Unpinned Diagram',
              Kind: 'mj-block',
              MarkdownContent: '',
              BlockSpec: {
                BlockID: 'blk-slide-unpinned',
                Kind: 'Artifact',
                Mode: 'Live',
                Title: 'Slide Unpinned',
                ArtifactID: DIAG_ID,
                ArtifactType: 'Diagram',
                VersionID: null,
                PageID: 'page-summary',
                EmbedMode: 'Link',
              },
            },
            {
              RegionID: 'r-pinned',
              Label: 'Pinned Diagram',
              Kind: 'mj-block',
              MarkdownContent: '',
              BlockSpec: {
                BlockID: 'blk-slide-pinned',
                Kind: 'Artifact',
                Mode: 'Live',
                Title: 'Slide Pinned',
                ArtifactID: DIAG_ID,
                ArtifactType: 'Diagram',
                VersionID: DIAG_VER_1,
                PageID: 'page-summary',
                EmbedMode: 'Link',
              },
            },
          ],
          SpeakerNotes: '',
        },
      ],
    };

    const slideFixture = renderComponentFixture(SlideDeckArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJChartsModule,
        MJButtonDirective,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubEntityViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
        StubPluginViewerComponent,
        StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [SlideDeckArtifactViewerComponent, SlideMiniatureComponent, ArtifactEmbedFrameComponent, MjContextMenuComponent],
      providers: [
        DocumentCollaborationService,
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      ],
      inputs: {
        artifactVersion: makeArtifactVersion('deck-ver-f1', HOST_DECK_ID, 'ICF Unfreeze Deck', JSON.stringify(slideDeck)),
        readonly: false,
        Provider: clientProvider,
      },
    });
    const slideComp = slideFixture.componentInstance;
    await flushMicrotasks();
    slideFixture.detectChanges();

    await slideComp.FreezeLiveBlock(slideComp.ActiveSlide.Regions[0], slideComp.ActiveSlide.Regions[0].BlockSpec!);
    await slideComp.FreezeLiveBlock(slideComp.ActiveSlide.Regions[1], slideComp.ActiveSlide.Regions[1].BlockSpec!);
    expect(slideComp.ActiveSlide.Regions[0].BlockSpec?.VersionID).toBe(DIAG_VER_1);
    expect(slideComp.ActiveSlide.Regions[0].BlockSpec?.FrozenSnapshot?.VersionPinnedByFreeze).toBe(true);
    expect(slideComp.ActiveSlide.Regions[1].BlockSpec?.VersionID).toBe(DIAG_VER_1);
    expect(slideComp.ActiveSlide.Regions[1].BlockSpec?.FrozenSnapshot?.VersionPinnedByFreeze).toBe(false);

    // Save v2 on source Diagram
    versionsByArtifact.get(DIAG_ID)!.push({ ID: DIAG_VER_2, VersionNumber: 2, Content: JSON.stringify(diagV2) });

    // Re-freeze author-pinned slide block keeps v1
    await slideComp.FreezeLiveBlock(slideComp.ActiveSlide.Regions[1], slideComp.ActiveSlide.Regions[1].BlockSpec!);
    expect(slideComp.ActiveSlide.Regions[1].BlockSpec?.VersionID).toBe(DIAG_VER_1);
    expect(slideComp.ActiveSlide.Regions[1].BlockSpec?.FrozenSnapshot?.VersionPinnedByFreeze).toBe(false);

    // Unfreeze both slide blocks
    slideComp.UnfreezeSlideRegionBlock(slideComp.ActiveSlide.Regions[0], slideComp.ActiveSlide.Regions[0].BlockSpec!);
    slideComp.UnfreezeSlideRegionBlock(slideComp.ActiveSlide.Regions[1], slideComp.ActiveSlide.Regions[1].BlockSpec!);
    await flushMicrotasks();
    slideFixture.detectChanges();

    const slideLiveUnpinned = slideComp.ActiveSlide.Regions[0].BlockSpec!;
    const slideLivePinned = slideComp.ActiveSlide.Regions[1].BlockSpec!;
    expect(slideLiveUnpinned.Mode).toBe('Live');
    expect(slideLiveUnpinned.VersionID).toBeNull();
    expect(slideLiveUnpinned.EmbedDisplayMode).toBe('live');
    expect(slideComp.GetEmbedSpecForSlideBlock(slideLiveUnpinned).VersionId).toBeNull();
    expect(slideComp.GetEmbedSpecForSlideBlock(slideLiveUnpinned).DisplayMode).toBe('live');

    expect(slideLivePinned.Mode).toBe('Live');
    expect(slideLivePinned.VersionID).toBe(DIAG_VER_1);
    expect(slideComp.GetEmbedSpecForSlideBlock(slideLivePinned).VersionId).toBe(DIAG_VER_1);

    const slideExecUnpinned = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
      slideLiveUnpinned,
      user,
      serverEngineProvider,
      undefined,
      HOST_DECK_ID,
    );
    expect(slideExecUnpinned.ArtifactContent).toContain('Claire Dubois Live v2 Unfrozen Target');
    expect(slideExecUnpinned.CanEditArtifact).toBe(true);
    slideFixture.destroy();
    TestBed.resetTestingModule();

    // --- 3. SHEETS HOST: unpinned + author-pinned freeze/unfreeze + F-4 inline copy tracks child v2 ---
    versionsByArtifact.set(DIAG_ID, [{ ID: DIAG_VER_1, VersionNumber: 1, Content: JSON.stringify(diagV1) }]);
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('ICF Unfreeze Sheet');
    wb.Worksheets[0].EmbeddedArtifacts.push(
      {
        EmbedID: 'emb-sheet-unpinned',
        Title: 'Sheet Unpinned Diagram',
        ArtifactID: DIAG_ID,
        ArtifactVersionID: null,
        ArtifactTypeName: 'Diagram',
        AnchorCell: 'B2',
        WidthPx: 480,
        HeightPx: 300,
        AllowInlineEdit: true,
        SourceKind: 'artifact',
        TargetID: DIAG_ID,
        PageID: 'page-summary',
        EmbedMode: 'Link',
        DisplayMode: 'live',
      },
      {
        EmbedID: 'emb-sheet-pinned',
        Title: 'Sheet Author-Pinned Diagram',
        ArtifactID: DIAG_ID,
        ArtifactVersionID: DIAG_VER_1,
        VersionID: DIAG_VER_1,
        ArtifactTypeName: 'Diagram',
        AnchorCell: 'H2',
        WidthPx: 480,
        HeightPx: 300,
        AllowInlineEdit: false,
        SourceKind: 'artifact',
        TargetID: DIAG_ID,
        PageID: 'page-summary',
        EmbedMode: 'Link',
        DisplayMode: 'live',
      },
    );

    const sheetFixture = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJChartsModule,
        MJButtonDirective,
        CommentComposerComponent,
        CommentMentionTextComponent,
        StubEntityViewerComponent,
        StubQueryViewerComponent,
        StubReactComponent,
        StubPluginViewerComponent,
        StubUniversalEmbedPickerComponent,
        StubXlsxPreviewComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, ArtifactEmbedFrameComponent, MjContextMenuComponent],
      providers: [
        DocumentCollaborationService,
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      ],
      inputs: {
        artifactVersion: makeArtifactVersion(
          'sheet-ver-f1',
          HOST_SHEET_ID,
          'ICF Unfreeze Sheet',
          SpreadsheetEngine.Instance.SerializeWorkbook(wb),
        ),
        readonly: false,
        Provider: clientProvider,
      },
    });
    const sheetComp = sheetFixture.componentInstance;
    if (!sheetComp.ShowChartsPanel) sheetComp.ToggleChartsPanel();
    sheetFixture.detectChanges();
    await flushMicrotasks();
    sheetFixture.detectChanges();

    const sheetUnpinned = sheetComp.ActiveSheet.EmbeddedArtifacts[0];
    const sheetPinned = sheetComp.ActiveSheet.EmbeddedArtifacts[1];

    // Freeze both at v1
    sheetComp.PromptFreezeSheetEmbed(sheetUnpinned, false);
    sheetComp.FreezeSheetEmbedAcknowledged = true;
    await sheetComp.ConfirmFreezeSheetEmbed();
    sheetComp.PromptFreezeSheetEmbed(sheetPinned, false);
    sheetComp.FreezeSheetEmbedAcknowledged = true;
    await sheetComp.ConfirmFreezeSheetEmbed();

    expect(sheetUnpinned.VersionID).toBe(DIAG_VER_1);
    expect(sheetUnpinned.ArtifactVersionID).toBe(DIAG_VER_1);
    expect(sheetUnpinned.FrozenSnapshot?.VersionPinnedByFreeze).toBe(true);
    expect(sheetPinned.VersionID).toBe(DIAG_VER_1);
    expect(sheetPinned.ArtifactVersionID).toBe(DIAG_VER_1);
    expect(sheetPinned.FrozenSnapshot?.VersionPinnedByFreeze).toBe(false);

    // Render the frozen state in the DOM before saving v2 and unfreezing
    sheetFixture.detectChanges();
    await flushMicrotasks();
    sheetFixture.detectChanges();
    expect((sheetFixture.nativeElement as HTMLElement).textContent).toContain('Frozen by Claire Owner');

    // Save v2 on source Diagram
    versionsByArtifact.get(DIAG_ID)!.push({ ID: DIAG_VER_2, VersionNumber: 2, Content: JSON.stringify(diagV2) });

    // Re-freeze author-pinned sheet embed keeps v1
    sheetComp.PromptFreezeSheetEmbed(sheetPinned, false);
    sheetComp.FreezeSheetEmbedAcknowledged = true;
    await sheetComp.ConfirmFreezeSheetEmbed();
    expect(sheetPinned.VersionID).toBe(DIAG_VER_1);
    expect(sheetPinned.FrozenSnapshot?.VersionPinnedByFreeze).toBe(false);

    // Unfreeze both sheet embeds
    executedSpecs.length = 0;
    sheetComp.OnSheetEmbedDisplayModeChanged(sheetUnpinned, 'live');
    sheetComp.OnSheetEmbedDisplayModeChanged(sheetPinned, 'live');
    sheetFixture.detectChanges();
    await flushMicrotasks();
    sheetFixture.detectChanges();

    expect(sheetUnpinned.Mode).toBe('Live');
    expect(sheetUnpinned.FrozenSnapshot).toBeUndefined();
    expect(sheetUnpinned.VersionID).toBeNull();
    expect(sheetUnpinned.ArtifactVersionID).toBeNull();
    expect(sheetComp.GetEmbedSpecForSheetEmbed(sheetUnpinned).VersionId).toBeNull();
    expect(sheetComp.GetEmbedSpecForSheetEmbed(sheetUnpinned).DisplayMode).toBe('live');

    expect(sheetPinned.Mode).toBe('Live');
    expect(sheetPinned.FrozenSnapshot).toBeUndefined();
    expect(sheetPinned.VersionID).toBe(DIAG_VER_1);
    expect(sheetPinned.ArtifactVersionID).toBe(DIAG_VER_1);
    expect(sheetComp.GetEmbedSpecForSheetEmbed(sheetPinned).VersionId).toBe(DIAG_VER_1);

    const sheetEl = sheetFixture.nativeElement as HTMLElement;
    expect(sheetEl.textContent || sheetEl.innerHTML).toContain('Claire Dubois Live v2');
    expect(sheetEl.textContent || sheetEl.innerHTML).toContain('Claire Dubois Summary Gate');

    // F-4: Sheets inline delegated diagram copy MUST NOT pin ArtifactVersionID to childVer1; saving childVer2 shows v2!
    await sheetComp.OnSheetUniversalEmbedSelected({
      Spec: {
        SourceKind: 'artifact',
        TargetId: DIAG_ID,
        VersionId: null,
        DisplayMode: 'live',
        ViewTypeOverride: null,
        TitleOverride: null,
        RefreshPolicy: 'on_open',
      },
      Label: 'Sheet Inline Child Diagram',
      ArtifactTypeName: 'Diagram',
      EmbedMode: 'Inline',
      PageID: 'page-summary',
    });
    sheetFixture.detectChanges();
    await flushMicrotasks();
    sheetFixture.detectChanges();

    const inlineChildEmb = sheetComp.ActiveSheet.EmbeddedArtifacts.find((e) => e.Title === 'Sheet Inline Child Diagram')!;
    expect(inlineChildEmb).toBeDefined();
    expect(inlineChildEmb.ArtifactID).toBe(CHILD_ART_ID);
    expect(inlineChildEmb.EmbedMode).toBe('Inline');
    expect(inlineChildEmb.ArtifactVersionID).toBeNull();
    expect(inlineChildEmb.VersionID).toBeUndefined();
    expect(sheetComp.GetEmbedSpecForSheetEmbed(inlineChildEmb).VersionId).toBeNull();

    // Save a second version (childV2) on the delegated child artifact and verify the Sheets embed shows v2 + CanEditArtifact=true
    versionsByArtifact.get(CHILD_ART_ID)!.push({ ID: CHILD_VER_2, VersionNumber: 2, Content: JSON.stringify(childV2) });
    const inlineBlockSpec = {
      BlockID: inlineChildEmb.EmbedID,
      Kind: 'Artifact' as const,
      Mode: 'Live' as const,
      Title: inlineChildEmb.Title,
      ArtifactID: inlineChildEmb.ArtifactID,
      ArtifactType: 'Diagram',
      VersionID: sheetComp.GetEmbedSpecForSheetEmbed(inlineChildEmb).VersionId,
      PageID: inlineChildEmb.PageID,
      EmbedMode: 'Inline' as const,
    };
    const inlineV2Res = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
      inlineBlockSpec,
      user,
      serverEngineProvider,
      undefined,
      HOST_SHEET_ID,
    );
    expect(inlineV2Res.Success).toBe(true);
    expect(inlineV2Res.ArtifactContent).toContain('Delegated Child Edit v2');
    expect(inlineV2Res.ArtifactContent).not.toContain('Delegated Child Copy v1');
    expect(inlineV2Res.CanEditArtifact).toBe(true);

    // Also verify the live mounted <mj-artifact-embed-frame> in Sheets renders childV2 on refresh
    const frames = sheetFixture.debugElement.queryAll(
      (de) => de.componentInstance instanceof ArtifactEmbedFrameComponent,
    );
    const childFrame = frames.find(
      (f) => (f.componentInstance as ArtifactEmbedFrameComponent).Spec?.TargetId === CHILD_ART_ID,
    );
    expect(childFrame).toBeDefined();
    (childFrame!.componentInstance as ArtifactEmbedFrameComponent).OnRefreshClick();
    await flushMicrotasks();
    sheetFixture.detectChanges();
    expect(sheetEl.textContent || sheetEl.innerHTML).toContain('Delegated Child Edit v2');
    expect(freezeRequests.length).toBeGreaterThanOrEqual(4);
  });
});
