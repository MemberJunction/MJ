import { useState } from 'react';
import {
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  type MediaSpeakerSpec,
  type MediaTTSModelOption,
  type MediaTTSSettings,
} from '@memberjunction/artifacts-core';
import { MJMediaTTSSettings } from '@memberjunction/artifacts-react';
import { MJConnectedMediaTTSSettings } from '@memberjunction/artifacts-react/mj';

const SHOWCASE_TTS_MODELS: MediaTTSModelOption[] = [
  {
    ModelID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
    ModelName: 'OpenAI TTS',
    Description: 'Instruction-steerable broadcast synthesis (gpt-4o-mini-tts)',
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
    Description: 'Expressive studio voice synthesis',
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

/**
 * Showcase panel demonstrating both pure L1R {@link MJMediaTTSSettings} and
 * connected L2R {@link MJConnectedMediaTTSSettings} from `@memberjunction/artifacts-react`.
 */
export function MediaTTSShowcasePanel(props: { Connected?: boolean }) {
  const [settings, setSettings] = useState<MediaTTSSettings>({
    InheritFromBrandKit: false,
    TTSModelID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
    TTSModelName: 'OpenAI TTS',
    TTSVendorName: 'OpenAI',
    VoiceID: 'coral',
    VoiceName: 'Coral',
    Speed: 1.0,
    Instructions: 'Warm, authoritative executive briefing',
  });
  const [speakers, setSpeakers] = useState<MediaSpeakerSpec[]>([
    {
      SpeakerID: 'host-primary',
      Name: 'Claire Dubois',
      Role: 'Host',
      Provider: 'OpenAI',
      VoiceID: 'coral',
      VoiceName: 'Coral',
    },
  ]);

  if (props.Connected) {
    return (
      <MJConnectedMediaTTSSettings
        Value={settings}
        Speakers={speakers}
        ShowMultiSpeaker={true}
        OnChange={setSettings}
        OnSpeakersChange={setSpeakers}
      />
    );
  }

  return (
    <MJMediaTTSSettings
      Models={SHOWCASE_TTS_MODELS}
      Value={settings}
      Speakers={speakers}
      ShowMultiSpeaker={true}
      OnChange={setSettings}
      OnSpeakersChange={setSpeakers}
    />
  );
}
