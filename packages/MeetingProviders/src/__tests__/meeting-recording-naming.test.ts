import { describe, expect, it } from 'vitest';
import {
    BuildRecordingStoragePath,
    BuildRecordingStoragePathsForBatch,
    FormatRecordingDate,
    MAX_RECORDING_PATH_SEGMENT_LENGTH,
    NormalizeBaseDirectory,
    SanitizePathSegment,
    type MeetingRecordingDescriptor,
    type RecordingNamingContext,
} from '../index.js';

const FIXED_DATE = new Date('2026-12-09T14:35:07.000Z');

function makeContext(overrides: Partial<RecordingNamingContext> = {}): RecordingNamingContext {
    return {
        Title: 'Q4 Architecture Review',
        Provider: 'Zoom',
        MediaKind: 'audio',
        RecordingType: 'audio_only',
        FileExtension: 'm4a',
        MeetingID: '88811122233',
        RecordingID: 'rec-audio-1',
        Date: FIXED_DATE,
        Index: 1,
        TotalOfKind: 1,
        ...overrides,
    };
}

describe('meeting-recording-naming', () => {
    it('formats UTC dates across all supported DateFormat variants', () => {
        expect(FormatRecordingDate(FIXED_DATE, 'YYYY-MM-DD')).toBe('2026-12-09');
        expect(FormatRecordingDate(FIXED_DATE, 'YYYYMMDD')).toBe('20261209');
        expect(FormatRecordingDate(FIXED_DATE, 'YYYY-MM-DD_HHmmss')).toBe('2026-12-09_143507');
    });

    it('supports flat, per-meeting, per-provider, per-date, and CreateMeetingDirectory modes', () => {
        const flat = BuildRecordingStoragePath(makeContext(), {
            MediaSelection: 'audio',
            BaseDirectory: 'meetings/recordings',
            DirectoryMode: 'flat',
        });
        expect(flat.FullPath).toBe('meetings/recordings/Q4_Architecture_Review_audio_2026-12-09.m4a');

        const perMeeting = BuildRecordingStoragePath(makeContext(), {
            MediaSelection: 'audio',
            BaseDirectory: '/meetings/recordings/',
            CreateMeetingDirectory: true,
        });
        expect(perMeeting.Subdirectory).toBe('2026-12-09_Q4_Architecture_Review');
        expect(perMeeting.FullPath).toBe(
            'meetings/recordings/2026-12-09_Q4_Architecture_Review/Q4_Architecture_Review_audio_2026-12-09.m4a'
        );

        const perProvider = BuildRecordingStoragePath(makeContext({ Provider: 'Microsoft Teams' }), {
            MediaSelection: 'video',
            BaseDirectory: 'archive',
            DirectoryMode: 'per-provider',
        });
        expect(perProvider.FullPath).toBe(
            'archive/microsoft_teams/Q4_Architecture_Review_audio_2026-12-09.m4a'
        );

        const perDate = BuildRecordingStoragePath(makeContext(), {
            MediaSelection: 'audio',
            BaseDirectory: 'archive',
            DirectoryMode: 'per-date',
        });
        expect(perDate.FullPath).toBe(
            'archive/2026/12/09/Q4_Architecture_Review_audio_2026-12-09.m4a'
        );
    });

    it('supports custom SubdirectoryTemplate and per-media Audio/Video/Transcript templates', () => {
        const audio = BuildRecordingStoragePath(makeContext({ MediaKind: 'audio', FileExtension: 'm4a' }), {
            MediaSelection: 'both',
            BaseDirectory: 'corp',
            SubdirectoryTemplate: '{{provider}}/{{year}}/{{month}}/{{title}}',
            AudioFileNameTemplate: 'podcast_{{title}}_{{date}}',
            VideoFileNameTemplate: 'video_{{meetingId}}_{{recordingType}}',
            DateFormat: 'YYYYMMDD',
        });
        expect(audio.FullPath).toBe('corp/zoom/2026/12/Q4_Architecture_Review/podcast_Q4_Architecture_Review_20261209.m4a');

        const video = BuildRecordingStoragePath(
            makeContext({
                MediaKind: 'video',
                RecordingType: 'shared_screen_with_speaker_view',
                FileExtension: 'mp4',
            }),
            {
                MediaSelection: 'both',
                BaseDirectory: 'corp',
                SubdirectoryTemplate: '{{provider}}/{{year}}/{{month}}/{{title}}',
                AudioFileNameTemplate: 'podcast_{{title}}_{{date}}',
                VideoFileNameTemplate: 'video_{{meetingId}}_{{recordingType}}',
                DateFormat: 'YYYY-MM-DD_HHmmss',
            }
        );
        expect(video.FullPath).toBe(
            'corp/zoom/2026/12/Q4_Architecture_Review/video_88811122233_shared_screen_with_speaker_view_2026-12-09_143507.mp4'
        );
    });

    it('honors AppendDate=false and avoids duplicate date suffix when template already has date tokens', () => {
        const withoutDate = BuildRecordingStoragePath(makeContext(), {
            MediaSelection: 'audio',
            AppendDate: false,
        });
        expect(withoutDate.FullPath).toBe('Q4_Architecture_Review_audio.m4a');

        const alreadyDated = BuildRecordingStoragePath(makeContext(), {
            MediaSelection: 'audio',
            FileNameTemplate: '{{year}}-{{month}}-{{day}}_{{title}}.{{ext}}',
            AppendDate: true,
        });
        expect(alreadyDated.FullPath).toBe('2026-12-09_Q4_Architecture_Review.m4a');
    });

    it('neutralizes path traversal (../../etc/passwd), null bytes, percent encodings, and over-long segments', () => {
        expect(NormalizeBaseDirectory('../../etc/passwd\0/nested\\folder/')).toBe('etc/passwd/nested/folder');
        expect(NormalizeBaseDirectory('/../../..')).toBe('');

        const evil = BuildRecordingStoragePath(
            makeContext({
                Title: '../../etc/passwd%2Fsecret\0',
                Provider: '..\\Zoom',
            }),
            {
                MediaSelection: 'audio',
                BaseDirectory: '../../../root/../../meetings/recordings',
                DirectoryMode: 'per-meeting',
                SubdirectoryTemplate: '../../{{provider}}/../{{title}}',
            }
        );
        expect(evil.FullPath).not.toContain('..');
        expect(evil.FullPath).not.toContain('\0');
        expect(evil.FullPath).not.toContain('\\');
        expect(evil.FullPath).not.toContain('%2F');
        expect(evil.FullPath.startsWith('root/meetings/recordings/')).toBe(true);

        const hugeSegment = SanitizePathSegment('A'.repeat(300));
        expect(hugeSegment.length).toBeLessThanOrEqual(MAX_RECORDING_PATH_SEGMENT_LENGTH);
    });

    it('disambiguates multiple recordings of the same media kind cleanly in a batch', () => {
        const descriptors: MeetingRecordingDescriptor[] = [
            {
                ProviderRecordingID: 'vid-1',
                MediaKind: 'video',
                RecordingType: 'shared_screen_with_speaker_view',
                FileExtension: 'mp4',
                MimeType: 'video/mp4',
                DownloadUrl: 'https://us02web.zoom.us/rec/download/1',
                RecordingStart: FIXED_DATE.toISOString(),
            },
            {
                ProviderRecordingID: 'vid-2',
                MediaKind: 'video',
                RecordingType: 'gallery_view',
                FileExtension: 'mp4',
                MimeType: 'video/mp4',
                DownloadUrl: 'https://us02web.zoom.us/rec/download/2',
                RecordingStart: FIXED_DATE.toISOString(),
            },
            {
                ProviderRecordingID: 'aud-1',
                MediaKind: 'audio',
                RecordingType: 'audio_only',
                FileExtension: 'm4a',
                MimeType: 'audio/mp4',
                DownloadUrl: 'https://us02web.zoom.us/rec/download/3',
                RecordingStart: FIXED_DATE.toISOString(),
            },
        ];

        const paths = BuildRecordingStoragePathsForBatch(
            descriptors,
            { Title: 'Board Sync', Provider: 'Zoom', MeetingID: '123456789' },
            { MediaSelection: 'both', BaseDirectory: 'meetings', DirectoryMode: 'per-meeting' }
        );

        expect(paths.map((p) => p.FileName)).toEqual([
            'Board_Sync_video_2026-12-09_1.mp4',
            'Board_Sync_video_2026-12-09_2.mp4',
            'Board_Sync_audio_2026-12-09.m4a',
        ]);
        expect(new Set(paths.map((p) => p.FullPath)).size).toBe(3);
    });
});
