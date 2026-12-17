/**
 * @fileoverview Server operation scope keys for content-bound, single-use `MJ: AI Agent Requests`
 * approval lifecycle operations.
 *
 * Pure string constants with zero server-only runtime dependencies so isomorphic packages
 * (`@memberjunction/ai-core-plus`) and server packages (`@memberjunction/ai-agents`,
 * `@memberjunction/core-actions`) share the exact same authority keys without circular imports.
 *
 * @module @memberjunction/ai-core-plus
 */

/** Server authority key required to create a content-bound `MJ: AI Agent Requests` record. */
export const BOUND_APPROVAL_REQUEST_CREATE_OPERATION = 'BoundApprovalRequest.Create';

/** Server authority key required to atomically mark an approved `MJ: AI Agent Requests` record consumed. */
export const BOUND_APPROVAL_REQUEST_CONSUME_OPERATION = 'BoundApprovalRequest.Consume';

/** Server authority key required for `AgentFeedbackCoordinator` to attach an inline approval card to a pending bound request. */
export const BOUND_APPROVAL_REQUEST_ATTACH_OPERATION = 'BoundApprovalRequest.AttachToRun';
