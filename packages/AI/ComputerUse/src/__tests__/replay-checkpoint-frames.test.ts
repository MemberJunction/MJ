import { describe, it, expect } from 'vitest';
import {
    SelectCheckpointFrame,
    SelectCheckpointWindowFrames,
    ReplayFrame,
    LatchVisualFromVerdict,
    CountMetCheckpoints,
    CheckpointLatch,
} from '../engine/verdict.js';
import { JudgeVerdict } from '../types/judge.js';
import { RunCheckpoint } from '../types/params.js';
import { GoalPostcondition, TraceStep } from '../types/trace.js';

/**
 * A replayed tour judged its still-pending visual criteria against ONE end-state
 * frame. Every section of a multi-section tour is visible at a different point in
 * the trajectory, so that frame can show at most the last one — an 11-section tour
 * whose every step replayed correctly scored 0/11, and the tour was reported
 * incomplete. The frames are already captured per step; the fix is to judge each
 * checkpoint against the frame where that checkpoint was actually on screen.
 */

function urlCheckpoint(name: string, pattern: string): RunCheckpoint {
    const cp = new RunCheckpoint();
    cp.Name = name;
    cp.VisualCriteria = [`${name} rendered`];
    cp.Assertions = [Object.assign(new GoalPostcondition(), { Kind: 'url' as const, UrlPattern: pattern })];
    return cp;
}
function frame(stepNumber: number, url: string): ReplayFrame {
    return { stepNumber, url, screenshot: `shot-${stepNumber}` };
}

const TRAJECTORY: ReplayFrame[] = [
    frame(1, 'http://localhost:4200/app/home/Home'),
    frame(2, 'http://localhost:4200/app/admin/Users'),
    frame(3, 'http://localhost:4200/app/admin/Roles'),
    frame(4, 'http://localhost:4200/app/admin/Roles'),
    frame(5, 'http://localhost:4200/app/monitoring/Diagnostics'),
];

describe('selectCheckpointFrame', () => {
    it('picks the frame of the step where the recording run saw the checkpoint, before any URL match', () => {
        const steps = TRAJECTORY.map(() => new TraceStep());
        steps[2].CheckpointsSeen = ['Roles grid'];
        const picked = SelectCheckpointFrame(urlCheckpoint('Roles grid', '/app/admin/Roles'), TRAJECTORY, [], steps);
        expect(picked?.stepNumber).toBe(3);
    });

    it('picks the recorded step for a checkpoint that names no URL', () => {
        const cp = new RunCheckpoint();
        cp.Name = 'share-dialog';
        cp.VisualCriteria = ['the dialog is open'];
        const steps = TRAJECTORY.map(() => new TraceStep());
        steps[3].CheckpointsSeen = ['Share-Dialog '];
        expect(SelectCheckpointFrame(cp, TRAJECTORY, [], steps)?.stepNumber).toBe(4);
    });

    it('picks no frame for a checkpoint the recording run saw after the last action', () => {
        const steps = TRAJECTORY.map(() => new TraceStep());
        const picked = SelectCheckpointFrame(urlCheckpoint('Roles grid', '/app/admin/Roles'), TRAJECTORY, [], steps, ['roles grid']);
        expect(picked).toBeUndefined();
    });

    it('picks the frame captured where the checkpoint was on screen', () => {
        const picked = SelectCheckpointFrame(urlCheckpoint('Users grid', '/app/admin/Users'), TRAJECTORY);
        expect(picked?.stepNumber).toBe(2);
    });

    it('does not collapse a mid-trajectory checkpoint onto the final frame', () => {
        const picked = SelectCheckpointFrame(urlCheckpoint('Users grid', '/app/admin/Users'), TRAJECTORY);
        expect(picked?.url).not.toBe(TRAJECTORY[TRAJECTORY.length - 1].url);
    });

    it('prefers the LAST matching frame — the most settled view of that section', () => {
        const picked = SelectCheckpointFrame(urlCheckpoint('Roles grid', '/app/admin/Roles'), TRAJECTORY);
        expect(picked?.stepNumber).toBe(4);
    });

    it('returns undefined when the checkpoint names no URL — the caller falls back to the end state', () => {
        const cp = new RunCheckpoint();
        cp.Name = 'chart rendered';
        cp.VisualCriteria = ['the chart has bars'];
        expect(SelectCheckpointFrame(cp, TRAJECTORY)).toBeUndefined();
    });

    it('returns undefined when the trajectory never reached the checkpoint', () => {
        expect(SelectCheckpointFrame(urlCheckpoint('GraphQL Console', '/app/dev/GraphQL'), TRAJECTORY)).toBeUndefined();
    });

    it('applies volatile-param normalization when matching', () => {
        const frames = [frame(1, 'http://localhost:4200/app/admin/Users?nonce=abc123')];
        const picked = SelectCheckpointFrame(urlCheckpoint('Users grid', '/app/admin/Users'), frames, ['nonce']);
        expect(picked?.stepNumber).toBe(1);
    });
});

describe('SelectCheckpointWindowFrames', () => {
    /**
     * A checkpoint whose own frame does not show it (or that has no frame of its own)
     * can still be on screen anywhere between the checkpoints around it in the tour.
     */
    const FRAMES = [1, 2, 3, 4, 5, 6].map(n => frame(n, `http://localhost:4200/app/s${n}`));
    function named(name: string): RunCheckpoint {
        const cp = new RunCheckpoint();
        cp.Name = name;
        cp.VisualCriteria = [`${name} shows`];
        return cp;
    }
    const TOUR = ['a', 'b', 'c', 'd'].map(named);
    const steps = (picked: ReplayFrame[]) => picked.map(f => f.stepNumber);

    it('gives the frames from the frame of the checkpoint before it to the frame of the checkpoint after it', () => {
        const confirmed = new Map([['a', 2], ['c', 5]]);
        expect(steps(SelectCheckpointWindowFrames(TOUR[1], TOUR, FRAMES, confirmed))).toEqual([2, 3, 4, 5]);
    });

    it('leaves out the frame that was already judged', () => {
        const confirmed = new Map([['a', 2], ['c', 5]]);
        expect(steps(SelectCheckpointWindowFrames(TOUR[1], TOUR, FRAMES, confirmed, { SkipStep: 4 }))).toEqual([2, 3, 5]);
    });

    it('uses every frame when the checkpoint before it was confirmed after the checkpoint after it', () => {
        const confirmed = new Map([['a', 5], ['c', 2]]);
        expect(steps(SelectCheckpointWindowFrames(TOUR[1], TOUR, FRAMES, confirmed))).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('leaves out the frames whose URL does not match the URL the checkpoint names', () => {
        const cp = urlCheckpoint('b', '/app/s3');
        expect(steps(SelectCheckpointWindowFrames(cp, [TOUR[0], cp, TOUR[2]], FRAMES, new Map()))).toEqual([3]);
    });

    it('gives at most the maximum number of frames, oldest first', () => {
        expect(steps(SelectCheckpointWindowFrames(TOUR[1], TOUR, FRAMES, new Map(), { MaxFrames: 2 }))).toEqual([1, 2]);
    });
});

describe('latchVisualFromVerdict — scoped to the section that was actually judged', () => {
    /**
     * The scalar fallback (a verdict with no per-criterion breakdown) latches every
     * pending checkpoint, on the premise that the judge was asked about ALL pending
     * criteria at once. Judging each section against its own frame breaks that
     * premise: a "yes" about the Users grid would silently confirm ten sections the
     * judge never saw. When a call is scoped to one checkpoint, so is its verdict.
     */
    function pendingVisual(name: string): RunCheckpoint {
        const cp = new RunCheckpoint();
        cp.Name = name;
        cp.VisualCriteria = [`${name} rendered`];
        return cp;
    }
    function doneVerdict(): JudgeVerdict {
        return Object.assign(new JudgeVerdict(), { Done: true, Reason: 'looks right', Confidence: 0.9 });
    }

    it('latches ONLY the named checkpoint on a scalar verdict', () => {
        const checkpoints = [pendingVisual('home'), pendingVisual('data')];
        const latches = new Map<string, CheckpointLatch>();

        LatchVisualFromVerdict(checkpoints, latches, doneVerdict(), 1, 'home');

        expect(latches.get('home')?.visualMet).toBe(true);
        expect(CountMetCheckpoints(checkpoints, latches)).toBe(1);   // 'data' was never shown to the judge
    });

    it('latches the named checkpoint when the judge rewords its one criterion', () => {
        const checkpoints = [pendingVisual('home'), pendingVisual('data')];
        const latches = new Map<string, CheckpointLatch>();
        const verdict = doneVerdict();
        verdict.CriteriaVerdicts = [{ criterion: 'The home section is rendered', met: true, evidence: 'banner visible' }];

        LatchVisualFromVerdict(checkpoints, latches, verdict, 1, 'home');

        expect(latches.get('home')?.visualMet).toBe(true);
        expect(CountMetCheckpoints(checkpoints, latches)).toBe(1);
    });

    it('matches a criterion that differs only in case, spacing and punctuation', () => {
        const checkpoints = [pendingVisual('home'), pendingVisual('data')];
        const latches = new Map<string, CheckpointLatch>();
        const verdict = doneVerdict();
        verdict.CriteriaVerdicts = [
            { criterion: ' Home  rendered.', met: true, evidence: '' },
            { criterion: 'data rendered', met: false, evidence: '' },
        ];

        LatchVisualFromVerdict(checkpoints, latches, verdict, 1);

        expect(latches.get('home')?.visualMet).toBe(true);
        expect(latches.get('data')?.visualMet).toBe(false);
    });

    it('still latches every pending checkpoint when the call was not scoped', () => {
        const checkpoints = [pendingVisual('home'), pendingVisual('data')];
        const latches = new Map<string, CheckpointLatch>();

        LatchVisualFromVerdict(checkpoints, latches, doneVerdict(), 1);

        expect(CountMetCheckpoints(checkpoints, latches)).toBe(2);
    });

    it('does not fall back to positional matching on a multi-criterion scoped checkpoint when criteria are reordered and reworded', () => {
        const cp = new RunCheckpoint();
        cp.Name = 'chart';
        cp.VisualCriteria = ['chart rendered', 'legend visible'];
        const latches = new Map<string, CheckpointLatch>();
        const verdict = doneVerdict();
        verdict.Done = false;
        verdict.CriteriaVerdicts = [
            { criterion: 'legend visible', met: true, evidence: 'legend shown' },
            { criterion: 'the chart is missing', met: false, evidence: 'blank canvas' },
        ];

        LatchVisualFromVerdict([cp], latches, verdict, 1, 'chart');

        expect(latches.get('chart')?.visualMet).toBe(false);
        expect(CountMetCheckpoints([cp], latches)).toBe(0);
    });
});
