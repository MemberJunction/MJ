import { describe, expect, it, vi } from 'vitest';
import {
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  type MediaTTSModelOption,
} from '@memberjunction/artifacts-core';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { MediaTTSSettingsComponent } from './media-tts-settings.component';

const MOCK_MODELS: MediaTTSModelOption[] = [
  {
    ModelID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
    ModelName: 'OpenAI TTS',
    Description: 'Instruction-steerable modern voice synthesis',
    APIName: 'gpt-4o-mini-tts',
    PowerRank: 85,
    IsActive: true,
    QualityTier: 'studio',
    LatencyTier: 'low',
    Vendors: [
      {
        VendorID: 'vendor-openai',
        VendorName: 'OpenAI',
        DriverClass: 'OpenAIAudioGenerator',
        APIName: 'gpt-4o-mini-tts',
        Priority: 10,
        IsConfigured: true,
      },
    ],
    Capabilities: InferTTSCapabilities('OpenAIAudioGenerator', 'gpt-4o-mini-tts', 'OpenAI TTS'),
    Voices: GetDefaultCatalogVoicesForDriver('OpenAIAudioGenerator', 'gpt-4o-mini-tts'),
  },
  {
    ModelID: '76D7649A-8C1D-4E54-9680-1141CF7EB26B',
    ModelName: 'Eleven v4',
    Description: 'Studio expressive voice synthesis',
    APIName: 'eleven_v4',
    PowerRank: 95,
    IsActive: true,
    QualityTier: 'studio',
    LatencyTier: 'medium',
    Vendors: [
      {
        VendorID: 'vendor-eleven',
        VendorName: 'Eleven Labs',
        DriverClass: 'ElevenLabsAudioGenerator',
        APIName: 'eleven_v4',
        Priority: 10,
        IsConfigured: true,
      },
    ],
    Capabilities: InferTTSCapabilities('ElevenLabsAudioGenerator', 'eleven_v4', 'Eleven v4'),
    Voices: GetDefaultCatalogVoicesForDriver('ElevenLabsAudioGenerator', 'eleven_v4'),
  },
];

describe('MediaTTSSettingsComponent (Angular L3A DOM)', () => {
  it('mounts MJMediaTTSSettingsController with catalog models and emits ValueChange on model pick', () => {
    const fixture = renderComponentFixture(MediaTTSSettingsComponent, {
      inputs: {
        CatalogModelsOverride: MOCK_MODELS,
        Value: {
          InheritFromBrandKit: false,
          TTSModelID: MOCK_MODELS[0].ModelID,
          TTSModelName: 'OpenAI TTS',
          VoiceID: 'coral',
          VoiceName: 'Coral',
          Speed: 1.0,
        },
        ShowMultiSpeaker: false,
      },
    });

    const emitted: unknown[] = [];
    fixture.componentInstance.ValueChange.subscribe((val) => emitted.push(val));

    expect(query(fixture, '[data-testid="mj-media-tts-settings"]')).not.toBeNull();
    const elevenBtn = query(
      fixture,
      `[data-testid="mj-tts-model-card-${MOCK_MODELS[1].ModelID}"]`,
    ) as HTMLButtonElement | null;
    expect(elevenBtn).not.toBeNull();
    elevenBtn!.click();
    fixture.detectChanges();

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual(
      expect.objectContaining({
        TTSModelID: MOCK_MODELS[1].ModelID,
        TTSModelName: 'Eleven v4',
      }),
    );
  });

  it('supports Brand Kit inheritance toggle and multi-speaker voice mapping', () => {
    const fixture = renderComponentFixture(MediaTTSSettingsComponent, {
      inputs: {
        CatalogModelsOverride: MOCK_MODELS,
        Value: {
          InheritFromBrandKit: true,
        },
        BrandKitDefaults: {
          BrandKitID: 'bk-1',
          BrandKitName: 'ICF Editorial',
          Provider: 'OpenAI',
          VoiceID: 'coral',
          VoiceName: 'Coral',
        },
        Speakers: [
          {
            SpeakerID: 'spk-host',
            Name: 'Claire Dubois',
            Role: 'Host',
            Provider: 'OpenAI',
            VoiceID: 'coral',
          },
        ],
        ShowMultiSpeaker: true,
      },
    });

    const speakerEvents: unknown[] = [];
    const valueEvents: unknown[] = [];
    fixture.componentInstance.SpeakersChange.subscribe((v) => speakerEvents.push(v));
    fixture.componentInstance.ValueChange.subscribe((v) => valueEvents.push(v));

    const inheritToggle = query(
      fixture,
      '[data-testid="mj-tts-inherit-brand-toggle"]',
    ) as HTMLInputElement | null;
    expect(inheritToggle).not.toBeNull();
    expect(inheritToggle!.checked).toBe(true);

    inheritToggle!.click();
    fixture.detectChanges();
    expect(valueEvents.length).toBeGreaterThanOrEqual(1);

    const nameInput = query(fixture, '[data-testid="mj-tts-new-speaker-name"]') as HTMLInputElement | null;
    expect(nameInput).not.toBeNull();
    nameInput!.value = 'Marguerite Ashdown';
    nameInput!.dispatchEvent(new Event('input'));

    const addSpeakerBtn = query(fixture, '[data-testid="mj-tts-add-speaker-btn"]') as HTMLButtonElement | null;
    expect(addSpeakerBtn).not.toBeNull();
    addSpeakerBtn!.click();
    fixture.detectChanges();
    expect(speakerEvents.length).toBeGreaterThanOrEqual(1);
  });

  it('destroys cleanly without leaving dangling DOM or audio state', () => {
    const fixture = renderComponentFixture(MediaTTSSettingsComponent, {
      inputs: {
        CatalogModelsOverride: MOCK_MODELS,
        Value: { InheritFromBrandKit: false, TTSModelID: MOCK_MODELS[0].ModelID, VoiceID: 'coral' },
      },
    });
    expect(query(fixture, '[data-testid="mj-media-tts-settings"]')).not.toBeNull();
    fixture.destroy();
    expect(query(fixture, '[data-testid="mj-media-tts-settings"]')).toBeNull();
  });
});
