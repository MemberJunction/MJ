import { describe, expect, it } from 'vitest';
import {
  CompareOrderKeys,
  ComputeMediaMasterTimeline,
  CreateAudioMediaProjectSpec,
  CreateImageMediaProjectSpec,
  GenerateOrderKeyBetween,
  GenerateOrderKeySequence,
  IsMediaArtifactTypeName,
  IsValidOrderKey,
  MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
  MEDIA_PROJECT_MAX_SERIALIZED_BYTES,
  MEDIA_TICKS_PER_SECOND,
  NEUTRAL_EDITORIAL_BRAND_THEME,
  ReassignNarrationLineBeat,
  RebalanceOrderKeysForInsert,
  RecomputeTimelineAnchorSeconds,
  ReorderMediaBeat,
  ResolveMediaBrandKitPolicy,
  ValidateMediaCommentAnchor,
  ValidateMediaImageRegionAnchor,
  ValidateMediaProjectSpec,
  ValidateMediaTimelineRangeAnchor,
  VerifyThemeWcagAA,
  WCAG_AA_NORMAL_TEXT_MIN_CONTRAST,
  type AudioMediaProjectSpec,
  type ImageMediaProjectSpec,
  type MediaBrandKitCandidate,
  type MediaTimelineRangeAnchor,
} from '../../index.js';

function createIcfImageSpec(): ImageMediaProjectSpec {
  const spec = CreateImageMediaProjectSpec(
    'icf-hero-2026',
    'ICF Global Civic Forum Keynote Hero Visual',
    {
      Objective: 'Anchor the opening keynote slide and registration banner for ICF Annual Forum',
      Audience: 'Public policy delegates and municipal innovators',
      Subject: 'Architectural sunlit atrium with Claire Dubois presenting civic impact metrics',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'webp',
      NegativePrompt: 'cluttered stock photography, neon lens flares',
      BrandKitID: '11111111-1111-4111-8111-111111111111',
      BrandConstraints: {
        PaletteHexes: ['#1e3a8a', '#0f766e', '#ffffff'],
        LogoPlacementRules: 'Bottom-right clear space 48px',
        TypographyMood: 'Editorial serif headlines with crisp geometric sans body',
        ProhibitedVisualMotifs: ['cartoon clip art'],
      },
    },
    { CreatedAt: '2026-10-01T09:00:00.000Z' },
  );

  const [k1, k2] = GenerateOrderKeySequence(2);
  spec.Image.IterationsById['iter-1'] = {
    IterationID: 'iter-1',
    OrderKey: k1,
    ParentIterationID: null,
    Prompt: 'Editorial sunlit civic atrium with warm architectural geometry and deep navy accents',
    EditMode: 'generate',
    ModelName: 'gemini-image-pro',
    Parameters: { steps: 32, guidance: 6.5 },
    CreatedAt: '2026-10-01T09:05:00.000Z',
  };
  spec.Image.IterationsById['iter-2'] = {
    IterationID: 'iter-2',
    OrderKey: k2,
    ParentIterationID: 'iter-1',
    Prompt: 'Refine natural daylight balance and keep lower-right clear for ICF logomark',
    RevisedPrompt: 'Editorial sunlit civic atrium, soft morning daylight, clear lower-right margin',
    EditMode: 'inpaint',
    SourceVariantID: 'var-1a',
    MaskFileID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ModelName: 'gemini-image-pro',
    CreatedAt: '2026-10-01T09:12:00.000Z',
  };

  spec.Image.VariantsById['var-1a'] = {
    VariantID: 'var-1a',
    IterationID: 'iter-1',
    RenditionID: '22222222-2222-4222-8222-222222222222',
    FileID: '33333333-3333-4333-8333-333333333333',
    Width: 1920,
    Height: 1080,
    Format: 'webp',
    IsSelected: false,
    IsPublished: false,
    Label: 'Draft A — Warm Atrium',
    Provenance: { PromptRunID: '44444444-4444-4444-8444-444444444444', ModelName: 'gemini-image-pro', Seed: 42 },
  };
  spec.Image.VariantsById['var-2a'] = {
    VariantID: 'var-2a',
    IterationID: 'iter-2',
    RenditionID: '55555555-5555-4555-8555-555555555555',
    FileID: '66666666-6666-4666-8666-666666666666',
    Width: 1920,
    Height: 1080,
    Format: 'webp',
    IsSelected: true,
    IsPublished: false,
    Label: 'Selected — Clear Margin',
    ReviewNotes: 'Approved by Claire Dubois for ICF registration header',
  };
  spec.Image.RegionAnnotations['ann-1'] = {
    AnnotationID: 'ann-1',
    VariantID: 'var-2a',
    RenditionID: '55555555-5555-4555-8555-555555555555',
    X: 0.72,
    Y: 0.78,
    Width: 0.22,
    Height: 0.16,
    Label: 'ICF Logo Safe Zone',
    Note: 'Verify high contrast against sunlit stone floor',
  };
  return spec;
}

function createIcfAudioBriefingSpec(): AudioMediaProjectSpec {
  const spec = CreateAudioMediaProjectSpec(
    'icf-q3-briefing',
    'ICF Q3 Civic Mobility Executive Audio Briefing',
    {
      Title: 'Q3 Civic Mobility Briefing',
      Objective: 'Deliver a crisp 5-minute executive summary for regional directors',
      Audience: 'ICF Regional Policy Directors',
      FormatStyle: 'briefing',
      Language: 'en-US',
    },
    { CreatedAt: '2026-10-02T14:00:00.000Z' },
  );

  spec.Audio.SpeakersById['spk-claire'] = {
    SpeakerID: 'spk-claire',
    Name: 'Claire Dubois',
    Role: 'Executive Host',
    Provider: 'ElevenLabs',
    VoiceID: 'voice-icf-claire',
    Language: 'en-US',
  };

  const [b1, b2, b3, b4] = GenerateOrderKeySequence(4);
  spec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: b1, Label: 'Opening Hook', DurationTicks: 10_000 };
  spec.Audio.BeatsById['beat-2'] = { BeatID: 'beat-2', OrderKey: b2, Label: 'Transit Adoption Metrics', DurationTicks: 15_000 };
  spec.Audio.BeatsById['beat-3'] = { BeatID: 'beat-3', OrderKey: b3, Label: 'Municipal Funding Highlights', DurationTicks: 20_000 };
  spec.Audio.BeatsById['beat-4'] = { BeatID: 'beat-4', OrderKey: b4, Label: 'Q4 Action Priorities', DurationTicks: 12_000 };

  const [l1, l2, l3, l4] = GenerateOrderKeySequence(4);
  spec.Audio.NarrationLinesById['line-1'] = 'Welcome to the ICF Q3 Civic Mobility Briefing with Claire Dubois.';
  spec.Audio.NarrationLinesById['line-2'] = 'Ridership rose 18% across 14 partner municipalities this quarter.';
  spec.Audio.NarrationLinesById['line-3'] = 'Grant utilization stayed below 12% overhead & > 88% direct project delivery.';
  spec.Audio.NarrationLinesById['line-4'] = 'Next quarter prioritizes electrified feeder corridors and open fare standards.';

  spec.Audio.LineMetaById['line-1'] = {
    LineID: 'line-1',
    BeatID: 'beat-1',
    OrderKey: l1,
    SpeakerID: 'spk-claire',
    PauseBeforeTicks: 500,
    DurationTicks: 8_000,
    PauseAfterTicks: 500,
  };
  spec.Audio.LineMetaById['line-2'] = {
    LineID: 'line-2',
    BeatID: 'beat-2',
    OrderKey: l2,
    SpeakerID: 'spk-claire',
    DurationTicks: 14_000,
  };
  spec.Audio.LineMetaById['line-3'] = {
    LineID: 'line-3',
    BeatID: 'beat-3',
    OrderKey: l3,
    SpeakerID: 'spk-claire',
    DurationTicks: 19_000,
  };
  spec.Audio.LineMetaById['line-4'] = {
    LineID: 'line-4',
    BeatID: 'beat-4',
    OrderKey: l4,
    SpeakerID: 'spk-claire',
    PauseBeforeTicks: 1_000,
    DurationTicks: 9_500,
    PauseAfterTicks: 500,
  };

  spec.Audio.AudioTracksById['track-bed'] = {
    TrackID: 'track-bed',
    OrderKey: GenerateOrderKeyBetween(),
    Kind: 'music',
    Label: 'ICF Editorial Bed',
    SynthesizedMusic: { Mood: 'Calm', Bpm: 92, Key: 'C' },
    StartTicks: 0,
    GainDb: -18,
  };

  return spec;
}

describe('Media L0 OrderKey fractional generator', () => {
  it('generates strictly ordered keys before, after, and between arbitrary bounds', () => {
    const initial = GenerateOrderKeyBetween();
    expect(IsValidOrderKey(initial)).toBe(true);

    // 50 repeated prepends remain strictly decreasing and valid
    let head = initial;
    for (let i = 0; i < 50; i++) {
      const nextHead = GenerateOrderKeyBetween(null, head);
      expect(IsValidOrderKey(nextHead)).toBe(true);
      expect(CompareOrderKeys(nextHead, head)).toBeLessThan(0);
      head = nextHead;
    }

    // 50 repeated appends remain strictly increasing and valid
    let tail = initial;
    for (let i = 0; i < 50; i++) {
      const nextTail = GenerateOrderKeyBetween(tail, null);
      expect(IsValidOrderKey(nextTail)).toBe(true);
      expect(CompareOrderKeys(tail, nextTail)).toBeLessThan(0);
      tail = nextTail;
    }

    // Tight adjacent edge cases
    const tightCases: Array<[string, string]> = [
      ['a', 'b'],
      ['a', 'a1'],
      ['az', 'b'],
      ['a', 'a0V'],
      ['0V', '1'],
    ];
    for (const [low, high] of tightCases) {
      const mid = GenerateOrderKeyBetween(low, high);
      expect(IsValidOrderKey(mid)).toBe(true);
      expect(CompareOrderKeys(low, mid)).toBeLessThan(0);
      expect(CompareOrderKeys(mid, high)).toBeLessThan(0);
    }
  });

  it('builds strictly ascending balanced sequences and rejects inverted or trailing-zero bounds', () => {
    const seq = GenerateOrderKeySequence(20);
    expect(seq).toHaveLength(20);
    for (let i = 1; i < seq.length; i++) {
      expect(CompareOrderKeys(seq[i - 1], seq[i])).toBeLessThan(0);
    }

    expect(() => GenerateOrderKeyBetween('z', 'a')).toThrow(/before < after/);
    expect(() => GenerateOrderKeyBetween('a', 'a')).toThrow(/before < after/);
    expect(() => GenerateOrderKeyBetween(null, 'a0')).toThrow(/Invalid OrderKey/);
  });

  it('prevents concurrent insert collisions via suffixes and rebalances equal neighbors without throwing', () => {
    // Two clients concurrently appending after 'V' using distinct ClientTokens get distinct orderable keys
    const keyClaire = GenerateOrderKeyBetween('V', null, { ClientToken: 'client-claire' });
    const keyMarc = GenerateOrderKeyBetween('V', null, { ClientToken: 'client-marc' });
    expect(IsValidOrderKey(keyClaire)).toBe(true);
    expect(IsValidOrderKey(keyMarc)).toBe(true);
    expect(keyClaire).not.toBe(keyMarc);
    expect(CompareOrderKeys('V', keyClaire)).toBeLessThan(0);
    expect(CompareOrderKeys('V', keyMarc)).toBeLessThan(0);

    const [low, high] = CompareOrderKeys(keyClaire, keyMarc) < 0 ? [keyClaire, keyMarc] : [keyMarc, keyClaire];
    const insertedBetween = GenerateOrderKeyBetween(low, high, { ClientToken: 'client-editor' });
    expect(IsValidOrderKey(insertedBetween)).toBe(true);
    expect(CompareOrderKeys(low, insertedBetween)).toBeLessThan(0);
    expect(CompareOrderKeys(insertedBetween, high)).toBeLessThan(0);

    // Default random jitter also separates concurrent appends without requiring explicit options
    const randA = GenerateOrderKeyBetween('V', null);
    const randB = GenerateOrderKeyBetween('V', null);
    expect(randA).not.toBe(randB);
    const [rLow, rHigh] = CompareOrderKeys(randA, randB) < 0 ? [randA, randB] : [randB, randA];
    const rMid = GenerateOrderKeyBetween(rLow, rHigh);
    expect(CompareOrderKeys(rLow, rMid)).toBeLessThan(0);
    expect(CompareOrderKeys(rMid, rHigh)).toBeLessThan(0);

    // Pre-existing equal deterministic neighbor keys ('k', 'k') rebalance minimally without throwing
    const items = [
      { BeatID: 'b1', OrderKey: 'V' },
      { BeatID: 'b2', OrderKey: 'k' },
      { BeatID: 'b3', OrderKey: 'k' },
      { BeatID: 'b4', OrderKey: 'y' },
    ];
    const resolved = RebalanceOrderKeysForInsert(items, (b) => b.BeatID, 2);
    expect(IsValidOrderKey(resolved.OrderKey)).toBe(true);
    expect(Object.keys(resolved.RebalancedKeys).sort()).toEqual(['b2', 'b3']);
    const b2Next = resolved.RebalancedKeys['b2'];
    const b3Next = resolved.RebalancedKeys['b3'];
    expect(CompareOrderKeys('V', b2Next)).toBeLessThan(0);
    expect(CompareOrderKeys(b2Next, resolved.OrderKey)).toBeLessThan(0);
    expect(CompareOrderKeys(resolved.OrderKey, b3Next)).toBeLessThan(0);
    expect(CompareOrderKeys(b3Next, 'y')).toBeLessThan(0);
  });
});

describe('MediaProjectSpec timeline, tombstones, and strict payload validator', () => {
  it('recognizes all 4 Media artifact type names case-insensitively', () => {
    expect(IsMediaArtifactTypeName('Media')).toBe(true);
    expect(IsMediaArtifactTypeName('image production')).toBe(true);
    expect(IsMediaArtifactTypeName(' Video Production ')).toBe(true);
    expect(IsMediaArtifactTypeName('AUDIO PRODUCTION')).toBe(true);
    expect(IsMediaArtifactTypeName('Workflow')).toBe(false);
    expect(IsMediaArtifactTypeName('Markdown')).toBe(false);
  });

  it('validates clean Image and Audio specs and computes derived master timeline with tombstones', () => {
    const imageSpec = createIcfImageSpec();
    expect(ValidateMediaProjectSpec(imageSpec).Valid).toBe(true);

    const audioSpec = createIcfAudioBriefingSpec();
    expect(audioSpec.TimebaseTicksPerSecond).toBe(MEDIA_TICKS_PER_SECOND);
    expect(audioSpec.Audio.MaxDurationSeconds).toBe(MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS);
    expect(ValidateMediaProjectSpec(audioSpec).Valid).toBe(true);

    const timeline = ComputeMediaMasterTimeline(audioSpec);
    expect(timeline.Beats.map((b) => [b.BeatID, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-1', 0, 10],
      ['beat-2', 10, 25],
      ['beat-3', 25, 45],
      ['beat-4', 45, 57],
    ]);
    expect(timeline.LinesById['line-4'].StartSeconds).toBe(46);
    expect(timeline.LinesById['line-4'].EndSeconds).toBe(55.5);

    // Soft-deleting beat-2 shifts downstream beats cleanly without deleting the map key
    audioSpec.Audio.BeatsById['beat-2'].DeletedAt = '2026-10-02T15:00:00.000Z';
    const afterDelete = ComputeMediaMasterTimeline(audioSpec);
    expect(afterDelete.Beats.map((b) => b.BeatID)).toEqual(['beat-1', 'beat-3', 'beat-4']);
    expect(afterDelete.BeatsById['beat-4'].StartSeconds).toBe(30);

    // Zero-copy line reassignment moves line-4 into beat-3 without touching NarrationLinesById
    const moved = ReassignNarrationLineBeat(
      audioSpec.Audio.LineMetaById['line-4'],
      'beat-3',
      audioSpec.Audio.LineMetaById['line-3'].OrderKey,
      null,
    );
    audioSpec.Audio.LineMetaById['line-4'] = moved;
    const afterMove = ComputeMediaMasterTimeline(audioSpec);
    expect(afterMove.BeatsById['beat-3'].LineIDs).toEqual(['line-3', 'line-4']);
    // Beat 3 expands from 20s nominal to 19s + 1s + 9.5s + 0.5s = 30s to fit both lines
    expect(afterMove.BeatsById['beat-3'].DurationSeconds).toBe(30);
    expect(audioSpec.Audio.NarrationLinesById['line-4']).toContain('electrified feeder corridors');
  });

  it('rejects inline base64 media URIs, raw HTML blobs, word timings, >512 KB payloads, and audio cap overflows', () => {
    // 1. Inline data:image/ base64 URI
    const badImage = createIcfImageSpec();
    badImage.Image.VariantsById['var-1a'].ReviewNotes = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
    const imgRes = ValidateMediaProjectSpec(badImage);
    expect(imgRes.Valid).toBe(false);
    expect(imgRes.Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);

    // 2. Inline data:audio/ and data:video/ URIs
    const badAudio = createIcfAudioBriefingSpec();
    badAudio.Audio.NarrationLinesById['line-1'] = 'Inline clip data:audio/mpeg;base64,SUQzAw==';
    expect(
      ValidateMediaProjectSpec(badAudio).Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA'),
    ).toBe(true);

    const badVideoUri = createIcfAudioBriefingSpec();
    badVideoUri.SourcesById['src-1'] = {
      SourceID: 'src-1',
      Kind: 'url',
      Label: 'Bad video data URI',
      Url: 'data:video/mp4;base64,AAAAIGZ0eXA=',
    };
    expect(
      ValidateMediaProjectSpec(badVideoUri).Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA'),
    ).toBe(true);

    // 3. Raw HTML source blob
    const htmlAudio = createIcfAudioBriefingSpec();
    htmlAudio.Audio.BeatsById['beat-1'].Notes = '<!DOCTYPE html><html><body><script>alert(1)</script></body></html>';
    expect(
      ValidateMediaProjectSpec(htmlAudio).Errors.some((e) => e.Code === 'PROHIBITED_RAW_HTML'),
    ).toBe(true);

    // 4. Word-timing array
    const wordTimingSpec = JSON.parse(JSON.stringify(createIcfAudioBriefingSpec())) as Record<string, unknown>;
    const audioBlock = wordTimingSpec['Audio'] as Record<string, unknown>;
    const lineMeta = audioBlock['LineMetaById'] as Record<string, Record<string, unknown>>;
    lineMeta['line-1']['WordTimings'] = [{ Word: 'Welcome', StartSeconds: 0.5, EndSeconds: 0.9 }];
    expect(
      ValidateMediaProjectSpec(wordTimingSpec).Errors.some((e) => e.Code === 'PROHIBITED_WORD_TIMINGS'),
    ).toBe(true);

    // 5. > 512 KB serialized payload
    const oversized = createIcfAudioBriefingSpec();
    oversized.Audio.NarrationLinesById['line-1'] = 'A'.repeat(MEDIA_PROJECT_MAX_SERIALIZED_BYTES + 2048);
    const sizeRes = ValidateMediaProjectSpec(oversized);
    expect(sizeRes.Valid).toBe(false);
    expect(sizeRes.SerializedByteLength).toBeGreaterThan(MEDIA_PROJECT_MAX_SERIALIZED_BYTES);
    expect(sizeRes.Errors.some((e) => e.Code === 'PAYLOAD_TOO_LARGE')).toBe(true);

    // 6. Audio duration exceeding Phase 1 900s cap
    const overDuration = createIcfAudioBriefingSpec();
    overDuration.Audio.BeatsById['beat-3'].DurationTicks = 920_000;
    const durRes = ValidateMediaProjectSpec(overDuration);
    expect(durRes.Valid).toBe(false);
    expect(durRes.Errors.some((e) => e.Code === 'DURATION_EXCEEDS_CAP')).toBe(true);

    // 7. Invalid fractional/negative ticks on track DurationTicks, BeatGridTicks, and StartTicksOverride
    const badTicks = createIcfAudioBriefingSpec();
    badTicks.Audio.AudioTracksById['track-bed'].DurationTicks = -100;
    badTicks.Audio.AudioTracksById['track-bed'].BeatGridTicks = [0, 12.5];
    badTicks.Audio.BeatsById['beat-1'].StartTicksOverride = -1;
    const tickRes = ValidateMediaProjectSpec(badTicks);
    expect(tickRes.Valid).toBe(false);
    expect(tickRes.Errors.filter((e) => e.Code === 'INVALID_TICKS').length).toBeGreaterThanOrEqual(3);

    // 8. Missing AnnotationID / VariantID on RegionAnnotations
    const badAnnotation = createIcfImageSpec();
    badAnnotation.Image.RegionAnnotations['ann-1'].AnnotationID = '';
    badAnnotation.Image.RegionAnnotations['ann-1'].VariantID = '   ';
    const annRes = ValidateMediaProjectSpec(badAnnotation);
    expect(annRes.Valid).toBe(false);
    expect(annRes.Errors.some((e) => e.Path.endsWith('.AnnotationID'))).toBe(true);
    expect(annRes.Errors.some((e) => e.Path.endsWith('.VariantID'))).toBe(true);

    // 9. F-5: Null map entries, mismatched map key vs ID, and non-string DeletedAt never throw
    const nullSpeaker = JSON.parse(JSON.stringify(createIcfAudioBriefingSpec())) as Record<string, unknown>;
    ((nullSpeaker['Audio'] as Record<string, unknown>)['SpeakersById'] as Record<string, unknown>)['x'] = null;
    const nullSpeakerRes = ValidateMediaProjectSpec(nullSpeaker);
    expect(nullSpeakerRes.Valid).toBe(false);
    expect(nullSpeakerRes.Errors.some((e) => e.Path === 'Audio.SpeakersById.x')).toBe(true);

    const mismatchedIds = createIcfAudioBriefingSpec();
    mismatchedIds.Audio.BeatsById['beat-1'].BeatID = 'wrong-id';
    mismatchedIds.SourcesById['src-a'] = { SourceID: 'src-other', Kind: 'file', Label: 'Mismatch' };
    mismatchedIds.DataBindingsById['bind-a'] = { BindingID: 'bind-other', Key: 'k', SourceKind: 'Inline' };
    mismatchedIds.RenditionsById = { 'ren-a': { RenditionID: 'ren-other' } };
    const mismatchRes = ValidateMediaProjectSpec(mismatchedIds);
    expect(mismatchRes.Valid).toBe(false);
    expect(mismatchRes.Errors.filter((e) => e.Message.includes('must match its map key')).length).toBeGreaterThanOrEqual(4);

    const numericDeletedAt = JSON.parse(JSON.stringify(createIcfAudioBriefingSpec())) as Record<string, unknown>;
    (((numericDeletedAt['Audio'] as Record<string, unknown>)['BeatsById'] as Record<string, Record<string, unknown>>)['beat-1'])['DeletedAt'] = 123;
    const delRes = ValidateMediaProjectSpec(numericDeletedAt);
    expect(delRes.Valid).toBe(false);
    expect(delRes.Errors.some((e) => e.Path === 'Audio.BeatsById.beat-1.DeletedAt')).toBe(true);

    // 10. F-8: Prose mentioning bare HTML/SVG tag names is allowed while actual markup documents are rejected
    const proseSpec = createIcfAudioBriefingSpec();
    proseSpec.Audio.BeatsById['beat-1'].Notes = 'The <svg> chart overflows; inspect <body> margin and <style> spacing.';
    proseSpec.Audio.BeatsById['beat-2'].Notes = 'Avoid inline <script> or <iframe> copy in narrator notes.';
    expect(ValidateMediaProjectSpec(proseSpec).Valid).toBe(true);

    const pairedSvgSpec = createIcfAudioBriefingSpec();
    pairedSvgSpec.Audio.BeatsById['beat-1'].Notes = '<svg viewBox="0 0 100 100"><circle r="40"/></svg>';
    expect(ValidateMediaProjectSpec(pairedSvgSpec).Errors.some((e) => e.Code === 'PROHIBITED_RAW_HTML')).toBe(true);

    const attributedScriptSpec = createIcfAudioBriefingSpec();
    attributedScriptSpec.Audio.BeatsById['beat-1'].Notes = '<script src="https://evil.example/a.js">';
    expect(ValidateMediaProjectSpec(attributedScriptSpec).Errors.some((e) => e.Code === 'PROHIBITED_RAW_HTML')).toBe(true);

    // 11. F-5: Reject raw base64 bytes under common API field names, arbitrary keys, data:*;base64 URIs, and unallowlisted fields
    const rawBase64Blob = Buffer.alloc(3000, 0x89).toString('base64');
    expect(rawBase64Blob.length).toBeGreaterThanOrEqual(4000);
    for (const fieldName of ['b64_json', 'Base64', 'ImageBytes', 'Data'] as const) {
      const injected = JSON.parse(JSON.stringify(createIcfImageSpec())) as Record<string, unknown>;
      const variants = (injected['Image'] as Record<string, unknown>)['VariantsById'] as Record<string, Record<string, unknown>>;
      variants['var-1a'][fieldName] = rawBase64Blob;
      const res = ValidateMediaProjectSpec(injected);
      expect(res.Valid).toBe(false);
      expect(res.Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);
    }

    // Generic non-media data:*;base64 URI in Label rejected
    const octetUriSpec = createIcfImageSpec();
    octetUriSpec.Image.VariantsById['var-1a'].Label = 'data:application/octet-stream;base64,iVBORw0KGgo=';
    expect(ValidateMediaProjectSpec(octetUriSpec).Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);

    // Long unbroken raw base64 payload even inside an allowed field (ReviewNotes) rejected
    const allowedFieldRawB64 = createIcfImageSpec();
    allowedFieldRawB64.Image.VariantsById['var-1a'].ReviewNotes = rawBase64Blob;
    expect(ValidateMediaProjectSpec(allowedFieldRawB64).Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);

    // Unallowlisted extra field on variant, iteration, and rendition rejected even when short
    const extraVariantField = JSON.parse(JSON.stringify(createIcfImageSpec())) as Record<string, unknown>;
    ((extraVariantField['Image'] as Record<string, unknown>)['VariantsById'] as Record<string, Record<string, unknown>>)['var-1a']['Data'] = 'tiny';
    expect(ValidateMediaProjectSpec(extraVariantField).Errors.some((e) => e.Path === 'Image.VariantsById.var-1a.Data')).toBe(true);

    const extraIterField = JSON.parse(JSON.stringify(createIcfImageSpec())) as Record<string, unknown>;
    ((extraIterField['Image'] as Record<string, unknown>)['IterationsById'] as Record<string, Record<string, unknown>>)['iter-1']['RawPayload'] = 'short';
    expect(ValidateMediaProjectSpec(extraIterField).Errors.some((e) => e.Path === 'Image.IterationsById.iter-1.RawPayload')).toBe(true);

    const extraRenditionField = createIcfImageSpec();
    extraRenditionField.RenditionsById = {
      'ren-1': { RenditionID: 'ren-1', FileID: 'file-1', ...({ b64_json: 'AAAA' } as Record<string, unknown>) } as never,
    };
    const renRes = ValidateMediaProjectSpec(extraRenditionField);
    expect(renRes.Valid).toBe(false);
    expect(renRes.Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);

    // 12. F-4: Beat-relative OffsetInBeatTicks audio track timing validation & derived timeline track timestamps
    const trackSpec = createIcfAudioBriefingSpec();
    trackSpec.Audio.AudioTracksById['cue-beat4'] = {
      TrackID: 'cue-beat4',
      OrderKey: GenerateOrderKeyBetween(trackSpec.Audio.AudioTracksById['track-bed'].OrderKey, null),
      Kind: 'sfx',
      CueKind: 'Sfx',
      BeatID: 'beat-4',
      OffsetInBeatTicks: 500,
      DurationTicks: 800,
    };
    expect(ValidateMediaProjectSpec(trackSpec).Valid).toBe(true);
    const trackTimeline = ComputeMediaMasterTimeline(trackSpec);
    expect(trackTimeline.TracksById['cue-beat4'].StartSeconds).toBe(45.5);
    expect(trackTimeline.TracksById['cue-beat4'].EndSeconds).toBe(46.3);

    // OffsetInBeatTicks without BeatID rejected; track with neither StartTicks nor OffsetInBeatTicks rejected
    const badTrackSpec = createIcfAudioBriefingSpec();
    badTrackSpec.Audio.AudioTracksById['cue-orphan'] = {
      TrackID: 'cue-orphan',
      OrderKey: GenerateOrderKeyBetween(badTrackSpec.Audio.AudioTracksById['track-bed'].OrderKey, null),
      Kind: 'sfx',
      OffsetInBeatTicks: 200,
    };
    badTrackSpec.Audio.AudioTracksById['cue-untimed'] = {
      TrackID: 'cue-untimed',
      OrderKey: GenerateOrderKeyBetween(badTrackSpec.Audio.AudioTracksById['cue-orphan'].OrderKey, null),
      Kind: 'sfx',
    };
    const badTrackRes = ValidateMediaProjectSpec(badTrackSpec);
    expect(badTrackRes.Valid).toBe(false);
    expect(badTrackRes.Errors.some((e) => e.Path === 'Audio.AudioTracksById.cue-orphan.BeatID')).toBe(true);
    expect(badTrackRes.Errors.some((e) => e.Path === 'Audio.AudioTracksById.cue-untimed.StartTicks')).toBe(true);
  });

  it('honors Beat StartTicksOverride, GapBeforeTicks, and explicit LineMeta.StartTicks while keeping Beat 0 at zero on reorder', () => {
    const spec = createIcfAudioBriefingSpec();
    const [kA, kB, kC] = GenerateOrderKeySequence(3);
    spec.Audio.BeatsById = {
      'beat-a': { BeatID: 'beat-a', OrderKey: kA, Label: 'A', DurationTicks: 5_000 },
      'beat-b': { BeatID: 'beat-b', OrderKey: kB, Label: 'B', DurationTicks: 5_000, StartTicksOverride: 6_000 },
      'beat-c': { BeatID: 'beat-c', OrderKey: kC, Label: 'C', DurationTicks: 5_000 },
    };
    spec.Audio.NarrationLinesById = { 'line-b': 'Explicit start at 6.5s' };
    spec.Audio.LineMetaById = {
      'line-b': { LineID: 'line-b', BeatID: 'beat-b', OrderKey: GenerateOrderKeyBetween(), StartTicks: 6_500, DurationTicks: 2_000 },
    };

    const timeline = ComputeMediaMasterTimeline(spec);
    expect(timeline.Beats.map((b) => [b.BeatID, b.StartSeconds, b.EndSeconds])).toEqual([
      ['beat-a', 0, 5],
      ['beat-b', 6, 11],
      ['beat-c', 11, 16],
    ]);
    expect(timeline.LinesById['line-b'].StartSeconds).toBe(6.5);
    expect(timeline.LinesById['line-b'].EndSeconds).toBe(8.5);

    const anchorOnB = RecomputeTimelineAnchorSeconds(spec, {
      AnchorType: 'TimelineRange',
      BeatID: 'beat-b',
      StartOffsetTicks: 1_000,
      EndOffsetTicks: 3_000,
    });
    expect(anchorOnB.ComputedStartSec).toBe(7);
    expect(anchorOnB.ComputedEndSec).toBe(9);

    // Moving B first via ReorderMediaBeat clears StartTicksOverride and starts timeline cleanly at 0
    spec.Audio.BeatsById['beat-b'] = ReorderMediaBeat(spec.Audio.BeatsById['beat-b'], null, kA);
    expect(spec.Audio.BeatsById['beat-b'].StartTicksOverride).toBeUndefined();
    const reordered = ComputeMediaMasterTimeline(spec);
    expect(reordered.Beats[0].BeatID).toBe('beat-b');
    expect(reordered.Beats[0].StartSeconds).toBe(0);
  });
});

describe('Brand Kit Policy Resolver (0 / 1 / N / Pinned + WCAG AA)', () => {
  const icfCoreKit: MediaBrandKitCandidate = {
    Status: 'Active',
    Brand: { ID: 'b-icf', Name: 'ICF' },
    BrandKit: { ID: '11111111-1111-4111-8111-111111111111', Name: 'ICF Editorial Kit' },
    Style: {
      Palette: [
        { Name: 'primary', Value: '#1e3a8a' },
        { Name: 'accent', Value: '#0f766e' },
        { Name: 'background', Value: '#ffffff' },
      ],
      Typography: [{ Role: 'headline', FontFamily: 'Georgia, serif' }],
    },
  };

  const icfSummitKit: MediaBrandKitCandidate = {
    Status: 'Active',
    Brand: { ID: 'b-icf', Name: 'ICF' },
    BrandKit: { ID: '22222222-2222-4222-8222-222222222222', Name: 'ICF Summit 2026 Kit' },
    Style: {
      Palette: [
        { Name: 'primary', Value: '#0f172a' },
        { Name: 'accent', Value: '#0284c7' },
        { Name: 'background', Value: '#0f172a' },
      ],
    },
  };

  const archivedKit: MediaBrandKitCandidate = {
    Status: 'Archived',
    BrandKit: { ID: '33333333-3333-4333-8333-333333333333', Name: 'ICF Legacy Archived' },
  };

  it('returns WCAG AA verified neutral-fallback when 0 active Brand Kits exist', () => {
    const res = ResolveMediaBrandKitPolicy([archivedKit], null);
    expect(res.Mode).toBe('neutral-fallback');
    if (res.Mode === 'neutral-fallback') {
      expect(res.Theme).toEqual(NEUTRAL_EDITORIAL_BRAND_THEME);
      expect(res.Notice).toContain('Neutral Editorial');
      const wcag = VerifyThemeWcagAA(res.Theme);
      expect(wcag.Passed).toBe(true);
      expect(wcag.TextOnBackground).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT_MIN_CONTRAST);
      expect(wcag.TextOnSurface).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT_MIN_CONTRAST);
      expect(wcag.MutedOnBackground).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT_MIN_CONTRAST);
      expect(wcag.MutedOnSurface).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT_MIN_CONTRAST);
      expect(wcag.PrimaryOnBackground).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT_MIN_CONTRAST);
      expect(wcag.AccentOnBackground).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT_MIN_CONTRAST);
    }
  });

  it('auto-applies when exactly 1 active Brand Kit exists (ignoring archived and duplicate entries)', () => {
    const res = ResolveMediaBrandKitPolicy([archivedKit, icfCoreKit, icfCoreKit]);
    expect(res.Mode).toBe('auto-applied');
    if (res.Mode === 'auto-applied') {
      expect(res.BrandKit.BrandKit.ID).toBe(icfCoreKit.BrandKit.ID);
      expect(res.DerivedTheme.PrimaryColor).toBe('#1e3a8a');
    }
  });

  it('requires explicit user selection when >1 active Brand Kits exist and none is pinned (never guesses)', () => {
    const res = ResolveMediaBrandKitPolicy([icfCoreKit, icfSummitKit]);
    expect(res.Mode).toBe('selection-required');
    if (res.Mode === 'selection-required') {
      expect(res.Candidates).toHaveLength(2);
      expect(res.Notice).toContain('Select a Brand Kit');
    }

    // Missing pinned ID still prompts instead of silently picking index 0
    const missingPin = ResolveMediaBrandKitPolicy([icfCoreKit, icfSummitKit], '99999999-9999-4999-8999-999999999999');
    expect(missingPin.Mode).toBe('selection-required');
    if (missingPin.Mode === 'selection-required') {
      expect(missingPin.PinnedNotFoundID).toBe('99999999-9999-4999-8999-999999999999');
    }
  });

  it('resolves pinned BrandKitID case-insensitively across SQL Server / PostgreSQL UUID casing', () => {
    const upperPinnedId = icfSummitKit.BrandKit.ID.toUpperCase();
    const res = ResolveMediaBrandKitPolicy([icfCoreKit, icfSummitKit], upperPinnedId);
    expect(res.Mode).toBe('pinned');
    if (res.Mode === 'pinned') {
      expect(res.BrandKit.BrandKit.Name).toBe('ICF Summit 2026 Kit');
      expect(res.DerivedTheme.BrandKitID).toBe(icfSummitKit.BrandKit.ID);
    }
  });
});

describe('Timecode-Anchored (TimelineRange) & Region-Pinned (ImageRegion) Comments', () => {
  it('shifts Beat 4 anchor timecodes cleanly when Beat 1 is reordered while preserving beat/line anchor identity', () => {
    const spec = createIcfAudioBriefingSpec();

    // Beat 4 starts at 45s; line-4 starts at 46s (due to 1000ms PauseBeforeTicks)
    const beatAnchor: MediaTimelineRangeAnchor = {
      AnchorType: 'TimelineRange',
      BeatID: 'beat-4',
      StartOffsetTicks: 2_000,
      EndOffsetTicks: 6_500,
      QuotedText: 'Q4 Action Priorities',
    };
    const lineAnchor: MediaTimelineRangeAnchor = {
      AnchorType: 'TimelineRange',
      BeatID: 'beat-4',
      LineID: 'line-4',
      StartOffsetTicks: 1_500,
      EndOffsetTicks: 5_000,
      QuotedText: 'electrified feeder corridors',
    };

    expect(ValidateMediaTimelineRangeAnchor(beatAnchor, spec).Valid).toBe(true);
    expect(ValidateMediaTimelineRangeAnchor(lineAnchor, spec).Valid).toBe(true);

    const beforeBeat = RecomputeTimelineAnchorSeconds(spec, beatAnchor);
    expect(beforeBeat.ComputedStartSec).toBe(47);
    expect(beforeBeat.ComputedEndSec).toBe(51.5);

    const beforeLine = RecomputeTimelineAnchorSeconds(spec, lineAnchor);
    expect(beforeLine.ComputedStartSec).toBe(47.5);
    expect(beforeLine.ComputedEndSec).toBe(51);

    // Reorder Beat 1 (10s) to the very end (after Beat 4) -> Beat 4 shifts 10s earlier!
    const beat4Key = spec.Audio.BeatsById['beat-4'].OrderKey;
    spec.Audio.BeatsById['beat-1'].OrderKey = GenerateOrderKeyBetween(beat4Key, null);

    const afterBeat = RecomputeTimelineAnchorSeconds(spec, beatAnchor);
    expect(afterBeat.BeatID).toBe('beat-4');
    expect(afterBeat.StartOffsetTicks).toBe(2_000);
    expect(afterBeat.EndOffsetTicks).toBe(6_500);
    expect(afterBeat.ComputedStartSec).toBe(37);
    expect(afterBeat.ComputedEndSec).toBe(41.5);

    const afterLine = RecomputeTimelineAnchorSeconds(spec, lineAnchor);
    expect(afterLine.BeatID).toBe('beat-4');
    expect(afterLine.LineID).toBe('line-4');
    expect(afterLine.QuotedText).toBe('electrified feeder corridors');
    expect(afterLine.ComputedStartSec).toBe(37.5);
    expect(afterLine.ComputedEndSec).toBe(41);

    // Insert a brand-new 8s opening beat before Beat 2 -> Beat 4 shifts +8s forward!
    const beat2Key = spec.Audio.BeatsById['beat-2'].OrderKey;
    spec.Audio.BeatsById['beat-0'] = {
      BeatID: 'beat-0',
      OrderKey: GenerateOrderKeyBetween(null, beat2Key),
      Label: 'Cold Open',
      DurationTicks: 8_000,
    };
    const afterInsert = RecomputeTimelineAnchorSeconds(spec, lineAnchor);
    expect(afterInsert.ComputedStartSec).toBe(45.5);
    expect(afterInsert.ComputedEndSec).toBe(49);
  });

  it('clears ComputedStartSec/ComputedEndSec instead of falling back to beat start when anchored LineID is soft-deleted or unresolved (F-4)', () => {
    const spec = createIcfAudioBriefingSpec();
    const [b1] = GenerateOrderKeySequence(1);
    const [l1, l2] = GenerateOrderKeySequence(2);
    spec.Audio.BeatsById = {
      'beat-1': { BeatID: 'beat-1', OrderKey: b1, Label: 'Opening Hook', DurationTicks: 10_000 },
    };
    spec.Audio.NarrationLinesById = {
      'line-1': 'First narration sentence in beat 1.',
      'line-2': 'Second narration sentence starting at 3 seconds.',
    };
    spec.Audio.LineMetaById = {
      'line-1': { LineID: 'line-1', BeatID: 'beat-1', OrderKey: l1, SpeakerID: 'spk-claire', DurationTicks: 3_000 },
      'line-2': { LineID: 'line-2', BeatID: 'beat-1', OrderKey: l2, SpeakerID: 'spk-claire', DurationTicks: 4_000 },
    };

    const lineAnchor: MediaTimelineRangeAnchor = {
      AnchorType: 'TimelineRange',
      BeatID: 'beat-1',
      LineID: 'line-2',
      StartOffsetTicks: 100,
      EndOffsetTicks: 600,
      QuotedText: 'Second narration sentence',
    };

    const resolvedActive = RecomputeTimelineAnchorSeconds(spec, lineAnchor);
    expect(resolvedActive.ComputedStartSec).toBe(3.1);
    expect(resolvedActive.ComputedEndSec).toBe(3.6);

    // Soft-delete line-2 while beat-1 remains active -> must NOT jump to 0.1s..0.6s
    spec.Audio.LineMetaById['line-2'].DeletedAt = '2026-10-02T16:00:00.000Z';
    const afterLineDelete = RecomputeTimelineAnchorSeconds(spec, resolvedActive);
    expect(afterLineDelete.BeatID).toBe('beat-1');
    expect(afterLineDelete.LineID).toBe('line-2');
    expect(afterLineDelete.StartOffsetTicks).toBe(100);
    expect(afterLineDelete.EndOffsetTicks).toBe(600);
    expect(afterLineDelete.ComputedStartSec).toBeUndefined();
    expect(afterLineDelete.ComputedEndSec).toBeUndefined();

    // Missing / unknown LineID also returns undefined rather than falling back to beat start
    const unknownLine = RecomputeTimelineAnchorSeconds(spec, {
      AnchorType: 'TimelineRange',
      BeatID: 'beat-1',
      LineID: 'line-does-not-exist',
      StartOffsetTicks: 100,
      EndOffsetTicks: 600,
      ComputedStartSec: 3.1,
      ComputedEndSec: 3.6,
    });
    expect(unknownLine.ComputedStartSec).toBeUndefined();
    expect(unknownLine.ComputedEndSec).toBeUndefined();

    // Beat-level anchor (no LineID) on the still-active beat-1 continues to resolve cleanly
    const beatOnlyAnchor = RecomputeTimelineAnchorSeconds(spec, {
      AnchorType: 'TimelineRange',
      BeatID: 'beat-1',
      StartOffsetTicks: 100,
      EndOffsetTicks: 600,
    });
    expect(beatOnlyAnchor.ComputedStartSec).toBe(0.1);
    expect(beatOnlyAnchor.ComputedEndSec).toBe(0.6);

    // Soft-deleting beat-1 clears both beat-level and line-level anchors for lines on beat-1
    spec.Audio.BeatsById['beat-1'].DeletedAt = '2026-10-02T16:05:00.000Z';
    const afterBeatDelete = RecomputeTimelineAnchorSeconds(spec, {
      AnchorType: 'TimelineRange',
      BeatID: 'beat-1',
      LineID: 'line-1',
      StartOffsetTicks: 100,
      EndOffsetTicks: 600,
      ComputedStartSec: 0.1,
      ComputedEndSec: 0.6,
    });
    expect(afterBeatDelete.ComputedStartSec).toBeUndefined();
    expect(afterBeatDelete.ComputedEndSec).toBeUndefined();
  });

  it('validates ImageRegion normalized [0..1] bounds and rejects out-of-range pins or boxes', () => {
    const imgSpec = createIcfImageSpec();

    // Valid pin
    expect(
      ValidateMediaImageRegionAnchor(
        {
          AnchorType: 'ImageRegion',
          VariantID: 'var-2a',
          RenditionID: '55555555-5555-4555-8555-555555555555'.toUpperCase(),
          X: 0.5,
          Y: 0.25,
          Label: 'Lighting check',
        },
        imgSpec,
      ).Valid,
    ).toBe(true);

    // Valid full-frame box
    expect(
      ValidateMediaCommentAnchor(
        { AnchorType: 'ImageRegion', VariantID: 'var-2a', X: 0, Y: 0, Width: 1, Height: 1 },
        imgSpec,
      ).Valid,
    ).toBe(true);

    // Out-of-bounds X / Y / X + Width > 1 / Y + Height > 1 / NaN
    expect(
      ValidateMediaImageRegionAnchor({ AnchorType: 'ImageRegion', VariantID: 'var-2a', X: -0.01, Y: 0.5 }).Valid,
    ).toBe(false);
    expect(
      ValidateMediaImageRegionAnchor({ AnchorType: 'ImageRegion', VariantID: 'var-2a', X: 0.8, Y: 0.2, Width: 0.25 }).Valid,
    ).toBe(false);
    expect(
      ValidateMediaImageRegionAnchor({ AnchorType: 'ImageRegion', VariantID: 'var-2a', X: 0.1, Y: 0.9, Height: 0.15 }).Valid,
    ).toBe(false);
    expect(
      ValidateMediaImageRegionAnchor({ AnchorType: 'ImageRegion', VariantID: 'var-2a', X: Number.NaN, Y: 0.2 }).Valid,
    ).toBe(false);

    // Unknown variant or mismatched rendition
    expect(
      ValidateMediaImageRegionAnchor({ AnchorType: 'ImageRegion', VariantID: 'var-missing', X: 0.2, Y: 0.2 }, imgSpec).Valid,
    ).toBe(false);
    expect(
      ValidateMediaImageRegionAnchor(
        { AnchorType: 'ImageRegion', VariantID: 'var-2a', RenditionID: '99999999-9999-4999-8999-999999999999', X: 0.2, Y: 0.2 },
        imgSpec,
      ).Valid,
    ).toBe(false);

    // TimelineRange rejected on image project & invalid tick bounds rejected
    expect(
      ValidateMediaTimelineRangeAnchor(
        { AnchorType: 'TimelineRange', BeatID: 'beat-1', StartOffsetTicks: 500, EndOffsetTicks: 100 },
      ).Valid,
    ).toBe(false);
    expect(
      ValidateMediaTimelineRangeAnchor(
        { AnchorType: 'TimelineRange', BeatID: 'beat-1', StartOffsetTicks: 0, EndOffsetTicks: 1000 },
        imgSpec,
      ).Valid,
    ).toBe(false);
  });

  it('scans near-512 KiB adversarial unclosed HTML/SVG payloads in linear time and returns early over 512 KiB (F-1)', () => {
    const adversarialPayloads = [
      '<svg '.repeat(90_000),
      '<svg>'.repeat(90_000),
      `<svg a=${'x'.repeat(450_000)}`,
      `${'<svg '.repeat(80_000)}>`,
    ];

    for (const payload of adversarialPayloads) {
      const spec = createIcfAudioBriefingSpec();
      spec.Audio.NarrationLinesById['line-1'] = payload;
      const startMs = performance.now();
      const result = ValidateMediaProjectSpec(spec);
      const elapsedMs = performance.now() - startMs;

      expect(result.Valid).toBe(true);
      expect(result.SerializedByteLength).toBeLessThanOrEqual(MEDIA_PROJECT_MAX_SERIALIZED_BYTES);
      expect(elapsedMs).toBeLessThan(500);
    }

    // Actual raw HTML/SVG markup is still rejected accurately in linear time
    const pairedAtEnd = createIcfAudioBriefingSpec();
    pairedAtEnd.Audio.NarrationLinesById['line-1'] = `${'<svg>'.repeat(40_000)}</svg>`;
    const pairedStart = performance.now();
    const pairedRes = ValidateMediaProjectSpec(pairedAtEnd);
    expect(pairedRes.Valid).toBe(false);
    expect(pairedRes.Errors.some((e) => e.Code === 'PROHIBITED_RAW_HTML')).toBe(true);
    expect(performance.now() - pairedStart).toBeLessThan(500);

    const slashAttr = createIcfAudioBriefingSpec();
    slashAttr.Audio.NarrationLinesById['line-1'] = '<svg/onload=alert(1)>';
    expect(ValidateMediaProjectSpec(slashAttr).Errors.some((e) => e.Code === 'PROHIBITED_RAW_HTML')).toBe(true);

    // Over-cap (> 512 KiB) returns early with PAYLOAD_TOO_LARGE before running content scans
    const overCapWithHtml = createIcfAudioBriefingSpec();
    overCapWithHtml.Audio.NarrationLinesById['line-1'] = `<script>alert(1)</script>${'<svg '.repeat(110_000)}`;
    const overStart = performance.now();
    const overRes = ValidateMediaProjectSpec(overCapWithHtml);
    expect(overRes.Valid).toBe(false);
    expect(overRes.SerializedByteLength).toBeGreaterThan(MEDIA_PROJECT_MAX_SERIALIZED_BYTES);
    expect(overRes.Errors.map((e) => e.Code)).toEqual(['PAYLOAD_TOO_LARGE']);
    expect(performance.now() - overStart).toBeLessThan(500);
  });

  it('enforces the 15-minute audio cap across music, SFX, and ambience track EndTicks even without beats (F-4)', () => {
    // 1. Reproduced case: no beats + 2-hour (7,200,000 ticks) music track MUST fail validation under 900s cap
    const musicOnlySpec = CreateAudioMediaProjectSpec(
      'icf-music-cap-test',
      'ICF Ambient Bed Test',
      {
        Objective: 'Verify audio track duration cap enforcement',
        Audience: 'ICF Audio Producers',
      },
      { CreatedAt: '2026-10-02T14:00:00.000Z' },
    );
    musicOnlySpec.Audio.AudioTracksById['track-2h-music'] = {
      TrackID: 'track-2h-music',
      OrderKey: GenerateOrderKeyBetween(),
      Kind: 'music',
      Label: 'Two Hour Bed',
      StartTicks: 0,
      DurationTicks: 7_200_000,
    };
    const musicRes = ValidateMediaProjectSpec(musicOnlySpec);
    expect(musicRes.Valid).toBe(false);
    expect(musicRes.Errors).toContainEqual(
      expect.objectContaining({
        Code: 'DURATION_EXCEEDS_CAP',
        Path: 'Audio.AudioTracksById',
      }),
    );

    // 2. Short beats + SFX / ambience track whose StartTicks + DurationTicks exceeds 900s fails validation
    const ambienceSpec = createIcfAudioBriefingSpec();
    ambienceSpec.Audio.AudioTracksById['track-ambience'] = {
      TrackID: 'track-ambience',
      OrderKey: GenerateOrderKeyBetween(ambienceSpec.Audio.AudioTracksById['track-bed'].OrderKey, null),
      Kind: 'ambience',
      Label: 'Long Hall Ambience',
      StartTicks: 850_000,
      DurationTicks: 100_000, // EndTicks = 950_000 (950s > 900s)
    };
    const ambRes = ValidateMediaProjectSpec(ambienceSpec);
    expect(ambRes.Valid).toBe(false);
    expect(ambRes.Errors).toContainEqual(
      expect.objectContaining({
        Code: 'DURATION_EXCEEDS_CAP',
        Path: 'Audio.AudioTracksById',
      }),
    );

    // 3. Soft-deleting the over-cap track restores validity
    ambienceSpec.Audio.AudioTracksById['track-ambience'].DeletedAt = '2026-10-02T15:00:00.000Z';
    expect(ValidateMediaProjectSpec(ambienceSpec).Valid).toBe(true);

    // 4. Music/SFX track right at the 900s boundary (900,000 ticks) passes validation
    musicOnlySpec.Audio.AudioTracksById['track-2h-music'].DurationTicks = 900_000;
    expect(ValidateMediaProjectSpec(musicOnlySpec).Valid).toBe(true);

    // 5. Unanchored SFX cue starting past 900s with omitted DurationTicks also fails validation
    musicOnlySpec.Audio.AudioTracksById['track-late-sfx'] = {
      TrackID: 'track-late-sfx',
      OrderKey: GenerateOrderKeyBetween(musicOnlySpec.Audio.AudioTracksById['track-2h-music'].OrderKey, null),
      Kind: 'sfx',
      StartTicks: 901_000,
    };
    const lateSfxRes = ValidateMediaProjectSpec(musicOnlySpec);
    expect(lateSfxRes.Valid).toBe(false);
    expect(lateSfxRes.Errors.some((e) => e.Code === 'DURATION_EXCEEDS_CAP')).toBe(true);
  });

  it('accepts newline-separated word lists in prompts while still rejecting MIME/PEM-wrapped and magic-header base64 (F-2)', () => {
    // 1. Exact repro: 45 ordinary English words, one per line, totaling >= 256 letters
    const fortyFiveWords = [
      'sunlit', 'limestone', 'architectural', 'atrium', 'minimalist', 'editorial', 'daylight', 'perspective', 'balanced',
      'geometry', 'warmth', 'clarity', 'modernist', 'corridor', 'courtyard', 'botanical', 'terracotta', 'horizon',
      'calmness', 'texture', 'shadows', 'columns', 'arches', 'gallery', 'pavilion', 'civic', 'heritage', 'transit',
      'mobility', 'landscape', 'canopy', 'granite', 'timber', 'acoustic', 'serenity', 'drafting', 'framing', 'contrast',
      'tonality', 'editorial', 'keynote', 'delegate', 'forum', 'summit', 'portrait',
    ];
    expect(fortyFiveWords).toHaveLength(45);
    const oneWordPerLine = fortyFiveWords.join('\n');
    expect(oneWordPerLine.replace(/[\r\n]+/g, '').length).toBeGreaterThanOrEqual(256);

    const wordListSpec = createIcfImageSpec();
    wordListSpec.Image.IterationsById['iter-1'].Prompt = oneWordPerLine;
    expect(ValidateMediaProjectSpec(wordListSpec).Valid).toBe(true);

    // 1b. Uniform short-word list (> 512 chars total, e.g., 90 six-letter words one per line) is also valid
    const uniformShortWordsSpec = createIcfImageSpec();
    uniformShortWordsSpec.Image.IterationsById['iter-1'].Prompt = Array.from({ length: 90 }, () => 'atrium').join('\n');
    expect(ValidateMediaProjectSpec(uniformShortWordsSpec).Valid).toBe(true);

    // 1c. Hyphenated style tags, one per line (> 512 chars total) is valid
    const styleTagsSpec = createIcfImageSpec();
    styleTagsSpec.Image.IterationsById['iter-1'].Prompt = Array.from(
      { length: 30 },
      (_, idx) => `editorial-limestone-tag-${String(idx).padStart(2, '0')}`,
    ).join('\r\n');
    expect(ValidateMediaProjectSpec(styleTagsSpec).Valid).toBe(true);

    // 2. MIME-wrapped base64 (76 chars/line with CRLF and LF) is rejected with PROHIBITED_BASE64_MEDIA
    const rawBlob = Buffer.alloc(360, 0x89).toString('base64');
    const wrapAt = (raw: string, width: number, eol: string): string => {
      const chunks: string[] = [];
      for (let i = 0; i < raw.length; i += width) {
        chunks.push(raw.slice(i, i + width));
      }
      return chunks.join(eol);
    };

    const mimeCrlfSpec = createIcfImageSpec();
    mimeCrlfSpec.Image.IterationsById['iter-1'].Prompt = wrapAt(rawBlob, 76, '\r\n');
    const mimeCrlfRes = ValidateMediaProjectSpec(mimeCrlfSpec);
    expect(mimeCrlfRes.Valid).toBe(false);
    expect(mimeCrlfRes.Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);

    const mimeLfSpec = createIcfImageSpec();
    mimeLfSpec.Image.IterationsById['iter-1'].Prompt = wrapAt(rawBlob, 76, '\n');
    expect(ValidateMediaProjectSpec(mimeLfSpec).Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);

    // 3. PEM-wrapped base64 (64 chars/line) is rejected
    const pemSpec = createIcfImageSpec();
    pemSpec.Image.IterationsById['iter-1'].Prompt = wrapAt(rawBlob, 64, '\n');
    expect(ValidateMediaProjectSpec(pemSpec).Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);

    // 4. MIME-wrapped base64 (>= 512 chars) embedded after ordinary prose is rejected
    const embeddedMimeRaw = Buffer.alloc(450, 0xab).toString('base64');
    const embeddedMimeSpec = createIcfImageSpec();
    embeddedMimeSpec.Image.IterationsById['iter-1'].Prompt = `Attached asset:\r\n${wrapAt(embeddedMimeRaw, 76, '\r\n')}`;
    expect(ValidateMediaProjectSpec(embeddedMimeSpec).Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);

    // 5. Irregularly line-wrapped real PNG binary base64 is still rejected via decoded magic header
    const pngBytes = Buffer.alloc(240, 0x2a);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBytes, 0);
    const pngBase64 = pngBytes.toString('base64');
    const irregularPngLines: string[] = [];
    const widths = [17, 29, 13, 23, 31];
    let offset = 0;
    let wIdx = 0;
    while (offset < pngBase64.length) {
      const w = widths[wIdx % widths.length];
      irregularPngLines.push(pngBase64.slice(offset, offset + w));
      offset += w;
      wIdx++;
    }
    const irregularPngSpec = createIcfImageSpec();
    irregularPngSpec.Image.IterationsById['iter-1'].Prompt = irregularPngLines.join('\n');
    expect(ValidateMediaProjectSpec(irregularPngSpec).Errors.some((e) => e.Code === 'PROHIBITED_BASE64_MEDIA')).toBe(true);
  });
});
