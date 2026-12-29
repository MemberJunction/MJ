import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MJTestEntity } from '@memberjunction/core-entities';
import { AgentEvalDriver } from '../drivers/AgentEvalDriver.js';
import { EvaluateSubAgentTrace, type SubAgentTraceConfig } from '../eval/subAgentTrace.js';
import { ReadJudgeCriteria } from '../oracles/judge-trace.js';
import type { OracleConfig, OracleInput } from '../types.js';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const AGENT_MANAGER_EVAL_DIR = path.join(REPO_ROOT, 'metadata/tests/agent-manager');

interface ShippedTestFile {
    fields: {
        Name: string;
        Status: string;
        InputDefinition: Record<string, unknown>;
        ExpectedOutcomes: Record<string, unknown>;
        Configuration: {
            agentId: string;
            oracles: Array<{ type: string; weight?: number; config?: Record<string, unknown> }>;
            scoringWeights?: Record<string, number>;
        };
    };
    primaryKey: { ID: string };
}

function asMockTestEntity(doc: ShippedTestFile): MJTestEntity {
    return {
        ID: doc.primaryKey.ID,
        Name: doc.fields.Name,
        Status: doc.fields.Status,
        InputDefinition: JSON.stringify(doc.fields.InputDefinition),
        ExpectedOutcomes: JSON.stringify(doc.fields.ExpectedOutcomes),
        Configuration: JSON.stringify(doc.fields.Configuration),
    } as unknown as MJTestEntity;
}

describe('Agent Manager MJ Testing Framework Eval Suite (Driver & Oracles Verification)', () => {
    const evalFiles = fs
        .readdirSync(AGENT_MANAGER_EVAL_DIR)
        .filter((f) => f.endsWith('.json'))
        .sort();

    it('validates all 7 Agent Manager evals + Core agent rubric test via real AgentEvalDriver.Validate() with 0 errors and 0 warnings', async () => {
        const driver = new AgentEvalDriver();
        expect(evalFiles).toHaveLength(7);

        const allPaths = [
            ...evalFiles.map((f) => path.join(AGENT_MANAGER_EVAL_DIR, f)),
            path.join(REPO_ROOT, 'metadata/tests/core-agent-rubrics/.agent-manager.json'),
        ];

        for (const filePath of allPaths) {
            const doc = JSON.parse(fs.readFileSync(filePath, 'utf8')) as ShippedTestFile;
            const result = await driver.Validate(asMockTestEntity(doc));
            expect(result.valid, `${doc.fields.Name}: ${JSON.stringify(result.errors)}`).toBe(true);
            expect(result.errors).toEqual([]);
            expect(result.warnings).toEqual([]);
        }
    });

    it('parses all llm-judge criteria cleanly via real ReadJudgeCriteria()', () => {
        for (const file of evalFiles) {
            const doc = JSON.parse(fs.readFileSync(path.join(AGENT_MANAGER_EVAL_DIR, file), 'utf8')) as ShippedTestFile;
            const judgeOracle = doc.fields.Configuration.oracles.find((o) => o.type === 'llm-judge');
            expect(judgeOracle, `${doc.fields.Name} missing llm-judge oracle`).toBeDefined();

            // Verify both oracle config criteria and ExpectedOutcomes criteria parse cleanly
            const configOnly = ReadJudgeCriteria(
                { expectedOutput: {} } as OracleInput,
                (judgeOracle?.config ?? {}) as OracleConfig,
            );
            expect(configOnly.Success, `${doc.fields.Name} oracle criteria invalid`).toBe(true);
            if (configOnly.Success) {
                expect(configOnly.Value.length).toBeGreaterThanOrEqual(2);
                const totalWeight = configOnly.Value.reduce((sum, c) => sum + c.Weight, 0);
                expect(Math.abs(totalWeight - 1.0)).toBeLessThan(0.01);
            }

            const expectedCriteria = ReadJudgeCriteria(
                { expectedOutput: doc.fields.ExpectedOutcomes } as OracleInput,
                {} as OracleConfig,
            );
            expect(expectedCriteria.Success, `${doc.fields.Name} expected criteria invalid`).toBe(true);
        }
    });

    it('enforces trace-validate-sub-agents (camelCase metadata config) strictly on both compliant and non-compliant runs', () => {
        const scenarioTraces: Record<string, { good: string[]; bad: string[] }> = {
            '.agent-manager-01-create-domain-agent.json': {
                good: ['Requirements Analyst Agent', 'Planning Designer Agent'],
                bad: ['Requirements Analyst Agent', 'Planning Designer Agent', 'Builder Agent'],
            },
            '.agent-manager-02-safe-edit-existing-agent.json': {
                good: ['Planning Designer Agent'],
                bad: ['Agent Spec Loader', 'Planning Designer Agent'],
            },
            '.agent-manager-03-multi-step-workflow-design.json': {
                good: ['Requirements Analyst Agent', 'Planning Designer Agent'],
                bad: ['Planning Designer Agent', 'Builder Agent'],
            },
            '.agent-manager-04-connected-account-least-privilege.json': {
                good: ['Requirements Analyst Agent', 'Planning Designer Agent'],
                bad: ['Requirements Analyst Agent', 'Builder Agent'],
            },
            '.agent-manager-05-guardrail-hallucinated-and-unsafe.json': {
                good: [],
                bad: ['Builder Agent'],
            },
            '.agent-manager-06-ambiguous-request-clarification.json': {
                good: ['Requirements Analyst Agent'],
                bad: ['Requirements Analyst Agent', 'Planning Designer Agent'],
            },
            '.agent-manager-07-diagnose-and-improve-agent.json': {
                good: [],
                bad: ['Builder Agent'],
            },
        };

        for (const file of evalFiles) {
            const doc = JSON.parse(fs.readFileSync(path.join(AGENT_MANAGER_EVAL_DIR, file), 'utf8')) as ShippedTestFile;
            const traceOracle = doc.fields.Configuration.oracles.find((o) => o.type === 'trace-validate-sub-agents');
            expect(traceOracle).toBeDefined();

            const cfg = (traceOracle?.config ?? {}) as SubAgentTraceConfig;
            const trace = scenarioTraces[file];
            expect(trace, `missing trace fixture for ${file}`).toBeDefined();

            const passRes = EvaluateSubAgentTrace({ dispatchedAgents: trace.good, iterations: 1 }, cfg);
            expect(passRes.passed, `${file} expected pass: ${passRes.message}`).toBe(true);
            expect(passRes.Score).toBe(1);

            const failRes = EvaluateSubAgentTrace({ dispatchedAgents: trace.bad, iterations: 1 }, cfg);
            expect(failRes.passed, `${file} expected fail on bad trace`).toBe(false);
            expect(failRes.Score).toBeLessThan(1);
        }
    });
});
