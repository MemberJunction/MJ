/**
 * @fileoverview Server implementation of `Testing.ForkDecision` registered via
 * `@RegisterClass(BaseRemotableOperation, 'Testing.ForkDecision')`.
 *
 * Security invariants enforced on every call:
 * 1. Strictly non-mutating (`AuthorizedWriteEntities = []`).
 * 2. `DisallowMagicLinkScope` returns `true`.
 * 3. `GetScopeResourceIds` fails closed (`[]` for missing/malformed UUIDs).
 * 4. `Authorize` verifies caller identity, entity read permissions, valid `ForkedFromStep`,
 *    and at least one swap override.
 * 5. `InternalExecute` delegates to `DecisionForkRunner` which blocks all mutating action/tool
 *    steps and verifies zero side effects + clean PII redaction.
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
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    ExtractDecisionForkScopeResourceIds,
    TESTING_FORK_DECISION_OPERATION_KEY,
    TestingForkDecisionOperation,
    type InspectableRunEntity,
    type TestingForkDecisionInput,
    type TestingForkDecisionOutput,
} from '@memberjunction/testing-engine-base';
import { RescrubRunTape } from '../promotion/test-promotion-validator';
import { DecisionForkRunner, ReconstructAndVerifyForkedTape } from '../replay/decision-fork-runner';
import { ReplayInterpreter } from '../replay/replay-interpreter';
import { LoadAndBuildRunTape } from '../replay/run-tape-builder';

const INSPECTABLE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: AI Agent Runs',
    'MJ: AI Prompt Runs',
]);

function isInspectableEntity(value: unknown): value is InspectableRunEntity {
    return typeof value === 'string' && INSPECTABLE_ENTITIES.has(value);
}

/**
 * Server-side Remote Operation implementing restricted, non-mutating `Testing.ForkDecision`.
 */
@RegisterClass(BaseRemotableOperation, TESTING_FORK_DECISION_OPERATION_KEY)
export class TestingForkDecisionServerOperation extends TestingForkDecisionOperation {
    private readonly forkRunner = new DecisionForkRunner();

    /** Strictly forbid anonymous or scoped Magic Link sessions. */
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    /** Fail-closed resource scope declaration. */
    public override GetScopeResourceIds(input: TestingForkDecisionInput): string[] {
        return ExtractDecisionForkScopeResourceIds(input);
    }

    /** Explicit authorization gate enforcing identity, read permissions, and valid fork args. */
    protected override async Authorize(
        input: TestingForkDecisionInput,
        user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!user) {
            throw new RemoteOperationError('NO_USER', 'Authenticated user context is required.');
        }
        if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            throw new RemoteOperationError(
                'FORBIDDEN',
                `Magic Link sessions cannot invoke ${TESTING_FORK_DECISION_OPERATION_KEY}.`,
            );
        }
        const provider = context?.provider;
        if (!provider) {
            throw new RemoteOperationError('NO_PROVIDER', 'Metadata provider is required.');
        }
        if (typeof input?.ForkedFromStep !== 'number' || !Number.isInteger(input.ForkedFromStep) || input.ForkedFromStep < 1) {
            throw new RemoteOperationError('INVALID_INPUT', 'ForkedFromStep must be a positive integer.');
        }
        if (!input?.SwappedOverrides || typeof input.SwappedOverrides !== 'object') {
            throw new RemoteOperationError('INVALID_INPUT', 'SwappedOverrides object is required.');
        }

        if (input.Tape) {
            const tapeRunId = typeof input.Tape.SourceRunId === 'string' ? input.Tape.SourceRunId.trim() : '';
            if (!tapeRunId || !IsValidUUID(tapeRunId)) {
                throw new RemoteOperationError('INVALID_INPUT', 'Tape.SourceRunId must be a valid UUID.');
            }
            const requestRunId = typeof input.SourceRunId === 'string' ? input.SourceRunId.trim() : '';
            if (requestRunId && (!IsValidUUID(requestRunId) || !UUIDsEqual(requestRunId, tapeRunId))) {
                throw new RemoteOperationError('INVALID_INPUT', 'SourceRunId must match Tape.SourceRunId.');
            }
            if (input.SourceEntity && input.SourceEntity !== input.Tape.SourceEntity) {
                throw new RemoteOperationError('INVALID_INPUT', 'SourceEntity must match Tape.SourceEntity.');
            }
            if (isInspectableEntity(input.Tape.SourceEntity)) {
                const sourceInfo = provider.EntityByName(input.Tape.SourceEntity);
                if (!sourceInfo || !sourceInfo.GetUserPermisions(user).CanRead) {
                    throw new RemoteOperationError(
                        'FORBIDDEN',
                        `User lacks read permission on '${input.Tape.SourceEntity}'.`,
                    );
                }
                if (input.Tape.SourceEntity === 'MJ: AI Agent Runs') {
                    const stepInfo = provider.EntityByName('MJ: AI Agent Run Steps');
                    if (!stepInfo || !stepInfo.GetUserPermisions(user).CanRead) {
                        throw new RemoteOperationError(
                            'FORBIDDEN',
                            "User lacks read permission on 'MJ: AI Agent Run Steps'.",
                        );
                    }
                }
            }
            return true;
        }

        if (!isInspectableEntity(input.SourceEntity)) {
            throw new RemoteOperationError(
                'INVALID_INPUT',
                "SourceEntity must be 'MJ: AI Agent Runs' or 'MJ: AI Prompt Runs'.",
            );
        }
        const runId = typeof input.SourceRunId === 'string' ? input.SourceRunId.trim() : '';
        if (!runId || !IsValidUUID(runId)) {
            throw new RemoteOperationError('INVALID_INPUT', 'A valid SourceRunId UUID is required.');
        }
        const sourceInfo = provider.EntityByName(input.SourceEntity);
        if (!sourceInfo || !sourceInfo.GetUserPermisions(user).CanRead) {
            throw new RemoteOperationError(
                'FORBIDDEN',
                `User lacks read permission on '${input.SourceEntity}'.`,
            );
        }
        if (input.SourceEntity === 'MJ: AI Agent Runs') {
            const stepInfo = provider.EntityByName('MJ: AI Agent Run Steps');
            if (!stepInfo || !stepInfo.GetUserPermisions(user).CanRead) {
                throw new RemoteOperationError(
                    'FORBIDDEN',
                    "User lacks read permission on 'MJ: AI Agent Run Steps'.",
                );
            }
        }
        return true;
    }

    /** Executes the restricted non-mutating decision fork over a verified, redacted Run Tape. */
    protected override async InternalExecute(
        input: TestingForkDecisionInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<TestingForkDecisionOutput> {
        let baseTape = input.Tape;
        if (!baseTape) {
            if (!input.SourceEntity || !input.SourceRunId) {
                throw new RemoteOperationError('INVALID_INPUT', 'SourceEntity and SourceRunId or Tape are required.');
            }
            const loaded = await LoadAndBuildRunTape({
                SourceEntity: input.SourceEntity,
                SourceRunId: input.SourceRunId.trim(),
                Provider: provider,
                ContextUser: user,
                RedactionProfileId: input.RedactionProfileId,
                IncludeSteps: true,
            });
            if (!loaded) {
                throw new RemoteOperationError(
                    'NOT_FOUND',
                    `Execution record '${input.SourceEntity}/${input.SourceRunId}' was not found or is not accessible.`,
                );
            }
            baseTape = loaded.Tape;
        } else {
            const interpreter = new ReplayInterpreter();
            if (!interpreter.VerifyTapeDigest(baseTape)) {
                throw new RemoteOperationError(
                    'FORK_FAILED',
                    'Supplied Run Tape failed SHA-256 digest verification.',
                );
            }
            if (isInspectableEntity(baseTape.SourceEntity)) {
                const loaded = await LoadAndBuildRunTape({
                    SourceEntity: baseTape.SourceEntity,
                    SourceRunId: baseTape.SourceRunId.trim(),
                    Provider: provider,
                    ContextUser: user,
                    RedactionProfileId: input.RedactionProfileId,
                    IncludeSteps: true,
                });
                if (!loaded) {
                    throw new RemoteOperationError(
                        'NOT_FOUND',
                        `Execution record '${baseTape.SourceEntity}/${baseTape.SourceRunId}' was not found or is not accessible.`,
                    );
                }
                if (baseTape.Fidelity === 'DecisionFork') {
                    const verified = await ReconstructAndVerifyForkedTape(baseTape, loaded.Tape);
                    if (!verified.Verified || !verified.ServerForkedTape) {
                        throw new RemoteOperationError(
                            'FORK_FAILED',
                            verified.Reason ?? 'Forked tape content does not match the authoritative server-reconstructed decision fork.',
                        );
                    }
                    baseTape = verified.ServerForkedTape;
                } else if (baseTape.SourceDigestSha256 !== loaded.Tape.SourceDigestSha256) {
                    throw new RemoteOperationError(
                        'FORK_FAILED',
                        'Supplied live-run tape does not match the authoritative server-built run tape.',
                    );
                } else {
                    baseTape = loaded.Tape;
                }
            }
            // Re-scrub incoming tape before forking so client payloads never bypass redaction.
            const rescrubbed = RescrubRunTape(baseTape, input.RedactionProfileId);
            if (!rescrubbed.VerifiedClean) {
                throw new RemoteOperationError(
                    'REDACTION_FAILED',
                    'Supplied Run Tape failed PII redaction verification.',
                );
            }
            baseTape = rescrubbed.Tape;
        }

        const result = await this.forkRunner.Fork(
            baseTape,
            input.ForkedFromStep,
            input.SwappedOverrides,
            { ExpectedBaseDigestSha256: input.ExpectedBaseDigestSha256 },
        );
        if (!result.Success) {
            throw new RemoteOperationError(
                'FORK_FAILED',
                result.ErrorMessage ?? 'Decision fork failed safety or integrity verification.',
            );
        }
        return result;
    }
}

/** Tree-shaking guard ensuring server registration executes when imported by bootstrap manifests. */
export function LoadTestingForkDecisionOperation(): void {
    // Registration occurs via @RegisterClass decorator at module load time.
}
