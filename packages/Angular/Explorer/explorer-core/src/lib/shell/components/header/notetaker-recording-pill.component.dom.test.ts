import { describe, expect, it } from 'vitest';
import {
    Capture,
    Query,
    RenderComponentFixture,
} from '@memberjunction/ng-test-utils';
import { NotetakerActiveSessionService } from '@memberjunction/ng-base-application';
import { NotetakerRecordingPillComponent } from './notetaker-recording-pill.component';

describe('NotetakerRecordingPillComponent (DOM)', () => {
    it('shows pulsing Recording pill only when recording is active and not hidden, and emits JumpRequested on click', () => {
        const activeSession = new NotetakerActiveSessionService();
        const fixture = RenderComponentFixture(NotetakerRecordingPillComponent, {
            inputs: { Hidden: false },
            providers: [{ provide: NotetakerActiveSessionService, useValue: activeSession }],
        });
        fixture.detectChanges();

        // Idle -> pill not rendered
        expect(Query(fixture, 'button')).toBeNull();

        // Start recording -> pill renders with dot, elapsed clock, and Notetaker label
        activeSession.SetRecording({
            IsRecording: true,
            SessionID: '11111111-1111-4111-8111-111111111111',
            Title: 'Quarterly Review',
            StartedAtMs: Date.now() - 65_000,
        });
        fixture.detectChanges();

        const btn = Query(fixture, 'button') as HTMLButtonElement | null;
        expect(btn).not.toBeNull();
        expect(btn?.textContent).toContain('Recording');
        expect(btn?.textContent).toContain('Notetaker');
        expect(Query(fixture, '.notetaker-recording-pill__dot')).not.toBeNull();

        const jumps = Capture(fixture.componentInstance.JumpRequested);
        btn?.click();
        expect(jumps).toHaveLength(1);

        // Hidden=true (viewing Notetaker Studio tab) -> pill hidden
        fixture.componentRef.setInput('Hidden', true);
        fixture.detectChanges();
        expect(Query(fixture, 'button')).toBeNull();

        // Unhidden + cleared -> pill stays hidden
        fixture.componentRef.setInput('Hidden', false);
        activeSession.ClearRecording();
        fixture.detectChanges();
        expect(Query(fixture, 'button')).toBeNull();
    });
});
