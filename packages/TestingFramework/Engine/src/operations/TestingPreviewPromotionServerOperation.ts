/**
 * @fileoverview Server implementation of `Testing.PreviewPromotion` registered via
 * `@RegisterClass(BaseRemotableOperation, 'Testing.PreviewPromotion')`.
 *
 * Strictly write-free (`AuthorizedWriteEntities = []`), disallows Magic Link sessions,
 * fails closed on `Authorize()` and `GetScopeResourceIds()`, and enforces caller FLS/RLS
 * plus deterministic PII scrubbing.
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
    ExtractPromotionScopeResourceIds,
    TESTING_PREVIEW_PROMOTION_OPERATION_KEY,
    TestingPreviewPromotionOperation,
    type InspectableRunEntity,
    type TestingPreviewPromotionInput,
    type TestingPreviewPromotionOutput,
} from '@memberjunction/testing-engine-base';
import { TestPromotionService } from '../promotion/test-promotion-service';

const INSPECTABLE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: AI Agent Runs',
    'MJ: AI Prompt Runs',
]);

function isInspectableEntity(value: unknown): value is InspectableRunEntity {
    return typeof value === 'string' && INSPECTABLE_ENTITIES.has(value);
}

/** Shared authorization helper validating source/target entity read permissions for promotion previews. */
export function AuthorizePromotionPreview(
    input: TestingPreviewPromotionInput,
    user: UserInfo,
    context: RemoteOpServerContext | undefined,
    operationName: string,
): IMetadataProvider {
    if (!user) {
        throw new RemoteOperationError('NO_USER', 'Authenticated user context is required.');
    }
    if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
        throw new RemoteOperationError(
            'FORBIDDEN',
            `Magic Link sessions cannot invoke ${operationName}.`,
        );
    }
    const provider = context?.provider;
    if (!provider) {
        throw new RemoteOperationError('NO_PROVIDER', 'Metadata provider is required.');
    }
    if (input?.Tape) {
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
            const sourceEntityInfo = provider.EntityByName(input.Tape.SourceEntity);
            if (!sourceEntityInfo || !sourceEntityInfo.GetUserPermisions(user).CanRead) {
                throw new RemoteOperationError(
                    'FORBIDDEN',
                    `User lacks read permission on '${input.Tape.SourceEntity}'.`,
                );
            }
            if (input.Tape.SourceEntity === 'MJ: AI Agent Runs') {
                const stepEntityInfo = provider.EntityByName('MJ: AI Agent Run Steps');
                if (!stepEntityInfo || !stepEntityInfo.GetUserPermisions(user).CanRead) {
                    throw new RemoteOperationError(
                        'FORBIDDEN',
                        "User lacks read permission on 'MJ: AI Agent Run Steps'.",
                    );
                }
            }
        }
    } else {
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
        const sourceEntityInfo = provider.EntityByName(input.SourceEntity);
        if (!sourceEntityInfo || !sourceEntityInfo.GetUserPermisions(user).CanRead) {
            throw new RemoteOperationError(
                'FORBIDDEN',
                `User lacks read permission on '${input.SourceEntity}'.`,
            );
        }
        if (input.SourceEntity === 'MJ: AI Agent Runs') {
            const stepEntityInfo = provider.EntityByName('MJ: AI Agent Run Steps');
            if (!stepEntityInfo || !stepEntityInfo.GetUserPermisions(user).CanRead) {
                throw new RemoteOperationError(
                    'FORBIDDEN',
                    "User lacks read permission on 'MJ: AI Agent Run Steps'.",
                );
            }
        }
    }

    const testsInfo = provider.EntityByName('MJ: Tests');
    if (!testsInfo || !testsInfo.GetUserPermisions(user).CanRead) {
        throw new RemoteOperationError('FORBIDDEN', "User lacks read permission on 'MJ: Tests'.");
    }

    if (input?.TargetSuiteId !== undefined && input.TargetSuiteId !== null && input.TargetSuiteId !== '') {
        if (typeof input.TargetSuiteId !== 'string' || !IsValidUUID(input.TargetSuiteId.trim())) {
            throw new RemoteOperationError('INVALID_INPUT', 'TargetSuiteId must be a valid UUID.');
        }
        const suiteInfo = provider.EntityByName('MJ: Test Suites');
        if (!suiteInfo || !suiteInfo.GetUserPermisions(user).CanRead) {
            throw new RemoteOperationError('FORBIDDEN', "User lacks read permission on 'MJ: Test Suites'.");
        }
    }
    return provider;
}

/**
 * Server-side Remote Operation implementing write-free `Testing.PreviewPromotion`.
 */
@RegisterClass(BaseRemotableOperation, TESTING_PREVIEW_PROMOTION_OPERATION_KEY)
export class TestingPreviewPromotionServerOperation extends TestingPreviewPromotionOperation {
    private readonly promotionService = new TestPromotionService();

    /** Strictly forbid anonymous or scoped Magic Link sessions. */
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    /** Fail-closed resource scope declaration. */
    public override GetScopeResourceIds(input: TestingPreviewPromotionInput): string[] {
        return ExtractPromotionScopeResourceIds(input);
    }

    /** Explicit authorization gate before any read occurs. */
    protected override async Authorize(
        input: TestingPreviewPromotionInput,
        user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<boolean> {
        AuthorizePromotionPreview(input, user, context, TESTING_PREVIEW_PROMOTION_OPERATION_KEY);
        return true;
    }

    /** Builds and strictly validates a promotion preview with zero database writes. */
    protected override async InternalExecute(
        input: TestingPreviewPromotionInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<TestingPreviewPromotionOutput> {
        return this.promotionService.PreviewPromotion(input, {
            Provider: provider,
            ContextUser: user,
        });
    }
}

/** Tree-shaking guard ensuring server registration executes when imported by bootstrap manifests. */
export function LoadTestingPreviewPromotionOperation(): void {
    // Registration occurs via @RegisterClass decorator at module load time.
}
