import { describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import {
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  type MediaTTSModelOption,
} from '@memberjunction/artifacts-core';
import { MJConnectedMediaTTSSettings } from '../index.js';

const MOCK_MODELS: MediaTTSModelOption[] = [
  {
    ModelID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
    ModelName: 'OpenAI TTS',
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
];

describe('MJConnectedMediaTTSSettings (L2R React 19)', () => {
  it('renders with CatalogModelsOverride and forwards OnChange', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <MJConnectedMediaTTSSettings
        CatalogModelsOverride={MOCK_MODELS}
        Value={{
          InheritFromBrandKit: false,
          TTSModelID: MOCK_MODELS[0].ModelID,
          VoiceID: 'coral',
          Speed: 1.0,
        }}
        OnChange={onChange}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector('[data-testid="mj-media-tts-settings"]')).not.toBeNull();
    });
    expect(container.textContent).toContain('OpenAI TTS');
  });
});
