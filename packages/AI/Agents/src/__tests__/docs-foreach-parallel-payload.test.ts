import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type {
    BaseAgentNextStep,
    ExecuteAgentParams,
    ForEachOperation,
} from '@memberjunction/ai-core-plus';
import { AgentStepDispatcher } from '../AgentStepDispatcher';
import { AgentIterationHelper } from '../helpers/iteration/AgentIterationHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SUB_AGENTS_GUIDE_PATH = path.resolve(__dirname, '../../docs/sub-agents-guide.md');
const ITERATIVE_GUIDE_PATH = path.resolve(
    __dirname,
    '../../docs/guide-to-iterative-operations-in-agents.md'
);

function makeParams(): ExecuteAgentParams {
    return {
        agent: { ID: 'agent-1', Name: 'Test Agent' } as ExecuteAgentParams['agent'],
        conversationMessages: [],
        contextUser: { ID: 'user-1' } as ExecuteAgentParams['contextUser'],
    };
}

function readSection(content: string, heading: string): string {
    const start = content.indexOf(heading);
    if (start === -1) {
        return '';
    }
    const levelMatch = heading.match(/^#+/);
    const level = levelMatch ? levelMatch[0].length : 2;
    const rest = content.slice(start + heading.length);
    const nextHeadingRegex = new RegExp(`\\n#{1,${level}}\\s`);
    const nextMatch = nextHeadingRegex.exec(rest);
    return nextMatch ? content.slice(start, start + heading.length + nextMatch.index) : content.slice(start);
}

describe('ForEach parallel payload documentation contract (#7434)', () => {
    describe('runtime behavior verified against the documented contract', () => {
        it('passes the same initialPayload to every parallel iteration and keeps only the last changed payload without folds', async () => {
            const seenPayloads: unknown[] = [];
            const initialPayload = { source: 'initial' };
            const execIter = vi.fn(
                async (
                    _forEach: ForEachOperation,
                    item: unknown,
                    index: number,
                    currentPayload: unknown
                ) => {
                    seenPayloads.push(currentPayload);
                    const resultPayload = { source: 'initial', [`item_${index}`]: item };
                    const step: BaseAgentNextStep = {
                        step: 'Retry',
                        terminate: false,
                        newPayload: resultPayload,
                    };
                    return { result: step, payload: resultPayload };
                }
            );

            const ctx = CreateMockAgentRunContext({
                Hooks: { ExecuteSingleForEachIteration: execIter },
            });
            const helper = new AgentIterationHelper();
            const forEach: ForEachOperation = {
                collectionPath: 'items',
                executionMode: 'parallel',
                maxConcurrency: 3,
                subAgent: { name: 'Worker', message: 'Process item' },
            };

            const outcome = await helper.ExecuteForEachIterations(
                ctx,
                forEach,
                ['a', 'b', 'c'],
                initialPayload,
                'parent-step-1',
                makeParams(),
                { success: true }
            );

            expect(seenPayloads).toHaveLength(3);
            for (const seen of seenPayloads) {
                expect(seen).toBe(initialPayload);
            }
            expect(outcome.errors).toEqual([]);
            expect(outcome.results).toHaveLength(3);
            // Without output folds (as with subAgent bodies), earlier payloads are replaced; only index 2 survives.
            expect(outcome.finalPayload).toEqual({ source: 'initial', item_2: 'c' });
        });

        it('accumulates all parallel iterations when outputMapping folds use array-append target[] syntax', () => {
            const dispatcher = new AgentStepDispatcher();
            const initialPayload = { items: [] as string[] };
            const folded = dispatcher.ApplyForEachResultsSequentially(
                [
                    {
                        index: 0,
                        result: { step: 'Retry', terminate: false },
                        payload: { items: ['a'] },
                        appliedFolds: [{ output: { value: 'a' }, mapping: '{"value":"items[]"}' }],
                    },
                    {
                        index: 1,
                        result: { step: 'Retry', terminate: false },
                        payload: { items: ['b'] },
                        appliedFolds: [{ output: { value: 'b' }, mapping: '{"value":"items[]"}' }],
                    },
                ],
                initialPayload,
                true
            );

            expect(folded.errors).toEqual([]);
            expect(folded.finalPayload).toEqual({ items: ['a', 'b'] });
        });

        it('leaves finalPayload at initialPayload when appliedFolds is an empty array (steps[] without outputMapping)', () => {
            const dispatcher = new AgentStepDispatcher();
            const initialPayload = { unchanged: true };
            const folded = dispatcher.ApplyForEachResultsSequentially(
                [
                    {
                        index: 0,
                        result: { step: 'Retry', terminate: false },
                        payload: { changed: 1 },
                        appliedFolds: [],
                    },
                    {
                        index: 1,
                        result: { step: 'Retry', terminate: false },
                        payload: { changed: 2 },
                        appliedFolds: [],
                    },
                ],
                initialPayload,
                true
            );

            expect(folded.errors).toEqual([]);
            expect(folded.finalPayload).toBe(initialPayload);
        });

        it('threads each iteration payload into the next iteration in sequential mode', async () => {
            const seenPayloads: Array<Record<string, unknown>> = [];
            const execIter = vi.fn(
                async (
                    _forEach: ForEachOperation,
                    item: unknown,
                    index: number,
                    currentPayload: unknown
                ) => {
                    const current = currentPayload as Record<string, unknown>;
                    seenPayloads.push(current);
                    const nextPayload = { ...current, [`item_${index}`]: item };
                    return {
                        result: { step: 'Retry' as const, terminate: false, newPayload: nextPayload },
                        payload: nextPayload,
                    };
                }
            );

            const ctx = CreateMockAgentRunContext({
                Hooks: { ExecuteSingleForEachIteration: execIter },
            });
            const helper = new AgentIterationHelper();
            const outcome = await helper.ExecuteForEachIterations(
                ctx,
                {
                    collectionPath: 'items',
                    executionMode: 'sequential',
                    subAgent: { name: 'Worker', message: 'Process item' },
                },
                ['a', 'b'],
                { source: 'initial' },
                'parent-step-seq',
                makeParams(),
                { success: true }
            );

            expect(seenPayloads).toEqual([{ source: 'initial' }, { source: 'initial', item_0: 'a' }]);
            expect(outcome.finalPayload).toEqual({ source: 'initial', item_0: 'a', item_1: 'b' });
        });
    });

    describe('sub-agents-guide.md', () => {
        const doc = readFileSync(SUB_AGENTS_GUIDE_PATH, 'utf8');
        const payloadAccumulationSection = readSection(doc, '### Payload Accumulation');
        const forEachSection = readSection(doc, '### ForEach Loops');

        it('does not unconditionally claim both loop types accumulate payload changes across iterations', () => {
            expect(forEachSection).not.toContain('Returns results that accumulate across iterations');
            expect(payloadAccumulationSection).not.toContain(
                'In both loop types, payload changes from each sub-agent iteration persist to the next'
            );
        });

        it('documents sequential vs parallel ForEach payload semantics and workarounds', () => {
            expect(payloadAccumulationSection).toContain('initialPayload');
            expect(payloadAccumulationSection).toContain('ApplyForEachResultsSequentially');
            expect(payloadAccumulationSection).toMatch(/last changed iteration/i);
            expect(payloadAccumulationSection).toContain('ForEachOperation.subAgent');
            expect(payloadAccumulationSection).toContain('outputMapping');
            expect(payloadAccumulationSection).toContain('[]');
            expect(payloadAccumulationSection).toMatch(/save its per-item result/i);
            expect(payloadAccumulationSection).toContain("executionMode: 'sequential'");
        });
    });

    describe('guide-to-iterative-operations-in-agents.md', () => {
        const doc = readFileSync(ITERATIVE_GUIDE_PATH, 'utf8');
        const parallelModeSection = readSection(doc, '#### Parallel Mode');
        const howItWorksSection = readSection(doc, '### How It Works');

        it('documents initialPayload, replacement without output folds, and preservation options in Parallel Mode', () => {
            expect(parallelModeSection).not.toContain(
                'Results collected in parallel, then applied to payload sequentially to maintain order'
            );
            expect(parallelModeSection).toContain('initialPayload');
            expect(parallelModeSection).toContain('ApplyForEachResultsSequentially');
            expect(parallelModeSection).toMatch(/replaces.*running payload/is);
            expect(parallelModeSection).toMatch(/last changed iteration/i);
            expect(parallelModeSection).toContain('outputMapping');
            expect(parallelModeSection).toContain('[]');
            expect(parallelModeSection).toMatch(/save each item's result/i);
            expect(parallelModeSection).toContain("executionMode: 'sequential'");
        });

        it('clarifies sequential replay semantics in How It Works', () => {
            expect(howItWorksSection).not.toContain(
                'Results sorted by index and applied to payload in order'
            );
            expect(howItWorksSection).toContain('ApplyForEachResultsSequentially');
            expect(howItWorksSection).toContain('outputMapping');
            expect(howItWorksSection).toMatch(/last changed iteration/i);
        });
    });
});
