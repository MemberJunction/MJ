import { describe, expect, it } from 'vitest';
import {
    DEFAULT_ABSOLUTE_MAX_PAYLOAD_BYTES,
    PayloadSizeGuard,
} from '../payload-size-guard';
import { BaseAgent } from '../base-agent';
import { AgentTreeBudgetTracker } from '../AgentTreeBudgetTracker';
import type {
    AgentTreeBudget,
    ExecuteAgentParams,
    MJAIAgentRunEntityExtended,
} from '@memberjunction/ai-core-plus';

class GuardrailProbeAgent extends BaseAgent {
    public async ProbeGuardrails<P>(
        params: ExecuteAgentParams,
        agentRun: MJAIAgentRunEntityExtended,
        currentPayload?: P
    ) {
        return this.hasExceededAgentRunGuardrails(params, agentRun, currentPayload);
    }

    public static GetDefaultPayloadCeiling(): number {
        return BaseAgent.DEFAULT_ABSOLUTE_MAX_PAYLOAD_BYTES;
    }
}

function createMinimalAgentRun(): MJAIAgentRunEntityExtended {
    return {
        ID: 'run-payload-test-1',
        Steps: [],
        TotalPromptIterations: 1,
        TotalTokensUsed: 0,
        TotalCost: 0,
        StartedAt: new Date(),
    } as unknown as MJAIAgentRunEntityExtended;
}

describe('PayloadSizeGuard & BaseAgent byte-ceiling containment', () => {
    describe('PayloadSizeGuard.MeasureBytes & Evaluate (bounded iterative traversal)', () => {
        it('uses 16 MiB as the system-wide default ceiling', () => {
            expect(DEFAULT_ABSOLUTE_MAX_PAYLOAD_BYTES).toBe(16 * 1024 * 1024);
            expect(GuardrailProbeAgent.GetDefaultPayloadCeiling()).toBe(16 * 1024 * 1024);
        });

        it('measures null/undefined as 0 and multi-byte UTF-8 strings accurately', () => {
            expect(PayloadSizeGuard.MeasureBytes(null)).toBe(0);
            expect(PayloadSizeGuard.MeasureBytes(undefined)).toBe(0);
            expect(PayloadSizeGuard.MeasureBytes('hello')).toBe(5);
            // Each emoji is 4 UTF-8 bytes
            expect(PayloadSizeGuard.MeasureBytes('🚀🔥')).toBe(8);
            // Nested JSON escaping matches JSON.stringify UTF-8 byte length
            const nested = { quote: 'a"b\\c\n\t\u0001', emoji: '🚀', arr: [1, true, false, null] };
            expect(PayloadSizeGuard.MeasureBytes(nested)).toBe(
                Buffer.byteLength(JSON.stringify(nested), 'utf8')
            );
        });

        it('measures binary types (Buffer, TypedArray, ArrayBuffer), Map, Set, Date, and BigInt accurately', () => {
            expect(PayloadSizeGuard.MeasureBytes(Buffer.alloc(64))).toBe(64);
            expect(PayloadSizeGuard.MeasureBytes(new Uint16Array(16))).toBe(32);
            expect(PayloadSizeGuard.MeasureBytes(new ArrayBuffer(48))).toBe(48);

            const map = new Map<string, string>([['k1', 'value1'], ['k2', 'value2']]);
            expect(PayloadSizeGuard.MeasureBytes(map)).toBeGreaterThan(20);

            const set = new Set<string>(['alpha', 'beta']);
            expect(PayloadSizeGuard.MeasureBytes(set)).toBeGreaterThan(14);

            const date = new Date('2026-10-18T12:00:00.000Z');
            expect(PayloadSizeGuard.MeasureBytes(date)).toBe(26);

            expect(PayloadSizeGuard.MeasureBytes(12345n)).toBe(5);
            // Arbitrarily huge BigInt trips ceiling without allocating a giant string
            const hugeBigInt = 10n ** 50000n;
            const bigRes = PayloadSizeGuard.Evaluate(hugeBigInt, 1024);
            expect(bigRes.exceeded).toBe(true);
            expect(bigRes.currentBytes).toBeGreaterThanOrEqual(1024);
        });

        it('handles massive sparse arrays in O(1) without allocating dense memory', () => {
            const sparse = new Array(10_000_000);
            const verdict = PayloadSizeGuard.Evaluate(sparse, 1024);
            expect(verdict.exceeded).toBe(true);
            expect(verdict.isLowerBound).toBe(true);
        });

        it('stops early at limitBytes without traversing later properties', () => {
            const payload: Record<string, unknown> = {
                first: 'x'.repeat(2048),
            };
            let secondAccessed = false;
            Object.defineProperty(payload, 'second', {
                enumerable: true,
                get() {
                    secondAccessed = true;
                    return 'should-not-be-touched';
                },
            });

            const verdict = PayloadSizeGuard.Evaluate(payload, 512);
            expect(verdict.exceeded).toBe(true);
            expect(verdict.isLowerBound).toBe(true);
            expect(verdict.currentBytes).toBeGreaterThanOrEqual(512);
            expect(secondAccessed).toBe(false);
        });

        it('fails closed (Infinity) on circular references, getters, and excessive nesting depth', () => {
            const circular: Record<string, unknown> = { name: 'loop' };
            circular.self = circular;
            expect(PayloadSizeGuard.MeasureBytes(circular)).toBe(Number.POSITIVE_INFINITY);
            const circVerdict = PayloadSizeGuard.Evaluate(circular, 1024);
            expect(circVerdict.exceeded).toBe(true);
            expect(circVerdict.unmeasurable).toBe(true);

            const withGetter: Record<string, unknown> = {};
            Object.defineProperty(withGetter, 'trap', {
                enumerable: true,
                get() {
                    throw new RangeError('Invalid string length');
                },
            });
            expect(PayloadSizeGuard.MeasureBytes(withGetter)).toBe(Number.POSITIVE_INFINITY);
            expect(PayloadSizeGuard.Evaluate(withGetter, 1024).exceeded).toBe(true);

            // Deeply nested structure (> 512) fails closed without call stack overflow
            let deep: Record<string, unknown> = { leaf: 1 };
            for (let i = 0; i < 600; i++) {
                deep = { child: deep };
            }
            expect(PayloadSizeGuard.MeasureBytes(deep)).toBe(Number.POSITIVE_INFINITY);
            expect(PayloadSizeGuard.Evaluate(deep, 1024).exceeded).toBe(true);
        });

        it('charges skipped undefined/function properties against the traversal work cap (H2)', () => {
            const sparseProps: Record<string, unknown> = {};
            for (let i = 0; i < 600; i++) {
                sparseProps[`u_${i}`] = undefined;
            }
            const dag: Record<string, unknown> = {};
            for (let i = 0; i < 1000; i++) {
                dag[`ref_${i}`] = sparseProps;
            }
            // 600,000+ property inspections must trip MAX_TRAVERSAL_NODES (500,000) and fail closed
            const verdict = PayloadSizeGuard.Evaluate(dag, 1024 * 1024);
            expect(verdict.exceeded).toBe(true);
            expect(verdict.unmeasurable).toBe(true);
            expect(verdict.currentBytes).toBe(Number.POSITIVE_INFINITY);
        });

        it('counts shared DAG references in separate branches without falsely flagging a cycle', () => {
            const shared = { text: 'hello' };
            const dag = { a: shared, b: shared };
            expect(PayloadSizeGuard.MeasureBytes(dag)).toBe(
                Buffer.byteLength(JSON.stringify(dag), 'utf8')
            );
        });

        it('validates limitBytes and trips immediately when limitBytes is 0', () => {
            expect(() => PayloadSizeGuard.Evaluate({}, -1)).toThrow(RangeError);
            expect(() => PayloadSizeGuard.Evaluate({}, Number.NaN)).toThrow(RangeError);
            expect(() => PayloadSizeGuard.Evaluate({}, Number.POSITIVE_INFINITY)).toThrow(RangeError);

            const zeroVerdict = PayloadSizeGuard.Evaluate(null, 0);
            expect(zeroVerdict.exceeded).toBe(true);
            expect(zeroVerdict.type).toBe('payload');
        });

        it('trips when payload reaches or exceeds limitBytes and reports lower-bound details', () => {
            const payload = { blob: 'a'.repeat(2048) };
            const ok = PayloadSizeGuard.Evaluate(payload, 4096);
            expect(ok.exceeded).toBe(false);
            expect(ok.currentBytes).toBeGreaterThan(2048);

            const tripped = PayloadSizeGuard.Evaluate(payload, 1024);
            expect(tripped.exceeded).toBe(true);
            expect(tripped.type).toBe('payload');
            expect(tripped.limitBytes).toBe(1024);
            expect(tripped.currentBytes).toBeGreaterThanOrEqual(1024);
            expect(tripped.isLowerBound).toBe(true);
            expect(tripped.reason).toContain('Maximum payload size limit');
        });

        it('formats byte sizes cleanly across B, KiB, and MiB', () => {
            expect(PayloadSizeGuard.FormatBytes(512)).toBe('512 B');
            expect(PayloadSizeGuard.FormatBytes(2048)).toBe('2.0 KiB');
            expect(PayloadSizeGuard.FormatBytes(16 * 1024 * 1024)).toBe('16.00 MiB');
            expect(PayloadSizeGuard.FormatBytes(Number.POSITIVE_INFINITY)).toBe('unbounded');
        });
    });

    describe('BaseAgent.hasExceededAgentRunGuardrails & AgentTreeBudgetTracker payload containment', () => {
        it('halts execution with type="payload" when currentPayload exceeds maxPayloadBytes', async () => {
            const agent = new GuardrailProbeAgent();
            const run = createMinimalAgentRun();
            const params = {
                agent: { ID: 'agent-1', Name: 'Test Agent' },
                conversationMessages: [],
                maxPayloadBytes: 512,
            } as unknown as ExecuteAgentParams;

            const smallCheck = await agent.ProbeGuardrails(params, run, { summary: 'tiny' });
            expect(smallCheck.exceeded).toBe(false);

            const largePayload = { rows: Array.from({ length: 100 }, (_, i) => ({ id: i, text: 'x'.repeat(20) })) };
            const largeCheck = await agent.ProbeGuardrails(params, run, largePayload);

            expect(largeCheck.exceeded).toBe(true);
            expect(largeCheck.type).toBe('payload');
            expect(largeCheck.limit).toBe(512);
            expect(largeCheck.current).toBeGreaterThanOrEqual(512);
            expect(largeCheck.reason).toContain('Maximum payload size limit');
        });

        it('enforces shared treeBudget.maxTreePayloadBytes across separate parent and child agent instances', async () => {
            const parentAgent = new GuardrailProbeAgent();
            const childAgent = new GuardrailProbeAgent();
            const parentRun = createMinimalAgentRun();
            const childRun = createMinimalAgentRun();
            const sharedBudget: AgentTreeBudget = {
                maxTreePayloadBytes: 1024,
                totalSteps: 0,
                totalTokens: 0,
                totalCost: 0,
                peakPayloadBytes: 0,
                startedAtMs: Date.now(),
            };

            const childParams = {
                agent: { ID: 'child-agent', Name: 'Child Agent' },
                conversationMessages: [],
                maxPayloadBytes: 10 * 1024,
                treeBudget: sharedBudget,
            } as unknown as ExecuteAgentParams;

            const childVerdict = await childAgent.ProbeGuardrails(childParams, childRun, {
                accumulated: 'z'.repeat(2000),
            });

            expect(childVerdict.exceeded).toBe(true);
            expect(childVerdict.type).toBe('payload');
            expect(childVerdict.limit).toBe(1024);
            expect(sharedBudget.peakPayloadBytes).toBeGreaterThanOrEqual(1024);
            expect(sharedBudget.breachDiagnostic?.Code).toBe('WORKFLOW_PAYLOAD_LIMIT_EXCEEDED');
            expect(sharedBudget.breachDiagnostic?.Dimension).toBe('PayloadBytes');
            expect(sharedBudget.abortController?.signal.aborted).toBe(true);

            // Separate parent agent sharing the same budget immediately sees the tree breach
            const parentParams = {
                agent: { ID: 'parent-agent', Name: 'Parent Agent' },
                conversationMessages: [],
                treeBudget: sharedBudget,
            } as unknown as ExecuteAgentParams;
            const parentVerdict = await parentAgent.ProbeGuardrails(parentParams, parentRun, { ok: true });
            expect(parentVerdict.exceeded).toBe(true);
            expect(parentVerdict.type).toBe('payload');
        });

        it('preserves active PayloadBytes breach during unrelated cost/time budget extensions (M3)', () => {
            const tracker = new AgentTreeBudgetTracker();
            const params = {
                agent: { ID: 'agent-1', Name: 'Agent' },
                conversationMessages: [],
                maxPayloadBytes: 512,
                maxTreePayloadBytes: 1024,
            } as unknown as ExecuteAgentParams;

            const budget = tracker.EnsureTreeBudget(params);
            const verdict = tracker.EvaluatePayloadGuardrail(params, budget, { data: 'x'.repeat(2048) });
            expect(verdict.Exceeded).toBe(true);
            expect(budget.breachDiagnostic?.Dimension).toBe('PayloadBytes');
            expect(budget.abortController?.signal.aborted).toBe(true);

            // Unrelated cost/time extension must NOT clear the payload breach or reset abortController
            tracker.UpdateTreeBudgetFromExtendedBudgets(
                budget,
                {
                    PerRun: { MaxCostUsd: 10, MaxWallClockMs: 60000, MaxTokens: 100000 },
                    PerDay: { MaxCostUsd: 100 },
                    PerMonth: { MaxCostUsd: 1000 },
                } as Parameters<AgentTreeBudgetTracker['UpdateTreeBudgetFromExtendedBudgets']>[1],
                { AdditionalCostUsd: 5 }
            );
            expect(budget.breachDiagnostic?.Dimension).toBe('PayloadBytes');
            expect(budget.breachedReason).toBeDefined();
            expect(budget.abortController?.signal.aborted).toBe(true);
        });
    });
});
