import { describe, expect, it, vi } from 'vitest';
import { BaseRealtimeEventProcessor } from '../generic/baseRealtimeEventProcessor';
import type { RealtimeTranscript } from '../generic/baseRealtime';

type Frame = { Stream: string; Role: RealtimeTranscript['Role']; Text: string };

/** This adapter starts a stream implicitly with the first fragment, and can end it independently. */
class TestProcessor extends BaseRealtimeEventProcessor<Frame> {
    public constructor(emit: (message: RealtimeTranscript) => void) { super(emit); }

    public Receive(frame: Frame): void {
        this.StartTranscript(frame.Stream, frame.Role);
        this.AppendTranscript(frame.Stream, frame.Text);
    }

    public End(id: string): void { this.FinishTranscript(id); }
    public Cancel(id: string): void { this.DiscardTranscript(id); }
    public LateText(id: string): void { this.AppendTranscript(id, 'late'); }
    public Track(id: string, name: string): boolean { return this.TrackToolCall(id, name); }
    public Take(id: string): string | undefined {
        const name = this.ToolName(id);
        this.ForgetToolCall(id);
        return name;
    }
    public Count(key: string, value?: number) { return this.UpdateCounter(key, value); }
}

describe('BaseRealtimeEventProcessor', () => {
    it('preserves overlapping and interleaved streams, even for two streams with the same speaker', () => {
        const events: RealtimeTranscript[] = [];
        const processor = new TestProcessor(event => events.push(event));
        processor.Receive({ Stream: 'a', Role: 'assistant', Text: 'The' });
        processor.Receive({ Stream: 'u', Role: 'user', Text: 'Wait' });
        processor.Receive({ Stream: 'b', Role: 'assistant', Text: 'Yes?' });
        processor.Receive({ Stream: 'a', Role: 'assistant', Text: ' forecast' });
        processor.End('a');
        processor.LateText('a');
        processor.Cancel('b');
        processor.Flush();
        processor.Flush();
        expect(events.filter(t => !t.IsFinal).map(t => t.Text)).toEqual(['The', 'Wait', 'Yes?', ' forecast']);
        expect(events.filter(t => t.IsFinal)).toEqual([
            { Role: 'assistant', Text: 'The forecast', IsFinal: true },
            { Role: 'user', Text: 'Wait', IsFinal: true },
        ]);
    });

    it('can end a session in a final callback without emitting a duplicate or a blank final', () => {
        const finals: string[] = [];
        const processor = new TestProcessor(event => {
            if (event.IsFinal) {
                finals.push(event.Text);
                processor.Flush();
            }
        });
        processor.Receive({ Stream: 'a', Role: 'assistant', Text: 'Done' });
        processor.Receive({ Stream: 'u', Role: 'user', Text: ' ' });
        processor.End('a');
        expect(finals).toEqual(['Done']);
    });

    it('correlates concurrent tools and keeps the original name when a call is replayed', () => {
        const processor = new TestProcessor(vi.fn());
        expect(processor.Track('a', 'weather')).toBe(true);
        expect(processor.Track('b', 'time')).toBe(true);
        expect(processor.Track('a', 'different')).toBe(false);
        expect(processor.Take('b')).toBe('time');
        expect(processor.Take('a')).toBe('weather');
        expect(processor.Take('a')).toBeUndefined();
    });

    it('ignores replayed, incomplete, decreasing and invalid usage snapshots', () => {
        const processor = new TestProcessor(vi.fn());
        expect(processor.Count('input', 8)).toEqual({ Total: 8, Delta: 8 });
        expect(processor.Count('seconds', 2.5)).toEqual({ Total: 2.5, Delta: 2.5 });
        for (const value of [8, undefined, 5, -1, NaN, Infinity]) {
            expect(processor.Count('input', value)).toEqual({ Total: 8, Delta: 0 });
        }
        expect(processor.Count('input', 11)).toEqual({ Total: 11, Delta: 3 });
    });

    it('keeps call and counter state across transcript flushes but starts a new session cleanly', () => {
        const emit = vi.fn();
        const processor = new TestProcessor(emit);
        processor.Track('a', 'weather');
        processor.Count('input', 9);
        processor.Flush();
        expect(processor.Track('a', 'weather')).toBe(false);
        expect(processor.Count('input', 9).Delta).toBe(0);
        processor.Receive({ Stream: 'u', Role: 'user', Text: 'discard' });
        processor.Reset();
        processor.Flush();
        expect(emit).toHaveBeenCalledTimes(1);
        expect(processor.Track('a', 'weather')).toBe(true);
        expect(processor.Count('input', 2).Delta).toBe(2);
    });
});
