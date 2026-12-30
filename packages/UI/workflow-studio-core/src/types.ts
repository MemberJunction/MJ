import type { WorkflowVisualDraftRoots } from './diagram/visual-types.js';

/** Portable JSON shapes. Entity choice lists are narrowed by the host adapter. */
export type WorkflowValue = null | boolean | number | string | WorkflowValue[] | WorkflowObject;
export interface WorkflowObject {
    [key: string]: WorkflowValue | undefined;
}
export interface WorkflowAgentFields extends WorkflowObject {
    Name: string;
    Description?: string;
    TypeID?: string;
    CategoryID?: string;
    BaseAgentID?: string | null;
    AgentTypePromptParams?: string | WorkflowObject | null;
    InvocationMode?: string;
    TypeConfiguration?: string | null;
    Status?: string;
    StartingPayloadValidationMode?: string;
}
export interface WorkflowDraftStep extends WorkflowObject {
    Name: string;
    StepType: string;
    StartingStep: boolean;
    StepTypeID?: string | null;
    Status?: string;
    ActionID?: string;
    PromptID?: string;
    /** Inline instructions backed by this step's own prompt. Shared references use PromptID instead. */
    OwnedPromptID?: string;
    PromptText?: string;
    SubAgentID?: string;
    LoopBodyType?: string | null;
    Configuration?: string | WorkflowObject;
    ActionInputMapping?: string | WorkflowObject;
    ActionOutputMapping?: string | WorkflowObject;
    PositionX?: number;
    PositionY?: number;
    Width?: number;
    Height?: number;
    Sequence?: number;
}
export interface WorkflowDraftPath {
    OriginStepID: string;
    DestinationStepID: string;
    Priority: number;
    Sequence: number;
    Description?: string;
    Condition?: string;
    PathPoints?: string;
    DependencyType?: string;
    /** null explicitly opts out of sequential exclusivity. */
    ExclusiveGroup?: string | null;
}
export type WorkflowDraftTrigger =
    | { Type: 'Schedule'; Cron: string; Timezone?: string }
    | {
          Type: 'EntityEvent';
          EntityName: string;
          InvocationType: string;
          Filter?: string;
          ScopeEntityName?: string;
          ScopeRecordID?: string;
      }
    | { Type: 'OnDemand' };
export interface WorkflowDraftNotifications {
    Condition: 'Always' | 'OnFailure' | 'OnChange';
    Recipients: string[];
}
/** Only references to sanitized samples belong in a collaborative draft. */
export interface WorkflowFixtureRef {
    FixtureID: string;
    SchemaVersion: 1;
    Provenance: 'Synthetic' | 'Redacted';
}
export interface WorkflowFixture {
    StepID: string;
    Result: WorkflowObject;
}
export interface WorkflowDraftBase {
    AgentID?: string;
    ArtifactVersionID?: string;
    LiveFingerprint?: string;
}
export interface WorkflowDraftDocument extends WorkflowVisualDraftRoots {
    SchemaVersion: 1;
    Kind: 'Flow';
    Revision: number;
    Agent: WorkflowAgentFields;
    StepsByID: Record<string, WorkflowDraftStep>;
    PathsByID: Record<string, WorkflowDraftPath>;
    ActionsByID: Record<string, WorkflowObject & { ActionID: string }>;
    PromptsByID: Record<string, WorkflowObject & { PromptID: string }>;
    SubAgentsByID: Record<string, WorkflowObject & { Type: 'child' | 'related'; SubAgent: WorkflowObject }>;
    TriggersByID: Record<string, WorkflowDraftTrigger>;
    Notifications: WorkflowDraftNotifications | null;
    FixtureRefsByStepID: Record<string, WorkflowFixtureRef>;
    Base: WorkflowDraftBase;
    Losses?: string[];
    Unsupported?: string[];
}
export type WorkflowDraftOperation = { ExpectedRevision: number } & (
    | { Type: 'add_step'; StepID: string; Step: WorkflowDraftStep }
    | { Type: 'update_step'; StepID: string; Changes: Partial<WorkflowDraftStep> }
    | { Type: 'remove_step'; StepID: string }
    | { Type: 'connect_steps'; PathID: string; Path: Omit<WorkflowDraftPath, 'Sequence'> & { Sequence?: number } }
    | { Type: 'update_path'; PathID: string; Changes: Partial<WorkflowDraftPath> }
    | { Type: 'remove_path'; PathID: string }
    | { Type: 'set_trigger'; TriggerID: string; Trigger: WorkflowDraftTrigger }
    | { Type: 'remove_trigger'; TriggerID: string }
    | {
          Type: 'set_mapping';
          StepID: string;
          Field: 'ActionInputMapping' | 'ActionOutputMapping';
          Mapping: WorkflowObject | string | null;
      }
    | { Type: 'set_fixture'; StepID: string; Fixture: WorkflowFixtureRef | null }
    | { Type: 'set_agent_fields'; Changes: Partial<WorkflowAgentFields> }
);
export type WorkflowDiffSection = Exclude<keyof WorkflowDraftDocument, 'Revision' | 'Base' | 'Kind' | 'SchemaVersion'>;
export interface WorkflowDraftChange {
    Section: WorkflowDiffSection;
    Key: string;
    Field?: string;
    Kind: 'Added' | 'Changed' | 'Removed';
    Before?: WorkflowValue;
    After?: WorkflowValue;
}
export type WorkflowDraftDiff = WorkflowDraftChange[];
export interface WorkflowDraftConflict {
    Local: WorkflowDraftChange;
    Remote: WorkflowDraftChange;
}
export interface WorkflowValidationIssue {
    Code: string;
    Message: string;
    Key?: string;
    Severity: 'error' | 'warning';
}

export function CreateWorkflowDraft(Agent: WorkflowAgentFields = { Name: '' }): WorkflowDraftDocument {
    return {
        SchemaVersion: 1,
        Kind: 'Flow',
        Revision: 0,
        Agent,
        Base: {},
        StepsByID: {},
        PathsByID: {},
        TriggersByID: {},
        ActionsByID: {},
        PromptsByID: {},
        SubAgentsByID: {},
        Notifications: null,
        FixtureRefsByStepID: {},
    };
}
