import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity } from '@memberjunction/core-entities';
import { RecordedReplayDriver } from '../drivers/RecordedReplayDriver';
import { BuildAgentRunTape } from '../replay/run-tape-builder';
import type { DriverExecutionContext } from '../types';
import type { IOracle } from '../oracles/IOracle';

const RUN_ID = '11111111-1111-4111-8111-111111111111';

function buildContext(config: Record<string, unknown>, oracleRegistry = new Map<string, IOracle>()): DriverExecutionContext {
    return {
        test: {
            ID: 'test-1',
            Name: 'Replay test',
            InputDefinition: '{}',
            ExpectedOutcomes: '{"ok":true}',
            Configuration: JSON.stringify(config),
            MaxExecutionTimeMS: 10000,
        } as MJTestEntity,
        testRun: { ID: 'run-1' } as MJTestRunEntity,
        contextUser: { ID: 'user-1', UserRoles: [] } as unknown as UserInfo,
        options: {},
        oracleRegistry,
    };
}

describe('RecordedReplayDriver', () => {
    it('replays an inline tape with zero cost, zero side effects, and emits a Tape output', async () => {
        const tape = BuildAgentRunTape({
            Run: { ID: RUN_ID, Status: 'Completed', Success: true, StartingPayload: '{}' },
            Steps: [
                {
                    ID: '22222222-2222-4222-8222-222222222221',
                    StepNumber: 1,
                    StepName: 'Echo',
                    StepType: 'Actions',
                    Status: 'Completed',
                    Success: true,
                    OutputData: '{"ok":true}',
                },
            ],
        });
        const driver = new RecordedReplayDriver();
        driver.Provider = {
            EntityByName: (name: string) => (name === 'MJ: AI Agent Runs' ? { ID: 'entity-agent-runs' } : undefined),
        } as unknown as IMetadataProvider;

        const oracleEvaluate = vi.fn().mockResolvedValue({
            oracleType: 'exact-match',
            passed: true,
            score: 1,
            message: 'matched',
        });
        const registry = new Map<string, IOracle>([
            ['exact-match', { type: 'exact-match', evaluate: oracleEvaluate } as IOracle],
        ]);

        const result = await driver.Execute(
            buildContext(
                {
                    tape,
                    replay: { mode: 'RecordedReplay', sourceDigestSha256: tape.SourceDigestSha256 },
                    oracles: [{ type: 'exact-match' }],
                },
                registry,
            ),
        );

        expect(result.status).toBe('Passed');
        expect(result.totalCost).toBe(0);
        expect(result.tier).toBe('replay');
        expect(result.replay?.fellBackToLlm).toBe(false);
        expect(result.targetLogEntityId).toBe('entity-agent-runs');
        expect(result.outputs).toHaveLength(1);
        expect(result.outputs?.[0].outputTypeName).toBe('Tape');
        expect(oracleEvaluate).toHaveBeenCalledTimes(1);
    });

    it('fails deterministically when pinned sourceDigestSha256 does not match', async () => {
        const tape = BuildAgentRunTape({
            Run: { ID: RUN_ID, Status: 'Completed', Success: true },
            Steps: [],
        });
        const driver = new RecordedReplayDriver();
        driver.Provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;

        const result = await driver.Execute(
            buildContext({
                tape,
                replay: { mode: 'RecordedReplay', sourceDigestSha256: 'sha256:0000' },
            }),
        );

        expect(result.status).toBe('Failed');
        expect(result.errorMessage).toMatch(/digest mismatch/i);
    });

    it('rejects SubstrateSandbox mode in Validate()', async () => {
        const driver = new RecordedReplayDriver();
        const validation = await driver.Validate({
            InputDefinition: '{}',
            ExpectedOutcomes: '{}',
            Configuration: JSON.stringify({
                replay: {
                    mode: 'SubstrateSandbox',
                    sourceEntity: 'MJ: AI Agent Runs',
                    sourceRunId: RUN_ID,
                },
            }),
        } as MJTestEntity);

        expect(validation.valid).toBe(false);
        expect(validation.errors.some((e) => e.message.includes('SubstrateSandbox'))).toBe(true);
    });
});
