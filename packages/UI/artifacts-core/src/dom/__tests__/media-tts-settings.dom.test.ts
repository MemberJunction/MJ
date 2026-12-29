// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  InferTTSModelTiers,
  type MediaSpeakerSpec,
  type MediaTTSModelOption,
  type MediaTTSSettings,
} from '../../index.js';
import {
  MJMediaTTSSettingsController,
  type MediaTTSVoicePreviewRequest,
} from '../media-tts-settings.controller.js';

function createModels(): MediaTTSModelOption[] {
  return [
    {
      ModelID: 'mod-openai',
      ModelName: 'OpenAI TTS',
      Description: 'Natural expressive TTS with style instructions',
      PowerRank: 10,
      APIName: 'gpt-4o-mini-tts',
      IsActive: true,
      Vendors: [
        {
          VendorID: 'ven-openai',
          VendorName: 'OpenAI',
          DriverClass: 'OpenAIAudioGenerator',
          APIName: 'gpt-4o-mini-tts',
          Priority: 10,
          IsConfigured: true,
        },
      ],
      Capabilities: InferTTSCapabilities('OpenAIAudioGenerator', 'gpt-4o-mini-tts', 'OpenAI'),
      Voices: GetDefaultCatalogVoicesForDriver('OpenAIAudioGenerator', 'gpt-4o-mini-tts', 'OpenAI'),
      ...InferTTSModelTiers('OpenAI TTS', 'gpt-4o-mini-tts', 10),
    },
    {
      ModelID: 'mod-eleven',
      ModelName: 'Eleven v4',
      Description: 'Studio-grade ElevenLabs voice synthesis',
      PowerRank: 10,
      APIName: 'eleven_v4',
      IsActive: true,
      Vendors: [
        {
          VendorID: 'ven-eleven',
          VendorName: 'Eleven Labs',
          DriverClass: 'ElevenLabsAudioGenerator',
          APIName: 'eleven_v4',
          Priority: 10,
          IsConfigured: true,
        },
      ],
      Capabilities: InferTTSCapabilities('ElevenLabsAudioGenerator', 'eleven_v4', 'Eleven Labs'),
      Voices: GetDefaultCatalogVoicesForDriver('ElevenLabsAudioGenerator', 'eleven_v4', 'Eleven Labs'),
      ...InferTTSModelTiers('Eleven v4', 'eleven_v4', 10),
    },
    {
      ModelID: 'mod-gemini',
      ModelName: 'Gemini 3.1 Flash TTS',
      Description: 'Multilingual expressive TTS',
      PowerRank: 9,
      APIName: 'gemini-3.1-flash-tts-preview',
      IsActive: true,
      Vendors: [
        {
          VendorID: 'ven-google',
          VendorName: 'Google',
          DriverClass: 'GeminiAudioGenerator',
          APIName: 'gemini-3.1-flash-tts-preview',
          Priority: 1,
          IsConfigured: true,
        },
        {
          VendorID: 'ven-vertex',
          VendorName: 'Vertex AI',
          DriverClass: 'VertexAudioGenerator',
          APIName: 'gemini-3.1-flash-tts-preview',
          Priority: 5,
          IsConfigured: false,
        },
      ],
      Capabilities: InferTTSCapabilities('GeminiAudioGenerator', 'gemini-3.1-flash-tts-preview', 'Google'),
      Voices: GetDefaultCatalogVoicesForDriver('GeminiAudioGenerator', 'gemini-3.1-flash-tts-preview', 'Google'),
      ...InferTTSModelTiers('Gemini 3.1 Flash TTS', 'gemini-3.1-flash-tts-preview', 9),
    },
  ];
}

describe('MJMediaTTSSettingsController (L1 DOM)', () => {
  const hosts: HTMLElement[] = [];

  afterEach(() => {
    while (hosts.length > 0) {
      hosts.pop()?.remove();
    }
  });

  function mountHost(): HTMLElement {
    const el = document.createElement('div');
    document.body.appendChild(el);
    hosts.push(el);
    return el;
  }

  it('switches provider-capability-aware controls when switching between OpenAI TTS, Eleven v4, and Gemini TTS', () => {
    const host = mountHost();
    const emitted: MediaTTSSettings[] = [];
    const ctrl = new MJMediaTTSSettingsController({
      Models: createModels(),
      Settings: { InheritFromBrandKit: false, TTSModelID: 'mod-openai', VoiceID: 'coral' },
      OnSettingsChange: (s) => emitted.push(s),
    });
    ctrl.Mount(host);

    // OpenAI supports Instructions + Speed, NOT Stability/Similarity
    expect(host.querySelector('[data-testid="mj-tts-instructions-input"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mj-tts-speed-slider"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mj-tts-stability-slider"]')).toBeNull();

    // Click Eleven v4 model card -> Stability/Similarity/Style/SpeakerBoost appear, Instructions hides
    const elevenBtn = host.querySelector<HTMLButtonElement>('[data-testid="mj-tts-model-card-mod-eleven"]');
    expect(elevenBtn).not.toBeNull();
    elevenBtn!.click();

    expect(emitted.at(-1)?.TTSModelID).toBe('mod-eleven');
    expect(host.querySelector('[data-testid="mj-tts-stability-slider"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mj-tts-similarity-slider"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mj-tts-style-slider"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mj-tts-speaker-boost-toggle"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mj-tts-instructions-input"]')).toBeNull();

    // Click Gemini 3.1 Flash TTS (multi-vendor) -> Vendor selector + Instructions appear
    const geminiBtn = host.querySelector<HTMLButtonElement>('[data-testid="mj-tts-model-card-mod-gemini"]');
    geminiBtn!.click();
    expect(host.querySelector('[data-testid="mj-tts-vendor-select"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mj-tts-instructions-input"]')).not.toBeNull();

    ctrl.Destroy();
  });

  it('supports Brand Kit inheritance toggle and multi-speaker voice mapping + preview', () => {
    const host = mountHost();
    const onSettings = vi.fn();
    const onSpeakers = vi.fn();
    const onPreview = vi.fn<(req: MediaTTSVoicePreviewRequest) => void>();

    const speakers: MediaSpeakerSpec[] = [
      { SpeakerID: 'spk-1', Name: 'Claire Dubois', Role: 'Host', Provider: 'OpenAI', VoiceID: 'coral', VoiceName: 'Coral' },
      { SpeakerID: 'spk-2', Name: 'Marguerite Ashdown', Role: 'Economist', Provider: 'OpenAI', VoiceID: 'sage', VoiceName: 'Sage' },
    ];

    const ctrl = new MJMediaTTSSettingsController({
      Models: createModels(),
      BrandKitDefaults: {
        BrandKitID: 'bk-icf',
        BrandKitName: 'ICF Heritage',
        Provider: 'OpenAI',
        VoiceID: 'coral',
        VoiceTone: 'Authoritative, warm',
      },
      Speakers: speakers,
      ShowMultiSpeaker: true,
      OnSettingsChange: onSettings,
      OnSpeakersChange: onSpeakers,
      OnPreviewVoice: onPreview,
    });
    ctrl.Mount(host);

    // Defaults to inheriting Brand Kit when BrandKitDefaults present & no production pin
    const inheritToggle = host.querySelector<HTMLInputElement>('[data-testid="mj-tts-inherit-brand-toggle"]');
    expect(inheritToggle?.checked).toBe(true);

    // Uncheck Inherit from Brand Kit to override per production
    inheritToggle!.checked = false;
    inheritToggle!.dispatchEvent(new Event('change'));
    expect(onSettings).toHaveBeenCalledWith(expect.objectContaining({ InheritFromBrandKit: false }));

    // Trigger production preview button (leftmost primary action!)
    const previewBtn = host.querySelector<HTMLButtonElement>('[data-testid="mj-tts-preview-voice-btn"]');
    expect(previewBtn).not.toBeNull();
    previewBtn!.click();
    expect(onPreview).toHaveBeenCalledWith(expect.objectContaining({ VoiceID: 'coral', ModelID: 'mod-openai' }));

    // Multi-speaker section renders both speakers & allows adding a 3rd speaker
    expect(host.querySelector('[data-testid="mj-tts-speaker-row-spk-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mj-tts-speaker-row-spk-2"]')).not.toBeNull();

    const nameInput = host.querySelector<HTMLInputElement>('[data-testid="mj-tts-new-speaker-name"]')!;
    nameInput.value = 'Henri Laurent';
    nameInput.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('[data-testid="mj-tts-add-speaker-btn"]')!.click();
    expect(onSpeakers).toHaveBeenCalledTimes(1);
    const updatedSpeakers = onSpeakers.mock.calls[0][0] as MediaSpeakerSpec[];
    expect(updatedSpeakers).toHaveLength(3);
    expect(updatedSpeakers[2].Name).toBe('Henri Laurent');

    ctrl.Destroy();
  });
});
