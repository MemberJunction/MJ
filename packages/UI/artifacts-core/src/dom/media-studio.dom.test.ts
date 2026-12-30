import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CreateStarterMediaProjectSpec,
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  type AudioMediaProjectSpec,
  type ImageMediaProjectSpec,
  type MediaTTSModelOption,
  type VideoMediaProjectSpec,
} from '../index.js';
import { MJMediaStudioController } from './media-studio.controller.js';

const TTS_MODELS: MediaTTSModelOption[] = [
  {
    ModelID: 'm-openai',
    ModelName: 'OpenAI TTS',
    APIName: 'gpt-4o-mini-tts',
    PowerRank: 85,
    IsActive: true,
    QualityTier: 'studio',
    LatencyTier: 'low',
    Vendors: [
      { VendorID: 'v-oa', VendorName: 'OpenAI', DriverClass: 'OpenAIAudioGenerator', APIName: 'gpt-4o-mini-tts', Priority: 10, IsConfigured: true },
    ],
    Capabilities: InferTTSCapabilities('OpenAIAudioGenerator', 'gpt-4o-mini-tts', 'OpenAI TTS'),
    Voices: GetDefaultCatalogVoicesForDriver('OpenAIAudioGenerator', 'gpt-4o-mini-tts'),
  },
];

describe('MJMediaStudioController (L1 Vanilla DOM)', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('renders Video Production with primary leftmost Render CTA, Beat Timeline, Slot Inspector, and nested TTS controller', () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    const spec = CreateStarterMediaProjectSpec('video', 'ICF Q4 Export Briefing', {
      Prompt: 'Summarize Q4 alpine yields',
      Audience: 'ICF Board',
      ArchetypeName: 'KPI Briefing',
    }) as VideoMediaProjectSpec;
    spec.Video.SlottedModulesById = {
      'beat-opening': {
        ModuleID: 'mod-1',
        BeatKey: 'beat-opening',
        Name: 'Headline Card',
        SlotSchema: [{ Key: 'Title', Label: 'Headline', Type: 'text' }],
        SlotValues: { Title: 'ICF Q4 Growth' },
      },
    };

    const onRender = vi.fn();
    const onSpecChange = vi.fn();

    const ctrl = new MJMediaStudioController({
      Spec: spec,
      CanRequestDirectRender: true,
      TTSModels: TTS_MODELS,
      BrandKitBadgeLabel: 'ICF Primary',
      OnRequestRender: onRender,
      OnSpecChange: onSpecChange,
    });
    ctrl.Mount(host);

    expect(host.querySelector('[data-testid="media-studio-video-view"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="media-studio-status-badge"]')?.textContent).toBe('Draft');
    // Primary action button ALWAYS leftmost
    const firstActionBtn = host.querySelector('.ms-header__actions button') as HTMLButtonElement;
    expect(firstActionBtn?.getAttribute('data-testid')).toBe('media-studio-header-render-btn');
    firstActionBtn.click();
    expect(onRender).toHaveBeenCalledTimes(1);

    expect(host.querySelector('[data-testid="media-studio-beat-strip"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="typed-slot-fields"]')).not.toBeNull();
    expect(ctrl.GetTTSController()).not.toBeNull();

    // Editing a typed slot emits OnSpecChange
    const titleInput = host.querySelector('[data-testid="slot-input-Title"]') as HTMLInputElement;
    titleInput.value = 'ICF +18.4% Growth';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onSpecChange).toHaveBeenCalled();

    ctrl.Destroy();
    expect(ctrl.GetTTSController()).toBeNull();
  });

  it('renders Audio Production with embedded MJMediaPlayerController waveform, chapters, and speaker/script editor', () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    const spec = CreateStarterMediaProjectSpec('audio', 'More Cheese Executive Podcast') as AudioMediaProjectSpec;
    spec.Audio.SpeakersById['spk-1'] = { SpeakerID: 'spk-1', Name: 'Claire Dubois', Provider: 'OpenAI', VoiceID: 'coral', VoiceName: 'Coral' };
    spec.Audio.NarrationLinesById['l-1'] = 'Welcome to More Cheese.';
    spec.Audio.LineMetaById['l-1'] = { LineID: 'l-1', BeatID: 'beat-intro', OrderKey: 'a0', SpeakerID: 'spk-1' };

    const ctrl = new MJMediaStudioController({
      Spec: spec,
      CanRequestDirectRender: true,
      TTSModels: TTS_MODELS,
      PlayerTracks: [{ Id: 'a1', Kind: 'audio', Url: 'blob:icf', Peaks: [0.3, 0.8, 0.5] }],
    });
    ctrl.Mount(host);

    expect(host.querySelector('[data-testid="media-studio-audio-view"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="media-studio-status-badge"]')?.textContent).toBe('Rendered');
    expect(host.querySelectorAll('.mj-media-waveform__bar')).toHaveLength(3);
    expect(host.querySelector('[data-testid="audio-chapters-strip"]')).not.toBeNull();
    expect(ctrl.GetPlayerController()).not.toBeNull();
    expect(ctrl.GetTTSController()).not.toBeNull();

    ctrl.Destroy();
  });

  it('renders Image Production with variant compare, region pin picking, and prompt composer', () => {
    host = document.createElement('div');
    document.body.appendChild(host);

    const spec = CreateStarterMediaProjectSpec('image', 'ICF Championship Poster') as ImageMediaProjectSpec;
    spec.Image.VariantsById = {
      v1: { VariantID: 'v1', IterationID: 'i1', Width: 1920, Height: 1080, Format: 'png', IsSelected: true, IsPublished: false, Label: 'Alpine Gold' },
      v2: { VariantID: 'v2', IterationID: 'i1', Width: 1920, Height: 1080, Format: 'png', IsSelected: false, IsPublished: false, Label: 'Emerald Reserve' },
    };

    const onPin = vi.fn();
    const ctrl = new MJMediaStudioController({
      Spec: spec,
      CanRequestDirectRender: true,
      ImageVariantUrls: { v1: 'https://icf.example/v1.png', v2: 'https://icf.example/v2.png' },
      OnRegionPinPicked: onPin,
    });
    ctrl.Mount(host);

    expect(host.querySelector('[data-testid="media-studio-image-view"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-testid^="image-variant-card-"]')).toHaveLength(2);

    (host.querySelector('[data-testid="image-compare-toggle"]') as HTMLButtonElement).click();
    expect(host.querySelector('[data-testid="image-compare-grid"]')).not.toBeNull();

    (host.querySelector('[data-testid="image-compare-toggle"]') as HTMLButtonElement).click();
    (host.querySelector('[data-testid="image-pin-comment-toggle"]') as HTMLButtonElement).click();
    const canvas = host.querySelector('[data-testid="image-hero-canvas"]') as HTMLElement;
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200, x: 0, y: 0, toJSON: () => ({}),
    });
    canvas.dispatchEvent(new MouseEvent('click', { clientX: 200, clientY: 100, bubbles: true }));
    expect(onPin).toHaveBeenCalledWith({ X: 0.5, Y: 0.5 }, undefined);

    ctrl.Destroy();
  });
});

describe('MJMediaStudioController (Round 1 regression coverage: H1-H8, M6-M9, M12, M13)', () => {
  it('H1, H2, H3, H5, M6, M9, M12, M13: preserves player across beat seek & renders, preserves focused slot input on validation updates, dirty-checks blur, supports multi-select formats, and clamps duration', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const spec = CreateStarterMediaProjectSpec('video', 'ICF Q4 Board Reel');
    if (spec.MediaKind !== 'video') throw new Error('expected video');
    spec.Video.Brief.Formats = ['16:9'];
    spec.Video.Deliverables = { Formats: ['16:9'], Poster: true, ContactSheets: false, Source: false, Captions: true };
    spec.Video.BeatsById['b2'] = {
      BeatID: 'b2',
      OrderKey: 'b',
      Label: 'KPI Surge',
      DurationTicks: 6000,
      OnScreenText: ['Revenue +24%'],
      SlotValues: { headline: 'From Beat Override' },
    };
    const firstBeatId = Object.keys(spec.Video.BeatsById).find((k) => k !== 'b2')!;
    spec.Video.SlottedModulesById = {
      [firstBeatId]: {
        ModuleID: 'mod-1',
        BeatID: firstBeatId,
        SlotSchema: [
          { Key: 'headline', Label: 'Headline', Type: 'text', DefaultValue: 'Default Headline' },
          { Key: 'metric', Label: 'Metric', Type: 'number', Min: 10, Max: 100, DefaultValue: 50 },
        ],
        SlotValues: { metric: 50 },
      },
    };

    const onSpecChange = vi.fn();
    const onSlotValueChange = vi.fn();
    const ctrl = new MJMediaStudioController({
      Spec: spec,
      HasPlayableMedia: true,
      StatusLabel: 'Failed',
      AvailableVideoFormats: ['16:9', '9:16'],
      PlayerTracks: [{ Id: 'v-1', Kind: 'video', Url: 'https://example.invalid/reel.mp4' }],
      OnSpecChange: onSpecChange,
      OnSlotValueChange: onSlotValueChange,
    });
    ctrl.Mount(host);

    // M6: Failed status override is respected (not downgraded to Draft)
    const badge = host.querySelector<HTMLElement>('[data-testid="media-studio-status-badge"]')!;
    expect(badge.textContent).toBe('Failed');
    expect(badge.className).toContain('ms-status-badge--failed');

    // H1: Persistent player DOM node & playhead survive SelectBeat and structural re-renders
    const playerCtrl = ctrl.GetPlayerController()!;
    playerCtrl.SetSyntheticPlaybackState({ DurationMs: 30000, CurrentTimeMs: 0 });
    const initialVideoEl = playerCtrl.GetPrimaryMediaElement();
    ctrl.SelectBeat('b2');
    expect(ctrl.GetPlayerController()?.GetPrimaryMediaElement()).toBe(initialVideoEl);
    expect(ctrl.GetPlayerController()?.GetSnapshot().CurrentTimeMs).toBeGreaterThan(0);

    // Switch back to first beat to test slot precedence & H2/H3
    ctrl.SelectBeat(firstBeatId);
    const headlineInput = host.querySelector<HTMLInputElement>('[data-testid="slot-input-headline"]')!;
    const metricInput = host.querySelector<HTMLInputElement>('[data-testid="slot-input-metric"]')!;
    // H3: reads DefaultValue when neither beat nor module sets it
    expect(headlineInput.value).toBe('Default Headline');
    expect(metricInput.value).toBe('50');

    // H3: Blurring untouched inputs does NOT commit or emit flush
    headlineInput.dispatchEvent(new Event('blur'));
    metricInput.dispatchEvent(new Event('blur'));
    const briefInput = host.querySelector<HTMLTextAreaElement>('[data-testid="video-brief-prompt-input"]')!;
    briefInput.dispatchEvent(new Event('blur'));
    expect(onSlotValueChange).not.toHaveBeenCalled();
    expect(onSpecChange).not.toHaveBeenCalled();

    // H2: Typing in metric input while Update() sets StatusNotice & SlotValidationErrors preserves input DOM node & typed value
    metricInput.focus();
    metricInput.value = '7';
    metricInput.dispatchEvent(new Event('input'));
    ctrl.Update({
      StatusNotice: 'Checking constraints...',
      SlotValidationErrors: ['Metric must be at least 10'],
    });
    const metricInputAfter = host.querySelector<HTMLInputElement>('[data-testid="slot-input-metric"]')!;
    expect(metricInputAfter).toBe(metricInput);
    expect(metricInputAfter.value).toBe('7');
    expect(host.querySelector('[data-testid="slot-validation-error"]')?.textContent).toContain('Metric must be at least 10');

    // M9: Clearing duration input does NOT save 0; clamping enforces [5, 300]
    const durInput = host.querySelector<HTMLInputElement>('[data-testid="video-brief-duration-input"]')!;
    durInput.value = '';
    durInput.dispatchEvent(new Event('input'));
    expect(onSpecChange).not.toHaveBeenCalled();
    durInput.value = '999';
    durInput.dispatchEvent(new Event('input'));
    const lastSpec = onSpecChange.mock.calls.at(-1)?.[0];
    expect(lastSpec.Video.Brief.TargetDurationTicks).toBe(300_000);

    // H5: Clicking 9:16 toggles multi-select (keeps 16:9 AND adds 9:16, syncing Deliverables.Formats)
    const fmt916 = host.querySelector<HTMLButtonElement>('[data-testid="video-brief-format-9:16"]')!;
    fmt916.click();
    const afterFmtSpec = onSpecChange.mock.calls.at(-1)?.[0];
    expect(afterFmtSpec.Video.Brief.Formats).toEqual(['16:9', '9:16']);
    expect(afterFmtSpec.Video.Deliverables.Formats).toEqual(['16:9', '9:16']);

    // M13: Late TranscriptCues update forwards directly to persistent player controller
    ctrl.Update({
      TranscriptCues: [{ StartMs: 0, EndMs: 4000, Text: 'Late VTT cue loaded' }],
    });
    expect(host.textContent).toContain('Late VTT cue loaded');

    // M12: Switching to a different production resets selectedBeatId cleanly
    const otherSpec = CreateStarterMediaProjectSpec('video', 'ICF Product Teaser');
    ctrl.Update({ Spec: otherSpec });
    expect(host.querySelector('[data-testid="mj-media-studio"]')?.getAttribute('data-media-kind')).toBe('video');

    ctrl.Destroy();
    host.remove();
  });

  it('H4, H6, H7, M7: Compare fires once, pin overlay sizes to contained image rect, existing pins stop propagation & render region boxes, and resolved comments offer Reopen + OnFocusComment', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const spec = CreateStarterMediaProjectSpec('image', 'ICF Brand Hero');
    if (spec.MediaKind !== 'image') throw new Error('expected image');
    spec.Image.VariantsById['v1'] = {
      VariantID: 'v1',
      Label: 'Editorial Cut',
      Width: 1024,
      Height: 1024,
      Format: 'png',
      IsSelected: true,
    };
    spec.Image.VariantsById['v2'] = {
      VariantID: 'v2',
      Label: 'Studio Cut',
      Width: 1024,
      Height: 1024,
      Format: 'png',
    };

    const onCompare = vi.fn();
    const onToggleCompare = vi.fn();
    const onSelectAnn = vi.fn();
    const onPinPicked = vi.fn();
    const onFocusComment = vi.fn();
    const onResolveComment = vi.fn();

    const ctrl = new MJMediaStudioController({
      Spec: spec,
      IsPinCommentMode: true,
      ImageVariantUrls: { v1: 'https://example.invalid/v1.png', v2: 'https://example.invalid/v2.png' },
      RegionAnnotationsOverride: [
        { AnnotationID: 'ann-box', VariantID: 'v1', X: 0.2, Y: 0.2, Width: 0.3, Height: 0.25, Label: 'Logo Safe Area' },
      ],
      CommentThreads: [
        {
          ThreadID: 'thr-1',
          AuthorName: 'Alex',
          Body: 'Adjust rim light',
          CreatedAt: '2026-12-29T00:00:00Z',
          Resolved: true,
          Anchor: { AnchorType: 'ImageRegion', VariantID: 'v1', X: 0.2, Y: 0.2, Label: 'Logo Safe Area' },
        },
      ],
      OnCompareVariant: onCompare,
      OnToggleCompareMode: onToggleCompare,
      OnSelectRegionAnnotation: onSelectAnn,
      OnRegionPinPicked: onPinPicked,
      OnFocusComment: onFocusComment,
      OnResolveComment: onResolveComment,
    });
    ctrl.Mount(host);

    // H6: Contained image rect sizes overlay to 400x400 centered at left=200px inside 800x400 stage
    const stage = host.querySelector<HTMLElement>('[data-testid="image-hero-stage"]')!;
    const img = host.querySelector<HTMLImageElement>('.ms-hero-img')!;
    const overlay = host.querySelector<HTMLElement>('[data-testid="image-hero-pin-overlay"]')!;
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 1024 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 1024 });
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 400, right: 800, bottom: 400, x: 0, y: 0, toJSON: () => ({}) });
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 400, right: 800, bottom: 400, x: 0, y: 0, toJSON: () => ({}) });
    img.dispatchEvent(new Event('load'));
    expect(overlay.style.left).toBe('200px');
    expect(overlay.style.width).toBe('400px');
    expect(overlay.style.height).toBe('400px');

    // H7: Renders region box & pin; clicking pin invokes OnSelectRegionAnnotation and stops propagation (does NOT drop new pin)
    const box = host.querySelector<HTMLButtonElement>('[data-testid="image-region-box-ann-box"]')!;
    const pin = host.querySelector<HTMLButtonElement>('[data-testid="image-region-pin-ann-box"]')!;
    expect(box).not.toBeNull();
    pin.click();
    expect(onSelectAnn).toHaveBeenCalledTimes(1);
    expect(onPinPicked).not.toHaveBeenCalled();

    // H4: Clicking Compare button calls OnCompareVariant once and does NOT redundantly toggle compare off
    const compareBtn = host.querySelector<HTMLButtonElement>('[data-testid="compare-variant-v2"]')!;
    compareBtn.click();
    expect(onCompare).toHaveBeenCalledWith('v2');
    expect(onToggleCompare).not.toHaveBeenCalled();

    // M7: Resolved comment offers Reopen button and clicking anchor delegates to OnFocusComment
    const reopenBtn = host.querySelector<HTMLButtonElement>('[data-testid="media-comment-reopen-thr-1"]')!;
    expect(reopenBtn).not.toBeNull();
    reopenBtn.click();
    expect(onResolveComment).toHaveBeenCalledWith('thr-1');

    const anchorBtn = host.querySelector<HTMLButtonElement>('[data-testid="media-comment-thr-1"] .ms-comment-item__hdr button')!;
    anchorBtn.click();
    expect(onFocusComment).toHaveBeenCalledTimes(1);

    ctrl.Destroy();
    host.remove();
  });

  it('H8 & M8: displays MediaAccessError with Retry button instead of Not Rendered Yet, and sorts audio script lines by OrderKey', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const spec = CreateStarterMediaProjectSpec('audio', 'ICF Member Podcast');
    if (spec.MediaKind !== 'audio') throw new Error('expected audio');
    const beatId = Object.keys(spec.Audio.BeatsById)[0];
    spec.Audio.NarrationLinesById = { 'l-late': 'Second line', 'l-early': 'First line' };
    spec.Audio.LineMetaById = {
      'l-late': { LineID: 'l-late', BeatID: beatId, OrderKey: 'b' },
      'l-early': { LineID: 'l-early', BeatID: beatId, OrderKey: 'a' },
    };

    const onRetry = vi.fn();
    const ctrl = new MJMediaStudioController({
      Spec: spec,
      MediaAccessError: 'Access denied to signed media file.',
      OnRetryMediaAccess: onRetry,
    });
    ctrl.Mount(host);

    // H8: Renders explicit access error & Retry CTA rather than "Audio not rendered yet"
    const errBox = host.querySelector<HTMLElement>('[data-testid="media-studio-access-error"]')!;
    expect(errBox).not.toBeNull();
    expect(errBox.textContent).toContain('Access denied');
    const retryBtn = host.querySelector<HTMLButtonElement>('[data-testid="media-studio-retry-access-btn"]')!;
    retryBtn.click();
    expect(onRetry).toHaveBeenCalledTimes(1);

    // M8: Script lines are rendered in OrderKey order ('l-early' before 'l-late')
    const lineNodes = Array.from(host.querySelectorAll<HTMLElement>('.ms-script-line'));
    expect(lineNodes.map((n) => n.getAttribute('data-testid'))).toEqual([
      'audio-line-l-early',
      'audio-line-l-late',
    ]);

    ctrl.Destroy();
    host.remove();
  });
});

describe('MJMediaStudioController (Cyber & Performance boundaries)', () => {
  it('Cyber: neutralizes XSS payloads across title, brief, comments, region pins, and script lines', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const xss = '<img src=x onerror=alert(1)><script>window.__xss=1</script>';
    const spec = CreateStarterMediaProjectSpec('image', xss);
    if (spec.MediaKind !== 'image') throw new Error('expected image');
    spec.Image.CreativeBrief.Objective = xss;
    spec.Image.VariantsById['v1'] = {
      VariantID: 'v1',
      Label: xss,
      Width: 512,
      Height: 512,
      Format: 'png',
      IsSelected: true,
    };

    const ctrl = new MJMediaStudioController({
      Spec: spec,
      StatusNotice: xss,
      RegionAnnotationsOverride: [
        { AnnotationID: 'a1', VariantID: 'v1', X: 0.5, Y: 0.5, Label: xss },
      ],
      CommentThreads: [
        {
          ThreadID: 'c1',
          AuthorName: xss,
          Body: xss,
          CreatedAt: '2026-12-29T00:00:00Z',
          Resolved: false,
          Anchor: { AnchorType: 'ImageRegion', VariantID: 'v1', X: 0.5, Y: 0.5, Label: xss },
        },
      ],
    });
    ctrl.Mount(host);

    expect(host.querySelectorAll('script').length).toBe(0);
    expect(host.querySelectorAll('img[src="x"]').length).toBe(0);
    expect(host.textContent).toContain('<script>window.__xss=1</script>');

    ctrl.Destroy();
    host.remove();
  });

  it('Performance: mounts a 60-beat video spec and runs 100 rapid in-place notice updates with zero input rebuilds', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const spec = CreateStarterMediaProjectSpec('video', 'ICF Annual Conference 60-Beat Deck');
    if (spec.MediaKind !== 'video') throw new Error('expected video');
    for (let i = 0; i < 60; i++) {
      const id = `beat-${String(i).padStart(3, '0')}`;
      spec.Video.BeatsById[id] = {
        BeatID: id,
        OrderKey: `k${String(i).padStart(3, '0')}`,
        Label: `Scene ${i + 1}`,
        DurationTicks: 4000,
        OnScreenText: [`KPI Line ${i + 1}`],
      };
    }

    const t0 = performance.now();
    const ctrl = new MJMediaStudioController({ Spec: spec });
    ctrl.Mount(host);
    const briefInput = host.querySelector<HTMLTextAreaElement>('[data-testid="video-brief-prompt-input"]')!;
    for (let i = 0; i < 100; i++) {
      ctrl.Update({ StatusNotice: `Draft synced #${i}` });
    }
    const elapsedMs = performance.now() - t0;

    expect(host.querySelector('[data-testid="video-brief-prompt-input"]')).toBe(briefInput);
    expect(elapsedMs).toBeLessThan(1500);

    ctrl.Destroy();
    host.remove();
  });
});
