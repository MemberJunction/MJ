import type {
    WorkflowDraftDocument,
    WorkflowDraftDiff,
    WorkflowValidationIssue,
    WorkflowObject,
} from '@memberjunction/workflow-studio-core';

export interface WorkflowOpenDraftInput {
    AgentID?: string;
    Name?: string;
    BaseAgentID?: string;
    CategoryID?: string;
}
export interface WorkflowOpenDraftOutput {
    /** Live bindings the editor may need to repair before publication. */
    Diagnostics?: WorkflowValidationIssue[];
    VersionNumber?: number;
    ArtifactID: string;
    ArtifactVersionID: string;
    ContentHash: string;
    Draft: WorkflowDraftDocument;
    /** True when the caller can view this workflow but cannot edit it (live read-only snapshot). */
    ReadOnly?: boolean;
    /** Whether the caller can edit and save changes to this workflow draft. */
    CanEdit?: boolean;
    /** Whether the caller can run Safe Preview against this workflow (`canView && canRun`, or admin). */
    CanPreview?: boolean;
    /** Whether the caller can instantiate/clone a new editable draft copy. */
    CanClone?: boolean;
}
export interface WorkflowPreparePublishInput {
    ArtifactID: string;
}
export interface WorkflowPublishInput extends WorkflowPreparePublishInput {
    ArtifactVersionID: string;
    ContentHash: string;
    LiveFingerprint: string | null;
}
export interface WorkflowRebaseDraftInput extends WorkflowPublishInput {
    /** Omit to preview. Confirmation always repeats the reviewed version, hash and live fingerprint. */
    Confirm?: boolean;
    Resolution?: 'keep-draft' | 'take-live';
}
export interface WorkflowRebaseDraftOutput {
    /** Warnings about the live source, including on a dry run. */
    Diagnostics?: WorkflowValidationIssue[];
    Conflicts: string[];
    Rebased?: WorkflowOpenDraftOutput & { VersionNumber: number };
}
export interface WorkflowAgentChange {
    ID: string;
    Label: string;
    ChangedFields: string[];
}
export interface WorkflowAgentDiff {
    AgentIDPreserved: boolean;
    ChangedFields: string[];
    AddedActions: string[];
    RemovedActions: string[];
    PreservedActionCount: number;
    AddedSubAgents: string[];
    RemovedSubAgents: string[];
    PreservedSubAgentCount: number;
    PromptsChanged: boolean;
    PreservedPromptCount: number;
    StepsChanged: WorkflowAgentChange[];
    PathsChanged: WorkflowAgentChange[];
    StepsAdded: string[];
    StepsRemoved: string[];
    PathsAddedCount: number;
    PathsRemovedCount: number;
    Warnings: string[];
}
export interface WorkflowPreparePublishOutput extends WorkflowPublishInput {
    Diff: WorkflowDraftDiff;
    Drift: WorkflowDraftDiff;
    AgentDiff?: WorkflowAgentDiff;
    Diagnostics: WorkflowValidationIssue[];
    CanPublish: boolean;
}
export interface WorkflowPublishOutput extends WorkflowOpenDraftOutput {
    AgentID: string;
}
export interface WorkflowPreviewOptions {
    Payload?: WorkflowObject;
    Fixtures?: Record<string, WorkflowObject>;
    /** Simulate a failed attempt without contacting the configured runner. */
    SimulatedFailures?: Record<string, string>;
    SimulatedHumanAnswers?: Record<string, WorkflowObject>;
    AuthorizedReadStepIDs?: string[];
    TestStepID?: string;
    StepThrough?: boolean;
    ThroughStep?: number;
    AllowAIExecution?: boolean;
    MaxBudgetUSD?: number;
}
export interface WorkflowPreviewInput extends WorkflowPreviewOptions {
    ArtifactID?: string;
    ArtifactVersionID?: string;
    /** Published Flow agent ID for read-only Safe Preview when no draft artifact is open. */
    AgentID?: string;
}
export interface WorkflowPreviewTrace {
    StepID: string;
    Kind: string;
    Status: 'Completed' | 'Simulated' | 'Pinned' | 'Skipped' | 'Unsupported' | 'NeedsInput' | 'Failed';
    Message?: string;
    Result?: WorkflowObject;
    CostUSD?: number;
    CanPin?: boolean;
    /** Simulated action inputs, resolved only against the caller's preview payload and fixtures. */
    ResolvedInputs?: WorkflowObject;
    VirtualTimeMS?: number;
}
export interface WorkflowPreviewOutput {
    Status: 'Completed' | 'Paused' | 'NeedsAIConsent' | 'NeedsInput' | 'Unsupported' | 'Failed' | 'BudgetExceeded';
    UnpinnedAIStepIDs: string[];
    /** Null when even one unpinned model cannot be priced in USD. */
    EstimatedCostUSD: number | null;
    /** Per-preview server spending ceiling. */
    BudgetCeilingUSD?: number;
    ActualCostUSD: number;
    Disclaimer: string;
    Trace: WorkflowPreviewTrace[];
    Payload: WorkflowObject;
    Message?: string;
}
