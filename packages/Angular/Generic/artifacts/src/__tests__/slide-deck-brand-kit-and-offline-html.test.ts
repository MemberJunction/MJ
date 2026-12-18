/**
 * @vitest-environment jsdom
 */
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Injector, runInInjectionContext, ChangeDetectorRef } from '@angular/core';
import {
  EntityInfo,
  type IMetadataProvider,
  UserInfo,
} from '@memberjunction/core';
import {
  BrandKitEngine,
  ComputeFrozenSnapshotHash,
  DocumentLiveBlockEngine,
  MJArtifactVersionEntity,
  MJBrandEntity,
  MJBrandKitEntity,
  MJBrandKitVersionEntity,
  SlideDeckEngine,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
  type ResolvedBrandKit,
  type SlideDeckSpec,
} from '@memberjunction/core-entities';
import { SlideDeckArtifactViewerComponent } from '../lib/components/plugins/slide-deck-artifact-viewer.component';
import { SlideDeckExportService } from '../lib/services/slide-deck-export.service';
import { DocumentCollaborationService } from '../lib/services/document-collaboration.service';

// Minimal valid 1x1 PNG binary (89 50 4E 47 0D 0A 1A 0A ...)
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const SAMPLE_PNG_DATA_URI = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;
const SAMPLE_PNG_BYTES = Uint8Array.from(Buffer.from(SAMPLE_PNG_BASE64, 'base64'));

const TEST_BRAND_ID = '11111111-1111-4111-8111-111111111101';
const TEST_KIT_ID = '22222222-2222-4222-8222-222222222202';
const TEST_VERSION_ID = '33333333-3333-4333-8333-333333333303';
const TEST_ARTIFACT_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER_ARTIFACT_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const TEST_ROLE_ID = 'cccccccc-3333-4333-8333-333333333333';
const TEST_HMAC_SECRET = 'test-ng-artifacts-offline-html-secret-32bytes!!';

function buildEntityInfo(
  entityId: string,
  name: string,
  fields: Array<{ Name: string; Type: string; IsPrimaryKey?: boolean; AllowRead?: boolean }>,
  options?: { FieldLevelSecurityApplies?: boolean },
): EntityInfo {
  return new EntityInfo({
    ID: entityId,
    Name: name,
    BaseTable: name.replace(/^MJ:\s*/, '').replace(/\s+/g, ''),
    BaseView: `vw${name.replace(/^MJ:\s*/, '').replace(/\s+/g, '')}`,
    Permissions: [{ EntityID: entityId, RoleID: TEST_ROLE_ID, CanRead: true }],
    Fields: fields.map((f, idx) => ({
      ID: `${entityId}-f-${idx}`,
      EntityID: entityId,
      Sequence: idx + 1,
      Name: f.Name,
      Entity: name,
      Type: f.Type,
      IsPrimaryKey: Boolean(f.IsPrimaryKey),
      AllowsNull: !f.IsPrimaryKey,
      AllowUpdateAPI: !f.IsPrimaryKey,
      ...(options?.FieldLevelSecurityApplies && f.AllowRead === false
        ? {
            FieldPermissions: [
              {
                RoleID: TEST_ROLE_ID,
                CanRead: false,
                CanUpdate: false,
              },
            ],
          }
        : {}),
    })),
  });
}

function buildMockResolvedBrandKit(overrides?: {
  BrandName?: string;
  KitName?: string;
  PrimaryColor?: string;
  AccentColor?: string;
  HeadingFont?: string;
  BodyFont?: string;
  LegalName?: string;
}): ResolvedBrandKit {
  const brandInfo = buildEntityInfo('ent-brand', 'MJ: Brands', [
    { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
    { Name: 'Name', Type: 'nvarchar' },
    { Name: 'Slug', Type: 'nvarchar' },
    { Name: 'Status', Type: 'nvarchar' },
    { Name: 'Configuration', Type: 'nvarchar' },
  ]);
  const kitInfo = buildEntityInfo('ent-kit', 'MJ: Brand Kits', [
    { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
    { Name: 'Name', Type: 'nvarchar' },
    { Name: 'BrandID', Type: 'uniqueidentifier' },
    { Name: 'CurrentPublishedVersionID', Type: 'uniqueidentifier' },
    { Name: 'Status', Type: 'nvarchar' },
  ]);
  const versionInfo = buildEntityInfo('ent-ver', 'MJ: Brand Kit Versions', [
    { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
    { Name: 'BrandKitID', Type: 'uniqueidentifier' },
    { Name: 'VersionNumber', Type: 'int' },
    { Name: 'Status', Type: 'nvarchar' },
    { Name: 'Configuration', Type: 'nvarchar' },
    { Name: 'AssetSnapshot', Type: 'nvarchar' },
  ]);

  const brand = new MJBrandEntity(brandInfo);
  brand.Hydrate({
    ID: TEST_BRAND_ID,
    Name: overrides?.BrandName ?? 'Northstar Systems',
    Slug: 'northstar-systems',
    Status: 'Active',
    Configuration: JSON.stringify({
      LegalName: overrides?.LegalName ?? 'Northstar Systems, Inc.',
      DefaultPostalAddress: '500 Harbor Ave, Seattle, WA 98101',
    }),
  });

  const kit = new MJBrandKitEntity(kitInfo);
  kit.Hydrate({
    ID: TEST_KIT_ID,
    Name: overrides?.KitName ?? 'Northstar Executive Kit',
    BrandID: TEST_BRAND_ID,
    CurrentPublishedVersionID: TEST_VERSION_ID,
    Status: 'Active',
  });

  const style = {
    Palette: [
      { Name: 'Brand Primary', Value: overrides?.PrimaryColor ?? '#1D4ED8' },
      { Name: 'Accent', Value: overrides?.AccentColor ?? '#059669' },
      { Name: 'Canvas Background', Value: '#FFFFFF' },
      { Name: 'Card Surface', Value: '#F8FAFC' },
      { Name: 'Ink Text', Value: '#0F172A' },
      { Name: 'Muted Subtle', Value: '#475569' },
    ],
    Typography: [
      { Role: 'Headline', FontFamily: overrides?.HeadingFont ?? 'Plus Jakarta Sans', Weight: 700 },
      { Role: 'Body', FontFamily: overrides?.BodyFont ?? 'Source Sans 3', Weight: 400 },
    ],
  };

  const webTokens = {
    BorderRadiusPx: 14,
    ButtonStyle: 'rounded' as const,
  };

  const configuration = {
    Style: style,
    WebTokens: webTokens,
    EditorialVoice: {
      ToneTraits: ['Direct', 'Analytical'],
      KeyMessagingPillars: ['Operational Clarity'],
    },
    NeverInvent: ['Unverified projections'],
    CanonConceptRefs: [],
  };

  const version = new MJBrandKitVersionEntity(versionInfo);
  version.Hydrate({
    ID: TEST_VERSION_ID,
    BrandKitID: TEST_KIT_ID,
    VersionNumber: 2,
    Status: 'Published',
    Configuration: JSON.stringify(configuration),
    AssetSnapshot: JSON.stringify([]),
  });

  return {
    Brand: brand,
    BrandKit: kit,
    BrandKitVersion: version,
    IsPinnedVersion: false,
    VersionNumber: 2,
    Configuration: configuration,
    Style: style,
    Voice: null,
    EditorialVoice: configuration.EditorialVoice,
    GenerationPolicy: {
      AllowGeneratedImages: true,
      AllowGeneratedVideo: false,
      AllowSyntheticPeople: false,
      AvoidSubjects: [],
    },
    NeverInvent: configuration.NeverInvent,
    WebTokens: webTokens,
    CanonConceptRefs: [],
    AssetSnapshot: [],
  };
}

function makeArtifactVersionEntity(props: {
  ID: string;
  ArtifactID: string;
  VersionNumber: number;
  Name: string;
  Content: string;
}): MJArtifactVersionEntity {
  const entity = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
  Object.defineProperties(entity, {
    ID: { value: props.ID, enumerable: true },
    ArtifactID: { value: props.ArtifactID, enumerable: true },
    VersionNumber: { value: props.VersionNumber, enumerable: true },
    Name: { value: props.Name, enumerable: true },
    Content: { value: props.Content, enumerable: true },
    Configuration: { value: null, writable: true, enumerable: true },
  });
  return entity;
}

function buildSignedFrozenSnapshot(params: {
  BlockID: string;
  Kind: DocumentBlockSpec['Kind'];
  SourceTargetID: string;
  EntityName?: string;
  Columns: Array<{ Name: string; DisplayName: string; Type: string }>;
  Rows: Array<Record<string, string | number | boolean | null>>;
  ArtifactID?: string;
  TamperHash?: boolean;
}): FrozenBlockSnapshot {
  const base: FrozenBlockSnapshot = {
    FrozenAt: '2026-06-15T12:00:00.000Z',
    FrozenByUserID: 'user-author-1',
    FrozenByUserName: 'Jordan Author',
    SecurityWarningAcknowledged: true,
    ...(params.EntityName ? { EntityName: params.EntityName } : {}),
    Binding: {
      BlockID: params.BlockID,
      Kind: params.Kind,
      SourceTargetID: params.SourceTargetID,
      ...(params.ArtifactID ? { ArtifactID: params.ArtifactID } : {}),
    },
    Columns: params.Columns,
    Rows: params.Rows,
    TotalRowCount: params.Rows.length,
  };
  const hash = ComputeFrozenSnapshotHash(base, TEST_HMAC_SECRET);
  return {
    ...base,
    SnapshotContentHash: params.TamperHash ? 'hmac-sha256:00000000000000000000000000000000' : hash,
  };
}

function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

describe('SlideDeckExportService — Standalone Offline HTML & Brand Kit Export', () => {
  let exportService: SlideDeckExportService;
  let collabService: DocumentCollaborationService;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    DocumentLiveBlockEngine.Instance.SetSigningSecret(TEST_HMAC_SECRET);
    collabService = new DocumentCollaborationService();
    exportService = new SlideDeckExportService(collabService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('produces 100% self-contained offline HTML with zero external script/link/img URLs and preserves Brand Kit styling', () => {
    const resolved = buildMockResolvedBrandKit({
      BrandName: 'Northstar Systems',
      PrimaryColor: '#1D4ED8',
      AccentColor: '#059669',
      HeadingFont: 'Plus Jakarta Sans',
      BodyFont: 'Source Sans 3',
    });
    let deck = SlideDeckEngine.Instance.CreateDefaultDeck('Q4 Board Review <script>alert(1)</script> 🚀', 'deck-offline-1');
    deck = SlideDeckEngine.Instance.ApplyBrandKitToDeck(deck, resolved, {
      LogoDataUri: SAMPLE_PNG_DATA_URI,
      IncludeLegalFooter: true,
    });
    // Add an external image region to confirm StrictOffline omits external URLs
    const added = SlideDeckEngine.Instance.AddSlide(deck, {
      Layout: 'FullBleedImage',
      Title: 'External Asset Test | Pipe & Line\nBreak',
    });
    added.AddedSlide.Regions[0].Kind = 'image';
    added.AddedSlide.Regions[0].ImageUrl = 'https://cdn.example.invalid/external-photo.png';
    added.AddedSlide.Regions[0].ImageAlt = 'External chart photo';
    deck = added.Deck;

    const resultsMap = new Map<string, DocumentBlockExecutionResult>([
      [
        'slide-blk-ev-1',
        {
          Success: true,
          BlockID: 'slide-blk-ev-1',
          Kind: 'EntityView',
          Mode: 'Live',
          Columns: [
            { Name: 'Name', DisplayName: 'Initiative', Type: 'nvarchar' },
            { Name: 'Status', DisplayName: 'Status', Type: 'nvarchar' },
          ],
          Rows: [{ Name: 'Offline HTML Deck | a|b', Status: 'Shipped ✅' }],
          TotalRowCount: 1,
        },
      ],
    ]);

    const pkg = exportService.ExportToStandaloneHtmlPackage(deck, resultsMap, {
      ID: 'user-1',
      Name: 'Jordan Author',
    });

    expect(pkg.Html).toContain('<!DOCTYPE html>');
    expect(pkg.SlideCount).toBe(4);
    expect(pkg.FrozenBlockCount).toBe(1);
    expect(pkg.BrandKitApplied).toBe(true);
    expect(pkg.EmbeddedImageCount).toBeGreaterThanOrEqual(1);

    // Zero external network requests
    expect(pkg.Html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(pkg.Html).not.toMatch(/<link\b[^>]*\bhref\s*=/i);
    expect(pkg.Html).not.toMatch(/<img\b[^>]*\bsrc\s*=\s*["']https?:/i);
    expect(pkg.Html).not.toContain('cdn.example.invalid');

    // Brand Kit styling & logo data URI preserved
    expect(pkg.Html).toContain('#1D4ED8');
    expect(pkg.Html).toContain('#059669');
    expect(pkg.Html).toContain('Plus Jakarta Sans');
    expect(pkg.Html).toContain('Source Sans 3');
    expect(pkg.Html).toContain(SAMPLE_PNG_DATA_URI);
    expect(pkg.Html).toContain('Northstar Systems');

    // Frozen live block data & XSS escaping
    expect(pkg.Html).toContain('Offline HTML Deck | a|b');
    expect(pkg.Html).toContain('Shipped ✅');
    expect(pkg.Html).not.toContain('<script>alert(1)</script>');
    expect(pkg.Html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('rasterizes whiteboard/diagram blocks and encodes explicit RasterizedImagesByBlockId PNG bytes to base64 data URIs', () => {
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Visual Architecture Deck', 'deck-visual-1');
    const whiteboardBlock: DocumentBlockSpec = {
      BlockID: 'blk-wb-1',
      Kind: 'Artifact',
      ArtifactType: 'Whiteboard',
      ArtifactID: 'wb-art-1',
      Mode: 'Live',
      Title: 'System Architecture Diagram',
    };
    const explicitBlock: DocumentBlockSpec = {
      BlockID: 'blk-custom-visual-1',
      Kind: 'DashboardPart',
      Mode: 'Live',
      Title: 'Custom KPI Visual',
    };
    deck.Slides[1].Regions = [
      {
        RegionID: 'wb-region',
        Label: 'Architecture Whiteboard',
        Kind: 'mj-block',
        MarkdownContent: '',
        BlockSpec: whiteboardBlock,
      },
      {
        RegionID: 'custom-visual-region',
        Label: 'Custom Visual',
        Kind: 'mj-block',
        MarkdownContent: '',
        BlockSpec: explicitBlock,
      },
    ];

    const pkg = exportService.ExportToStandaloneHtmlPackage(
      deck,
      new Map(),
      { ID: 'user-1', Name: 'Jordan Author' },
      {
        RasterizedImagesByBlockId: new Map<string, Uint8Array>([['blk-custom-visual-1', SAMPLE_PNG_BYTES]]),
      },
    );

    expect(pkg.EmbeddedImageCount).toBe(2);
    expect(pkg.Html).toContain('class="deck-block-raster"');
    expect(pkg.Html).toContain(`src="${SAMPLE_PNG_DATA_URI}"`);
    const rasterImgMatches = pkg.Html.match(/<img class="deck-block-raster" src="data:image\/png;base64,/g) ?? [];
    expect(rasterImgMatches).toHaveLength(2);
  });

  it('honors host-bound verified frozen snapshots and fails closed on unverified/tampered snapshots without leaking raster PNGs', () => {
    const verifiedSnap = buildSignedFrozenSnapshot({
      BlockID: 'blk-verified',
      Kind: 'SavedQuery',
      SourceTargetID: 'query-ok',
      ArtifactID: TEST_ARTIFACT_ID,
      Columns: [{ Name: 'Metric', DisplayName: 'Metric', Type: 'nvarchar' }],
      Rows: [{ Metric: 'Verified Throughput 99.9%' }],
    });
    const tamperedSnap = buildSignedFrozenSnapshot({
      BlockID: 'blk-tampered',
      Kind: 'SavedQuery',
      SourceTargetID: 'query-bad',
      ArtifactID: TEST_ARTIFACT_ID,
      Columns: [{ Name: 'Secret', DisplayName: 'Secret', Type: 'nvarchar' }],
      Rows: [{ Secret: 'FORGED-PAYLOAD-MUST-NOT-LEAK' }],
      TamperHash: true,
    });
    const wrongHostSnap = buildSignedFrozenSnapshot({
      BlockID: 'blk-wrong-host',
      Kind: 'SavedQuery',
      SourceTargetID: 'query-other',
      ArtifactID: OTHER_ARTIFACT_ID,
      Columns: [{ Name: 'Other', DisplayName: 'Other', Type: 'nvarchar' }],
      Rows: [{ Other: 'CROSS-ARTIFACT-REPLAY-MUST-NOT-LEAK' }],
    });

    const verifiedBlock: DocumentBlockSpec = {
      BlockID: 'blk-verified',
      Kind: 'SavedQuery',
      QueryID: 'query-ok',
      Mode: 'Frozen',
      Title: 'Verified Operational Query',
      FrozenSnapshot: verifiedSnap,
    };
    const tamperedBlock: DocumentBlockSpec = {
      BlockID: 'blk-tampered',
      Kind: 'SavedQuery',
      QueryID: 'query-bad',
      Mode: 'Frozen',
      DisplayMode: 'chart',
      ChartType: 'bar',
      Title: 'Tampered Chart Query',
      FrozenSnapshot: tamperedSnap,
    };
    const wrongHostBlock: DocumentBlockSpec = {
      BlockID: 'blk-wrong-host',
      Kind: 'SavedQuery',
      QueryID: 'query-other',
      Mode: 'Frozen',
      Title: 'Cross-Host Replayed Query',
      FrozenSnapshot: wrongHostSnap,
    };

    const deck: SlideDeckSpec = {
      ...SlideDeckEngine.Instance.CreateDefaultDeck('Security Audit Deck', 'deck-sec-1'),
      Slides: [
        {
          SlideID: 'slide-sec-1',
          SlideNumber: 1,
          Layout: 'TwoColumn',
          Title: 'Snapshot Provenance Check',
          SpeakerNotes: '',
          Regions: [
            { RegionID: 'r-ok', Label: 'Verified', Kind: 'mj-block', MarkdownContent: '', BlockSpec: verifiedBlock },
            { RegionID: 'r-bad', Label: 'Tampered', Kind: 'mj-block', MarkdownContent: '', BlockSpec: tamperedBlock },
            { RegionID: 'r-wrong', Label: 'Wrong Host', Kind: 'mj-block', MarkdownContent: '', BlockSpec: wrongHostBlock },
          ],
        },
      ],
    };

    const resultsMap = new Map<string, DocumentBlockExecutionResult>();
    const verifiedCacheKey = DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(
      verifiedBlock,
      TEST_ARTIFACT_ID,
    );

    const pkg = exportService.ExportToStandaloneHtmlPackage(
      deck,
      resultsMap,
      { ID: 'user-1', Name: 'Jordan Author' },
      {
        HostArtifactID: TEST_ARTIFACT_ID,
        VerifiedSnapshotKeys: new Set<string>([verifiedCacheKey]),
        // Even if caller supplies a raster PNG for the tampered block, export MUST fail closed
        RasterizedImagesByBlockId: new Map<string, Uint8Array>([['blk-tampered', SAMPLE_PNG_BYTES]]),
      },
    );

    expect(pkg.Html).toContain('Verified Throughput 99.9%');
    expect(pkg.Html).not.toContain('FORGED-PAYLOAD-MUST-NOT-LEAK');
    expect(pkg.Html).not.toContain('CROSS-ARTIFACT-REPLAY-MUST-NOT-LEAK');
    expect(pkg.Html).not.toContain(SAMPLE_PNG_DATA_URI);
    expect(pkg.Html).toContain('data-block-id="blk-tampered" data-block-status="unverified"');
    expect(pkg.Html).toContain('data-block-id="blk-wrong-host" data-block-status="unverified"');
  });

  it('scrubs entity-backed frozen columns under viewer FLS and suppresses raster bypass when columns are scrubbed', () => {
    const entityInfo = buildEntityInfo(
      'ent-accounts-fls',
      'ProtectedAccounts',
      [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowRead: true },
        { Name: 'PublicName', Type: 'nvarchar', AllowRead: true },
        { Name: 'PrivateMargin', Type: 'decimal', AllowRead: false },
      ],
    );
    vi.spyOn(entityInfo, 'FieldLevelSecurityApplies', 'get').mockReturnValue(true);
    vi.spyOn(entityInfo, 'GetDeniedReadFields').mockReturnValue(new Set(['privatemargin']));

    const viewerUser = new UserInfo(undefined, {
      ID: 'user-limited-1',
      Name: 'Limited Viewer',
      Email: 'limited@example.org',
      IsActive: true,
      UserRoles: [{ UserID: 'user-limited-1', RoleID: TEST_ROLE_ID, Role: 'Standard' }],
    });

    const mockProvider = {
      CurrentUser: viewerUser,
      Entities: [entityInfo],
      EntityByName: (name: string) => (name === 'ProtectedAccounts' ? entityInfo : undefined),
    } as Partial<IMetadataProvider> as IMetadataProvider;

    const flsSnap = buildSignedFrozenSnapshot({
      BlockID: 'blk-fls-chart',
      Kind: 'EntityView',
      SourceTargetID: 'ProtectedAccounts',
      EntityName: 'ProtectedAccounts',
      ArtifactID: TEST_ARTIFACT_ID,
      Columns: [
        { Name: 'PublicName', DisplayName: 'Account', Type: 'nvarchar' },
        { Name: 'PrivateMargin', DisplayName: 'Margin', Type: 'decimal' },
      ],
      Rows: [{ PublicName: 'Atlas Group', PrivateMargin: 'CONFIDENTIAL_98765' }],
    });

    const flsBlock: DocumentBlockSpec = {
      BlockID: 'blk-fls-chart',
      Kind: 'EntityView',
      EntityName: 'ProtectedAccounts',
      Mode: 'Frozen',
      DisplayMode: 'chart',
      ChartType: 'bar',
      Title: 'Account Metrics',
      FrozenSnapshot: flsSnap,
    };

    const deck: SlideDeckSpec = {
      ...SlideDeckEngine.Instance.CreateDefaultDeck('FLS Export Deck', 'deck-fls-1'),
      Slides: [
        {
          SlideID: 'slide-fls-1',
          SlideNumber: 1,
          Layout: 'LiveDataSlide',
          Title: 'Protected Data',
          SpeakerNotes: '',
          Regions: [
            { RegionID: 'r-fls', Label: 'Protected Chart', Kind: 'mj-block', MarkdownContent: '', BlockSpec: flsBlock },
          ],
        },
      ],
    };

    const snapKey = DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(flsBlock, TEST_ARTIFACT_ID);
    const pkg = exportService.ExportToStandaloneHtmlPackage(
      deck,
      new Map(),
      viewerUser,
      {
        HostArtifactID: TEST_ARTIFACT_ID,
        VerifiedSnapshotKeys: new Set<string>([snapKey]),
        ContextUser: viewerUser,
        Provider: mockProvider,
        RasterizedImagesByBlockId: new Map<string, Uint8Array>([['blk-fls-chart', SAMPLE_PNG_BYTES]]),
      },
    );

    // Allowed column renders, restricted column NEVER appears, and pre-rendered PNG bypass is suppressed
    expect(pkg.Html).toContain('Atlas Group');
    expect(pkg.Html).not.toContain('CONFIDENTIAL_98765');
    expect(pkg.Html).not.toContain(SAMPLE_PNG_DATA_URI);
    const frozenOut = SlideDeckEngine.Instance.ExtractRegionBlockSpec(pkg.FrozenDeck.Slides[0].Regions[0]);
    expect(frozenOut?.FrozenSnapshot?.Columns.map((c) => c.Name)).toEqual(['PublicName']);
  });

  it('DownloadStandaloneHtml triggers a text/html Blob download and normalizes the .html extension', async () => {
    const downloads: Array<{ fileName: string; blob: Blob }> = [];
    let latestBlob: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      latestBlob = blob;
      return 'blob:offline-html';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      if (latestBlob) {
        downloads.push({ fileName: this.download, blob: latestBlob });
      }
    });

    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Offline Briefing', 'deck-dl-1');
    const pkg1 = exportService.DownloadStandaloneHtml(deck, new Map(), 'q4-briefing');
    const pkg2 = exportService.DownloadStandaloneHtml(deck, new Map(), 'already-named.html');

    expect(downloads).toHaveLength(2);
    expect(downloads[0].fileName).toBe('q4-briefing.html');
    expect(downloads[1].fileName).toBe('already-named.html');
    expect(downloads[0].blob.type).toContain('text/html');
    const downloadedText = await readBlobText(downloads[0].blob);
    expect(downloadedText).toBe(pkg1.Html);
    expect(pkg2.SlideCount).toBe(3);
  });
});

describe('SlideDeckArtifactViewerComponent — Offline HTML Export & Brand Kit Selector', () => {
  let exportService: SlideDeckExportService;
  let collabService: DocumentCollaborationService;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    collabService = new DocumentCollaborationService();
    exportService = new SlideDeckExportService(collabService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  function createComponent(options?: { readonly?: boolean; artifactId?: string; deck?: SlideDeckSpec }): SlideDeckArtifactViewerComponent {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
        { provide: DocumentCollaborationService, useValue: collabService },
        { provide: SlideDeckExportService, useValue: exportService },
      ],
    });
    const comp = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    const deck = options?.deck ?? SlideDeckEngine.Instance.CreateDefaultDeck('Executive Roadmap', 'deck-comp-1');
    comp.artifactVersion = makeArtifactVersionEntity({
      ID: 'ver-comp-1',
      ArtifactID: options?.artifactId ?? '',
      VersionNumber: 1,
      Name: deck.Title,
      Content: SlideDeckEngine.Instance.SerializeDeckSpec(deck),
    });
    comp.readonly = options?.readonly ?? false;
    comp.ngOnInit();
    return comp;
  }

  it('includes Offline HTML in GetExportOptions() and AllToolbarItems and delegates cleanly via RunExport / ExecuteToolbarItem', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:offline-deck');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const comp = createComponent();
    const options = comp.GetExportOptions();
    const htmlOption = options.find((o) => o.Key === 'html-offline');
    expect(htmlOption).toBeDefined();
    expect(htmlOption?.Label).toBe('Offline HTML (.html)');

    const toolbarItem = comp.AllToolbarItems.find((i) => i.Key === 'export-html');
    expect(toolbarItem).toBeDefined();
    expect(toolbarItem?.TestId).toBe('export-html-btn');

    const spy = vi.spyOn(comp, 'OnExportOfflineHtml');
    await comp.RunExport('html-offline');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(comp.LastExportedOfflineHtmlSummary).not.toBeNull();
    expect(comp.LastExportedOfflineHtmlSummary?.SlideCount).toBe(3);
    expect(comp.LastExportedOfflineHtmlSummary?.ByteLength).toBeGreaterThan(500);

    comp.ExecuteToolbarItem(toolbarItem!, false);
    expect(spy).toHaveBeenCalledTimes(2);
    comp.ngOnDestroy();
  });

  it('LoadAvailableBrandKits loads kits safely and falls back to cached kits when BrandKitEngine.Config() throws', async () => {
    const resolved = buildMockResolvedBrandKit();
    vi.spyOn(BrandKitEngine.Instance, 'Config').mockRejectedValue(new Error('No metadata provider configured'));
    vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([resolved.BrandKit]);

    const comp = createComponent();
    await comp.LoadAvailableBrandKits(true);

    expect(comp.IsLoadingBrandKits).toBe(false);
    expect(comp.AvailableBrandKits).toHaveLength(1);
    expect(comp.AvailableBrandKits[0].ID).toBe(TEST_KIT_ID);
    expect(comp.AvailableBrandKits[0].Name).toBe('Northstar Executive Kit');
    comp.ngOnDestroy();
  });

  it('OnApplyBrandKit resolves the Brand Kit, updates Deck Theme & Master, syncs Yjs/Raw JSON, and honors readonly guards', async () => {
    const resolved = buildMockResolvedBrandKit({
      BrandName: 'Northstar Systems',
      KitName: 'Northstar Executive Kit',
      PrimaryColor: '#0F766E',
      AccentColor: '#D97706',
      HeadingFont: 'Montserrat',
      BodyFont: 'Inter',
      LegalName: 'Northstar Systems LLC',
    });
    resolved.AssetSnapshot = [
      {
        AssetID: '44444444-4444-4444-8444-444444444444',
        FileID: '44444444-4444-4444-8444-444444444445',
        AssetType: 'Logo',
        Name: 'Northstar Primary Logo',
        IsPrimary: true,
        PublicURL: 'https://cdn.northstar.example/logo-dark.png',
      },
    ];
    vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([resolved.BrandKit]);
    const resolveSpy = vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockResolvedValue(resolved);

    const comp = createComponent({ readonly: false });
    const sessionMetaSpy = comp.CollaborationSession
      ? vi.spyOn(comp.CollaborationSession, 'UpdateDeckMeta')
      : null;

    await comp.OnApplyBrandKit(TEST_KIT_ID);

    expect(resolveSpy).toHaveBeenCalledWith({ brandKitId: TEST_KIT_ID });
    expect(comp.Deck.Theme.BrandKitID).toBe(TEST_KIT_ID);
    expect(comp.Deck.Theme.BrandKitVersionID).toBe(TEST_VERSION_ID);
    expect(comp.Deck.Theme.BrandName).toBe('Northstar Systems');
    expect(comp.Deck.Theme.PrimaryColor.toUpperCase()).toBe('#0F766E');
    expect(comp.Deck.Theme.HeadingFont).toContain('Montserrat');
    expect(comp.Deck.Master.BrandKitID).toBe(TEST_KIT_ID);
    expect(comp.Deck.Master.BrandKitVersionID).toBe(TEST_VERSION_ID);
    expect(comp.Deck.Master.OrganizationName).toBe('Northstar Systems');
    expect(comp.Deck.Master.LegalFooterText).toContain('Northstar Systems LLC');
    expect(comp.SelectedBrandKitID).toBe(TEST_KIT_ID);
    expect(comp.ActiveBrandKitName).toBe('Northstar Systems');
    expect(comp.IsBrandKitActive(TEST_KIT_ID.toUpperCase())).toBe(true);
    expect(comp.RawDeckJsonText).toContain(TEST_KIT_ID);
    expect(comp.BrandKitApplyError).toBe('');
    if (sessionMetaSpy) {
      expect(sessionMetaSpy).toHaveBeenCalledTimes(1);
    }

    // Exporting offline HTML now reports BrandKitApplied: true and auto-inlines external logo URLs
    URL.createObjectURL = vi.fn(() => 'blob:branded-offline');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const logoPngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x01]);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(logoPngBytes, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    );
    const exported = await comp.OnExportOfflineHtml();
    expect(exported.BrandKitApplied).toBe(true);
    expect(exported.EmbeddedImageCount).toBeGreaterThanOrEqual(1);
    expect(exported.Html).toContain('data:image/png;base64,');
    expect(exported.Html).not.toContain('https://cdn.northstar.example/logo-dark.png');
    expect(comp.LastExportedOfflineHtmlSummary?.BrandKitApplied).toBe(true);
    expect(comp.LastExportedOfflineHtmlSummary?.EmbeddedImageCount).toBeGreaterThanOrEqual(1);

    // Switching back to a Theme Preset clears SelectedBrandKitID cleanly
    comp.OnSelectThemePreset('slate-minimal');
    expect(comp.SelectedBrandKitID).toBe('');

    // Null resolution sets a clear error message without mutating the deck
    resolveSpy.mockResolvedValueOnce(null);
    await comp.OnApplyBrandKit('99999999-9999-4999-8999-999999999999');
    expect(comp.BrandKitApplyError).toContain('Unable to resolve');

    // Read-only viewer ignores OnApplyBrandKit
    comp.readonly = true;
    resolveSpy.mockClear();
    await comp.OnApplyBrandKit(TEST_KIT_ID);
    expect(resolveSpy).not.toHaveBeenCalled();

    comp.ngOnDestroy();
  });

  it('auto-fetches and base64-inlines external brand logos and slide images while failing soft on unsafe or broken assets', async () => {
    const exportService = new SlideDeckExportService();
    const logoUrl = 'https://cdn.northstar.example/logo.png';
    const photoUrl = 'https://cdn.northstar.example/stage-photo.jpg';
    const preEmbeddedUrl = 'https://cdn.northstar.example/already-embedded.png';
    const svgUrl = 'https://cdn.northstar.example/unsafe-vector.svg';
    const hugeUrl = 'https://cdn.northstar.example/huge.png';
    const missingUrl = 'https://cdn.northstar.example/missing.png';

    const deck: SlideDeckSpec = {
      ...SlideDeckEngine.Instance.CreateDefaultDeck('Conference Keynote', 'deck-inline-assets'),
      Master: {
        ...SlideDeckEngine.Instance.CreateDefaultDeck('Conference Keynote', 'deck-inline-assets').Master,
        OrganizationName: 'Northstar Systems',
        LogoUrl: logoUrl,
      },
      Slides: [
        {
          SlideID: 'slide-assets-1',
          SlideNumber: 1,
          Layout: 'TwoColumn',
          Title: 'Visual Proof',
          SpeakerNotes: 'All visuals render without venue Wi-Fi.',
          Regions: [
            { RegionID: 'r-photo', Label: 'Stage Photo', Kind: 'image', MarkdownContent: '', ImageUrl: photoUrl, ImageAlt: 'Stage photo' },
            { RegionID: 'r-dup', Label: 'Repeated Photo', Kind: 'image', MarkdownContent: '', ImageUrl: photoUrl, ImageAlt: 'Repeated' },
            { RegionID: 'r-pre', Label: 'Pre-Embedded', Kind: 'image', MarkdownContent: '', ImageUrl: preEmbeddedUrl, ImageAlt: 'Pre-embedded' },
            { RegionID: 'r-svg', Label: 'SVG Blocked', Kind: 'image', MarkdownContent: '', ImageUrl: svgUrl, ImageAlt: 'SVG blocked' },
            { RegionID: 'r-huge', Label: 'Oversized Blocked', Kind: 'image', MarkdownContent: '', ImageUrl: hugeUrl, ImageAlt: 'Oversized' },
            { RegionID: 'r-missing', Label: 'Broken Blocked', Kind: 'image', MarkdownContent: '', ImageUrl: missingUrl, ImageAlt: 'Missing' },
          ],
        },
      ],
    };

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const requestedUrls: string[] = [];

    const mockFetch: typeof fetch = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url === logoUrl) {
        return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png; charset=binary' } });
      }
      if (url === photoUrl) {
        // Exercises magic-byte JPEG sniffing when server sends application/octet-stream
        return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
      }
      if (url === svgUrl) {
        return new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', {
          status: 200,
          headers: { 'content-type': 'image/svg+xml' },
        });
      }
      if (url === hugeUrl) {
        return new Response(pngBytes, {
          status: 200,
          headers: { 'content-type': 'image/png', 'content-length': '99999999' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const preSuppliedDataUri = 'data:image/png;base64,iVBORw0KGgo=';
    const pkg = await exportService.ExportToStandaloneHtmlPackageAsync(deck, new Map(), null, {
      StrictOffline: true,
      AutoInlineExternalAssets: true,
      MaxAssetBytes: 1024,
      AssetFetchImpl: mockFetch,
      EmbedAssetsAsDataUri: {
        [preEmbeddedUrl]: preSuppliedDataUri,
      },
    });

    // Deduplicated fetch: photoUrl fetched once, preEmbeddedUrl not re-fetched
    expect(requestedUrls.filter((u) => u === photoUrl)).toHaveLength(1);
    expect(requestedUrls).not.toContain(preEmbeddedUrl);

    // Logo PNG, sniffed JPEG, and pre-embedded PNG are all inlined as safe raster base64
    expect(pkg.Html).toContain('data:image/png;base64,');
    expect(pkg.Html).toContain('data:image/jpeg;base64,');
    expect(pkg.Html).toContain(preSuppliedDataUri);
    // StrictOffline guarantees zero external URLs or SVG data URIs leak into the downloaded HTML
    expect(pkg.Html).not.toContain('https://cdn.northstar.example/');
    expect(pkg.Html).not.toContain('image/svg+xml');
    expect(pkg.EmbeddedImageCount).toBe(4); // logo + 2 photo regions + pre-embedded
  });
});
