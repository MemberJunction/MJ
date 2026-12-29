import { describe, expect, it, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { BrandKitEngine, type MJArtifactVersionEntity } from '@memberjunction/core-entities';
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
import { MediaStudioPublishService } from './media-studio-publish.service';
import { BuildMediaPublishMetadata, MEDIA_STUDIO_ARTIFACT_TYPE_IDS } from './media-studio.types';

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
    Key: 'kpi-arr',
    Label: 'Q4 ARR Query',
    SourceKind: 'Query',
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
    Provenance: { Provider: 'Google', Model: 'imagen-4', Cost: 0.04 },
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
    Provenance: { Provider: 'OpenAI', Model: 'gpt-image-1', Cost: 0.05 },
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
  return {
    CurrentUser: TEST_USER,
    EntityByName: vi.fn().mockReturnValue({ ID: 'entity-artifacts-id', Name: 'MJ: Artifacts' }),
    GetEntityObject: vi.fn(),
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

  it('keeps VideoProductionViewerPlugin registered and seamlessly parses unified Video MediaProjectSpec JSON', () => {
    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseArtifactViewerPluginComponent,
      'VideoProductionViewerPlugin',
    );
    expect(reg?.SubClass).toBe(VideoProductionViewerComponent);

    const fixture = renderComponentFixture(VideoProductionViewerComponent, {
      imports: [ArtifactsModule],
      inputs: {
        artifactVersion: createMockVersion(JSON.stringify(createSampleVideoSpec())),
      },
    });
    expect(fixture.componentInstance.Spec).not.toBeNull();
    expect(fixture.componentInstance.Spec?.Status).toBe('Delivered');
    expect(fixture.componentInstance.BeatStripItems).toHaveLength(2);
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
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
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
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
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

    // Pull Source from Docs/Slides into scene
    instance.OnSourceSelected({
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
    expect(instance.ActiveSources.some((s) => s.Label === 'Board Slide Deck')).toBe(true);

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
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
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
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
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
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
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
