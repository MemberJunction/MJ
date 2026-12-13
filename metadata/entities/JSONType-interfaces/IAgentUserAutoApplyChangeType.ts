/**
 * Structured configuration for a field-suggestion auto-apply rule entry stored in
 * `MJ: AI Agent User Policies.AutoApplyAllowedChangeTypes` (JSON array).
 */
export interface IAgentUserAutoApplyChangeType {
    /**
     * Logical change category eligible for automatic application on the user's own tasks
     * (e.g. `'Status'`, `'DueDate'`, `'Complete'`, `'Assignee'`, `'Priority'`, `'Description'`).
     */
    changeType: 'Status' | 'DueDate' | 'Complete' | 'Assignee' | 'Priority' | 'Description' | string;

    /**
     * Optional per-change-type confidence override (0.0000 to 1.0000).
     * When omitted, falls back to `AIAgentUserPolicy.AutoApplyConfidenceThreshold`.
     */
    minConfidence?: number;

    /**
     * Optional allow-list of target entity names (e.g. `['Tasks: Tasks']`).
     * When omitted, applies to all entities eligible under the auto-apply policy.
     */
    entityNames?: string[];
}
