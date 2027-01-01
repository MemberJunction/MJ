import { describe, expect, it } from 'vitest';
import {
  BuildMediaBeatStripItems,
  BuildTranscriptCuesFromMediaSpec,
  ClampTimeMs,
  ComputeContainedImageRect,
  ComputeScrubFraction,
  CreateStarterMediaProjectSpec,
  FindSlottedModuleForBeat,
  DownsamplePeaks,
  ExtractMediaSidecarFileIds,
  FindActiveCueIndex,
  FindPrimaryAudioRendition,
  FindVideoRenditionForFormat,
  FormatMediaStatusLabel,
  FormatTicksAsTimecode,
  FormatTimeMs,
  NextPlaybackState,
  ParseWaveformPeaksJson,
  ParseWebVtt,
  ResolveMediaStudioRenderAction,
  ResolveMediaStudioStatus,
  ResolveTimelineCommentAnchorAtPlayhead,
  ResolveTranscriptToggleVisible,
  ResolveTranscriptVisible,
  SpeakerColor,
  type MediaTranscriptCue,
  type VideoMediaProjectSpec,
} from '../../index.js';

describe('L0 Media Player state, cues, WebVTT, and waveform math', () => {
  it('transitions MediaPlaybackState deterministically across lifecycle events', () => {
    expect(NextPlaybackState('loadstart', 'idle', { IsPlaying: false, ReadyState: 0, Ended: false })).toBe('loading');
    expect(NextPlaybackState('canplay', 'loading', { IsPlaying: false, ReadyState: 3, Ended: false })).toBe('ready');
    expect(NextPlaybackState('playing', 'ready', { IsPlaying: true, ReadyState: 4, Ended: false })).toBe('playing');
    expect(NextPlaybackState('waiting', 'playing', { IsPlaying: true, ReadyState: 1, Ended: false })).toBe('buffering');
    expect(NextPlaybackState('seeked', 'buffering', { IsPlaying: false, ReadyState: 3, Ended: false })).toBe('ready');
    expect(NextPlaybackState('pause', 'playing', { IsPlaying: false, ReadyState: 4, Ended: false })).toBe('paused');
    expect(NextPlaybackState('ended', 'playing', { IsPlaying: false, ReadyState: 4, Ended: true })).toBe('ended');
    expect(NextPlaybackState('pause', 'ended', { IsPlaying: false, ReadyState: 4, Ended: true })).toBe('ended');
    expect(NextPlaybackState('error', 'playing', { IsPlaying: false, ReadyState: 0, Ended: false })).toBe('error');
    expect(FormatMediaStatusLabel('buffering')).toBe('Buffering…');
  });

  it('finds active transcript cues and formats timestamps cleanly', () => {
    const cues: MediaTranscriptCue[] = [
      { Id: 'c1', StartMs: 0, EndMs: 4000, SpeakerLabel: 'Claire Dubois', Text: 'Opening' },
      { Id: 'c2', StartMs: 5000, SpeakerLabel: 'Marcus Vance', Text: 'Middle' },
      { Id: 'c3', StartMs: 12000, Text: 'Closing' },
    ];
    expect(FindActiveCueIndex(cues, 1500)).toBe(0);
    expect(FindActiveCueIndex(cues, 4500)).toBe(-1); // gap between EndMs 4000 and StartMs 5000
    expect(FindActiveCueIndex(cues, 8000)).toBe(1); // EndMs omitted -> runs until 12000
    expect(FindActiveCueIndex(cues, 99999)).toBe(2);
    expect(FormatTimeMs(0)).toBe('0:00');
    expect(FormatTimeMs(65_000)).toBe('1:05');
    expect(FormatTimeMs(3_661_000)).toBe('1:01:01');
    expect(SpeakerColor('Claire Dubois')).toBe(SpeakerColor('Claire Dubois'));
    expect(SpeakerColor('Claire Dubois')).toMatch(/^var\(--mj-/);
  });

  it('parses WebVTT captions with voice tags, multi-line bodies, and BOM', () => {
    const vtt = `\uFEFFWEBVTT

NOTE ICF Q4 briefing captions

cue-2
00:00:12.000 --> 00:00:18.500
<v Marcus Vance>Alpine Reserve grew <b>18.4%</b></v>

00:00:00.000 --> 00:00:06.250
<v Claire Dubois>Welcome to the ICF briefing.</v>
`;
    const parsed = ParseWebVtt(vtt);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ StartMs: 0, EndMs: 6250, SpeakerLabel: 'Claire Dubois', Text: 'Welcome to the ICF briefing.' });
    expect(parsed[1]).toMatchObject({ Id: 'cue-2', StartMs: 12000, EndMs: 18500, SpeakerLabel: 'Marcus Vance', Text: 'Alpine Reserve grew 18.4%' });
  });

  it('downsamples PCM samples and parses peaks.json sidecars safely', () => {
    const samples = new Float32Array([0, 0.25, -0.5, 1.0, -0.25, 0.5, 0.1, 0.2]);
    const maxAbs = DownsamplePeaks(samples, 4, 'max-abs');
    expect(maxAbs[0]).toBeCloseTo(0.25, 5);
    expect(maxAbs[1]).toBeCloseTo(1, 5);
    expect(maxAbs[2]).toBeCloseTo(0.5, 5);
    expect(maxAbs[3]).toBeCloseTo(0.2, 5);
    const rms = DownsamplePeaks(samples, 2, 'rms');
    expect(rms).toHaveLength(2);
    expect(rms[0]).toBe(1);

    expect(ParseWaveformPeaksJson('{"peaks":[0.2, 0.8, 0.4]}')).toEqual([0.25, 1, 0.5]);
    expect(ParseWaveformPeaksJson([0, 0, 0])).toEqual([0, 0, 0]);
    expect(ParseWaveformPeaksJson('not json')).toBeNull();
    expect(ResolveTranscriptVisible(true, true, false)).toBe(false);
    expect(ResolveTranscriptToggleVisible(true, true, true)).toBe(true);
    expect(ClampTimeMs(5000, 3000)).toBe(3000);
    expect(ComputeScrubFraction(1500, 3000)).toBe(0.5);
  });
});

describe('L0 Media Studio state, status, timeline, and geometry', () => {
  it('scaffolds starter specs for video, audio, and image with safe status & render actions', () => {
    const vid = CreateStarterMediaProjectSpec('video', 'ICF Q4 Export Film', {
      Prompt: 'Summarize Q4 alpine yields',
      Audience: 'ICF Board',
      VideoDurationSeconds: 45,
      VideoFormat: '16:9',
    }) as VideoMediaProjectSpec;

    expect(vid.MediaKind).toBe('video');
    expect(vid.Video.Brief.TargetDurationTicks).toBe(45_000);
    expect(ResolveMediaStudioStatus(vid, false)).toEqual({ Variant: 'draft', Label: 'Draft' });
    expect(ResolveMediaStudioStatus(vid, true)).toEqual({ Variant: 'rendered', Label: 'Rendered' });
    expect(ResolveMediaStudioRenderAction('video', false).Label).toBe('Render Video');
    expect(ResolveMediaStudioRenderAction('audio', false).Label).toBe('Render Audio');
    expect(ResolveMediaStudioRenderAction('image', false).Label).toBe('Generate Image');

    const beats = BuildMediaBeatStripItems(vid);
    expect(beats).toHaveLength(1);
    expect(beats[0].Timecode).toBe('00:00');
    expect(FormatTicksAsTimecode(65_400, 1000, true)).toBe('01:05.4');
  });

  it('builds transcript cues, timeline anchors, renditions, and contained image rects accurately', () => {
    const aud = CreateStarterMediaProjectSpec('audio', 'More Cheese Podcast', {
      Prompt: 'Discuss Gruyère PDO',
    });
    if (aud.MediaKind === 'audio') {
      aud.Audio.SpeakersById['spk-1'] = { SpeakerID: 'spk-1', Name: 'Claire Dubois', Provider: 'OpenAI', VoiceID: 'coral' };
      aud.Audio.NarrationLinesById['l1'] = 'Welcome to More Cheese.';
      aud.Audio.LineMetaById['l1'] = { LineID: 'l1', BeatID: 'beat-intro', OrderKey: 'a0', SpeakerID: 'spk-1' };
      aud.RenditionsById = {
        r1: { RenditionID: 'r1', FileID: 'file-audio-1', Format: 'mp3', RecipeKey: 'audio-master' },
        r2: { RenditionID: 'r2', FileID: 'file-vtt-1', Format: 'vtt', RecipeKey: 'captions-vtt' },
        r3: { RenditionID: 'r3', FileID: 'file-peaks-1', Format: 'json', RecipeKey: 'waveform-peaks' },
      };
    }
    const cues = BuildTranscriptCuesFromMediaSpec(aud);
    expect(cues).toHaveLength(1);
    expect(cues[0].SpeakerLabel).toBe('Claire Dubois');

    const anchor = ResolveTimelineCommentAnchorAtPlayhead(aud, 3000, 'Intro quote');
    expect(anchor?.AnchorType).toBe('TimelineRange');
    expect(anchor?.BeatID).toBe('beat-intro');

    expect(FindPrimaryAudioRendition(aud)?.FileID).toBe('file-audio-1');
    expect(ExtractMediaSidecarFileIds(aud)).toEqual({
      PosterFileID: null,
      CaptionsFileID: 'file-vtt-1',
      PeaksFileID: 'file-peaks-1',
    });

    const vid = CreateStarterMediaProjectSpec('video', 'ICF Reel');
    vid.RenditionsById = {
      v16: { RenditionID: 'v16', FileID: 'f-16', Format: 'mp4', RecipeKey: 'video-16:9' },
    };
    expect(FindVideoRenditionForFormat(vid, '16:9')?.FileID).toBe('f-16');
    expect(FindVideoRenditionForFormat(vid, '9:16', false)).toBeNull();
    expect(FindVideoRenditionForFormat(vid, '9:16', true)?.FileID).toBe('f-16');

    expect(ComputeContainedImageRect(400, 200, 1000, 1000)).toEqual({
      Left: 100,
      Top: 0,
      Width: 200,
      Height: 200,
    });
  });

  it('M-3: resolves slotted modules via beat.SlotModuleID and beat.BeatKey before BeatID fallback', () => {
    const spec = CreateStarterMediaProjectSpec('video', 'ICF Module Lookup');
    if (spec.MediaKind !== 'video') throw new Error('expected video');
    spec.Video.BeatsById['b1#2'] = {
      BeatID: 'b1#2',
      BeatKey: 'hook_imported',
      SlotModuleID: 'mod_second',
      OrderKey: 'a',
      Label: 'Renamed Imported Beat',
      DurationTicks: 5000,
    };
    spec.Video.SlottedModulesById = {
      mod_second: {
        ModuleID: 'mod_second',
        BeatKey: 'hook_imported',
        SlotSchema: [{ Key: 'headline', Label: 'Headline', Type: 'text', DefaultValue: 'Hello' }],
        SlotValues: { headline: 'Matched via SlotModuleID' },
      },
    };
    const foundBySlotModId = FindSlottedModuleForBeat(spec, 'b1#2');
    expect(foundBySlotModId?.ModuleID).toBe('mod_second');

    // Without SlotModuleID, still matches via beat.BeatKey
    delete spec.Video.BeatsById['b1#2'].SlotModuleID;
    const foundByBeatKey = FindSlottedModuleForBeat(spec, 'b1#2');
    expect(foundByBeatKey?.ModuleID).toBe('mod_second');
  });

  it('CodeQL cyber guards: ParseWebVtt runs linear-time on pathological <v. input, strips nested tags, and avoids double-unescaping', () => {
    const pathological = 'WEBVTT\n\n00:00.000 --> 00:05.000\n<v.' + '!.'.repeat(5000) + 'Speaker>Safe text';
    const startMs = Date.now();
    const redosCues = ParseWebVtt(pathological);
    expect(Date.now() - startMs).toBeLessThan(200);
    expect(redosCues.length).toBe(1);
    expect(redosCues[0]?.Text).toBe('Safe text');

    const nestedTagVtt = [
      'WEBVTT',
      '',
      '00:00.000 --> 00:04.000',
      '<v.host.lead Claire Dubois><scr<script>ipt>alert(1)</script>ICF &amp;lt;b&amp;gt;Briefing&amp;lt;/b&amp;gt; &amp; &lt;ok&gt;</v>',
    ].join('\n');
    const cues = ParseWebVtt(nestedTagVtt);
    expect(cues).toHaveLength(1);
    expect(cues[0]?.SpeakerLabel).toBe('Claire Dubois');
    expect(cues[0]?.Text).not.toContain('<script');
    expect(cues[0]?.Text).toBe('alert(1)ICF &lt;b&gt;Briefing&lt;/b&gt; & <ok>');
  });

});
