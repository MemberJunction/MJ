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
