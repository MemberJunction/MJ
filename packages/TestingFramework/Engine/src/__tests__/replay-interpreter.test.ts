import { describe, expect, it } from 'vitest';
import { BuildAgentRunTape, ComputeTapeDigest } from '../replay/run-tape-builder';
import { ReplayInterpreter, VerifyRunTapeClean } from '../replay/replay-interpreter';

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
        expect(result.FinalOutput).toEqual({
            finalPayload: { answer: 'green' },
            message: null,
            errorMessage: null,
        });
    });

    it('uses the agent run OutputSummary instead of the last step output on full replay, and step output on StopAtStep', () => {
        const tape = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                StartingPayload: '{"q":"report"}',
                FinalPayload: '{"summary":"final-agent-result"}',
                Message: 'All done',
            },
            Steps: [
                {
                    ID: '22222222-2222-4222-8222-222222222221',
                    StepNumber: 1,
                    StepName: 'Analyze',
                    StepType: 'Prompt',
                    Status: 'Completed',
                    Success: true,
                    OutputData: '{"intermediate":"step-1"}',
                },
                {
                    ID: '22222222-2222-4222-8222-222222222222',
                    StepNumber: 2,
                    StepName: 'Cleanup',
                    StepType: 'Actions',
                    Status: 'Completed',
                    Success: true,
                    OutputData: '{"cleanup":true}',
                },
            ],
        });

        const full = interpreter.Replay(tape);
        expect(full.Success).toBe(true);
        expect(full.FinalOutput).toEqual({
            finalPayload: { summary: 'final-agent-result' },
            message: 'All done',
            errorMessage: null,
        });

        const partial = interpreter.Replay(tape, { StopAtStep: 1 });
        expect(partial.Success).toBe(true);
        expect(partial.ReplayedSteps).toHaveLength(1);
        expect(partial.FinalOutput).toEqual({ intermediate: 'step-1' });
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

    it('re-verifies content and rejects tapes claiming VerifiedClean=true when PII remains (MR-3)', () => {
        const tape = sampleTape();
        tape.Metadata = { ...tape.Metadata, debugNote: 'leaked@example.com' };
        tape.Redaction.VerifiedClean = true;
        expect(VerifyRunTapeClean(tape)).toBe(false);

        const metadataResult = interpreter.Replay(tape);
        expect(metadataResult.Success).toBe(false);
        expect(metadataResult.RedactionVerifiedClean).toBe(false);
        expect(metadataResult.ErrorMessage).toMatch(/independent post-hoc PII verification/i);

        const forgedOutputTape = sampleTape();
        forgedOutputTape.OutputSummary = { note: '4111 1111 1111 1111 12/27' };
        forgedOutputTape.Redaction.VerifiedClean = true;
        forgedOutputTape.SourceDigestSha256 = ComputeTapeDigest(
            forgedOutputTape.SourceEntity,
            forgedOutputTape.SourceRunId,
            forgedOutputTape.RedactionProfileId,
            forgedOutputTape.InputSummary,
            forgedOutputTape.OutputSummary,
            forgedOutputTape.Steps,
        );
        const outputResult = interpreter.Replay(forgedOutputTape);
        expect(outputResult.Success).toBe(false);
        expect(outputResult.RedactionVerifiedClean).toBe(false);
        expect(outputResult.FinalOutput).toBeNull();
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

    it('rejects tampered truncation metadata where omittedStepDigests or totalStepCount do not match', () => {
        const tape = sampleTape();
        const removed = tape.Steps.pop()!;
        tape.Metadata = {
            ...tape.Metadata,
            truncated: true,
            totalStepCount: 99,
            omittedStepDigests: [removed.StepDigestSha256],
        };
        expect(interpreter.VerifyTapeDigest(tape)).toBe(false);

        tape.Metadata.totalStepCount = 2;
        expect(interpreter.VerifyTapeDigest(tape)).toBe(true);
        expect(interpreter.Replay(tape).Success).toBe(false);
        expect(interpreter.Replay(tape, { StopAtStep: 1 }).Success).toBe(true);
        expect(interpreter.Replay(tape, { AllowTruncated: true }).Success).toBe(true);

        tape.Metadata.omittedStepDigests = [`sha256:${'a'.repeat(64)}`];
        expect(interpreter.VerifyTapeDigest(tape)).toBe(false);
    });
});
