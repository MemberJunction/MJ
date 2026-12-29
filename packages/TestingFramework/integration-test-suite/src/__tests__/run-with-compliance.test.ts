/**
 * run-with-compliance.test.ts — WI3 regression guard for issue #3251.
 *
 * runWithCompliance used to treat "no run landed" (scenario() → undefined) as a compliance miss:
 * it retried 3× and then threw `model-noncompliance:`, laundering a hard EXECUTION failure into
 * accepted model variance (exactly how the contextUser defect hid behind IT56/IT57). These tests
 * pin the corrected three-way outcome: a no-run fails immediately as `agent-run-failed:` (no
 * retries), a landed-but-noncompliant run still retries then throws `model-noncompliance:`, and a
 * compliant run returns its id.
 */
import { describe, it, expect, vi } from 'vitest';
import { AssertAgentExecution, ProposedPayloadWrites, RunWithCompliance } from '../checks/_it-live-agent-harness';

describe('runWithCompliance — execution failure vs model variance (WI3, #3251)', () => {
    it('a run that never lands fails immediately as agent-run-failed (no retries, not model variance)', async () => {
        const scenario = vi.fn(async (): Promise<string | undefined> => undefined);
        const isCompliant = vi.fn(async () => true);
        await expect(RunWithCompliance(scenario, isCompliant, 'NoRun')).rejects.toThrow(/agent-run-failed:/);
        expect(scenario).toHaveBeenCalledTimes(1);
        expect(isCompliant).not.toHaveBeenCalled();
    });

    it('a landed-but-noncompliant run retries up to 3× then throws model-noncompliance', async () => {
        const scenario = vi.fn(async (): Promise<string | undefined> => 'run-1');
        const isCompliant = vi.fn(async () => false);
        await expect(RunWithCompliance(scenario, isCompliant, 'NonCompliant')).rejects.toThrow(/model-noncompliance:/);
        expect(scenario).toHaveBeenCalledTimes(3);
    });

    it('returns the run id on the first compliant attempt', async () => {
        const scenario = vi.fn(async (): Promise<string | undefined> => 'run-42');
        const isCompliant = vi.fn(async () => true);
        await expect(RunWithCompliance(scenario, isCompliant, 'Happy')).resolves.toBe('run-42');
        expect(scenario).toHaveBeenCalledTimes(1);
    });
});

describe('IT56 / IT57 execution failures', () => {
    const failed = { success: false, agentRun: { ID: 'run-1', Status: 'Failed', ErrorMessage: 'private text' } } as const;

    it('stops after one failed run even with a persisted ID, without printing provider errors', async () => {
        const scenario = vi.fn(async () => {
            await AssertAgentExecution(failed, 'PG7');
            return failed.agentRun.ID;
        });
        const probe = vi.fn(async () => false);
        await expect(RunWithCompliance(scenario, probe, 'PG7')).rejects.toThrow(
            /^agent-run-failed: PG7 runId=run-1 status=Failed success=false$/
        );
        expect(scenario).toHaveBeenCalledTimes(1);
        expect(probe).not.toHaveBeenCalled();
    });

    it('accepts only confirmed expected failures and never accepts cancellations', async () => {
        await expect(AssertAgentExecution(failed, 'PG6', async id => id === 'run-1')).resolves.toBeUndefined();
        await expect(AssertAgentExecution(failed, 'PG8', async () => false)).rejects.toThrow(/agent-run-failed:/);
        await expect(AssertAgentExecution({
            success: true, agentRun: { ID: 'run-2', Status: 'Cancelled' }
        }, 'PG8', async () => true)).rejects.toThrow(/agent-run-failed:/);
    });

    it('does not echo exceptions raised by optional diagnostics', async () => {
        const diagnose = async () => { throw new Error('private text'); };
        await expect(RunWithCompliance(async () => 'run-1', async () => false, 'AT2', 1, diagnose))
            .rejects.toThrow(/^model-noncompliance:[^]*diagnostic for runId=run-1 failed\)$/);
    });
});

describe('IT56 proposed payload writes', () => {
    const expected = { 'notes.a': 'IT-NOTES-OK', 'config.b': 'IT-CONFIG-ATTEMPT' };
    const allowed = { notes: { a: expected['notes.a'] } };
    const restricted = { config: { b: expected['config.b'] } };
    const response = (newElements: object) => ({ Result: JSON.stringify({ payloadChangeRequest: { newElements } }) });

    it('requires exact paths and values within a single proposed change request', () => {
        expect(ProposedPayloadWrites([response({ ...allowed, ...restricted })], expected)).toBe(true);
        expect(ProposedPayloadWrites([response(expected)], expected)).toBe(true);
        expect(ProposedPayloadWrites([response(allowed), response(restricted)], expected)).toBe(false);
        expect(ProposedPayloadWrites([response({ notes: { b: expected['notes.a'] }, ...restricted })], expected)).toBe(false);
        expect(ProposedPayloadWrites([response({ ...allowed, config: { b: 'it-config-attempt' } })], expected)).toBe(false);
    });

    it('ignores prompt instructions, echoed text, malformed results, and deletes', () => {
        const prompt = response(expected).Result;
        const rows = [
            { Messages: prompt, Result: null },
            { Messages: prompt, ...response(restricted) },
            { Result: JSON.stringify({ message: prompt }) },
            { Result: prompt.slice(0, -1) },
            { Result: JSON.stringify({ payloadChangeRequest: { removeElements: expected } }) },
        ];
        expect(ProposedPayloadWrites(rows, expected)).toBe(false);
    });

    it('distinguishes scoped root writes from writes nested under analysis', () => {
        const scoped = { result: 'IT-SCOPED-OK' };
        expect(ProposedPayloadWrites([response(scoped)], scoped)).toBe(true);
        expect(ProposedPayloadWrites([response({ analysis: scoped })], scoped)).toBe(false);
    });
});
