/**
 * Regression test for #6399:
 * Opening a conversation hydrates `MJ: AI Agent Runs` via `LoadFromData` /
 * `TransformSimpleObjectToEntityObject` (`conversations.ts:4516,4638`), which loads
 * `MJ: AI Agent Run Steps` via `MJAIAgentRunEntityExtended.LoadRelatedData()`.
 * Previously, `MJAIAgentRunStepEntityExtended.LoadRelatedData()` automatically called
 * `GetEntityObject('MJ: AI Prompt Runs')` + `.Load(TargetLogID)` for every `Prompt` step,
 * pulling full `Messages` and `Result` blobs (hundreds of KB each) via `SingleMJAIPromptRun`
 * and blocking MJAPI's event loop for all users.
 *
 * Uses only the pre-existing public surface so this test compiles and FAILS on base
 * `740ebee3e0` (RED) before PASSING with the fix (GREEN).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
    logErrorEx: vi.fn(),
    runView: vi.fn(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/core', () => {
    class BaseEntityResult {
        Success = false;
        Type: 'create' | 'update' | 'delete' = 'create';
        Message = '';
        StartedAt = new Date();
        EndedAt = new Date();
    }
    class CompositeKey {
        public KeyValuePairs: Array<{ FieldName: string; Value: unknown }> = [];
        constructor(keyValuePairs: Array<{ FieldName: string; Value: unknown }> = []) {
            this.KeyValuePairs = keyValuePairs;
        }
        public static FromID(id: string): CompositeKey {
            return new CompositeKey([{ FieldName: 'ID', Value: id }]);
        }
    }
    return {
        BaseEntity: class {},
        BaseEntityResult,
        CompositeKey,
        LogError: vi.fn(),
        LogErrorEx: mocks.logErrorEx,
    };
});

interface MockFieldBag {
    [key: string]: unknown;
}

function createFakeBaseEntityClass() {
    return class FakeEntity {
        public ID = '';
        public StepType = '';
        public TargetLogID: string | null = null;
        public TokensUsed: number | null = null;
        public TotalCost: number | null = null;
        public Messages: string | null = null;
        public Result: string | null = null;
        public IsSaved = false;
        public ContextCurrentUser: { ID: string } | undefined = undefined;
        public ProviderToUse: unknown = undefined;
        public RunViewProviderToUse: { RunView: typeof mocks.runView } = { RunView: mocks.runView };
        public LoadedIDs: string[] = [];

        public GetAll(): MockFieldBag {
            return {
                ID: this.ID,
                StepType: this.StepType,
                TargetLogID: this.TargetLogID,
                TokensUsed: this.TokensUsed,
                TotalCost: this.TotalCost,
                Messages: this.Messages,
                Result: this.Result,
            };
        }

        public async LoadFromData(data: MockFieldBag, _replaceOldValues?: boolean): Promise<boolean> {
            Object.assign(this, data);
            this.IsSaved = Boolean(this.ID);
            return true;
        }

        public async InnerLoad(_compositeKey: unknown, _relationships?: string[]): Promise<boolean> {
            this.IsSaved = true;
            return true;
        }

        public async Load(id: string): Promise<boolean> {
            this.ID = id;
            this.LoadedIDs.push(id);
            this.IsSaved = true;
            return true;
        }
    };
}

vi.mock('@memberjunction/core-entities', () => {
    const FakeBase = createFakeBaseEntityClass();
    return {
        MJAIAgentRunEntity: class MJAIAgentRunEntity extends FakeBase {},
        MJAIAgentRunStepEntity: class MJAIAgentRunStepEntity extends FakeBase {},
        MJAIPromptRunEntity: class MJAIPromptRunEntity extends FakeBase {},
        MJActionExecutionLogEntity: class MJActionExecutionLogEntity extends FakeBase {},
        ConversationEngine: { LiveRowsFilter: () => '', BuildBranchPathFilter: () => '' },
        UserOwnsConversation: vi.fn(),
    };
});

import { CompositeKey } from '@memberjunction/core';
import { MJAIAgentRunEntityExtended } from '../MJAIAgentRunEntityExtended';
import { MJAIAgentRunStepEntityExtended } from '../MJAIAgentRunStepEntityExtended';

interface EntityCallRecord {
    entityName: string;
    contextUser: unknown;
    loadedIds: string[];
    loadSpy: ReturnType<typeof vi.fn>;
    loadFromDataSpy: ReturnType<typeof vi.fn>;
}

interface MockStepLike {
    ID: string;
    StepType: string;
    TargetLogID: string | null;
    ProviderToUse: unknown;
    RunViewProviderToUse: { RunView: typeof mocks.runView };
    ContextCurrentUser: { ID: string } | undefined;
}

function createTrackingProvider() {
    const entityCalls: EntityCallRecord[] = [];
    const promptRunCalls = () => entityCalls.filter((c) => c.entityName === 'MJ: AI Prompt Runs');
    const actionLogCalls = () => entityCalls.filter((c) => c.entityName === 'MJ: Action Execution Logs');

    const provider = {
        GetEntityObject: vi.fn(async (entityName: string, contextUser?: unknown) => {
            const loadedIds: string[] = [];
            const record: EntityCallRecord = {
                entityName,
                contextUser,
                loadedIds,
                loadSpy: vi.fn(async (id: string) => {
                    loadedIds.push(id);
                    return true;
                }),
                loadFromDataSpy: vi.fn(async () => true),
            };
            entityCalls.push(record);

            if (entityName === 'MJ: AI Agent Run Steps') {
                const step = new MJAIAgentRunStepEntityExtended();
                const s = step as unknown as MockStepLike;
                s.ProviderToUse = provider;
                s.RunViewProviderToUse = { RunView: mocks.runView };
                s.ContextCurrentUser = contextUser as { ID: string } | undefined;
                return step;
            }

            const related: Record<string, unknown> = {
                ID: '',
                TokensUsed: null,
                TotalCost: null,
                Messages: null,
                Result: null,
                Load: vi.fn(async (id: string) => {
                    related['ID'] = id;
                    return record.loadSpy(id);
                }),
                LoadFromData: vi.fn(async (data: Record<string, unknown>) => {
                    Object.assign(related, data);
                    return record.loadFromDataSpy(data);
                }),
            };
            return related;
        }),
        RunView: mocks.runView,
    };

    return { provider, entityCalls, promptRunCalls, actionLogCalls };
}

function createAgentRun(provider: ReturnType<typeof createTrackingProvider>['provider'], user: { ID: string }) {
    const run = new MJAIAgentRunEntityExtended();
    const r = run as unknown as MockStepLike;
    r.ProviderToUse = provider;
    r.RunViewProviderToUse = { RunView: mocks.runView };
    r.ContextCurrentUser = user;
    return run;
}

describe('MJAIAgentRunStepEntityExtended — lazy PromptRun hydration (#6399)', () => {
    const contextUser = { ID: 'user-123' };

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('hydrates agent run steps via conversation LoadFromData path without loading full MJ: AI Prompt Runs blobs', async () => {
        const { provider, promptRunCalls } = createTrackingProvider();

        const rawStepRows = [
            {
                ID: 'step-prompt-1',
                AgentRunID: 'run-1',
                StepNumber: 1,
                StepType: 'Prompt',
                TargetLogID: 'prompt-run-1',
            },
            {
                ID: 'step-prompt-2',
                AgentRunID: 'run-1',
                StepNumber: 2,
                StepType: 'Prompt',
                TargetLogID: 'prompt-run-2',
            },
        ];

        // Simulate RunView returning entity_object steps (which calls LoadFromData on each step).
        mocks.runView.mockImplementationOnce(async (params: { EntityName: string; ResultType: string }) => {
            expect(params.EntityName).toBe('MJ: AI Agent Run Steps');
            expect(params.ResultType).toBe('entity_object');
            const hydratedSteps: MJAIAgentRunStepEntityExtended[] = [];
            for (const row of rawStepRows) {
                const step = await provider.GetEntityObject('MJ: AI Agent Run Steps', contextUser) as MJAIAgentRunStepEntityExtended;
                await step.LoadFromData(row);
                hydratedSteps.push(step);
            }
            return { Success: true, Results: hydratedSteps };
        });

        // Mirrors ConversationEngine.buildDetailCacheFromRawData (conversations.ts:4516)
        // and buildWindowPeripherals / TransformSimpleObjectToEntityObject (conversations.ts:4638).
        const agentRun = createAgentRun(provider, contextUser);
        const ok = await agentRun.LoadFromData({
            ID: 'run-1',
            AgentID: 'agent-1',
            Status: 'Completed',
            ConversationDetailID: 'detail-1',
        });

        expect(ok).toBe(true);
        // Existing consumer message-item.component.ts reads AgentRun.Steps.length.
        expect(agentRun.Steps).toHaveLength(2);
        // Must NOT trigger GetEntityObject('MJ: AI Prompt Runs') or .Load(TargetLogID) for any Prompt step.
        expect(promptRunCalls()).toHaveLength(0);
        // Must NOT expose a partially loaded prompt run as a saveable entity.
        for (const step of agentRun.Steps) {
            expect(step.PromptRun).toBeUndefined();
        }
    });

    it('does not auto-load MJ: AI Prompt Runs during direct step LoadFromData without __promptRun', async () => {
        const { provider, promptRunCalls } = createTrackingProvider();
        const step = await provider.GetEntityObject('MJ: AI Agent Run Steps', contextUser) as MJAIAgentRunStepEntityExtended;

        const ok = await step.LoadFromData({
            ID: 'step-prompt-direct',
            StepType: 'Prompt',
            TargetLogID: 'prompt-run-direct',
        });

        expect(ok).toBe(true);
        expect(promptRunCalls()).toHaveLength(0);
        expect(step.PromptRun).toBeUndefined();
    });

    it('does not auto-load MJ: AI Prompt Runs during step InnerLoad', async () => {
        const { provider, promptRunCalls } = createTrackingProvider();
        const step = await provider.GetEntityObject('MJ: AI Agent Run Steps', contextUser) as MJAIAgentRunStepEntityExtended;
        const s = step as unknown as MockStepLike;
        s.ID = 'step-prompt-inner';
        s.StepType = 'Prompt';
        s.TargetLogID = 'prompt-run-inner';

        const ok = await step.InnerLoad(CompositeKey.FromID('step-prompt-inner'));

        expect(ok).toBe(true);
        expect(promptRunCalls()).toHaveLength(0);
        expect(step.PromptRun).toBeUndefined();
    });

    it('still hydrates PromptRun when __promptRun payload is explicitly provided (live streaming path)', async () => {
        const { provider, promptRunCalls } = createTrackingProvider();
        const step = await provider.GetEntityObject('MJ: AI Agent Run Steps', contextUser) as MJAIAgentRunStepEntityExtended;

        const streamedPromptRun = {
            ID: 'prompt-run-streamed',
            TokensUsed: 420,
            TotalCost: 0.0123,
            Messages: '[]',
            Result: '{"ok":true}',
        };

        const ok = await step.LoadFromData({
            ID: 'step-prompt-streamed',
            StepType: 'Prompt',
            TargetLogID: 'prompt-run-streamed',
            __promptRun: streamedPromptRun,
        });

        expect(ok).toBe(true);
        expect(promptRunCalls()).toHaveLength(1);
        expect(promptRunCalls()[0].loadSpy).not.toHaveBeenCalled();
        expect(promptRunCalls()[0].loadFromDataSpy).toHaveBeenCalledWith(streamedPromptRun);
        expect(step.PromptRun?.TokensUsed).toBe(420);
        expect(step.PromptRun?.TotalCost).toBe(0.0123);
    });

    it('still auto-loads MJ: Action Execution Logs for Actions steps without __actionExecutionLog', async () => {
        const { provider, actionLogCalls, promptRunCalls } = createTrackingProvider();
        const step = await provider.GetEntityObject('MJ: AI Agent Run Steps', contextUser) as MJAIAgentRunStepEntityExtended;

        const ok = await step.LoadFromData({
            ID: 'step-action-1',
            StepType: 'Actions',
            TargetLogID: 'action-log-1',
        });

        expect(ok).toBe(true);
        expect(promptRunCalls()).toHaveLength(0);
        expect(actionLogCalls()).toHaveLength(1);
        expect(actionLogCalls()[0].loadedIds).toEqual(['action-log-1']);
    });
});
