import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import {
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  type MediaTTSModelOption,
} from '@memberjunction/artifacts-core';
import { MJMediaTTSSettings } from '../index.js';

const MOCK_MODELS: MediaTTSModelOption[] = [
  {
    ModelID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
    ModelName: 'OpenAI TTS',
    Description: 'Instruction-steerable modern TTS',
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
    Description: 'Studio expressive voices',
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

describe('MJMediaTTSSettings (L1R React 19)', () => {
  it('mounts MJMediaTTSSettingsController and emits OnChange when switching catalog models', () => {
    const onChange = vi.fn();
    const { container } = render(
      <MJMediaTTSSettings
        Models={MOCK_MODELS}
        Value={{
          InheritFromBrandKit: false,
          TTSModelID: MOCK_MODELS[0].ModelID,
          TTSModelName: 'OpenAI TTS',
          VoiceID: 'coral',
          VoiceName: 'Coral',
          Speed: 1.0,
        }}
        OnChange={onChange}
      />,
    );

    const elevenCard = container.querySelector(
      `[data-testid="mj-tts-model-card-${MOCK_MODELS[1].ModelID}"]`,
    ) as HTMLButtonElement | null;
    expect(elevenCard).not.toBeNull();
    fireEvent.click(elevenCard!);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        TTSModelID: MOCK_MODELS[1].ModelID,
        TTSModelName: 'Eleven v4',
      }),
    );
  });

  it('triggers OnPreviewVoice from the leftmost primary Preview Voice button', () => {
    const onPreview = vi.fn();
    const { container } = render(
      <MJMediaTTSSettings
        Models={MOCK_MODELS}
        Value={{
          InheritFromBrandKit: false,
          TTSModelID: MOCK_MODELS[0].ModelID,
          VoiceID: 'coral',
          Speed: 1.05,
          Instructions: 'Warm executive tone',
        }}
        OnPreviewVoice={onPreview}
      />,
    );

    const previewBtn = container.querySelector('[data-testid="mj-tts-preview-voice-btn"]') as HTMLButtonElement | null;
    expect(previewBtn).not.toBeNull();
    fireEvent.click(previewBtn!);

    expect(onPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        ModelID: MOCK_MODELS[0].ModelID,
        VoiceID: 'coral',
        Speed: 1.05,
        Instructions: 'Warm executive tone',
      }),
    );
  });
});
