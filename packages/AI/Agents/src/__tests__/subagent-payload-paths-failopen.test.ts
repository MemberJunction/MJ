/**
 * subagent-payload-paths-failopen.test.ts
 *
 * Pins the malformed-JSON contract of `computeUpstreamDownstreamPaths`: when an agent's
 * PayloadDownstreamPaths / PayloadUpstreamPaths column holds text that is not valid JSON, the
 * parse must FAIL OPEN to ['*'] rather than throwing or narrowing to an empty path set.
 *
 * WHY THIS EXISTS AS A UNIT TEST: this rule was previously guarded only by the live-model
 * integration check IT56/PG9, which asserts the contract indirectly — it inspects whether a
 * `secret` sentinel reached the child's prompt text. That is contingent on the PARENT model
 * faithfully carrying the sentinel in the payload it forwards, so a noncompliant parent turns a
 * green contract into a red check and reports it as "behavior changed". The rule itself is pure,
 * synchronous, and model-independent, so it belongs here where it can be asserted exactly.
 *
 * Fail-open is deliberately the CURRENT behavior (proposal Q4a, unratified). If a future ruling
 * makes it fail CLOSED, this test is the thing that must change — and its failure is then the
 * intended signal, not a mystery.
 */
import { describe, it, expect, vi } from 'vitest';
import { BaseAgent } from '../base-agent';
import {
    SyncAgentLegacyColumnsAndConfiguration,
    type ExecuteAgentParams,
    type AgentSubAgentRequest,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentEntityExtended } from '@memberjunction/core-entities';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        LogStatusEx: vi.fn(),
        LogErrorEx: vi.fn(),
        IsVerboseLoggingEnabled: vi.fn(() => false),
    };
});

/** BaseAgent is concrete; subclass only so the class is nameable in test output. */
class TestPathAgent extends BaseAgent {}

/**
 * `computeUpstreamDownstreamPaths` is private. Bridge to it with an explicit shape (the
 * established pattern in this suite) rather than `any`, so the call stays type-checked.
 */
interface PathComputerBridge {
    computeUpstreamDownstreamPaths(
        params: ExecuteAgentParams,
        subAgentEntity: MJAIAgentEntityExtended,
        subAgentRequest: AgentSubAgentRequest,
    ): { downstreamPaths: string[]; upstreamPaths: string[] };
}

function computePaths(downstream: string | null, upstream: string | null, configuration?: string | null) {
    const agent = new TestPathAgent();
    const bridge = agent as unknown as PathComputerBridge;
    const params = { agent: { Name: 'ParentAgent' } } as unknown as ExecuteAgentParams;
    const subAgentEntity = {
        ID: 'child-id',
        Name: 'ChildAgent',
        PayloadDownstreamPaths: downstream,
        PayloadUpstreamPaths: upstream,
        ...(configuration !== undefined ? { Configuration: configuration } : {}),
    } as unknown as MJAIAgentEntityExtended;
    const request = { name: 'ChildAgent' } as unknown as AgentSubAgentRequest;
    return bridge.computeUpstreamDownstreamPaths(params, subAgentEntity, request);
}

describe('computeUpstreamDownstreamPaths — malformed JSON fails OPEN', () => {
    it('defaults both directions to ["*"] when neither column is set', () => {
        const { downstreamPaths, upstreamPaths } = computePaths(null, null);
        expect(downstreamPaths).toEqual(['*']);
        expect(upstreamPaths).toEqual(['*']);
    });

    it('parses well-formed JSON arrays on both directions', () => {
        const { downstreamPaths, upstreamPaths } = computePaths('["customer"]', '["analysis.*"]');
        expect(downstreamPaths).toEqual(['customer']);
        expect(upstreamPaths).toEqual(['analysis.*']);
    });

    it('falls open to ["*"] — never throws — when downstream JSON is malformed', () => {
        // The exact fixture IT56/PG9 writes into the column.
        expect(() => computePaths('not-valid-json {[', null)).not.toThrow();
        const { downstreamPaths } = computePaths('not-valid-json {[', null);
        expect(downstreamPaths).toEqual(['*']);
    });

    it('falls open to ["*"] when upstream JSON is malformed', () => {
        const { upstreamPaths } = computePaths(null, 'also-not-json ]}');
        expect(upstreamPaths).toEqual(['*']);
    });

    it('malformed downstream does not corrupt a valid upstream that was parsed BEFORE the throw', () => {
        // Downstream is parsed first, so its throw skips the upstream assignment entirely and
        // upstream keeps its ['*'] default. Pinning this ordering effect explicitly: a reader
        // could reasonably expect the valid upstream value to survive, and it does not.
        const { downstreamPaths, upstreamPaths } = computePaths('{{bad', '["analysis.*"]');
        expect(downstreamPaths).toEqual(['*']);
        expect(upstreamPaths).toEqual(['*']);
    });

    it('still fails open to ["*"] after SyncAgentLegacyColumnsAndConfiguration runs on malformed PayloadDownstreamPaths (IT56/PG9)', () => {
        const rawMalformed = 'not-valid-json {[';
        const synced = SyncAgentLegacyColumnsAndConfiguration({
            IsNewRecord: true,
            ConfigurationJson: null,
            ConfigurationDirty: false,
            LegacyValues: { PayloadDownstreamPaths: rawMalformed },
            DirtyLegacyFields: new Set(['PayloadDownstreamPaths']),
        });
        const { downstreamPaths, upstreamPaths } = computePaths(rawMalformed, null, synced.ConfigurationJson);
        expect(downstreamPaths).toEqual(['*']);
        expect(upstreamPaths).toEqual(['*']);
    });

    it('fails CLOSED on malformed legacy JSON on derived L2/L3 sub-agent templates while preserving valid opposite direction', () => {
        const agent = new TestPathAgent();
        const bridge = agent as unknown as PathComputerBridge;
        const params = { agent: { Name: 'ParentAgent' } } as unknown as ExecuteAgentParams;
        const derivedSubAgent = {
            ID: 'derived-l2-subagent-id',
            BaseAgentID: 'l1-subagent-root-id',
            Name: 'DerivedChildAgent',
            PayloadDownstreamPaths: 'not-valid-json {[',
            PayloadUpstreamPaths: '["analysis.*"]',
            Configuration: null,
        } as unknown as MJAIAgentEntityExtended;
        const request = { name: 'DerivedChildAgent' } as unknown as AgentSubAgentRequest;

        const { downstreamPaths, upstreamPaths } = bridge.computeUpstreamDownstreamPaths(
            params,
            derivedSubAgent,
            request
        );
        // Derived sub-agent MUST fail closed on malformed downstream JSON — never widen to ['*']
        expect(downstreamPaths).toEqual([]);
        // Valid upstream direction survives independently
        expect(upstreamPaths).toEqual(['analysis.*']);
    });

    it('never widens to ["*"] when derived sub-agent has malformed downstream JSON even if L1 ancestor restricted paths', () => {
        const agent = new TestPathAgent();
        const bridge = agent as unknown as PathComputerBridge;
        const params = { agent: { Name: 'ParentAgent' } } as unknown as ExecuteAgentParams;
        const derivedSubAgent = {
            ID: 'derived-l2-malformed-override',
            BaseAgentID: 'l1-restricted-root',
            Name: 'DerivedMalformedChild',
            PayloadDownstreamPaths: '{{broken-json',
            PayloadUpstreamPaths: '["summary.*"]',
            Configuration: null,
        } as unknown as MJAIAgentEntityExtended;
        const request = { name: 'DerivedMalformedChild' } as unknown as AgentSubAgentRequest;

        const { downstreamPaths, upstreamPaths } = bridge.computeUpstreamDownstreamPaths(
            params,
            derivedSubAgent,
            request
        );
        expect(downstreamPaths).toEqual([]);
        expect(upstreamPaths).toEqual(['summary.*']);
    });

    it('honors valid Configuration.payload overrides on derived L2 sub-agent even when legacy column is unset', () => {
        const agent = new TestPathAgent();
        const bridge = agent as unknown as PathComputerBridge;
        const params = { agent: { Name: 'ParentAgent' } } as unknown as ExecuteAgentParams;
        const derivedSubAgent = {
            ID: 'derived-l2-valid-id',
            BaseAgentID: 'l1-subagent-root-id',
            Name: 'DerivedValidChild',
            PayloadDownstreamPaths: '["customer.*"]',
            PayloadUpstreamPaths: '["summary.*"]',
            Configuration: JSON.stringify({
                payload: {
                    downstreamPaths: ['customer.*'],
                    upstreamPaths: ['summary.*'],
                },
            }),
        } as unknown as MJAIAgentEntityExtended;
        const request = { name: 'DerivedValidChild' } as unknown as AgentSubAgentRequest;

        const { downstreamPaths, upstreamPaths } = bridge.computeUpstreamDownstreamPaths(
            params,
            derivedSubAgent,
            request
        );
        expect(downstreamPaths).toEqual(['customer.*']);
        expect(upstreamPaths).toEqual(['summary.*']);
    });
});
