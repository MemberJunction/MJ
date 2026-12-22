import { describe, expect, it } from 'vitest';
import { BuildAgentRunTape } from '../replay/run-tape-builder';
import { ReplayInterpreter } from '../replay/replay-interpreter';

const RUN_ID = '11111111-1111-4111-8111-111111111111';

function sampleTape() {
    return BuildAgentRunTape({
        Run: {
            ID: RUN_ID,
            Status: 'Completed',
            Success: true,
            StartingPayload: '{"q":"status"}',
            FinalPayload: '{"answer":"green"}',
        },
        Steps: [
            {
                ID: '22222222-2222-4222-8222-222222222221',
                StepNumber: 1,
                StepName: 'Prompt',
                StepType: 'Prompt',
                Status: 'Completed',
                Success: true,
                InputData: '{"q":"status"}',
                OutputData: '{"tool":"GetStatus"}',
            },
            {
                ID: '22222222-2222-4222-8222-222222222222',
                StepNumber: 2,
                StepName: 'GetStatus',
                StepType: 'Actions',
                Status: 'Completed',
                Success: true,
                InputData: '{"id":1}',
                OutputData: '{"answer":"green"}',
            },
        ],
    });
}

describe('ReplayInterpreter', () => {
    const interpreter = new ReplayInterpreter();

    it('replays a valid redacted tape deterministically with zero side effects', () => {
        const tape = sampleTape();
        const result = interpreter.Replay(tape, {
            ExpectedSourceDigestSha256: tape.SourceDigestSha256,
        });

        expect(result.Success).toBe(true);
        expect(result.DigestVerified).toBe(true);
        expect(result.RedactionVerifiedClean).toBe(true);
        expect(result.ExternalSideEffectsCount).toBe(0);
        expect(result.LiveModelCallsCount).toBe(0);
        expect(result.WriteToolCallsCount).toBe(0);
        expect(result.ReplayedSteps).toHaveLength(2);
        expect(result.FinalOutput).toEqual({ answer: 'green' });
    });

    it('rejects tampered step outputs whose digest no longer matches', () => {
        const tape = sampleTape();
        tape.Steps[1].Output = { answer: 'tampered' };

        expect(interpreter.VerifyTapeDigest(tape)).toBe(false);
        const result = interpreter.Replay(tape);
        expect(result.Success).toBe(false);
        expect(result.DigestVerified).toBe(false);
        expect(result.ErrorMessage).toMatch(/integrity check failed/i);
    });

    it('rejects tapes flagged as not verified clean', () => {
        const tape = sampleTape();
        tape.Redaction.VerifiedClean = false;

        const result = interpreter.Replay(tape);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/VerifiedClean=false/);
    });

    it('compares base and candidate tapes step by step', () => {
        const base = sampleTape();
        const candidate = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                StartingPayload: '{"q":"status"}',
                FinalPayload: '{"answer":"yellow"}',
            },
            Steps: [
                {
                    ID: '22222222-2222-4222-8222-222222222221',
                    StepNumber: 1,
                    StepName: 'Prompt',
                    StepType: 'Prompt',
                    Status: 'Completed',
                    Success: true,
                    InputData: '{"q":"status"}',
                    OutputData: '{"tool":"GetStatus"}',
                },
                {
                    ID: '22222222-2222-4222-8222-222222222222',
                    StepNumber: 2,
                    StepName: 'GetStatus',
                    StepType: 'Actions',
                    Status: 'Completed',
                    Success: true,
                    InputData: '{"id":1}',
                    OutputData: '{"answer":"yellow"}',
                },
            ],
        });

        const diffs = interpreter.CompareTapes(base, candidate);
        expect(diffs).toHaveLength(2);
        expect(diffs[0].Status).toBe('match');
        expect(diffs[1].Status).toBe('modified');
        expect(diffs[1].ChangedFields).toContain('Output');
    });
});
