import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { RunTape } from '@memberjunction/testing-engine-base';
import { BuildAgentRunTape } from '../replay/run-tape-builder';
import { DecisionForkRunner } from '../replay/decision-fork-runner';
import { TestingPreviewPromotionServerOperation } from '../operations/TestingPreviewPromotionServerOperation';
import { TestingApplyProposalServerOperation } from '../operations/TestingApplyProposalServerOperation';
import { TestingForkDecisionServerOperation } from '../operations/TestingForkDecisionServerOperation';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_RUN_ID = '99999999-9999-4999-8999-999999999999';

function makeUser(overrides?: Partial<UserInfo>): UserInfo {
    return {
        ID: '33333333-3333-4333-8333-333333333333',
        Name: 'Operator',
        IsMagicLinkAnonymous: false,
        MagicLinkScope: undefined,
        ...overrides,
    } as UserInfo;
}

function makeProvider(perms: Record<string, { CanRead: boolean; CanCreate?: boolean }>): IMetadataProvider {
    return {
        EntityByName: vi.fn((name: string) => {
            const p = perms[name];
            if (!p) {
                return undefined;
            }
            return {
                GetUserPermisions: () => ({ CanRead: p.CanRead, CanCreate: p.CanCreate === true }),
            };
        }),
    } as unknown as IMetadataProvider;
}

describe('Promotion and Fork Server Operations (Auth & Fail-Closed)', () => {
    const previewOp = new TestingPreviewPromotionServerOperation();
    const applyOp = new TestingApplyProposalServerOperation();
    const forkOp = new TestingForkDecisionServerOperation();

    it('rejects magic-link callers across all three operations', async () => {
        const provider = makeProvider({
            'MJ: AI Agent Runs': { CanRead: true },
            'MJ: AI Agent Run Steps': { CanRead: true },
            'MJ: Tests': { CanRead: true, CanCreate: true },
        });
        const magicUser = makeUser({ IsMagicLinkAnonymous: true });

        const pRes = await previewOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID },
            { provider, user: magicUser, emitProgress: () => undefined },
        );
        const aRes = await applyOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID },
            { provider, user: magicUser, emitProgress: () => undefined },
        );
        const fRes = await forkOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, ForkedFromStep: 1, SwappedOverrides: { modelId: 'm2' } },
            { provider, user: magicUser, emitProgress: () => undefined },
        );

        expect(pRes.Success).toBe(false);
        expect(pRes.ResultCode).toBe('FORBIDDEN');
        expect(aRes.Success).toBe(false);
        expect(aRes.ResultCode).toBe('FORBIDDEN');
        expect(fRes.Success).toBe(false);
        expect(fRes.ResultCode).toBe('FORBIDDEN');
    });

    it('rejects callers missing entity read/create permissions', async () => {
        const readOnlyProvider = makeProvider({
            'MJ: AI Agent Runs': { CanRead: true },
            'MJ: AI Agent Run Steps': { CanRead: true },
            'MJ: Tests': { CanRead: true, CanCreate: false },
        });
        const user = makeUser();

        const applyRes = await applyOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID },
            { provider: readOnlyProvider, user, emitProgress: () => undefined },
        );
        expect(applyRes.Success).toBe(false);
        expect(applyRes.ResultCode).toBe('FORBIDDEN');

        const noSourceProvider = makeProvider({
            'MJ: AI Agent Runs': { CanRead: false },
            'MJ: Tests': { CanRead: true },
        });
        const forkRes = await forkOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, ForkedFromStep: 1, SwappedOverrides: { modelId: 'm2' } },
            { provider: noSourceProvider, user, emitProgress: () => undefined },
        );
        expect(forkRes.Success).toBe(false);
        expect(forkRes.ResultCode).toBe('FORBIDDEN');
    });

    it('rejects malformed UUIDs and invalid ForkedFromStep before touching DB', async () => {
        const provider = makeProvider({
            'MJ: AI Agent Runs': { CanRead: true },
            'MJ: AI Agent Run Steps': { CanRead: true },
            'MJ: Tests': { CanRead: true, CanCreate: true },
        });
        const user = makeUser();

        const badRun = await previewOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: 'not-a-uuid' },
            { provider, user, emitProgress: () => undefined },
        );
        expect(badRun.Success).toBe(false);
        expect(badRun.ResultCode).toBe('INVALID_INPUT');

        const badStep = await forkOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, ForkedFromStep: 0, SwappedOverrides: { modelId: 'm2' } },
            { provider, user, emitProgress: () => undefined },
        );
        expect(badStep.Success).toBe(false);
        expect(badStep.ResultCode).toBe('INVALID_INPUT');
    });

    it('checks source-entity and step read permissions even when Tape is supplied (PR-2)', async () => {
        const tape = {
            SourceEntity: 'MJ: AI Agent Runs',
            SourceRunId: RUN_ID,
        } as unknown as RunTape;
        const user = makeUser();

        const noRunRead = makeProvider({
            'MJ: AI Agent Runs': { CanRead: false },
            'MJ: AI Agent Run Steps': { CanRead: true },
            'MJ: Tests': { CanRead: true, CanCreate: true },
        });
        const noStepRead = makeProvider({
            'MJ: AI Agent Runs': { CanRead: true },
            'MJ: AI Agent Run Steps': { CanRead: false },
            'MJ: Tests': { CanRead: true, CanCreate: true },
        });

        const pNoRun = await previewOp.ExecuteServer({ Tape: tape }, { provider: noRunRead, user, emitProgress: () => undefined });
        const pNoStep = await previewOp.ExecuteServer({ Tape: tape }, { provider: noStepRead, user, emitProgress: () => undefined });
        const fNoRun = await forkOp.ExecuteServer(
            { Tape: tape, ForkedFromStep: 1, SwappedOverrides: { modelId: 'm2' } },
            { provider: noRunRead, user, emitProgress: () => undefined },
        );
        const fNoStep = await forkOp.ExecuteServer(
            { Tape: tape, ForkedFromStep: 1, SwappedOverrides: { modelId: 'm2' } },
            { provider: noStepRead, user, emitProgress: () => undefined },
        );

        expect(pNoRun.ResultCode).toBe('FORBIDDEN');
        expect(pNoStep.ResultCode).toBe('FORBIDDEN');
        expect(fNoRun.ResultCode).toBe('FORBIDDEN');
        expect(fNoStep.ResultCode).toBe('FORBIDDEN');
    });

    it('rejects mismatched SourceRunId and Tape.SourceRunId (PR-5)', async () => {
        const provider = makeProvider({
            'MJ: AI Agent Runs': { CanRead: true },
            'MJ: AI Agent Run Steps': { CanRead: true },
            'MJ: Tests': { CanRead: true, CanCreate: true },
        });
        const user = makeUser();
        const tape = {
            SourceEntity: 'MJ: AI Agent Runs',
            SourceRunId: OTHER_RUN_ID,
        } as unknown as RunTape;

        const pRes = await previewOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, Tape: tape },
            { provider, user, emitProgress: () => undefined },
        );
        const fRes = await forkOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, Tape: tape, ForkedFromStep: 1, SwappedOverrides: { modelId: 'm2' } },
            { provider, user, emitProgress: () => undefined },
        );
        expect(pRes.ResultCode).toBe('INVALID_INPUT');
        expect(fRes.ResultCode).toBe('INVALID_INPUT');
    });

    it('rejects a forged live-source DecisionFork tape in TestingForkDecisionServerOperation (PR-2)', async () => {
        const runRow = {
            ID: RUN_ID,
            AgentID: '55555555-5555-4555-8555-555555555555',
            Status: 'Completed' as const,
            Success: true,
            Message: 'ok',
            FinalPayload: JSON.stringify({ answer: 'real' }),
        };
        const stepRows = [
            {
                ID: '66666666-6666-4666-8666-666666666661',
                AgentRunID: RUN_ID,
                StepNumber: 1,
                StepType: 'Prompt' as const,
                StepName: 'Step 1',
                Status: 'Completed' as const,
                Success: true,
                InputData: JSON.stringify({ q: 'hi' }),
                OutputData: JSON.stringify({ a: 'real' }),
            },
        ];
        const realTape = BuildAgentRunTape({ Run: runRow, Steps: stepRows });
        const realFork = await new DecisionForkRunner().Fork(realTape, 1, { modelId: 'model-b' });
        const spoofedTape = BuildAgentRunTape({
            Run: runRow,
            Steps: [{ ...stepRows[0], OutputData: JSON.stringify({ a: 'forged' }) }],
        });
        const forgedFork: RunTape = {
            ...spoofedTape,
            Fidelity: 'DecisionFork',
            ModelId: 'model-b',
            Metadata: {
                ...realFork.ForkedTape.Metadata,
                baseDigestSha256: realTape.SourceDigestSha256,
            },
        };

        const provider = {
            EntityByName: vi.fn((name: string) => {
                if (name === 'MJ: AI Agent Runs' || name === 'MJ: AI Agent Run Steps') {
                    return { GetUserPermisions: () => ({ CanRead: true }) };
                }
                return undefined;
            }),
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: AI Agent Runs') {
                    return { Success: true, Results: [runRow] };
                }
                if (params.EntityName === 'MJ: AI Agent Run Steps') {
                    return { Success: true, Results: stepRows };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const res = await forkOp.ExecuteServer(
            {
                Tape: forgedFork,
                ForkedFromStep: 1,
                SwappedOverrides: { modelId: 'model-c' },
            },
            { provider, user: makeUser(), emitProgress: () => undefined },
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('FORK_FAILED');
    });
});
