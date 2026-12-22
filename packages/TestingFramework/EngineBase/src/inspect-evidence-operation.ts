/**
 * @fileoverview Shared strongly-typed Remote Operation contract and client-callable
 * `BaseRemotableOperation` shell for `Testing.InspectEvidence`.
 *
 * The server implementation lives in `@memberjunction/testing-engine`
 * (`TestingInspectEvidenceServerOperation.ts`) and registers via
 * `@RegisterClass(BaseRemotableOperation, 'Testing.InspectEvidence')` — zero custom GraphQL
 * resolvers are required because `ExecuteRemoteOperationResolver` dispatches registered
 * operations generically.
 *
 * Keeping the contract and client shell in `@memberjunction/testing-engine-base` allows both
 * the server engine and Angular widgets (`@memberjunction/ng-testing`) to share one zero-`any`
 * typed surface with zero server dependencies in browser bundles.
 *
 * @module @memberjunction/testing-engine-base
 */

import { BaseRemotableOperation } from '@memberjunction/core';
import { IsValidUUID } from '@memberjunction/global';
import type { InspectableRunEntity, RunTape } from './run-tape.types';

/** Canonical Remote Operation key for inspecting a redacted, FLS-projected Run Tape. */
export const TESTING_INSPECT_EVIDENCE_OPERATION_KEY = 'Testing.InspectEvidence' as const;

/** Input payload for `Testing.InspectEvidence`. */
export interface TestingInspectEvidenceInput {
    /** Source run entity (`'MJ: AI Agent Runs'` or `'MJ: AI Prompt Runs'`). */
    SourceEntity: InspectableRunEntity;
    /** UUID primary key of the source execution record. */
    SourceRunId: string;
    /** Optional redaction profile identifier (defaults to `'mj-pii-strict-v2'`). */
    RedactionProfileId?: string;
    /** Whether to include individual step records (defaults to `true`). */
    IncludeSteps?: boolean;
    /** Optional maximum number of steps to return. */
    MaxSteps?: number;
}

/** Output payload for `Testing.InspectEvidence`. */
export interface TestingInspectEvidenceOutput {
    /** Deterministic, PII-redacted, FLS-projected Run Tape. */
    Tape: RunTape;
    /** Entity field names omitted or masked by MJ field-level security for the caller. */
    RedactedFieldNames: string[];
    /** `true` when MJ field-level security rules applied to the source entity or its steps. */
    EntityFlsApplied: boolean;
    /** `true` when the returned `Tape.Steps` slice was capped by `MaxSteps`. */
    Truncated: boolean;
    /** Total number of steps recorded on the source run before any `MaxSteps` truncation. */
    TotalStepCount: number;
}

/**
 * Client-callable base class for `Testing.InspectEvidence`.
 * Server subclass registers `@RegisterClass(BaseRemotableOperation, 'Testing.InspectEvidence')`.
 */
export class TestingInspectEvidenceOperation extends BaseRemotableOperation<
    TestingInspectEvidenceInput,
    TestingInspectEvidenceOutput
> {
    public readonly OperationKey = TESTING_INSPECT_EVIDENCE_OPERATION_KEY;
    public readonly RequiredScope = 'testing:read';
    public readonly ExposeAsAgentTool = true;
    public readonly ExposeAsMCPTool = true;
    public readonly ToolDescription =
        'Inspects a recorded MJ: AI Agent Run or MJ: AI Prompt Run as a deterministic, PII-redacted, field-level-security-projected Run Tape with SHA-256 digest provenance.';
    public readonly ToolInputSchema = {
        type: 'object',
        required: ['SourceEntity', 'SourceRunId'],
        properties: {
            SourceEntity: {
                type: 'string',
                enum: ['MJ: AI Agent Runs', 'MJ: AI Prompt Runs'],
                description: 'Entity name of the recorded execution run to inspect.',
            },
            SourceRunId: {
                type: 'string',
                description: 'UUID primary key of the recorded run.',
            },
            RedactionProfileId: {
                type: 'string',
                description: 'Optional redaction profile identifier (defaults to mj-pii-strict-v2).',
            },
            IncludeSteps: {
                type: 'boolean',
                description: 'Whether to load and include per-step trace entries (default true).',
            },
            MaxSteps: {
                type: 'number',
                description: 'Optional positive integer cap on returned steps.',
            },
        },
    };

    /** Evidence inspection is disallowed over anonymous/scoped Magic Link sessions. */
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    /**
     * Fail-closed resource scope declaration: returns `[SourceRunId]` only when
     * `SourceRunId` is a valid UUID; returns `[]` otherwise so the server resolver
     * rejects malformed/missing target IDs with `INVALID_INPUT`.
     */
    public override GetScopeResourceIds(input: TestingInspectEvidenceInput): string[] {
        const candidate = typeof input?.SourceRunId === 'string' ? input.SourceRunId.trim() : '';
        if (!candidate || !IsValidUUID(candidate)) {
            return [];
        }
        return [candidate];
    }
}
