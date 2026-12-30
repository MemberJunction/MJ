import { describe, expect, it } from 'vitest';
import {
  CanonicalMediaProjectJson,
  ComputeMediaMasterTimeline,
  GenerateOrderKeyBetween,
  ParseMediaProjectContent,
  ReassignNarrationLineBeat,
  RecomputeTimelineAnchorSeconds,
  ReorderMediaBeat,
  ValidateMediaProjectSpec,
  ValidateMediaProjectYjsRoundTrip,
  VerifyThemeWcagAA,
  type MediaBrandKitCandidate,
  type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import {
  BuildNeutralVideoStyleGuide,
  MediaProjectSpecToVideoGenerationSpec,
  ResolveVideoStudioBrandKitPolicy,
  ValidateSlottedBeatModule,
  ValidateVideoGenerationSpec,
  VideoGenerationSpecToMediaProjectSpec,
  type SlottedBeatModuleSpec,
  type VideoGenerationSpec,
} from '../index.js';

function createIcfVideoGenerationSpec(): VideoGenerationSpec {
  return {
    SpecVersion: '1.0',
    Status: 'Delivered',
    Archetype: {
      ArchetypeID: '11111111-1111-4111-8111-111111111111',
      Name: 'KPI Briefing',
    },
    BrandKitID: '22222222-2222-4222-8222-222222222222',
    CompanyID: '33333333-3333-4333-8333-333333333333',
    Film: {
      OneSentence: 'ICF municipal transit grants expanded ridership 18% across 14 partner cities in Q3.',
      Audience: 'ICF Board members and civic program directors',
      Purpose: 'Confirm Q4 corridor funding allocation',
      DurationSeconds: 30,
      Formats: ['16:9', '9:16'],
      Language: 'en-US',
    },
    Assets: {
      Approved: [
        {
          Key: 'icf-logo-primary',
          Kind: 'Logo',
          FileID: '44444444-4444-4444-8444-444444444444',
          Source: 'ICF Brand Kit Primary Wordmark',
          Provenance: 'BrandKit',
          Usage: 'Opening slate and closing lockup',
          MustUse: true,
          StagedPath: 'assets/icf-logo.png',
        },
        {
          Key: 'atrium-hero-still',
          Kind: 'Image',
          FileID: '55555555-5555-4555-8555-555555555555',
          ArtifactVersionID: '66666666-6666-4666-8666-666666666666',
          Source: 'Generated atmospheric civic transit plaza',
          Provenance: 'Generated',
          Usage: 'Background texture for opening beat',
          MustUse: false,
          Generation: {
            ModelID: '77777777-7777-4777-8777-777777777777',
            PromptRunID: '88888888-8888-4888-8888-888888888888',
            Prompt: 'Sunlit European civic transit plaza at dawn, architectural editorial photography',
            Seed: 2026,
            ReferenceKeys: ['icf-logo-primary'],
            Cost: 0.04,
            C2PA: true,
          },
          StagedPath: 'assets/atrium.webp',
        },
      ],
      Required: [
        {
          Key: 'icf-logo-primary',
          Kind: 'Logo',
          Description: 'Official ICF primary logo',
          MustUse: true,
          SatisfiedByAssetKey: 'icf-logo-primary',
        },
      ],
      Generate: [
        {
          Key: 'atrium-hero-still',
          Kind: 'Image',
          Prompt: 'Sunlit European civic transit plaza at dawn',
          Purpose: 'Editorial backdrop for hook',
          Format: '16:9',
          ReferenceKeys: ['icf-logo-primary'],
          Status: 'Generated',
        },
      ],
      NeverInvent: ['ICF logo', 'municipal grant figures'],
    },
    Style: {
      Palette: [
        { Name: 'background.primary', Value: '#0f172a', Usage: 'Primary dark editorial stage' },
        { Name: 'text.primary', Value: '#f8fafc', Usage: 'Headline copy' },
        { Name: 'accent.positive', Value: '#14b8a6', Usage: 'Positive ridership delta' },
      ],
      Typography: [
        {
          Role: 'Headline',
          FontFamily: 'Inter',
          Weight: 700,
          SizeByFormat: { '16:9': '64px', '9:16': '52px' },
          LineHeight: '1.1',
        },
      ],
      Composition: 'Asymmetric left headline with right-aligned KPI card.',
      Pacing: {
        AvgSecondsBetweenChanges: 5,
        HoldRules: 'Hold KPI counters at least 3 seconds.',
        MinBeatDurationSeconds: 4,
        MaxBeatDurationSeconds: 12,
      },
      MotionRules: [
        {
          ObjectClass: 'Headline',
          Easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          DurationMs: 420,
          Notes: 'Clean upward fade without overshoot.',
        },
      ],
      Keep: ['Editorial contrast >= 7:1'],
      Avoid: ['Floating drop shadows'],
      References: [],
      Sound: {
        SynthesizedMusic: { Mood: 'Calm', Bpm: 96, Key: 'C' },
        Notes: 'Soft tick on KPI settle.',
      },
    },
    Beats: [
      {
        Key: 'beat-1-hook',
        Label: 'Hook',
        StartSeconds: 0,
        EndSeconds: 10,
        EntryState: 'Logo reveal over dawn plaza',
        ExitState: 'Headline locked top-left',
        Purpose: 'Establish Q3 civic transit momentum',
        OnScreenText: ['ICF Q3 Civic Transit Briefing'],
        DataRefs: [],
        AssetRefs: ['icf-logo-primary', 'atrium-hero-still'],
        NarrationKey: 'line-1',
        LayoutNotes: { '16:9': 'Wide editorial split', '9:16': 'Stacked top title' },
      },
      {
        Key: 'beat-2-kpi',
        Label: 'Proof',
        StartSeconds: 10,
        EndSeconds: 22,
        EntryState: 'Headline shifts up',
        ExitState: 'Ridership KPI card settled',
        Purpose: 'Present audited ridership growth',
        OnScreenText: ['Ridership Growth: {kpi.ridership.delta}'],
        DataRefs: ['kpi.ridership.delta'],
        AssetRefs: [],
        NarrationKey: 'line-2',
        LayoutNotes: { '16:9': 'Two-column metric card', '9:16': 'Centered hero metric' },
      },
      {
        Key: 'beat-3-close',
        Label: 'Close',
        StartSeconds: 22,
        EndSeconds: 30,
        EntryState: 'Metric fades cleanly',
        ExitState: 'ICF lockup and provenance card',
        Purpose: 'Close with Q4 decision callout',
        OnScreenText: ['Q4 Corridor Allocation — Claire Dubois, ICF'],
        DataRefs: [],
        AssetRefs: ['icf-logo-primary'],
        NarrationKey: 'line-3',
        LayoutNotes: { '16:9': 'Centered end card', '9:16': 'Vertical end card' },
      },
    ],
    StateList: ['INTRO', 'KPI_REVEAL', 'CLOSE'],
    DataBindings: [
      {
        Key: 'kpi.ridership.delta',
        Source: {
          Kind: 'Query',
          QueryID: '99999999-9999-4999-8999-999999999999',
          Parameters: { quarter: '2026-Q3' },
        },
        Shape: 'Delta',
        Format: { Kind: 'Percent', Decimals: 1 },
        Label: 'Quarterly Ridership Growth',
      },
      {
        Key: 'table.cities.top',
        Source: {
          Kind: 'View',
          EntityName: 'ICF: Partner Cities',
          ExtraFilter: "Status='Active'",
          Fields: ['CityName', 'RidershipDelta'],
        },
        Shape: 'Table',
        Columns: [
          { Header: 'City' },
          { Header: 'Delta', Format: { Kind: 'Percent', Decimals: 1 } },
        ],
        Label: 'Top Partner Municipalities',
      },
    ],
    DataSnapshot: {
      FileID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      Inline: { 'kpi.ridership.delta': { Current: 18.4, Baseline: 15.6 } },
      AsOf: '2026-10-01T00:00:00.000Z',
      Sources: ['ICF Quarterly Transit Audit'],
    },
    Audio: {
      Narration: {
        Enabled: true,
        VoiceID: 'voice-icf-claire',
        Provider: 'ElevenLabs',
        Script: [
          {
            Key: 'line-1',
            BeatKey: 'beat-1-hook',
            Text: 'Welcome to the ICF Q3 transit impact briefing.',
            AudioFileID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            StartSeconds: 0.3,
            DurationSeconds: 8.8,
            PauseBeforeSeconds: 0.3,
            PauseAfterSeconds: 0.5,
          },
          {
            Key: 'line-2',
            BeatKey: 'beat-2-kpi',
            Text: 'Across 14 partner municipalities, ridership grew 18.4 percent.',
            AudioFileID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            StartSeconds: 10.2,
            DurationSeconds: 10.6,
            SpokenText: 'Across fourteen partner municipalities, ridership grew eighteen point four percent.',
          },
          {
            Key: 'line-3',
            BeatKey: 'beat-3-close',
            Text: 'Review the full corridor allocation memo before Thursday.',
            AudioFileID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            StartSeconds: 22.4,
            DurationSeconds: 6.5,
          },
        ],
      },
      Music: {
        Synthesized: { Mood: 'Calm', Bpm: 96, Key: 'C' },
        BeatGrid: [0, 2.5, 5, 10, 22, 30],
        GainDb: -16,
      },
      Cues: [
        {
          Key: 'cue-kpi-tick',
          TimestampSeconds: 11.5,
          Kind: 'Sfx',
          Synth: 'Tick',
          GainDb: -8,
          BeatKey: 'beat-2-kpi',
          Notes: 'Accent KPI settle',
        },
        {
          Key: 'cue-close-swell',
          TimestampSeconds: 28,
          Kind: 'MusicSwell',
          DurationSeconds: 2,
          GainDb: 3,
          BeatKey: 'beat-3-close',
        },
      ],
      Captions: 'Sidecar',
    },
    Render: {
      Renderer: 'HyperFrames',
      RendererVersion: '1.4.2',
      Fps: 30,
      Seed: 202609,
      Quality: 'standard',
    },
    Interaction: {
      Mode: 'ApproveStoryboard',
      MaxRepairRounds: 2,
    },
    Deliverables: {
      Formats: ['16:9', '9:16'],
      Poster: true,
      ContactSheets: true,
      Source: false,
      Captions: true,
    },
    Review: {
      Gates: [
        {
          Gate: 'G1',
          Status: 'Passed',
          EvidenceRefs: ['icf-logo-primary'],
          Timestamp: '2026-10-01T10:00:00.000Z',
        },
      ],
      Rounds: [],
      HumanReviewNotes: 'Reviewed by Claire Dubois.',
    },
    Output: {
      Videos: {
        '16:9': {
          Format: '16:9',
          FileID: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          MimeType: 'video/mp4',
          Width: 1920,
          Height: 1080,
          DurationSeconds: 30,
          FileSizeBytes: 8_420_000,
        },
      },
      PosterFileID: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      CaptionsFileID: '12121212-1212-4121-8121-121212121212',
      RenderMetadata: {
        Renderer: 'HyperFrames',
        RendererVersion: '1.4.2',
        Seed: 202609,
        Fps: 30,
        DurationByFormat: { '16:9': 30 },
        RenderedAt: '2026-10-01T10:15:00.000Z',
      },
      CriticRounds: 1,
    },
  };
}

describe('VideoGenerationSpec 1.0 <-> MediaProjectSpec lossless bidirectional compat', () => {
  it('round-trips a full VideoGenerationSpec 1.0 through MediaProjectSpec and Yjs with zero data loss', () => {
    const original = createIcfVideoGenerationSpec();
    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(original, {
      ProjectID: 'icf-q3-film',
      Timestamp: '2026-10-01T10:20:00.000Z',
    });

    expect(mediaSpec.MediaKind).toBe('video');
    expect(mediaSpec.SpecVersion).toBe('1.0');
    expect(ValidateMediaProjectSpec(mediaSpec).Valid).toBe(true);

    // Round-trip through canonical sorted-key JSON serialization & validation to prove full persistence fidelity
    const canonicalJson = CanonicalMediaProjectJson(mediaSpec);
    const parsed = ParseMediaProjectContent(canonicalJson) as VideoMediaProjectSpec | null;
    expect(parsed).not.toBeNull();

    const reconstructed = MediaProjectSpecToVideoGenerationSpec(parsed!);
    expect(reconstructed).toEqual(original);
  });

  it('recomputes VideoBeat StartSeconds/EndSeconds cleanly after CRDT OrderKey reordering', () => {
    const original = createIcfVideoGenerationSpec();
    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(original);

    // Move beat-3-close (8s) before beat-1-hook (10s)
    const hookOrder = mediaSpec.Video.BeatsById['beat-1-hook'].OrderKey;
    mediaSpec.Video.BeatsById['beat-3-close'].OrderKey = GenerateOrderKeyBetween(null, hookOrder);

    const reorderedVideo = MediaProjectSpecToVideoGenerationSpec(mediaSpec);
    expect(reorderedVideo.Beats.map((b) => [b.Key, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-3-close', 0, 8],
      ['beat-1-hook', 8, 18],
      ['beat-2-kpi', 18, 30],
    ]);
    // Narration line start timestamps shift cleanly with their owning beats
    expect(reorderedVideo.Audio.Narration?.Script.map((l) => [l.Key, l.StartSeconds])).toEqual([
      ['line-3', 0.4],
      ['line-1', 8.3],
      ['line-2', 18.2],
    ]);
    // Beat-bound audio cues also retime cleanly with their owning beats
    expect(reorderedVideo.Audio.Cues.map((c) => [c.Key, c.TimestampSeconds])).toEqual([
      ['cue-kpi-tick', 19.5],
      ['cue-close-swell', 6],
    ]);
  });

  it('retimes beat-bound audio cues on beat reorder and beat lengthening identically across timeline and export (F-4)', () => {
    const base = createIcfVideoGenerationSpec();
    base.Film.DurationSeconds = 15;
    base.Beats = [
      { ...base.Beats[0], Key: 'beat-a', Label: 'Beat A', StartSeconds: 0, EndSeconds: 5, NarrationKey: 'line-a' },
      { ...base.Beats[1], Key: 'beat-b', Label: 'Beat B', StartSeconds: 5, EndSeconds: 15, NarrationKey: 'line-b' },
    ];
    base.Audio.Narration!.Script = [
      { Key: 'line-a', BeatKey: 'beat-a', Text: 'Beat A narration', StartSeconds: 0.3, DurationSeconds: 4 },
      { Key: 'line-b', BeatKey: 'beat-b', Text: 'Beat B narration', StartSeconds: 5.3, DurationSeconds: 9 },
    ];
    base.Audio.Cues = [
      { Key: 'duck-b', Kind: 'MusicDuck', BeatKey: 'beat-b', TimestampSeconds: 5.3, DurationSeconds: 4, GainDb: -8 },
      { Key: 'sfx-a', Kind: 'Sfx', Synth: 'Tick', BeatKey: 'beat-a', TimestampSeconds: 1.0, GainDb: -6 },
      { Key: 'global-ambience-swell', Kind: 'MusicSwell', TimestampSeconds: 2.5, DurationSeconds: 1.5, GainDb: 2 },
    ];

    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(base);
    expect(ValidateMediaProjectSpec(mediaSpec).Valid).toBe(true);

    // Beat-bound tracks carry OffsetInBeatTicks (and no StartTicks); unanchored track keeps StartTicks
    expect(mediaSpec.Video.AudioTracksById['cue:duck-b'].OffsetInBeatTicks).toBe(300);
    expect(mediaSpec.Video.AudioTracksById['cue:duck-b'].StartTicks).toBeUndefined();
    expect(mediaSpec.Video.AudioTracksById['cue:sfx-a'].OffsetInBeatTicks).toBe(1_000);
    expect(mediaSpec.Video.AudioTracksById['cue:sfx-a'].StartTicks).toBeUndefined();
    expect(mediaSpec.Video.AudioTracksById['cue:global-ambience-swell'].StartTicks).toBe(2_500);
    expect(mediaSpec.Video.AudioTracksById['cue:global-ambience-swell'].OffsetInBeatTicks).toBeUndefined();

    // 1. Reorder: move Beat B before Beat A
    mediaSpec.Video.BeatsById['beat-b'] = ReorderMediaBeat(
      mediaSpec.Video.BeatsById['beat-b'],
      null,
      mediaSpec.Video.BeatsById['beat-a'].OrderKey,
    );

    const reorderedTimeline = ComputeMediaMasterTimeline(mediaSpec);
    const reorderedExport = MediaProjectSpecToVideoGenerationSpec(mediaSpec);

    expect(reorderedTimeline.Beats.map((b) => [b.BeatID, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-b', 0, 10],
      ['beat-a', 10, 15],
    ]);
    expect(reorderedTimeline.TracksById['cue:duck-b'].StartSeconds).toBe(0.3);
    expect(reorderedTimeline.TracksById['cue:sfx-a'].StartSeconds).toBe(11);
    expect(reorderedTimeline.TracksById['cue:global-ambience-swell'].StartSeconds).toBe(2.5);

    expect(reorderedExport.Audio.Narration?.Script.map((l) => [l.Key, l.StartSeconds])).toEqual([
      ['line-b', 0.3],
      ['line-a', 10.3],
    ]);
    expect(reorderedExport.Audio.Cues.map((c) => [c.Key, c.TimestampSeconds])).toEqual([
      ['duck-b', 0.3],
      ['sfx-a', 11],
      ['global-ambience-swell', 2.5],
    ]);

    // 2. Beat lengthening: lengthen Beat B from 10s to 14s (via narration overflow) -> Beat A shifts to 14-19s and sfx-a shifts to 15s
    mediaSpec.Video.LineMetaById['line-b'].DurationTicks = 13_700;
    const lengthenedTimeline = ComputeMediaMasterTimeline(mediaSpec);
    const lengthenedExport = MediaProjectSpecToVideoGenerationSpec(mediaSpec);

    expect(lengthenedTimeline.Beats.map((b) => [b.BeatID, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-b', 0, 14],
      ['beat-a', 14, 19],
    ]);
    expect(lengthenedTimeline.TracksById['cue:duck-b'].StartSeconds).toBe(0.3);
    expect(lengthenedTimeline.TracksById['cue:sfx-a'].StartSeconds).toBe(15);
    expect(lengthenedExport.Film.DurationSeconds).toBe(19);
    expect(lengthenedExport.Audio.Cues.map((c) => [c.Key, c.TimestampSeconds])).toEqual([
      ['duck-b', 0.3],
      ['sfx-a', 15],
      ['global-ambience-swell', 2.5],
    ]);
    const validation = ValidateVideoGenerationSpec(lengthenedExport);
    expect(validation.Errors.some((e) => e.Code === 'AudioCueOutsideTimeline')).toBe(false);
  });

  it('losslessly preserves SlottedModulesById, beat SlotValues, BrandKitVersionID, BrandConstraints, and RenditionsById across Media -> VideoGenerationSpec -> Media (F-7)', () => {
    const base = createIcfVideoGenerationSpec();
    base.Output!.Videos['9:16'] = {
      Format: '9:16',
      FileID: 'fefefefe-fefe-4fef-8fef-fefefefefefe',
      MimeType: 'video/mp4',
      Width: 1080,
      Height: 1920,
      DurationSeconds: 30,
      FileSizeBytes: 6_120_000,
    };
    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(base, {
      ProjectID: 'icf-slotted-video',
      Timestamp: '2026-10-01T12:00:00.000Z',
    });

    mediaSpec.BrandKitVersionID = 'bbbb1111-1111-4111-8111-111111111111';
    mediaSpec.Video.Brief.BrandConstraints = {
      PaletteHexes: ['#1e3a8a', '#0f766e'],
      TypographyMood: 'Editorial sans',
      LogoPlacementRules: 'Bottom right 48px',
    };
    mediaSpec.RenditionsById = {
      'ren-16x9': {
        RenditionID: 'ren-16x9',
        FileID: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        RecipeKey: 'video-16x9-final',
        Format: 'mp4',
        Width: 1920,
        Height: 1080,
        DurationTicks: 30_000,
        Status: 'Ready',
      },
    };
    mediaSpec.Video.SlottedModulesById = {
      'mod-kpi': {
        ModuleID: 'mod-kpi',
        BeatKey: 'beat-2-kpi',
        Name: 'ICF KPI Split Card',
        RuntimeHook: 'MJVideo.OnFrame',
        TemplateKind: 'kpi-chart',
        EntryFile: 'beats/beat-2-kpi.js',
        SlotSchema: [
          { Key: 'headline', Label: 'Headline', Type: 'text', Required: true, MaxLength: 80 },
          { Key: 'accentColor', Label: 'Accent', Type: 'color', DefaultValue: '#14b8a6' },
        ],
        SlotValues: {
          headline: 'Q3 Municipal Transit Ridership',
          accentColor: '#0f766e',
        },
      },
    };
    mediaSpec.Video.BeatsById['beat-2-kpi'].SlotModuleID = 'mod-kpi';
    mediaSpec.Video.BeatsById['beat-2-kpi'].SlotValues = {
      headline: 'Q3 Municipal Transit Ridership',
      accentColor: '#0f766e',
    };
    mediaSpec.Video.BeatsById['beat-2-kpi'].Notes = 'Reviewed by Claire Dubois.';

    expect(ValidateMediaProjectSpec(mediaSpec).Valid).toBe(true);

    // Export to VideoGenerationSpec 1.0 -> passes ValidateVideoGenerationSpec
    const exported = MediaProjectSpecToVideoGenerationSpec(mediaSpec);
    expect(exported.MediaExtensions?.BrandKitVersionID).toBe('bbbb1111-1111-4111-8111-111111111111');
    expect(exported.MediaExtensions?.SlottedModulesById?.['mod-kpi']?.SlotValues).toEqual({
      headline: 'Q3 Municipal Transit Ridership',
      accentColor: '#0f766e',
    });
    expect(exported.MediaExtensions?.BeatSlotsByKey?.['beat-2-kpi']).toEqual({
      SlotModuleID: 'mod-kpi',
      SlotValues: { headline: 'Q3 Municipal Transit Ridership', accentColor: '#0f766e' },
      Notes: 'Reviewed by Claire Dubois.',
    });
    expect(ValidateVideoGenerationSpec(exported).Valid).toBe(true);

    // Re-import back into MediaProjectSpec -> all Media fields return intact
    const reimported = VideoGenerationSpecToMediaProjectSpec(exported, {
      ProjectID: mediaSpec.ProjectID,
      Title: mediaSpec.Title,
      Timestamp: mediaSpec.CreatedAt,
    });
    expect(reimported.BrandKitVersionID).toBe(mediaSpec.BrandKitVersionID);
    expect(reimported.Video.SlottedModulesById).toEqual(mediaSpec.Video.SlottedModulesById);
    expect(reimported.Video.BeatsById['beat-2-kpi'].SlotModuleID).toBe('mod-kpi');
    expect(reimported.Video.BeatsById['beat-2-kpi'].SlotValues).toEqual(mediaSpec.Video.BeatsById['beat-2-kpi'].SlotValues);
    expect(reimported.Video.BeatsById['beat-2-kpi'].Notes).toBe('Reviewed by Claire Dubois.');
    expect(reimported.Video.Brief.BrandConstraints).toEqual(mediaSpec.Video.Brief.BrandConstraints);
    expect(reimported.RenditionsById).toEqual(mediaSpec.RenditionsById);
    expect(ValidateMediaProjectSpec(reimported).Valid).toBe(true);

    // Report soft-deleted tombstones via OnDroppedField callback
    const withTombstone = structuredClone(mediaSpec);
    withTombstone.Video.BeatsById['beat-3-close'].DeletedAt = '2026-10-01T13:00:00.000Z';
    const dropped: string[] = [];
    const tombstonedExport = MediaProjectSpecToVideoGenerationSpec(withTombstone, {
      OnDroppedField: (path) => dropped.push(path),
    });
    expect(dropped).toContain('Video.BeatsById.beat-3-close');
    expect(dropped).toContain('Video.LineMetaById.line-3');
    expect(tombstonedExport.Film.DurationSeconds).toBe(22);
    expect(ValidateVideoGenerationSpec(tombstonedExport).Valid).toBe(true);
  });

  it('omits orphaned narration and matches Film.DurationSeconds to timeline when a beat is soft-deleted or missing (F-1)', () => {
    const base = createIcfVideoGenerationSpec();
    base.Status = 'Storyboarded';
    base.Output = undefined;
    base.Film.DurationSeconds = 10;
    base.Beats = [
      { ...base.Beats[0], Key: 'b1', Label: 'Beat 1', StartSeconds: 0, EndSeconds: 5, NarrationKey: 'l1' },
      { ...base.Beats[1], Key: 'b2', Label: 'Beat 2', StartSeconds: 5, EndSeconds: 10, NarrationKey: 'l2' },
    ];
    base.Audio.Narration!.Script = [
      { Key: 'l1', BeatKey: 'b1', Text: 'First beat narration by Claire Dubois.', StartSeconds: 0.2, DurationSeconds: 4 },
      { Key: 'l2', BeatKey: 'b2', Text: 'Second beat narration slated for deletion.', StartSeconds: 5.2, DurationSeconds: 4 },
    ];
    base.Audio.Cues = [
      { Key: 'cue-b2', Kind: 'Sfx', Synth: 'Tick', BeatKey: 'b2', TimestampSeconds: 6, GainDb: -6 },
    ];

    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(base);
    mediaSpec.Video.BeatsById['b2'].DeletedAt = '2026-10-01T14:00:00.000Z';
    // Also add a line whose owning beat is completely missing
    mediaSpec.Video.NarrationLinesById['l-missing'] = 'Orphaned line referencing missing beat.';
    mediaSpec.Video.LineMetaById['l-missing'] = {
      LineID: 'l-missing',
      BeatID: 'b-nonexistent',
      OrderKey: GenerateOrderKeyBetween(mediaSpec.Video.LineMetaById['l2'].OrderKey, null),
      SpeakerID: 'narrator-primary',
      DurationTicks: 2_000,
    };

    expect(ValidateMediaProjectSpec(mediaSpec).Valid).toBe(true);
    const timeline = ComputeMediaMasterTimeline(mediaSpec);
    expect(timeline.Beats.map((b) => b.BeatID)).toEqual(['b1']);
    expect(timeline.Lines.map((l) => l.LineID)).toEqual(['l1']);
    expect(timeline.TotalDurationSeconds).toBe(5);

    const dropped: Array<{ Path: string; Reason: string }> = [];
    const exported = MediaProjectSpecToVideoGenerationSpec(mediaSpec, {
      OnDroppedField: (path, reason) => dropped.push({ Path: path, Reason: reason }),
    });

    expect(exported.Beats.map((b) => [b.Key, b.StartSeconds, b.EndSeconds])).toEqual([['b1', 0, 5]]);
    expect(exported.Film.DurationSeconds).toBe(5);
    expect(exported.Audio.Narration?.Script.map((l) => l.Key)).toEqual(['l1']);
    expect(exported.Audio.Cues).toEqual([]);
    expect(dropped.map((d) => d.Path)).toEqual(
      expect.arrayContaining([
        'Video.BeatsById.b2',
        'Video.LineMetaById.l2',
        'Video.LineMetaById.l-missing',
        'Video.AudioTracksById.cue:cue-b2',
      ]),
    );

    const validation = ValidateVideoGenerationSpec(exported);
    expect(validation.Errors.some((e) => e.Code === 'UnresolvedReferenceKey')).toBe(false);
    expect(validation.Errors.some((e) => e.Code === 'BeatsDurationMismatch')).toBe(false);
    expect(validation.Valid).toBe(true);
  });

  it('maps any non-"music-bed" active Kind "music" track without CueKind to Audio.Music and reports extra beds and ambience/voice-bed tracks (F-2)', () => {
    const base = createIcfVideoGenerationSpec();
    base.Status = 'Storyboarded';
    base.Output = undefined;
    base.Assets.Approved.push(
      {
        Key: 'bed',
        Kind: 'Music',
        FileID: 'abababab-abab-4bab-8bab-abababababab',
        Source: 'ICF Licensed Civic Theme',
        Provenance: 'BrandKit',
        Usage: 'Primary background music bed',
        MustUse: false,
      },
      {
        Key: 'bed-secondary',
        Kind: 'Music',
        FileID: 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
        Source: 'ICF Alternate Theme',
        Provenance: 'BrandKit',
        Usage: 'Secondary music bed',
        MustUse: false,
      },
    );
    base.Audio.Music = undefined;
    base.Audio.Cues = [];

    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(base);
    const k1 = GenerateOrderKeyBetween();
    const k2 = GenerateOrderKeyBetween(k1, null);
    const k3 = GenerateOrderKeyBetween(k2, null);
    const k4 = GenerateOrderKeyBetween(k3, null);
    const k5 = GenerateOrderKeyBetween(k4, null);

    mediaSpec.Video.AudioTracksById = {
      'trk-1': {
        TrackID: 'trk-1',
        OrderKey: k1,
        Kind: 'music',
        AssetKey: 'bed',
        StartTicks: 0,
        GainDb: -18,
      },
      'trk-2': {
        TrackID: 'trk-2',
        OrderKey: k2,
        Kind: 'music',
        AssetKey: 'bed-secondary',
        StartTicks: 0,
        GainDb: -20,
      },
      'trk-ambience': {
        TrackID: 'trk-ambience',
        OrderKey: k3,
        Kind: 'ambience',
        Label: 'Atrium Room Tone',
        StartTicks: 0,
        GainDb: -24,
      },
      'trk-voice-bed': {
        TrackID: 'trk-voice-bed',
        OrderKey: k4,
        Kind: 'voice-bed',
        Label: 'Choral Swell',
        StartTicks: 0,
        GainDb: -22,
      },
      'trk-duck': {
        TrackID: 'trk-duck',
        OrderKey: k5,
        Kind: 'music',
        CueKind: 'MusicDuck',
        Label: 'duck-hook',
        BeatID: 'beat-1-hook',
        OffsetInBeatTicks: 500,
        DurationTicks: 2_000,
        GainDb: -10,
      },
    };

    expect(ValidateMediaProjectSpec(mediaSpec).Valid).toBe(true);

    const dropped: Array<{ Path: string; Reason: string }> = [];
    const exported = MediaProjectSpecToVideoGenerationSpec(mediaSpec, {
      OnDroppedField: (path, reason) => dropped.push({ Path: path, Reason: reason }),
    });

    // First active music track without CueKind maps to Audio.Music regardless of TrackID
    expect(exported.Audio.Music).toEqual({
      AssetKey: 'bed',
      GainDb: -18,
    });
    // Only the explicit MusicDuck cue is emitted in Cues — never trk-1, trk-2, ambience, or voice-bed
    expect(exported.Audio.Cues).toHaveLength(1);
    expect(exported.Audio.Cues[0]).toMatchObject({
      Key: 'duck-hook',
      Kind: 'MusicDuck',
      TimestampSeconds: 0.5,
      DurationSeconds: 2,
      GainDb: -10,
      BeatKey: 'beat-1-hook',
    });
    expect(dropped.map((d) => d.Path)).toEqual([
      'Video.AudioTracksById.trk-2',
      'Video.AudioTracksById.trk-ambience',
      'Video.AudioTracksById.trk-voice-bed',
    ]);
    expect(ValidateVideoGenerationSpec(exported).Valid).toBe(true);
  });

  it('uses active replacement speaker instead of soft-deleted narrator-primary and reports dropped narrator (F-3)', () => {
    const base = createIcfVideoGenerationSpec();
    base.Status = 'Storyboarded';
    base.Output = undefined;
    base.Audio.Narration!.Provider = 'ElevenLabs';
    base.Audio.Narration!.VoiceID = 'OLD';

    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(base);
    // Tombstone narrator-primary and replace with active speaker 'claire'
    mediaSpec.Video.SpeakersById['narrator-primary'].DeletedAt = '2026-10-01T15:00:00.000Z';
    mediaSpec.Video.SpeakersById['claire'] = {
      SpeakerID: 'claire',
      Name: 'Claire Dubois',
      Role: 'Host',
      Provider: 'OpenAI',
      VoiceID: 'NEW',
    };
    for (const meta of Object.values(mediaSpec.Video.LineMetaById)) {
      meta.SpeakerID = 'claire';
    }

    expect(ValidateMediaProjectSpec(mediaSpec).Valid).toBe(true);

    const dropped: Array<{ Path: string; Reason: string }> = [];
    const exported = MediaProjectSpecToVideoGenerationSpec(mediaSpec, {
      OnDroppedField: (path, reason) => dropped.push({ Path: path, Reason: reason }),
    });

    expect(exported.Audio.Narration?.Provider).toBe('OpenAI');
    expect(exported.Audio.Narration?.VoiceID).toBe('NEW');
    expect(dropped.map((d) => d.Path)).toContain('Video.SpeakersById.narrator-primary');
    expect(ValidateVideoGenerationSpec(exported).Valid).toBe(true);

    // Also verify when narrator-primary is still active, active speaker referenced by active lines takes precedence
    const activeBoth = structuredClone(mediaSpec);
    activeBoth.Video.SpeakersById['narrator-primary'].DeletedAt = null;
    const droppedBoth: string[] = [];
    const exportedBoth = MediaProjectSpecToVideoGenerationSpec(activeBoth, {
      OnDroppedField: (path) => droppedBoth.push(path),
    });
    expect(exportedBoth.Audio.Narration?.Provider).toBe('OpenAI');
    expect(exportedBoth.Audio.Narration?.VoiceID).toBe('NEW');
    expect(droppedBoth).toContain('Video.SpeakersById.narrator-primary');

    // And when narrator-primary is tombstoned and lines still reference deleted ID, falls back to active speaker
    const staleLineSpeaker = structuredClone(mediaSpec);
    for (const meta of Object.values(staleLineSpeaker.Video.LineMetaById)) {
      meta.SpeakerID = 'narrator-primary';
    }
    const exportedFallback = MediaProjectSpecToVideoGenerationSpec(staleLineSpeaker);
    expect(exportedFallback.Audio.Narration?.Provider).toBe('OpenAI');
    expect(exportedFallback.Audio.Narration?.VoiceID).toBe('NEW');
  });

  it('keeps timeline, anchors, and export identical for gapped legacy specs, beat reorder, and narration overflow (F-3)', () => {
    // 1. Gapped legacy spec: A 0-5, B 6-11, C 11-16
    const gapped = createIcfVideoGenerationSpec();
    gapped.Film.DurationSeconds = 16;
    gapped.Beats = [
      { ...gapped.Beats[0], Key: 'beat-a', Label: 'A', StartSeconds: 0, EndSeconds: 5, NarrationKey: 'line-a' },
      { ...gapped.Beats[1], Key: 'beat-b', Label: 'B', StartSeconds: 6, EndSeconds: 11, NarrationKey: 'line-b' },
      { ...gapped.Beats[2], Key: 'beat-c', Label: 'C', StartSeconds: 11, EndSeconds: 16, NarrationKey: 'line-c' },
    ];
    gapped.Audio.Narration!.Script = [
      { Key: 'line-a', BeatKey: 'beat-a', Text: 'A', StartSeconds: 0.2, DurationSeconds: 4 },
      { Key: 'line-b', BeatKey: 'beat-b', Text: 'B', StartSeconds: 6.3, DurationSeconds: 4 },
      { Key: 'line-c', BeatKey: 'beat-c', Text: 'C', StartSeconds: 11.1, DurationSeconds: 4 },
    ];

    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(gapped);
    const timeline = ComputeMediaMasterTimeline(mediaSpec);
    const exported = MediaProjectSpecToVideoGenerationSpec(mediaSpec);

    expect(timeline.Beats.map((b) => [b.BeatID, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-a', 0, 5],
      ['beat-b', 6, 11],
      ['beat-c', 11, 16],
    ]);
    expect(exported.Beats.map((b) => [b.Key, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-a', 0, 5],
      ['beat-b', 6, 11],
      ['beat-c', 11, 16],
    ]);
    const anchorB = RecomputeTimelineAnchorSeconds(mediaSpec, {
      AnchorType: 'TimelineRange',
      BeatID: 'beat-b',
      StartOffsetTicks: 500,
      EndOffsetTicks: 1_500,
    });
    expect(anchorB.ComputedStartSec).toBe(6.5);
    expect(anchorB.ComputedEndSec).toBe(7.5);

    // 2. Move B first -> starts at 0s (satisfies legacy BeatsMustStartAtZero) in both timeline and export
    mediaSpec.Video.BeatsById['beat-b'].OrderKey = GenerateOrderKeyBetween(null, mediaSpec.Video.BeatsById['beat-a'].OrderKey);
    const reorderedTimeline = ComputeMediaMasterTimeline(mediaSpec);
    const reorderedExport = MediaProjectSpecToVideoGenerationSpec(mediaSpec);
    expect(reorderedTimeline.Beats.map((b) => [b.BeatID, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-b', 0, 5],
      ['beat-a', 5, 10],
      ['beat-c', 10, 15],
    ]);
    expect(reorderedExport.Beats.map((b) => [b.Key, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-b', 0, 5],
      ['beat-a', 5, 10],
      ['beat-c', 10, 15],
    ]);
    const legacyValidation = ValidateVideoGenerationSpec(reorderedExport);
    expect(legacyValidation.Errors.some((e) => e.Code === 'BeatsMustStartAtZero')).toBe(false);

    // 3. Narration overflow: 7s line inside a 5s beat expands beat-b to 7s identically in timeline, anchors, and export
    mediaSpec.Video.LineMetaById['line-b'].OffsetInBeatTicks = 0;
    mediaSpec.Video.LineMetaById['line-b'].DurationTicks = 7_000;
    const overflowTimeline = ComputeMediaMasterTimeline(mediaSpec);
    const overflowExport = MediaProjectSpecToVideoGenerationSpec(mediaSpec);
    const anchorA = RecomputeTimelineAnchorSeconds(mediaSpec, {
      AnchorType: 'TimelineRange',
      BeatID: 'beat-a',
      StartOffsetTicks: 0,
      EndOffsetTicks: 1_000,
    });
    expect(overflowTimeline.Beats.map((b) => [b.BeatID, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-b', 0, 7],
      ['beat-a', 7, 12],
      ['beat-c', 12, 17],
    ]);
    expect(overflowExport.Beats.map((b) => [b.Key, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-b', 0, 7],
      ['beat-a', 7, 12],
      ['beat-c', 12, 17],
    ]);
    expect(anchorA.ComputedStartSec).toBe(7);
    expect(anchorA.ComputedEndSec).toBe(8);
  });

  it('opens legacy VideoGenerationSpec with bare HTML/SVG tag names in Review defects cleanly through validation and Yjs (F-8)', () => {
    const withTagProse = createIcfVideoGenerationSpec();
    withTagProse.Review.Rounds = [
      {
        Round: 1,
        Timestamp: '2026-10-01T10:05:00.000Z',
        Summary: 'The <svg> chart overflows the <body> box.',
        Defects: [
          {
            Key: 'def-1',
            Timestamp: 12,
            Beat: 'beat-2-kpi',
            Format: '16:9',
            Severity: 'Major',
            Evidence: 'The <svg> bar chart overflows its <body> container due to <style> padding.',
            Fix: 'Tighten <svg> viewBox height and remove extra <style> margin; keep <script> clean.',
            Status: 'Fixed',
          },
        ],
      },
    ];

    const converted = VideoGenerationSpecToMediaProjectSpec(withTagProse);
    expect(ValidateMediaProjectSpec(converted).Valid).toBe(true);

    const yjsWrite = ValidateMediaProjectYjsRoundTrip(converted);
    expect(yjsWrite.Written).toBe(true);
    expect(yjsWrite.Errors).toEqual([]);

    const roundTripped = MediaProjectSpecToVideoGenerationSpec(converted);
    expect(roundTripped).toEqual(withTagProse);
  });

  it('strips legacy prohibited collaborative blobs (WordTimings, InlineBase64, Output.Source HTML) while notifying caller', () => {
    const legacy = createIcfVideoGenerationSpec();
    legacy.Audio.Narration!.Script[0].WordTimings = [
      { Word: 'Welcome', StartSeconds: 0.3, EndSeconds: 0.7 },
    ];
    legacy.Output!.Videos['16:9']!.InlineBase64 = 'AAAAIGZ0eXBpc29t';
    legacy.Output!.Source = {
      '16:9': {
        Format: '16:9',
        EntryFile: 'index.html',
        Files: { 'index.html': '<!DOCTYPE html><html><body>legacy</body></html>' },
        AssetKeys: ['icf-logo-primary'],
      },
    };

    const stripped: string[] = [];
    const converted = VideoGenerationSpecToMediaProjectSpec(legacy, {
      OnStrippedProhibitedField: (path) => stripped.push(path),
    });

    expect(stripped).toEqual([
      'Audio.Narration.Script[0].WordTimings',
      'Output.Videos.16:9.InlineBase64',
      'Output.Source',
    ]);
    expect(ValidateMediaProjectSpec(converted).Valid).toBe(true);
  });

  it('preserves exact imported timing verbatim on unedited VideoGenerationSpec 1.0 round-trips and recomputes only after a real timeline edit (F-2)', () => {
    // Case (a): Narration line l1 extends past beat 1 nominal end (0-6s, 6-12s; l1 start 0.3s, dur 6.5s)
    const caseA = createIcfVideoGenerationSpec();
    caseA.Status = 'Storyboarded';
    caseA.Output = undefined;
    caseA.Film.DurationSeconds = 12;
    caseA.Beats = [
      { ...caseA.Beats[0], Key: 'b1', Label: 'Beat 1', StartSeconds: 0, EndSeconds: 6, NarrationKey: 'l1' },
      { ...caseA.Beats[1], Key: 'b2', Label: 'Beat 2', StartSeconds: 6, EndSeconds: 12, NarrationKey: 'l2' },
    ];
    caseA.Audio.Narration!.Script = [
      { Key: 'l1', BeatKey: 'b1', Text: 'Claire Dubois opens the briefing.', StartSeconds: 0.3, DurationSeconds: 6.5 },
      { Key: 'l2', BeatKey: 'b2', Text: 'ICF transit corridors expanded.', StartSeconds: 6.3, DurationSeconds: 4.0 },
    ];
    caseA.Audio.Cues = [];
    expect(ValidateVideoGenerationSpec(caseA).Valid).toBe(true);

    const mediaA = VideoGenerationSpecToMediaProjectSpec(caseA);
    expect(ValidateMediaProjectSpec(mediaA).Valid).toBe(true);
    const droppedA: string[] = [];
    const exportedA = MediaProjectSpecToVideoGenerationSpec(mediaA, { OnDroppedField: (p) => droppedA.push(p) });
    expect(droppedA).toEqual([]);
    expect(exportedA).toEqual(caseA);

    // Also survives Yjs Y.Doc persistence round-trip with identical timing
    const yjsRoundTrip = ValidateMediaProjectYjsRoundTrip(mediaA);
    expect(yjsRoundTrip.Written).toBe(true);
    expect(yjsRoundTrip.RoundTrippedSpec).not.toBeNull();
    expect(MediaProjectSpecToVideoGenerationSpec(yjsRoundTrip.RoundTrippedSpec as VideoMediaProjectSpec)).toEqual(caseA);

    // Non-timeline edit (updating script prose) preserves existing imported timing
    const proseEditedA = structuredClone(mediaA);
    proseEditedA.Video.NarrationLinesById['l1'] = 'Claire Dubois opens the updated ICF briefing.';
    const proseExportA = MediaProjectSpecToVideoGenerationSpec(proseEditedA);
    expect(proseExportA.Film.DurationSeconds).toBe(12);
    expect(proseExportA.Beats.map((b) => [b.StartSeconds, b.EndSeconds])).toEqual([
      [0, 6],
      [6, 12],
    ]);
    expect(proseExportA.Audio.Narration?.Script.map((l) => l.StartSeconds)).toEqual([0.3, 6.3]);

    // Real timeline edit (lengthening beat 1) invalidates snapshot and recomputes through ComputeMediaMasterTimeline
    const retimedA = structuredClone(mediaA);
    retimedA.Video.BeatsById['b1'].DurationTicks = 8_000;
    const retimedExportA = MediaProjectSpecToVideoGenerationSpec(retimedA);
    expect(retimedExportA.Film.DurationSeconds).toBe(14);
    expect(retimedExportA.Beats.map((b) => [b.StartSeconds, b.EndSeconds])).toEqual([
      [0, 8],
      [8, 14],
    ]);
    expect(retimedExportA.Audio.Narration?.Script.map((l) => l.StartSeconds)).toEqual([0.3, 8.3]);

    // Case (b): Narration line with StartSeconds 0.3 and PauseBeforeSeconds 1
    const caseB = createIcfVideoGenerationSpec();
    caseB.Status = 'Storyboarded';
    caseB.Output = undefined;
    caseB.Film.DurationSeconds = 10;
    caseB.Beats = [
      { ...caseB.Beats[0], Key: 'b1', Label: 'Beat 1', StartSeconds: 0, EndSeconds: 10, NarrationKey: 'l1' },
    ];
    caseB.Audio.Narration!.Script = [
      {
        Key: 'l1',
        BeatKey: 'b1',
        Text: 'Briefing line with lead-in pause.',
        StartSeconds: 0.3,
        PauseBeforeSeconds: 1,
        DurationSeconds: 4,
      },
    ];
    caseB.Audio.Cues = [];
    expect(ValidateVideoGenerationSpec(caseB).Valid).toBe(true);

    const mediaB = VideoGenerationSpecToMediaProjectSpec(caseB);
    expect(MediaProjectSpecToVideoGenerationSpec(mediaB)).toEqual(caseB);

    // Case (c): 12 beats each overlapping by 0.04s (inside ±0.05s tolerance) spanning 60s total
    const caseC = createIcfVideoGenerationSpec();
    caseC.Status = 'Storyboarded';
    caseC.Output = undefined;
    caseC.Film.DurationSeconds = 60;
    caseC.Beats = Array.from({ length: 12 }, (_, idx) => {
      const start = idx * 5;
      const end = idx < 11 ? start + 5.04 : 60;
      return {
        ...caseC.Beats[0],
        Key: `beat-${idx + 1}`,
        Label: `Beat ${idx + 1}`,
        StartSeconds: start,
        EndSeconds: end,
        DataRefs: [],
        AssetRefs: [],
        NarrationKey: `line-${idx + 1}`,
      };
    });
    caseC.Audio.Narration!.Script = caseC.Beats.map((b, idx) => ({
      Key: `line-${idx + 1}`,
      BeatKey: b.Key,
      Text: `ICF update segment ${idx + 1}.`,
      StartSeconds: b.StartSeconds + 0.2,
      DurationSeconds: 4,
    }));
    caseC.Audio.Cues = [];
    expect(ValidateVideoGenerationSpec(caseC).Valid).toBe(true);

    const mediaC = VideoGenerationSpecToMediaProjectSpec(caseC);
    const exportedC = MediaProjectSpecToVideoGenerationSpec(mediaC);
    expect(exportedC).toEqual(caseC);
    expect(exportedC.Film.DurationSeconds).toBe(60);
  });

  it('disambiguates colliding keys across audio cues, assets, data bindings, beats, and narration lines and restores original Keys on export (F-3)', () => {
    // 1. Reproduced cue collision: two Sfx cues sharing Key 'c' (Click at 1s, Tick at 2s)
    const cueCollisionSpec = createIcfVideoGenerationSpec();
    cueCollisionSpec.Status = 'Storyboarded';
    cueCollisionSpec.Output = undefined;
    cueCollisionSpec.Audio.Cues = [
      { Key: 'c', TimestampSeconds: 1, Kind: 'Sfx', Synth: 'Click' },
      { Key: 'c', TimestampSeconds: 2, Kind: 'Sfx', Synth: 'Tick' },
    ];
    expect(ValidateVideoGenerationSpec(cueCollisionSpec).Valid).toBe(true);

    const cueCollisions: Array<{ Path: string; Key: string; AssignedId: string }> = [];
    const cueMedia = VideoGenerationSpecToMediaProjectSpec(cueCollisionSpec, {
      OnKeyCollision: (path, key, assignedId) => cueCollisions.push({ Path: path, Key: key, AssignedId: assignedId }),
    });
    expect(ValidateMediaProjectSpec(cueMedia).Valid).toBe(true);
    expect(cueCollisions).toEqual([{ Path: 'Audio.Cues[1].Key', Key: 'c', AssignedId: 'cue:c#2' }]);
    expect(Object.keys(cueMedia.Video.AudioTracksById)).toEqual(expect.arrayContaining(['cue:c', 'cue:c#2']));

    const cueRoundTrip = MediaProjectSpecToVideoGenerationSpec(cueMedia);
    expect(cueRoundTrip).toEqual(cueCollisionSpec);
    expect(cueRoundTrip.Audio.Cues).toEqual([
      { Key: 'c', TimestampSeconds: 1, Kind: 'Sfx', Synth: 'Click' },
      { Key: 'c', TimestampSeconds: 2, Kind: 'Sfx', Synth: 'Tick' },
    ]);

    // 2. Duplicate keys across Assets.Approved, DataBindings, Beats, and Audio.Narration.Script
    const multiCollision = createIcfVideoGenerationSpec();
    multiCollision.Status = 'Storyboarded';
    multiCollision.Output = undefined;
    multiCollision.Assets.Approved.push({
      ...multiCollision.Assets.Approved[0],
      Source: 'ICF Alternate Wordmark Variant',
    });
    multiCollision.DataBindings.push({
      ...multiCollision.DataBindings[0],
      Label: 'Duplicate KPI Binding Entry',
    });
    multiCollision.Film.DurationSeconds = 20;
    multiCollision.Beats = [
      { ...multiCollision.Beats[0], Key: 'dup-beat', Label: 'First Beat', StartSeconds: 0, EndSeconds: 10, NarrationKey: 'dup-line' },
      { ...multiCollision.Beats[0], Key: 'dup-beat', Label: 'Second Beat', StartSeconds: 10, EndSeconds: 20, NarrationKey: 'dup-line' },
    ];
    multiCollision.Audio.Narration!.Script = [
      { Key: 'dup-line', BeatKey: 'dup-beat', Text: 'First line text.', StartSeconds: 0.3, DurationSeconds: 4 },
      { Key: 'dup-line', BeatKey: 'dup-beat', Text: 'Second line text.', StartSeconds: 10.3, DurationSeconds: 4 },
    ];
    multiCollision.Audio.Cues = [];

    const allCollisions: Array<{ Path: string; Key: string; AssignedId: string }> = [];
    const multiMedia = VideoGenerationSpecToMediaProjectSpec(multiCollision, {
      OnKeyCollision: (path, key, assignedId) => allCollisions.push({ Path: path, Key: key, AssignedId: assignedId }),
    });
    expect(ValidateMediaProjectSpec(multiMedia).Valid).toBe(true);
    expect(allCollisions.map((c) => [c.Path, c.AssignedId])).toEqual([
      ['Assets.Approved[2].Key', 'icf-logo-primary#2'],
      ['DataBindings[2].Key', 'kpi.ridership.delta#2'],
      ['Beats[1].Key', 'dup-beat#2'],
      ['Audio.Narration.Script[1].Key', 'dup-line#2'],
    ]);

    const multiRoundTrip = MediaProjectSpecToVideoGenerationSpec(multiMedia);
    expect(multiRoundTrip).toEqual(multiCollision);
  });

  it('reports tombstoned sources, data bindings, and renditions and filters dangling beat/music/cue/style/asset references on export (F-4)', () => {
    const base = createIcfVideoGenerationSpec();
    base.Status = 'Storyboarded';
    base.Output = undefined;
    base.Assets.Required[0].MustUse = false;
    base.Assets.Approved.push(
      {
        Key: 'font-icf-sans',
        Kind: 'Font',
        FileID: '13131313-1313-4131-8131-131313131313',
        Source: 'ICF Sans Regular',
        Provenance: 'BrandKit',
        Usage: 'Body typeface',
        MustUse: false,
      },
      {
        Key: 'music-licensed',
        Kind: 'Music',
        FileID: '14141414-1414-4141-8141-141414141414',
        Source: 'ICF Civic Suite Track',
        Provenance: 'BrandKit',
        Usage: 'Background bed',
        MustUse: false,
      },
      {
        Key: 'sfx-chime-file',
        Kind: 'SoundEffect',
        FileID: '15151515-1515-4151-8151-151515151515',
        Source: 'ICF Bell File',
        Provenance: 'BrandKit',
        Usage: 'Closing chime',
        MustUse: false,
      },
    );
    base.Style.Typography[0].FontAssetKey = 'font-icf-sans';
    // Beat 2 has no placeholder so filtering DataRefs leaves OnScreenText valid too
    base.Beats[1].OnScreenText = ['Ridership expanded across partner municipalities'];
    base.Audio.Music = {
      AssetKey: 'music-licensed',
      Synthesized: { Mood: 'Calm', Bpm: 96, Key: 'C' },
      GainDb: -16,
    };
    base.Audio.Cues = [
      { Key: 'cue-file-only', TimestampSeconds: 12, Kind: 'Sfx', AssetKey: 'sfx-chime-file', BeatKey: 'beat-2-kpi' },
      { Key: 'cue-with-synth', TimestampSeconds: 15, Kind: 'Sfx', AssetKey: 'sfx-chime-file', Synth: 'Chime', BeatKey: 'beat-2-kpi' },
    ];
    expect(ValidateVideoGenerationSpec(base).Valid).toBe(true);

    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(base);
    mediaSpec.RenditionsById = {
      'ren-deleted': {
        RenditionID: 'ren-deleted',
        FileID: '16161616-1616-4161-8161-161616161616',
        Format: 'mp4',
        DeletedAt: '2026-10-01T16:00:00.000Z',
      },
    };
    // Tombstone logo source, font source, music source, sfx source, and KPI data binding
    mediaSpec.SourcesById['icf-logo-primary'].DeletedAt = '2026-10-01T16:00:00.000Z';
    mediaSpec.SourcesById['font-icf-sans'].DeletedAt = '2026-10-01T16:00:00.000Z';
    mediaSpec.SourcesById['music-licensed'].DeletedAt = '2026-10-01T16:00:00.000Z';
    mediaSpec.SourcesById['sfx-chime-file'].DeletedAt = '2026-10-01T16:00:00.000Z';
    mediaSpec.DataBindingsById['kpi.ridership.delta'].DeletedAt = '2026-10-01T16:00:00.000Z';

    expect(ValidateMediaProjectSpec(mediaSpec).Valid).toBe(true);

    const dropped: string[] = [];
    const exported = MediaProjectSpecToVideoGenerationSpec(mediaSpec, {
      OnDroppedField: (path) => dropped.push(path),
    });

    // All tombstones reported
    expect(dropped).toEqual(
      expect.arrayContaining([
        'SourcesById.icf-logo-primary',
        'SourcesById.font-icf-sans',
        'SourcesById.music-licensed',
        'SourcesById.sfx-chime-file',
        'DataBindingsById.kpi.ridership.delta',
        'RenditionsById.ren-deleted',
        'Video.BeatsById.beat-1-hook.AssetRefs[0]',
        'Video.BeatsById.beat-3-close.AssetRefs[0]',
        'Video.BeatsById.beat-2-kpi.DataRefs[0]',
        'Video.AssetsMeta.Required[0].SatisfiedByAssetKey',
        'Video.AssetsMeta.Generate[0].ReferenceKeys[0]',
        'Video.Style.Typography[0].FontAssetKey',
        'Video.AudioTracksById.music-bed.AssetKey',
        'Video.AudioTracksById.cue:cue-file-only',
        'Video.AudioTracksById.cue:cue-with-synth.AssetKey',
      ]),
    );

    // Dangling references stripped cleanly
    expect(exported.Beats[0].AssetRefs).toEqual(['atrium-hero-still']);
    expect(exported.Beats[1].DataRefs).toEqual([]);
    expect(exported.Beats[2].AssetRefs).toEqual([]);
    expect(exported.Style.Typography[0].FontAssetKey).toBeUndefined();
    expect(exported.Audio.Music).toEqual({ Synthesized: { Mood: 'Calm', Bpm: 96, Key: 'C' }, GainDb: -16 });
    expect(exported.Audio.Cues).toEqual([
      { Key: 'cue-with-synth', TimestampSeconds: 15, Kind: 'Sfx', Synth: 'Chime', BeatKey: 'beat-2-kpi' },
    ]);

    const validation = ValidateVideoGenerationSpec(exported);
    expect(validation.Errors.some((e) => e.Code === 'UnresolvedReferenceKey')).toBe(false);
    expect(validation.Valid).toBe(true);

    // Also verify a music bed with ONLY a tombstoned AssetKey (no SynthesizedMusic) is omitted cleanly
    const musicOnlySpec = structuredClone(mediaSpec);
    delete musicOnlySpec.Video.AudioTracksById['music-bed'].SynthesizedMusic;
    const droppedMusicOnly: string[] = [];
    const exportedMusicOnly = MediaProjectSpecToVideoGenerationSpec(musicOnlySpec, {
      OnDroppedField: (path) => droppedMusicOnly.push(path),
    });
    expect(exportedMusicOnly.Audio.Music).toBeUndefined();
    expect(droppedMusicOnly).toContain('Video.AudioTracksById.music-bed');
    expect(ValidateVideoGenerationSpec(exportedMusicOnly).Valid).toBe(true);
  });
});

describe('Per-beat SlottedBeatModuleSpec and Video Studio Brand Kit Policy', () => {
  it('validates per-beat slotted module schemas, types, ranges, enums, and rejects HTML/base64', () => {
    const validModule: SlottedBeatModuleSpec = {
      ModuleID: 'mod-beat-2-kpi',
      BeatKey: 'beat-2-kpi',
      Name: 'ICF KPI Split Card',
      RuntimeHook: 'MJVideo.OnFrame',
      TemplateKind: 'kpi-chart',
      EntryFile: 'beats/beat-2-kpi.js',
      SlotSchema: [
        { Key: 'headline', Label: 'Headline', Type: 'text', Required: true, MaxLength: 60 },
        { Key: 'metricBinding', Label: 'Metric', Type: 'data-binding', Required: true },
        { Key: 'accentColor', Label: 'Accent Color', Type: 'color', DefaultValue: '#0f766e' },
        { Key: 'holdSeconds', Label: 'Hold Seconds', Type: 'number', Min: 1, Max: 10 },
        { Key: 'layoutVariant', Label: 'Layout', Type: 'enum', AllowedValues: ['split', 'centered'] },
        { Key: 'showSourceBadge', Label: 'Show Source', Type: 'boolean' },
      ],
      SlotValues: {
        headline: 'Q3 Ridership Growth',
        metricBinding: 'kpi.ridership.delta',
        holdSeconds: 4,
        layoutVariant: 'split',
        showSourceBadge: true,
      },
    };
    expect(ValidateSlottedBeatModule(validModule)).toEqual([]);

    const invalidModule: SlottedBeatModuleSpec = {
      ...validModule,
      SlotValues: {
        headline: '<script>evil()</script>',
        metricBinding: '',
        accentColor: 'data:image/png;base64,AAAA',
        holdSeconds: 42,
        layoutVariant: 'diagonal',
        showSourceBadge: 'yes' as unknown as boolean,
      },
    };
    const errors = ValidateSlottedBeatModule(invalidModule);
    expect(errors.length).toBeGreaterThanOrEqual(5);
    expect(errors.some((e) => e.includes('raw HTML'))).toBe(true);
    expect(errors.some((e) => e.includes('required'))).toBe(true);
    expect(errors.some((e) => e.includes('base64'))).toBe(true);
    expect(errors.some((e) => e.includes('exceeds Max'))).toBe(true);
    expect(errors.some((e) => e.includes('AllowedValues'))).toBe(true);
  });

  it('re-uses ResolveMediaBrandKitPolicy for 0/1/N/pinned kits and builds WCAG AA neutral style guide', () => {
    const kitA: MediaBrandKitCandidate = {
      Status: 'Active',
      BrandKit: { ID: '11111111-1111-4111-8111-111111111111', Name: 'ICF Primary' },
    };
    const kitB: MediaBrandKitCandidate = {
      Status: 'Active',
      BrandKit: { ID: '22222222-2222-4222-8222-222222222222', Name: 'ICF Summit' },
    };

    const fallback = ResolveVideoStudioBrandKitPolicy([]);
    expect(fallback.Mode).toBe('neutral-fallback');
    if (fallback.Mode === 'neutral-fallback') {
      expect(VerifyThemeWcagAA(fallback.Theme).Passed).toBe(true);
    }

    expect(ResolveVideoStudioBrandKitPolicy([kitA]).Mode).toBe('auto-applied');
    expect(ResolveVideoStudioBrandKitPolicy([kitA, kitB]).Mode).toBe('selection-required');
    expect(ResolveVideoStudioBrandKitPolicy([kitA, kitB], kitB.BrandKit.ID).Mode).toBe('pinned');

    const neutralGuide = BuildNeutralVideoStyleGuide();
    expect(neutralGuide.Palette.length).toBeGreaterThanOrEqual(6);
    expect(neutralGuide.Typography.some((t) => t.Role === 'Headline')).toBe(true);
  });

  it('keeps nudged and newly added cues aligned with preserved beat spans and anchors on overrun imports (F-1 & F-2)', () => {
    const base = createIcfVideoGenerationSpec();
    const overrunSpec: VideoGenerationSpec = {
      ...base,
      Status: 'Storyboarded',
      Output: undefined,
      Film: {
        ...base.Film,
        DurationSeconds: 12,
      },
      Beats: [
        {
          ...base.Beats[0],
          Key: 'b1',
          StartSeconds: 0,
          EndSeconds: 6,
          NarrationKey: 'l1',
        },
        {
          ...base.Beats[1],
          Key: 'b2',
          StartSeconds: 6,
          EndSeconds: 12,
          NarrationKey: undefined,
        },
      ],
      Audio: {
        ...base.Audio,
        Narration: {
          Enabled: true,
          VoiceID: 'claire-dubois-en',
          Provider: 'ElevenLabs',
          Script: [
            {
              Key: 'l1',
              BeatKey: 'b1',
              Text: 'ICF Q3 ridership rose strongly across every regional corridor.',
              StartSeconds: 0.3,
              DurationSeconds: 7,
            },
          ],
        },
        Cues: [
          {
            Key: 'c1',
            Kind: 'Sfx',
            Synth: 'Chime',
            BeatKey: 'b2',
            TimestampSeconds: 6,
            DurationSeconds: 0.4,
            GainDb: -10,
          },
        ],
      },
      Review: { Gates: [], Rounds: [] },
    };

    const initialValidation = ValidateVideoGenerationSpec(overrunSpec);
    expect(initialValidation.Errors).toEqual([]);
    expect(initialValidation.Valid).toBe(true);

    // Unedited import round-trip + anchor parity (F-2)
    const imported = VideoGenerationSpecToMediaProjectSpec(overrunSpec);
    const uneditedExport = MediaProjectSpecToVideoGenerationSpec(imported);
    expect(uneditedExport).toEqual(overrunSpec);

    const timeline = ComputeMediaMasterTimeline(imported);
    expect(timeline.BeatsById['b2'].StartSeconds).toBe(6);
    expect(timeline.TotalDurationSeconds).toBe(12);

    const anchor = RecomputeTimelineAnchorSeconds(imported, {
      AnchorType: 'TimelineRange',
      BeatID: 'b2',
      StartOffsetTicks: 0,
      EndOffsetTicks: 1000,
    });
    expect(anchor.ComputedStartSec).toBe(6);
    expect(anchor.ComputedEndSec).toBe(7);
    expect(anchor.ComputedStartSec).toBe(uneditedExport.Beats[1].StartSeconds);

    // Nudging an existing cue on b2 by 1ms keeps it on preserved b2 (6.001s), not recomputed 7.301s (F-1)
    const nudged = structuredClone(imported);
    const cueTrack = Object.values(nudged.Video.AudioTracksById).find((t) => t.Kind === 'sfx');
    expect(cueTrack).toBeDefined();
    cueTrack!.OffsetInBeatTicks = 1;
    const nudgedExport = MediaProjectSpecToVideoGenerationSpec(nudged);
    expect(nudgedExport.Beats[1].StartSeconds).toBe(6);
    expect(nudgedExport.Audio.Cues[0].TimestampSeconds).toBeCloseTo(6.001, 5);
    expect(ValidateVideoGenerationSpec(nudgedExport).Errors).toEqual([]);

    // Adding new cues on b2 at offset 0 and offset 6000 stays strictly inside preserved 6s-12s beat span
    const withAddedCues = structuredClone(imported);
    withAddedCues.Video.AudioTracksById['cue_new_start'] = {
      TrackID: 'cue_new_start',
      OrderKey: GenerateOrderKeyBetween(cueTrack!.OrderKey, null),
      Kind: 'sfx',
      CueKind: 'Sfx',
      SynthKind: 'Whoosh',
      BeatID: 'b2',
      OffsetInBeatTicks: 0,
      DurationTicks: 300,
      GainDb: -12,
    };
    withAddedCues.Video.AudioTracksById['cue_new_end'] = {
      TrackID: 'cue_new_end',
      OrderKey: GenerateOrderKeyBetween(withAddedCues.Video.AudioTracksById['cue_new_start'].OrderKey, null),
      Kind: 'sfx',
      CueKind: 'Sfx',
      SynthKind: 'Impact',
      BeatID: 'b2',
      OffsetInBeatTicks: 6000,
      DurationTicks: 200,
      GainDb: -12,
    };
    const addedExport = MediaProjectSpecToVideoGenerationSpec(withAddedCues);
    expect(addedExport.Audio.Cues.map((c) => c.TimestampSeconds)).toEqual([6, 6, 12]);
    expect(ValidateVideoGenerationSpec(addedExport).Errors).toEqual([]);
  });

  it('preserves slot bindings and notes on duplicate-key beats across round-trip and reorder (F-3)', () => {
    const base = createIcfVideoGenerationSpec();
    const dupSpec: VideoGenerationSpec = {
      ...base,
      Status: 'Storyboarded',
      Output: undefined,
      Film: {
        ...base.Film,
        DurationSeconds: 12,
      },
      Beats: [
        { ...base.Beats[0], Key: 'b1', Label: 'First B1', StartSeconds: 0, EndSeconds: 6, NarrationKey: undefined },
        { ...base.Beats[1], Key: 'b1', Label: 'Second B1', StartSeconds: 6, EndSeconds: 12, NarrationKey: undefined },
      ],
      Audio: {
        ...base.Audio,
        Narration: {
          Enabled: false,
          VoiceID: '',
          Provider: '',
          Script: [],
        },
        Cues: [],
      },
      Review: { Gates: [], Rounds: [] },
    };
    const dupValidation = ValidateVideoGenerationSpec(dupSpec);
    expect(dupValidation.Errors).toEqual([]);
    expect(dupValidation.Valid).toBe(true);

    const collisions: string[] = [];
    const imported = VideoGenerationSpecToMediaProjectSpec(dupSpec, {
      OnKeyCollision: (_path, _orig, assigned) => collisions.push(assigned),
    });
    expect(collisions).toEqual(['b1#2']);

    imported.Video.BeatsById['b1'].SlotModuleID = 'mod_first';
    imported.Video.BeatsById['b1'].SlotValues = { headline: 'First Headline' };
    imported.Video.BeatsById['b1'].Notes = 'Note on first b1';
    imported.Video.BeatsById['b1#2'].SlotModuleID = 'mod_second';
    imported.Video.BeatsById['b1#2'].SlotValues = { headline: 'Second Headline' };
    imported.Video.BeatsById['b1#2'].Notes = 'Note on second b1';

    const exported = MediaProjectSpecToVideoGenerationSpec(imported);
    expect(exported.MediaExtensions?.BeatSlotsByKey?.['b1']?.SlotValues).toEqual({ headline: 'First Headline' });
    expect(exported.MediaExtensions?.BeatSlotsByKey?.['b1#2']?.SlotValues).toEqual({ headline: 'Second Headline' });

    const reimported = VideoGenerationSpecToMediaProjectSpec(exported);
    expect(reimported.Video.BeatsById['b1'].SlotModuleID).toBe('mod_first');
    expect(reimported.Video.BeatsById['b1'].SlotValues).toEqual({ headline: 'First Headline' });
    expect(reimported.Video.BeatsById['b1'].Notes).toBe('Note on first b1');
    expect(reimported.Video.BeatsById['b1#2'].SlotModuleID).toBe('mod_second');
    expect(reimported.Video.BeatsById['b1#2'].SlotValues).toEqual({ headline: 'Second Headline' });
    expect(reimported.Video.BeatsById['b1#2'].Notes).toBe('Note on second b1');

    // Reorder b1#2 before b1, export, and verify re-import restores each beat's slot values in the new order
    const reordered = structuredClone(reimported);
    reordered.Video.BeatsById['b1#2'] = ReorderMediaBeat(
      reordered.Video.BeatsById['b1#2'],
      null,
      reordered.Video.BeatsById['b1'].OrderKey,
    );
    const reorderedExport = MediaProjectSpecToVideoGenerationSpec(reordered);
    expect(reorderedExport.Beats[0].Label).toBe('Second B1');
    expect(reorderedExport.Beats[1].Label).toBe('First B1');
    const reorderedReimport = VideoGenerationSpecToMediaProjectSpec(reorderedExport);
    expect(reorderedReimport.Video.BeatsById['b1'].Label).toBe('Second B1');
    expect(reorderedReimport.Video.BeatsById['b1'].SlotValues).toEqual({ headline: 'Second Headline' });
    expect(reorderedReimport.Video.BeatsById['b1'].Notes).toBe('Note on second b1');
    expect(reorderedReimport.Video.BeatsById['b1#2'].Label).toBe('First B1');
    expect(reorderedReimport.Video.BeatsById['b1#2'].SlotValues).toEqual({ headline: 'First Headline' });
    expect(reorderedReimport.Video.BeatsById['b1#2'].Notes).toBe('Note on first b1');
  });

  it('preserves exact sub-millisecond timing across unedited VideoGenerationSpec 1.0 round-trip and recomputes on edit (F-6)', () => {
    const base = createIcfVideoGenerationSpec();
    const fractionalSpec: VideoGenerationSpec = {
      ...base,
      Status: 'Storyboarded',
      Output: undefined,
      Film: {
        ...base.Film,
        DurationSeconds: 10.0004,
      },
      Beats: [
        {
          ...base.Beats[0],
          Key: 'b1',
          Label: 'Opening Third',
          StartSeconds: 0,
          EndSeconds: 3.33333,
          NarrationKey: 'l1',
        },
        {
          ...base.Beats[1],
          Key: 'b2',
          Label: 'Middle Third',
          StartSeconds: 3.33333,
          EndSeconds: 6.66667,
          NarrationKey: 'l2',
        },
        {
          ...base.Beats[2],
          Key: 'b3',
          Label: 'Closing Third',
          StartSeconds: 6.66667,
          EndSeconds: 10.0004,
          NarrationKey: undefined,
        },
      ],
      Audio: {
        ...base.Audio,
        Narration: {
          Enabled: true,
          VoiceID: 'voice-icf-claire',
          Provider: 'ElevenLabs',
          Script: [
            {
              Key: 'l1',
              BeatKey: 'b1',
              Text: 'ICF Q3 fractional timing check.',
              StartSeconds: 0.12345,
              DurationSeconds: 2.98765,
              PauseBeforeSeconds: 0.12345,
              PauseAfterSeconds: 0.11111,
            },
            {
              Key: 'l2',
              BeatKey: 'b2',
              Text: 'Second beat narration by Claire Dubois.',
              StartSeconds: 3.45678,
              DurationSeconds: 3.12345,
            },
          ],
        },
        Music: {
          Synthesized: { Mood: 'Calm', Bpm: 118, Key: 'C' },
          BeatGrid: [0, 0.508474576, 1.016949153, 1.525423729, 2.033898305],
          GainDb: -16,
        },
        Cues: [
          {
            Key: 'cue-subms',
            Kind: 'Sfx',
            Synth: 'Tick',
            BeatKey: 'b2',
            TimestampSeconds: 4.56789,
            DurationSeconds: 0.87654,
            GainDb: -8,
          },
        ],
        Captions: 'Sidecar',
      },
      Review: { Gates: [], Rounds: [] },
    };

    expect(ValidateVideoGenerationSpec(fractionalSpec).Errors).toEqual([]);

    // 1. Unedited round-trip through MediaProjectSpec AND Yjs preserves every sub-ms value verbatim
    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(fractionalSpec);
    expect(ValidateMediaProjectSpec(mediaSpec).Valid).toBe(true);
    const yjsRoundTrip = ValidateMediaProjectYjsRoundTrip(mediaSpec);
    expect(yjsRoundTrip.Written).toBe(true);

    const exported = MediaProjectSpecToVideoGenerationSpec(yjsRoundTrip.RoundTrippedSpec as VideoMediaProjectSpec);
    expect(exported).toEqual(fractionalSpec);
    expect(exported.Film.DurationSeconds).toBe(10.0004);
    expect(exported.Beats[0].EndSeconds).toBe(3.33333);
    expect(exported.Audio.Narration?.Script[0].DurationSeconds).toBe(2.98765);
    expect(exported.Audio.Music?.BeatGrid).toEqual([0, 0.508474576, 1.016949153, 1.525423729, 2.033898305]);
    expect(exported.Audio.Cues[0].TimestampSeconds).toBe(4.56789);
    expect(exported.Audio.Cues[0].DurationSeconds).toBe(0.87654);

    // 2. Editing BeatGridTicks invalidates preserved BeatGrid and exports recomputed ticks
    const editedMusic = structuredClone(mediaSpec);
    editedMusic.Video.AudioTracksById['music-bed'].BeatGridTicks = [0, 500, 1000];
    const exportedMusicEdit = MediaProjectSpecToVideoGenerationSpec(editedMusic);
    expect(exportedMusicEdit.Audio.Music?.BeatGrid).toEqual([0, 0.5, 1]);

    // 3. Editing Cue DurationTicks invalidates preserved Cue DurationSeconds
    const editedCue = structuredClone(mediaSpec);
    editedCue.Video.AudioTracksById['cue:cue-subms'].DurationTicks = 1200;
    const exportedCueEdit = MediaProjectSpecToVideoGenerationSpec(editedCue);
    expect(exportedCueEdit.Audio.Cues[0].DurationSeconds).toBe(1.2);
    expect(exportedCueEdit.Audio.Cues[0].TimestampSeconds).toBe(4.56789);

    // 4. Editing a beat duration invalidates TimelineFingerprint and recomputes from ticks
    const editedBeat = structuredClone(mediaSpec);
    editedBeat.Video.BeatsById['b1'].DurationTicks = 4_000;
    const exportedBeatEdit = MediaProjectSpecToVideoGenerationSpec(editedBeat);
    expect(exportedBeatEdit.Beats[0].EndSeconds).toBe(4);
    expect(exportedBeatEdit.Audio.Narration?.Script[0].DurationSeconds).toBe(2.988);
  });

  it('clears stale OffsetInBeatTicks and StartTicks when ReassignNarrationLineBeat moves a line across beats on beat split (F-1)', () => {
    const base = createIcfVideoGenerationSpec();
    const spec20s: VideoGenerationSpec = {
      ...base,
      Status: 'Storyboarded',
      Output: undefined,
      Film: { ...base.Film, DurationSeconds: 20 },
      Beats: [
        { ...base.Beats[0], Key: 'a', Label: 'Beat A', StartSeconds: 0, EndSeconds: 10, NarrationKey: 'l1' },
        { ...base.Beats[1], Key: 'b', Label: 'Beat B', StartSeconds: 10, EndSeconds: 20, NarrationKey: 'l3' },
      ],
      Audio: {
        ...base.Audio,
        Narration: {
          Enabled: true,
          VoiceID: 'claire-dubois-en',
          Provider: 'ElevenLabs',
          Script: [
            { Key: 'l1', BeatKey: 'a', Text: 'Line one.', StartSeconds: 0, DurationSeconds: 4 },
            { Key: 'l2', BeatKey: 'a', Text: 'Line two.', StartSeconds: 5, DurationSeconds: 4 },
            { Key: 'l3', BeatKey: 'b', Text: 'Line three.', StartSeconds: 16, DurationSeconds: 3 },
          ],
        },
        Cues: [],
      },
      Review: { Gates: [], Rounds: [] },
    };
    expect(ValidateVideoGenerationSpec(spec20s).Errors).toEqual([]);

    const media = VideoGenerationSpecToMediaProjectSpec(spec20s);
    media.Video.BeatsById['a'].DurationTicks = 5000;
    media.Video.BeatsById['a2'] = {
      ...structuredClone(media.Video.BeatsById['a']),
      BeatID: 'a2',
      BeatKey: 'a2',
      Label: 'Beat A2',
      OrderKey: GenerateOrderKeyBetween(media.Video.BeatsById['a'].OrderKey, media.Video.BeatsById['b'].OrderKey),
      DurationTicks: 5000,
    };
    media.Video.LineMetaById['l2'] = ReassignNarrationLineBeat(media.Video.LineMetaById['l2'], 'a2');
    expect(media.Video.LineMetaById['l2'].OffsetInBeatTicks).toBeUndefined();
    expect(media.Video.LineMetaById['l2'].StartTicks).toBeUndefined();

    const sameBeat = ReassignNarrationLineBeat(media.Video.LineMetaById['l3'], 'b');
    expect(sameBeat.OffsetInBeatTicks).toBe(media.Video.LineMetaById['l3'].OffsetInBeatTicks);

    const timeline = ComputeMediaMasterTimeline(media);
    expect(timeline.LinesById['l2'].StartSeconds).toBe(5);
    expect(timeline.LinesById['l2'].EndSeconds).toBe(9);
    expect(timeline.TotalDurationSeconds).toBe(20);

    const exported = MediaProjectSpecToVideoGenerationSpec(media);
    expect(exported.Film.DurationSeconds).toBe(20);
    expect(ValidateVideoGenerationSpec(exported).Errors).toEqual([]);
  });

  it('losslessly round-trips extended VideoNarrationSpec TTS model, vendor, tuning, and instructions via NarrationSettings', () => {
    const legacy = createIcfVideoGenerationSpec();
    legacy.Status = 'PreProduced';
    legacy.Audio.Narration = {
      ...legacy.Audio.Narration!,
      InheritFromBrandKit: false,
      ModelID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
      ModelName: 'OpenAI TTS',
      VendorID: '11111111-1111-4111-8111-111111111111',
      VendorName: 'OpenAI',
      Provider: 'OpenAI',
      VoiceID: 'coral',
      VoiceName: 'Coral',
      Speed: 1.05,
      Stability: 0.65,
      SimilarityBoost: 0.8,
      Style: 0.25,
      UseSpeakerBoost: true,
      Instructions: 'Warm, authoritative executive briefing',
    };

    const media = VideoGenerationSpecToMediaProjectSpec(legacy);
    expect(media.Video.NarrationSettings).toEqual(
      expect.objectContaining({
        InheritFromBrandKit: false,
        TTSModelID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
        TTSModelName: 'OpenAI TTS',
        TTSVendorID: '11111111-1111-4111-8111-111111111111',
        TTSVendorName: 'OpenAI',
        VoiceID: 'coral',
        VoiceName: 'Coral',
        Speed: 1.05,
        Instructions: 'Warm, authoritative executive briefing',
      }),
    );

    const exported = MediaProjectSpecToVideoGenerationSpec(media);
    expect(exported.Audio.Narration?.ModelID).toBe('F2B9433E-F36B-1410-8DA0-00021F8B792E');
    expect(exported.Audio.Narration?.VendorID).toBe('11111111-1111-4111-8111-111111111111');
    expect(exported.Audio.Narration?.VoiceID).toBe('coral');
    expect(exported.Audio.Narration?.VoiceName).toBe('Coral');
    expect(exported.Audio.Narration?.Speed).toBe(1.05);
    expect(exported.Audio.Narration?.Instructions).toBe('Warm, authoritative executive briefing');
    expect(ValidateVideoGenerationSpec(exported).Errors).toEqual([]);
  });
});
