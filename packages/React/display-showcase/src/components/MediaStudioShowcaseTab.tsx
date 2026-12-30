import { useMemo, useState } from 'react';
import {
  CreateStarterMediaProjectSpec,
  GetDefaultCatalogVoicesForDriver,
  InferTTSCapabilities,
  type AudioMediaProjectSpec,
  type ImageMediaProjectSpec,
  type MediaKind,
  type MediaProjectSpec,
  type MediaStudioCommentThread,
  type MediaStudioSuggestionItem,
  type MediaTrack,
  type MediaTranscriptCue,
  type MediaTTSModelOption,
  type VideoMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import { MJMediaPlayer, MJMediaStudio } from '@memberjunction/artifacts-react';
import { MJConnectedMediaStudio } from '@memberjunction/artifacts-react/mj';
import type { IMetadataProvider } from '@memberjunction/core';
import { MediaTTSShowcasePanel } from './MediaTTSShowcasePanel.js';

export type MediaShowcaseSubView = 'studio' | 'player';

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

// Deterministic waveform amplitude contour for synthetic ICF Executive Briefing audio
const ICF_AUDIO_PEAKS: number[] = Array.from({ length: 72 }, (_, i) => {
  const wave = Math.abs(Math.sin(i * 0.28) * 0.6 + Math.cos(i * 0.13) * 0.3);
  return Math.max(0.12, Math.min(0.98, Math.round((wave + 0.12) * 100) / 100));
});

const ICF_AUDIO_TRACKS: MediaTrack[] = [
  {
    Id: 'icf-q4-briefing-audio',
    Kind: 'audio',
    Url: 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA',
    MimeType: 'audio/wav',
    Label: 'ICF Q4 Artisanal Dairy Export Briefing',
    Peaks: ICF_AUDIO_PEAKS,
  },
];

const ICF_TRANSCRIPT_CUES: MediaTranscriptCue[] = [
  {
    Id: 'cue-1',
    StartMs: 0,
    EndMs: 12000,
    SpeakerLabel: 'Claire Dubois',
    Text: 'Welcome to the International Cheese Federation Q4 Artisanal Dairy Briefing. Alpine Reserve exports rose 18.4% year-over-year across member cooperatives.',
  },
  {
    Id: 'cue-2',
    StartMs: 12000,
    EndMs: 26000,
    SpeakerLabel: 'Marcus Vance',
    Text: 'Cave-aged Comté and Gruyère PDO led cold-chain volume growth in North America, with zero compliance exceptions across 42 certified creameries.',
  },
  {
    Id: 'cue-3',
    StartMs: 26000,
    EndMs: 42000,
    SpeakerLabel: 'Claire Dubois',
    Text: 'Next quarter, More Cheese launches automated provenance tagging and direct retail tasting kits for regional guild partners.',
  },
];

function buildIcfSvgArtwork(title: string, subtitle: string, bg: string, accent: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg}"/><stop offset="100%" stop-color="${accent}"/></linearGradient></defs>
    <rect width="960" height="540" fill="url(#g)"/>
    <circle cx="760" cy="140" r="170" fill="rgba(255,255,255,0.08)"/>
    <circle cx="180" cy="440" r="210" fill="rgba(255,255,255,0.06)"/>
    <text x="64" y="130" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="22" font-weight="600" letter-spacing="2">INTERNATIONAL CHEESE FEDERATION · MORE CHEESE</text>
    <text x="64" y="250" fill="#ffffff" font-family="system-ui,sans-serif" font-size="52" font-weight="700">${title}</text>
    <text x="64" y="318" fill="#e2e8f0" font-family="system-ui,sans-serif" font-size="28">${subtitle}</text>
    <rect x="64" y="376" width="220" height="46" rx="23" fill="rgba(255,255,255,0.18)"/>
    <text x="94" y="406" fill="#ffffff" font-family="system-ui,sans-serif" font-size="18" font-weight="600">Q4 Executive Edition</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function buildIcfVideoSpec(): VideoMediaProjectSpec {
  const spec = CreateStarterMediaProjectSpec(
    'video',
    'ICF Q4 Artisanal Dairy Export Briefing',
    {
      Prompt: 'Highlight 18.4% YoY Alpine Reserve growth, 42 certified creameries, and More Cheese Q1 tasting kit launch.',
      Audience: 'ICF Board & Regional Guild Directors',
      Purpose: 'Align board members on Q4 export momentum and Q1 provenance roadmap',
      ArchetypeName: 'Executive KPI Briefing',
      VideoFormat: '16:9',
      VideoDurationSeconds: 45,
      NarrationSettings: {
        InheritFromBrandKit: false,
        TTSModelID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
        TTSModelName: 'OpenAI TTS',
        TTSVendorName: 'OpenAI',
        VoiceID: 'coral',
        VoiceName: 'Coral',
        Speed: 1.0,
        Instructions: 'Warm, authoritative executive briefing',
      },
    },
    'icf-proj-video-q4',
  ) as VideoMediaProjectSpec;

  spec.Video.BeatsById = {
    'beat-hook': {
      BeatID: 'beat-hook',
      OrderKey: 'a0',
      Label: 'Opening Hook',
      DurationTicks: 10000,
      OnScreenText: ['ICF Q4 Export Surge', '+18.4% Alpine Reserve YoY'],
    },
    'beat-kpi': {
      BeatID: 'beat-kpi',
      OrderKey: 'a1',
      Label: 'Regional KPI Deep Dive',
      DurationTicks: 18000,
      OnScreenText: ['42 Certified Creameries', '100% Cold-Chain Compliance'],
    },
    'beat-cta': {
      BeatID: 'beat-cta',
      OrderKey: 'a2',
      Label: 'Q1 Provenance Roadmap',
      DurationTicks: 17000,
      OnScreenText: ['More Cheese Retail Tasting Kits', 'Launch Window: Q1 2027'],
    },
  };
  spec.Video.SlottedModulesById = {
    'beat-kpi': {
      ModuleID: 'mod-kpi-card',
      BeatKey: 'beat-kpi',
      Name: 'KPI Metric Highlight',
      SlotSchema: [
        { Key: 'Headline', Label: 'KPI Headline', Type: 'text', Required: true },
        { Key: 'GrowthPct', Label: 'YoY Growth (%)', Type: 'number', Min: -100, Max: 500 },
        { Key: 'Emphasis', Label: 'Badge Style', Type: 'enum', AllowedValues: ['Positive', 'Neutral', 'Highlight'] },
      ],
      SlotValues: {
        Headline: 'Alpine Reserve Export Volume',
        GrowthPct: 18.4,
        Emphasis: 'Positive',
      },
    },
  };
  spec.SourcesById = {
    'src-q4-exports': {
      SourceID: 'src-q4-exports',
      Kind: 'query',
      Label: 'Query: ICF Q4 Export Volume by Cooperative',
    },
    'src-board-deck': {
      SourceID: 'src-board-deck',
      Kind: 'artifact',
      Label: 'Slides: ICF Annual Guild Summit Deck',
    },
  };
  return spec;
}

function buildIcfAudioSpec(): AudioMediaProjectSpec {
  const spec = CreateStarterMediaProjectSpec(
    'audio',
    'More Cheese Executive Podcast — Gruyère PDO Harvest',
    {
      Prompt: 'Two-host executive audio briefing summarizing Q4 harvest yields and specialty retail expansion.',
      Audience: 'ICF Member Cooperatives',
      AudioFormatStyle: 'podcast',
      AudioOutputFormat: 'mp3',
      NarrationSettings: {
        InheritFromBrandKit: false,
        TTSModelID: '76D7649A-8C1D-4E54-9680-1141CF7EB26B',
        TTSModelName: 'Eleven v4',
        TTSVendorName: 'Eleven Labs',
        VoiceID: 'rachel',
        VoiceName: 'Rachel',
        Speed: 1.0,
      },
    },
    'icf-proj-audio-q4',
  ) as AudioMediaProjectSpec;

  spec.Audio.SpeakersById = {
    'spk-claire': { SpeakerID: 'spk-claire', Name: 'Claire Dubois', Provider: 'Eleven Labs', VoiceID: 'rachel', VoiceName: 'Rachel' },
    'spk-marcus': { SpeakerID: 'spk-marcus', Name: 'Marcus Vance', Provider: 'OpenAI', VoiceID: 'onyx', VoiceName: 'Onyx' },
  };
  spec.Audio.BeatsById = {
    'ch-intro': { BeatID: 'ch-intro', OrderKey: 'a0', Label: 'Q4 Harvest Overview', DurationTicks: 12000 },
    'ch-exports': { BeatID: 'ch-exports', OrderKey: 'a1', Label: 'North America Exports', DurationTicks: 14000 },
    'ch-next': { BeatID: 'ch-next', OrderKey: 'a2', Label: 'Q1 Provenance Launch', DurationTicks: 16000 },
  };
  spec.Audio.NarrationLinesById = {
    'l-1': ICF_TRANSCRIPT_CUES[0]?.Text ?? '',
    'l-2': ICF_TRANSCRIPT_CUES[1]?.Text ?? '',
    'l-3': ICF_TRANSCRIPT_CUES[2]?.Text ?? '',
  };
  spec.Audio.LineMetaById = {
    'l-1': { LineID: 'l-1', BeatID: 'ch-intro', OrderKey: 'a0', SpeakerID: 'spk-claire' },
    'l-2': { LineID: 'l-2', BeatID: 'ch-exports', OrderKey: 'a1', SpeakerID: 'spk-marcus' },
    'l-3': { LineID: 'l-3', BeatID: 'ch-next', OrderKey: 'a2', SpeakerID: 'spk-claire' },
  };
  return spec;
}

function buildIcfImageSpec(): ImageMediaProjectSpec {
  const spec = CreateStarterMediaProjectSpec(
    'image',
    '2026 World Cheese Championship Hero Poster',
    {
      Prompt: 'Editorial studio hero banner showcasing Alpine Reserve wheels with warm golden lighting.',
      Audience: 'Guild Partners & Specialty Retailers',
      ImageStylePreset: 'editorial',
      ImageAspectRatio: '16:9',
      ImageOutputFormat: 'png',
    },
    'icf-proj-image-hero',
  ) as ImageMediaProjectSpec;

  spec.Image.IterationsById = {
    'iter-1': {
      IterationID: 'iter-1',
      OrderKey: 'a0',
      Prompt: 'Warm editorial cheese championship hero banner, golden alpine lighting',
      EditMode: 'generate',
      CreatedAt: '2026-12-28T14:00:00Z',
    },
  };
  spec.Image.VariantsById = {
    'var-alpine': {
      VariantID: 'var-alpine',
      IterationID: 'iter-1',
      Width: 1920,
      Height: 1080,
      Format: 'png',
      IsSelected: true,
      IsPublished: false,
      Label: 'Alpine Dusk Editorial',
      CreatedAt: '2026-12-28T14:00:00Z',
    },
    'var-emerald': {
      VariantID: 'var-emerald',
      IterationID: 'iter-1',
      Width: 1920,
      Height: 1080,
      Format: 'png',
      IsSelected: false,
      IsPublished: false,
      Label: 'Pasture Emerald Reserve',
      CreatedAt: '2026-12-28T14:02:00Z',
    },
  };
  spec.Image.RegionAnnotations = {
    'ann-1': {
      AnnotationID: 'ann-1',
      VariantID: 'var-alpine',
      X: 0.28,
      Y: 0.45,
      Label: 'Headline Contrast',
      Note: 'Ensure title lockup passes WCAG AAA over banner gradient.',
    },
  };
  return spec;
}

export interface MediaStudioShowcaseTabProps {
  Provider?: IMetadataProvider | null;
  InitialSubView?: MediaShowcaseSubView;
  InitialKind?: MediaKind;
}

/**
 * Interactive showcase tab exercising React 19 L1R/L2R Media Studio (`MJMediaStudio`,
 * `MJConnectedMediaStudio`), Media Player (`MJMediaPlayer`), and Catalog TTS (`MJMediaTTSSettings`)
 * mounted directly over framework-free L1 Vanilla DOM controllers.
 */
export function MediaStudioShowcaseTab(props: MediaStudioShowcaseTabProps) {
  const initialSub: MediaShowcaseSubView = useMemo(() => {
    if (props.InitialSubView) return props.InitialSubView;
    if (typeof window !== 'undefined') {
      const sub = new URLSearchParams(window.location.search).get('sub');
      if (sub === 'player') return 'player';
    }
    return 'studio';
  }, [props.InitialSubView]);

  const initialKind: MediaKind = useMemo(() => {
    if (props.InitialKind) return props.InitialKind;
    if (typeof window !== 'undefined') {
      const k = new URLSearchParams(window.location.search).get('kind');
      if (k === 'audio' || k === 'image' || k === 'video') return k;
    }
    return 'video';
  }, [props.InitialKind]);

  const [subView, setSubView] = useState<MediaShowcaseSubView>(initialSub);
  const [kind, setKind] = useState<MediaKind>(initialKind);
  const [specsByKind, setSpecsByKind] = useState<Record<MediaKind, MediaProjectSpec>>(() => ({
    video: buildIcfVideoSpec(),
    audio: buildIcfAudioSpec(),
    image: buildIcfImageSpec(),
  }));
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<MediaStudioSuggestionItem[]>([
    {
      SuggestionID: 'sug-icf-1',
      TargetKind: 'brief',
      AuthorName: 'Media Producer Agent',
      Rationale: 'Clarify Q1 European & North American guild distribution scope',
      OriginalValue: 'Align board members on Q4 export momentum',
      ProposedValue: 'Align board members on +18.4% Q4 Alpine Reserve export growth and Q1 retail tasting kits',
      Status: 'pending',
    },
  ]);
  const [comments, setComments] = useState<MediaStudioCommentThread[]>([
    {
      ThreadID: 'th-icf-1',
      AuthorName: 'Claire Dubois',
      Body: '@MediaProducer highlight the 42 certified creameries stat in Beat 2.',
      CreatedAt: '2026-12-28T16:10:00Z',
      Resolved: false,
      AgentMentions: ['MediaProducer'],
      AgentReply: 'Updated KPI beat slot headline and added 100% cold-chain compliance copy.',
      Anchor: {
        AnchorType: 'TimelineRange',
        BeatID: 'beat-kpi',
        StartOffsetTicks: 2000,
        EndOffsetTicks: 6000,
        ComputedStartSec: 12,
        ComputedEndSec: 16,
      },
    },
  ]);

  const imageVariantUrls = useMemo(
    () => ({
      'var-alpine': buildIcfSvgArtwork('World Cheese Championship', 'Alpine Reserve · 2026 Editorial Collection', '#0f172a', '#264faf'),
      'var-emerald': buildIcfSvgArtwork('Pasture Reserve Harvest', '42 Certified Guild Creameries · Q4 Report', '#064e3b', '#0f766e'),
    }),
    [],
  );

  const activeSpec = specsByKind[kind];
  const useConnected = Boolean(props.Provider);

  const sharedStudioProps = {
    Spec: activeSpec,
    CanRequestDirectRender: true,
    ShowOpenInStudioButton: true,
    BrandKitBadgeLabel: 'ICF Primary Brand Kit',
    BrandKitVoiceTone: 'Crisp & Editorial',
    PlayerTracks: kind === 'audio' ? ICF_AUDIO_TRACKS : [],
    TranscriptCues: kind === 'audio' ? ICF_TRANSCRIPT_CUES : undefined,
    ImageVariantUrls: imageVariantUrls,
    StatusNotice: statusNotice,
    Suggestions: suggestions,
    CommentThreads: comments,
    OnSpecChange: (nextSpec: MediaProjectSpec) => {
      setSpecsByKind((prev) => ({ ...prev, [nextSpec.MediaKind]: nextSpec }));
    },
    OnRequestRender: () => {
      setStatusNotice(`Queued ${kind} render via L1R/L2R Media Studio for "${activeSpec.Title}".`);
    },
    OnOpenPublishModal: () => {
      setStatusNotice(`Opened governed Publish Cut flow for "${activeSpec.Title}".`);
    },
    OnAcceptSuggestion: (sug: MediaStudioSuggestionItem) => {
      setSuggestions((prev) =>
        prev.map((s) => (s.SuggestionID === sug.SuggestionID ? { ...s, Status: 'accepted' } : s)),
      );
      setStatusNotice(`Accepted proposal from ${sug.AuthorName}.`);
    },
    OnRejectSuggestion: (sug: MediaStudioSuggestionItem) => {
      setSuggestions((prev) =>
        prev.map((s) => (s.SuggestionID === sug.SuggestionID ? { ...s, Status: 'rejected' } : s)),
      );
    },
    OnSubmitComment: (c: { Label: string; Body: string; Pin: { X: number; Y: number } | null; PlayheadMs: number }) => {
      setComments((prev) => [
        {
          ThreadID: `th-${Date.now()}`,
          AuthorName: 'Claire Dubois',
          Body: c.Body,
          CreatedAt: new Date().toISOString(),
          Resolved: false,
          AgentMentions: [],
          Anchor: c.Pin
            ? {
                AnchorType: 'ImageRegion',
                VariantID: 'var-alpine',
                X: c.Pin.X,
                Y: c.Pin.Y,
                Label: c.Label || 'Region note',
              }
            : {
                AnchorType: 'TimelineRange',
                BeatID: 'beat-hook',
                StartOffsetTicks: c.PlayheadMs,
                EndOffsetTicks: c.PlayheadMs + 2000,
                ComputedStartSec: Math.round(c.PlayheadMs / 1000),
                ComputedEndSec: Math.round(c.PlayheadMs / 1000) + 2,
              },
        },
        ...prev,
      ]);
    },
    OnResolveComment: (threadId: string) => {
      setComments((prev) =>
        prev.map((t) => (t.ThreadID === threadId ? { ...t, Resolved: true } : t)),
      );
    },
  };

  return (
    <section
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        padding: '16px',
        width: '100%',
        boxSizing: 'border-box',
      }}
      data-testid="media-studio-showcase-tab"
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
          padding: '10px 14px',
          borderRadius: '10px',
          border: '1px solid var(--mj-border-default)',
          background: 'var(--mj-bg-surface-card)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="showcase-btn"
            data-variant={subView === 'studio' ? 'primary' : undefined}
            data-testid="media-showcase-sub-studio"
            onClick={() => setSubView('studio')}
          >
            Media Studio (L1R / L2R)
          </button>
          <button
            type="button"
            className="showcase-btn"
            data-variant={subView === 'player' ? 'primary' : undefined}
            data-testid="media-showcase-sub-player"
            onClick={() => setSubView('player')}
          >
            Media Player + Catalog TTS
          </button>
        </div>

        {subView === 'studio' ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {(['video', 'audio', 'image'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className="showcase-btn"
                data-variant={kind === k ? 'primary' : undefined}
                data-testid={`media-showcase-kind-${k}`}
                onClick={() => setKind(k)}
              >
                {k === 'video' ? 'Video Production' : k === 'audio' ? 'Audio Production' : 'Image Production'}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {subView === 'studio' ? (
        useConnected ? (
          <MJConnectedMediaStudio
            Provider={props.Provider}
            CatalogModelsOverride={SHOWCASE_TTS_MODELS}
            {...sharedStudioProps}
          />
        ) : (
          <MJMediaStudio TTSModels={SHOWCASE_TTS_MODELS} {...sharedStudioProps} />
        )
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)',
            gap: '16px',
            alignItems: 'start',
          }}
          data-testid="media-showcase-player-tts-grid"
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              padding: '14px',
              borderRadius: '10px',
              border: '1px solid var(--mj-border-default)',
              background: 'var(--mj-bg-surface-card)',
            }}
          >
            <h2 style={{ margin: 0, fontSize: '15px', color: 'var(--mj-text-primary)' }}>
              MJMediaPlayer (React 19 L1R · Precomputed Waveform + Synced ICF Transcript)
            </h2>
            <MJMediaPlayer
              Tracks={ICF_AUDIO_TRACKS}
              Transcript={ICF_TRANSCRIPT_CUES}
              ShowWaveform={true}
              ShowTranscript={true}
              ShowTranscriptToggle={true}
              TranscriptPosition="bottom"
              TestId="showcase-react-media-player"
            />
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              padding: '14px',
              borderRadius: '10px',
              border: '1px solid var(--mj-border-default)',
              background: 'var(--mj-bg-surface-card)',
            }}
          >
            <h2 style={{ margin: 0, fontSize: '15px', color: 'var(--mj-text-primary)' }}>
              Catalog TTS Model, Voice &amp; Multi-Speaker Settings (L1R / L2R)
            </h2>
            <MediaTTSShowcasePanel Connected={useConnected} />
          </div>
        </div>
      )}
    </section>
  );
}