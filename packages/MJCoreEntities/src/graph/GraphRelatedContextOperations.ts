/**
 * @fileoverview Browser-safe typed Remote Operation shells for MJ's generalized Related Context
 * and User-Scoped Graph federation APIs:
 * - `Graph.GetRelatedContext`
 * - `Graph.ConfirmRelatedContext`
 * - `Graph.DismissRelatedContext`
 * - `Graph.RecordContext`
 *
 * Concrete server execution handlers are registered in `@memberjunction/server`.
 *
 * @module @memberjunction/core-entities
 */

import { BaseRemotableOperation, type RemoteOpExecMode } from '@memberjunction/core';
import type {
    ConfirmRelatedContextInput,
    ConfirmRelatedContextOutput,
    DismissRelatedContextInput,
    DismissRelatedContextOutput,
    GetRelatedContextInput,
    GetRelatedContextOutput,
    RecordGraphContextInput,
    RecordGraphContextOutput,
} from './GraphContributors';

/** Canonical Remote Operation key for Stage 1 Universal Search recall + Stage 2 Decision Model reranking. */
export const GRAPH_GET_RELATED_CONTEXT_OP_KEY = 'Graph.GetRelatedContext' as const;

/** Canonical Remote Operation key for promoting a related-context suggestion to an Approved directed edge. */
export const GRAPH_CONFIRM_RELATED_CONTEXT_OP_KEY = 'Graph.ConfirmRelatedContext' as const;

/** Canonical Remote Operation key for suppressing a related-context suggestion as a Rejected edge. */
export const GRAPH_DISMISS_RELATED_CONTEXT_OP_KEY = 'Graph.DismissRelatedContext' as const;

/** Canonical Remote Operation key for recording a private concept and/or outbound directed edge in the caller's user graph. */
export const GRAPH_RECORD_CONTEXT_OP_KEY = 'Graph.RecordContext' as const;

/** Client/server shell for `Graph.GetRelatedContext`. */
export class GraphGetRelatedContextOperation extends BaseRemotableOperation<
    GetRelatedContextInput,
    GetRelatedContextOutput
> {
    public override readonly OperationKey: string = GRAPH_GET_RELATED_CONTEXT_OP_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }
}

/** Client/server shell for `Graph.ConfirmRelatedContext`. */
export class GraphConfirmRelatedContextOperation extends BaseRemotableOperation<
    ConfirmRelatedContextInput,
    ConfirmRelatedContextOutput
> {
    public override readonly OperationKey: string = GRAPH_CONFIRM_RELATED_CONTEXT_OP_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }
}

/** Client/server shell for `Graph.DismissRelatedContext`. */
export class GraphDismissRelatedContextOperation extends BaseRemotableOperation<
    DismissRelatedContextInput,
    DismissRelatedContextOutput
> {
    public override readonly OperationKey: string = GRAPH_DISMISS_RELATED_CONTEXT_OP_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }
}

/** Client/server shell for `Graph.RecordContext`. */
export class GraphRecordContextOperation extends BaseRemotableOperation<
    RecordGraphContextInput,
    RecordGraphContextOutput
> {
    public override readonly OperationKey: string = GRAPH_RECORD_CONTEXT_OP_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }
}
