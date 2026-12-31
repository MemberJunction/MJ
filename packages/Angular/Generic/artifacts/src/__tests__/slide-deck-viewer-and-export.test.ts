/**
 * @vitest-environment jsdom
 */
import '@angular/compiler';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Injector, runInInjectionContext, ChangeDetectorRef, ElementRef } from '@angular/core';
import * as Y from 'yjs';
import { EncodeRgbaToPng } from '@memberjunction/export-engine';
import { SerializeDocumentBlock, SlideBlockOccurrenceKey } from '@memberjunction/artifacts-core';
import {
  type BaseEntity,
  type EntityInfo,
  type IMetadataProvider,
  type IRunViewProvider,
  type RunViewParams,
  type RunViewResult,
  UserInfo,
} from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import {
  BuildBlockIdentityBinding,
  ComputeFrozenSnapshotHash,
  DocumentLiveBlockEngine,
  MJArtifactVersionEntity,
  SlideDeckEngine,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
  type SlideDeckSpec,
} from '@memberjunction/core-entities';
import {
  BaseArtifactViewerPluginComponent,
  type NavigationRequest,
} from '../lib/components/base-artifact-viewer.component';
import {
  SlideDeckArtifactViewerComponent,
  type SlideDeckSuggestion,
} from '../lib/components/plugins/slide-deck-artifact-viewer.component';
import { SlideDeckExportService } from '../lib/services/slide-deck-export.service';
import { DocumentCollaborationService } from '../lib/services/document-collaboration.service';

interface MockSavedRecordFields {
  ID: string;
  NewRecord: () => boolean;
  Load: () => Promise<boolean>;
  Save: () => Promise<boolean>;
  [key: string]: string | number | boolean | null | undefined | (() => boolean) | (() => Promise<boolean>);
}

interface MockEntityPermission {
  CanRead: boolean;
}

interface MockEntityDescriptor {
  ID: string;
  Name: string;
  DisplayNameOrName: string;
  FieldLevelSecurityApplies: boolean;
  EffectiveReadFieldSecurityApplies: boolean;
  GetUserPermisions: (user: UserInfo) => MockEntityPermission;
  Fields: Array<{
    Name: string;
    IsPrimaryKey: boolean;
    DefaultInView: boolean;
    IsBinaryFieldType: boolean;
    TSType: string;
  }>;
}

function makeArtifactVersionEntity(props: {
  ID: string;
  ArtifactID: string;
  VersionNumber: number;
  Name: string;
  Content: string;
  Configuration?: string | null;
}): MJArtifactVersionEntity {
  const entity = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
  Object.defineProperties(entity, {
    ID: { value: props.ID, enumerable: true },
    ArtifactID: { value: props.ArtifactID, enumerable: true },
    VersionNumber: { value: props.VersionNumber, enumerable: true },
    Name: { value: props.Name, enumerable: true },
    Content: { value: props.Content, enumerable: true },
    Configuration: { value: props.Configuration ?? null, writable: true, enumerable: true },
  });
  return entity;
}

function grantSlideRead(viewer: SlideDeckArtifactViewerComponent, artifactId: string): void {
  viewer.ResolvedPermissions = {
    ArtifactID: artifactId, Source: 'ArtifactPermission', CanRead: true,
    CanEdit: false, CanShare: false, CanDelete: false, Reason: 'Shared reader',
  };
}

function makeMockSavedRecord(base: MockSavedRecordFields): BaseEntity {
  const partial: Partial<BaseEntity> = base;
  return partial as BaseEntity;
}

function makeSlideMockProvider(config: {
  CurrentUser: UserInfo;
  Entities: MockEntityDescriptor[];
  RunView: <T>(params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult<T>>;
  GetEntityObject: (entityName: string, contextUser?: UserInfo) => Promise<BaseEntity>;
}): IMetadataProvider {
  const provider: Partial<IMetadataProvider & IRunViewProvider> = {
    CurrentUser: config.CurrentUser,
    Entities: config.Entities as EntityInfo[],
    EntityByName: (name: string) =>
      config.Entities.find((e) => e.Name === name) as EntityInfo | undefined,
    RunView: config.RunView as IRunViewProvider['RunView'],
    GetEntityObject: config.GetEntityObject as IMetadataProvider['GetEntityObject'],
  };
  return provider as IMetadataProvider;
}

describe('Wave 2 Slides: SlideDeckExportService, Per-Slide Yjs Session Sync & SlideDeckArtifactViewerComponent', () => {
  let exportService: SlideDeckExportService;
  let collabService: DocumentCollaborationService;

  beforeEach(() => {
    exportService = new SlideDeckExportService();
    collabService = new DocumentCollaborationService();
  });

  it('registers SlideDeckArtifactViewerComponent under BaseArtifactViewerPluginComponent as SlideDeckArtifactViewerPlugin', async () => {
    // Ensure class reference is evaluated
    expect(SlideDeckArtifactViewerComponent).toBeDefined();
    const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(
      BaseArtifactViewerPluginComponent,
      'SlideDeckArtifactViewerPlugin',
    );
    expect(reg?.SubClass).toBe(SlideDeckArtifactViewerComponent);
  });

  it('exports a valid OpenXML .pptx PKZIP archive freezing live MJ blocks (Accept #2) with editable <a:t> text runs, <a:tbl> tables, and speaker notes (Accept #5)', () => {
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Q4 Executive Board Deck', 'deck-pptx-1');
    const resultsMap = new Map<string, DocumentBlockExecutionResult>([
      [
        'slide-blk-ev-1',
        {
          Success: true,
          BlockID: 'slide-blk-ev-1',
          Kind: 'EntityView',
          Mode: 'Live',
          Columns: [
            { Name: 'Name', DisplayName: 'Initiative Name', Type: 'nvarchar' },
            { Name: 'Owner', DisplayName: 'Executive Owner', Type: 'nvarchar' },
          ],
          Rows: [
            { Name: 'AI Agent Governance', Owner: 'Alice Vance' },
            { Name: 'Realtime Yjs Sync', Owner: 'Bob Chen' },
          ],
          TotalRowCount: 2,
        },
      ],
    ]);

    const pkg = exportService.ExportToPptxPackage(deck, resultsMap, {
      ID: 'user-1',
      Name: 'Alice Vance',
    });

    // 1. Verify PKZIP magic bytes ('PK\x03\x04')
    expect(pkg.Bytes.byteLength).toBeGreaterThan(1500);
    expect(pkg.Bytes[0]).toBe(0x50); // 'P'
    expect(pkg.Bytes[1]).toBe(0x4b); // 'K'
    expect(pkg.Bytes[2]).toBe(0x03);
    expect(pkg.Bytes[3]).toBe(0x04);

    // 2. Verify live block was frozen during export (Accept #2)
    expect(pkg.SlideCount).toBe(3);
    expect(pkg.FrozenBlockCount).toBe(1);
    const frozenSlide3Block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(
      pkg.FrozenDeck.Slides[2].Regions[0],
    );
    expect(frozenSlide3Block?.Mode).toBe('Frozen');
    expect(frozenSlide3Block?.FrozenSnapshot?.Rows).toHaveLength(2);

    // 3. Unzip and inspect the OpenXML parts (Accept #5)
    const entries = exportService.InspectPptxArchiveEntries(pkg.Bytes);
    expect(entries.has('[Content_Types].xml')).toBe(true);
    expect(entries.has('ppt/presentation.xml')).toBe(true);
    expect(entries.has('ppt/theme/theme1.xml')).toBe(true);
    expect(entries.has('ppt/slides/slide1.xml')).toBe(true);
    expect(entries.has('ppt/slides/slide2.xml')).toBe(true);
    expect(entries.has('ppt/slides/slide3.xml')).toBe(true);
    expect(entries.has('ppt/notesSlides/notesSlide1.xml')).toBe(true);

    const slide1Xml = entries.get('ppt/slides/slide1.xml')!;
    expect(slide1Xml).toContain('<a:t>Q4 Executive Board Deck</a:t>');

    const slide3Xml = entries.get('ppt/slides/slide3.xml')!;
    // Editable DrawingML table (<a:tbl>) with frozen viewer-scoped rows
    expect(slide3Xml).toContain('<a:tbl>');
    expect(slide3Xml).toContain('<a:t>Initiative Name</a:t>');
    expect(slide3Xml).toContain('<a:t>AI Agent Governance</a:t>');
    expect(slide3Xml).toContain('<a:t>Realtime Yjs Sync</a:t>');

    const notes1Xml = entries.get('ppt/notesSlides/notesSlide1.xml')!;
    expect(notes1Xml).toContain('Welcome everyone.');
  });

  it('builds a 16:9 widescreen printable HTML document for .pdf export with frozen live block tables and speaker notes', () => {
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Printable Strategy Deck', 'deck-pdf-1');
    const resultsMap = new Map<string, DocumentBlockExecutionResult>([
      [
        'slide-blk-ev-1',
        {
          Success: true,
          BlockID: 'slide-blk-ev-1',
          Kind: 'EntityView',
          Mode: 'Live',
          Columns: [{ Name: 'Name', DisplayName: 'Initiative', Type: 'nvarchar' }],
          Rows: [{ Name: 'Zero-Trust FLS Pipeline' }],
          TotalRowCount: 1,
        },
      ],
    ]);

    const html = exportService.BuildPrintableDeckHtml(deck, resultsMap, true);
    expect(html).toContain('@page { size: 960pt 540pt; margin: 0; }');
    expect(html).toContain('Printable Strategy Deck');
    expect(html).toContain('Zero-Trust FLS Pipeline');
    expect(html).toContain('Speaker Notes</strong>');
    expect(exportService.ExportPrintablePdf(deck, resultsMap)).not.toContain('Welcome everyone.');
    expect(exportService.ExportPrintablePdf(deck, resultsMap, false, null, { IncludeSpeakerNotes: true }))
      .toContain('Welcome everyone.');
  });

  it('merges concurrent per-slide edits and deck reordering across two DocumentCollaborationSessions via Yjs CRDT (Accept #1)', () => {
    const initialDeck = SlideDeckEngine.Instance.CreateDefaultDeck('Shared Sync Deck', 'deck-sync');
    const initialJson = SlideDeckEngine.Instance.SerializeDeckSpec(initialDeck);

    const sessionA = collabService.CreateSession('deck-sync', initialJson, {
      id: 'u-alice',
      name: 'Alice',
    });
    const sessionB = collabService.CreateSession('deck-sync', '', {
      id: 'u-bob',
      name: 'Bob',
    }, true, true);

    // Initial sync from A to B
    Y.applyUpdate(sessionB.Doc, Y.encodeStateAsUpdate(sessionA.Doc), 'remote');

    // Alice updates Slide 1 title & speaker notes
    const aliceSlide1 = {
      ...initialDeck.Slides[0],
      Title: 'Alice Edited Slide 1 Headline',
      SpeakerNotes: 'Alice updated speaker notes on slide 1',
    };
    sessionA.UpdateSlideInDeck(aliceSlide1, initialDeck);

    // Concurrently, Bob updates Slide 2 title AND reorders slides to ['slide-3', 'slide-1', 'slide-2']
    const bobSlide2 = {
      ...initialDeck.Slides[1],
      Title: 'Bob Edited Slide 2 Pillars',
    };
    sessionB.UpdateSlideInDeck(bobSlide2, initialDeck);
    sessionB.ReorderSlidesInDeck(['slide-3', 'slide-1', 'slide-2'], initialDeck);

    // Exchange Yjs updates in both directions
    const updateFromA = Y.encodeStateAsUpdate(sessionA.Doc);
    const updateFromB = Y.encodeStateAsUpdate(sessionB.Doc);
    Y.applyUpdate(sessionB.Doc, updateFromA, 'remote');
    Y.applyUpdate(sessionA.Doc, updateFromB, 'remote');

    const convergedA = SlideDeckEngine.Instance.ParseDeckSpec(sessionA.GetContent());
    const convergedB = SlideDeckEngine.Instance.ParseDeckSpec(sessionB.GetContent());

    expect(convergedA.Slides.map((s) => s.SlideID)).toEqual(['slide-3', 'slide-1', 'slide-2']);
    expect(convergedB.Slides.map((s) => s.SlideID)).toEqual(['slide-3', 'slide-1', 'slide-2']);

    const s1 = convergedA.Slides.find((s) => s.SlideID === 'slide-1')!;
    const s2 = convergedA.Slides.find((s) => s.SlideID === 'slide-2')!;
    expect(s1.Title).toBe('Alice Edited Slide 1 Headline');
    expect(s1.SpeakerNotes).toBe('Alice updated speaker notes on slide 1');
    expect(s2.Title).toBe('Bob Edited Slide 2 Pillars');

    sessionA.Destroy();
    sessionB.Destroy();
  });

  it('SlideDeckArtifactViewerComponent fails closed when permissions are unresolved (B3), shows 0 initial seed comments (A1), embeds real child Whiteboards (A6), and persists only real User comments (A1)', async () => {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { markForCheck: () => {}, detectChanges: () => {} } },
        { provide: DocumentCollaborationService, useValue: collabService },
        { provide: SlideDeckExportService, useValue: exportService },
      ],
    });

    // Verify fail-closed IsEditable = false when ArtifactID is set without a provider / resolved permissions
    const unpermissionedComp = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    const seededDeck = SlideDeckEngine.Instance.CreateDefaultDeck(
      'Enterprise Cloud Deck',
      'a1111111-1111-4111-8111-111111111101',
    );
    unpermissionedComp.artifactVersion = makeArtifactVersionEntity({
      ID: 'a2222222-2222-4222-8222-222222222201',
      ArtifactID: 'a1111111-1111-4111-8111-111111111101',
      VersionNumber: 1,
      Name: 'Enterprise Cloud Deck',
      Content: SlideDeckEngine.Instance.SerializeDeckSpec(seededDeck),
    });
    unpermissionedComp.readonly = false;
    unpermissionedComp.ngOnInit();
    expect(unpermissionedComp.IsEditable).toBe(false);
    expect(unpermissionedComp.AnchoredThreads).toHaveLength(0);
    unpermissionedComp.ngOnDestroy();

    // Now wire a mock provider resolving owner permissions for 'art-slides-1'
    const ownerUser = new UserInfo(undefined, {
      ID: '11111111-1111-4111-8111-111111111111',
      Name: 'Alice Owner',
      Email: 'alice@memberjunction.org',
      IsActive: true,
    });
    let entitySeq = 0;
    const savedSlideEntities: Array<{ entityName: string; record: MockSavedRecordFields }> = [];
    const ownerProvider = makeSlideMockProvider({
      CurrentUser: ownerUser,
      Entities: [
        {
          ID: 'ent-artifacts-1',
          Name: 'MJ: Artifacts',
          DisplayNameOrName: 'MJ: Artifacts',
          FieldLevelSecurityApplies: false,
          EffectiveReadFieldSecurityApplies: false,
          GetUserPermisions: () => ({ CanRead: true }),
          Fields: [{ Name: 'ID', IsPrimaryKey: true, DefaultInView: true, IsBinaryFieldType: false, TSType: 'string' }],
        },
      ],
      RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifacts') {
          const rows = [
            {
              ID: 'a1111111-1111-4111-8111-111111111101',
              UserID: ownerUser.ID,
              EnvironmentID: 'e1111111-1111-4111-8111-111111111101',
            },
          ] as T[];
          return { Success: true, Results: rows, TotalRowCount: 1, RowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
        }
        if (params.EntityName === 'MJ: Artifact Types') {
          const rows = [{ ID: 'type-whiteboard-1', Name: 'Whiteboard' }] as T[];
          return { Success: true, Results: rows, TotalRowCount: 1, RowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
        }
        return { Success: true, Results: [] as T[], TotalRowCount: 0, RowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
      },
      GetEntityObject: async (entityName: string) => {
        const id = `88888888-0000-4000-8000-${String(++entitySeq).padStart(12, '0')}`;
        const rec: MockSavedRecordFields = {
          ID: id,
          NewRecord: () => true,
          Load: async () => true,
          Save: async () => {
            savedSlideEntities.push({ entityName, record: { ...rec } });
            return true;
          },
        };
        return makeMockSavedRecord(rec);
      },
    });

    const component = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    component.Provider = ownerProvider;
    component.artifactVersion = makeArtifactVersionEntity({
      ID: 'a2222222-2222-4222-8222-222222222201',
      ArtifactID: 'a1111111-1111-4111-8111-111111111101',
      VersionNumber: 1,
      Name: 'Enterprise Cloud Deck',
      Content: SlideDeckEngine.Instance.SerializeDeckSpec(seededDeck),
    });
    component.readonly = false;

    component.ngOnInit();
    await new Promise((r) => setTimeout(r, 25));

    expect(component.IsEditable).toBe(true);
    expect(component.Deck.Slides).toHaveLength(3);
    expect(component.AnchoredThreads).toHaveLength(0);
    expect(component.HasDisplayContent).toBe(true);
    expect(component.SupportsInlineEdit).toBe(true);
    expect(component.GetCurrentStateSnapshot()?.title).toContain('Enterprise Cloud Deck');

    // 1. Add a 4th slide and reorder it
    component.OnAddSlide('BigNumber');
    expect(component.Deck.Slides).toHaveLength(4);
    const addedId = component.ActiveSlideID;
    component.OnMoveSlide(addedId, -1);
    expect(component.Deck.Slides[0].SlideID).toBe(addedId);

    // 2. Apply Organization Brand Color Seeds (Accept #4)
    component.BrandSeedOrgName = 'Nova Cybernetics';
    component.BrandSeedPrimaryColor = '#6D28D9';
    component.BrandSeedAccentColor = '#10B981';
    component.BrandSeedBackgroundColor = '#0F172A';
    component.OnApplyOrganizationBrandSeeds();
    expect(component.Deck.Theme.BrandSeedSource).toBe('Nova Cybernetics');
    expect(component.Deck.Theme.PrimaryColor.toUpperCase()).toBe('#6D28D9');
    expect(component.Deck.Master.OrganizationName).toBe('Nova Cybernetics');

    // 3. Enter Presenter View (O6) -> live MJ blocks are frozen automatically
    await component.EnterPresentationMode('presenter');
    expect(component.WorkspaceMode).toBe('presenter');
    expect(component.PresentationFrozenDeck).not.toBeNull();
    const frozenSlide = component.PresentationFrozenDeck!.Slides.find((s) => s.SlideID === 'slide-3')!;
    const frozenBlock = SlideDeckEngine.Instance.ExtractRegionBlockSpec(frozenSlide.Regions[0]);
    expect(frozenBlock?.Mode).toBe('Frozen');

    // One-click Refresh Live Data during presentation (O6)
    expect(component.PresentationRefreshCount).toBe(0);
    await component.RefreshLiveBlocksDuringPresentation();
    expect(component.PresentationRefreshCount).toBe(1);
    expect(component.PresentationFrozenAt).toBeInstanceOf(Date);
    component.ExitPresentationMode();
    expect(component.WorkspaceMode).toBe('edit');

    // 4. Embed an inline OLE Whiteboard in slide-2 -> saves real child Artifact + Version BEFORE inserting spec
    component.SelectSlide('slide-2');
    await component.EmbedInlineWhiteboardInRegion(component.ActiveSlide.Regions[0]);
    const wbBlock = component.GetRegionBlockSpec(component.ActiveSlide.Regions[0]);
    expect(wbBlock?.Kind).toBe('Artifact');
    expect(wbBlock?.ArtifactType).toBe('Whiteboard');
    expect(wbBlock?.ArtifactID).toMatch(/^88888888-0000-4000-8000-/);
    expect(wbBlock?.VersionID).toMatch(/^88888888-0000-4000-8000-/);

    // 5. Post an anchored SlideRegion comment containing @SlidesAgent -> persists ONLY User comment with ZERO fake agent mutation
    const slide2TitleBefore = component.Deck.Slides.find((s) => s.SlideID === 'slide-2')!.Title;
    component.OpenCommentForSlideRegion('slide-2', 'right', 'Right Column');
    component.NewCommentDraft = '@SlidesAgent Please review this column';
    await component.SubmitSlideRegionComment();

    expect(component.Deck.Slides.find((s) => s.SlideID === 'slide-2')!.Title).toBe(slide2TitleBefore);
    expect(component.AnchoredThreads).toHaveLength(1);
    expect(component.AnchoredThreads[0].Messages).toHaveLength(1);
    expect(component.AnchoredThreads[0].Messages[0].Role).toBe('User');

    // 6. Export .pptx package from component
    const exportedPkg = component.OnExportPptx();
    expect(exportedPkg.SlideCount).toBe(4);
    expect(component.LastExportedPptxSummary?.SlideCount).toBe(4);

    component.ngOnDestroy();
  });

  it('surfaces access-denied live block errors without synthetic fallback rows and persists/hydrates SlideRegion anchored threads & delegated child Whiteboards with contextUser', async () => {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { markForCheck: () => {}, detectChanges: () => {} } },
        { provide: DocumentCollaborationService, useValue: collabService },
        { provide: SlideDeckExportService, useValue: exportService },
      ],
    });

    const savedConversations: MockSavedRecordFields[] = [];
    const savedDetails: MockSavedRecordFields[] = [];
    const savedArtifacts: MockSavedRecordFields[] = [];
    const savedVersions: MockSavedRecordFields[] = [];
    const getEntityCalls: Array<{ entityName: string; contextUser: UserInfo | undefined }> = [];

    const mockUser = new UserInfo(undefined, {
      ID: '11111111-1111-4111-8111-111111111111',
      Name: 'Sarah Chen',
      Email: 'sarah.chen@memberjunction.org',
      IsActive: true,
    });

    const mockProvider = makeSlideMockProvider({
      CurrentUser: mockUser,
      Entities: [
        {
          ID: 'AE24303E-F36B-1410-8DB0-00021F8B792E',
          Name: 'MJ: Artifacts',
          DisplayNameOrName: 'MJ: Artifacts',
          FieldLevelSecurityApplies: false,
          EffectiveReadFieldSecurityApplies: false,
          GetUserPermisions: () => ({ CanRead: true }),
          Fields: [{ Name: 'ID', IsPrimaryKey: true, DefaultInView: true, IsBinaryFieldType: false, TSType: 'string' }],
        },
        {
          ID: 'e-restricted-finance',
          Name: 'MJ: Confidential Financials',
          DisplayNameOrName: 'MJ: Confidential Financials',
          FieldLevelSecurityApplies: false,
          EffectiveReadFieldSecurityApplies: false,
          GetUserPermisions: () => ({ CanRead: false }),
          Fields: [],
        },
      ],
      RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifacts') {
          const rows = [
            {
              ID: '22222222-3333-4444-8555-666666666666',
              UserID: mockUser.ID,
              EnvironmentID: 'env-1',
            },
          ] as T[];
          return { Success: true, Results: rows, TotalRowCount: 1, RowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
        }
        if (params.EntityName === 'MJ: Artifact Types') {
          const rows = [{ ID: 'type-wb-1', Name: 'Whiteboard' }] as T[];
          return { Success: true, Results: rows, TotalRowCount: 1, RowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
        }
        if (params.EntityName === 'MJ: Conversations') {
          const rows = [
            {
              ID: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              Name: 'SlideComment: Slide 1 · Primary Content (slide-1:main)',
              LinkedEntityID: 'AE24303E-F36B-1410-8DB0-00021F8B792E',
              LinkedRecordID: '22222222-3333-4444-8555-666666666666',
              AnchorType: 'SlideRegion',
              AnchorKey: 'slide-1:main',
              IsResolved: false,
              AnchorMetadata: JSON.stringify({
                slideId: 'slide-1',
                regionId: 'main',
                anchorDisplayName: 'Slide 1 · Primary Content',
                quotedText: 'Hydrated Quote',
                agentMode: 'edit',
                status: 'Open',
              }),
            },
          ] as T[];
          return { Success: true, Results: rows, TotalRowCount: 1, RowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
        }
        if (params.EntityName === 'MJ: Conversation Details') {
          const rows = [
            {
              ID: 'dddddddd-1111-4222-8333-444444444444',
              ConversationID: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              Role: 'User',
              Message: 'Hydrated SlideRegion thread from database',
            },
          ] as T[];
          return { Success: true, Results: rows, TotalRowCount: 1, RowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
        }
        return { Success: true, Results: [] as T[], TotalRowCount: 0, RowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
      },
      GetEntityObject: async (entityName: string, contextUser?: UserInfo) => {
        getEntityCalls.push({ entityName, contextUser });
        const rec: MockSavedRecordFields = {
          ID: `99999999-0000-4000-8000-${String(getEntityCalls.length).padStart(12, '0')}`,
          NewRecord: () => true,
          Load: async () => true,
          Save: async () => {
            if (entityName === 'MJ: Conversations') savedConversations.push({ ...rec });
            if (entityName === 'MJ: Conversation Details') savedDetails.push({ ...rec });
            if (entityName === 'MJ: Artifacts') savedArtifacts.push({ ...rec });
            if (entityName === 'MJ: Artifact Versions') savedVersions.push({ ...rec });
            return true;
          },
        };
        return makeMockSavedRecord(rec);
      },
    });

    const component = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    component.Provider = mockProvider;
    const seededDeck = SlideDeckEngine.Instance.CreateDefaultDeck(
      'Governed Security Deck',
      '22222222-3333-4444-8555-666666666666',
    );
    component.artifactVersion = makeArtifactVersionEntity({
      ID: 'ver-sec-1',
      ArtifactID: '22222222-3333-4444-8555-666666666666',
      VersionNumber: 1,
      Name: 'Governed Security Deck',
      Content: SlideDeckEngine.Instance.SerializeDeckSpec(seededDeck),
    });
    component.readonly = false;

    component.ngOnInit();
    await new Promise((r) => setTimeout(r, 30));

    // Verify SlideRegion anchored conversation was hydrated and filtered via FilterReadableAnchoredConversations
    expect(component.AnchoredThreads).toHaveLength(1);
    expect(component.AnchoredThreads[0].ConversationID).toBe('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    expect(component.AnchoredThreads[0].Messages[0].Message).toBe(
      'Hydrated SlideRegion thread from database',
    );

    // Execute an access-denied live block -> must NOT fall back to synthetic preview rows
    const restrictedRegion = component.Deck.Slides[2].Regions[0];
    const restrictedBlock = {
      BlockID: 'blk-restricted-fin',
      Kind: 'EntityView' as const,
      Mode: 'Live' as const,
      Title: 'Confidential Financials',
      EntityName: 'MJ: Confidential Financials',
    };
    restrictedRegion.BlockSpec = restrictedBlock;
    restrictedRegion.MarkdownContent = SerializeDocumentBlock(restrictedBlock);
    component.SelectSlide(component.Deck.Slides[2].SlideID);
    await component.ExecuteSlideRegionBlock(restrictedRegion, restrictedBlock);
    const blockError = component.GetBlockExecutionError(restrictedBlock);
    expect(blockError).not.toBeNull();
    expect(blockError?.Success).toBe(false);
    expect(blockError?.AccessDenied).toBe(true);
    expect(blockError?.ErrorMessage).toContain('You do not have permission to read');
    expect(component.GetDisplayRowsForBlock(restrictedBlock).Rows).toEqual([]);

    // Post a new SlideRegion comment -> verify AnchorType = 'SlideRegion', AnchorKey, LinkedEntityID, LinkedRecordID, and contextUser
    component.OpenCommentForSlideRegion('slide-2', 'left', 'Left Column');
    component.NewCommentDraft = 'Check slide region anchor metadata';
    await component.SubmitSlideRegionComment();

    expect(savedConversations).toHaveLength(1);
    expect(savedConversations[0].AnchorType).toBe('SlideRegion');
    expect(savedConversations[0].AnchorKey).toBe('slide-2:left');
    expect(savedConversations[0].LinkedEntityID).toBe('AE24303E-F36B-1410-8DB0-00021F8B792E');
    expect(savedConversations[0].LinkedRecordID).toBe('22222222-3333-4444-8555-666666666666');
    expect(savedConversations[0].UserID).toBe(mockUser.ID);
    expect(savedDetails).toHaveLength(1);

    // Embed an inline OLE Whiteboard -> verify child artifact + initial v1 version record are created with contextUser
    await component.EmbedInlineWhiteboardInRegion(component.Deck.Slides[1].Regions[0]);
    expect(savedArtifacts).toHaveLength(1);
    expect(savedArtifacts[0].UserID).toBe(mockUser.ID);
    expect(savedArtifacts[0].DelegateEntityID).toBe('AE24303E-F36B-1410-8DB0-00021F8B792E');
    expect(savedArtifacts[0].DelegateRecordID).toBe('22222222-3333-4444-8555-666666666666');
    expect(savedVersions).toHaveLength(1);
    expect(savedVersions[0].VersionNumber).toBe(1);
    expect(savedVersions[0].UserID).toBe(mockUser.ID);
    expect(getEntityCalls.every((c) => c.contextUser === mockUser)).toBe(true);

    component.ngOnDestroy();
  });

  it('fixes P0-20 PPTX & PDF export fidelity: 4:3 dimensions, theme fmtScheme 3-item lists, stripped XML control chars, wide table gridCols, hidden slide filtering, real chart rasterization, and sandboxed PDF iframe print', () => {
    const baseDeck = SlideDeckEngine.Instance.CreateDefaultDeck('P0-20 Export Deck\u0007\u000B', 'deck-p020');
    const deck: SlideDeckSpec = {
      ...baseDeck,
      AspectRatio: '4:3',
      Slides: [
        {
          ...baseDeck.Slides[0],
          Regions: [
            {
              RegionID: 'r-img-ok',
              Label: 'Brand Visual',
              Kind: 'image',
              MarkdownContent: '',
              ImageUrl: 'https://cdn.example.com/chart.png',
              ImageAlt: 'Quarterly Chart',
            },
            {
              RegionID: 'r-img-xss',
              Label: 'Unsafe Image',
              Kind: 'image',
              MarkdownContent: '',
              ImageUrl: 'javascript:alert(1)',
              ImageAlt: 'Blocked',
            },
            {
              RegionID: 'r-md-tbl',
              Label: 'Metrics Table',
              Kind: 'table',
              MarkdownContent: '| Metric | Q1 | Q2 |\n|---|---|---|\n| ARR | 120 | 145 |',
            },
          ],
        },
        {
          ...baseDeck.Slides[1],
          Hidden: true,
          Title: 'Hidden Appendix Slide',
        },
        {
          ...baseDeck.Slides[2],
          Regions: [
            {
              RegionID: 'r-chart-blk',
              Label: 'Revenue Chart',
              Kind: 'mj-block',
              MarkdownContent: '',
              BlockSpec: {
                BlockID: 'blk-chart-real',
                Kind: 'EntityView',
                Mode: 'Live',
                Title: 'Revenue by Region',
                EntityName: 'MJ: Artifacts',
                DisplayMode: 'chart',
                ChartType: 'bar',
              },
            },
            {
              RegionID: 'r-wide-tbl',
              Label: 'Wide Table',
              Kind: 'mj-block',
              MarkdownContent: '',
              BlockSpec: {
                BlockID: 'blk-wide-tbl',
                Kind: 'EntityView',
                Mode: 'Live',
                Title: 'Wide Metrics',
                EntityName: 'MJ: Artifacts',
                DisplayMode: 'table',
              },
            },
          ],
        },
      ],
    };

    const wideCols = Array.from({ length: 12 }, (_, idx) => ({
      Name: `C${idx + 1}`,
      DisplayName: `Col ${idx + 1}`,
      Type: 'nvarchar',
    }));
    const wideRow: Record<string, string> = {};
    for (const col of wideCols) wideRow[col.Name] = 'v';

    const resultsMap = new Map<string, DocumentBlockExecutionResult>([
      [
        'blk-chart-real',
        {
          Success: true,
          BlockID: 'blk-chart-real',
          Kind: 'EntityView',
          Mode: 'Live',
          Columns: [
            { Name: 'Region', DisplayName: 'Region', Type: 'nvarchar' },
            { Name: 'ARR', DisplayName: 'ARR', Type: 'decimal' },
          ],
          Rows: [
            { Region: 'NA', ARR: 240 },
            { Region: 'EMEA', ARR: 160 },
          ],
          TotalRowCount: 2,
        },
      ],
      [
        'blk-wide-tbl',
        {
          Success: true,
          BlockID: 'blk-wide-tbl',
          Kind: 'EntityView',
          Mode: 'Live',
          Columns: wideCols,
          Rows: [wideRow],
          TotalRowCount: 1,
        },
      ],
    ]);

    // Default PPTX export excludes hidden slides
    const pkgVisible = exportService.ExportToPptxPackage(deck, resultsMap, {
      ID: 'u-1',
      Name: 'Analyst',
    });
    expect(pkgVisible.SlideCount).toBe(2);
    const entries = exportService.InspectPptxArchiveEntries(pkgVisible.Bytes);
    const chart1Xml = entries.get('ppt/charts/chart1.xml') ?? '';
    expect(chart1Xml).toContain('<c:chartSpace');
    expect(chart1Xml).toContain('ARR');

    const presXml = entries.get('ppt/presentation.xml')!;
    expect(presXml).toContain('cx="9144000" cy="6858000" type="screen4x3"');

    const themeXml = entries.get('ppt/theme/theme1.xml')!;
    expect(themeXml).toContain('<a:fmtScheme name="MJFormat">');
    expect(themeXml.match(/<a:solidFill>/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(themeXml).toContain('<a:lnStyleLst>');
    expect(themeXml).toContain('<a:effectStyleLst>');
    expect(themeXml).toContain('<a:bgFillStyleLst>');

    const slide1Xml = entries.get('ppt/slides/slide1.xml')!;
    expect(slide1Xml).not.toContain('\u0007');
    expect(slide1Xml).not.toContain('\u000B');

    const slide2Xml = entries.get('ppt/slides/slide2.xml')!;
    expect(slide2Xml).toContain('<a:gridCol');
    // Ensure positive gridCol widths even for 12 columns
    expect(slide2Xml).not.toContain('w="0"');
    expect(slide2Xml).toContain('http://schemas.openxmlformats.org/drawingml/2006/chart');

    // IncludeHiddenSlides: true emits show="0" on hidden slide
    const pkgWithHidden = exportService.ExportToPptxPackage(
      deck,
      resultsMap,
      { ID: 'u-1', Name: 'Analyst' },
      { IncludeHiddenSlides: true },
    );
    expect(pkgWithHidden.SlideCount).toBe(3);
    const hiddenEntries = exportService.InspectPptxArchiveEntries(pkgWithHidden.Bytes);
    expect(hiddenEntries.get('ppt/slides/slide2.xml')).toContain('show="0">');

    // Printable HTML honors 4:3, visible total count, image sanitization, and markdown pipe table
    const html = exportService.BuildPrintableDeckHtml(deck, resultsMap, false);
    expect(html).toContain('@page { size: 720pt 540pt; margin: 0; }');
    expect(html).toContain('01 / 02</span>');
    expect(html).toContain('02 / 02</span>');
    expect(html).not.toContain('Hidden Appendix Slide');
    expect(html).toContain('https://cdn.example.com/chart.png');
    expect(html).not.toContain('javascript:alert(1)');
    expect(html).toContain('<td>ARR</td>');
    expect(html).toContain('<td data-numeric="true">120</td>');

    // ExportPrintablePdf uses sandboxed iframe print helper (no window.open)
    const openSpy = vi.spyOn(window, 'open');
    const createElSpy = vi.spyOn(document, 'createElement');
    const printedHtml = exportService.ExportPrintablePdf(deck, resultsMap, false);
    expect(printedHtml).toContain('01 / 02</span>');
    expect(openSpy).not.toHaveBeenCalled();
    expect(createElSpy).toHaveBeenCalledWith('iframe');
  });

  it('validates Raw JSON syntax/schema, blocks dirty exit on invalid JSON, preserves locks against non-locker editors, and validates circular/depth>3 OLE embeds', async () => {
    const injector = Injector.create({
      providers: [
        { provide: SlideDeckExportService, useValue: exportService },
        { provide: DocumentCollaborationService, useValue: collabService },
        {
          provide: ChangeDetectorRef,
          useValue: { markForCheck: () => undefined, detectChanges: () => undefined },
        },
      ],
    });
    const editorUser = new UserInfo(undefined, { ID: 'editor-user', Name: 'Bob Editor', Email: 'bob@example.com' });
    const ownerId = 'owner-user';
    const mockProvider = makeSlideMockProvider({
      CurrentUser: editorUser,
      Entities: [],
      RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifacts') {
          return {
            Success: true,
            Results: [{ ID: 'aaaaaaaa-1111-4111-8111-111111111111', UserID: ownerId }] as T[],
            TotalRowCount: 1,
            RowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return { Success: true, Results: [] as T[], TotalRowCount: 0, RowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
      },
      GetEntityObject: async () =>
        makeMockSavedRecord({ ID: 'r1', NewRecord: () => true, Load: async () => true, Save: async () => true }),
    });
    vi.spyOn(collabService, 'ResolvePermissionsFromServer').mockResolvedValue({
      ArtifactID: 'aaaaaaaa-1111-4111-8111-111111111111',
      Source: 'ArtifactPermission',
      CanRead: true,
      CanEdit: true,
      CanShare: false,
      CanDelete: false,
      Reason: 'Shared editor',
    });

    const lockedDeck = SlideDeckEngine.Instance.CreateDefaultDeck(
      'Lock & JSON Guard Deck',
      'aaaaaaaa-1111-4111-8111-111111111111',
    );
    const lockRes = SlideDeckEngine.Instance.SetSlideLock(
      lockedDeck,
      lockedDeck.Slides[1].SlideID,
      true,
      ownerId,
      false,
      ownerId,
    );
    const regionLockRes = SlideDeckEngine.Instance.SetRegionLock(
      lockRes.Deck,
      lockRes.Deck.Slides[2].SlideID,
      lockRes.Deck.Slides[2].Regions[0].RegionID,
      true,
      ownerId,
      false,
      ownerId,
    );

    const component = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    component.Provider = mockProvider;
    component.readonly = false;
    component.artifactVersion = makeArtifactVersionEntity({
      ID: 'ver-lock-1',
      ArtifactID: 'aaaaaaaa-1111-4111-8111-111111111111',
      VersionNumber: 1,
      Name: 'Lock & JSON Guard Deck',
      Content: SlideDeckEngine.Instance.SerializeDeckSpec(regionLockRes.Deck),
    });
    component.ngOnInit();
    await new Promise((r) => setTimeout(r, 20));

    // Invalid JSON syntax / schema preserves Deck and keeps workspace in 'source'
    component.SetWorkspaceMode('source');
    const originalSlidesLen = component.Deck.Slides.length;
    component.OnRawDeckJsonTextChange('{bad json');
    expect(component.HasUnsavedChanges).toBe(true);
    expect(component.ApplyRawJsonSource()).toBe(false);
    expect(component.RawJsonErrorMessage).toContain('Invalid JSON syntax');
    expect(component.Deck.Slides).toHaveLength(originalSlidesLen);
    component.SetWorkspaceMode('edit');
    expect(component.WorkspaceMode).toBe('source');

    component.OnRawDeckJsonTextChange('{"Title":"Missing Slides"}');
    expect(component.ApplyRawJsonSource()).toBe(false);
    expect(component.RawJsonErrorMessage).toContain('Invalid SlideDeck JSON schema');

    // Lock bypass checks against non-locker non-owner editor:
    // 1) Raw JSON cannot mutate/delete locked slide
    const stripped = { ...regionLockRes.Deck, Slides: [regionLockRes.Deck.Slides[0]] };
    component.OnRawDeckJsonTextChange(JSON.stringify(stripped));
    expect(component.ApplyRawJsonSource()).toBe(false);
    expect(component.Deck.Slides).toHaveLength(originalSlidesLen);

    // Reload clean remote deck to leave source cleanly
    component.ReloadRemoteDeckIntoRawJson();
    component.SetWorkspaceMode('edit');

    // 2) ConvertDraftMarkdownToDeck cannot clobber locked slide
    const preMdSlides = component.Deck.Slides.map((s) => s.Title);
    component.MarkdownConversionDraft = '# Replaced All Slides';
    component.ConvertDraftMarkdownToDeck();
    expect(component.Deck.Slides.map((s) => s.Title)).toEqual(preMdSlides);

    // 3) ChangeSlideLayoutById blocked on locked slide AND on slide containing a locked region
    const lockedSlide1LayoutBefore = component.Deck.Slides[1].Layout;
    component.ChangeSlideLayoutById(component.Deck.Slides[1].SlideID, 'BigNumber');
    expect(component.Deck.Slides[1].Layout).toBe(lockedSlide1LayoutBefore);
    component.ChangeSlideLayoutById(component.Deck.Slides[2].SlideID, 'BigNumber');
    expect(component.Deck.Slides[2].Layout).not.toBe('BigNumber');

    // 4) Speaker notes & region blurs blocked when locked
    component.SelectSlide(component.Deck.Slides[1].SlideID);
    const lockedNotesBefore = component.ActiveSlide.SpeakerNotes;
    component.OnSpeakerNotesChange('Unauthorized notes overwrite');
    expect(component.ActiveSlide.SpeakerNotes).toBe(lockedNotesBefore);

    // 5) AllowEditors allows edit while keeping lock toggle restricted to locker/owner
    expect(component.CanToggleCurrentSlideLock).toBe(false);
    const allowEditorsRes = SlideDeckEngine.Instance.SetSlideLock(
      component.Deck,
      component.Deck.Slides[1].SlideID,
      true,
      ownerId,
      true,
      ownerId,
    );
    component.Deck = allowEditorsRes.Deck;
    expect(component.CanEditSlideElements).toBe(true);
    expect(component.CanToggleCurrentSlideLock).toBe(false);
    component.OnSpeakerNotesChange('Authorized editor notes with AllowEditors=true');
    expect(component.ActiveSlide.SpeakerNotes).toBe('Authorized editor notes with AllowEditors=true');

    // 6) Circular self-embed & max depth > 3 guards
    const hostId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const selfBlock = {
      BlockID: 'blk-self-ole',
      Kind: 'Artifact' as const,
      Mode: 'Live' as const,
      Title: 'Self Embed',
      ArtifactType: 'Slide Deck' as const,
      ArtifactID: hostId,
    };
    expect(component.GetOrCreateEmbeddedArtifactVersion(component.Deck.Slides[0].Regions[0], selfBlock)).toBeNull();
    expect(component.GetEmbeddedArtifactError(selfBlock)).toContain('Circular');

    component.AncestorArtifactIDs = new Set(['id-a', 'id-b', 'id-c']);
    const deepBlock = {
      BlockID: 'blk-deep-ole',
      Kind: 'Artifact' as const,
      Mode: 'Live' as const,
      Title: 'Depth 4 Embed',
      ArtifactType: 'Whiteboard' as const,
      ArtifactID: 'bbbbbbbb-2222-4222-8222-222222222222',
    };
    expect(component.GetOrCreateEmbeddedArtifactVersion(component.Deck.Slides[0].Regions[0], deepBlock)).toBeNull();
    expect(component.GetEmbeddedArtifactError(deepBlock)).toContain('Maximum nested artifact embed depth');

    component.ngOnDestroy();
  });

  it('tracks IsWaitingForInitialCollabSync, IsSavingVersion, present<->presenter round-trip, latestWorkbookVersions, NW-1 Drift compare/refreeze, and NW-3 comment reply/@Agent/:: anchor/Yjs suggestions', async () => {
    const injector = Injector.create({
      providers: [
        { provide: SlideDeckExportService, useValue: exportService },
        { provide: DocumentCollaborationService, useValue: collabService },
        {
          provide: ChangeDetectorRef,
          useValue: { markForCheck: () => undefined, detectChanges: () => undefined },
        },
      ],
    });

    const mockUser = new UserInfo(undefined, { ID: 'user-nw-1', Name: 'Alice Analyst', Email: 'alice@example.com' });
    const deckId = '33333333-4444-4555-8666-777777777777';
    const wbId = '44444444-5555-4666-8777-888888888888';
    const convId = '55555555-6666-4777-8888-999999999999';
    const capturedQueries: Array<{ EntityName: string; OrderBy?: string }> = [];
    const savedDetails: MockSavedRecordFields[] = [];

    const mockProvider = makeSlideMockProvider({
      CurrentUser: mockUser,
      Entities: [
        {
          ID: 'ent-art-1',
          Name: 'MJ: Artifacts',
          DisplayNameOrName: 'MJ: Artifacts',
          FieldLevelSecurityApplies: false,
          EffectiveReadFieldSecurityApplies: false,
          GetUserPermisions: () => ({ CanRead: true }),
          Fields: [],
        },
        {
          ID: 'ent-conv-1',
          Name: 'MJ: Conversations',
          DisplayNameOrName: 'MJ: Conversations',
          FieldLevelSecurityApplies: false,
          EffectiveReadFieldSecurityApplies: false,
          GetUserPermisions: () => ({ CanRead: true }),
          Fields: [],
        },
        {
          ID: 'ent-art-2',
          Name: 'MJ: Entity',
          DisplayNameOrName: 'MJ: Entity',
          FieldLevelSecurityApplies: false,
          EffectiveReadFieldSecurityApplies: false,
          GetUserPermisions: () => ({ CanRead: true }),
          Fields: [
            { Name: 'ID', IsPrimaryKey: true, DefaultInView: true, IsBinaryFieldType: false, TSType: 'string' },
            { Name: 'Name', IsPrimaryKey: false, DefaultInView: true, IsBinaryFieldType: false, TSType: 'string' },
          ],
        },
      ],
      RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
        capturedQueries.push({
          EntityName: params.EntityName ?? '',
          OrderBy: typeof params.OrderBy === 'string' ? params.OrderBy : undefined,
        });
        if (params.EntityName === 'MJ: Artifact Versions') {
          const v2 = makeArtifactVersionEntity({
            ID: '66666666-0000-4000-8000-000000000002',
            ArtifactID: wbId,
            VersionNumber: 2,
            Name: 'Sales Model v2',
            Content: '{}',
          });
          const v1 = makeArtifactVersionEntity({
            ID: '66666666-0000-4000-8000-000000000001',
            ArtifactID: wbId,
            VersionNumber: 1,
            Name: 'Sales Model v1',
            Content: '{}',
          });
          return {
            Success: true,
            Results: [v2, v1] as T[],
            TotalRowCount: 2,
            RowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        if (params.EntityName === 'MJ: Conversations') {
          return {
            Success: true,
            Results: [
              {
                ID: convId,
                Name: 'SlideComment: Slide 2 · Left',
                LinkedEntityID: 'ent-art-1',
                LinkedRecordID: deckId,
                AnchorType: 'SlideRegion',
                AnchorKey: 'slide-2::main',
                AnchorMetadata: JSON.stringify({ slideId: 'slide-2', regionId: 'main', status: 'Open', agentMode: 'edit' }),
                IsResolved: false,
                IsArchived: false,
                __mj_CreatedAt: '2026-11-15T10:00:00.000Z',
              },
            ] as T[],
            TotalRowCount: 1,
            RowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        if (params.EntityName === 'MJ: Conversation Details') {
          // Return newest-first (DESC); viewer reverses into chronological ASC
          return {
            Success: true,
            Results: [
              {
                ID: 'det-2',
                ConversationID: convId,
                User: 'AI Assistant',
                Role: 'AI',
                Message: 'Second message',
                __mj_CreatedAt: '2026-11-15T10:02:00.000Z',
              },
              {
                ID: 'det-1',
                ConversationID: convId,
                User: 'Alice Analyst',
                Role: 'User',
                Message: 'First message',
                __mj_CreatedAt: '2026-11-15T10:01:00.000Z',
              },
            ] as T[],
            TotalRowCount: 2,
            RowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return { Success: true, Results: [] as T[], TotalRowCount: 0, RowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
      },
      GetEntityObject: async (entityName: string) => {
        const rec: MockSavedRecordFields = {
          ID: '77777777-0000-4000-8000-000000000001',
          NewRecord: () => true,
          Load: async () => true,
          Save: async () => {
            if (entityName === 'MJ: Conversation Details') savedDetails.push({ ...rec });
            return true;
          },
        };
        return makeMockSavedRecord(rec);
      },
    });

    vi.spyOn(collabService, 'ResolvePermissionsFromServer').mockResolvedValue({
      ArtifactID: deckId,
      Source: 'Owner',
      CanRead: true,
      CanEdit: true,
      CanShare: true,
      CanDelete: true,
      Reason: 'Owner',
    });
    const mentionSpy = vi
      .spyOn(collabService, 'InvokeAgentInCommentThread')
      .mockResolvedValue({
        HandledByServer: true,
        Success: true,
        SessionID: 'sess-deck-1',
        ConversationID: convId,
        AgentID: 'agent-deck-1',
        AgentName: 'DeckAgent',
        Status: 'Started',
      });
    const hasBackendSpy = vi.spyOn(collabService, 'HasCollaborationBackend').mockReturnValue(false);
    vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue({
      Success: true,
      BlockID: 'blk-frozen-drift',
      Kind: 'EntityView',
      Mode: 'Live',
      Columns: [{ Name: 'Name', DisplayName: 'Name', Type: 'nvarchar' }],
      Rows: [{ Name: 'Alpha Updated' }, { Name: 'Beta New' }],
      TotalRowCount: 2,
    });

    // Drift comparison requires an authenticated baseline, independent of the live query.
    vi.spyOn(collabService, 'IsFrozenSnapshotVerified').mockImplementation(
      (block, _result, host) => host === deckId && block?.BlockID === 'blk-frozen-drift',
    );
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Next-Wave Deck', deckId);
    deck.Slides[0].Regions[0] = {
      RegionID: 'r-sheet-chart',
      Label: 'Pinned Workbook Chart',
      Kind: 'mj-block',
      MarkdownContent: '',
      BlockSpec: {
        BlockID: 'blk-sheet-pin',
        Kind: 'Artifact',
        ArtifactType: 'Spreadsheet',
        ArtifactID: wbId,
        VersionID: '66666666-0000-4000-8000-000000000001',
        SheetID: 'Sheet1',
        SheetChartID: 'chart-rev',
        Mode: 'Live',
        Title: 'Pinned Chart',
      },
    };
    deck.Slides[0].Regions.push({
      RegionID: 'r-frozen-drift',
      Label: 'Frozen Pipeline',
      Kind: 'mj-block',
      MarkdownContent: '',
      BlockSpec: {
        BlockID: 'blk-frozen-drift',
        Kind: 'EntityView',
        EntityName: 'MJ: Artifacts',
        Mode: 'Frozen',
        Title: 'Frozen Pipeline',
        FrozenSnapshot: {
          EntityName: 'MJ: Artifacts',
          Columns: [{ Name: 'Name', DisplayName: 'Name', Type: 'nvarchar' }],
          Rows: [{ Name: 'Alpha Old' }],
          TotalRowCount: 1,
          FrozenAt: '2026-11-15T09:00:00.000Z',
          FrozenByUserID: 'user-nw-1',
          FrozenByUserName: 'Alice Analyst',
          SecurityWarningAcknowledged: true,
        },
      },
    });

    const component = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    component.Provider = mockProvider;
    component.readonly = false;
    component.artifactVersion = makeArtifactVersionEntity({
      ID: 'ver-nw-1',
      ArtifactID: deckId,
      VersionNumber: 1,
      Name: 'Next-Wave Deck',
      Content: SlideDeckEngine.Instance.SerializeDeckSpec(deck),
    });

    component.ngOnInit();
    await new Promise((r) => setTimeout(r, 40));

    // Hydrated details queried DESC and reversed to chronological ASC
    const detQuery = capturedQueries.find((q) => q.EntityName === 'MJ: Conversation Details');
    expect(detQuery?.OrderBy).toBe('__mj_CreatedAt DESC');
    expect(component.AnchoredThreads).toHaveLength(1);
    expect(component.AnchoredThreads[0].Messages.map((m) => m.Message)).toEqual([
      'First message',
      'Second message',
    ]);

    // :: AnchorKey jumps cleanly to slide-2 + right
    component.JumpToSlideAnchorKey('slide-2::right');
    expect(component.ActiveSlideID).toBe('slide-2');
    expect(component.FocusedRegionID).toBe('right');

    // Reply + @Agent dispatch (fire-and-forget InvokeAgentInCommentThread)
    const wireReply = '@{"type":"agent","id":"agent-deck-1","name":"DeckAgent"} refine bullet points';
    component.SetThreadReplyDraft(convId, wireReply);
    await component.SubmitReplyToAnchoredSlideThread(component.AnchoredThreads[0], {
      WireText: wireReply,
      PlainText: '@DeckAgent refine bullet points',
      UserMentions: [],
      AgentMentions: [{ Type: 'agent', ID: 'agent-deck-1', Name: 'DeckAgent' }],
      AgentMode: 'suggest',
    });
    expect(savedDetails).toHaveLength(1);
    expect(mentionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        ConversationID: convId,
        AgentID: 'agent-deck-1',
        AgentHandle: 'DeckAgent',
        AgentMode: 'suggest',
        LinkedEntityName: 'MJ: Artifacts',
        LinkedRecordID: deckId,
        AnchorType: 'SlideRegion',
      }),
      mockProvider,
    );
    expect(component.GetActiveAgentForThread(convId)?.AgentName).toBe('DeckAgent');

    // latestWorkbookVersions populated on init for SheetChartID block
    component.SelectSlide(deck.Slides[0].SlideID);
    const sheetBlock = component.ActiveSlide.Regions[0].BlockSpec!;
    expect(component.GetNewerSourceWorkbookVersion(sheetBlock)?.VersionNumber).toBe(2);

    // NW-1 Drift Governance: compare with live & refreeze
    await component.CompareActiveSlideDriftWithLive();
    expect(component.ActiveSlideHasAnyDrift).toBe(true);
    expect(component.ActiveSlideDriftSummaries[0].SignatureVerified).toBe(true);
    expect(component.ActiveSlideDriftSummaries[0].FrozenRowCount).toBe(1);
    expect(component.ActiveSlideDriftSummaries[0].ChangedRowCount).toBe(1);
    expect(component.ActiveSlideDriftSummaries[0].AddedRowCount).toBe(1);

    // present <-> presenter preserves PresentationFrozenDeck, PresentationRefreshCount, PresenterElapsedSeconds
    await component.EnterPresentationMode('present');
    const frozenDeckRef = component.PresentationFrozenDeck;
    const refreshCountBefore = component.PresentationRefreshCount;
    component.PresenterElapsedSeconds = 42;
    await component.EnterPresentationMode('presenter');
    expect(component.PresentationFrozenDeck).toBe(frozenDeckRef);
    expect(component.PresentationRefreshCount).toBe(refreshCountBefore);
    expect(component.PresenterElapsedSeconds).toBe(42);
    await component.EnterPresentationMode('present');
    expect(component.PresentationFrozenDeck).toBe(frozenDeckRef);
    expect(component.PresentationRefreshCount).toBe(refreshCountBefore);
    expect(component.PresenterElapsedSeconds).toBe(42);

    // Exporting in presentation mode uses PresentationFrozenDeck even if Slide 1 title changes later
    const mutatedSlide1 = { ...component.Deck.Slides[0], Title: 'Live Edit After Freeze' };
    component.Deck = {
      ...component.Deck,
      Slides: [mutatedSlide1, ...component.Deck.Slides.slice(1)],
    };
    const exportedPdf = component.OnExportPdf();
    expect(exportedPdf).not.toContain('Live Edit After Freeze');
    component.ExitPresentationMode();

    // Verify navigationRequest output emits strongly-typed NavigationRequest cleanly
    const navEvents: NavigationRequest[] = [];
    component.navigationRequest.subscribe((evt) => navEvents.push(evt));
    component.navigationRequest.emit({
      appName: 'Artifacts',
      navItemName: 'Artifact',
      queryParams: { artifactId: wbId },
    });
    expect(navEvents).toHaveLength(1);

    // Suggested edit Accept applies cleanly
    const sug: SlideDeckSuggestion = {
      SuggestionID: 'sug-unit-1',
      SlideID: deck.Slides[1].SlideID,
      Field: 'slide-title',
      AuthorID: 'agent-1',
      AuthorName: 'DeckAgent',
      OriginalText: deck.Slides[1].Title,
      SuggestedText: 'Executive Summary (Polished)',
      Status: 'Pending',
      CreatedAt: '2026-11-15T12:00:00.000Z',
    };
    component.AcceptSlideSuggestion(sug);
    expect(component.Deck.Slides[1].Title).toBe('Executive Summary (Polished)');

    // IsSavingVersion tracks OnSaveVersionCheckpoint lifecycle
    const commitSpy = vi.spyOn(collabService, 'CommitInlineEditOnServer').mockResolvedValue({
      HandledByServer: true,
      Success: true,
      VersionNumber: 2,
    });
    expect(component.HasUnsavedChanges).toBe(true);
    const savePromise = component.OnSaveVersionCheckpoint();
    expect(component.IsSavingVersion).toBe(true);
    await savePromise;
    expect(component.IsSavingVersion).toBe(false);
    expect(commitSpy).toHaveBeenCalled();

    // IsWaitingForInitialCollabSync gates IsEditable=false until websocket initial sync completes
    hasBackendSpy.mockReturnValue(true);
    const gatedComponent = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    gatedComponent.Provider = mockProvider;
    gatedComponent.readonly = false;
    gatedComponent.CollaborationWsUrl = 'ws://127.0.0.1:0/collab';
    gatedComponent.artifactVersion = makeArtifactVersionEntity({
      ID: 'ver-gated-1',
      ArtifactID: deckId,
      VersionNumber: 1,
      Name: 'Gated Sync Deck',
      Content: SlideDeckEngine.Instance.SerializeDeckSpec(deck),
    });
    gatedComponent.ngOnInit();
    await new Promise((r) => setTimeout(r, 20));
    expect(gatedComponent.IsWaitingForInitialCollabSync).toBe(true);
    expect(gatedComponent.IsEditable).toBe(false);
    gatedComponent.ngOnDestroy();

    component.ngOnDestroy();
  });

  it('tracks dirty state while typing in contenteditable and flushes unblurred DOM edits on OnSaveVersionCheckpoint', async () => {
    const hostEl = document.createElement('div');
    const titleEl = document.createElement('div');
    titleEl.setAttribute('data-testid', 'editable-slide-title');
    titleEl.setAttribute('contenteditable', 'true');
    titleEl.innerText = 'Original Slide Heading';
    hostEl.appendChild(titleEl);
    document.body.appendChild(hostEl);

    const injector = Injector.create({
      providers: [
        { provide: ElementRef, useValue: new ElementRef(hostEl) },
        { provide: SlideDeckExportService, useValue: exportService },
        { provide: DocumentCollaborationService, useValue: collabService },
        {
          provide: ChangeDetectorRef,
          useValue: { markForCheck: () => undefined, detectChanges: () => undefined },
        },
      ],
    });

    const ownerUser = new UserInfo(undefined, {
      ID: '11111111-1111-4111-8111-111111111111',
      Name: 'Slide Author',
      Email: 'author@example.com',
    });
    const deckId = 'bbbbbbbb-2222-4222-8222-222222222222';
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Unblurred Checkpoint Deck', 'deck-unblurred-checkpoint');
    deck.Slides[0].Title = 'Original Slide Heading';

    const mockProvider = makeSlideMockProvider({
      CurrentUser: ownerUser,
      Entities: [],
      RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifacts') {
          return {
            Success: true,
            Results: [{ ID: deckId, UserID: ownerUser.ID }] as T[],
            TotalRowCount: 1,
            RowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return { Success: true, Results: [] as T[], TotalRowCount: 0, RowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
      },
      GetEntityObject: async () =>
        makeMockSavedRecord({
          ID: '33333333-3333-4333-8333-333333333333',
          NewRecord: () => true,
          Load: async () => true,
          Save: async () => true,
        }),
    });

    vi.spyOn(collabService, 'HasCollaborationBackend').mockReturnValue(false);
    vi.spyOn(collabService, 'ResolvePermissionsFromServer').mockResolvedValue({
      ArtifactID: deckId,
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: true,
      Source: 'Owner',
      Reason: '',
    });
    const commitSpy = vi.spyOn(collabService, 'CommitInlineEditOnServer').mockResolvedValue({
      HandledByServer: true,
      Success: true,
      VersionNumber: 2,
    });

    const component = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    try {
      component.Provider = mockProvider;
      component.readonly = false;
      component.artifactVersion = makeArtifactVersionEntity({
        ID: '44444444-4444-4444-8444-444444444444',
        ArtifactID: deckId,
        VersionNumber: 1,
        Name: 'Unblurred Checkpoint Deck',
        Content: SlideDeckEngine.Instance.SerializeDeckSpec(deck),
      });
      component.ngOnInit();
      await new Promise((r) => setTimeout(r, 20));

      expect(component.HasUnsavedChanges).toBe(false);
      // Standalone injection has no Angular view query. Supply the active stage explicitly.
      Object.defineProperty(component, 'activeStageRef', { value: new ElementRef(hostEl) });
      titleEl.focus();
      titleEl.innerText = 'Unblurred Typed Heading';
      component.OnSlideContentEditableInput();
      expect(component.HasUnsavedChanges).toBe(true);

      await component.OnSaveVersionCheckpoint();
      expect(component.Deck.Slides[0].Title).toBe('Unblurred Typed Heading');
      expect(commitSpy).toHaveBeenCalledTimes(1);
      const committedContent = commitSpy.mock.calls[0]?.[1];
      expect(committedContent).toContain('Unblurred Typed Heading');
      expect(component.HasUnsavedChanges).toBe(false);
    } finally {
      component.ngOnDestroy();
      hostEl.remove();
    }
  });

  it('does NOT add a Frozen block with SnapshotVerified === false to VerifiedBlockIds in ExportToPptxPackage or OnExportPptx', async () => {
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Frozen Verification Gate', 'deck-frozen-gate');
    const frozenRegionBlockId = 'slide-blk-frozen-unverified';
    deck.Slides[0].Regions = [
      {
        RegionID: 'reg-frozen-1',
        Kind: 'rich-text',
        Label: 'Frozen Data',
        MarkdownContent: [
          ':::mj-block',
          JSON.stringify({
            BlockID: frozenRegionBlockId,
            Kind: 'EntityView',
            Title: 'Confidential Revenue',
            EntityName: 'Sales',
            Mode: 'Frozen',
            FrozenSnapshot: {
              SnapshotAt: '2026-11-15T00:00:00.000Z',
              SnapshotByUserID: 'user-1',
              SnapshotByUserName: 'Alice',
              Columns: [{ Name: 'Secret', DisplayName: 'Secret', Type: 'nvarchar' }],
              Rows: [{ Secret: 'FORGED_ROW_VALUE' }],
              TotalRowCount: 1,
            },
          }),
          ':::',
        ].join('\n'),
      },
    ];

    const exportSpy = vi.spyOn(SlideDeckEngine.Instance, 'ExportDeckToPptxBytes');
    const unverifiedResults = new Map<string, DocumentBlockExecutionResult>([
      [
        frozenRegionBlockId,
        {
          Success: true,
          BlockID: frozenRegionBlockId,
          Kind: 'EntityView',
          Mode: 'Frozen',
          Columns: [{ Name: 'Secret', DisplayName: 'Secret', Type: 'nvarchar' }],
          Rows: [{ Secret: 'FORGED_ROW_VALUE' }],
          TotalRowCount: 1,
          FrozenSnapshot: {
            FrozenAt: '2026-11-15T00:00:00.000Z',
            FrozenByUserID: 'user-1',
            FrozenByUserName: 'Alice',
            SnapshotVerified: false,
          },
          FrozenMetadata: {
            FrozenAt: '2026-11-15T00:00:00.000Z',
            FrozenByUserID: 'user-1',
            FrozenByUserName: 'Alice',
            SnapshotVerified: false,
          },
        },
      ],
    ]);

    const unverifiedPkg = exportService.ExportToPptxPackage(deck, unverifiedResults, {
      ID: 'user-1',
      Name: 'Alice',
    });
    const firstCallOpts = exportSpy.mock.calls[0]?.[1];
    expect(firstCallOpts?.VerifiedBlockIds?.has(frozenRegionBlockId)).toBe(false);
    const unverifiedSlideXml = exportService.InspectPptxArchiveEntries(unverifiedPkg.Bytes).get('ppt/slides/slide1.xml') ?? '';
    expect(unverifiedSlideXml).not.toContain('FORGED_ROW_VALUE');

    const hostArtifactId = 'a0000000-0000-4000-8000-0000000000a1';
    const signedBlockSpec: DocumentBlockSpec = {
      BlockID: frozenRegionBlockId,
      Kind: 'EntityView',
      Title: 'Confidential Revenue',
      EntityName: 'Sales',
      Mode: 'Frozen',
      FrozenSnapshot: {
        FrozenAt: '2026-11-15T00:00:00.000Z',
        FrozenByUserID: 'user-1',
        FrozenByUserName: 'Alice',
        EntityName: 'Sales',
        SecurityWarningAcknowledged: true,
        SnapshotContentHash: 'hmac-sha256:valid-server-verified-digest',
        Binding: {
          BlockID: frozenRegionBlockId,
          Kind: 'EntityView',
          SourceTargetID: 'entity:sales',
          ArtifactID: hostArtifactId,
        },
        Columns: [{ Name: 'Secret', DisplayName: 'Secret', Type: 'nvarchar' }],
        Rows: [{ Secret: 'VERIFIED_ROW_VALUE' }],
        TotalRowCount: 1,
      },
    };
    const signedDeck = SlideDeckEngine.Instance.CreateDefaultDeck('Frozen Verification Gate Signed', 'deck-frozen-gate-signed');
    signedDeck.Slides[0].Regions = [
      {
        RegionID: 'reg-frozen-1',
        Kind: 'mj-block',
        Label: 'Frozen Data',
        MarkdownContent: '',
        BlockSpec: signedBlockSpec,
      },
    ];
    const exactHostCacheKey = DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(
      signedBlockSpec,
      hostArtifactId,
    );

    const verifiedResults = new Map<string, DocumentBlockExecutionResult>([
      [
        frozenRegionBlockId,
        {
          Success: true,
          BlockID: frozenRegionBlockId,
          Kind: 'EntityView',
          Mode: 'Frozen',
          Columns: [{ Name: 'Secret', DisplayName: 'Secret', Type: 'nvarchar' }],
          Rows: [{ Secret: 'VERIFIED_ROW_VALUE' }],
          TotalRowCount: 1,
          FrozenSnapshot: {
            FrozenAt: '2026-11-15T00:00:00.000Z',
            FrozenByUserID: 'user-1',
            FrozenByUserName: 'Alice',
            SnapshotVerified: true,
            SnapshotContentHash: 'hmac-sha256:valid-server-verified-digest',
            SnapshotCacheKey: exactHostCacheKey,
          },
          FrozenMetadata: {
            FrozenAt: '2026-11-15T00:00:00.000Z',
            FrozenByUserID: 'user-1',
            FrozenByUserName: 'Alice',
            SnapshotVerified: true,
          },
        },
      ],
    ]);

    // Unbound export (no HostArtifactID) must NOT promote into VerifiedBlockIds
    exportSpy.mockClear();
    exportService.ExportToPptxPackage(signedDeck, verifiedResults, {
      ID: 'user-1',
      Name: 'Alice',
    });
    expect(exportSpy.mock.calls[0]?.[1]?.VerifiedBlockIds?.has(frozenRegionBlockId)).toBe(false);

    // An exact approval permits projection, but must never create an unscoped grant.
    const viewer = new UserInfo(undefined, { ID: 'user-1', Name: 'Alice', Email: 'alice@example.com' });
    const provider = makeExportProvider(viewer, 'Sales', []);
    exportSpy.mockClear();
    exportService.ExportToPptxPackage(
      signedDeck,
      verifiedResults,
      { ID: 'user-1', Name: 'Alice' },
      { HostArtifactID: hostArtifactId, CollaborationService: collabService, ContextUser: viewer, Provider: provider },
    );
    const secondCallOpts = exportSpy.mock.calls[0]?.[1];
    expect(secondCallOpts?.VerifiedBlockIds?.has(frozenRegionBlockId)).toBe(false);
    expect(secondCallOpts?.VerifiedSnapshotKeys?.has(exactHostCacheKey)).toBe(true);
    exportSpy.mockRestore();
  });

  it('Lower #7: sanitizes SlideDeck Theme CSS properties on SafeTheme and rejects </style/url() injection in print HTML', () => {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { detectChanges: () => {}, markForCheck: () => {} } },
        { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
        { provide: SlideDeckExportService, useValue: exportService },
        { provide: DocumentCollaborationService, useValue: collabService },
      ],
    });
    const comp = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    const deck = SlideDeckEngine.Instance.CreateDefaultDeck('CSS Injection Test', 'deck-css-guard');
    deck.Theme.BackgroundColor = 'red; background-image: url(https://evil.example/x)';
    deck.Theme.PrimaryColor = '#fff;</style><script>alert(1)</script>';
    deck.Theme.HeadingFont = 'Inter; } body { display:none';
    comp.Deck = deck;

    expect(comp.SafeTheme.BackgroundColor).toBe('#ffffff');
    expect(comp.SafeTheme.PrimaryColor).toBe('#4f46e5');
    expect(comp.SafeTheme.HeadingFont).toBe('Inter, system-ui, sans-serif');

    const printableHtml = exportService.BuildPrintableDeckHtml(deck, new Map(), false);
    expect(printableHtml).not.toContain('evil.example');
    expect(printableHtml).not.toContain('<script>alert(1)</script>');
  });

  it.each(['owner', 'editor'])('polishes metrics as %s with lock context and preserves qualifications', actor => {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
        { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
        { provide: SlideDeckExportService, useValue: exportService },
        { provide: DocumentCollaborationService, useValue: collabService },
      ],
    });
    const viewer = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    viewer.Provider = makeSlideMockProvider({
      CurrentUser: new UserInfo(undefined, { ID: actor, Name: actor, Email: actor + '@example.com' }),
      Entities: [], RunView: vi.fn(), GetEntityObject: vi.fn(),
    });
    viewer['artifactOwnerUserId'] = 'owner';
    viewer.readonly = false;
    viewer.WorkspaceMode = 'edit';
    const engine = SlideDeckEngine.Instance;
    const slide = engine.CreateSlide('TitleAndBody');
    slide.Regions[0].MarkdownContent = 'Before\n- Revenue: 10\nBetween\n- Cost: 2\n- Net: 8\nAfter';
    Object.assign(slide.Regions[0], { Locked: true, LockedByUserID: 'owner' });
    viewer.Deck = { ...engine.CreateDefaultDeck(), Slides: [slide] };
    viewer.ActiveSlideID = slide.SlideID;
    const original = structuredClone(slide);
    const polish = vi.spyOn(engine, 'BeautifySlide');
    try {
      viewer.OnPolishActiveSlide();
      expect(viewer.ActiveSlide).toEqual(original);
      slide.Regions[0].Locked = false;
      viewer.OnPolishActiveSlide();
      expect(polish).toHaveBeenCalledWith(expect.anything(), slide.SlideID, {
        ActorUserID: actor, OwnerUserID: 'owner', IsEditor: true,
      });
      expect(viewer.ActiveSlide.Layout).toBe('KpiStrip');
      expect(viewer.ActiveSlide.Regions.map(r => r.MarkdownContent).join(' ')).toMatch(/Before[\s\S]*Between[\s\S]*After/);
    } finally {
      polish.mockRestore();
    }
  });

  it('supports #1 Full-Screen Present Mode (fullscreenchange, B/W blackout/whiteout, L laser, RevealStep, numeric jump, BroadcastChannel sync) and #2 OnPolishActiveSlide', async () => {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { detectChanges: () => {}, markForCheck: () => {} } },
        { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
        { provide: SlideDeckExportService, useValue: exportService },
        { provide: DocumentCollaborationService, useValue: collabService },
      ],
    });
    const comp = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());

    // Mock BroadcastChannel cleanly for Presenter <-> Audience sync verification
    const postedPayloads: Array<Record<string, unknown>> = [];
    class MockBroadcastChannel {
      public name: string;
      public onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(name: string) {
        this.name = name;
      }
      public postMessage(data: Record<string, unknown>): void {
        postedPayloads.push(data);
      }
      public close(): void {}
    }
    const origBC = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
    (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = MockBroadcastChannel;

    try {
      let deck = SlideDeckEngine.Instance.CreateDefaultDeck('Present Mode Sync Deck', 'deck-present-test');
      // Configure Slide 1 with RevealSteps 1 and 2 on Slide 2
      deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[1].SlideID, {
        RegionID: deck.Slides[1].Regions[0].RegionID,
        RevealStep: 1,
      }).Deck;
      deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[1].SlideID, {
        RegionID: deck.Slides[1].Regions[1].RegionID,
        RevealStep: 2,
      }).Deck;

      comp.Deck = deck;
      comp.ActiveSlideID = deck.Slides[0].SlideID;

      // Beautify Slide 1 via OnPolishActiveSlide
      comp.readonly = false;
      comp.OnPolishActiveSlide();
      comp.OnChangeActiveSlideTransition('zoom');
      expect(comp.ActiveSlide.Transition).toBe('zoom');

      // Enter Full-Screen Present Mode on Slide 2 (progressive reveals)
      await comp.EnterPresentationMode('present', deck.Slides[1].SlideID);
      expect(comp.WorkspaceMode).toBe('present');
      expect(comp.CurrentRevealStep).toBe(0);
      expect(comp.MaxRevealStepOnDisplayedSlide).toBe(2);
      expect(comp.IsRegionRevealed(deck.Slides[1].Regions[0])).toBe(false);
      expect(postedPayloads.some((p) => p.type === 'state' && p.presenting === true)).toBe(true);

      // Step through progressive reveal steps before advancing slide
      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: ' ' }));
      expect(comp.CurrentRevealStep).toBe(1);
      expect(comp.IsRegionRevealed(deck.Slides[1].Regions[0])).toBe(true);
      expect(comp.IsRegionRevealed(deck.Slides[1].Regions[1])).toBe(false);

      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      expect(comp.CurrentRevealStep).toBe(2);
      expect(comp.IsRegionRevealed(deck.Slides[1].Regions[1])).toBe(true);

      // Advancing past maxRevealStep moves to Slide 3 and resets RevealStep to 0
      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: 'PageDown' }));
      expect(comp.ActiveSlideID).toBe(deck.Slides[2].SlideID);
      expect(comp.CurrentRevealStep).toBe(0);

      // Keyboard B -> blackout, W -> whiteout, L -> laser pointer, Esc clears overlay first
      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: 'b' }));
      expect(comp.PresentationOverlayMode).toBe('blackout');
      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: 'w' }));
      expect(comp.PresentationOverlayMode).toBe('whiteout');
      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: 'l' }));
      expect(comp.LaserPointerActive).toBe(true);
      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(comp.PresentationOverlayMode).toBe('none');
      expect(comp.WorkspaceMode).toBe('present');

      // Numeric jump: pressing '1' + Enter jumps back to Slide 1
      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: '1' }));
      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(comp.ActiveSlideID).toBe(deck.Slides[0].SlideID);

      // Final Escape exits Presentation Mode cleanly
      comp.OnGlobalKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(comp.WorkspaceMode).toBe('edit');
      expect(comp.LaserPointerActive).toBe(false);
    } finally {
      (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = origBC;
      comp.ngOnDestroy();
    }
  });

  it('P0-A (Slides Printable HTML & PPTX Export): scrubs FLS-denied Salary field from signed Employees frozen snapshot and fails closed without viewer context', () => {
    const restrictedUser = new UserInfo(undefined, {
      ID: '10000000-0000-4000-8000-000000000011',
      Name: 'Restricted Viewer',
      Email: 'restricted@example.com',
    });
    const adminUser = new UserInfo(undefined, {
      ID: '10000000-0000-4000-8000-000000000012',
      Name: 'Admin Owner',
      Email: 'admin@example.com',
    });

    const empEntity = {
      ID: 'e0000000-0000-4000-8000-000000000055',
      Name: 'Employees',
      DisplayNameOrName: 'Employees',
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      GetUserPermisions: () => ({ CanRead: true }),
      GetDeniedReadFields: (u: UserInfo) =>
        u.ID === restrictedUser.ID ? new Set(['salary']) : new Set<string>(),
      GetEffectiveDeniedReadFields: (u: UserInfo) =>
        u.ID === restrictedUser.ID ? new Set(['salary']) : new Set<string>(),
    } as unknown as EntityInfo;

    const provider = {
      Entities: [empEntity],
      EntityByName: (name: string) => (name.toLowerCase() === 'employees' ? empEntity : undefined),
      EntityByID: (id: string) => (id === empEntity.ID ? empEntity : undefined),
      CurrentUser: restrictedUser,
    } as unknown as IMetadataProvider;

    const testSecret = 'slides-fls-p0-a-test-hmac-secret-at-least-32-bytes!!';
    DocumentLiveBlockEngine.Instance.SetSigningSecret(testSecret);
    try {
      const baseBlock: DocumentBlockSpec = {
        BlockID: 'blk-emp-fls-slides',
        Kind: 'EntityView',
        Mode: 'Frozen',
        Title: 'Employees Roster',
        EntityName: 'Employees',
        DisplayMode: 'table',
      };
      const snapBase: FrozenBlockSnapshot = {
        FrozenAt: '2026-12-12T10:00:00.000Z',
        FrozenByUserID: adminUser.ID,
        FrozenByUserName: adminUser.Name,
        EntityName: 'Employees',
        Columns: [
          { Name: 'Name', DisplayName: 'Name', Type: 'string' },
          { Name: 'Salary', DisplayName: 'Salary', Type: 'number' },
        ],
        Rows: [{ Name: 'Alex', Salary: 821731 }],
        TotalRowCount: 1,
        SecurityWarningAcknowledged: true,
        Binding: BuildBlockIdentityBinding(baseBlock),
      };
      const signedBlock: DocumentBlockSpec = {
        ...baseBlock,
        FrozenSnapshot: {
          ...snapBase,
          SnapshotContentHash: ComputeFrozenSnapshotHash(snapBase, testSecret),
        },
      };

      let deck = SlideDeckEngine.Instance.CreateDefaultDeck('Employees Print & PPTX FLS', 'deck-emp-print');
      deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[0].SlideID, {
        RegionID: 'reg-emp-fls',
        Kind: 'mj-block',
        Label: 'Employees Snapshot',
        MarkdownContent: '',
        BlockSpec: signedBlock,
      }).Deck;

      // 1. Printable HTML scrubs Salary & 821731 while retaining Alex
      const printableHtml = exportService.BuildPrintableDeckHtml(deck, new Map(), true, restrictedUser, {
        ContextUser: restrictedUser,
        Provider: provider,
      });
      expect(printableHtml).toContain('Alex');
      expect(printableHtml).not.toContain('Salary');
      expect(printableHtml).not.toContain('821731');

      // 2. Printable HTML fails closed when viewer/provider context is missing for pre-existing frozen EntityView
      const anonHtml = exportService.BuildPrintableDeckHtml(deck, new Map(), true, null);
      expect(anonHtml).not.toContain('821731');
      expect(anonHtml).not.toContain('Salary');

      // 3. ExportToPptxPackage scrubs Salary & 821731 from PPTX XML AND returned FrozenDeck
      const pkg = exportService.ExportToPptxPackage(deck, new Map(), restrictedUser, {
        ContextUser: restrictedUser,
        Provider: provider,
        VerifiedBlockIds: new Set([`${deck.Slides[0].SlideID}:reg-emp-fls:blk-emp-fls-slides`]),
      });
      const entries = exportService.InspectPptxArchiveEntries(pkg.Bytes);
      const allXml = Array.from(entries.values()).join('\n');
      expect(allXml).toContain('Alex');
      expect(allXml).not.toContain('Salary');
      expect(allXml).not.toContain('821731');
      const returnedBlock = SlideDeckEngine.Instance.ExtractRegionBlockSpec(
        pkg.FrozenDeck.Slides[0].Regions.find((r) => r.RegionID === 'reg-emp-fls')!,
      );
      expect(returnedBlock?.FrozenSnapshot?.Columns.map((c) => c.Name)).toEqual(['Name']);
      expect(returnedBlock?.FrozenSnapshot?.Rows).toEqual([{ Name: 'Alex' }]);
    } finally {
      DocumentLiveBlockEngine.Instance.SetSigningSecret(null);
    }
  });

  it('P1-B (Slides Presentation Mode): ViewID-only live block retains resolved EntityName and non-empty rows after EnterPresentationMode', async () => {
    const viewId = '30000000-0000-4000-8000-000000000077';
    const viewerUser = new UserInfo(undefined, {
      ID: '10000000-0000-4000-8000-000000000021',
      Name: 'Presenter Viewer',
      Email: 'presenter@example.com',
    });
    const ordersEntity = {
      ID: 'e0000000-0000-4000-8000-000000000077',
      Name: 'Orders',
      DisplayNameOrName: 'Orders',
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      GetUserPermisions: () => ({ CanRead: true }),
      GetDeniedReadFields: () => new Set(['internalmargin']),
      GetEffectiveDeniedReadFields: () => new Set(['internalmargin']),
    } as unknown as EntityInfo;
    const provider = {
      Entities: [ordersEntity],
      EntityByName: (name: string) => (name.toLowerCase() === 'orders' ? ordersEntity : undefined),
      EntityByID: (id: string) => (id === ordersEntity.ID ? ordersEntity : undefined),
      CurrentUser: viewerUser,
    } as unknown as IMetadataProvider;

    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { detectChanges: () => {}, markForCheck: () => {} } },
        { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
        { provide: SlideDeckExportService, useValue: exportService },
        { provide: DocumentCollaborationService, useValue: collabService },
      ],
    });
    const comp = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    try {
      comp.Provider = provider;
      let deck = SlideDeckEngine.Instance.CreateDefaultDeck('ViewID Presentation', 'deck-viewid-only');
      deck.Slides = [SlideDeckEngine.Instance.CreateSlide('TitleAndBody')];
      deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[0].SlideID, {
        RegionID: 'reg-viewid-live',
        Kind: 'mj-block',
        Label: 'ViewID Live Block',
        MarkdownContent: '',
        BlockSpec: {
          BlockID: 'blk-viewid-live',
          Kind: 'EntityView',
          Mode: 'Live',
          Title: 'Orders View',
          ViewID: viewId,
        },
      }).Deck;
      comp.Deck = deck;

      const resultsMap = comp['blockResultsByBlockId'];
      const sourceSlide = deck.Slides[0];
      const viewRegion = sourceSlide.Regions.find(region => region.RegionID === 'reg-viewid-live')!;
      resultsMap.set(SlideBlockOccurrenceKey(sourceSlide, viewRegion, viewRegion.BlockSpec!), {
        BlockID: 'blk-viewid-live',
        Kind: 'EntityView',
        Mode: 'Live',
        Success: true,
        EntityName: 'Orders',
        ViewID: viewId,
        Columns: [{ Name: 'OrderName', DisplayName: 'Order Name', Type: 'string' }],
        Rows: [{ OrderName: 'ORD-Pres-1' }],
        TotalRowCount: 1,
      });

      await comp.EnterPresentationMode('present');
      expect(comp.PresentationFrozenDeck).not.toBeNull();
      const presRegion = comp.PresentationFrozenDeck!.Slides[0].Regions.find((r) => r.RegionID === 'reg-viewid-live')!;
      const presBlock = SlideDeckEngine.Instance.ExtractRegionBlockSpec(presRegion)!;
      expect(presBlock.Mode).toBe('Frozen');
      expect(presBlock.EntityName).toBe('Orders');
      expect(presBlock.FrozenSnapshot?.EntityName).toBe('Orders');

      const display = comp.GetDisplayRowsForBlock(presBlock);
      expect(display.Columns.map((c) => c.Name)).toEqual(['OrderName']);
      expect(display.Rows).toEqual([{ OrderName: 'ORD-Pres-1' }]);
    } finally {
      comp.ngOnDestroy();
    }
  });

  it('P0-2 (Slides Async Verification Race & PPTX Export Authorization): rejects mid-request mutation race, metadata-only SnapshotVerified, unbound results, and wrong-host results', async () => {
    const hostA = 'a1111111-1111-4111-8111-111111111111';
    const hostB = 'b2222222-2222-4222-8222-222222222222';
    const secret = 'p0-2-slides-race-export-hmac-secret-at-least-32-bytes!!';

    const viewerUser = new UserInfo(undefined, {
      ID: 'u-p0-2-viewer',
      Name: 'Slides Viewer',
      Email: 'slides-viewer@example.com',
    });
    const ordersEntity = {
      ID: 'e0000000-0000-4000-8000-000000000088',
      Name: 'Orders',
      DisplayNameOrName: 'Orders',
      FieldLevelSecurityApplies: false,
      EffectiveReadFieldSecurityApplies: false,
      GetUserPermisions: () => ({ CanRead: true }),
      GetDeniedReadFields: () => new Set<string>(),
      GetEffectiveDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;

    let resolveDeferredGql!: (val: { VerifyFrozenBlockSnapshot: { SnapshotVerified: boolean } }) => void;
    const deferredGqlPromise = new Promise<{ VerifyFrozenBlockSnapshot: { SnapshotVerified: boolean } }>((resolve) => {
      resolveDeferredGql = resolve;
    });

    const gqlProvider = {
      Entities: [ordersEntity],
      EntityByName: (name: string) => (name.toLowerCase() === 'orders' ? ordersEntity : undefined),
      EntityByID: (id: string) => (id === ordersEntity.ID ? ordersEntity : undefined),
      CurrentUser: viewerUser,
      ExecuteGQL: vi.fn().mockImplementation(() => deferredGqlPromise),
    } as unknown as IMetadataProvider;

    const blockBase: DocumentBlockSpec = {
      BlockID: 'blk-race-probe',
      Kind: 'EntityView',
      Mode: 'Frozen',
      Title: 'Orders Summary',
      EntityName: 'Orders',
      DisplayMode: 'table',
    };
    const origSnapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: viewerUser.ID,
      FrozenByUserName: viewerUser.Name,
      EntityName: 'Orders',
      Columns: [{ Name: 'Name', DisplayName: 'Name', Type: 'string' }],
      Rows: [{ Name: 'Original' }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: BuildBlockIdentityBinding(blockBase, hostA),
    };
    const mutableBlock: DocumentBlockSpec = {
      ...blockBase,
      FrozenSnapshot: {
        ...origSnapBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(origSnapBase, secret),
      },
    };

    let deck = SlideDeckEngine.Instance.CreateDefaultDeck('P0-2 Probes', 'deck-p0-2');
    deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[0].SlideID, {
      RegionID: 'reg-race-probe',
      Kind: 'mj-block',
      Label: 'Orders Probe',
      MarkdownContent: '',
      BlockSpec: mutableBlock,
    }).Deck;

    const localCollab = new DocumentCollaborationService();
    const localExport = new SlideDeckExportService(localCollab);
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { detectChanges: () => {}, markForCheck: () => {} } },
        { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
        { provide: SlideDeckExportService, useValue: localExport },
        { provide: DocumentCollaborationService, useValue: localCollab },
      ],
    });
    const comp = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());

    const prevEnvMain = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
    const prevEnvAlt = process.env.MJ_FROZEN_SNAPSHOT_SECRET;
    const prevEngineSecret = DocumentLiveBlockEngine.Instance.GetSigningSecret();
    try {
      // Simulate browser runtime with no local HMAC secret
      DocumentLiveBlockEngine.Instance.SetSigningSecret(null);
      delete process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
      delete process.env.MJ_FROZEN_SNAPSHOT_SECRET;

      comp.Provider = gqlProvider;
      comp.artifactVersion = {
        ID: 'ver-p0-2',
        ArtifactID: hostA,
        VersionNumber: 1,
        Content: '',
      } as unknown as MJArtifactVersionEntity;
      comp.Deck = deck;

      grantSlideRead(comp, hostA);
      const slide = comp.Deck.Slides[0];
      const region = slide.Regions.find((r) => r.RegionID === 'reg-race-probe')!;
      const occurrence = SlideBlockOccurrenceKey(slide, region, mutableBlock);

      // Probe 1: Defer GraphQL verification, mutate row to 'Modified' mid-request, resolve verification true -> verdict MUST be false!
      const execPromise = comp.ExecuteSlideRegionBlock(region, mutableBlock, slide.SlideID);
      mutableBlock.FrozenSnapshot!.Rows[0]['Name'] = 'Modified';
      resolveDeferredGql({ VerifyFrozenBlockSnapshot: { SnapshotVerified: true } });
      await execPromise;

      expect(comp.IsSnapshotVerified(mutableBlock, region.RegionID, slide.SlideID)).toBe(false);

      const resultsMap = comp['blockResultsByBlockId'];

      const assertPptxOmitsModified = (bytes: Uint8Array, probeLabel: string): void => {
        const entries = localExport.InspectPptxArchiveEntries(bytes);
        const allXml = Array.from(entries.values()).join('\n');
        expect(allXml, `${probeLabel} leaked mutated 'Modified' into PPTX XML`).not.toContain('Modified');
      };

      // Probe 2: Metadata-only FrozenMetadata.SnapshotVerified: true on mutated block -> PPTX XML MUST NOT contain 'Modified'!
      const metadataOnlyResult: DocumentBlockExecutionResult = {
        Success: true,
        BlockID: mutableBlock.BlockID,
        Kind: 'EntityView',
        Mode: 'Frozen',
        Columns: [{ Name: 'Name', DisplayName: 'Name', Type: 'string' }],
        Rows: [{ Name: 'Modified' }],
        TotalRowCount: 1,
        FrozenMetadata: {
          FrozenAt: mutableBlock.FrozenSnapshot!.FrozenAt,
          FrozenByUserID: viewerUser.ID,
          FrozenByUserName: viewerUser.Name,
          SnapshotVerified: true,
        },
      };
      resultsMap.set(occurrence, metadataOnlyResult);
      assertPptxOmitsModified(comp.OnExportPptx().Bytes, 'Probe 2 (viewer OnExportPptx metadata-only)');
      assertPptxOmitsModified(
        localExport.ExportToPptxPackage(
          comp.Deck,
          new Map([[mutableBlock.BlockID, metadataOnlyResult]]),
          viewerUser,
          { HostArtifactID: hostA, ContextUser: viewerUser, Provider: gqlProvider },
        ).Bytes,
        'Probe 2 (exportService metadata-only)',
      );

      // Probe 3: Unbound execution result (no SnapshotCacheKey / unbound cache key) -> PPTX XML MUST NOT contain 'Modified'!
      const unboundKey = DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(mutableBlock);
      const unboundResult: DocumentBlockExecutionResult = {
        ...metadataOnlyResult,
        FrozenSnapshot: {
          SnapshotVerified: true,
          FrozenAt: mutableBlock.FrozenSnapshot!.FrozenAt,
          FrozenByUserID: viewerUser.ID,
          FrozenByUserName: viewerUser.Name,
          SnapshotContentHash: mutableBlock.FrozenSnapshot!.SnapshotContentHash,
          SnapshotCacheKey: unboundKey,
        },
      };
      resultsMap.set(occurrence, unboundResult);
      assertPptxOmitsModified(comp.OnExportPptx().Bytes, 'Probe 3 (viewer OnExportPptx unbound)');
      assertPptxOmitsModified(
        localExport.ExportToPptxPackage(
          comp.Deck,
          new Map([[mutableBlock.BlockID, unboundResult]]),
          viewerUser,
          { HostArtifactID: hostA, ContextUser: viewerUser, Provider: gqlProvider },
        ).Bytes,
        'Probe 3 (exportService unbound)',
      );

      // Probe 4: Wrong-host execution result (keyed for hostB when exporting hostA) -> PPTX XML MUST NOT contain 'Modified'!
      const wrongHostKey = DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(mutableBlock, hostB);
      const wrongHostResult: DocumentBlockExecutionResult = {
        ...metadataOnlyResult,
        FrozenSnapshot: {
          SnapshotVerified: true,
          FrozenAt: mutableBlock.FrozenSnapshot!.FrozenAt,
          FrozenByUserID: viewerUser.ID,
          FrozenByUserName: viewerUser.Name,
          SnapshotContentHash: mutableBlock.FrozenSnapshot!.SnapshotContentHash,
          SnapshotCacheKey: wrongHostKey,
        },
      };
      resultsMap.set(occurrence, wrongHostResult);
      assertPptxOmitsModified(comp.OnExportPptx().Bytes, 'Probe 4 (viewer OnExportPptx wrong-host)');
      assertPptxOmitsModified(
        localExport.ExportToPptxPackage(
          comp.Deck,
          new Map([[mutableBlock.BlockID, wrongHostResult]]),
          viewerUser,
          { HostArtifactID: hostA, ContextUser: viewerUser, Provider: gqlProvider },
        ).Bytes,
        'Probe 4 (exportService wrong-host)',
      );
    } finally {
      comp.ngOnDestroy();
      DocumentLiveBlockEngine.Instance.SetSigningSecret(prevEngineSecret);
      if (prevEnvMain !== undefined) process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = prevEnvMain;
      if (prevEnvAlt !== undefined) process.env.MJ_FROZEN_SNAPSHOT_SECRET = prevEnvAlt;
    }
  });

  it('P1-14 (Slides Presentation Mode): verifies original signed snapshot BEFORE FLS projection so restricted viewer sees { Name: "First" } (no Salary) AND preserves Verified attribution both before and during presentation mode', async () => {
    const hostArtifactId = 'c3333333-3333-4333-8333-333333333333';
    const secret = 'p1-14-slides-presentation-hmac-secret-at-least-32-bytes!!';

    const adminUser = new UserInfo(undefined, {
      ID: 'u-p1-14-admin',
      Name: 'HR Admin',
      Email: 'hr-admin@example.com',
    });
    const restrictedUser = new UserInfo(undefined, {
      ID: 'u-p1-14-restricted',
      Name: 'Restricted Presenter',
      Email: 'restricted-presenter@example.com',
    });

    const empEntity = {
      ID: 'e0000000-0000-4000-8000-000000000099',
      Name: 'Employees',
      DisplayNameOrName: 'Employees',
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      GetUserPermisions: () => ({ CanRead: true }),
      GetDeniedReadFields: (u: UserInfo) =>
        u.ID === restrictedUser.ID ? new Set(['salary']) : new Set<string>(),
      GetEffectiveDeniedReadFields: (u: UserInfo) =>
        u.ID === restrictedUser.ID ? new Set(['salary']) : new Set<string>(),
    } as unknown as EntityInfo;

    const gqlProvider = {
      Entities: [empEntity],
      EntityByName: (name: string) => (name.toLowerCase() === 'employees' ? empEntity : undefined),
      EntityByID: (id: string) => (id === empEntity.ID ? empEntity : undefined),
      CurrentUser: restrictedUser,
      ExecuteGQL: vi.fn().mockResolvedValue({
        VerifyFrozenBlockSnapshot: { SnapshotVerified: true },
      }),
    } as unknown as IMetadataProvider;

    const blockBase: DocumentBlockSpec = {
      BlockID: 'blk-emp-pres-verified',
      Kind: 'EntityView',
      Mode: 'Frozen',
      Title: 'Team Roster',
      EntityName: 'Employees',
      DisplayMode: 'table',
    };
    const origSnapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Employees',
      Columns: [
        { Name: 'Name', DisplayName: 'Name', Type: 'string' },
        { Name: 'Salary', DisplayName: 'Salary', Type: 'number' },
      ],
      Rows: [{ Name: 'First', Salary: 821731 }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: BuildBlockIdentityBinding(blockBase, hostArtifactId),
    };
    const signedBlock: DocumentBlockSpec = {
      ...blockBase,
      FrozenSnapshot: {
        ...origSnapBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(origSnapBase, secret),
      },
    };

    let deck = SlideDeckEngine.Instance.CreateDefaultDeck('P1-14 Verified Presentation', 'deck-p1-14');
    deck.Slides = [SlideDeckEngine.Instance.CreateSlide('TitleAndBody')];
    deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, deck.Slides[0].SlideID, {
      RegionID: 'reg-emp-pres',
      Kind: 'mj-block',
      Label: 'Team Roster',
      MarkdownContent: '',
      BlockSpec: signedBlock,
    }).Deck;

    const localCollab = new DocumentCollaborationService();
    const localExport = new SlideDeckExportService(localCollab);
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { detectChanges: () => {}, markForCheck: () => {} } },
        { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
        { provide: SlideDeckExportService, useValue: localExport },
        { provide: DocumentCollaborationService, useValue: localCollab },
      ],
    });
    const comp = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());

    const prevEnvMain = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
    const prevEnvAlt = process.env.MJ_FROZEN_SNAPSHOT_SECRET;
    const prevEngineSecret = DocumentLiveBlockEngine.Instance.GetSigningSecret();
    try {
      // Simulate browser runtime without local HMAC secret
      DocumentLiveBlockEngine.Instance.SetSigningSecret(null);
      delete process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
      delete process.env.MJ_FROZEN_SNAPSHOT_SECRET;

      comp.Provider = gqlProvider;
      comp.artifactVersion = {
        ID: 'ver-p1-14',
        ArtifactID: hostArtifactId,
        VersionNumber: 1,
        Content: '',
      } as unknown as MJArtifactVersionEntity;
      comp.Deck = deck;

      grantSlideRead(comp, hostArtifactId);
      const slide = comp.Deck.Slides[0];
      const origRegion = slide.Regions.find((r) => r.RegionID === 'reg-emp-pres')!;
      const origBlock = SlideDeckEngine.Instance.ExtractRegionBlockSpec(origRegion)!;

      // Verify original signed snapshot on server BEFORE presentation mode
      await comp.ExecuteSlideRegionBlock(origRegion, origBlock, slide.SlideID);

      // BEFORE presentation mode: shows { Name: 'First' } (no Salary) AND Verified === true
      const beforeDisplay = comp.GetDisplayRowsForBlock(origBlock);
      expect(beforeDisplay.Columns.map((c) => c.Name)).toEqual(['Name']);
      expect(beforeDisplay.Rows).toEqual([{ Name: 'First' }]);
      expect(comp.IsSnapshotVerified(origBlock, origRegion.RegionID, slide.SlideID)).toBe(true);

      // Enter presentation mode
      await comp.EnterPresentationMode('present');
      expect(comp.PresentationFrozenDeck).not.toBeNull();
      const presSlide = comp.PresentationFrozenDeck!.Slides[0];
      const presRegion = presSlide.Regions.find((r) => r.RegionID === 'reg-emp-pres')!;
      const presBlock = SlideDeckEngine.Instance.ExtractRegionBlockSpec(presRegion)!;

      // DURING presentation mode: projected block still has ONLY { Name: 'First' } (no Salary) AND preserves Verified === true!
      expect(presBlock.FrozenSnapshot?.Columns.map((c) => c.Name)).toEqual(['Name']);
      expect(presBlock.FrozenSnapshot?.Rows).toEqual([{ Name: 'First' }]);
      const duringDisplay = comp.GetDisplayRowsForBlock(presBlock);
      expect(duringDisplay.Columns.map((c) => c.Name)).toEqual(['Name']);
      expect(duringDisplay.Rows).toEqual([{ Name: 'First' }]);
      expect(comp.IsSnapshotVerified(presBlock, presRegion.RegionID, presSlide.SlideID)).toBe(true);

      // Exporting PPTX during presentation mode preserves First and omits Salary/821731
      const pptxPkg = comp.OnExportPptx();
      const pptxXml = Array.from(localExport.InspectPptxArchiveEntries(pptxPkg.Bytes).values()).join('\n');
      expect(pptxXml).toContain('First');
      expect(pptxXml).not.toContain('Salary');
      expect(pptxXml).not.toContain('821731');

      // Mutating presentation block immediately invalidates Verified attribution
      presBlock.FrozenSnapshot!.Rows[0]['Name'] = 'TamperedDuringPresentation';
      expect(comp.IsSnapshotVerified(presBlock, presRegion.RegionID, presSlide.SlideID)).toBe(false);
    } finally {
      comp.ngOnDestroy();
      DocumentLiveBlockEngine.Instance.SetSigningSecret(prevEngineSecret);
      if (prevEnvMain !== undefined) process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = prevEnvMain;
      if (prevEnvAlt !== undefined) process.env.MJ_FROZEN_SNAPSHOT_SECRET = prevEnvAlt;
    }
  });

  it('P0-2 (Cross-Slide RegionID Collision): Slide 1 valid snapshot exports while Slide 2 tampered snapshot sharing the SAME RegionID is excluded from slide2.xml', () => {
    const prevEngineSecret = DocumentLiveBlockEngine.Instance.GetSigningSecret();
    const prevEnvMain = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
    const prevEnvAlt = process.env.MJ_FROZEN_SNAPSHOT_SECRET;
    const hostArtifactId = 'f9000000-0000-4000-8000-000000000099';
    const sharedRegionId = 'reg-shared-across-slides';

    const viewerUser = new UserInfo(undefined, {
      ID: '10000000-0000-4000-8000-000000000099',
      Name: 'Cross Slide Tester',
      Email: 'cross-slide@example.com',
    });
    const ordersEntity = {
      ID: 'e0000000-0000-4000-8000-000000000099',
      Name: 'Orders',
      DisplayNameOrName: 'Orders',
      FieldLevelSecurityApplies: false,
      EffectiveReadFieldSecurityApplies: false,
      GetUserPermisions: () => ({ CanRead: true }),
      GetDeniedReadFields: () => new Set<string>(),
      GetEffectiveDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;
    const provider = {
      Entities: [ordersEntity],
      EntityByName: (name: string) => (name.toLowerCase() === 'orders' ? ordersEntity : undefined),
      EntityByID: (id: string) => (id === ordersEntity.ID ? ordersEntity : undefined),
      CurrentUser: viewerUser,
    } as unknown as IMetadataProvider;

    try {
      // Sign Slide 1 snapshot on the server
      const secret = 'r4-cross-slide-secret-at-least-32-bytes-long!';
      DocumentLiveBlockEngine.Instance.SetSigningSecret(secret);
      const slide1Base: DocumentBlockSpec = {
        BlockID: 'blk-slide1-valid',
        Kind: 'EntityView',
        Mode: 'Frozen',
        Title: 'Slide 1 Verified',
        EntityName: 'Orders',
        DisplayMode: 'table',
      };
      const slide1SnapBase: FrozenBlockSnapshot = {
        FrozenAt: '2026-12-12T10:00:00.000Z',
        FrozenByUserID: viewerUser.ID,
        FrozenByUserName: viewerUser.Name,
        EntityName: 'Orders',
        Columns: [{ Name: 'Label', DisplayName: 'Label', Type: 'string' }],
        Rows: [{ Label: 'Slide1LegitContent' }],
        TotalRowCount: 1,
        SecurityWarningAcknowledged: true,
        Binding: BuildBlockIdentityBinding(slide1Base, hostArtifactId),
      };
      const slide1Snap: FrozenBlockSnapshot = {
        ...slide1SnapBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(slide1SnapBase, secret),
      };
      const slide1Block: DocumentBlockSpec = {
        ...slide1Base,
        FrozenSnapshot: slide1Snap,
      };

      // Slide 2 shares the EXACT same RegionID with a tampered snapshot payload
      const slide2TamperedSnap = {
        ...slide1Snap,
        Rows: [{ Label: 'Slide2TamperedPoison' }],
      };
      const slide2Block: DocumentBlockSpec = {
        BlockID: 'blk-slide2-tampered',
        Kind: 'EntityView',
        Mode: 'Frozen',
        Title: 'Slide 2 Tampered',
        EntityName: 'Orders',
        FrozenSnapshot: slide2TamperedSnap,
      };

      // Build 2-slide deck where both slides use the SAME RegionID
      let deck = SlideDeckEngine.Instance.CreateDefaultDeck('Cross Slide Security Deck', 'deck-cross-slide');
      deck.Slides = ['Slide 1', 'Slide 2'].map((Title, i) => ({
        ...SlideDeckEngine.Instance.CreateSlide('TitleAndBody'), Title, SlideNumber: i + 1, Regions: [],
      }));
      const slide1Id = deck.Slides[0].SlideID;
      const slide2Id = deck.Slides[1].SlideID;

      deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, slide1Id, {
        RegionID: sharedRegionId,
        Kind: 'mj-block',
        Label: 'Shared Region Slide 1',
        MarkdownContent: '',
        BlockSpec: slide1Block,
      }).Deck;
      deck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, slide2Id, {
        RegionID: sharedRegionId,
        Kind: 'mj-block',
        Label: 'Shared Region Slide 2',
        MarkdownContent: '',
        BlockSpec: slide2Block,
      }).Deck;

      // Switch to browser runtime (no local HMAC secret)
      DocumentLiveBlockEngine.Instance.SetSigningSecret(null);
      delete process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
      delete process.env.MJ_FROZEN_SNAPSHOT_SECRET;

      // Mark ONLY Slide 1's exact host-bound canonical snapshot key as server-verified
      const localCollab = new DocumentCollaborationService();
      const slide1Key = DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(slide1Block, hostArtifactId);
      expect(slide1Key.length).toBeGreaterThan(0);

      const blockResults = new Map<string, DocumentBlockExecutionResult>([
        [
          slide1Block.BlockID,
          {
            Success: true,
            BlockID: slide1Block.BlockID,
            Kind: 'EntityView',
            Mode: 'Frozen',
            EntityName: 'Orders',
            Columns: slide1Snap.Columns,
            Rows: slide1Snap.Rows,
            TotalRowCount: 1,
            FrozenSnapshot: {
              FrozenAt: slide1Snap.FrozenAt,
              FrozenByUserID: slide1Snap.FrozenByUserID,
              FrozenByUserName: slide1Snap.FrozenByUserName,
              SnapshotVerified: true,
              SnapshotContentHash: slide1Snap.SnapshotContentHash,
              SnapshotCacheKey: slide1Key,
            },
          },
        ],
      ]);

      const localExport = new SlideDeckExportService();
      const pkg = localExport.ExportToPptxPackage(deck, blockResults, viewerUser, {
        HostArtifactID: hostArtifactId,
        CollaborationService: localCollab,
        ContextUser: viewerUser,
        Provider: provider,
      });

      const entries = localExport.InspectPptxArchiveEntries(pkg.Bytes);
      const slide1Xml = entries.get('ppt/slides/slide1.xml') ?? '';
      const slide2Xml = entries.get('ppt/slides/slide2.xml') ?? '';

      expect(slide1Xml).toContain('Slide1LegitContent');
      expect(slide2Xml).not.toContain('Slide2TamperedPoison');

      // Direct SlideDeckEngine call: even if a caller passes the colliding bare RegionID (or BlockID)
      // in VerifiedBlockIds alongside VerifiedSnapshotKeys, strict canonical key verification MUST
      // still reject Slide 2's modified payload!
      const directBytes = SlideDeckEngine.Instance.ExportDeckToPptxBytes(deck, {
        HostArtifactID: hostArtifactId,
        VerifiedSnapshotKeys: new Set([slide1Key]),
        VerifiedBlockIds: new Set([sharedRegionId, 'blk-slide1-valid', 'blk-slide2-tampered']),
        ContextUser: viewerUser,
        Provider: provider,
      });
      const directEntries = localExport.InspectPptxArchiveEntries(directBytes);
      expect(directEntries.get('ppt/slides/slide1.xml') ?? '').toContain('Slide1LegitContent');
      expect(directEntries.get('ppt/slides/slide2.xml') ?? '').not.toContain('Slide2TamperedPoison');

      // Host-bound SlideDeckArtifactViewerComponent.OnExportPptx():
      // Test BOTH normal BlockID AND colliding `slide2Block.BlockID === sharedRegionId`
      // with slide-scoped provenance for Slide 1 PLUS bare shared RegionID provenance.
      // Slide 1 (canonically verified) MUST export; Slide 2 (tampered payload sharing RegionID
      // AND colliding BlockID === sharedRegionId) MUST NOT verify or export!
      const slide2CollidingBlock: DocumentBlockSpec = {
        ...slide2Block,
        BlockID: sharedRegionId,
      };
      const collidingDeck = SlideDeckEngine.Instance.UpsertSlideRegion(deck, slide2Id, {
        RegionID: sharedRegionId,
        Kind: 'mj-block',
        Label: 'Shared Region Slide 2 Colliding BlockID',
        MarkdownContent: '',
        BlockSpec: slide2CollidingBlock,
      }).Deck;

      const injector = Injector.create({
        providers: [
          { provide: ChangeDetectorRef, useValue: { detectChanges: () => {}, markForCheck: () => {} } },
          { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
          { provide: SlideDeckExportService, useValue: localExport },
          { provide: DocumentCollaborationService, useValue: localCollab },
        ],
      });
      const viewerComp = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
      try {
        viewerComp.Provider = provider;
        viewerComp.artifactVersion = {
          ID: 'ver-r5-cross-slide',
          ArtifactID: hostArtifactId,
          VersionNumber: 1,
          Content: '',
        } as unknown as MJArtifactVersionEntity;
        viewerComp.Deck = collidingDeck;
        grantSlideRead(viewerComp, hostArtifactId);
        viewerComp.PreVerifiedFrozenSnapshots = {
          [`${slide1Id}:${sharedRegionId}`]: { Verified: true, FrozenByUserName: viewerUser.Name },
          [sharedRegionId]: { Verified: true, FrozenByUserName: 'SharedRegionSpoof' },
        };

        const first = collidingDeck.Slides[0];
        const target = first.Regions.find(r => r.RegionID === sharedRegionId)!;
        viewerComp['blockResultsByBlockId'].set(
          SlideBlockOccurrenceKey(first, target, slide1Block), blockResults.get(slide1Block.BlockID)!,
        );

        expect(viewerComp.IsSnapshotVerified(slide1Block, sharedRegionId, slide1Id)).toBe(true);
        expect(viewerComp.IsSnapshotVerified(slide2Block, sharedRegionId, slide2Id)).toBe(false);
        expect(viewerComp.IsSnapshotVerified(slide2CollidingBlock, sharedRegionId, slide2Id)).toBe(false);

        const viewerPkg = viewerComp.OnExportPptx();
        const viewerEntries = localExport.InspectPptxArchiveEntries(viewerPkg.Bytes);
        expect(viewerEntries.get('ppt/slides/slide1.xml') ?? '').toContain('Slide1LegitContent');
        expect(viewerEntries.get('ppt/slides/slide2.xml') ?? '').not.toContain('Slide2TamperedPoison');
      } finally {
        viewerComp.ngOnDestroy();
      }
    } finally {
      DocumentLiveBlockEngine.Instance.SetSigningSecret(prevEngineSecret);
      if (prevEnvMain !== undefined) process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = prevEnvMain;
      if (prevEnvAlt !== undefined) process.env.MJ_FROZEN_SNAPSHOT_SECRET = prevEnvAlt;
    }
  });
});

function makeExportProvider(user: UserInfo, name: string, denied: string[]): IMetadataProvider {
  const entity: Partial<EntityInfo> = {
    Name: name,
    FieldLevelSecurityApplies: denied.length > 0,
    GetDeniedReadFields: () => new Set(denied),
    EffectiveReadFieldSecurityApplies: denied.length > 0,
    GetEffectiveDeniedReadFields: () => new Set(denied),
  };
  const provider: Partial<IMetadataProvider> = {
    CurrentUser: user,
    EntityByName: value => value === name ? entity as EntityInfo : undefined,
  };
  return provider as IMetadataProvider;
}

describe('Round 1B slide export boundaries', () => {
  const service = new SlideDeckExportService();
  const engine = SlideDeckEngine.Instance;
  const host = { HostArtifactID: 'host', VerifiedSnapshotKeys: new Set<string>() };
  const png = (red: number) => EncodeRgbaToPng(1, 1, new Uint8Array([red, 22, 46, 255]));

  function makeDeck() {
    const deck = engine.CreateDefaultDeck();
    deck.Slides = [engine.CreateSlide('TitleAndBody')];
    return deck;
  }

  function frozen(value: string, id = 'shared'): DocumentBlockSpec {
    return {
      Kind: 'SavedQuery', QueryName: 'Cities', BlockID: id, Mode: 'Frozen',
      FrozenSnapshot: {
        FrozenAt: '2026-01-01T00:00:00Z', FrozenByUserID: 'viewer', FrozenByUserName: 'Viewer',
        Columns: [{ Name: 'City', DisplayName: 'City', Type: 'string' }],
        Rows: [{ City: value }], TotalRowCount: 1, SecurityWarningAcknowledged: true,
      },
    };
  }

  function xml(bytes: Uint8Array) {
    return [...service.InspectPptxArchiveEntries(bytes)].filter(([key]) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(key)).map(([, content]) => content);
  }

  it('C02 honors occurrence grants and explicit denials across HTML, PDF and PPTX', () => {
    const deck = makeDeck();
    const slide = deck.Slides[0];
    const region = slide.Regions[0];
    region.MarkdownContent = [frozen('VISIBLE_ROW'), frozen('PRIVATE_INLINE', 'inline')].map(SerializeDocumentBlock).join('\n');
    deck.Slides.push({ ...slide, SlideID: 'second', Regions: [{
      ...region, MarkdownContent: SerializeDocumentBlock(frozen('PRIVATE_COPY')),
    }] });
    const key = `${slide.SlideID}:${region.RegionID}:shared`;
    const options = { VerifiedBlockIds: new Set([key]), DeniedBlockIds: new Set<string>() };
    const outputs = () => [
      service.ExportToStandaloneHtmlPackage(deck, new Map(), null, options).Html,
      service.ExportPrintablePdf(deck, new Map(), false, null, options),
      xml(service.ExportToPptxPackage(deck, new Map(), null, options).Bytes).join(''),
    ];
    for (const content of outputs()) {
      expect(content).toContain('VISIBLE_ROW');
      expect(content).not.toContain('PRIVATE_');
    }
    options.DeniedBlockIds.add(key);
    for (const content of outputs()) expect(content).not.toContain('VISIBLE_ROW');
    expect(service.ExportToStandaloneHtmlPackage(deck, new Map(), null, {
      HostArtifactID: 'host', VerifiedBlockIds: options.VerifiedBlockIds,
    }).Html).not.toContain('VISIBLE_ROW');
  });

  it('C03 cancels async downloads if access is revoked during asset resolution', async () => {
    const deck = makeDeck();
    const check = vi.fn(() => false);
    const options = { BeforeDownload: check };
    const pptx = service.DownloadPptxFileAsync(deck, new Map(), 'revoked', null, options);
    const html = service.DownloadStandaloneHtmlAsync(deck, new Map(), 'revoked', null, options);
    const results = await Promise.allSettled([pptx, html]);
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('C09 counts continuation pages and preserves every locked table row in all exports', () => {
    const deck = makeDeck();
    deck.Slides[0].Locked = true;
    deck.Slides[0].Regions[0].MarkdownContent = [
      '| Entry | USD |', '| --- | --- |', ...Array.from({ length: 100 }, (_, i) => `| Entry-${i + 1} | ${i} |`),
    ].join('\n');
    const original = JSON.stringify(deck);
    const pptx = service.ExportToPptxPackage(deck, new Map());
    const offline = service.ExportToStandaloneHtmlPackage(deck, new Map());
    const pdf = service.ExportPrintablePdf(deck, new Map());
    expect(pptx.SlideCount).toBeGreaterThan(1);
    expect(xml(pptx.Bytes)).toHaveLength(pptx.SlideCount);
    expect(offline.SlideCount).toBe(pptx.SlideCount);
    expect(pdf.match(/class="print-slide-page"/g)).toHaveLength(pptx.SlideCount);
    for (const output of [pdf, offline.Html, xml(pptx.Bytes).join('')]) {
      expect(output).toContain('Entry-100');
      expect(output.match(/Entry-\d+/g)).toHaveLength(100);
    }
    expect(JSON.stringify(deck)).toBe(original);
  });

  it('C13 preserves City13, negative observations and null gaps in signed-domain SVG', () => {
    const deck = makeDeck();
    const region = deck.Slides[0].Regions[0];
    const chart: DocumentBlockSpec = {
      BlockID: 'trend', Mode: 'Live', Kind: 'SavedQuery', QueryName: 'Cities',
      DisplayMode: 'chart', ChartType: 'line',
    };
    region.BlockSpec = chart;
    const result: DocumentBlockExecutionResult = {
      BlockID: chart.BlockID, Mode: chart.Mode, Kind: chart.Kind, Success: true,
      Columns: [
        { Name: 'City', DisplayName: 'City', Type: 'string' },
        { Name: 'Net', DisplayName: 'Net', Type: 'number' },
      ],
      Rows: Array.from({ length: 13 }, (_, i) => ({ City: 'City' + (i + 1), Net: i === 6 ? null : i - 2 })),
      TotalRowCount: 13,
    };
    const pkg = service.ExportToStandaloneHtmlPackage(deck, new Map([[chart.BlockID, result]]));
    expect(pkg.Html).toContain('City13');
    expect(pkg.Html).not.toContain('class="deck-block-raster" src=');
    const svg = new DOMParser().parseFromString(pkg.Html, 'text/html').querySelector('.mj-slide-chart-svg')!;
    expect(svg.textContent).toContain('City1 · -2');
    expect(svg.querySelectorAll('circle')).toHaveLength(12);
    expect(svg.querySelectorAll('line[stroke-width="3"]')).toHaveLength(10);
  });

  it('H10 binds a fresh table and a single whiteboard raster to the same host', () => {
    const deck = makeDeck();
    const slide = deck.Slides[0];
    const jobs: DocumentBlockExecutionResult[] = [
      { Kind: 'SavedQuery', Mode: 'Live', BlockID: 'table', Success: true, TotalRowCount: 1,
        Columns: [{ Name: 'City', DisplayName: 'City', Type: 'string' }], Rows: [{ City: 'HOST_SENTINEL' }] },
      { Kind: 'Artifact', Mode: 'Live', BlockID: 'drawing', Success: true, Columns: [], Rows: [], TotalRowCount: 0 },
    ];
    slide.Regions = jobs.map(({ Kind, Mode, BlockID }) => ({
      Kind: 'mj-block', Label: '', RegionID: BlockID, MarkdownContent: '',
      BlockSpec: { Kind, Mode, BlockID, ArtifactType: Kind === 'Artifact' ? 'Whiteboard' : undefined },
    }));
    const results = new Map(jobs.map(job => [`${slide.SlideID}:${job.BlockID}:${job.BlockID}`, job]));
    const pkg = service.ExportToPptxPackage(deck, results, null, {
      ...host, RasterizedImagesByBlockId: new Map([['drawing', png(125)]]),
    });
    const content = xml(pkg.Bytes).join('');
    expect(content).toContain('HOST_SENTINEL');
    expect(content.match(/<p:pic>/g)).toHaveLength(1);
    expect(service.BuildPrintableDeckHtml(deck, results, false, null, host)).toContain('HOST_SENTINEL');
    expect(host.VerifiedSnapshotKeys.size).toBe(0);
  });

  it('H11 resolves both logo variants and an approved photo and reports missing images', async () => {
    const deck = makeDeck();
    const photo = engine.CreateSlide('FullBleedImage');
    deck.Slides.push(photo);
    deck.Theme.LogoVariants = { ForLightSurface: 'https://cdn.example/1', ForDarkSurface: 'https://cdn.example/2' };
    photo.Regions[0].ImageUrl = 'https://cdn.example/3';
    const fetchAsset = vi.fn(async (input: RequestInfo | URL) =>
      new Response(new Uint8Array(png(Number(String(input).at(-1))))));
    const pkg = await service.ExportToPptxPackageAsync(deck, new Map(), null, { AssetFetchImpl: fetchAsset });
    const entries = service.InspectPptxArchiveEntries(pkg.Bytes);
    expect([...entries.keys()].filter(name => name.startsWith('ppt/media/'))).toHaveLength(3);
    const rels = [1, 2].map(id => entries.get(`ppt/slides/_rels/slide${id}.xml.rels`)!);
    const archive = service.InspectPptxArchiveBinaryEntries(pkg.Bytes);
    const images = rels.map(xml => Array.from(xml.matchAll(/Target="\.\.\/(media\/[^"]+)"/g),
      match => archive.get('ppt/' + match[1])));
    expect(images[0]).toEqual([png(1)]);
    expect(images[1]).toHaveLength(2);
    expect(images[1]).toEqual(expect.arrayContaining([png(2), png(3)]));
    expect(photo.Regions[0].ImageUrl).toBe('https://cdn.example/3');
    const partial = await service.ExportToPptxPackageAsync(deck, new Map(), null, {
      AssetFetchImpl: fetchAsset, ApproveAssetUrl: url => url !== photo.Regions[0].ImageUrl,
    });
    expect(fetchAsset).toHaveBeenCalledTimes(5);
    expect(partial.Warnings?.[0]).toContain('image on slide');
  });

  it('H16 strips unverified structured and serialized snapshots with no viewer', () => {
    const deck = makeDeck();
    const region = deck.Slides[0].Regions[0];
    region.BlockSpec = frozen('Saved Member Row');
    region.MarkdownContent = ['Before', SerializeDocumentBlock(region.BlockSpec),
      SerializeDocumentBlock(frozen('Saved Member Row', 'extra')), 'After'].join('\n');
    for (const pkg of [service.ExportToPptxPackage(deck, new Map()), service.ExportToStandaloneHtmlPackage(deck, new Map())]) {
      expect(JSON.stringify(pkg.FrozenDeck)).not.toContain('Saved Member Row');
      expect(pkg.FrozenDeck.Slides[0].Regions[0].MarkdownContent).toContain('After');
    }
  });

  it('H16 projects verified entity fields in the object and its Markdown mirror', () => {
    const deck = makeDeck();
    const slide = deck.Slides[0];
    const region = slide.Regions[0];
    const block = frozen('Visible');
    block.Kind = 'EntityView';
    block.EntityName = 'Employees';
    block.FrozenSnapshot!.EntityName = block.EntityName;
    block.FrozenSnapshot!.Columns.push({ Name: 'Salary', DisplayName: 'Salary', Type: 'number' });
    block.FrozenSnapshot!.Rows[0].Salary = 821731;
    region.BlockSpec = block;
    region.MarkdownContent = 'Before\n' + SerializeDocumentBlock(block) + '\nAfter';
    const user = new UserInfo(undefined, { ID: 'viewer', Name: 'Viewer', Email: 'test@example.com' });
    const provider = makeExportProvider(user, 'Employees', ['salary']);
    const options = {
      VerifiedBlockIds: new Set([`${slide.SlideID}:${region.RegionID}:${block.BlockID}`]), ContextUser: user, Provider: provider,
    };
    for (const pkg of [service.ExportToPptxPackage(deck, new Map(), user, options),
      service.ExportToStandaloneHtmlPackage(deck, new Map(), user, options)]) {
      const serialized = JSON.stringify(pkg.FrozenDeck);
      expect(serialized).not.toMatch(/821731|Salary/);
      expect(serialized).toContain('Visible');
    }
    for (const incomplete of [{ ...options, Provider: null }, { ...options, ContextUser: null }]) {
      const pkg = service.ExportToPptxPackage(deck, new Map(), null, incomplete);
      expect(JSON.stringify(pkg.FrozenDeck)).not.toMatch(/821731|Salary|Visible/);
    }
  });
});
