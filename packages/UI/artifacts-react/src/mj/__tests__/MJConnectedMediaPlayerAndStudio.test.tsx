import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CreateStarterMediaProjectSpec,
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  type MediaTTSModelOption,
} from '@memberjunction/artifacts-core';
import type { IMetadataProvider } from '@memberjunction/core';
import { MJConnectedMediaPlayer, MJConnectedMediaStudio } from '../index.js';

const MOCK_MODELS: MediaTTSModelOption[] = [
  {
    ModelID: 'm-el',
    ModelName: 'Eleven v4',
    APIName: 'eleven_v4',
    PowerRank: 95,
    IsActive: true,
    QualityTier: 'studio',
    LatencyTier: 'medium',
    Vendors: [
      { VendorID: 'v-el', VendorName: 'Eleven Labs', DriverClass: 'ElevenLabsAudioGenerator', APIName: 'eleven_v4', Priority: 10, IsConfigured: true },
    ],
    Capabilities: InferTTSCapabilities('ElevenLabsAudioGenerator', 'eleven_v4', 'Eleven v4'),
    Voices: GetDefaultCatalogVoicesForDriver('ElevenLabsAudioGenerator', 'eleven_v4'),
  },
];

describe('React 19 L2R MJConnectedMediaPlayer & MJConnectedMediaStudio', () => {
  afterEach(() => cleanup());

  it('hydrates signed media access URL and peaks from Provider via CreateMediaAccessToken', async () => {
    const fakeProvider = {
      ExecuteGQL: vi.fn().mockResolvedValue({
        CreateMediaAccessToken: {
          Success: true,
          Url: 'https://icf-api.example/media/file-1?token=tok',
          MimeType: 'audio/mpeg',
          Peaks: [0.3, 0.9, 0.5],
        },
      }),
    } as unknown as IMetadataProvider;

    const { container } = render(
      <MJConnectedMediaPlayer Provider={fakeProvider} FileID="file-1" MediaKind="audio" />,
    );

    await waitFor(() => {
      expect(container.querySelectorAll('.mj-media-waveform__bar')).toHaveLength(3);
    });
    const audio = container.querySelector('audio.mj-media-audio') as HTMLAudioElement | null;
    expect(audio?.getAttribute('src')).toBe('https://icf-api.example/media/file-1?token=tok');
  });

  it('renders alert when media access token fails', async () => {
    const fakeProvider = {
      ExecuteGQL: vi.fn().mockResolvedValue({
        CreateMediaAccessToken: {
          Success: false,
          ErrorMessage: 'You do not have access to this ICF recording.',
        },
      }),
    } as unknown as IMetadataProvider;

    const { findByRole } = render(
      <MJConnectedMediaPlayer Provider={fakeProvider} FileID="file-denied" MediaKind="audio" />,
    );
    const alert = await findByRole('alert');
    expect(alert.textContent).toContain('do not have access');
  });

  it('renders MJConnectedMediaStudio with CatalogModelsOverride and nested TTS controller', () => {
    const spec = CreateStarterMediaProjectSpec('audio', 'ICF Connected Audio Briefing');
    const { container } = render(
      <MJConnectedMediaStudio
        Spec={spec}
        CatalogModelsOverride={MOCK_MODELS}
        CanRequestDirectRender={true}
      />,
    );

    expect(container.querySelector('[data-testid="media-studio-audio-view"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="audio-tts-settings-card"]')).not.toBeNull();
  });
});
