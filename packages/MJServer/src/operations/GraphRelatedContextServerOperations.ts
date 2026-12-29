/**
 * @fileoverview Server Remote Operation handlers for MJ's generalized Related Context
 * and 3-Target Outbound Federation APIs:
 * - `Graph.GetRelatedContext`
 * - `Graph.ConfirmRelatedContext`
 * - `Graph.DismissRelatedContext`
 * - `Graph.RecordContext`
 *
 * Every operation takes the acting user strictly from the authenticated request `contextUser`
 * and rejects anonymous/magic-link/scope-limited callers (`DisallowMagicLinkScope = true`).
 *
 * @module @memberjunction/server
 */

import {
    BaseRemotableOperation,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_CONFIRM_RELATED_CONTEXT_OP_KEY,
    GRAPH_DISMISS_RELATED_CONTEXT_OP_KEY,
    GRAPH_GET_RELATED_CONTEXT_OP_KEY,
    GRAPH_RECORD_CONTEXT_OP_KEY,
    GraphConfirmRelatedContextOperation,
    GraphDismissRelatedContextOperation,
    GraphGetRelatedContextOperation,
    GraphRecordContextOperation,
    type ConfirmRelatedContextInput,
    type ConfirmRelatedContextOutput,
    type DismissRelatedContextInput,
    type DismissRelatedContextOutput,
    type GetRelatedContextInput,
    type GetRelatedContextOutput,
    type RecordGraphContextInput,
    type RecordGraphContextOutput,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { GraphRelatedContextService } from './GraphRelatedContextService.js';

function isActiveAuthenticatedUser(user: UserInfo | null | undefined): boolean {
    return Boolean(user?.ID?.trim() && user.IsActive !== false);
}

/** Server Remote Operation for `Graph.GetRelatedContext`. */
@RegisterClass(BaseRemotableOperation, GRAPH_GET_RELATED_CONTEXT_OP_KEY)
export class GraphGetRelatedContextServerOperation extends GraphGetRelatedContextOperation {
    protected override async Authorize(_input: GetRelatedContextInput, user: UserInfo): Promise<boolean> {
        return isActiveAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: GetRelatedContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<GetRelatedContextOutput> {
        return GraphRelatedContextService.Instance.GetRelatedContext(input, provider, user);
    }
}

/** Server Remote Operation for `Graph.ConfirmRelatedContext`. */
@RegisterClass(BaseRemotableOperation, GRAPH_CONFIRM_RELATED_CONTEXT_OP_KEY)
export class GraphConfirmRelatedContextServerOperation extends GraphConfirmRelatedContextOperation {
    protected override async Authorize(_input: ConfirmRelatedContextInput, user: UserInfo): Promise<boolean> {
        return isActiveAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: ConfirmRelatedContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<ConfirmRelatedContextOutput> {
        return GraphRelatedContextService.Instance.ConfirmRelatedContext(input, provider, user);
    }
}

/** Server Remote Operation for `Graph.DismissRelatedContext`. */
@RegisterClass(BaseRemotableOperation, GRAPH_DISMISS_RELATED_CONTEXT_OP_KEY)
export class GraphDismissRelatedContextServerOperation extends GraphDismissRelatedContextOperation {
    protected override async Authorize(_input: DismissRelatedContextInput, user: UserInfo): Promise<boolean> {
        return isActiveAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: DismissRelatedContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<DismissRelatedContextOutput> {
        return GraphRelatedContextService.Instance.DismissRelatedContext(input, provider, user);
    }
}

/** Server Remote Operation for `Graph.RecordContext`. */
@RegisterClass(BaseRemotableOperation, GRAPH_RECORD_CONTEXT_OP_KEY)
export class GraphRecordContextServerOperation extends GraphRecordContextOperation {
    protected override async Authorize(_input: RecordGraphContextInput, user: UserInfo): Promise<boolean> {
        return isActiveAuthenticatedUser(user);
    }

    protected override async InternalExecute(
        input: RecordGraphContextInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<RecordGraphContextOutput> {
        return GraphRelatedContextService.Instance.RecordContext(input, provider, user);
    }
}

/** Tree-shaking anchor retaining all four Graph Related Context server operation registrations. */
export function LoadGraphRelatedContextOperations(): void {
    void GraphGetRelatedContextServerOperation;
    void GraphConfirmRelatedContextServerOperation;
    void GraphDismissRelatedContextServerOperation;
    void GraphRecordContextServerOperation;
}
