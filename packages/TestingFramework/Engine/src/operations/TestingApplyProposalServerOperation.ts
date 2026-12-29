/**
 * @fileoverview Server implementation of `Testing.ApplyProposal` registered via
 * `@RegisterClass(BaseRemotableOperation, 'Testing.ApplyProposal')`.
 *
 * Security invariants enforced on every call:
 * 1. Explicit minimal `AuthorizedWriteEntities = ['MJ: Tests', 'MJ: Test Suite Tests']`.
 * 2. `DisallowMagicLinkScope` returns `true`.
 * 3. `GetScopeResourceIds` fails closed (`[]` for missing/malformed UUIDs).
 * 4. `Authorize` verifies caller identity, read access to source/tests/suites, and create
 *    permission on `MJ: Tests` (+ `MJ: Test Suite Tests` when `TargetSuiteId` is provided).
 * 5. `InternalExecute` ALWAYS re-runs full schema validation and PII scrubbing on the server
 *    via `TestPromotionService.ApplyProposal` — never trusts a client-supplied preview.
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
import { RegisterClass } from '@memberjunction/global';
import {
    ExtractPromotionScopeResourceIds,
    TESTING_APPLY_PROPOSAL_OPERATION_KEY,
    TESTING_APPLY_PROPOSAL_WRITE_ENTITIES,
    TestingApplyProposalOperation,
    type TestingApplyProposalInput,
    type TestingApplyProposalOutput,
} from '@memberjunction/testing-engine-base';
import { TestPromotionService } from '../promotion/test-promotion-service';
import { AuthorizePromotionPreview } from './TestingPreviewPromotionServerOperation';

/**
 * Server-side Remote Operation implementing atomic, re-validated `Testing.ApplyProposal`.
 */
@RegisterClass(BaseRemotableOperation, TESTING_APPLY_PROPOSAL_OPERATION_KEY)
export class TestingApplyProposalServerOperation extends TestingApplyProposalOperation {
    public override readonly AuthorizedWriteEntities: ReadonlyArray<string> = TESTING_APPLY_PROPOSAL_WRITE_ENTITIES;
    private readonly promotionService = new TestPromotionService();

    /** Strictly forbid anonymous or scoped Magic Link sessions. */
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    /** Fail-closed resource scope declaration. */
    public override GetScopeResourceIds(input: TestingApplyProposalInput): string[] {
        return ExtractPromotionScopeResourceIds(input);
    }

    /** Explicit authorization gate verifying read AND minimal create permissions. */
    protected override async Authorize(
        input: TestingApplyProposalInput,
        user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<boolean> {
        const provider = AuthorizePromotionPreview(input, user, context, TESTING_APPLY_PROPOSAL_OPERATION_KEY);

        const testsInfo = provider.EntityByName('MJ: Tests');
        if (!testsInfo || !testsInfo.GetUserPermisions(user).CanCreate) {
            throw new RemoteOperationError('FORBIDDEN', "User lacks create permission on 'MJ: Tests'.");
        }

        if (input?.TargetSuiteId && input.TargetSuiteId.trim().length > 0) {
            const suiteTestsInfo = provider.EntityByName('MJ: Test Suite Tests');
            if (!suiteTestsInfo || !suiteTestsInfo.GetUserPermisions(user).CanCreate) {
                throw new RemoteOperationError(
                    'FORBIDDEN',
                    "User lacks create permission on 'MJ: Test Suite Tests'.",
                );
            }
        }
        return true;
    }

    /** Re-validates, re-scrubs, and atomically persists the promoted test proposal. */
    protected override async InternalExecute(
        input: TestingApplyProposalInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<TestingApplyProposalOutput> {
        const result = await this.promotionService.ApplyProposal(input, {
            Provider: provider,
            ContextUser: user,
        });
        if (!result.Applied) {
            const firstError = result.Issues.find((i) => i.Severity === 'error');
            const code = firstError?.Code === 'PII_VERIFICATION_FAILED' || firstError?.Code === 'PII_RESIDUAL_DETECTED'
                ? 'REDACTION_FAILED'
                : 'VALIDATION_FAILED';
            throw new RemoteOperationError(
                code,
                firstError?.Message ?? 'Promotion proposal failed server-side validation.',
            );
        }
        return result;
    }
}

/** Tree-shaking guard ensuring server registration executes when imported by bootstrap manifests. */
export function LoadTestingApplyProposalOperation(): void {
    // Registration occurs via @RegisterClass decorator at module load time.
}
