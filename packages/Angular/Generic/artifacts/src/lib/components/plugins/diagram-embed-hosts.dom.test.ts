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
  ComputeFrozenSnapshotHash,
  ExtractSafeZipArchive,
  ProjectDiagramForFreeze,
  SetFrozenSnapshotSigningSecret,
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
      Source: 'Share',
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
      Source: 'Share',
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
    reloadComp.ShowObjectsPane = true;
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
});
