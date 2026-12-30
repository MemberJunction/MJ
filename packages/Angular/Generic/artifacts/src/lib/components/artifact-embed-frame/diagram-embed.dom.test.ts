import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChangeDetectorRef } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import {
  BuildBlockIdentityBinding,
  ComputeFrozenSnapshotHash,
  ProjectDiagramForFreeze,
  SetFrozenSnapshotSigningSecret,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import { type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import type { DiagramDocument } from '@memberjunction/diagram-core';
import { ArtifactEmbedFrameComponent } from './artifact-embed-frame.component';
import {
  UniversalEmbedPickerComponent,
  type UniversalEmbedCatalogItem,
  type UniversalEmbedSelectionEvent,
} from '../universal-embed-picker/universal-embed-picker.component';

const SECRET = 'icf-embed-dom-hmac-secret-key-at-least-32-utf8-bytes-2026!';
const HOST_ID = '11111111-1111-4111-8111-111111111111';
const DIAG_ID = '22222222-2222-4222-8222-222222222222';
const DIAG_VER_ID = '33333333-3333-4333-8333-333333333333';
const WF_ID = '44444444-4444-4444-8444-444444444444';
const WF_VER_ID = '55555555-5555-4555-8555-555555555555';

function makeIcfDiagramWithCard(): DiagramDocument {
  return {
    SchemaVersion: 2,
    ID: 'icf-embed-diag',
    Title: 'ICF Certification Review',
    Pages: [{ ID: 'page-review', Name: 'Review', Order: 0 }],
    Layers: [{ ID: 'layer-1', PageID: 'page-review', Name: 'Main', Order: 0, Visible: true, Locked: false }],
    Groups: [],
    Nodes: [
      {
        ID: 'n-kpi',
        Kind: 'card',
        Label: 'Renewal Metric',
        Position: { X: 40, Y: 40 },
        Size: { Width: 260, Height: 140 },
        Ports: [],
        Card: {
          Kind: 'EntityView',
          ViewID: '99999999-9999-4999-8999-999999999999',
          EntityName: 'ICF: Certifications',
          ValueField: 'SecretAmount',
          Display: 'kpi',
        },
        PageID: 'page-review',
        LayerID: 'layer-1',
        Data: { ResolvedAmount: 'SENTINEL_DOM_EMBED_9911' },
      },
    ],
    Edges: [],
  };
}

function createEmbedFrameInstance(): ArtifactEmbedFrameComponent {
  const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
  const sanitizer = { bypassSecurityTrustHtml: (v: string) => v } as unknown as DomSanitizer;
  const comp = Object.create(ArtifactEmbedFrameComponent.prototype) as ArtifactEmbedFrameComponent;
  Object.defineProperty(comp, 'cdr', { value: cdr });
  Object.defineProperty(comp, 'sanitizer', { value: sanitizer });
  Object.defineProperty(comp, 'parentAncestors', { value: null });
  // Initialize default fields used by the component
  Object.assign(comp, {
    initialized: false,
    destroyed: false,
    loadGeneration: 0,
    lastLoadedKey: null,
    _spec: null,
    _entityName: null,
    _viewEntity: null,
    _extraFilter: null,
    _artifactVersion: null,
    _artifactTypeName: null,
    _driverClass: null,
    _frozenSnapshot: null,
    _snapshotVerified: null,
    _presentationMode: false,
    _editable: false,
    _showHeader: true,
    _compact: false,
    _ancestorArtifactIDs: null,
    _hostArtifactID: null,
    _pageID: null,
    _liveLoadTimeoutMs: 15_000,
    _queryParameters: null,
    _serializedQueryParams: '',
    _effectiveQueryParameters: null,
    _effectiveComponentProps: {},
    frozenRevision: '',
    projectionGeneration: 0,
    cachedProjectedSnapKey: '',
    cachedProjectedSnap: null,
    cachedSnapshotProjectionError: null,
    cachedFrozenDiagramScene: null,
    cachedFrozenDiagramSvgHtml: null,
    cachedChildAncestorsKey: '',
    cachedChildAncestors: new Set<string>(),
    refreshTrigger: 0,
    ShowSnapshotBar: true,
    EmbeddedViewTypeConfigs: null,
    IsLoading: false,
    ErrorMessage: null,
    AccessDenied: false,
    CycleBlocked: false,
    DepthBlocked: false,
    CycleGuardMessage: null,
    ResolvedEntityInfo: null,
    ResolvedViewEntity: null,
    ResolvedViewTypeID: null,
    ResolvedViewTypeName: null,
    ResolvedArtifactVersion: null,
    ResolvedComponentSpec: null,
    ResolvedQueryId: null,
    ResolvedArtifactTypeName: '',
    ResolvedTitle: '',
    ResolvedVersionNumber: null,
    viewTypeIdByName: new Map<string, string>(),
    viewTypeNameById: new Map<string, string>(),
    LiveDataCompleted: { emit: vi.fn(), observed: false },
    RefreshRequested: { emit: vi.fn(), observed: false },
    DisplayModeChanged: { emit: vi.fn() },
    ViewTypeOverrideChanged: { emit: vi.fn() },
    OpenInTabRequested: { emit: vi.fn() },
    RemoveRequested: { emit: vi.fn() },
    FreezeRequested: { emit: vi.fn() },
    OpenEntityRecord: { emit: vi.fn() },
    NavigationRequested: { emit: vi.fn() },
    ContentCommitted: { emit: vi.fn() },
  });
  return comp;
}

describe('PR1-S43 Diagram & Workflow embeds across Docs, Sheets, and Slides (§2.7)', () => {
  beforeEach(() => {
    SetFrozenSnapshotSigningSecret(SECRET);
    vi.restoreAllMocks();
  });

  it('picker emits Diagram PageID + EmbedMode and forces Workflow to read-only Link on page flow', () => {
    const cdr = { markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
    const picker = Object.create(UniversalEmbedPickerComponent.prototype) as UniversalEmbedPickerComponent;
    Object.defineProperty(picker, 'cdr', { value: cdr });
    Object.assign(picker, {
      _visible: true,
      _allowedTabs: null,
      _initialTab: 'artifacts',
      _excludeArtifactIDs: null,
      _catalogItems: null,
      initialized: true,
      catalogLoaded: true,
      ActiveTab: 'artifacts',
      SearchQuery: '',
      SelectedViewTypeFilter: 'All',
      SelectedItem: null,
      SelectedDisplayMode: 'live',
      SelectedViewTypeOverride: '',
      SelectedPageID: '',
      SelectedEmbedMode: 'Link',
      CustomTitle: '',
      loadedItems: [],
      EmbedSelected: { emit: vi.fn() },
      Cancelled: { emit: vi.fn() },
    });

    const emitted: UniversalEmbedSelectionEvent[] = [];
    (picker.EmbedSelected as unknown as { emit: (e: UniversalEmbedSelectionEvent) => void }).emit = (e) => emitted.push(e);

    const diagItem: UniversalEmbedCatalogItem = {
      Id: DIAG_ID,
      Tab: 'artifacts',
      SourceKind: 'artifact',
      Title: 'ICF Certification Review',
      Subtitle: 'Diagram',
      Icon: 'fa-solid fa-shapes',
      Badge: 'Diagram',
      ArtifactTypeName: 'Diagram',
    };
    picker.SelectItem(diagItem);
    expect(picker.IsSelectedDiagram).toBe(true);
    picker.SelectedPageID = 'page-review';
    picker.SelectedEmbedMode = 'Inline';
    picker.OnConfirm();
    expect(emitted[0].PageID).toBe('page-review');
    expect(emitted[0].EmbedMode).toBe('Inline');

    const wfItem: UniversalEmbedCatalogItem = {
      Id: WF_ID,
      Tab: 'artifacts',
      SourceKind: 'artifact',
      Title: 'ICF Renewal Flow',
      Subtitle: 'Workflow',
      Icon: 'fa-solid fa-diagram-project',
      Badge: 'Workflow',
      ArtifactTypeName: 'Workflow',
    };
    picker.SelectItem(wfItem);
    expect(picker.IsSelectedWorkflow).toBe(true);
    expect(picker.SelectedPageID).toBe('flow');
    picker.SelectedEmbedMode = 'Inline'; // Must be forced back to 'Link' for Workflow
    picker.OnConfirm();
    expect(emitted[1].PageID).toBe('flow');
    expect(emitted[1].EmbedMode).toBe('Link');
  });

  it('renders verified frozen Diagram SVG with Restricted card mask, makes ZERO source requests after freeze, and fails closed when unverified or host unbound', () => {
    const scene = ProjectDiagramForFreeze(makeIcfDiagramWithCard(), {
      SourceType: 'Diagram',
      SourceArtifactID: DIAG_ID,
      SourceVersionID: DIAG_VER_ID,
      PageID: 'page-review',
    });
    const blockSpec: DocumentBlockSpec = {
      BlockID: 'blk-diag',
      Kind: 'Artifact',
      Mode: 'Frozen',
      ArtifactID: DIAG_ID,
      ArtifactType: 'Diagram',
      VersionID: DIAG_VER_ID,
      PageID: 'page-review',
      EmbedMode: 'Link',
    };
    const snapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-29T12:00:00.000Z',
      FrozenByUserID: 'u-1',
      FrozenByUserName: 'Claire Dubois',
      Columns: [],
      Rows: [],
      TotalRowCount: 0,
      ArtifactContentSnapshot: JSON.stringify(scene),
      ArtifactTypeSnapshot: 'Diagram',
      SecurityWarningAcknowledged: true,
      Binding: BuildBlockIdentityBinding(blockSpec, HOST_ID),
    };
    const signedSnap: FrozenBlockSnapshot = {
      ...snapBase,
      SnapshotContentHash: ComputeFrozenSnapshotHash(snapBase, SECRET),
    };

    const runViewsSpy = vi.fn();
    const resolvePermsSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions');
    const mockProvider = {
      CurrentUser: Object.assign(new UserInfo(), { ID: 'u-reader', Name: 'Reader' }),
      RunViews: runViewsSpy,
      RunView: vi.fn(),
      EntityByName: () => undefined,
    } as unknown as IMetadataProvider;

    const frame = createEmbedFrameInstance();
    frame.Provider = mockProvider;
    frame.HostArtifactID = HOST_ID;
    frame.PageID = 'page-review';
    frame.ArtifactTypeName = 'Diagram';
    frame.Spec = {
      SourceKind: 'artifact',
      TargetId: DIAG_ID,
      VersionId: DIAG_VER_ID,
      DisplayMode: 'snapshot',
      RefreshPolicy: 'manual',
    };
    frame.FrozenSnapshot = signedSnap;
    frame.SnapshotVerified = true;
    frame.ngOnInit();

    // ZERO source network calls in frozen mode!
    expect(runViewsSpy).not.toHaveBeenCalled();
    expect(resolvePermsSpy).not.toHaveBeenCalled();
    expect(frame.SnapshotProjectionError).toBeNull();
    expect(frame.FrozenDiagramScene?.Cards).toHaveLength(1);
    const renderedSvg = String(frame.FrozenDiagramSvgHtml ?? '');
    expect(renderedSvg).toContain('<svg');
    expect(renderedSvg).toContain('Restricted card');
    expect(renderedSvg).not.toContain('SENTINEL_DOM_EMBED_9911');
    expect(renderedSvg).not.toContain('Renewal Metric'); // Card-bearing node label masked!

    // Unverified snapshot fails closed!
    frame.SnapshotVerified = false;
    expect(frame.SnapshotProjectionError).toMatch(/verification/i);
    expect(frame.FrozenDiagramSvgHtml).toBeNull();

    // Missing HostArtifactID fails closed!
    frame.SnapshotVerified = true;
    frame.HostArtifactID = null;
    expect(frame.SnapshotProjectionError).toMatch(/host artifact binding/i);
    expect(frame.FrozenDiagramSvgHtml).toBeNull();
  });

  it('enforces read-only Workflow preview, handles load timeouts, and clears live content on permission revocation', async () => {
    const mockProvider = {
      CurrentUser: Object.assign(new UserInfo(), { ID: 'u-1', Name: 'Reader' }),
      RunViews: vi.fn(),
      RunView: vi.fn(),
      EntityByName: () => undefined,
    } as unknown as IMetadataProvider;

    const frame = createEmbedFrameInstance();
    frame.Provider = mockProvider;
    frame.Editable = true;
    frame.ArtifactTypeName = 'Workflow';
    frame.Spec = {
      SourceKind: 'artifact',
      TargetId: WF_ID,
      VersionId: WF_VER_ID,
      DisplayMode: 'live',
      RefreshPolicy: 'on_open',
    };
    // Workflow embeds MUST remain read-only even when host Editable is true (§2.7.1)
    expect(frame.IsWorkflowArtifactSource).toBe(true);
    expect(frame.EffectiveArtifactViewerReadOnly).toBe(true);

    // Timeout handling: stalled permission resolution aborts with clear timeout message
    frame.LiveLoadTimeoutMs = 25;
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(
      () => new Promise(() => undefined),
    );
    frame.ngOnInit();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(frame.ErrorMessage).toMatch(/timed out/i);

    // Permission revocation clears resolved live artifact and marks AccessDenied
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: 'diag-1',
      CanRead: false,
      CanEdit: false,
      CanDelete: false,
      CanShare: false,
      Source: 'Denied',
      Reason: 'Revoked by administrator',
    });
    frame.OnRefreshClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(frame.AccessDenied).toBe(true);
    expect(frame.ResolvedArtifactVersion).toBeNull();
    expect(frame.ErrorMessage).toContain('Revoked');
  });

  it('loads live Workflow & Diagram embeds via server-projected scene without fetching raw MJ: Artifact Versions Content or leaking Workflow sentinels (F-5)', async () => {
    const WF_PROMPT_SENTINEL = 'SENTINEL_LIVE_WF_PROMPT_NEVER_TO_BROWSER';
    const WF_INPUT_MAP_SENTINEL = 'SENTINEL_LIVE_WF_INPUT_MAPPING_TOKEN';
    const WF_OUTPUT_MAP_SENTINEL = 'SENTINEL_LIVE_WF_OUTPUT_MAPPING_TOKEN';
    const WF_COND_SENTINEL = 'SENTINEL_LIVE_WF_CONDITION_SECRET';

    const rawWorkflowDraft = {
      SchemaVersion: 1 as const,
      Kind: 'Flow' as const,
      Revision: 2,
      Agent: { Name: 'ICF Blind Tasting Workflow', Description: 'SENTINEL_WF_DESC_F5' },
      Base: {},
      ActionsByID: {},
      PromptsByID: {},
      SubAgentsByID: {},
      TriggersByID: {},
      Notifications: null,
      FixtureRefsByStepID: {},
      StepsByID: {
        'step-1': {
          Name: 'Verify Lot Seal',
          StepType: 'Prompt',
          StartingStep: true,
          Sequence: 1,
          PositionX: 80,
          PositionY: 60,
          Width: 220,
          Height: 80,
          PromptText: WF_PROMPT_SENTINEL,
          ActionInputMapping: { secret: WF_INPUT_MAP_SENTINEL },
          ActionOutputMapping: { out: WF_OUTPUT_MAP_SENTINEL },
        },
        'step-2': {
          Name: 'Assign Blind Jury',
          StepType: 'Human',
          StartingStep: false,
          Sequence: 2,
          PositionX: 80,
          PositionY: 220,
          Width: 220,
          Height: 80,
        },
      },
      PathsByID: {
        'path-1': {
          OriginStepID: 'step-1',
          DestinationStepID: 'step-2',
          Priority: 1,
          Sequence: 1,
          Condition: WF_COND_SENTINEL,
        },
      },
    };

    const serverProjectedScene = ProjectDiagramForFreeze(rawWorkflowDraft, {
      SourceType: 'Workflow',
      SourceArtifactID: WF_ID,
      SourceVersionID: WF_VER_ID,
      PageID: 'flow',
      Title: 'ICF Blind Tasting Workflow',
    });

    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: WF_ID,
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: false,
      Source: 'Owner',
      Reason: 'Test owner permission',
    });

    const requestedEntities: Array<{ EntityName: string; Fields?: string[]; ResultType?: string }> = [];
    const networkPayloads: string[] = [];

    const executeGqlSpy = vi.fn(async (_query: string, vars: Record<string, unknown>) => {
      expect(vars['hostArtifactId']).toBe(HOST_ID);
      const response = {
        ExecuteDocumentLiveBlock: {
          Success: true,
          AccessDenied: false,
          ResultJSON: JSON.stringify({
            BlockID: `embed-${WF_ID}`,
            Kind: 'Artifact',
            Mode: 'Live',
            Success: true,
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
            ArtifactContent: JSON.stringify(serverProjectedScene),
            ArtifactType: 'Workflow',
            ArtifactName: 'ICF Blind Tasting Workflow',
            ArtifactVersionNumber: 2,
            CanEditArtifact: false,
          }),
        },
      };
      networkPayloads.push(JSON.stringify(response));
      return response;
    });

    const runViewSpy = vi.fn(async (params: { EntityName: string; Fields?: string[]; ResultType?: string }) => {
      requestedEntities.push(params);
      if (params.EntityName === 'MJ: Artifacts') {
        const res = {
          Success: true,
          Results: [{ ID: WF_ID, Name: 'ICF Blind Tasting Workflow', Type: 'Workflow' }],
        };
        networkPayloads.push(JSON.stringify(res));
        return res;
      }
      throw new Error(`Unexpected RunView for entity '${params.EntityName}' — raw Artifact Versions must NEVER be fetched for live Workflow embeds!`);
    });

    const mockGqlProvider = {
      CurrentUser: Object.assign(new UserInfo(), { ID: 'u-reader', Name: 'Claire Reader' }),
      RunView: runViewSpy,
      RunViews: vi.fn(() => {
        throw new Error('RunViews must not fetch raw MJ: Artifact Versions for Workflow embeds.');
      }),
      ExecuteGQL: executeGqlSpy,
      EntityByName: () => undefined,
    } as unknown as IMetadataProvider;

    const frame = createEmbedFrameInstance();
    frame.Provider = mockGqlProvider;
    frame.HostArtifactID = HOST_ID;
    frame.PageID = 'flow';
    frame.Editable = true;
    frame.ArtifactTypeName = 'Workflow';
    frame.Spec = {
      SourceKind: 'artifact',
      TargetId: WF_ID,
      VersionId: WF_VER_ID,
      DisplayMode: 'live',
      RefreshPolicy: 'on_open',
    };

    frame.ngOnInit();
    await new Promise((resolve) => setTimeout(resolve, 30));

    // Only non-content metadata (`MJ: Artifacts`, simple) was requested — NEVER `MJ: Artifact Versions`
    expect(requestedEntities).toHaveLength(1);
    expect(requestedEntities[0].EntityName).toBe('MJ: Artifacts');
    expect(requestedEntities[0].ResultType).toBe('simple');
    expect(requestedEntities[0].Fields).not.toContain('Content');
    expect(executeGqlSpy).toHaveBeenCalledTimes(1);

    // No raw MJArtifactVersionEntity was hydrated (prevents instantiating an executable editor)
    expect(frame.ResolvedArtifactVersion).toBeNull();
    expect(frame.ErrorMessage).toBeNull();
    expect(frame.AccessDenied).toBe(false);
    expect(frame.LiveProjectedDiagramScene?.SourceType).toBe('Workflow');

    const renderedSvg = String(frame.LiveProjectedDiagramSvgHtml ?? '');
    expect(renderedSvg).toContain('<svg');
    expect(renderedSvg).toContain('Verify Lot Seal');
    expect(renderedSvg).toContain('Assign Blind Jury');

    const combinedWireAndDom = `${networkPayloads.join('\n')}\n${renderedSvg}`;
    expect(combinedWireAndDom).not.toContain(WF_PROMPT_SENTINEL);
    expect(combinedWireAndDom).not.toContain(WF_INPUT_MAP_SENTINEL);
    expect(combinedWireAndDom).not.toContain(WF_OUTPUT_MAP_SENTINEL);
    expect(combinedWireAndDom).not.toContain(WF_COND_SENTINEL);
    expect(combinedWireAndDom).not.toContain('SENTINEL_WF_DESC_F5');
  });
});
