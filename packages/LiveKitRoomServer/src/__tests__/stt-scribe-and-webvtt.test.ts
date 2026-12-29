import { describe, expect, it, vi } from 'vitest';
import { BaseSpeechToText, type AudioModel, type SpeechResult, type SpeechToTextParams } from '@memberjunction/ai';
import { UserInfo } from '@memberjunction/core';
import {
  FormatWebVTT,
  FormatWebVTTTimestamp,
  LIVEKIT_TRANSCRIPTION_TOPIC,
  LiveKitCaptionsScribeService,
  type ICaptionsScribePersistence,
  type WebVTTCaptionSegment,
} from '../index';

class FakeSpeechToTextDriver extends BaseSpeechToText {
  public Calls: SpeechToTextParams[] = [];

  constructor(private readonly responder: (params: SpeechToTextParams) => SpeechResult) {
    super('fake-stt-key');
  }

  public override async SpeechToText(params: SpeechToTextParams): Promise<SpeechResult> {
    this.Calls.push(params);
    return this.responder(params);
  }

  public override async GetModels(): Promise<AudioModel[]> {
    return [];
  }

  public override async GetSupportedMethods(): Promise<string[]> {
    return ['SpeechToText'];
  }
}

describe('LiveKitCaptionsScribeService & WebVTT formatting (captions-transcript-webvtt / BaseSpeechToText)', () => {
  it('formats WebVTT timestamps cleanly and escapes unsafe characters in cue text and voice tags', () => {
    expect(FormatWebVTTTimestamp(0)).toBe('00:00:00.000');
    expect(FormatWebVTTTimestamp(65_432)).toBe('00:01:05.432');
    expect(FormatWebVTTTimestamp(3_661_009)).toBe('01:01:01.009');

    const vtt = FormatWebVTT([
      {
        Sequence: 0,
        SegmentId: 's-1',
        StartMs: 1000,
        EndMs: 3500,
        SpeakerLabel: 'Alice <Host>',
        Text: 'Q1 <targets> & OKRs\r\nlooks good',
        IsFinal: true,
      },
      {
        Sequence: 1,
        SegmentId: 's-2',
        StartMs: 4000,
        EndMs: 5200,
        Text: 'No speaker tag cue',
        IsFinal: true,
      },
    ]);

    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true);
    expect(vtt).toContain('00:00:01.000 --> 00:00:03.500');
    expect(vtt).toContain('<v Alice Host>Q1 &lt;targets&gt; &amp; OKRs\nlooks good');
    expect(vtt).toContain('00:00:04.000 --> 00:00:05.200\nNo speaker tag cue');
  });

  it('transcribes server audio chunks with BaseSpeechToText, publishes lk.transcription, persists segments, and saves WebVTT sidecar to Meeting.CaptionsFileID', async () => {
    const createdTranscripts: Array<{ MeetingID: string; TranscriptID: string; TranscriptionRunID: string }> = [];
    const savedSegments: WebVTTCaptionSegment[] = [];
    const finalized: Array<{ MeetingID: string; TranscriptID: string; CaptionsFileID: string | null; SegmentCount: number }> = [];
    const published: Array<{ room: string; payload: string; attrs: Readonly<Record<string, string>> }> = [];

    const persistence: ICaptionsScribePersistence = {
      CreateTranscriptSession: vi.fn(async (params) => {
        const res = { TranscriptID: 'tr-101', TranscriptionRunID: 'run-202' };
        createdTranscripts.push({ MeetingID: params.MeetingID, ...res });
        return res;
      }),
      AppendSegment: vi.fn(async (params) => {
        savedSegments.push(params.Segment);
      }),
      FinalizeTranscript: vi.fn(async (params) => {
        finalized.push({
          MeetingID: params.MeetingID,
          TranscriptID: params.TranscriptID,
          CaptionsFileID: params.CaptionsFileID,
          SegmentCount: params.SegmentCount,
        });
      }),
    };

    const webVTTSaver = vi.fn(async (params) => {
      expect(params.ContentType).toBe('text/vtt');
      expect(params.WebVTTContent).toContain('WEBVTT');
      return 'file-vtt-999';
    });

    const scribe = new LiveKitCaptionsScribeService(
      persistence,
      async (room, payload, attrs) => {
        published.push({ room, payload, attrs });
      },
      webVTTSaver,
    );

    const fakeUser = new UserInfo(undefined, { ID: 'user-host-1', Name: 'Alice Host' });
    const stt = new FakeSpeechToTextDriver(() => ({
      success: true,
      content: 'Welcome to the quarterly sync.',
      DurationSeconds: 1.8,
      Segments: [
        { StartMs: 0, EndMs: 1800, Text: 'Welcome to the quarterly sync.', Confidence: 0.98, IsFinal: true },
      ],
      modelName: 'whisper-1',
      timeElapsed: 120,
    }));

    const state = await scribe.StartSession({
      MeetingID: 'meeting-abc',
      RoomName: 'mj-room-abc',
      Title: 'Quarterly Architecture Review',
      OwnerUserID: 'user-host-1',
      ContextUser: fakeUser,
      SpeechToText: stt,
      LanguageCode: 'en-US',
    });

    expect(state.Active).toBe(true);
    expect(state.TranscriptID).toBe('tr-101');
    expect(createdTranscripts.length).toBe(1);

    const cues = await scribe.TranscribeAudioChunk('meeting-abc', {
      AudioData: Buffer.from('fake-webm-audio'),
      SpeakerIdentity: 'user-host-1',
      SpeakerLabel: 'Alice Host',
      SpeakerUserID: 'user-host-1',
      TranscribedTrackId: 'TR_MIC_1',
      StartMs: 500,
    });

    expect(stt.Calls.length).toBe(1);
    expect(cues).toHaveLength(1);
    expect(cues[0]).toMatchObject({
      Sequence: 0,
      StartMs: 500,
      EndMs: 2300,
      Text: 'Welcome to the quarterly sync.',
      IsFinal: true,
    });
    expect(savedSegments).toHaveLength(1);
    expect(published).toHaveLength(1);
    expect(published[0].attrs['lk.segment_id']).toBe('run-202-0');
    expect(published[0].attrs['lk.transcription_final']).toBe('true');
    expect(published[0].attrs['lk.transcribed_track_id']).toBe('TR_MIC_1');
    expect(JSON.parse(published[0].payload)).toMatchObject({
      Kind: LIVEKIT_TRANSCRIPTION_TOPIC,
      SpeakerName: 'Alice Host',
      Text: 'Welcome to the quarterly sync.',
      IsFinal: true,
    });

    const stopped = await scribe.StopAndFinalize('meeting-abc');
    expect(stopped).toMatchObject({
      MeetingID: 'meeting-abc',
      TranscriptID: 'tr-101',
      TranscriptionRunID: 'run-202',
      CaptionsFileID: 'file-vtt-999',
      SegmentCount: 1,
    });
    expect(stopped.WebVTTContent).toContain('00:00:00.500 --> 00:00:02.300');
    expect(stopped.WebVTTContent).toContain('<v Alice Host>Welcome to the quarterly sync.');
    expect(finalized[0]).toEqual({
      MeetingID: 'meeting-abc',
      TranscriptID: 'tr-101',
      CaptionsFileID: 'file-vtt-999',
      SegmentCount: 1,
    });
  });
});
