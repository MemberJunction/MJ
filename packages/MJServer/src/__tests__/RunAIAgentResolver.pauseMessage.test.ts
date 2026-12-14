/**
 * @fileoverview Verifies that `RunAIAgentResolver.sanitizeAgentResult` replaces raw
 * runaway-governance telemetry (`Progress Stalled (score=...)`) with a friendly plain-English
 * message on the client-facing serialized `agentRun`, while leaving the underlying server entity's
 * diagnostic `Message` intact for DB persistence, checkpoints, and server logs.
 */
import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';
import type { ExecuteAgentResult } from '@memberjunction/ai-core-plus';

vi.mock('type-graphql', () => {
    const decoratorFactory = (..._args: unknown[]) => (..._decorated: unknown[]) => undefined;
    const exportNames = [
        'Resolver', 'Query', 'Mutation', 'Subscription', 'Arg', 'Args', 'ArgsType', 'Ctx', 'Root',
        'Info', 'Field', 'FieldResolver', 'ObjectType', 'InputType', 'InterfaceType', 'Authorized',
        'UseMiddleware', 'Extensions', 'Directive', 'ID', 'Int', 'Float', 'GraphQLISODateTime',
        'GraphQLTimestamp', 'registerEnumType', 'createMethodDecorator', 'createParamDecorator',
        'buildSchema', 'buildSchemaSync', 'PubSub',
    ];
    return Object.fromEntries(exportNames.map((name) => [name, decoratorFactory]));
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { Instance: { Config: async () => undefined } },
    GetAttachmentService: () => ({}),
}));

vi.mock('../generic/EntityFieldProjection.js', () => ({
    ProjectEntityObjectForCaller: (entity: { GetAll: () => Record<string, unknown> }) => ({ ...entity.GetAll() }),
}));

import { RunAIAgentResolver } from '../resolvers/RunAIAgentResolver.js';

interface SanitizerSeam {
    sanitizeAgentResult: (result: ExecuteAgentResult) => { agentRun?: { Message?: string; Status?: string } };
}

describe('RunAIAgentResolver.sanitizeAgentResult — paused run chat UX', () => {
    it('replaces raw ProgressStalled telemetry with a friendly message on the client payload without mutating the run entity', () => {
        const resolver = new RunAIAgentResolver();
        const rawTelemetry = 'Progress Stalled (score=0.159, records=0, tasksClosed=0, distinctRatio=0.50, repeatSim=0.16, tokensPerUnit=119716)';
        const runEntity = {
            ID: 'run-paused-1',
            Status: 'Paused',
            Message: rawTelemetry,
            ErrorMessage: null,
            FinalStep: null,
            CancellationReason: null,
            GetAll() {
                return {
                    ID: this.ID,
                    Status: this.Status,
                    Message: this.Message,
                    ErrorMessage: this.ErrorMessage,
                };
            },
        };

        const result = {
            success: false,
            paused: true,
            pausedReason: 'ProgressStalled',
            agentRun: runEntity,
        } as unknown as ExecuteAgentResult;

        const sanitized = (resolver as unknown as SanitizerSeam).sanitizeAgentResult(result);

        expect(sanitized.agentRun?.Status).toBe('Paused');
        expect(sanitized.agentRun?.Message).toBeDefined();
        expect(sanitized.agentRun?.Message).not.toContain('score=');
        expect(sanitized.agentRun?.Message).not.toContain('tokensPerUnit=');
        expect(sanitized.agentRun?.Message).not.toContain('Progress Stalled');
        expect(sanitized.agentRun?.Message?.toLowerCase()).toContain('paused');
        // Underlying entity retains full diagnostic telemetry
        expect(runEntity.Message).toBe(rawTelemetry);
    });
});
