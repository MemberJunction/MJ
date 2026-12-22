/**
 * @fileoverview Server implementation of `Testing.InspectEvidence` registered via
 * `@RegisterClass(BaseRemotableOperation, 'Testing.InspectEvidence')`.
 *
 * No custom GraphQL resolver is needed: `ExecuteRemoteOperationResolver` discovers and
 * dispatches registered `BaseRemotableOperation` subclasses dynamically.
 *
 * @module @memberjunction/testing-engine
 */

import {
    BaseRemotableOperation,
    type IMetadataProvider,
    RemoteOperationError,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import { IsValidUUID, RegisterClass } from '@memberjunction/global';
import {
    TESTING_INSPECT_EVIDENCE_OPERATION_KEY,
    TestingInspectEvidenceOperation,
    type InspectableRunEntity,
    type TestingInspectEvidenceInput,
    type TestingInspectEvidenceOutput,
} from '@memberjunction/testing-engine-base';
import { LoadAndBuildRunTape } from '../replay/run-tape-builder';

const INSPECTABLE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: AI Agent Runs',
    'MJ: AI Prompt Runs',
]);

function isInspectableEntity(value: unknown): value is InspectableRunEntity {
    return typeof value === 'string' && INSPECTABLE_ENTITIES.has(value);
}

/**
 * Server-side Remote Operation implementing `Testing.InspectEvidence`.
 *
 * Security invariants enforced on every call:
 * 1. `DisallowMagicLinkScope` returns `true` (rejects anonymous/scoped Magic Link sessions).
 * 2. `GetScopeResourceIds` fails closed (returns `[]` unless `SourceRunId` is a valid UUID).
 * 3. `Authorize` explicitly verifies caller identity, entity Read permission on the source
 *    entity (and `MJ: AI Agent Run Steps` when inspecting an agent run's steps), and input shape.
 * 4. `InternalExecute` loads via caller's `provider` + `user`, projects every row through MJ
 *    field-level security (`ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser`),
 *    scrubs PII deterministically, and refuses to return unverified output (`VerifiedClean !== true`).
 */
@RegisterClass(BaseRemotableOperation, TESTING_INSPECT_EVIDENCE_OPERATION_KEY)
export class TestingInspectEvidenceServerOperation extends TestingInspectEvidenceOperation {
    /** Strictly forbid anonymous or scoped Magic Link sessions. */
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    /**
     * Fail-closed resource scope declaration: returns `[SourceRunId]` only for a valid UUID;
     * otherwise returns `[]` so the server resolver rejects the call without a synthetic fallback.
     */
    public override GetScopeResourceIds(input: TestingInspectEvidenceInput): string[] {
        const candidate = typeof input?.SourceRunId === 'string' ? input.SourceRunId.trim() : '';
        if (!candidate || !IsValidUUID(candidate)) {
            return [];
        }
        return [candidate];
    }

    /**
     * Explicit authorization gate enforcing user identity, entity read permissions,
     * and strict input validation before any database read runs.
     */
    protected override async Authorize(
        input: TestingInspectEvidenceInput,
        user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!user) {
            throw new RemoteOperationError('NO_USER', 'Authenticated user context is required.');
        }
        if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            throw new RemoteOperationError(
                'FORBIDDEN',
                'Magic Link sessions cannot invoke Testing.InspectEvidence.',
            );
        }
        const provider = context?.provider;
        if (!provider) {
            throw new RemoteOperationError('NO_PROVIDER', 'Metadata provider is required.');
        }
        if (!isInspectableEntity(input?.SourceEntity)) {
            throw new RemoteOperationError(
                'INVALID_INPUT',
                "SourceEntity must be 'MJ: AI Agent Runs' or 'MJ: AI Prompt Runs'.",
            );
        }
        const runId = typeof input?.SourceRunId === 'string' ? input.SourceRunId.trim() : '';
        if (!runId || !IsValidUUID(runId)) {
            throw new RemoteOperationError('INVALID_INPUT', 'A valid SourceRunId UUID is required.');
        }
        if (input.MaxSteps !== undefined) {
            if (typeof input.MaxSteps !== 'number' || !Number.isInteger(input.MaxSteps) || input.MaxSteps < 1) {
                throw new RemoteOperationError('INVALID_INPUT', 'MaxSteps must be a positive integer.');
            }
        }

        const sourceEntityInfo = provider.EntityByName(input.SourceEntity);
        if (!sourceEntityInfo || !sourceEntityInfo.GetUserPermisions(user).CanRead) {
            throw new RemoteOperationError(
                'FORBIDDEN',
                `User lacks read permission on '${input.SourceEntity}'.`,
            );
        }

        if (input.SourceEntity === 'MJ: AI Agent Runs' && input.IncludeSteps !== false) {
            const stepEntityInfo = provider.EntityByName('MJ: AI Agent Run Steps');
            if (!stepEntityInfo || !stepEntityInfo.GetUserPermisions(user).CanRead) {
                throw new RemoteOperationError(
                    'FORBIDDEN',
                    "User lacks read permission on 'MJ: AI Agent Run Steps'.",
                );
            }
        }
        return true;
    }

    /**
     * Loads the requested run under the caller's provider and user context, enforces MJ FLS
     * projection, applies deterministic PII scrubbing, and verifies cleanliness before returning.
     */
    protected override async InternalExecute(
        input: TestingInspectEvidenceInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<TestingInspectEvidenceOutput> {
        const loaded = await LoadAndBuildRunTape({
            SourceEntity: input.SourceEntity,
            SourceRunId: input.SourceRunId.trim(),
            Provider: provider,
            ContextUser: user,
            RedactionProfileId: input.RedactionProfileId,
            IncludeSteps: input.IncludeSteps,
            MaxSteps: input.MaxSteps,
        });
        if (!loaded) {
            throw new RemoteOperationError(
                'NOT_FOUND',
                `Execution record '${input.SourceEntity}/${input.SourceRunId}' was not found or is not accessible.`,
            );
        }
        if (!loaded.Tape.Redaction.VerifiedClean) {
            throw new RemoteOperationError(
                'REDACTION_FAILED',
                'Run tape failed post-scrub PII verification and cannot be returned.',
            );
        }
        return {
            Tape: loaded.Tape,
            RedactedFieldNames: loaded.RedactedFieldNames,
            EntityFlsApplied: loaded.EntityFlsApplied,
            Truncated: loaded.Truncated,
            TotalStepCount: loaded.TotalStepCount,
        };
    }
}

/** Tree-shaking guard ensuring server registration executes when imported by bootstrap manifests. */
export function LoadTestingInspectEvidenceOperation(): void {
    // Registration occurs via @RegisterClass decorator at module load time.
}
