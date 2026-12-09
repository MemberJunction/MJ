import { describe, expect, it } from 'vitest';
import {
    FormatNotetakerRecordingElapsed,
    NotetakerActiveSessionService,
} from '../notetaker-active-session.service';

describe('NotetakerActiveSessionService', () => {
    it('publishes active recording snapshots and resets cleanly on ClearRecording', () => {
        const service = new NotetakerActiveSessionService();
        const history: boolean[] = [];
        const sub = service.State$.subscribe((s) => history.push(s.IsRecording));

        expect(service.Current.IsRecording).toBe(false);

        service.SetRecording({
            IsRecording: true,
            SessionID: '11111111-1111-4111-8111-111111111111',
            Title: 'Product Sync',
            StartedAtMs: 1_700_000_000_000,
        });
        expect(service.Current).toEqual({
            IsRecording: true,
            SessionID: '11111111-1111-4111-8111-111111111111',
            Title: 'Product Sync',
            StartedAtMs: 1_700_000_000_000,
        });

        service.ClearRecording();
        expect(service.Current.IsRecording).toBe(false);
        expect(service.Current.SessionID).toBeNull();
        expect(history).toEqual([false, true, false]);

        sub.unsubscribe();
    });

    it('formats elapsed recording duration into MM:SS and HH:MM:SS safely', () => {
        const start = 1_700_000_000_000;
        expect(FormatNotetakerRecordingElapsed(null, start)).toBe('00:00');
        expect(FormatNotetakerRecordingElapsed(start, start + 5_000)).toBe('00:05');
        expect(FormatNotetakerRecordingElapsed(start, start + 328_000)).toBe('05:28');
        expect(FormatNotetakerRecordingElapsed(start, start + 3_725_000)).toBe('01:02:05');
    });
});
