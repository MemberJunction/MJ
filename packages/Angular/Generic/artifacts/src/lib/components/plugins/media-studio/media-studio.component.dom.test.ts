import { CreateStarterMediaProjectSpec } from '@memberjunction/artifacts-core';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  BrandKitEngine,
  EvaluateDirectRestrictedRenditionEntitlement,
  EvaluateRestrictedRenditionWideningForAudience,
  ParseRenditionDataPolicy,
  type MJArtifactVersionEntity,
} from '@memberjunction/core-entities';
import {
  CreateAudioMediaProjectSpec,
  CreateImageMediaProjectSpec,
  CreateVideoMediaProjectSpec,
  GenerateOrderKeyBetween,
  type AudioMediaProjectSpec,
  type ImageMediaProjectSpec,
  type MediaBrandKitCandidate,
  type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import { MJGlobal } from '@memberjunction/global';
import { click, query, queryAll, renderComponentFixture, text } from '@memberjunction/ng-test-utils';
import { ArtifactsModule } from '../../../artifacts.module';
import { ArtifactPreviewResolverService } from '../../../services/artifact-preview-resolver.service';
import { BaseArtifactViewerPluginComponent } from '../../base-artifact-viewer.component';
import { MediaProductionArtifactPreviewComponent } from '../../previews/media-production-artifact-preview.component';
import { VideoProductionViewerComponent } from '../video-production/video-production-viewer.component';
import { MarkdownArtifactViewerComponent } from '../markdown-artifact-viewer.component';
import { SlideDeckArtifactViewerComponent } from '../slide-deck-artifact-viewer.component';
import { MediaStudioComponent } from './media-studio.component';
import { MediaStudioViewerComponent } from './media-studio-viewer-plugin.component';
import { MediaPublishModalComponent } from './media-publish-modal.component';
import { ArtifactPagePublishService } from '../../../services/artifact-page-publish.service';
import { MediaStudioPublishService } from './media-studio-publish.service';
import {
  AnalyzeMediaSpecRestrictedData,
  BuildMediaPublishMetadata,
  ComputeContainedImageRect,
  FindPrimaryAudioRendition,
  MEDIA_STUDIO_ARTIFACT_TYPE_IDS,
  ResolveTimelineCommentAnchorAtPlayhead,
} from './media-studio.types';
import { DocumentCollaborationService } from '../../../services/document-collaboration.service';
import { ApplyThreadResolvedState } from '../../../utils/artifact-comment-sync.util';

const TEST_USER = { ID: 'user-media-1', Name: 'Alex Rivera', Email: 'alex@example.org' } as UserInfo;

function createMockVersion(content: string, overrides: Partial<MJArtifactVersionEntity> = {}): MJArtifactVersionEntity {
  return {
    ID: 'ver-media-1',
    ArtifactID: '11111111-1111-4111-8111-111111111111',
    VersionNumber: 1,
    Name: 'Q4 Media Production',
    Content: content,
    Configuration: null,
    ...overrides,
  } as unknown as MJArtifactVersionEntity;
}

function createSampleBrandKits(): MediaBrandKitCandidate[] {
  return [
    {
      BrandKit: { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'Editorial Slate' },
      Status: 'Active',
      Style: {
        Palette: [
          { Name: 'background.primary', Value: '#0F172A' },
          { Name: 'text.primary', Value: '#F8FAFC' },
          { Name: 'accent.primary', Value: '#2563EB' },
        ],
        Typography: [{ Role: 'Heading', FontFamily: 'Inter' }],
      },
    },
    {
      BrandKit: { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'Warm Ivory' },
      Status: 'Active',
      Style: {
        Palette: [
          { Name: 'background.primary', Value: '#FFFFFF' },
          { Name: 'text.primary', Value: '#111827' },
          { Name: 'accent.primary', Value: '#D97706' },
        ],
        Typography: [{ Role: 'Heading', FontFamily: 'Merriweather' }],
      },
    },
  ];
}

function createSampleImageSpec(withBrandKitId?: string): ImageMediaProjectSpec {
  const spec = CreateImageMediaProjectSpec(
    '11111111-1111-4111-8111-111111111111',
    'Q4 Product Launch Hero',
    {
      Objective: 'Hero visual for launch deck and executive memo',
      Audience: 'Enterprise Buyers',
      Subject: 'Architectural glass atrium with subtle metrics overlay',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'png',
      ...(withBrandKitId ? { BrandKitID: withBrandKitId } : {}),
    },
  );
  if (withBrandKitId) {
    spec.BrandKitID = withBrandKitId;
  }
  const k0 = GenerateOrderKeyBetween(null, null);
  spec.SourcesById['src-q4-doc'] = {
    SourceID: 'src-q4-doc',
    OrderKey: k0,
    Kind: 'artifact',
    Label: 'Q4 Launch Memo',
    AssetKind: 'Markdown Document',
    Provenance: 'Supplied',
  };
  spec.DataBindingsById['kpi-arr'] = {
    BindingID: 'kpi-arr',
    Key: 'kpi-arr',
    Label: 'Q4 ARR Query',
    SourceKind: 'Query',
    EntityName: 'MJ: Queries',
    Fields: ['Name', 'SQL'],
    QueryID: '99999999-9999-4999-8999-999999999999',
    SnapshotAsOf: '2026-10-15T12:00:00.000Z',
  };
  spec.Image.IterationsById['iter-1'] = {
    IterationID: 'iter-1',
    OrderKey: k0,
    Prompt: 'Editorial studio hero shot of modern glass atrium in warm twilight',
    EditMode: 'generate',
    CreatedAt: '2026-10-15T10:00:00.000Z',
  };
  spec.Image.VariantsById['var-1'] = {
    VariantID: 'var-1',
    IterationID: 'iter-1',
    FileID: '55555555-5555-4555-8555-555555555551',
    Width: 1920,
    Height: 1080,
    Format: 'png',
    Label: 'Twilight Glass A',
    IsSelected: true,
    IsPublished: false,
    Provenance: { ModelID: 'imagen-4', Cost: 0.04 },
  };
  spec.Image.VariantsById['var-2'] = {
    VariantID: 'var-2',
    IterationID: 'iter-1',
    FileID: '55555555-5555-4555-8555-555555555552',
    Width: 1920,
    Height: 1080,
    Format: 'webp',
    Label: 'Morning Minimal B',
    IsSelected: false,
    IsPublished: false,
    Provenance: { ModelID: 'gpt-image-1', Cost: 0.05 },
  };
  spec.Image.RegionAnnotations['ann-1'] = {
    AnnotationID: 'ann-1',
    VariantID: 'var-1',
    X: 0.25,
    Y: 0.4,
    Label: 'Header alignment',
    Note: '@Designer tighten headline contrast',
    CreatedAt: '2026-10-15T10:05:00.000Z',
  };
  return spec;
}

function createSampleVideoSpec(): VideoMediaProjectSpec {
  const spec = CreateVideoMediaProjectSpec(
    '22222222-2222-4222-8222-222222222222',
    'Q3 Revenue Momentum',
    {
      OneSentence: 'Q3 ARR grew 28% YoY to $14.2M.',
      Audience: 'Executive Leadership',
      Purpose: 'Quarterly board briefing',
      TargetDurationTicks: 15_000,
      Formats: ['16:9', '9:16'],
      Language: 'en-US',
    },
  );
  const k0 = GenerateOrderKeyBetween(null, null);
  const k1 = GenerateOrderKeyBetween(k0, null);
  spec.BrandKitID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  spec.Video.Status = 'Delivered';
  spec.Video.BeatsById['beat-1'] = {
    BeatID: 'beat-1',
    BeatKey: 'beat-1',
    OrderKey: k0,
    Label: 'Hook KPI',
    DurationTicks: 6_000,
    Purpose: 'Establish headline ARR momentum',
    OnScreenText: ['Q3 ARR Momentum', '+28% YoY'],
    SlotModuleID: 'mod-beat-1',
    SlotValues: {
      headline: 'Q3 ARR Momentum',
      kpiValue: 14.2,
      showBadge: true,
      tone: 'executive',
    },
  };
  spec.Video.BeatsById['beat-2'] = {
    BeatID: 'beat-2',
    BeatKey: 'beat-2',
    OrderKey: k1,
    Label: 'Enterprise Drivers',
    DurationTicks: 9_000,
    Purpose: 'Highlight net expansion',
    OnScreenText: ['124% Net Dollar Retention'],
  };
  spec.Video.SlottedModulesById = {
    'mod-beat-1': {
      ModuleID: 'mod-beat-1',
      BeatKey: 'beat-1',
      Name: 'HeroKpiBeat',
      SlotSchema: [
        { Key: 'headline', Label: 'Headline', Type: 'text', Required: true, MaxLength: 60 },
        { Key: 'kpiValue', Label: 'ARR ($M)', Type: 'number', Min: 0, Max: 100 },
        { Key: 'showBadge', Label: 'Show YoY Badge', Type: 'boolean' },
        { Key: 'tone', Label: 'Visual Tone', Type: 'enum', AllowedValues: ['executive', 'bold', 'minimal'] },
      ],
      SlotValues: {
        headline: 'Q3 ARR Momentum',
        kpiValue: 14.2,
        showBadge: true,
        tone: 'executive',
      },
    },
  };
  spec.Video.NarrationLinesById['line-1'] = 'Third quarter ARR expanded twenty-eight percent year over year.';
  spec.Video.LineMetaById['line-1'] = {
    LineID: 'line-1',
    BeatID: 'beat-1',
    OrderKey: k0,
    DurationTicks: 5_000,
  };
  spec.Video.DataSnapshot = {
    AsOf: '2026-10-01T14:30:00.000Z',
    Sources: ['Query: Q3 ARR Summary'],
    Inline: { arr: '$14.2M' },
  };
  spec.Video.OutputManifest = {
    PosterFileID: '66666666-6666-4666-8666-666666666661',
    CaptionsFileID: '66666666-6666-4666-8666-666666666662',
    Videos: {
      '16:9': {
        Format: '16:9',
        FileID: '66666666-6666-4666-8666-666666666663',
        MimeType: 'video/mp4',
        Width: 1920,
        Height: 1080,
        DurationSeconds: 15,
      },
    },
  };
  spec.RenditionsById = {
    'ren-audio-1': {
      RenditionID: '77777777-7777-4777-8777-777777777771',
      RecipeKey: 'audio-mp3-briefing',
      Format: 'mp3',
      FileID: '66666666-6666-4666-8666-666666666664',
      DurationTicks: 15_000,
    },
  };
  return spec;
}

function createSampleAudioSpec(): AudioMediaProjectSpec {
  const spec = CreateAudioMediaProjectSpec(
    '33333333-3333-4333-8333-333333333333',
    'Weekly Executive Audio Briefing',
    {
      Title: 'Weekly Executive Audio Briefing',
      Objective: 'Summarize key pipeline and product milestones',
      Audience: 'Leadership Team',
      FormatStyle: 'briefing',
      Language: 'en-US',
      BrandConstraints: { VoiceTone: 'Crisp & Analytical' },
    },
  );
  const k0 = GenerateOrderKeyBetween(null, null);
  const k1 = GenerateOrderKeyBetween(k0, null);
  spec.BrandKitID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  spec.Audio.SpeakersById['spk-host'] = {
    SpeakerID: 'spk-host',
    Name: 'Morgan',
    Role: 'Host',
    Provider: 'ElevenLabs',
    VoiceID: 'voice-morgan-warm',
  };
  spec.Audio.BeatsById['ch-1'] = {
    BeatID: 'ch-1',
    OrderKey: k0,
    Label: 'Opening Metrics',
    DurationTicks: 12_000,
    Purpose: 'Highlight weekly KPI changes',
  };
  spec.Audio.NarrationLinesById['al-1'] = 'Good morning team. Pipeline velocity rose fourteen percent this week.';
  spec.Audio.LineMetaById['al-1'] = {
    LineID: 'al-1',
    BeatID: 'ch-1',
    OrderKey: k0,
    SpeakerID: 'spk-host',
    DurationTicks: 6_000,
  };
  spec.SourcesById['src-peaks'] = {
    SourceID: 'src-peaks',
    OrderKey: k0,
    Kind: 'file',
    Label: 'waveform peaks.json',
    FileID: '88888888-8888-4888-8888-888888888881',
    Provenance: 'Generated',
  };
  spec.SourcesById['src-vtt'] = {
    SourceID: 'src-vtt',
    OrderKey: k1,
    Kind: 'file',
    Label: 'captions.vtt',
    FileID: '88888888-8888-4888-8888-888888888882',
    Provenance: 'Generated',
  };
  spec.RenditionsById = {
    'ren-aud-main': {
      RenditionID: '88888888-8888-4888-8888-888888888883',
      RecipeKey: 'audio-mp3-briefing',
      Format: 'mp3',
      FileID: '88888888-8888-4888-8888-888888888884',
      DurationTicks: 12_000,
    },
  };
  return spec;
}

function createProviderMock(overrides: Partial<IMetadataProvider> = {}): IMetadataProvider {
  let seq = 0;
  return {
    CurrentUser: TEST_USER,
    EntityByName: vi.fn().mockReturnValue({ ID: 'entity-artifacts-id', Name: 'MJ: Artifacts' }),
    GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
      const id = `${entityName.replace(/\W+/g, '-').toLowerCase()}-${++seq}`;
      const rec: Record<string, unknown> = {
        ID: id,
        NewRecord: vi.fn(),
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
        Delete: vi.fn().mockResolvedValue(true),
      };
      return rec;
    }),
    ...overrides,
  } as unknown as IMetadataProvider;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MediaStudioViewerPlugin & VideoProductionViewerPlugin compatibility', () => {
  it('registers MediaStudioViewerPlugin with SupportsInlineEdit=true and MediaProductionArtifactPreviewComponent', () => {
    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseArtifactViewerPluginComponent,
      'MediaStudioViewerPlugin',
    );
    expect(reg?.SubClass).toBe(MediaStudioViewerComponent);
    expect(MediaStudioViewerComponent.PreviewComponentType).toBe(MediaProductionArtifactPreviewComponent);
    expect(MediaStudioViewerComponent.CanHandlePreview('Media')).toBe(true);
    expect(MediaStudioViewerComponent.CanHandlePreview('Image Production')).toBe(true);
    expect(MediaStudioViewerComponent.CanHandlePreview('Video Production')).toBe(true);
    expect(MediaStudioViewerComponent.CanHandlePreview('Audio Production')).toBe(true);
    expect(MediaStudioViewerComponent.CanHandlePreview('Markdown Document')).toBe(false);

    const fixture = renderComponentFixture(MediaStudioViewerComponent, {
      imports: [ArtifactsModule],
      inputs: {
        artifactVersion: createMockVersion(JSON.stringify(createSampleImageSpec())),
        ArtifactTypeName: 'Image Production',
      },
    });
    expect(fixture.componentInstance.SupportsInlineEdit).toBe(true);
    fixture.destroy();
  });

  it('keeps VideoProductionViewerPlugin registered, delegates unified Video MediaProjectSpec to <mj-media-studio>, and forwards outputs (F-13)', () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseArtifactViewerPluginComponent,
      'VideoProductionViewerPlugin',
    );
    expect(reg?.SubClass).toBe(VideoProductionViewerComponent);

    const spec = createSampleVideoSpec();
    const fixture = renderComponentFixture(VideoProductionViewerComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        readonly: false,
        artifactVersion: createMockVersion(JSON.stringify(spec), {
          ArtifactID: spec.ProjectID,
          Name: spec.Title,
        }),
      },
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.Spec).not.toBeNull();
    expect(fixture.componentInstance.Spec?.Status).toBe('Delivered');
    expect(fixture.componentInstance.BeatStripItems).toHaveLength(2);
    expect(fixture.componentInstance.IsUnifiedMediaSpec).toBe(true);
    expect(fixture.componentInstance.SupportsInlineEdit).toBe(true);
    expect(query(fixture, '[data-testid="mj-media-studio"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="media-studio-video-view"]')).not.toBeNull();

    const committed: string[] = [];
    const navRequests: Array<{ appName?: string; navItemName: string; queryParams?: Record<string, string> }> = [];
    fixture.componentInstance.ContentCommitted.subscribe((c) => committed.push(c));
    fixture.componentInstance.navigationRequest.subscribe((r) => navRequests.push(r));

    click(fixture, '[data-testid="media-studio-open-in-video-studio-btn"]');
    expect(navRequests).toEqual([
      {
        appName: 'Media Studio',
        navItemName: 'Productions',
        queryParams: { production: spec.ProjectID },
      },
    ]);

    click(fixture, '[data-testid="add-beat-copy-line-btn"]');
    fixture.detectChanges();
    expect(committed).toHaveLength(1);
    expect(committed[0]).toContain('New headline or KPI');

    fixture.destroy();
  });
});

describe('MediaStudioComponent — Image Production View', () => {
  it('renders variant gallery, side-by-side compare, Brand Kit picker gate (D4), region-pinned @Agent comments, and Suggesting View diff banner', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [{ ID: '44444444-4444-4444-8444-444444444499' }],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const spec = createSampleImageSpec(); // No pinned BrandKitID -> triggers D4 picker gate!
    const version = createMockVersion(JSON.stringify(spec), {
      Configuration: JSON.stringify({
        suggestions: [
          {
            SuggestionID: 'sug-img-1',
            Domain: 'media',
            TargetKind: 'image-prompt',
            IterationID: 'iter-1',
            OriginalValue: 'Editorial studio hero shot',
            ProposedValue: 'Architectural twilight glass atrium with warm editorial gold highlights',
            AuthorName: 'Creative Director Agent',
            Rationale: 'Stronger brand warmth and focal clarity',
            Status: 'Pending',
          },
        ],
      }),
    });

    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: version,
        ArtifactTypeName: 'Image Production',
        ActiveBrandKitsOverride: createSampleBrandKits(),
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    const committed: string[] = [];
    const generated: Array<{ EditMode: string; Prompt: string; BrandKitID?: string }> = [];
    instance.ContentCommitted.subscribe((s) => committed.push(s));
    instance.GenerationRequested.subscribe((g) => generated.push(g));

    // 1. Multi-variant gallery & side-by-side compare
    expect(query(fixture, '[data-testid="media-studio-image-view"]')).not.toBeNull();
    expect(queryAll(fixture, '[data-testid^="image-variant-card-"]')).toHaveLength(2);
    click(fixture, '[data-testid="image-compare-toggle"]');
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="image-compare-grid"]')).not.toBeNull();
    click(fixture, '[data-testid="image-compare-toggle"]');
    fixture.detectChanges();

    // 2. Suggesting View diff banner -> Accept proposal updates prompt
    expect(query(fixture, '[data-testid="media-studio-suggestions-banner"]')).not.toBeNull();
    click(fixture, '[data-testid="accept-suggestion-sug-img-1"]');
    fixture.detectChanges();
    expect(instance.PendingSuggestions).toHaveLength(0);
    expect(instance.DraftPrompt).toContain('warm editorial gold highlights');
    expect(committed.length).toBeGreaterThan(0);

    // 3. Brand Kit D4 gate when >1 active kits and none pinned -> opens picker modal before generating
    expect(query(fixture, '[data-testid="brand-kit-selection-required-banner"]')).not.toBeNull();
    instance.PromptEditMode = 'restyle';
    instance.DraftPrompt = 'Restyle with high-contrast monochrome glass accents';
    fixture.detectChanges();
    click(fixture, '[data-testid="image-prompt-submit-btn"]');
    fixture.detectChanges();

    expect(instance.ShowBrandKitPickerModal).toBe(true);
    expect(generated).toHaveLength(0); // Held until Brand Kit is chosen
    expect(query(fixture, '[data-testid="media-brand-kit-picker-modal"]')).not.toBeNull();

    click(fixture, '[data-testid="brand-kit-option-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]');
    fixture.detectChanges();
    click(fixture, '[data-testid="brand-kit-picker-confirm"]');
    fixture.detectChanges();

    expect(instance.ShowBrandKitPickerModal).toBe(false);
    expect(instance.Spec?.BrandKitID).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(generated).toHaveLength(1);
    expect(generated[0].EditMode).toBe('restyle');
    expect(generated[0].BrandKitID).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(queryAll(fixture, 'li[data-testid^="image-iteration-"]')).toHaveLength(2);

    // 4. Interactive normalized [0..1] ImageRegion pin + @Agent comment
    click(fixture, '[data-testid="image-pin-comment-toggle"]');
    fixture.detectChanges();
    const heroCanvas = query(fixture, '[data-testid="image-hero-canvas"]')!;
    vi.spyOn(heroCanvas, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 200,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    heroCanvas.dispatchEvent(new MouseEvent('click', { clientX: 100, clientY: 50, bubbles: true }));
    fixture.detectChanges();
    expect(instance.PendingRegionPin).toEqual({ X: 0.25, Y: 0.25 });

    instance.DraftCommentLabel = 'Atrium glass';
    instance.DraftCommentBody = '@VisualAgent brighten glass reflection';
    await instance.SubmitAnchoredComment();
    fixture.detectChanges();

    expect(instance.ActiveVariantAnnotations).toHaveLength(2);
    expect(instance.CommentThreads[0].AgentMentions).toEqual(['VisualAgent']);
    expect(instance.CommentThreads[0].Anchor).toMatchObject({
      AnchorType: 'ImageRegion',
      VariantID: 'var-1',
      X: 0.25,
      Y: 0.25,
    });

    fixture.destroy();
  });
});

describe('MediaStudioComponent — Video & Audio Production Views + Source Picker', () => {
  it('supports Video beat strip, zero-LLM typed slot editing with validation, TimelineRange @Agent comments, Pull Source, Publish Cut modal, and Open in Video Studio callback', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [{ ID: '44444444-4444-4444-8444-444444444499' }],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const spec = createSampleVideoSpec();
    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(spec), {
          ArtifactID: spec.ProjectID,
          Name: spec.Title,
        }),
        ArtifactTypeName: 'Video Production',
        ActiveBrandKitsOverride: createSampleBrandKits(),
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    const committed: string[] = [];
    const openStudioEvents: Array<{ ArtifactID: string; MediaKind: string }> = [];
    instance.ContentCommitted.subscribe((c) => committed.push(c));
    instance.OpenInVideoStudio.subscribe((e) => openStudioEvents.push(e));

    expect(query(fixture, '[data-testid="media-studio-video-view"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="media-studio-beat-strip"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="typed-slot-fields"]')).not.toBeNull();

    // Deterministic zero-LLM slot edit succeeds and emits ContentCommitted
    const headlineSlot = instance.SelectedBeatSlotModule!.SlotSchema[0];
    instance.UpdateBeatSlotValue(headlineSlot, 'Q3 ARR Surged +28%');
    fixture.detectChanges();
    expect(instance.SlotValidationErrors).toEqual([]);
    expect(committed).toHaveLength(1);
    expect(committed[0]).toContain('Q3 ARR Surged +28%');

    // Out-of-range slot value is blocked by ValidateSlottedBeatModule
    const kpiSlot = instance.SelectedBeatSlotModule!.SlotSchema[1];
    instance.UpdateBeatSlotValue(kpiSlot, 250);
    fixture.detectChanges();
    expect(instance.SlotValidationErrors.length).toBeGreaterThan(0);
    expect(query(fixture, '[data-testid="slot-validation-error"]')).not.toBeNull();
    expect(committed).toHaveLength(1); // Did NOT emit invalid spec

    // Timecode-anchored TimelineRange @Agent comment
    instance.CurrentPlayheadMs = 2_000;
    instance.DraftCommentBody = '@Editor trim pause on opening hook';
    await instance.SubmitAnchoredComment();
    fixture.detectChanges();
    expect(instance.CommentThreads).toHaveLength(1);
    expect(instance.CommentThreads[0].Anchor).toMatchObject({
      AnchorType: 'TimelineRange',
      BeatID: 'beat-1',
      StartOffsetTicks: 2_000,
      EndOffsetTicks: 5_000,
    });
    expect(instance.CommentThreads[0].AgentMentions).toEqual(['Editor']);

    // Pull Source from Docs/Slides into scene resolves latest ArtifactVersionID (F-10)
    await instance.OnSourceSelected({
      Spec: {
        SourceKind: 'artifact',
        TargetId: '44444444-4444-4444-8444-444444444444',
        VersionId: null,
        DisplayMode: 'live',
        RefreshPolicy: 'on_open',
      },
      Label: 'Board Slide Deck',
      Subtitle: 'Presentation',
      ArtifactTypeName: 'Presentation',
    });
    fixture.detectChanges();
    const pulledDeck = instance.ActiveSources.find((s) => s.Label === 'Board Slide Deck');
    expect(pulledDeck).toBeDefined();
    expect(pulledDeck?.ArtifactVersionID).toBe('44444444-4444-4444-8444-444444444499');
    expect(pulledDeck?.ArtifactVersionID).not.toBe('44444444-4444-4444-8444-444444444444');

    // 1-click Publish modal shows governance metadata and toggles Video/Audio Cut
    click(fixture, '[data-testid="media-studio-publish-btn"]');
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="media-publish-modal"]')).not.toBeNull();
    expect(text(fixture, '[data-testid="publish-audience"]')).toContain('Executive Leadership');
    expect(text(fixture, '[data-testid="publish-sources"]')).toContain('Query: Q3 ARR Summary');
    expect(query(fixture, '[data-testid="publish-restricted-data-disclosure"]')).not.toBeNull();
    click(fixture, '[data-testid="publish-target-audio"]');
    fixture.detectChanges();
    expect(instance.PublishMetadata?.TargetKind).toBe('Audio');

    // Open in Video Studio host callback
    click(fixture, '[data-testid="media-studio-open-in-video-studio-btn"]');
    expect(openStudioEvents).toEqual([
      expect.objectContaining({ ArtifactID: spec.ProjectID, MediaKind: 'video' }),
    ]);

    fixture.destroy();
  });

  it('renders Audio Production View with waveform player, chapters, Brand Kit voice badge, and speaker/script editing', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [{ ID: '44444444-4444-4444-8444-444444444499' }],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const spec = createSampleAudioSpec();
    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(spec), {
          ArtifactID: spec.ProjectID,
          Name: spec.Title,
        }),
        ArtifactTypeName: 'Audio Production',
        ActiveBrandKitsOverride: createSampleBrandKits(),
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(query(fixture, '[data-testid="media-studio-audio-view"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="audio-chapters-strip"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="audio-script-editor"]')).not.toBeNull();
    expect(text(fixture, '[data-testid="media-studio-voice-badge"]')).toContain('Crisp & Analytical');
    expect(instance.SidecarFileIds.PeaksFileID).toBe('88888888-8888-4888-8888-888888888881');
    expect(instance.SidecarFileIds.CaptionsFileID).toBe('88888888-8888-4888-8888-888888888882');

    // Add a speaker and narration line
    instance.NewSpeakerName = 'Jordan';
    instance.NewSpeakerVoiceID = 'voice-jordan-clear';
    instance.AddAudioSpeaker();
    instance.NewLineText = 'Next up, enterprise renewals hit ninety-eight percent.';
    instance.AddAudioNarrationLine('ch-1');
    fixture.detectChanges();

    expect(instance.AudioSpeakers).toHaveLength(2);
    expect(instance.GetAudioLinesForBeat('ch-1')).toHaveLength(2);

    fixture.destroy();
  });
});

describe('MediaStudioPublishService — 1-click Governed Publish & Versioning', () => {
  it('creates child Image artifact (ContentMode=File), Published MJ: Artifact Renditions row, and MJ: Record Links entry, then increments VersionNumber on republish', async () => {
    const savedRecords: Array<{ Entity: string; Fields: Record<string, unknown> }> = [];
    let nextLinkExists = false;

    const provider = createProviderMock({
      GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
        const rec: Record<string, unknown> = {
          ID: `${entityName.replace(/\W+/g, '-').toLowerCase()}-${savedRecords.length + 1}`,
          NewRecord: vi.fn(),
          Load: vi.fn().mockResolvedValue(false),
          Save: vi.fn().mockImplementation(async () => {
            savedRecords.push({ Entity: entityName, Fields: { ...rec } });
            return true;
          }),
        };
        return rec;
      }),
    });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Record Links' && nextLinkExists) {
          return {
            Success: true,
            Results: [
              {
                ID: 'link-existing-1',
                TargetRecordID: 'child-img-artifact-1',
                Metadata: JSON.stringify({ MediaKind: 'Image', RecipeKey: 'image-16x9-png' }),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions' && nextLinkExists) {
          return { Success: true, Results: [{ ID: 'ver-prev', VersionNumber: 1 }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const svc = new MediaStudioPublishService();
    const spec = createSampleImageSpec('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const metadata = BuildMediaPublishMetadata(spec, { SelectedVariantID: 'var-1' });

    // First publish -> creates new child artifact (v1) + rendition + link
    const first = await svc.PublishMediaCut({
      Provider: provider,
      CurrentUser: TEST_USER,
      SourceArtifactID: spec.ProjectID,
      SourceArtifactVersionID: 'ver-src-1',
      Title: 'Q4 Hero Approved',
      Metadata: metadata,
    });
    expect(first.Success).toBe(true);
    expect(first.ChildVersionNumber).toBe(1);

    const childArt = savedRecords.find((r) => r.Entity === 'MJ: Artifacts')!;
    expect(childArt.Fields['TypeID']).toBe(MEDIA_STUDIO_ARTIFACT_TYPE_IDS.Image);
    const childVer = savedRecords.find((r) => r.Entity === 'MJ: Artifact Versions')!;
    expect(childVer.Fields['ContentMode']).toBe('File');
    expect(childVer.Fields['FileID']).toBe('55555555-5555-4555-8555-555555555551');
    const rendition = savedRecords.find((r) => r.Entity === 'MJ: Artifact Renditions')!;
    expect(rendition.Fields['Status']).toBe('Published');
    expect(rendition.Fields['ContainsRestrictedData']).toBe(true);
    // F-2: DataPolicyJSON MUST round-trip cleanly through ParseRenditionDataPolicy
    const parsedPolicy = ParseRenditionDataPolicy(rendition.Fields['DataPolicyJSON'] as string);
    expect(parsedPolicy).not.toBeNull();
    expect(parsedPolicy?.RestrictedFields).toEqual([
      { EntityName: 'MJ: Queries', Fields: ['Name', 'SQL'] },
    ]);
    // Governance provenance lives in EvidenceJSON
    const parsedEvidence = JSON.parse(rendition.Fields['EvidenceJSON'] as string) as Record<string, unknown>;
    expect(parsedEvidence['Audience']).toBe('Enterprise Buyers');
    expect(parsedEvidence['AsOfDate']).toBe('2026-10-15T12:00:00.000Z');
    const link = savedRecords.find((r) => r.Entity === 'MJ: Record Links')!;
    expect(link.Fields['LinkType']).toBe('PublishedOutput');

    // Second publish -> finds existing link and bumps VersionNumber to 2 without creating duplicate artifact
    nextLinkExists = true;
    savedRecords.length = 0;
    const second = await svc.PublishMediaCut({
      Provider: provider,
      CurrentUser: TEST_USER,
      SourceArtifactID: spec.ProjectID,
      SourceArtifactVersionID: 'ver-src-2',
      Title: 'Q4 Hero Approved',
      Metadata: metadata,
    });
    expect(second.Success).toBe(true);
    expect(second.ChildArtifactID).toBe('child-img-artifact-1');
    expect(second.ChildVersionNumber).toBe(2);
    expect(savedRecords.filter((r) => r.Entity === 'MJ: Artifacts')).toHaveLength(0);
    expect(savedRecords.filter((r) => r.Entity === 'MJ: Record Links')).toHaveLength(0);
  });
});

describe('MediaProductionArtifactPreviewComponent & Docs/Slides inline Media embeds', () => {
  it('renders Image preview card cleanly', () => {
    const imgFixture = renderComponentFixture(MediaProductionArtifactPreviewComponent, {
      imports: [ArtifactsModule],
      inputs: {
        artifactVersion: createMockVersion(JSON.stringify(createSampleImageSpec())),
      },
    });
    expect(query(imgFixture, '[data-testid="media-preview-image"]')).not.toBeNull();
    expect(text(imgFixture, '[data-testid="media-preview-variant-count"]')).toContain('2 variants');
    imgFixture.destroy();
  });

  it('renders Video preview card cleanly', () => {
    const vidFixture = renderComponentFixture(MediaProductionArtifactPreviewComponent, {
      imports: [ArtifactsModule],
      inputs: {
        artifactVersion: createMockVersion(JSON.stringify(createSampleVideoSpec())),
      },
    });
    expect(query(vidFixture, '[data-testid="media-preview-video"]')).not.toBeNull();
    expect(text(vidFixture, '[data-testid="media-preview-kind-chip"]')).toContain('Video');
    vidFixture.destroy();
  });

  it('renders Audio preview card cleanly with waveform bars', () => {
    const audFixture = renderComponentFixture(MediaProductionArtifactPreviewComponent, {
      imports: [ArtifactsModule],
      inputs: {
        artifactVersion: createMockVersion(JSON.stringify(createSampleAudioSpec())),
      },
    });
    expect(query(audFixture, '[data-testid="media-preview-audio"]')).not.toBeNull();
    expect(text(audFixture, '[data-testid="media-preview-kind-chip"]')).toContain('Audio');
    expect(queryAll(audFixture, '.mp-preview__wave-bar').length).toBeGreaterThan(8);
    audFixture.destroy();
  });

  it('wires playable inline Media embeds in MJ Docs (MarkdownArtifactViewerComponent) and MJ Slides (SlideDeckArtifactViewerComponent)', () => {
    const docProto = MarkdownArtifactViewerComponent.prototype;
    const videoBlock = {
      BlockID: 'blk-vid-1',
      Kind: 'Artifact' as const,
      Mode: 'Live' as const,
      ArtifactID: '22222222-2222-4222-8222-222222222222',
      ArtifactType: 'Video Production',
      Title: 'Q3 Revenue Video',
    };
    const audioBlock = {
      BlockID: 'blk-aud-1',
      Kind: 'Artifact' as const,
      Mode: 'Live' as const,
      ArtifactID: '33333333-3333-4333-8333-333333333333',
      ArtifactType: 'Audio Production',
      Title: 'Executive Audio Brief',
    };
    const imageBlock = {
      BlockID: 'blk-img-1',
      Kind: 'Artifact' as const,
      Mode: 'Live' as const,
      ArtifactID: '11111111-1111-4111-8111-111111111111',
      ArtifactType: 'Image Production',
      Title: 'Launch Hero Visual',
    };

    const docStub = Object.create(docProto) as MarkdownArtifactViewerComponent;
    expect(docStub.IsMediaEmbeddedArtifact(videoBlock)).toBe(true);
    expect(docStub.GetEmbeddedArtifactIcon(videoBlock)).toBe('fa-clapperboard');
    expect(docStub.GetEmbeddedArtifactViewportHeight(videoBlock)).toBe(480);
    expect(docStub.IsMediaEmbeddedArtifact(audioBlock)).toBe(true);
    expect(docStub.GetEmbeddedArtifactIcon(audioBlock)).toBe('fa-microphone-lines');
    expect(docStub.GetEmbeddedArtifactViewportHeight(audioBlock)).toBe(340);
    expect(docStub.IsMediaEmbeddedArtifact(imageBlock)).toBe(true);
    expect(docStub.GetEmbeddedArtifactIcon(imageBlock)).toBe('fa-wand-magic-sparkles');

    const slideStub = Object.create(SlideDeckArtifactViewerComponent.prototype) as SlideDeckArtifactViewerComponent;
    expect(slideStub.IsInlineOleArtifactBlock(videoBlock)).toBe(true);
    expect(slideStub.IsMediaEmbeddedArtifact(videoBlock)).toBe(true);
    expect(slideStub.GetEmbeddedArtifactTypeName(videoBlock)).toBe('Video Production');
    expect(slideStub.GetSlideArtifactBlockIcon(videoBlock)).toBe('fa-clapperboard');
    expect(slideStub.GetSlideArtifactBlockIcon(audioBlock)).toBe('fa-microphone-lines');
    expect(slideStub.GetSlideArtifactBlockIcon(imageBlock)).toBe('fa-wand-magic-sparkles');
  });

  it('resolves MediaProductionArtifactPreviewComponent via ArtifactPreviewResolverService for Media, Image Production, Video Production, and Audio Production', () => {
    const resolver = new ArtifactPreviewResolverService();
    expect(resolver.ResolvePreviewComponent('Media', 'application/vnd.mj.media+json')).toBe(
      MediaProductionArtifactPreviewComponent,
    );
    expect(resolver.ResolvePreviewComponent('Image Production', 'application/vnd.mj.image-production+json')).toBe(
      MediaProductionArtifactPreviewComponent,
    );
    expect(resolver.ResolvePreviewComponent('Audio Production', 'application/vnd.mj.audio-production+json')).toBe(
      MediaProductionArtifactPreviewComponent,
    );
    expect(resolver.ResolvePreviewComponent('Video Production', 'application/vnd.mj.video-production+json')).toBe(
      MediaProductionArtifactPreviewComponent,
    );
  });

  it('applies ImageRegion NavigationAnchor input to focus target variant and pending coordinates', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [{ ID: '44444444-4444-4444-8444-444444444499' }],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const imgFixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(createSampleImageSpec())),
        ArtifactTypeName: 'Image Production',
        NavigationAnchor: {
          AnchorType: 'ImageRegion',
          VariantID: 'var-2',
          RegionX: 0.62,
          RegionY: 0.38,
        },
      },
    });
    await imgFixture.whenStable();
    imgFixture.detectChanges();
    expect(imgFixture.componentInstance.SelectedVariantID).toBe('var-2');
    expect(imgFixture.componentInstance.PendingRegionPin).toEqual({ X: 0.62, Y: 0.38 });
    imgFixture.destroy();
  });

  it('applies TimelineRange NavigationAnchor input to focus target beat and playhead', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [{ ID: '44444444-4444-4444-8444-444444444499' }],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const vidFixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(createSampleVideoSpec())),
        ArtifactTypeName: 'Video Production',
        NavigationAnchor: {
          AnchorType: 'TimelineRange',
          BeatID: 'beat-2',
          StartOffsetTicks: 1_500,
          EndOffsetTicks: 4_500,
        },
      },
    });
    await vidFixture.whenStable();
    vidFixture.detectChanges();
    expect(vidFixture.componentInstance.SelectedBeatID).toBe('beat-2');
    expect(vidFixture.componentInstance.CurrentPlayheadMs).toBe(7_500);
    vidFixture.destroy();
  });
});

describe('Cycle 3 Regression Suite — Findings F-1 through F-14', () => {
  it('F-1: debounces draft text edits until blur and does not rehydrate from self-originated ArtifactVersion swaps', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const spec = createSampleVideoSpec();
    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(spec), {
          ID: 'ver-rev-1',
          ArtifactID: spec.ProjectID,
          VersionNumber: 1,
        }),
        ArtifactTypeName: 'Video Production',
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    const committed: string[] = [];
    instance.ContentCommitted.subscribe((c) => committed.push(c));

    // Typing keystrokes in draft mode does NOT emit per keystroke
    const headlineSlot = instance.SelectedBeatSlotModule!.SlotSchema[0];
    instance.OnSlotDraftChange(headlineSlot, 'Q3 ARR A');
    instance.OnSlotDraftChange(headlineSlot, 'Q3 ARR AB');
    expect(committed).toHaveLength(0);

    // Blur flushes once with latest draft
    instance.FlushPendingSpecCommit();
    expect(committed).toHaveLength(1);
    expect(committed[0]).toContain('Q3 ARR AB');

    // User keeps typing edit 2 before save 1 resolves
    instance.OnSlotDraftChange(headlineSlot, 'Q3 ARR ABC-unsaved');

    // Host swaps ArtifactVersion to the saved version of edit 1 (self-originated)
    const savedNextVersion = createMockVersion(committed[0], {
      ID: 'ver-rev-2',
      ArtifactID: spec.ProjectID,
      VersionNumber: 2,
    });
    fixture.componentRef.setInput('ArtifactVersion', savedNextVersion);
    fixture.detectChanges();

    // Must preserve the newer unsaved draft instead of reloading older content mid-typing!
    expect(instance.ArtifactVersion?.ID).toBe('ver-rev-2');
    expect(instance.SelectedBeat?.SlotValues?.['headline']).toBe('Q3 ARR ABC-unsaved');
    fixture.destroy();
  });

  it('F-2 & F-3: preserves existing ContainsRestrictedData=true and DataPolicyJSON, treats query/view/artifact sources as restricted, and loads persisted flag in Publish modal', async () => {
    const existingPolicyJson = JSON.stringify({
      EntitledRoleNames: ['Finance Analysts'],
      PublisherPolicy: { AllowWidening: true, AllowedRoleNames: ['Executive Publishers'] },
    });
    const savedRenditions: Array<Record<string, unknown>> = [];

    const provider = createProviderMock({
      GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Artifact Renditions') {
          const ren: Record<string, unknown> = {
            ID: 'ren-flagged-1',
            ContainsRestrictedData: true,
            DataPolicyJSON: existingPolicyJson,
            EvidenceJSON: JSON.stringify({ RenderEngine: 'HyperFrames' }),
            Status: 'Ready',
            NewRecord: vi.fn(),
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockImplementation(async () => {
              savedRenditions.push({ ...ren });
              return true;
            }),
            Delete: vi.fn().mockResolvedValue(true),
          };
          return ren;
        }
        const rec: Record<string, unknown> = {
          ID: `${entityName.replace(/\W+/g, '-').toLowerCase()}-1`,
          NewRecord: vi.fn(),
          Load: vi.fn().mockResolvedValue(false),
          Save: vi.fn().mockResolvedValue(true),
          Delete: vi.fn().mockResolvedValue(true),
        };
        return rec;
      }),
    });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Renditions') {
          return {
            Success: true,
            Results: [
              {
                ID: 'ren-flagged-1',
                ContainsRestrictedData: true,
                DataPolicyJSON: existingPolicyJson,
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    // 1. Spec with ONLY a query source in SourcesById (no DataBindingsById) -> ContainsRestrictedData MUST be true
    const queryOnlySpec = CreateImageMediaProjectSpec('proj-q-1', 'Query Visual', {
      Objective: 'Test',
      Audience: 'Exec',
      Subject: 'Chart',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'png',
    });
    queryOnlySpec.SourcesById['src-q'] = {
      SourceID: 'src-q',
      Kind: 'query',
      Label: 'Confidential Payroll Query',
    };
    expect(BuildMediaPublishMetadata(queryOnlySpec).ContainsRestrictedData).toBe(true);

    // 2. Spec with ZERO bindings/sources publishing over a previously flagged rendition -> NEVER downgrades flag and preserves DataPolicyJSON
    const cleanSpec = CreateImageMediaProjectSpec('proj-clean-1', 'Clean Spec', {
      Objective: 'Hero',
      Audience: 'Board',
      Subject: 'Atrium',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'png',
    });
    cleanSpec.Image.VariantsById['var-1'] = {
      VariantID: 'var-1',
      IterationID: 'iter-1',
      RenditionID: 'ren-flagged-1',
      FileID: '55555555-5555-4555-8555-555555555599',
      Width: 1920,
      Height: 1080,
      Format: 'png',
      IsSelected: true,
      IsPublished: false,
    };

    const metaWithoutDbFlag = BuildMediaPublishMetadata(cleanSpec, { SelectedVariantID: 'var-1' });
    expect(metaWithoutDbFlag.ContainsRestrictedData).toBe(false);

    const svc = new MediaStudioPublishService();
    const res = await svc.PublishMediaCut({
      Provider: provider,
      CurrentUser: TEST_USER,
      SourceArtifactID: cleanSpec.ProjectID,
      SourceArtifactVersionID: 'ver-clean-1',
      Title: 'Published Hero',
      Metadata: metaWithoutDbFlag,
    });
    expect(res.Success).toBe(true);
    expect(savedRenditions).toHaveLength(1);
    expect(savedRenditions[0]['ContainsRestrictedData']).toBe(true);
    const roundTripped = ParseRenditionDataPolicy(savedRenditions[0]['DataPolicyJSON'] as string);
    expect(roundTripped).toEqual({
      EntitledRoleNames: ['Finance Analysts'],
      PublisherPolicy: { AllowWidening: true, AllowedRoleNames: ['Executive Publishers'] },
    });
    const evidence = JSON.parse(savedRenditions[0]['EvidenceJSON'] as string) as Record<string, unknown>;
    expect(evidence['RenderEngine']).toBe('HyperFrames');
    expect(evidence['Audience']).toBe('Board');
    expect(evidence['ContainsRestrictedData']).toBe(true);

    // 3. Publish modal loads persisted flag from DB and shows restricted-data disclosure
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: provider,
        ArtifactVersion: createMockVersion(JSON.stringify(cleanSpec), {
          ID: 'ver-clean-1',
          ArtifactID: cleanSpec.ProjectID,
        }),
        ArtifactTypeName: 'Image Production',
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    click(fixture, '[data-testid="media-studio-publish-btn"]');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.PublishMetadata?.ContainsRestrictedData).toBe(true);
    expect(query(fixture, '[data-testid="publish-restricted-data-disclosure"]')).not.toBeNull();
    fixture.destroy();
  });

  it('F-4 & F-12: persists TimelineRange comments & resolution to MJ: Conversations, anchors to beat at playhead (clamped), sends persisted ConversationID to @Agent, and surfaces failures', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const savedConvs: Array<Record<string, unknown>> = [];
    const savedDetails: Array<Record<string, unknown>> = [];
    let resolveSaveShouldFail = false;
    const createdConvRecord: Record<string, unknown> = {
      ID: 'conv-real-timeline-1',
      IsResolved: false,
      AnchorMetadata: null,
      NewRecord: vi.fn(),
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockImplementation(async () => {
        if (resolveSaveShouldFail) {
          createdConvRecord['LatestResult'] = { CompleteMessage: 'DB write rejected' };
          return false;
        }
        savedConvs.push({ ...createdConvRecord });
        return true;
      }),
      Delete: vi.fn().mockResolvedValue(true),
    };

    const provider = createProviderMock({
      GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Conversations') {
          return createdConvRecord;
        }
        if (entityName === 'MJ: Conversation Details') {
          const detail: Record<string, unknown> = {
            ID: 'detail-real-1',
            NewRecord: vi.fn(),
            Save: vi.fn().mockImplementation(async () => {
              savedDetails.push({ ...detail });
              return true;
            }),
          };
          return detail;
        }
        return { NewRecord: vi.fn(), Save: vi.fn().mockResolvedValue(true) };
      }),
    });

    const invokeSpy = vi.fn().mockResolvedValue({
      HandledByServer: true,
      Success: false,
      Status: 'Error',
      ErrorMessage: 'Agent Editor is offline',
    });

    const spec = createSampleVideoSpec(); // beat-1: 0-6s (6000 ticks), beat-2: 6-15s (9000 ticks)
    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      providers: [
        {
          provide: DocumentCollaborationService,
          useValue: { InvokeAgentInCommentThread: invokeSpy },
        },
      ],
      inputs: {
        Provider: provider,
        ArtifactVersion: createMockVersion(JSON.stringify(spec), {
          ID: 'ver-vid-1',
          ArtifactID: spec.ProjectID,
        }),
        ArtifactTypeName: 'Video Production',
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    // F-12: SelectedBeatID is beat-1 (0-6s), but playhead is at 0:10 (inside beat-2: 6-15s!)
    instance.SelectedBeatID = 'beat-1';
    instance.CurrentPlayheadMs = 10_000;
    instance.DraftCommentBody = '@Editor tighten transition here';
    await instance.SubmitAnchoredComment();
    fixture.detectChanges();

    // Must anchor to beat-2 (offset 4000..7000), NOT beat-1 (offset 10000)!
    expect(instance.CommentThreads).toHaveLength(1);
    expect(instance.CommentThreads[0].ConversationID).toBe('conv-real-timeline-1');
    expect(instance.CommentThreads[0].Anchor).toMatchObject({
      AnchorType: 'TimelineRange',
      BeatID: 'beat-2',
      StartOffsetTicks: 4_000,
      EndOffsetTicks: 7_000,
    });

    // F-4: Persisted MJ: Conversations + MJ: Conversation Details
    expect(savedConvs).toHaveLength(1);
    expect(savedConvs[0]['AnchorType']).toBe('TimelineRange');
    expect(savedConvs[0]['AnchorKey']).toBe('beat-2:4000-7000');
    expect(savedConvs[0]['LinkedEntityID']).toBe('entity-artifacts-id');
    expect(savedConvs[0]['LinkedRecordID']).toBe(spec.ProjectID);
    expect(savedDetails).toHaveLength(1);
    expect(savedDetails[0]['ConversationID']).toBe('conv-real-timeline-1');
    expect(savedDetails[0]['Role']).toBe('User');

    // F-4: @Agent mention sends persisted ConversationID (NOT ArtifactID) and displays failure!
    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(invokeSpy.mock.calls[0][0].ConversationID).toBe('conv-real-timeline-1');
    expect(invokeSpy.mock.calls[0][0].ConversationID).not.toBe(spec.ProjectID);
    expect(instance.CommentError).toContain('Agent Editor is offline');
    expect(query(fixture, '[data-testid="media-comment-agent-error"]')?.textContent).toContain(
      'Agent Editor is offline',
    );

    // F-4: ToggleResolveComment persists IsResolved=true, and reverts + shows error on failure
    await instance.ToggleResolveComment(instance.CommentThreads[0]);
    expect(instance.CommentThreads[0].Resolved).toBe(true);
    expect(createdConvRecord['IsResolved']).toBe(true);

    resolveSaveShouldFail = true;
    await instance.ToggleResolveComment(instance.CommentThreads[0]);
    expect(instance.CommentThreads[0].Resolved).toBe(true); // Reverted!
    expect(instance.CommentError).toContain('DB write rejected');

    // F-12: Clamping near end of beat-2 (playhead at 14s of 6-15s -> 8000..9000, never past 9000)
    const clamped = ResolveTimelineCommentAnchorAtPlayhead(
      instance.MasterTimeline,
      14_000,
      3_000,
      'beat-1',
    );
    expect(clamped).toEqual({
      BeatID: 'beat-2',
      StartOffsetTicks: 8_000,
      EndOffsetTicks: 9_000,
    });

    fixture.destroy();
  });

  it('F-5 & F-6: never publishes MP4 as audio/mpeg, targets exact video format rendition without cross-format fallback, and blocks unrendered formats', () => {
    const spec = createSampleVideoSpec();
    // Replace RenditionsById with 16:9 and 9:16 MP4 renditions ONLY (no audio rendition!)
    spec.RenditionsById = {
      'REN-169': {
        RenditionID: 'REN-169',
        RecipeKey: 'video-16x9-final',
        Format: 'mp4',
        FileID: 'FILE-169',
        Width: 1920,
        Height: 1080,
      },
      'REN-916': {
        RenditionID: 'REN-916',
        RecipeKey: 'video-9x16-final',
        Format: 'mp4',
        FileID: 'FILE-916',
        Width: 1080,
        Height: 1920,
      },
    };
    spec.Video.OutputManifest = {
      Videos: {
        '16:9': {
          Format: '16:9',
          FileID: 'FILE-169',
          MimeType: 'video/mp4',
          Width: 1920,
          Height: 1080,
          DurationSeconds: 15,
        },
        '9:16': {
          Format: '9:16',
          FileID: 'FILE-916',
          MimeType: 'video/mp4',
          Width: 1080,
          Height: 1920,
          DurationSeconds: 15,
        },
      },
    };

    // F-5: Audio Cut on MP4-only spec returns null rendition & disables publish with clear message
    expect(FindPrimaryAudioRendition(spec)).toBeNull();
    const audioMeta = BuildMediaPublishMetadata(spec, { TargetKind: 'Audio' });
    expect(audioMeta.SourceFileID).toBeNull();
    expect(audioMeta.RenditionID).toBeNull();
    expect(audioMeta.UnavailableReason).toContain('No audio rendition');

    const modalFixture = renderComponentFixture(MediaPublishModalComponent, {
      inputs: { Visible: true, Metadata: audioMeta },
    });
    expect(modalFixture.componentInstance.CanConfirm).toBe(false);
    expect(text(modalFixture, '[data-testid="publish-missing-file-warning"]')).toContain(
      'No audio rendition',
    );
    modalFixture.destroy();

    // F-6: Requesting 9:16 targets REN-916 / video-9x16-final (NOT REN-169 / video-16x9-final!)
    const meta916 = BuildMediaPublishMetadata(spec, { SelectedVideoFormat: '9:16' });
    expect(meta916.SourceFileID).toBe('FILE-916');
    expect(meta916.RenditionID).toBe('REN-916');
    expect(meta916.RecipeKey).toBe('video-9x16-final');

    // F-6: Requesting unrendered 1:1 returns SourceFileID=null and blocks publish (no fallback to 16:9!)
    const meta11 = BuildMediaPublishMetadata(spec, { SelectedVideoFormat: '1:1' });
    expect(meta11.SourceFileID).toBeNull();
    expect(meta11.RenditionID).toBeNull();
    expect(meta11.UnavailableReason).toContain('1:1');
  });

  it('F-7: shows explicit unavailable state and does not record or announce a queued iteration when no host listens to GenerationRequested', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const spec = createSampleImageSpec('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const fixture = renderComponentFixture(MediaStudioViewerComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        readonly: false,
        artifactVersion: createMockVersion(JSON.stringify(spec), {
          ArtifactID: spec.ProjectID,
        }),
        ArtifactTypeName: 'Image Production',
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    // No subscriber on GenerationRequested -> unavailable banner shown, button disabled
    expect(query(fixture, '[data-testid="image-generation-unavailable-notice"]')).not.toBeNull();
    const submitBtn = query(fixture, '[data-testid="image-prompt-submit-btn"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    const committed: string[] = [];
    fixture.componentInstance.ContentCommitted.subscribe((c) => committed.push(c));
    submitBtn.click();
    fixture.detectChanges();
    expect(committed).toHaveLength(0);
    expect(queryAll(fixture, 'li[data-testid^="image-iteration-"]')).toHaveLength(1);
    fixture.destroy();
  });

  it('F-8: normalizes ImageRegion clicks and overlay bounds to the contained image box and rejects clicks on letterboxed margins', async () => {
    // Pure geometry check: 1000x1000 square image inside 400x200 box -> pillarboxed to left:100, width:200
    expect(
      ComputeContainedImageRect({ left: 0, top: 0, width: 400, height: 200 }, 1000, 1000),
    ).toEqual({ Left: 100, Top: 0, Width: 200, Height: 200 });

    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const spec = createSampleImageSpec('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(spec)),
        ArtifactTypeName: 'Image Production',
      },
    });
    await fixture.whenStable();
    const instance = fixture.componentInstance;
    // Inject a rendered image URL so <img> is mounted inside .ms-hero-stage
    instance.ImageVariantCards = instance.ImageVariantCards.map((c) => ({
      ...c,
      ImageUrl: 'https://example.test/hero.png',
    }));
    instance.IsPinCommentMode = true;
    fixture.detectChanges();

    const heroCanvas = query(fixture, '[data-testid="image-hero-canvas"]')!;
    const heroStage = query(fixture, '[data-testid="image-hero-stage"]')!;
    const heroImg = query(fixture, 'img.ms-hero-img') as HTMLImageElement;
    Object.defineProperty(heroImg, 'naturalWidth', { value: 1000, configurable: true });
    Object.defineProperty(heroImg, 'naturalHeight', { value: 1000, configurable: true });
    const mockBox = {
      left: 0,
      top: 0,
      width: 400,
      height: 200,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
    vi.spyOn(heroImg, 'getBoundingClientRect').mockReturnValue(mockBox);
    vi.spyOn(heroStage, 'getBoundingClientRect').mockReturnValue(mockBox);

    // 1. Click in empty left pillarbox margin (x=50 < contained.Left=100) MUST be rejected
    heroCanvas.dispatchEvent(new MouseEvent('click', { clientX: 50, clientY: 100, bubbles: true }));
    fixture.detectChanges();
    expect(instance.PendingRegionPin).toBeNull();

    // 2. Click inside contained image at (150, 50) -> (150-100)/200 = 0.25, 50/200 = 0.25
    heroCanvas.dispatchEvent(new MouseEvent('click', { clientX: 150, clientY: 50, bubbles: true }));
    fixture.detectChanges();
    expect(instance.PendingRegionPin).toEqual({ X: 0.25, Y: 0.25 });
    expect(instance.HeroOverlayBounds).toEqual({
      OffsetLeft: 100,
      OffsetTop: 0,
      Width: 200,
      Height: 200,
    });

    fixture.destroy();
  });

  it('F-9: validates prerequisites, returns error on RunView failure, and rolls back orphan child artifact + version when rendition or link save fails', async () => {
    const svc = new MediaStudioPublishService();
    const spec = createSampleImageSpec('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const meta = BuildMediaPublishMetadata(spec, { SelectedVariantID: 'var-1' });

    // 1. Missing MJ: Artifacts EntityInfo fails BEFORE writing anything
    const getObjMissingEntity = vi.fn();
    const missingEntityRes = await svc.PublishMediaCut({
      Provider: createProviderMock({
        EntityByName: vi.fn().mockReturnValue(undefined),
        GetEntityObject: getObjMissingEntity,
      }),
      CurrentUser: TEST_USER,
      SourceArtifactID: spec.ProjectID,
      SourceArtifactVersionID: 'ver-src-1',
      Title: 'Should Fail Early',
      Metadata: meta,
    });
    expect(missingEntityRes.Success).toBe(false);
    expect(getObjMissingEntity).not.toHaveBeenCalled();

    // 2. Failed RunView on MJ: Record Links fails without creating duplicate child artifact
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'Link query timed out' }),
    } as unknown as RunView);
    const getObjQueryFail = vi.fn();
    const queryFailRes = await svc.PublishMediaCut({
      Provider: createProviderMock({ GetEntityObject: getObjQueryFail }),
      CurrentUser: TEST_USER,
      SourceArtifactID: spec.ProjectID,
      SourceArtifactVersionID: 'ver-src-1',
      Title: 'Should Fail On Link Query',
      Metadata: meta,
    });
    expect(queryFailRes.Success).toBe(false);
    expect(queryFailRes.ErrorMessage).toContain('Link query timed out');
    expect(getObjQueryFail).not.toHaveBeenCalled();

    // 3. Rendition Save() failure rolls back newly created child version AND child artifact (zero orphans)
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);
    const deletedEntities: string[] = [];
    const rollbackProvider = createProviderMock({
      GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => ({
        ID: `${entityName}-new`,
        NewRecord: vi.fn(),
        Load: vi.fn().mockResolvedValue(false),
        Save: vi.fn().mockResolvedValue(entityName !== 'MJ: Artifact Renditions'),
        Delete: vi.fn().mockImplementation(async () => {
          deletedEntities.push(entityName);
          return true;
        }),
        LatestResult: { CompleteMessage: 'Rendition constraint failed' },
      })),
    });

    const rollbackRes = await svc.PublishMediaCut({
      Provider: rollbackProvider,
      CurrentUser: TEST_USER,
      SourceArtifactID: spec.ProjectID,
      SourceArtifactVersionID: 'ver-src-1',
      Title: 'Should Rollback',
      Metadata: meta,
    });
    expect(rollbackRes.Success).toBe(false);
    expect(deletedEntities).toEqual(['MJ: Artifact Versions', 'MJ: Artifacts']);
  });

  it('F-10: stores pulled queries and views in DataBindingsById with proper IDs (never in ArtifactVersionID) and resolves latest ArtifactVersionID for artifacts', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Versions') {
          return { Success: true, Results: [{ ID: 'ver-resolved-latest-99' }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const spec = createSampleVideoSpec();
    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(spec), { ArtifactID: spec.ProjectID }),
        ArtifactTypeName: 'Video Production',
      },
    });
    await fixture.whenStable();
    const instance = fixture.componentInstance;

    await instance.OnSourceSelected({
      Spec: {
        SourceKind: 'saved_query',
        TargetId: 'qry-abc-123',
        VersionId: null,
        DisplayMode: 'live',
        RefreshPolicy: 'on_open',
      },
      Label: 'Quarterly Pipeline Query',
      QueryName: 'QuarterlyPipeline',
    });
    await instance.OnSourceSelected({
      Spec: {
        SourceKind: 'user_view',
        TargetId: 'view-def-456',
        VersionId: null,
        DisplayMode: 'live',
        RefreshPolicy: 'on_open',
      },
      Label: 'Enterprise Accounts View',
      EntityName: 'Accounts',
      ViewName: 'Enterprise Accounts',
      ViewTypeID: 'vt-grid',
    });
    await instance.OnSourceSelected({
      Spec: {
        SourceKind: 'artifact',
        TargetId: 'art-ghi-789',
        VersionId: null,
        DisplayMode: 'live',
        RefreshPolicy: 'on_open',
      },
      Label: 'Q4 Memo Doc',
      ArtifactTypeName: 'Markdown Document',
    });

    const bindings = Object.values(instance.Spec!.DataBindingsById);
    const queryBinding = bindings.find((b) => b.SourceKind === 'Query');
    expect(queryBinding?.QueryID).toBe('qry-abc-123');
    expect(queryBinding?.ArtifactVersionID).toBeUndefined();

    const viewBinding = bindings.find((b) => b.SourceKind === 'View');
    expect(viewBinding?.EntityName).toBe('Accounts');
    expect(viewBinding?.Parameters?.['ViewID']).toBe('view-def-456');
    expect(viewBinding?.ArtifactVersionID).toBeUndefined();

    const sources = Object.values(instance.Spec!.SourcesById);
    expect(sources.find((s) => s.Kind === 'query')?.ArtifactVersionID).toBeUndefined();
    expect(sources.find((s) => s.Kind === 'view')?.ArtifactVersionID).toBeUndefined();
    const artSource = sources.find((s) => s.Kind === 'artifact');
    expect(artSource?.ArtifactVersionID).toBe('ver-resolved-latest-99');

    fixture.destroy();
  });

  it('F-11: persists dismissed suggestions via host ContentCommitted with updated Configuration so they stay dismissed after reload', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const spec = createSampleImageSpec('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const version = createMockVersion(JSON.stringify(spec), {
      Configuration: JSON.stringify({
        suggestions: [
          {
            SuggestionID: 'sug-dismiss-1',
            Domain: 'media',
            TargetKind: 'image-prompt',
            IterationID: 'iter-1',
            OriginalValue: 'Old prompt',
            ProposedValue: 'Proposed prompt',
            AuthorName: 'Director',
            Status: 'Pending',
          },
        ],
      }),
    });

    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: version,
        ArtifactTypeName: 'Image Production',
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const committed: string[] = [];
    fixture.componentInstance.ContentCommitted.subscribe((c) => committed.push(c));

    click(fixture, '[data-testid="reject-suggestion-sug-dismiss-1"]');
    fixture.detectChanges();

    expect(fixture.componentInstance.PendingSuggestions).toHaveLength(0);
    expect(committed).toHaveLength(1);
    expect(version.Configuration).toContain('"Status":"Rejected"');
    fixture.destroy();
    TestBed.resetTestingModule();

    // Reload from persisted Configuration -> suggestion MUST remain dismissed!
    const reloaded = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(committed[0], {
          ID: 'ver-media-2',
          Configuration: version.Configuration,
        }),
        ArtifactTypeName: 'Image Production',
      },
    });
    await reloaded.whenStable();
    expect(reloaded.componentInstance.PendingSuggestions).toHaveLength(0);
    reloaded.destroy();
  });

  it('F-14: Readonly hides publish, blocks Brand Kit mutations, and persists comments separately without mutating the spec or emitting ContentCommitted', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const spec = createSampleImageSpec();
    const initialAnnotationCount = Object.keys(spec.Image.RegionAnnotations).length;
    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(spec), { ArtifactID: spec.ProjectID }),
        ArtifactTypeName: 'Image Production',
        ActiveBrandKitsOverride: createSampleBrandKits(),
        Readonly: true,
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    const committed: string[] = [];
    instance.ContentCommitted.subscribe((c) => committed.push(c));

    // Publish hidden & guarded
    expect(query(fixture, '[data-testid="media-studio-publish-btn"]')).toBeNull();
    instance.OpenPublishModal();
    expect(instance.ShowPublishModal).toBe(false);

    // Brand Kit disabled & guarded
    const brandBadge = query(fixture, '[data-testid="media-studio-brand-kit-badge"]') as HTMLButtonElement;
    expect(brandBadge.disabled).toBe(true);
    instance.OpenBrandKitPicker();
    expect(instance.ShowBrandKitPickerModal).toBe(false);
    instance.OnBrandKitSelected(createSampleBrandKits()[0]);
    expect(instance.Spec?.BrandKitID).toBeUndefined();

    // Comments persist separately in MJ: Conversations without mutating Spec.Image.RegionAnnotations or emitting ContentCommitted
    instance.PendingRegionPin = { X: 0.4, Y: 0.6 };
    instance.DraftCommentBody = 'Looks crisp!';
    await instance.SubmitAnchoredComment();
    fixture.detectChanges();

    expect(committed).toHaveLength(0);
    expect(Object.keys(instance.ImageSpec!.Image.RegionAnnotations)).toHaveLength(
      initialAnnotationCount,
    );
    expect(instance.CommentThreads[0].Body).toBe('Looks crisp!');
    expect(instance.CommentThreads[0].ConversationID).toBeTruthy();
    expect(instance.ActiveVariantAnnotations.length).toBe(initialAnnotationCount + 1);

    fixture.destroy();
  });
});

describe('Cycle 4 Regression Suite — Findings F-1, F-3, F-4, and F-6', () => {
  const PUBLISHER_USER = {
    ID: '11111111-1111-4111-8111-111111111101',
    Name: 'Morgan Publisher',
    Email: 'morgan@example.org',
    UserRoles: [],
  } as unknown as UserInfo;

  const OTHER_USER_CAN_READ_A = {
    ID: '22222222-2222-4222-8222-222222222202',
    Name: 'Jordan ReaderA',
    Email: 'jordan@example.org',
    UserRoles: [],
  } as unknown as UserInfo;

  function createEntityPermProvider(canReadMap: Record<string, Record<string, boolean>>): IMetadataProvider {
    return createProviderMock({
      CurrentUser: PUBLISHER_USER,
      EntityByName: vi.fn().mockImplementation((name: string) => {
        if (name === 'MJ: Artifacts') {
          return { ID: 'artifact-entity-id', Name: 'MJ: Artifacts' };
        }
        const permsByUser = canReadMap[name];
        if (!permsByUser) {
          return undefined;
        }
        return {
          ID: `ent-${name}`,
          Name: name,
          FieldLevelSecurityApplies: false,
          get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
          GetUserPermisions: (user: UserInfo) => ({
            CanRead: Boolean(permsByUser[user.ID]),
          }),
          get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
          GetDeniedReadFields: () => new Set<string>(),
        };
      }),
    });
  }

  it('F-1: View + Query mixed-source rendition adds fail-closed publisher constraint so a user who can read only Entity A is denied by the real policy evaluator', async () => {
    const spec = CreateImageMediaProjectSpec('proj-mixed-1', 'Mixed View + Query Visual', {
      Objective: 'Combine public accounts with restricted payroll query',
      Audience: 'Executive Board',
      Subject: 'Executive metrics visual',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'png',
    });
    spec.Image.VariantsById['var-1'] = {
      VariantID: 'var-1',
      IterationID: 'iter-1',
      FileID: '55555555-5555-4555-8555-555555555511',
      Width: 1920,
      Height: 1080,
      Format: 'png',
      IsSelected: true,
      IsPublished: false,
    };
    spec.DataBindingsById['bind-view-a'] = {
      BindingID: 'bind-view-a',
      Key: 'accounts',
      SourceKind: 'View',
      EntityName: 'Entity A',
      Parameters: { ViewID: 'view-a-1' },
      Label: 'Accounts View',
    };
    spec.SourcesById['src-view-a'] = {
      SourceID: 'src-view-a',
      Kind: 'view',
      Label: 'Accounts View',
      Usage: 'View binding (view-a-1)',
    };

    // Pure View-only spec (with companion view source): fully mapped, no unmapped sources
    const viewOnlyAnalysis = AnalyzeMediaSpecRestrictedData(spec);
    expect(viewOnlyAnalysis.AllRestrictedSourcesMapped).toBe(true);
    expect(viewOnlyAnalysis.HasUnmappedRestrictedSources).toBe(false);
    expect(viewOnlyAnalysis.RestrictedFields).toEqual([{ EntityName: 'Entity A' }]);

    // Now add a saved Query over restricted Entity B (no EntityName)
    spec.DataBindingsById['bind-query-b'] = {
      BindingID: 'bind-query-b',
      Key: 'payroll',
      SourceKind: 'Query',
      QueryID: '99999999-9999-4999-8999-999999999901',
      Label: 'Restricted Payroll Query',
    };

    const mixedAnalysis = AnalyzeMediaSpecRestrictedData(spec);
    expect(mixedAnalysis.AllRestrictedSourcesMapped).toBe(false);
    expect(mixedAnalysis.HasUnmappedRestrictedSources).toBe(true);
    expect(mixedAnalysis.RestrictedFields).toEqual([{ EntityName: 'Entity A' }]);

    const savedRenditions: Array<Record<string, unknown>> = [];
    const evalProvider = createEntityPermProvider({
      'Entity A': {
        [PUBLISHER_USER.ID]: true,
        [OTHER_USER_CAN_READ_A.ID]: true,
      },
    });
    (evalProvider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi
      .fn()
      .mockImplementation(async (entityName: string) => {
        const rec: Record<string, unknown> = {
          ID: `${entityName.replace(/\W+/g, '-').toLowerCase()}-1`,
          NewRecord: vi.fn(),
          Load: vi.fn().mockResolvedValue(false),
          Save: vi.fn().mockImplementation(async () => {
            if (entityName === 'MJ: Artifact Renditions') {
              savedRenditions.push({ ...rec });
            }
            return true;
          }),
          Delete: vi.fn().mockResolvedValue(true),
        };
        return rec;
      });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const svc = new MediaStudioPublishService();
    const meta = BuildMediaPublishMetadata(spec, { SelectedVariantID: 'var-1' });
    expect(meta.HasUnmappedRestrictedSources).toBe(true);

    const publishRes = await svc.PublishMediaCut({
      Provider: evalProvider,
      CurrentUser: PUBLISHER_USER,
      SourceArtifactID: spec.ProjectID,
      SourceArtifactVersionID: 'ver-mixed-1',
      Title: 'Mixed Source Cut',
      Metadata: meta,
    });
    expect(publishRes.Success).toBe(true);
    expect(savedRenditions).toHaveLength(1);

    const rawPolicyJson = savedRenditions[0]['DataPolicyJSON'] as string;
    const parsedPolicy = ParseRenditionDataPolicy(rawPolicyJson);
    expect(parsedPolicy).toEqual({
      RestrictedFields: [{ EntityName: 'Entity A' }],
      EntitledUserIDs: [PUBLISHER_USER.ID],
    });

    // Real server evaluator: another user who can read ONLY Entity A MUST be DENIED!
    const otherUserCheck = EvaluateDirectRestrictedRenditionEntitlement(
      parsedPolicy!,
      OTHER_USER_CAN_READ_A,
      evalProvider,
    );
    expect(otherUserCheck.Allowed).toBe(false);

    // Publisher who can read Entity A is ALLOWED (both RestrictedFields AND EntitledUserIDs satisfied)
    const publisherCheck = EvaluateDirectRestrictedRenditionEntitlement(
      parsedPolicy!,
      PUBLISHER_USER,
      evalProvider,
    );
    expect(publisherCheck.Allowed).toBe(true);

    // Publisher who CANNOT read Entity A is still DENIED (AND semantics)
    const deniedProvider = createEntityPermProvider({
      'Entity A': { [PUBLISHER_USER.ID]: false },
    });
    expect(
      EvaluateDirectRestrictedRenditionEntitlement(parsedPolicy!, PUBLISHER_USER, deniedProvider)
        .Allowed,
    ).toBe(false);
  });

  it('F-4: Query-only rendition never writes {} and passes the real server prior-policy evaluator on republish (child v1 -> v2) while denying other users', async () => {
    const spec = CreateImageMediaProjectSpec('proj-qonly-1', 'Query-Only Cut', {
      Objective: 'Visualize saved query output',
      Audience: 'Leadership',
      Subject: 'Chart graphic',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'png',
    });
    spec.Image.VariantsById['var-1'] = {
      VariantID: 'var-1',
      IterationID: 'iter-1',
      RenditionID: 'ren-qonly-1',
      FileID: '55555555-5555-4555-8555-555555555522',
      Width: 1920,
      Height: 1080,
      Format: 'png',
      IsSelected: true,
      IsPublished: false,
    };
    spec.DataBindingsById['bind-q'] = {
      BindingID: 'bind-q',
      Key: 'q1',
      SourceKind: 'Query',
      QueryID: '99999999-9999-4999-8999-999999999902',
      Label: 'Confidential Margin Query',
    };

    const evalProvider = createEntityPermProvider({});
    let persistedRendition: {
      ID: string;
      ContainsRestrictedData: boolean;
      DataPolicyJSON: string | null;
      OutputArtifactVersionID: string | null;
      FileID: string | null;
      Status: string;
      EvidenceJSON: string | null;
    } | null = null;
    let persistedChildArtifactId: string | null = null;
    let persistedChildVersionCount = 0;

    // Mock provider whose MJ: Artifact Renditions Save() runs the REAL server prior-policy check
    (evalProvider as unknown as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject = vi
      .fn()
      .mockImplementation(async (entityName: string, actor: UserInfo) => {
        if (entityName === 'MJ: Artifact Renditions') {
          let isExisting = false;
          const rec: Record<string, unknown> = {
            ID: '',
            ContainsRestrictedData: false,
            DataPolicyJSON: null,
            OutputArtifactVersionID: null,
            FileID: null,
            Status: 'Ready',
            EvidenceJSON: null,
            LatestResult: { CompleteMessage: '' },
            NewRecord: vi.fn(() => {
              isExisting = false;
              rec['ID'] = 'ren-qonly-1';
            }),
            Load: vi.fn(async (id: string) => {
              if (persistedRendition && persistedRendition.ID === id) {
                isExisting = true;
                Object.assign(rec, persistedRendition);
                return true;
              }
              return false;
            }),
            Save: vi.fn(async () => {
              // Enforce the exact prior-policy check from MJArtifactRenditionEntityServer on update
              if (isExisting && persistedRendition?.ContainsRestrictedData) {
                const priorCheck = EvaluateRestrictedRenditionWideningForAudience(
                  persistedRendition.DataPolicyJSON,
                  actor,
                  evalProvider,
                  {
                    ReaderUserIDs: [],
                    HasBroadOrDynamicAudience: false,
                    BroadAudienceReasons: [],
                  },
                  'modifying restricted rendition governance or links',
                );
                if (!priorCheck.Allowed) {
                  rec['LatestResult'] = { CompleteMessage: priorCheck.Reason || 'Denied' };
                  return false;
                }
              }
              persistedRendition = {
                ID: String(rec['ID'] || 'ren-qonly-1'),
                ContainsRestrictedData: Boolean(rec['ContainsRestrictedData']),
                DataPolicyJSON: (rec['DataPolicyJSON'] as string | null) ?? null,
                OutputArtifactVersionID: (rec['OutputArtifactVersionID'] as string | null) ?? null,
                FileID: (rec['FileID'] as string | null) ?? null,
                Status: String(rec['Status'] ?? 'Published'),
                EvidenceJSON: (rec['EvidenceJSON'] as string | null) ?? null,
              };
              return true;
            }),
            Delete: vi.fn().mockResolvedValue(true),
          };
          return rec;
        }
        const rec: Record<string, unknown> = {
          ID:
            entityName === 'MJ: Artifacts'
              ? 'child-art-qonly-1'
              : entityName === 'MJ: Artifact Versions'
                ? `child-ver-qonly-${persistedChildVersionCount + 1}`
                : 'link-qonly-1',
          NewRecord: vi.fn(),
          Load: vi.fn().mockResolvedValue(false),
          Save: vi.fn(async () => {
            if (entityName === 'MJ: Artifacts') {
              persistedChildArtifactId = String(rec['ID']);
            } else if (entityName === 'MJ: Artifact Versions') {
              persistedChildVersionCount++;
            }
            return true;
          }),
          Delete: vi.fn().mockResolvedValue(true),
        };
        return rec;
      });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Record Links' && persistedChildArtifactId) {
          return {
            Success: true,
            Results: [
              {
                ID: 'link-qonly-1',
                TargetRecordID: persistedChildArtifactId,
                Metadata: JSON.stringify({ MediaKind: 'Image', RecipeKey: 'image-16x9-png' }),
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions' && persistedChildVersionCount > 0) {
          return {
            Success: true,
            Results: [{ ID: `child-ver-qonly-${persistedChildVersionCount}`, VersionNumber: persistedChildVersionCount }],
          };
        }
        if (params.EntityName === 'MJ: Artifact Renditions' && persistedRendition) {
          return { Success: true, Results: [persistedRendition] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const svc = new MediaStudioPublishService();
    // First publish (rendition does not exist yet -> omit RenditionID on initial spec)
    delete spec.Image.VariantsById['var-1'].RenditionID;
    const meta1 = BuildMediaPublishMetadata(spec, { SelectedVariantID: 'var-1' });
    const first = await svc.PublishMediaCut({
      Provider: evalProvider,
      CurrentUser: PUBLISHER_USER,
      SourceArtifactID: spec.ProjectID,
      SourceArtifactVersionID: 'ver-qonly-1',
      Title: 'Query-Only Cut',
      Metadata: meta1,
    });
    expect(first.Success).toBe(true);
    expect(first.ChildVersionNumber).toBe(1);
    expect(persistedRendition!.DataPolicyJSON).not.toBe('{}');
    expect(ParseRenditionDataPolicy(persistedRendition!.DataPolicyJSON)).toEqual({
      EntitledUserIDs: [PUBLISHER_USER.ID],
    });

    // Second publish of the SAME rendition (re-pointing OutputArtifactVersionID -> child v2)
    spec.Image.VariantsById['var-1'].RenditionID = persistedRendition!.ID;
    const meta2 = BuildMediaPublishMetadata(spec, { SelectedVariantID: 'var-1' });
    const second = await svc.PublishMediaCut({
      Provider: evalProvider,
      CurrentUser: PUBLISHER_USER,
      SourceArtifactID: spec.ProjectID,
      SourceArtifactVersionID: 'ver-qonly-1',
      Title: 'Query-Only Cut',
      Metadata: meta2,
    });
    expect(second.Success).toBe(true);
    expect(second.ChildVersionNumber).toBe(2);
    expect(persistedRendition!.OutputArtifactVersionID).toBe('child-ver-qonly-2');

    // Another user trying to republish/re-point the SAME rendition is DENIED by the real server policy evaluator
    const unauthorizedRepublish = await svc.PublishMediaCut({
      Provider: evalProvider,
      CurrentUser: OTHER_USER_CAN_READ_A,
      SourceArtifactID: spec.ProjectID,
      SourceArtifactVersionID: 'ver-qonly-1',
      Title: 'Unauthorized Republish',
      Metadata: meta2,
    });
    expect(unauthorizedRepublish.Success).toBe(false);
    expect(unauthorizedRepublish.ErrorMessage).toContain('entitlement allowlist');
  });

  it('F-3: rehydrates a resolved ImageRegion comment with its persisted author and Resolved=true instead of keeping the stale spec stub', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    const spec = createSampleImageSpec('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const persistedConvId = '33333333-3333-4333-8333-333333333301';
    spec.Image.RegionAnnotations['ann-1'].ConversationID = persistedConvId;
    // Also add a spec-only annotation with no ConversationID to verify fallback retention
    spec.Image.RegionAnnotations['ann-spec-only'] = {
      AnnotationID: 'ann-spec-only',
      VariantID: 'var-1',
      X: 0.72,
      Y: 0.65,
      Label: 'Footer margin',
      Note: 'Keep clear of badge',
      CreatedAt: '2026-10-15T10:06:00.000Z',
    };

    const resolvedConv: Record<string, unknown> = {
      ID: persistedConvId,
      User: 'Jordan Chen',
      Name: 'MediaComment: Header alignment',
      Description: '@Designer tighten headline contrast',
      Status: 'Available',
      AnchorType: 'ImageRegion',
      AnchorKey: 'var-1:0.25,0.4',
      AnchorMetadata: JSON.stringify({
        AnchorType: 'ImageRegion',
        VariantID: 'var-1',
        X: 0.25,
        Y: 0.4,
        Label: 'Header alignment',
      }),
      __mj_CreatedAt: new Date('2026-10-15T10:05:00.000Z'),
    };
    ApplyThreadResolvedState(
      resolvedConv as unknown as import('@memberjunction/core-entities').MJConversationEntity,
      true,
    );

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Conversations') {
          return { Success: true, Results: [resolvedConv] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(spec), { ArtifactID: spec.ProjectID }),
        ArtifactTypeName: 'Image Production',
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    expect(instance.CommentThreads).toHaveLength(2);

    const rehydrated = instance.CommentThreads.find((t) => t.ConversationID === persistedConvId);
    expect(rehydrated).toBeDefined();
    expect(rehydrated!.Resolved).toBe(true);
    expect(rehydrated!.AuthorName).toBe('Jordan Chen');

    const fallback = instance.CommentThreads.find((t) => !t.ConversationID);
    expect(fallback).toBeDefined();
    expect(fallback!.Body).toBe('Keep clear of badge');
    expect(fallback!.Resolved).toBe(false);

    fixture.destroy();
  });

  it('F-6: blocks Publish confirmation when governance lookup fails, supports Retry, and fails closed with rollback when a known RenditionID cannot be loaded', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);

    let governanceShouldFail = true;
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifact Renditions') {
          if (governanceShouldFail) {
            return { Success: false, ErrorMessage: 'Governance lookup timed out' };
          }
          return {
            Success: true,
            Results: [{ ID: 'ren-gov-1', ContainsRestrictedData: true }],
          };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const cleanSpec = CreateImageMediaProjectSpec('proj-gov-1', 'Gov Verified Hero', {
      Objective: 'Hero visual',
      Audience: 'Board',
      Subject: 'Atrium',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'png',
    });
    cleanSpec.Image.VariantsById['var-1'] = {
      VariantID: 'var-1',
      IterationID: 'iter-1',
      FileID: '55555555-5555-4555-8555-555555555533',
      Width: 1920,
      Height: 1080,
      Format: 'png',
      IsSelected: true,
      IsPublished: false,
    };

    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(cleanSpec), {
          ID: 'ver-gov-1',
          ArtifactID: cleanSpec.ProjectID,
        }),
        ArtifactTypeName: 'Image Production',
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    const publishSpy = vi.spyOn(TestBed.inject(MediaStudioPublishService), 'PublishMediaCut');

    // Open Publish modal while governance lookup fails
    click(fixture, '[data-testid="media-studio-publish-btn"]');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(instance.IsPublishGovernanceVerified).toBe(false);
    expect(query(fixture, '[data-testid="publish-governance-unverified"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="publish-retry-governance-btn"]')).not.toBeNull();
    const confirmBtn = query(fixture, '[data-testid="publish-confirm-btn"]') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    // Direct call to OnPublishConfirmed is ALSO blocked until governance is verified
    await instance.OnPublishConfirmed({
      Title: 'Blocked Publish',
      Description: '',
      TargetKind: 'Image',
    });
    expect(publishSpy).not.toHaveBeenCalled();

    // Retry after transient lookup recovers -> verified, restricted disclosure shown, button enabled
    governanceShouldFail = false;
    click(fixture, '[data-testid="publish-retry-governance-btn"]');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(instance.IsPublishGovernanceVerified).toBe(true);
    expect(query(fixture, '[data-testid="publish-governance-unverified"]')).toBeNull();
    expect(query(fixture, '[data-testid="publish-restricted-data-disclosure"]')).not.toBeNull();
    const enabledConfirmBtn = query(
      fixture,
      '[data-testid="publish-confirm-btn"]',
    ) as HTMLButtonElement;
    expect(enabledConfirmBtn.disabled).toBe(false);
    fixture.destroy();

    // Service-level F-6: known RenditionID that fails Load() MUST abort publish and roll back child records
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const deletedEntities: string[] = [];
    const renditionNewRecordSpy = vi.fn();
    const renditionSaveSpy = vi.fn().mockResolvedValue(true);
    const unloadableProvider = createProviderMock({
      GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Artifact Renditions') {
          return {
            ID: '',
            NewRecord: renditionNewRecordSpy,
            Load: vi.fn().mockResolvedValue(false),
            Save: renditionSaveSpy,
            Delete: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: 'Rendition record not accessible' },
          };
        }
        return {
          ID: `${entityName}-created`,
          NewRecord: vi.fn(),
          Load: vi.fn().mockResolvedValue(false),
          Save: vi.fn().mockResolvedValue(true),
          Delete: vi.fn().mockImplementation(async () => {
            deletedEntities.push(entityName);
            return true;
          }),
        };
      }),
    });

    cleanSpec.Image.VariantsById['var-1'].RenditionID = 'ren-known-unloadable';
    const metaWithKnownId = BuildMediaPublishMetadata(cleanSpec, { SelectedVariantID: 'var-1' });
    const svc = new MediaStudioPublishService();
    const failedRes = await svc.PublishMediaCut({
      Provider: unloadableProvider,
      CurrentUser: PUBLISHER_USER,
      SourceArtifactID: cleanSpec.ProjectID,
      SourceArtifactVersionID: 'ver-gov-1',
      Title: 'Should Abort On Unloadable Rendition',
      Metadata: metaWithKnownId,
    });
    expect(failedRes.Success).toBe(false);
    expect(failedRes.ErrorMessage).toContain('ren-known-unloadable');
    expect(renditionNewRecordSpy).not.toHaveBeenCalled();
    expect(renditionSaveSpy).not.toHaveBeenCalled();
    expect(deletedEntities).toEqual(['MJ: Artifact Versions', 'MJ: Artifacts']);
  });

  it('edits Video & Audio Production Brief inline, flushes on Produce in Video Studio, and emits OpenCopilot navigation params', async () => {
    const videoSpec = CreateVideoMediaProjectSpec(
      '11111111-1111-4111-8111-111111111199',
      'ICF Annual Impact Film',
      {
        OneSentence: 'Initial one-sentence pitch',
        Audience: 'Leadership Team',
        Purpose: 'Initial purpose',
        TargetDurationTicks: 30_000,
        Formats: ['16:9'],
        Language: 'en-US',
      },
    );
    const fixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(videoSpec), {
          ID: 'ver-vid-brief-1',
          ArtifactID: videoSpec.ProjectID,
        }),
        ArtifactTypeName: 'Video Production',
        ShowOpenInStudioButton: true,
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const instance = fixture.componentInstance;
    const committed: string[] = [];
    const opened: Array<{ ArtifactID: string; OpenCopilot?: boolean }> = [];
    instance.ContentCommitted.subscribe((c) => committed.push(c));
    instance.OpenInVideoStudio.subscribe((e) => opened.push(e));

    // Edit Video brief fields via DOM + component handlers
    const promptInput = query(fixture, '[data-testid="video-brief-prompt-input"]') as HTMLTextAreaElement;
    expect(promptInput).not.toBeNull();
    promptInput.value = 'Showcase 2026 ICF coaching milestones across 40 chapters';
    promptInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    instance.OnVideoBriefDurationChange(60);
    instance.ToggleVideoBriefFormat('9:16');
    fixture.detectChanges();

    // Click primary leftmost "Produce / Iterate in Video Studio" CTA before blur
    click(fixture, '[data-testid="video-brief-produce-in-studio-btn"]');
    fixture.detectChanges();

    expect(committed.length).toBeGreaterThan(0);
    const latestSpec = JSON.parse(committed[committed.length - 1]) as VideoMediaProjectSpec;
    expect(latestSpec.Video.Brief.OneSentence).toBe(
      'Showcase 2026 ICF coaching milestones across 40 chapters',
    );
    expect(latestSpec.Video.Brief.TargetDurationTicks).toBe(60_000);
    expect(latestSpec.Video.Brief.Formats).toEqual(['16:9', '9:16']);

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      ArtifactID: videoSpec.ProjectID,
      OpenCopilot: true,
    });
    fixture.destroy();
    TestBed.resetTestingModule();

    // Verify MediaStudioViewerComponent maps OpenCopilot to ?production=<id>&produce=1
    const viewerFixture = renderComponentFixture(MediaStudioViewerComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        artifactVersion: createMockVersion(JSON.stringify(videoSpec), {
          ID: 'ver-vid-brief-1',
          ArtifactID: videoSpec.ProjectID,
        }),
      },
    });
    const navEvents: Array<{ appName?: string; navItemName: string; queryParams?: Record<string, string> }> = [];
    viewerFixture.componentInstance.navigationRequest.subscribe((e) => navEvents.push(e));
    viewerFixture.componentInstance.OnOpenInVideoStudio({
      ArtifactID: videoSpec.ProjectID,
      MediaKind: 'video',
      Title: 'ICF Annual Impact Film',
      OpenCopilot: true,
    });
    viewerFixture.componentInstance.OnOpenInVideoStudio({
      ArtifactID: videoSpec.ProjectID,
      MediaKind: 'video',
      Title: 'ICF Annual Impact Film',
    });
    expect(navEvents).toEqual([
      {
        appName: 'Media Studio',
        navItemName: 'Productions',
        queryParams: { production: videoSpec.ProjectID, produce: '1' },
      },
      {
        appName: 'Media Studio',
        navItemName: 'Productions',
        queryParams: { production: videoSpec.ProjectID },
      },
    ]);
    viewerFixture.destroy();
    TestBed.resetTestingModule();

    // Verify Audio brief card renders & emits OpenCopilot on Produce CTA
    const audioSpec = CreateAudioMediaProjectSpec(
      '22222222-2222-4222-8222-222222222299',
      'ICF Weekly Leadership Audio',
      {
        Title: 'ICF Weekly Leadership Audio',
        Objective: 'Weekly membership growth summary',
        Audience: 'Chapter Directors',
        FormatStyle: 'briefing',
      },
    );
    const audioFixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(audioSpec), {
          ID: 'ver-aud-brief-1',
          ArtifactID: audioSpec.ProjectID,
        }),
        ArtifactTypeName: 'Audio Production',
        ShowOpenInStudioButton: true,
      },
    });
    await audioFixture.whenStable();
    audioFixture.detectChanges();
    const audioOpened: Array<{ ArtifactID: string; OpenCopilot?: boolean }> = [];
    audioFixture.componentInstance.OpenInVideoStudio.subscribe((e) => audioOpened.push(e));
    expect(query(audioFixture, '[data-testid="audio-brief-objective-input"]')).not.toBeNull();
    click(audioFixture, '[data-testid="audio-brief-produce-in-studio-btn"]');
    expect(audioOpened).toHaveLength(1);
    expect(audioOpened[0]).toMatchObject({ ArtifactID: audioSpec.ProjectID, OpenCopilot: true });
    audioFixture.destroy();
  });

  it('never displays Rendered badge without playable media and provides primary leftmost 1-click Render CTAs in both Media Studio and Library', async () => {
    vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue({
      Config: vi.fn().mockResolvedValue(undefined),
      BrandKits: [],
    } as unknown as BrandKitEngine);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    // 1. Unrendered video spec falsely marked Status='Rendered' with NO playable FileID -> must show 'Draft'
    const unrenderedVideo = createSampleVideoSpec();
    unrenderedVideo.Video.Status = 'Rendered';
    unrenderedVideo.Video.OutputManifest = undefined;
    unrenderedVideo.RenditionsById = {};

    const studioFixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(unrenderedVideo), {
          ID: 'ver-unrendered-1',
          ArtifactID: unrenderedVideo.ProjectID,
        }),
        ArtifactTypeName: 'Video Production',
        ShowOpenInStudioButton: false,
        CanRunGeneration: true,
        ActiveBrandKitsOverride: [createSampleBrandKits()[0]],
      },
    });
    await studioFixture.whenStable();
    studioFixture.detectChanges();

    const studioInstance = studioFixture.componentInstance;
    expect(studioInstance.HasPlayableVideo).toBe(false);
    expect(studioInstance.StatusText).toBe('Draft');
    expect(text(studioFixture, '[data-testid="media-studio-status-badge"]')).toContain('Draft');
    expect(text(studioFixture, '[data-testid="media-studio-status-badge"]')).not.toContain('Rendered');

    // Primary leftmost button in header actions AND inside empty stage
    const headerActions = query(studioFixture, '.ms-header__actions');
    const firstHeaderBtn = headerActions?.querySelector('button');
    expect(firstHeaderBtn?.getAttribute('data-testid')).toBe('media-studio-header-render-btn');
    expect(firstHeaderBtn?.textContent).toContain('Render Video');

    const stageRenderBtn = query(studioFixture, '[data-testid="video-stage-render-btn"]');
    expect(stageRenderBtn).not.toBeNull();
    expect(stageRenderBtn?.textContent).toContain('Render Video');

    const generationRequests: Array<{ MediaKind: string; Prompt: string }> = [];
    studioInstance.GenerationRequested.subscribe((evt) => generationRequests.push(evt));
    click(studioFixture, '[data-testid="video-stage-render-btn"]');
    studioFixture.detectChanges();
    expect(generationRequests).toHaveLength(1);
    expect(generationRequests[0].MediaKind).toBe('video');
    expect(generationRequests[0].Prompt).toContain(unrenderedVideo.Video.Brief.OneSentence);
    studioFixture.destroy();
    TestBed.resetTestingModule();

    // 2. Inside Library (no generation host, ShowOpenInStudioButton=true): stage + header show "Render in Media Studio"
    const libraryFixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(unrenderedVideo), {
          ID: 'ver-unrendered-lib-1',
          ArtifactID: unrenderedVideo.ProjectID,
        }),
        ArtifactTypeName: 'Video Production',
        ShowOpenInStudioButton: true,
        CanRunGeneration: false,
        ActiveBrandKitsOverride: [createSampleBrandKits()[0]],
      },
    });
    await libraryFixture.whenStable();
    libraryFixture.detectChanges();

    expect(text(libraryFixture, '[data-testid="media-studio-status-badge"]')).toContain('Draft');
    const libStageBtn = query(libraryFixture, '[data-testid="video-stage-render-in-studio-btn"]');
    expect(libStageBtn).not.toBeNull();
    expect(libStageBtn?.textContent).toContain('Render in Media Studio');

    const openedFromLib: Array<{ ArtifactID: string; OpenCopilot?: boolean }> = [];
    libraryFixture.componentInstance.OpenInVideoStudio.subscribe((e) => openedFromLib.push(e));
    click(libraryFixture, '[data-testid="video-stage-render-in-studio-btn"]');
    expect(openedFromLib).toEqual([
      expect.objectContaining({
        ArtifactID: unrenderedVideo.ProjectID,
        OpenCopilot: true,
      }),
    ]);
    libraryFixture.destroy();
    TestBed.resetTestingModule();

    // 3. Rendered video spec WITH real playable FileID -> shows 'Rendered' badge (success variant)
    const renderedVideo = createSampleVideoSpec();
    renderedVideo.Video.Status = 'Rendered';
    const renderedFixture = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: {
        Provider: createProviderMock(),
        ArtifactVersion: createMockVersion(JSON.stringify(renderedVideo), {
          ID: 'ver-rendered-1',
          ArtifactID: renderedVideo.ProjectID,
        }),
        ArtifactTypeName: 'Video Production',
        ShowOpenInStudioButton: false,
        CanRunGeneration: true,
        ActiveBrandKitsOverride: [createSampleBrandKits()[0]],
      },
    });
    await renderedFixture.whenStable();
    renderedFixture.detectChanges();

    expect(renderedFixture.componentInstance.HasPlayableVideo).toBe(true);
    expect(renderedFixture.componentInstance.StatusText).toBe('Rendered');
    expect(renderedFixture.componentInstance.StatusVariant).toBe('success');
    expect(text(renderedFixture, '[data-testid="media-studio-status-badge"]')).toContain('Rendered');
    renderedFixture.destroy();
  });
});

describe('Media Studio Page publication', () => {
  it('retries only the Page and pins the same child and rendition after a completed media cut', async () => {
    const provider = createProviderMock();
    const spec = createSampleVideoSpec();
    const f = renderComponentFixture(MediaStudioComponent, {
      imports: [ArtifactsModule],
      inputs: { Provider: provider, ArtifactVersion: createMockVersion(JSON.stringify(spec), { ArtifactID: spec.ProjectID }),
        ArtifactTypeName: 'Video Production' },
    });
    const media = TestBed.inject(MediaStudioPublishService);
    const pages = TestBed.inject(ArtifactPagePublishService);
    vi.spyOn(media, 'LoadPersistedRenditionGovernance').mockResolvedValue({
      Success: true, ContainsRestrictedData: true, DataPolicyJSON: null, RenditionID: 'original',
    });
    vi.spyOn(pages, 'LoadPages').mockResolvedValue([]);
    vi.spyOn(pages, 'LoadDomains').mockResolvedValue([]);
    const cut = vi.spyOn(media, 'PublishMediaCut').mockResolvedValue({
      Success: true, Title: 'Quarterly report', TargetKind: 'Video', ChildArtifactID: 'published-child',
      ChildArtifactVersionID: 'pinned-version', RenditionID: 'output-rendition',
    });
    const publish = vi.spyOn(pages, 'PublishArtifactToPage')
      .mockRejectedValueOnce(new Error('Capture failed'))
      .mockResolvedValueOnce({ Success: true, PublicURL: 'https://example.test/report' });
    const emitted = vi.fn();
    f.componentInstance.Published.subscribe(emitted);
    f.componentInstance.OpenPublishModal('Video');
    await f.whenStable();
    f.detectChanges();
    click(f, '[data-testid="publish-also-page"]');
    await f.whenStable();
    f.detectChanges();
    expect(query(f, 'mj-artifact-page-options')).not.toBeNull();
    click(f, '[data-testid="publish-confirm-btn"]');
    await f.whenStable();
    f.detectChanges();
    expect(text(f, '[data-testid="publish-error-alert"]')).toContain('Retry only the Page');
    expect(text(f, '[data-testid="publish-confirm-btn"]')).toContain('Retry Page publish');
    click(f, '[data-testid="publish-confirm-btn"]');
    await f.whenStable();
    f.detectChanges();
    expect(cut).toHaveBeenCalledTimes(1);
    expect(emitted).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls[1]).toEqual(publish.mock.calls[0]);
    expect(publish).toHaveBeenCalledWith(provider, TEST_USER, expect.objectContaining({
      ArtifactID: 'published-child', VersionID: 'pinned-version', RenditionID: 'output-rendition',
    }));
    expect(query(f, 'mj-artifact-page-links input')?.getAttribute('readonly')).not.toBeNull();
    f.destroy();
  });
});

describe('MediaStudioComponent signed-media recovery & principal scoping (Round 2 H-1)', () => {
  it('H-1: caps signed-media playback error recovery at 1 retry even when minting succeeds, then shows error + Retry', async () => {
    const spec = CreateStarterMediaProjectSpec('audio', 'ICF Member Briefing Audio');
    if (spec.MediaKind !== 'audio') throw new Error('expected audio');
    spec.RenditionsById = {
      'rend-1': {
        RenditionID: 'rend-1',
        RecipeKey: 'audio-master',
        Format: 'mp3',
        FileID: 'file-audio-1',
        CreatedAt: '2026-12-29T00:00:00Z',
      },
    };
    let mintCalls = 0;
    const mockProvider = {
      CurrentUser: { ID: 'user-icf-1', Name: 'Claire Dubois' },
      ExecuteGQL: vi.fn(async () => {
        mintCalls += 1;
        return {
          CreateMediaAccessToken: {
            Success: true,
            Url: `https://example.invalid/signed-audio-${mintCalls}.mp3`,
            MimeType: 'audio/mpeg',
          },
        };
      }),
    };

    const fixture = TestBed.createComponent(MediaStudioComponent);
    const comp = fixture.componentInstance;
    comp.Provider = mockProvider as unknown as typeof comp.Provider;
    comp.ArtifactVersion = {
      ID: 'ver-audio-1',
      ArtifactID: 'art-audio-1',
      Content: JSON.stringify(spec),
    } as unknown as typeof comp.ArtifactVersion;
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 30));
    fixture.detectChanges();

    const initialCalls = mintCalls;
    expect(initialCalls).toBeGreaterThanOrEqual(1);

    // 1st playback error -> triggers exactly 1 recovery re-mint
    const audioEl1 = fixture.nativeElement.querySelector('audio') as HTMLAudioElement | null;
    expect(audioEl1).not.toBeNull();
    audioEl1!.dispatchEvent(new Event('error'));
    await new Promise((r) => setTimeout(r, 30));
    fixture.detectChanges();
    expect(mintCalls).toBe(initialCalls + 1);

    // 2nd playback error on the same file -> MUST NOT loop; stops minting and renders access error + Retry button
    const audioEl2 = fixture.nativeElement.querySelector('audio') as HTMLAudioElement | null;
    expect(audioEl2).not.toBeNull();
    audioEl2!.dispatchEvent(new Event('error'));
    await new Promise((r) => setTimeout(r, 30));
    fixture.detectChanges();

    expect(mintCalls).toBe(initialCalls + 1);
    const errEl = fixture.nativeElement.querySelector('[data-testid="media-studio-access-error"]');
    expect(errEl).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="media-studio-retry-access-btn"]')).not.toBeNull();
  });
});
