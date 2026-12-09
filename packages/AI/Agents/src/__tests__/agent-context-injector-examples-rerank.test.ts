/**
 * The reranking stages of `AgentContextInjector`: examples are reranked only when the agent's reranker
 * configuration sets `rerankExamples`, and `AgentMemoryContextBuilder` passes that configuration
 * through; a failed notes rerank falls back to the vector search results.
 *
 * The injector, the builder and `RerankerService.parseConfiguration` are real. Only the vector search
 * (`AIEngine.FindSimilarAgentExamples` and `FindSimilarAgentNotes`), core logging and pre-execution RAG
 * are mocked, and `RerankerService.RerankExamples` and `rerankNotes` are spied on, so a test shows
 * whether the reranker was called at all.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import type { MJAIAgentExampleEntity, MJAIAgentNoteEntity } from '@memberjunction/core-entities';
import type { ExampleMatchResult, NoteMatchResult } from '@memberjunction/aiengine';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import type { NotesObservabilityOptions } from '../agent-context-injector';
import { RerankerService } from '@memberjunction/ai-reranker';
import type { RerankerConfiguration, RerankServiceResult } from '@memberjunction/ai-reranker';
import { AgentContextInjector } from '../agent-context-injector';
import { AgentMemoryContextBuilder } from '../agent-memory-context-builder';

const h = vi.hoisted(() => ({
    /** The examples the vector search ranks, most similar first. */
    candidates: [] as ExampleMatchResult[],
    /** The notes the vector search ranks, most similar first. */
    noteCandidates: [] as NoteMatchResult[],
    /** The `topK` of each vector search. */
    fetchCounts: [] as number[],
}));

vi.mock('@memberjunction/aiengine', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        AIEngine: {
            Instance: {
                FindSimilarAgentExamples: async (_query: string, _agentId?: string, _userId?: string, _companyId?: string, topK = 3): Promise<ExampleMatchResult[]> => {
                    h.fetchCounts.push(topK);
                    return h.candidates.slice(0, topK);
                },
                FindSimilarAgentNotes: async (_query: string, _agentId?: string, _userId?: string, _companyId?: string, topK = 5): Promise<NoteMatchResult[]> => {
                    h.fetchCounts.push(topK);
                    return h.noteCandidates.slice(0, topK);
                },
            },
        },
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, LogStatus: vi.fn(), LogError: vi.fn() };
});

vi.mock('../agent-pre-execution-rag', () => ({
    AgentPreExecutionRAG: class {},
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const contextUser = new UserInfo(undefined, { ID: 'user-1', Name: 'Test User' });
const INPUT = 'Where can I find my invoice?';

/** The example fields the injector and the reranker read: all a test has to supply. */
type ExampleFields = Pick<MJAIAgentExampleEntity, 'ID' | 'ExampleInput' | 'ExampleOutput'>;

/** A vector search match, through the seam onto the full entity the injector is declared to return. */
function exampleMatch(id: string, similarity: number): ExampleMatchResult {
    const fields: ExampleFields = { ID: id, ExampleInput: `Question ${id}`, ExampleOutput: `Answer ${id}` };
    return { example: fields as MJAIAgentExampleEntity, similarity };
}

/** The agent fields the builder reads when only examples are injected. */
type AgentFields = Pick<MJAIAgentEntityExtended, 'ID' | 'InjectNotes' | 'InjectExamples' | 'ExampleInjectionStrategy' | 'MaxExamplesToInject' | 'RerankerConfiguration'>;

/** An agent that injects semantically retrieved examples, through the seam onto the full agent entity. */
function examplesAgent(rerankerConfiguration: string | null): MJAIAgentEntityExtended {
    const fields: AgentFields = {
        ID: 'agent-1',
        InjectNotes: false,
        InjectExamples: true,
        ExampleInjectionStrategy: 'Semantic',
        MaxExamplesToInject: 2,
        RerankerConfiguration: rerankerConfiguration,
    };
    return fields as MJAIAgentEntityExtended;
}

/** A reranker configuration shaped like Sage's: notes are reranked, examples are not mentioned. */
function rerankerConfig(overrides: Partial<RerankerConfiguration> = {}): RerankerConfiguration {
    return {
        enabled: true,
        rerankerModelId: 'reranker-model',
        retrievalMultiplier: 3,
        minRelevanceThreshold: 0.5,
        fallbackOnError: true,
        ...overrides,
    };
}

function getExamples(config: RerankerConfiguration | null | undefined, observability?: NotesObservabilityOptions): Promise<MJAIAgentExampleEntity[]> {
    return new AgentContextInjector().GetExamplesForContext({
        agentId: 'agent-1',
        currentInput: INPUT,
        strategy: 'Semantic',
        maxExamples: 2,
        contextUser,
        rerankerConfig: config,
        observability,
    });
}

function ids(records: Array<MJAIAgentExampleEntity | MJAIAgentNoteEntity>): string[] {
    return records.map(r => r.ID);
}

/** The note fields the injector reads: all a test has to supply. */
type NoteFields = Pick<MJAIAgentNoteEntity, 'ID' | 'Note' | 'Status'>;

/** A vector search match for a note, through the seam onto the full entity the injector is declared to return. */
function noteMatch(id: string, similarity: number): NoteMatchResult {
    const fields: NoteFields = { ID: id, Note: `Note ${id}`, Status: 'Active' };
    return { note: fields as MJAIAgentNoteEntity, similarity };
}

function getNotes(config: RerankerConfiguration | null | undefined): Promise<MJAIAgentNoteEntity[]> {
    return new AgentContextInjector().GetNotesForContext({
        agentId: 'agent-1',
        currentInput: INPUT,
        strategy: 'Relevant',
        maxNotes: 2,
        contextUser,
        rerankerConfig: config,
    });
}

/** Spies on the notes reranker, answering with `notes` (or rejecting with it when it is an Error). */
function spyOnRerankNotes(result: NoteMatchResult[] | Error = []) {
    return vi.spyOn(RerankerService.Instance, 'rerankNotes').mockImplementation(async (): Promise<RerankServiceResult> => {
        if (result instanceof Error) {
            throw result;
        }
        return { notes: result, success: true, durationMs: 1 };
    });
}

/** Spies on the examples reranker, answering with `result` (or rejecting with it when it is an Error). */
function spyOnRerankExamples(result: ExampleMatchResult[] | Error = []) {
    return vi.spyOn(RerankerService.Instance, 'RerankExamples').mockImplementation(async () => {
        if (result instanceof Error) {
            throw result;
        }
        return result;
    });
}

beforeEach(() => {
    h.candidates = ['e0', 'e1', 'e2', 'e3', 'e4', 'e5'].map((id, i) => exampleMatch(id, 0.9 - i * 0.05));
    h.noteCandidates = ['n0', 'n1', 'n2', 'n3', 'n4', 'n5'].map((id, i) => noteMatch(id, 0.9 - i * 0.05));
    h.fetchCounts = [];
});

// ---------------------------------------------------------------------------
// AgentContextInjector
// ---------------------------------------------------------------------------
describe('AgentContextInjector examples reranking stage', () => {
    it('does not rerank examples when the agent has no reranker configuration', async () => {
        const rerank = spyOnRerankExamples();

        const examples = await getExamples(null);

        expect(rerank).not.toHaveBeenCalled();
        expect(h.fetchCounts).toEqual([2]);
        expect(ids(examples)).toEqual(['e0', 'e1']);
    });

    it("is off by default: a configuration like Sage's, which reranks notes, leaves examples alone", async () => {
        const rerank = spyOnRerankExamples();

        const examples = await getExamples(rerankerConfig());

        expect(rerank).not.toHaveBeenCalled();
        expect(h.fetchCounts).toEqual([2]);
        expect(ids(examples)).toEqual(['e0', 'e1']);
    });

    it('does not rerank examples when rerankExamples is false', async () => {
        const rerank = spyOnRerankExamples();

        await getExamples(rerankerConfig({ rerankExamples: false }));

        expect(rerank).not.toHaveBeenCalled();
        expect(h.fetchCounts).toEqual([2]);
    });

    it('reranks when rerankExamples is true: it fetches retrievalMultiplier times as many, and returns the top N reranked', async () => {
        const config = rerankerConfig({ rerankExamples: true });
        const rerank = spyOnRerankExamples([h.candidates[4], h.candidates[1], h.candidates[0]]);

        const examples = await getExamples(config);

        expect(h.fetchCounts).toEqual([6]);
        expect(rerank).toHaveBeenCalledTimes(1);
        expect(rerank).toHaveBeenCalledWith(h.candidates, INPUT, config, contextUser, undefined);
        expect(ids(examples)).toEqual(['e4', 'e1']);
    });

    it('links the examples rerank to the agent run, as the notes rerank is linked', async () => {
        const rerank = spyOnRerankExamples([h.candidates[1]]);
        const onStepCreated = vi.fn();

        await getExamples(rerankerConfig({ rerankExamples: true }), { agentRunID: 'run-7', parentStepID: 'step-2', stepNumber: 4, OnStepCreated: onStepCreated });

        expect(rerank.mock.calls[0][4]).toEqual({ agentRunID: 'run-7', parentStepID: 'step-2', stepNumber: 4, OnStepCreated: onStepCreated });
    });

    it('keeps the vector search results when no example reaches the rerank threshold', async () => {
        spyOnRerankExamples([]);

        const examples = await getExamples(rerankerConfig({ rerankExamples: true }));

        expect(ids(examples)).toEqual(['e0', 'e1']);
    });

    it('keeps the vector search results when no example reaches the threshold, even with fallbackOnError false, since that is not a failure', async () => {
        spyOnRerankExamples([]);

        const examples = await getExamples(rerankerConfig({ rerankExamples: true, fallbackOnError: false }));

        expect(ids(examples)).toEqual(['e0', 'e1']);
    });

    it('falls back to the vector search results when reranking fails and fallbackOnError is true', async () => {
        spyOnRerankExamples(new Error('Decision model is down'));

        const examples = await getExamples(rerankerConfig({ rerankExamples: true, fallbackOnError: true }));

        expect(ids(examples)).toEqual(['e0', 'e1']);
    });

    it('throws when reranking fails and fallbackOnError is false', async () => {
        spyOnRerankExamples(new Error('Decision model is down'));

        await expect(getExamples(rerankerConfig({ rerankExamples: true, fallbackOnError: false }))).rejects.toThrow('Decision model is down');
    });
});

// ---------------------------------------------------------------------------
// AgentContextInjector, notes
// ---------------------------------------------------------------------------
describe('AgentContextInjector notes reranking stage', () => {
    it('returns the top N reranked notes', async () => {
        spyOnRerankNotes([h.noteCandidates[3], h.noteCandidates[1], h.noteCandidates[0]]);

        const notes = await getNotes(rerankerConfig());

        expect(h.fetchCounts).toEqual([6]);
        expect(ids(notes)).toEqual(['n3', 'n1']);
    });

    it('links the notes rerank to the agent run', async () => {
        const rerank = spyOnRerankNotes([h.noteCandidates[0]]);
        const onStepCreated = vi.fn();

        await new AgentContextInjector().GetNotesForContext({
            agentId: 'agent-1',
            currentInput: INPUT,
            strategy: 'Relevant',
            maxNotes: 2,
            contextUser,
            rerankerConfig: rerankerConfig(),
            observability: { agentRunID: 'run-7', stepNumber: 3, OnStepCreated: onStepCreated },
        });

        expect(rerank.mock.calls[0][4]).toEqual({ agentRunID: 'run-7', parentStepID: undefined, stepNumber: 3, OnStepCreated: onStepCreated });
    });

    it('keeps the vector search results when no note reaches the rerank threshold', async () => {
        spyOnRerankNotes([]);

        const notes = await getNotes(rerankerConfig());

        expect(ids(notes)).toEqual(['n0', 'n1']);
    });

    it('keeps the vector search results when no note reaches the threshold, even with fallbackOnError false, since that is not a failure', async () => {
        spyOnRerankNotes([]);

        const notes = await getNotes(rerankerConfig({ fallbackOnError: false }));

        expect(ids(notes)).toEqual(['n0', 'n1']);
    });

    it('returns the one note that reached the threshold, without topping it up from the vector search', async () => {
        spyOnRerankNotes([h.noteCandidates[4]]);

        const notes = await getNotes(rerankerConfig());

        expect(ids(notes)).toEqual(['n4']);
    });

    it('falls back to the vector search results when the rerank runs out of time and fallbackOnError is true', async () => {
        spyOnRerankNotes(new Error('DecisionReranker: The decision calls did not finish within 15000 ms'));

        const notes = await getNotes(rerankerConfig({ fallbackOnError: true }));

        expect(ids(notes)).toEqual(['n0', 'n1']);
    });

    it('throws when the rerank runs out of time and fallbackOnError is false', async () => {
        spyOnRerankNotes(new Error('DecisionReranker: The decision calls did not finish within 15000 ms'));

        await expect(getNotes(rerankerConfig({ fallbackOnError: false }))).rejects.toThrow('did not finish within 15000 ms');
    });
});

// ---------------------------------------------------------------------------
// AgentMemoryContextBuilder
// ---------------------------------------------------------------------------
describe('AgentMemoryContextBuilder examples reranking', () => {
    function injectExamples(agent: MJAIAgentEntityExtended): Promise<{ examples: MJAIAgentExampleEntity[] }> {
        return new AgentMemoryContextBuilder().InjectContextMemory(INPUT, agent, undefined, undefined, contextUser, []);
    }

    it("leaves examples on vector search for an agent configured like Sage, with the reranker never called", async () => {
        const rerank = spyOnRerankExamples();
        const sageLike = JSON.stringify({ enabled: true, rerankerModelId: 'cohere-model', retrievalMultiplier: 3, minRelevanceThreshold: 0.5 });

        const result = await injectExamples(examplesAgent(sageLike));

        expect(rerank).not.toHaveBeenCalled();
        expect(h.fetchCounts).toEqual([2]);
        expect(ids(result.examples)).toEqual(['e0', 'e1']);
    });

    it("reranks examples for an agent whose RerankerConfiguration sets rerankExamples, with the notes' model", async () => {
        const rerank = spyOnRerankExamples([h.candidates[3], h.candidates[2]]);
        const optedIn = JSON.stringify({ enabled: true, rerankerModelId: 'decision-reranker-model', rerankExamples: true });

        const result = await injectExamples(examplesAgent(optedIn));

        expect(rerank).toHaveBeenCalledWith(
            h.candidates,
            INPUT,
            expect.objectContaining({ rerankerModelId: 'decision-reranker-model', rerankExamples: true }),
            contextUser,
            undefined
        );
        expect(ids(result.examples)).toEqual(['e3', 'e2']);
    });

    it('skips RerankerService when 0 or 1 semantic candidates match for notes and examples', async () => {
        const rerankNotesSpy = spyOnRerankNotes();
        const rerankExamplesSpy = spyOnRerankExamples();
        const cfg = rerankerConfig({ rerankExamples: true });

        h.noteCandidates = [];
        h.candidates = [];
        expect(await getNotes(cfg)).toEqual([]);
        expect(await getExamples(cfg)).toEqual([]);

        h.noteCandidates = [noteMatch('solo-note', 0.92)];
        h.candidates = [exampleMatch('solo-ex', 0.91)];
        expect(ids(await getNotes(cfg))).toEqual(['solo-note']);
        expect(ids(await getExamples(cfg))).toEqual(['solo-ex']);

        expect(rerankNotesSpy).not.toHaveBeenCalled();
        expect(rerankExamplesSpy).not.toHaveBeenCalled();
    });
});
