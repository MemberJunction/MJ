import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RunView } from '@memberjunction/core';
import {
    BuildAgentRunTape,
    BuildPromptRunTape,
    LoadAndBuildRunTape,
} from '../replay/run-tape-builder';
import { ReplayInterpreter } from '../replay/replay-interpreter';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const STEP_1_ID = '22222222-2222-4222-8222-222222222221';
const STEP_2_ID = '22222222-2222-4222-8222-222222222222';

describe('run-tape-builder', () => {
    it('builds identical SHA-256 digests regardless of JSON key ordering or input step order', () => {
        const step1 = {
            ID: STEP_1_ID,
            StepNumber: 1,
            StepType: 'Prompt' as const,
            StepName: 'Parse Input',
            Status: 'Completed' as const,
            Success: true,
            InputData: '{"b":2,"a":1,"email":"user@example.com"}',
            OutputData: '{"ok":true}',
            PayloadAtEnd: '{"stage":"parsed"}',
            StartedAt: new Date('2026-12-22T01:00:00.000Z'),
            CompletedAt: new Date('2026-12-22T01:00:00.250Z'),
        };
        const step2 = {
            ID: STEP_2_ID,
            StepNumber: 2,
            StepType: 'Actions' as const,
            StepName: 'Fetch Billing',
            Status: 'Completed' as const,
            Success: true,
            PayloadAtStartSourceStepID: STEP_1_ID,
            InputData: '{"account":"acme"}',
            OutputData: '{"netArr":50000,"contact":"user@example.com"}',
            StartedAt: new Date('2026-12-22T01:00:00.250Z'),
            CompletedAt: new Date('2026-12-22T01:00:00.750Z'),
        };
        const run = {
            ID: RUN_ID,
            Status: 'Completed' as const,
            Success: true,
            StartingPayload: '{"z":1,"a":2}',
            FinalPayload: '{"done":true}',
            TotalCost: 0.04,
            TotalTokensUsed: 512,
        };

        const tapeA = BuildAgentRunTape({ Run: run, Steps: [step2, step1] });
        const step1Reordered = { ...step1, InputData: '{"a":1,"email":"user@example.com","b":2}' };
        const runReordered = { ...run, StartingPayload: '{"a":2,"z":1}' };
        const tapeB = BuildAgentRunTape({ Run: runReordered, Steps: [step1Reordered, step2] });

        expect(tapeA.SourceDigestSha256).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(tapeA.SourceDigestSha256).toBe(tapeB.SourceDigestSha256);
        expect(tapeA.Steps[0].StepNumber).toBe(1);
        expect(tapeA.Steps[1].PayloadAtStart).toEqual({ stage: 'parsed' });
        expect(tapeA.Redaction.VerifiedClean).toBe(true);
        expect(tapeA.Redaction.Hits.Emails).toBe(2);
        expect(JSON.stringify(tapeA)).not.toContain('user@example.com');
    });

    it('builds a redacted single-step tape from a prompt run without hardcoded model names', () => {
        const tape = BuildPromptRunTape({
            ID: RUN_ID,
            PromptID: '33333333-3333-4333-8333-333333333333',
            ModelID: '44444444-4444-4444-8444-444444444444',
            VendorID: '55555555-5555-4555-8555-555555555555',
            Messages: JSON.stringify([{ role: 'user', content: 'Email me at ops@example.com' }]),
            Result: JSON.stringify({ reply: 'Sent to ops@example.com', token: 'secret-tok' }),
            ExecutionTimeMS: 420,
            TokensUsed: 150,
            TotalCost: 0.012,
            Success: true,
        });

        expect(tape.SourceEntity).toBe('MJ: AI Prompt Runs');
        expect(tape.ModelId).toBe('44444444-4444-4444-8444-444444444444');
        expect(tape.Steps).toHaveLength(1);
        expect(tape.Redaction.VerifiedClean).toBe(true);
        expect(JSON.stringify(tape)).not.toContain('ops@example.com');
        expect(JSON.stringify(tape)).not.toContain('secret-tok');
    });

    it('LoadAndBuildRunTape rejects invalid UUIDs before querying RunView', async () => {
        const provider = { EntityByName: vi.fn() } as unknown as IMetadataProvider;
        const user = { ID: 'u1', UserRoles: [] } as unknown as UserInfo;
        await expect(
            LoadAndBuildRunTape({
                SourceEntity: 'MJ: AI Agent Runs',
                SourceRunId: 'bad-id',
                Provider: provider,
                ContextUser: user,
            }),
        ).rejects.toThrow(/Invalid SourceRunId UUID/);
    });

    it('LoadAndBuildRunTape passes ContextUser and truncates steps when MaxSteps is specified', async () => {
        const runViewFn = vi.fn().mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: AI Agent Runs') {
                return {
                    Success: true,
                    Results: [{ ID: RUN_ID, Status: 'Completed', Success: true, StartingPayload: '{}' }],
                };
            }
            return {
                Success: true,
                Results: [
                    { ID: STEP_1_ID, StepNumber: 1, StepName: 'One', StepType: 'Prompt', Status: 'Completed' },
                    { ID: STEP_2_ID, StepNumber: 2, StepName: 'Two', StepType: 'Actions', Status: 'Completed' },
                ],
            };
        });
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewFn,
        } as unknown as RunView);
        const provider = {
            EntityByName: () => ({ FieldLevelSecurityApplies: false }),
        } as unknown as IMetadataProvider;
        const user = { ID: 'u1', UserRoles: [] } as unknown as UserInfo;

        const loaded = await LoadAndBuildRunTape({
            SourceEntity: 'MJ: AI Agent Runs',
            SourceRunId: RUN_ID,
            Provider: provider,
            ContextUser: user,
            MaxSteps: 1,
        });
        spy.mockRestore();

        expect(loaded).not.toBeNull();
        expect(loaded?.Truncated).toBe(true);
        expect(loaded?.TotalStepCount).toBe(2);
        expect(loaded?.Tape.Steps).toHaveLength(1);
        expect(runViewFn).toHaveBeenCalledWith(expect.anything(), user);
    });

    it.each([
        ['MJ: AI Agent Runs', 'MJ: AI Agent Runs'],
        ['MJ: AI Agent Runs', 'MJ: AI Agent Run Steps'],
        ['MJ: AI Prompt Runs', 'MJ: AI Prompt Runs'],
    ] as const)('LoadAndBuildRunTape of %s says reads were restricted when %s has declared columns only', async (source, declaring) => {
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async (params: { EntityName: string }) => ({
                Success: true,
                Results: params.EntityName === 'MJ: AI Agent Run Steps' ? [] : [{ ID: RUN_ID, Status: 'Completed', Success: true }],
            }),
        } as unknown as RunView);
        const load = async (names: string[]) => LoadAndBuildRunTape({
            SourceEntity: source,
            SourceRunId: RUN_ID,
            Provider: {
                EntityByName: (name: string) => ({
                    FieldLevelSecurityApplies: false, EffectiveReadFieldSecurityApplies: names.includes(name),
                    GetEffectiveDeniedReadFields: () => new Set<string>(), Fields: [],
                }),
            } as unknown as IMetadataProvider,
            ContextUser: { ID: 'u1', UserRoles: [] } as unknown as UserInfo,
        });
        expect((await load([declaring]))?.EntityFlsApplied).toBe(true);
        expect((await load([]))?.EntityFlsApplied).toBe(false);
        spy.mockRestore();
    });

    it('scrubs PII and secrets inside StepName and records the redacted path', () => {
        const fakeKey = ['sk', 'stepnamekey0123456789abcdefgh'].join('-');
        const tape = BuildAgentRunTape({
            Run: { ID: RUN_ID, Status: 'Completed', Success: true },
            Steps: [
                {
                    ID: STEP_1_ID,
                    StepNumber: 1,
                    StepName: `Email alice@example.com SSN 123-45-6789 key ${fakeKey}`,
                    StepType: 'Prompt',
                    Status: 'Completed',
                    Success: true,
                },
            ],
        });

        expect(tape.Steps[0].StepName).not.toContain('alice@example.com');
        expect(tape.Steps[0].StepName).not.toContain('123-45-6789');
        expect(tape.Steps[0].StepName).not.toContain(fakeKey);
        expect(tape.Redaction.VerifiedClean).toBe(true);
        expect(tape.Redaction.Hits.Emails).toBe(1);
        expect(tape.Redaction.Hits.Ssns).toBe(1);
        expect(tape.Redaction.Hits.ApiKeys).toBe(1);
        expect(tape.Redaction.RedactedPaths).toContain('steps[1].stepName');
    });

    it('LoadAndBuildRunTape paginates beyond 1000 agent steps via AfterKey without silent truncation', async () => {
        const total = 1200;
        const allSteps = Array.from({ length: total }, (_, idx) => {
            const num = total - idx; // Intentionally reverse order to verify sort-before-slice
            const hex = (idx + 1).toString(16).padStart(12, '0');
            return {
                ID: `00000000-0000-4000-8000-${hex}`,
                StepNumber: num,
                StepName: `Step ${num}`,
                StepType: 'Prompt' as const,
                Status: 'Completed' as const,
            };
        });

        const runViewFn = vi.fn().mockImplementation(async (params: {
            EntityName: string;
            AfterKey?: { GetValueByIndex?: (i: number) => unknown; Values?: () => string };
            MaxRows?: number;
        }) => {
            if (params.EntityName === 'MJ: AI Agent Runs') {
                return {
                    Success: true,
                    Results: [{ ID: RUN_ID, Status: 'Completed', Success: true, StartingPayload: '{}' }],
                };
            }
            const pageSize = params.MaxRows ?? 1000;
            const afterVal = params.AfterKey ? String(params.AfterKey.GetValueByIndex?.(0) ?? '') : '';
            const startIdx = afterVal ? allSteps.findIndex((s) => s.ID === afterVal) + 1 : 0;
            return {
                Success: true,
                Results: allSteps.slice(startIdx, startIdx + pageSize),
            };
        });
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewFn,
        } as unknown as RunView);
        const provider = {
            EntityByName: () => ({ FieldLevelSecurityApplies: false }),
        } as unknown as IMetadataProvider;
        const user = { ID: 'u1', UserRoles: [] } as unknown as UserInfo;

        const full = await LoadAndBuildRunTape({
            SourceEntity: 'MJ: AI Agent Runs',
            SourceRunId: RUN_ID,
            Provider: provider,
            ContextUser: user,
        });
        const capped = await LoadAndBuildRunTape({
            SourceEntity: 'MJ: AI Agent Runs',
            SourceRunId: RUN_ID,
            Provider: provider,
            ContextUser: user,
            MaxSteps: 5,
        });
        spy.mockRestore();

        expect(full?.Truncated).toBe(false);
        expect(full?.TotalStepCount).toBe(total);
        expect(full?.Tape.Steps).toHaveLength(total);
        expect(full?.Tape.Steps[0].StepNumber).toBe(1);
        expect(full?.Tape.Steps[total - 1].StepNumber).toBe(total);

        expect(capped?.Truncated).toBe(true);
        expect(capped?.TotalStepCount).toBe(total);
        expect(capped?.Tape.Steps.map((s) => s.StepNumber)).toEqual([1, 2, 3, 4, 5]);
        expect(capped?.Tape.SourceDigestSha256).toBe(full?.Tape.SourceDigestSha256);
        expect(capped?.Tape.Metadata.truncated).toBe(true);
        expect(capped?.Tape.Metadata.totalStepCount).toBe(total);

        const interpreter = new ReplayInterpreter();
        expect(interpreter.VerifyTapeDigest(capped!.Tape)).toBe(true);
        const partialReplay = interpreter.Replay(capped!.Tape, { StopAtStep: 5 });
        expect(partialReplay.Success).toBe(true);
        expect(partialReplay.DigestVerified).toBe(true);
        expect(partialReplay.ReplayedSteps).toHaveLength(5);

        const fullReplayOnTruncated = interpreter.Replay(capped!.Tape);
        expect(fullReplayOnTruncated.DigestVerified).toBe(true);
        expect(fullReplayOnTruncated.Success).toBe(false);
        expect(fullReplayOnTruncated.ErrorMessage).toMatch(/truncated tape/i);
    });

    it('preserves Running, Pending, and Cancelled prompt run statuses instead of recording Failed (F3)', () => {
        for (const status of ['Running', 'Pending', 'Cancelled', 'Completed', 'Failed'] as const) {
            const tape = BuildPromptRunTape({
                ID: RUN_ID,
                Status: status,
                Success: status === 'Completed',
                Messages: '[]',
                Result: '',
            });
            expect(tape.Status).toBe(status);
            expect(tape.Steps[0].Status).toBe(status);
        }
    });

    it('applies strict default redaction rules when given an unknown RedactionProfileId', () => {
        const agentTape = BuildAgentRunTape(
            {
                Run: {
                    ID: RUN_ID,
                    Status: 'Completed',
                    Success: true,
                    StartingPayload: '{"email":"ops@example.com","password":"top-secret-password"}',
                },
                Steps: [],
            },
            { RedactionProfileId: 'nonexistent-profile-v99' },
        );
        expect(agentTape.RedactionProfileId).toBe('nonexistent-profile-v99');
        expect(agentTape.Redaction.VerifiedClean).toBe(true);
        expect(JSON.stringify(agentTape.InputSummary)).not.toContain('ops@example.com');
        expect(JSON.stringify(agentTape.InputSummary)).not.toContain('top-secret-password');

        const promptTape = BuildPromptRunTape(
            {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                Messages: '[{"role":"user","content":"AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"}]',
                Result: 'Server=tcp:db;Pwd=SqlSecret99;Encrypt=true;',
            },
            { RedactionProfileId: 'nonexistent-profile-v99' },
        );
        expect(promptTape.RedactionProfileId).toBe('nonexistent-profile-v99');
        expect(promptTape.Redaction.VerifiedClean).toBe(true);
        expect(JSON.stringify(promptTape)).not.toContain('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
        expect(JSON.stringify(promptTape)).not.toContain('SqlSecret99');
    });
});
