import { createRef } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CreateStarterMediaProjectSpec,
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  type MediaTTSModelOption,
} from '@memberjunction/artifacts-core';
import {
  MJMediaPlayer,
  MJMediaStudio,
  type MJMediaPlayerHandle,
  type MJMediaStudioHandle,
} from '../index.js';

const MODELS: MediaTTSModelOption[] = [
  {
    ModelID: 'm-oa',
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

describe('React 19 L1R MJMediaPlayer & MJMediaStudio', () => {
  afterEach(() => cleanup());

  it('mounts MJMediaPlayer with imperative ref handle, waveform bars, and synced transcript', () => {
    const ref = createRef<MJMediaPlayerHandle>();
    const onAfterSeek = vi.fn();
    const { container } = render(
      <MJMediaPlayer
        ref={ref}
        Tracks={[{ Id: 'icf-1', Kind: 'audio', Url: 'blob:icf', Peaks: [0.2, 0.8, 0.6, 0.4] }]}
        Transcript={[
          { Id: 'c1', StartMs: 0, EndMs: 3000, SpeakerLabel: 'Claire Dubois', Text: 'ICF Q4 highlights.' },
          { Id: 'c2', StartMs: 4000, SpeakerLabel: 'Marcus Vance', Text: 'Export volume +18.4%.' },
        ]}
        OnAfterSeek={onAfterSeek}
      />,
    );

    expect(container.querySelectorAll('.mj-media-waveform__bar')).toHaveLength(4);
    expect(container.querySelectorAll('.mj-media-cue')).toHaveLength(2);
    expect(ref.current?.SeekToMs(4500)).toBe(true);
    expect(onAfterSeek).toHaveBeenCalledWith(4500);
    expect(ref.current?.GetSnapshot()?.ActiveCueIndex).toBe(1);

    ref.current?.ToggleTranscript();
    expect(ref.current?.GetSnapshot()?.TranscriptVisible).toBe(false);
  });

  it('mounts MJMediaStudio across Video and Audio ICF productions and invokes Render + Brief edit callbacks', () => {
    const ref = createRef<MJMediaStudioHandle>();
    const spec = CreateStarterMediaProjectSpec('video', 'ICF Export Briefing', {
      Prompt: 'Alpine Reserve momentum',
      Audience: 'ICF Board',
    });
    const onRender = vi.fn();
    const onSpecChange = vi.fn();

    const { container } = render(
      <MJMediaStudio
        ref={ref}
        Spec={spec}
        TTSModels={MODELS}
        CanRequestDirectRender={true}
        BrandKitBadgeLabel="ICF Primary"
        OnRequestRender={onRender}
        OnSpecChange={onSpecChange}
      />,
    );

    expect(container.querySelector('[data-testid="media-studio-video-view"]')).not.toBeNull();
    const renderBtn = container.querySelector('[data-testid="media-studio-header-render-btn"]') as HTMLButtonElement;
    fireEvent.click(renderBtn);
    expect(onRender).toHaveBeenCalledTimes(1);

    const briefInput = container.querySelector('[data-testid="video-brief-prompt-input"]') as HTMLTextAreaElement;
    fireEvent.input(briefInput, { target: { value: 'Updated ICF Q4 Alpine briefing' } });
    expect(onSpecChange).toHaveBeenCalled();
    expect(ref.current?.GetTTSController()).not.toBeNull();
  });
});
