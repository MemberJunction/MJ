import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import {
  BuildTTSCatalogModelsFromRawRecords,
  ClampTTSSettingsForCapabilities,
  CreateAudioMediaProjectSpec,
  CreateVideoMediaProjectSpec,
  FindCatalogTTSModel,
  FormatTTSSelectionSummary,
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  InferTTSModelTiers,
  IsSafeAudioPreviewUrl,
  MergeTTSVoices,
  ResolveEffectiveTTSSettings,
  SortCatalogTTSModels,
  ValidateMediaProjectSpec,
  type MediaTTSModelOption,
} from '../../index.js';
import {
  ReadMediaProjectFromYDoc,
  WriteMediaProjectToYDocDetailed,
} from '../../collab/media-yjs-codec.js';

function buildCatalog(): MediaTTSModelOption[] {
  return [
    {
      ModelID: 'mod-openai',
      ModelName: 'OpenAI TTS',
      Description: 'Expressive OpenAI text-to-speech with style instructions',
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
      ModelID: 'mod-eleven-v4',
      ModelName: 'Eleven v4',
      Description: 'Studio-grade ElevenLabs expressive TTS',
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
          IsConfigured: false,
        },
      ],
      Capabilities: InferTTSCapabilities('ElevenLabsAudioGenerator', 'eleven_v4', 'Eleven Labs'),
      Voices: GetDefaultCatalogVoicesForDriver('ElevenLabsAudioGenerator', 'eleven_v4', 'Eleven Labs'),
      ...InferTTSModelTiers('Eleven v4', 'eleven_v4', 10),
    },
    {
      ModelID: 'mod-gemini',
      ModelName: 'Gemini 3.1 Flash TTS',
      Description: 'Expressive multilingual Google TTS',
      PowerRank: 10,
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
      ...InferTTSModelTiers('Gemini 3.1 Flash TTS', 'gemini-3.1-flash-tts-preview', 10),
    },
  ];
}

describe('L0 TTS Catalog & MediaTTSSettings', () => {
  it('infers distinct provider capabilities without vendor hardcoding', () => {
    const openaiCaps = InferTTSCapabilities('OpenAIAudioGenerator', 'gpt-4o-mini-tts', 'OpenAI');
    expect(openaiCaps.SupportsSpeed).toBe(true);
    expect(openaiCaps.SupportsInstructions).toBe(true);
    expect(openaiCaps.SupportsStability).toBe(false);

    const openaiTts1Caps = InferTTSCapabilities('OpenAIAudioGenerator', 'tts-1-hd', 'OpenAI');
    expect(openaiTts1Caps.SupportsInstructions).toBe(false);

    const elevenCaps = InferTTSCapabilities('ElevenLabsAudioGenerator', 'eleven_v4', 'Eleven Labs');
    expect(elevenCaps.SupportsStability).toBe(true);
    expect(elevenCaps.SupportsSimilarityBoost).toBe(true);
    expect(elevenCaps.SupportsStyle).toBe(true);
    expect(elevenCaps.SupportsSpeakerBoost).toBe(true);
    expect(elevenCaps.SupportsInstructions).toBe(false);
    expect(elevenCaps.SupportsTimestamps).toBe(true);

    const geminiCaps = InferTTSCapabilities('GeminiAudioGenerator', 'gemini-3.1-flash-tts-preview', 'Google');
    expect(geminiCaps.SupportsInstructions).toBe(true);
    expect(geminiCaps.SupportsStability).toBe(false);

    const customCaps = InferTTSCapabilities('CustomAudioDriver', 'custom-v1', 'AcmeAudio');
    expect(customCaps.SupportsSpeed).toBe(true);
    expect(customCaps.SupportsVoicePreview).toBe(true);
  });

  it('sorts configured catalog models ahead of unconfigured models', () => {
    const sorted = SortCatalogTTSModels(buildCatalog());
    expect(sorted[0].Vendors.some((v) => v.IsConfigured)).toBe(true);
    expect(sorted[sorted.length - 1].ModelID).toBe('mod-eleven-v4');
  });

  it('merges live driver voices with curated voice metadata and preserves PreviewUrl', () => {
    const curated = GetDefaultCatalogVoicesForDriver('ElevenLabsAudioGenerator', 'eleven_v4', 'Eleven Labs');
    const merged = MergeTTSVoices(
      [
        { VoiceID: '21m00Tcm4TlvDq8ikWAM', Name: 'Rachel', PreviewUrl: 'https://cdn.example/rachel.mp3' },
        { VoiceID: 'custom-brand-voice', Name: 'ICF Studio Host', Description: 'Cloned studio voice' },
      ],
      curated,
    );
    const rachel = merged.find((v) => v.VoiceID === '21m00Tcm4TlvDq8ikWAM');
    expect(rachel?.PreviewUrl).toBe('https://cdn.example/rachel.mp3');
    expect(rachel?.Gender).toBe('female');
    expect(merged.some((v) => v.VoiceID === 'custom-brand-voice')).toBe(true);
    expect(merged.length).toBe(curated.length + 1);
  });

  it('resolves Brand Kit inheritance vs explicit per-production override cleanly', () => {
    const catalog = buildCatalog();
    const brandDefaults = {
      BrandKitID: 'bk-1',
      BrandKitName: 'ICF Heritage',
      Provider: 'Eleven Labs',
      VoiceID: '21m00Tcm4TlvDq8ikWAM',
      VoiceTone: 'Authoritative, warm cooperative stewardship',
    };

    const inherited = ResolveEffectiveTTSSettings(undefined, brandDefaults, catalog);
    expect(inherited.IsInheritingBrandKit).toBe(true);
    expect(inherited.Source).toBe('brand-kit');
    expect(inherited.SelectedModel?.ModelID).toBe('mod-eleven-v4');
    expect(inherited.Effective.VoiceID).toBe('21m00Tcm4TlvDq8ikWAM');

    const overridden = ResolveEffectiveTTSSettings(
      {
        InheritFromBrandKit: false,
        TTSModelID: 'mod-openai',
        VoiceID: 'coral',
        Speed: 1.1,
        Instructions: 'Crisp executive briefing',
      },
      brandDefaults,
      catalog,
    );
    expect(overridden.IsInheritingBrandKit).toBe(false);
    expect(overridden.Source).toBe('production');
    expect(overridden.SelectedModel?.ModelID).toBe('mod-openai');
    expect(overridden.SelectedVoice?.Name).toBe('Coral');
    expect(FormatTTSSelectionSummary(overridden)).toBe('OpenAI TTS · Coral · 1.1x');
  });

  it('clamps speed and stability to provider capabilities and finds models by ID/name/vendor', () => {
    const elevenCaps = InferTTSCapabilities('ElevenLabsAudioGenerator', 'eleven_v4', 'Eleven Labs');
    const clamped = ClampTTSSettingsForCapabilities(
      { Speed: 2.5, Stability: 1.8, SimilarityBoost: -0.2 },
      elevenCaps,
    );
    expect(clamped.Speed).toBe(1.2);
    expect(clamped.Stability).toBe(1);
    expect(clamped.SimilarityBoost).toBe(0);

    const catalog = buildCatalog();
    expect(FindCatalogTTSModel(catalog, { TTSModelName: 'gpt-4o-mini-tts' })?.ModelID).toBe('mod-openai');
    expect(FindCatalogTTSModel(catalog, { Provider: 'Google' })?.ModelID).toBe('mod-gemini');
  });

  it('validates and Yjs-round-trips Audio and Video NarrationSettings + speaker TTS overrides', () => {
    const audioSpec = CreateAudioMediaProjectSpec('proj-aud', 'Q4 Briefing', {
      Objective: 'Test audio',
      Audience: 'Board',
    });
    audioSpec.Audio.NarrationSettings = {
      InheritFromBrandKit: false,
      TTSModelID: 'mod-openai',
      TTSModelName: 'OpenAI TTS',
      TTSVendorID: 'ven-openai',
      TTSVendorName: 'OpenAI',
      VoiceID: 'coral',
      VoiceName: 'Coral',
      Speed: 1.05,
      Instructions: 'Warm executive tone',
    };
    audioSpec.Audio.SpeakersById['spk-1'] = {
      SpeakerID: 'spk-1',
      Name: 'Claire',
      Provider: 'OpenAI',
      VoiceID: 'coral',
      VoiceName: 'Coral',
      TTSModelID: 'mod-openai',
      TTSModelName: 'OpenAI TTS',
      SpeakingRate: 1.05,
      Instructions: 'Warm editorial',
    };

    const audioCheck = ValidateMediaProjectSpec(audioSpec);
    expect(audioCheck.Valid).toBe(true);

    const ydoc = new Y.Doc();
    const writeRes = WriteMediaProjectToYDocDetailed(ydoc, audioSpec);
    expect(writeRes.Written).toBe(true);
    const roundTripped = ReadMediaProjectFromYDoc(ydoc);
    expect(roundTripped?.MediaKind).toBe('audio');
    if (roundTripped?.MediaKind === 'audio') {
      expect(roundTripped.Audio.NarrationSettings).toEqual(audioSpec.Audio.NarrationSettings);
      expect(roundTripped.Audio.SpeakersById['spk-1'].TTSModelID).toBe('mod-openai');
    }
    ydoc.destroy();

    // Reject out-of-range Speed and Stability
    const invalidVideo = CreateVideoMediaProjectSpec('proj-vid', 'Video', {
      OneSentence: 'Test',
      Audience: 'Exec',
      Purpose: 'Demo',
      TargetDurationTicks: 30000,
      Formats: ['16:9'],
    });
    invalidVideo.Video.NarrationSettings = { Speed: 9.0, Stability: 2.5 };
    const invalidCheck = ValidateMediaProjectSpec(invalidVideo);
    expect(invalidCheck.Valid).toBe(false);
    expect(invalidCheck.Errors.some((e) => e.Path === 'Video.NarrationSettings.Speed')).toBe(true);
    expect(invalidCheck.Errors.some((e) => e.Path === 'Video.NarrationSettings.Stability')).toBe(true);
  });

  it('validates safe audio preview URLs and builds sorted catalog options from raw records', () => {
    expect(IsSafeAudioPreviewUrl('https://cdn.example.com/voice.mp3')).toBe(true);
    expect(IsSafeAudioPreviewUrl('http://localhost:4097/preview.mp3')).toBe(true);
    expect(IsSafeAudioPreviewUrl('http://127.0.0.1:4097/preview.mp3')).toBe(true);
    expect(IsSafeAudioPreviewUrl('javascript:alert(1)')).toBe(false);
    expect(IsSafeAudioPreviewUrl('data:audio/mpeg;base64,AAA')).toBe(false);
    expect(IsSafeAudioPreviewUrl('http://untrusted.example.com/a.mp3')).toBe(false);

    const built = BuildTTSCatalogModelsFromRawRecords([
      {
        ID: 'm-llm',
        Name: 'GPT-5',
        AIModelType: 'LLM',
        IsActive: true,
        PowerRank: 99,
        ActiveInferenceVendors: [{ VendorID: 'v1', VendorName: 'OpenAI', DriverClass: 'OpenAILLM', Priority: 1 }],
      },
      {
        ID: 'm-openai',
        Name: 'OpenAI TTS',
        AIModelType: 'TTS',
        APIName: 'gpt-4o-mini-tts',
        IsActive: true,
        PowerRank: 10,
        ActiveInferenceVendors: [
          { VendorID: 'v-openai', VendorName: 'OpenAI', DriverClass: 'OpenAIAudioGenerator', APIName: 'gpt-4o-mini-tts', Priority: 10, IsConfigured: true },
        ],
      },
    ]);
    expect(built).toHaveLength(1);
    expect(built[0].ModelID).toBe('m-openai');
    expect(built[0].Capabilities.SupportsInstructions).toBe(true);
    expect(built[0].Voices.length).toBeGreaterThanOrEqual(10);
  });
});
