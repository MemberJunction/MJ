/**
 * Round-trip coverage for Decision steps in AgentSpecSync.
 *
 * Verifies that a Decision step's PromptID (whether custom or omitted) and Configuration
 * (whether supplied as JSON string or parsed object) survive save and load round trips.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { capturedStepEntities, mockGetEntityObject, mockRunView, mockRunViews } = vi.hoisted(() => {
    const capturedStepEntities: Record<string, unknown>[] = [];

    const makeEntity = (entityName: string) => {
        const entity: Record<string, unknown> = {
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
            Delete: vi.fn().mockResolvedValue(true),
            NewRecord: vi.fn(),
            Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
            ID: 'saved-id-1',
            Name: 'Test Agent',
            TypeID: '4F6A189B-C068-4736-9F23-3FF540B40FDD',
            Status: 'Active',
            StartingPayloadValidationMode: 'Fail',
        };

        if (entityName === 'MJ: AI Agent Steps') {
            capturedStepEntities.push(entity);
        }

        return entity;
    };

    const empty = { Success: true, Results: [], RowCount: 0 };
    return {
        capturedStepEntities,
        mockGetEntityObject: vi.fn((name: string) => Promise.resolve(makeEntity(name))),
        mockRunView: vi.fn(() => Promise.resolve(empty)),
        mockRunViews: vi.fn(() => Promise.resolve([empty, empty, empty, empty, empty])),
    };
});

vi.mock('@memberjunction/core', async (original) => {
    const { RunInEntityTransaction } = await original<typeof import('@memberjunction/core')>();
    const rvInstance = { RunView: mockRunView, RunViews: mockRunViews };
    return {
        RunInEntityTransaction,
        Metadata: Object.assign(
            vi.fn().mockImplementation(() => ({ GetEntityObject: mockGetEntityObject })),
            { Provider: { GetEntityObject: mockGetEntityObject } }
        ),
        RunView: Object.assign(
            vi.fn().mockImplementation(() => rvInstance),
            { FromMetadataProvider: vi.fn(() => rvInstance) }
        ),
        UserInfo: vi.fn(),
        LogError: vi.fn(),
    };
});

vi.mock('@memberjunction/core-entities', () => ({
    MJAIAgentEntity: vi.fn(),
    MJAIAgentActionEntity: vi.fn(),
    MJAIAgentRelationshipEntity: vi.fn(),
    MJAIAgentStepEntity: vi.fn(),
    MJAIAgentStepPathEntity: vi.fn(),
}));

vi.mock('@memberjunction/ai-core-plus', () => ({
    AgentSpec: vi.fn(),
    AgentActionSpec: vi.fn(),
    SubAgentSpec: vi.fn(),
    DefaultInvocationModeForAgentType: () => 'Any',
}));

import { UserInfo } from '@memberjunction/core';
import { AgentSpecSync } from '../agent-spec-sync';

describe('AgentSpecSync Decision step round-trip', () => {
    // UserInfo is mocked above, so this is the mock's instance.
    const mockUser = new UserInfo();

    beforeEach(() => {
        vi.clearAllMocks();
        capturedStepEntities.length = 0;
    });

    it('persists a Decision step with custom PromptID and object Configuration', async () => {
        const decisionConfig = {
            key: 'triage',
            questions: {
                category: {
                    instructions: 'What category?',
                    kind: 'Choice',
                    options: [
                        { value: 'billing', description: 'Billing' },
                        { value: 'tech', description: 'Technical' },
                    ],
                },
            },
        };

        const sync = new AgentSpecSync(
            {
                ID: 'agent-1',
                Name: 'Decision Flow Agent',
                TypeID: '4F6A189B-C068-4736-9F23-3FF540B40FDD',
                Steps: [
                    {
                        ID: 'step-1',
                        Name: 'Triage Issue',
                        StepType: 'Decision',
                        StartingStep: true,
                        PromptID: 'custom-prompt-uuid-999',
                        Configuration: decisionConfig,
                    },
                ],
            },
            mockUser
        );

        const result = await sync.SaveToDatabase();
        expect(result.success).toBe(true);

        const savedStep = capturedStepEntities.find(s => s.Name === 'Triage Issue');
        expect(savedStep).toBeDefined();
        expect(savedStep?.StepType).toBe('Decision');
        expect(savedStep?.PromptID).toBe('custom-prompt-uuid-999');
        expect(savedStep?.Configuration).toBe(JSON.stringify(decisionConfig));
    });

    it('persists a Decision step with null PromptID when none is provided', async () => {
        const sync = new AgentSpecSync(
            {
                ID: 'agent-2',
                Name: 'Decision Agent Without Prompt',
                TypeID: '4F6A189B-C068-4736-9F23-3FF540B40FDD',
                Steps: [
                    {
                        ID: 'step-2',
                        Name: 'Default Decision Step',
                        StepType: 'Decision',
                        StartingStep: true,
                        Configuration: JSON.stringify({ key: 'route', questions: {} }),
                    },
                ],
            },
            mockUser
        );

        const result = await sync.SaveToDatabase();
        expect(result.success).toBe(true);

        const savedStep = capturedStepEntities.find(s => s.Name === 'Default Decision Step');
        expect(savedStep).toBeDefined();
        expect(savedStep?.PromptID).toBeNull();
        expect(savedStep?.Configuration).toBe(JSON.stringify({ key: 'route', questions: {} }));
    });

    it('loads a Decision step from database preserving PromptID and Configuration', async () => {
        const decisionConfigJson = JSON.stringify({
            key: 'triage',
            questions: {
                priority: {
                    text: 'What priority?',
                    kind: 'Rating',
                    minRating: 1,
                    maxRating: 5,
                },
            },
        });

        const mockAgentEntity = {
            Load: vi.fn().mockResolvedValue(true),
            ID: 'aaaaaaaa-0000-0000-0000-000000000003',
            Name: 'Loaded Decision Agent',
            TypeID: '4F6A189B-C068-4736-9F23-3FF540B40FDD',
            Status: 'Active',
            StartingPayloadValidationMode: 'Fail',
        };

        const mockStepEntity = {
            ID: 'step-3',
            AgentID: 'aaaaaaaa-0000-0000-0000-000000000003',
            Name: 'Rate Priority',
            StepType: 'Decision',
            StartingStep: true,
            PromptID: 'decision-prompt-777',
            Configuration: decisionConfigJson,
            Status: 'Active',
        };

        mockGetEntityObject.mockImplementation((name: string) => {
            if (name === 'MJ: AI Agents') {
                return Promise.resolve(mockAgentEntity);
            }
            return Promise.resolve({
                Load: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
                Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
            });
        });

        // Set up RunViews return: [actions, childAgents, relatedAgents, prompts, steps]
        const empty = { Success: true, Results: [], RowCount: 0 };
        const stepsResult = { Success: true, Results: [mockStepEntity], RowCount: 1 };
        mockRunViews.mockResolvedValueOnce([empty, empty, empty, empty, stepsResult]);
        // mockRunView for paths
        mockRunView.mockResolvedValueOnce(empty);

        const loadedSync = await AgentSpecSync.LoadFromDatabase('aaaaaaaa-0000-0000-0000-000000000003', mockUser);

        expect(loadedSync.Spec.Steps).toBeDefined();
        expect(loadedSync.Spec.Steps).toHaveLength(1);

        const loadedStep = loadedSync.Spec.Steps![0];
        expect(loadedStep.Name).toBe('Rate Priority');
        expect(loadedStep.StepType).toBe('Decision');
        expect(loadedStep.PromptID).toBe('decision-prompt-777');
        expect(loadedStep.Configuration).toBe(decisionConfigJson);
    });

    it('loads step geometry (PositionX, PositionY, Width, Height), resilience (TimeoutSeconds, RetryCount, OnErrorBehavior), and path PathPoints from database', async () => {
        const mockAgentEntity = {
            Load: vi.fn().mockResolvedValue(true),
            ID: 'aaaaaaaa-0000-0000-0000-000000000004',
            Name: 'Geometry & Resilience Agent',
            TypeID: '4F6A189B-C068-4736-9F23-3FF540B40FDD',
            Status: 'Active',
            StartingPayloadValidationMode: 'Fail',
        };

        const mockStepA = {
            ID: 'step-a',
            AgentID: 'aaaaaaaa-0000-0000-0000-000000000004',
            Name: 'Step A at Origin',
            StepType: 'Action',
            StartingStep: true,
            ActionID: 'action-a',
            Status: 'Active',
            TimeoutSeconds: 120,
            RetryCount: 0,
            OnErrorBehavior: 'retry',
            PositionX: 0,
            PositionY: 0,
            Width: 240,
            Height: 88,
        };

        const mockStepB = {
            ID: 'step-b',
            AgentID: 'aaaaaaaa-0000-0000-0000-000000000004',
            Name: 'Step B Positioned',
            StepType: 'Prompt',
            StartingStep: false,
            PromptID: 'prompt-b',
            Status: 'Active',
            TimeoutSeconds: null,
            RetryCount: 3,
            OnErrorBehavior: 'continue',
            PositionX: 420,
            PositionY: 160,
            Width: null,
            Height: null,
        };

        const mockPathAB = {
            ID: 'path-ab',
            OriginStepID: 'step-a',
            DestinationStepID: 'step-b',
            Condition: 'payload.ready === true',
            Description: 'Ready route',
            Priority: 10,
            ActionOutputMapping: null,
            PathPoints: JSON.stringify([{ x: 240, y: 44 }, { x: 420, y: 160 }]),
        };

        mockGetEntityObject.mockImplementation((name: string) => {
            if (name === 'MJ: AI Agents') {
                return Promise.resolve(mockAgentEntity);
            }
            return Promise.resolve({
                Load: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
                Validate: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
            });
        });

        const empty = { Success: true, Results: [], RowCount: 0 };
        const stepsResult = { Success: true, Results: [mockStepA, mockStepB], RowCount: 2 };
        const pathsResult = { Success: true, Results: [mockPathAB], RowCount: 1 };
        mockRunViews.mockResolvedValueOnce([empty, empty, empty, empty, stepsResult]);
        mockRunView.mockResolvedValueOnce(pathsResult);

        const loadedSync = await AgentSpecSync.LoadFromDatabase('aaaaaaaa-0000-0000-0000-000000000004', mockUser);

        expect(loadedSync.Spec.Steps).toHaveLength(2);
        const [stepA, stepB] = loadedSync.Spec.Steps!;

        // Step A: numeric 0 values must be preserved (not coerced to undefined)
        expect(stepA.TimeoutSeconds).toBe(120);
        expect(stepA.RetryCount).toBe(0);
        expect(stepA.OnErrorBehavior).toBe('retry');
        expect(stepA.PositionX).toBe(0);
        expect(stepA.PositionY).toBe(0);
        expect(stepA.Width).toBe(240);
        expect(stepA.Height).toBe(88);

        // Step B: non-zero values preserved, nulls mapped to undefined
        expect(stepB.TimeoutSeconds).toBeUndefined();
        expect(stepB.RetryCount).toBe(3);
        expect(stepB.OnErrorBehavior).toBe('continue');
        expect(stepB.PositionX).toBe(420);
        expect(stepB.PositionY).toBe(160);
        expect(stepB.Width).toBeUndefined();
        expect(stepB.Height).toBeUndefined();

        expect(loadedSync.Spec.Paths).toHaveLength(1);
        const [pathAB] = loadedSync.Spec.Paths!;
        expect(pathAB.ID).toBe('path-ab');
        expect(pathAB.OriginStepID).toBe('step-a');
        expect(pathAB.DestinationStepID).toBe('step-b');
        expect(pathAB.PathPoints).toBe(JSON.stringify([{ x: 240, y: 44 }, { x: 420, y: 160 }]));
    });
});
