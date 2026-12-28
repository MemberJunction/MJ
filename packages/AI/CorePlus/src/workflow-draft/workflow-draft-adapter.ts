import { RequirePublishableFields } from './strict-workflow-fields';
import { ComputeContentHashAsync, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    CreateWorkflowDraft,
    ValidateWorkflowDraftStructure,
    WorkflowKey,
    WithWorkflowCompensation,
    type WorkflowObject,
    CanonicalWorkflowJSON,
    type WorkflowDraftDocument,
    type WorkflowDraftBase,
    type WorkflowDraftTrigger,
    type WorkflowDraftStep,
    type WorkflowAgentFields,
} from '@memberjunction/workflow-studio-core';
import type { AgentSpec, AgentStep, AgentStepPath, AgentPromptSpec, AgentActionSpec, SubAgentSpec } from '../agent-spec';
import type { WorkflowNotifications, WorkflowTrigger } from '../task-graph/workflow-spec';
import type { IFlowAgentTypeConfiguration } from '../task-graph/flow-graph-compiler';
import type { TaskGraphDependency } from '../task-graph/task-graph-spec';

export interface WorkflowImportOptions {
    Notifications?: WorkflowNotifications;
    TriggerIDs?: readonly string[];
    Base?: WorkflowDraftBase;
    Revision?: number;
}
export interface WorkflowMaterializationOptions {
    StrictForPublish?: boolean;
    /** Only a server-read snapshot can authorize persisted row IDs. null means a new agent. */
    ServerBaseline?: WorkflowDraftDocument | null;
    ServerKeyMap?: Readonly<Record<string, string>>;
}
export interface MaterializedWorkflow {
    Spec: AgentSpec;
    Triggers: WorkflowTrigger[];
    Notifications?: WorkflowNotifications;
}

function draftTrigger(t: WorkflowTrigger): WorkflowDraftTrigger {
    switch (t.type) {
        case 'Schedule':
            return { Type: t.type, Cron: t.cron, Timezone: t.timezone };
        case 'OnDemand':
            return { Type: t.type };
        case 'EntityEvent':
            return {
                Type: t.type,
                EntityName: t.entityName,
                InvocationType: t.invocationType,
                Filter: t.filter,
                ScopeEntityName: t.scopeEntityName,
                ScopeRecordID: t.scopeRecordID,
            };
        default:
            throw new Error('Unsupported workflow trigger');
    }
}
function liveTrigger(t: WorkflowDraftTrigger): WorkflowTrigger {
    switch (t.Type) {
        case 'Schedule':
            return { type: t.Type, cron: t.Cron, timezone: t.Timezone };
        case 'OnDemand':
            return { type: t.Type };
        case 'EntityEvent':
            return {
                type: t.Type,
                entityName: t.EntityName,
                invocationType: t.InvocationType,
                filter: t.Filter,
                scopeEntityName: t.ScopeEntityName,
                scopeRecordID: t.ScopeRecordID,
            };
        default:
            throw new Error('Unsupported workflow trigger');
    }
}

function insert<T>(map: Record<string, T>, id: string, item: T): void {
    const key = WorkflowKey(id);
    if (Object.hasOwn(map, key)) throw new Error('Duplicate workflow key ' + key);
    map[key] = item;
}

function importPaths(d: WorkflowDraftDocument, paths: AgentStepPath[]): void {
    const config: IFlowAgentTypeConfiguration = JSON.parse(d.Agent.TypeConfiguration || '{}');
    const { paths: settings, ...rest } = config;
    if (settings) d.Agent.TypeConfiguration = CanonicalWorkflowJSON(rest);
    const sequence = new Map<string, number>();
    const sorted = [...paths].sort((a, b) => b.Priority - a.Priority || WorkflowKey(a.ID).localeCompare(WorkflowKey(b.ID)));
    for (const { ID, OriginStepID, DestinationStepID, ...fields } of sorted) {
        const from = WorkflowKey(OriginStepID);
        const next = sequence.get(from) ?? 0;
        const authored = settings?.[ID.toLowerCase()] ?? settings?.[ID];
        insert(d.PathsByID, ID, {
            ...fields,
            OriginStepID: from,
            DestinationStepID: WorkflowKey(DestinationStepID),
            Sequence: authored?.sequence ?? next,
            DependencyType: authored?.dependencyType,
            ExclusiveGroup: authored ? (authored.exclusiveGroup ?? null) : undefined,
        });
        sequence.set(from, next + 1);
    }
    for (const key of Object.keys(settings ?? {})) {
        if (!Object.hasOwn(d.PathsByID, WorkflowKey(key))) (d.Losses ??= []).push('Unmatched path settings for ' + key);
    }
}

/** Older editors put rollback controls at the root of Configuration. Preserve malformed text for repair. */
function importStep(step: WorkflowDraftStep, draft: WorkflowDraftDocument): WorkflowDraftStep {
    if (!step.Configuration) return step;
    const serialized = typeof step.Configuration === 'string';
    let config: WorkflowObject;
    try {
        config = typeof step.Configuration === 'string' ? JSON.parse(step.Configuration) : step.Configuration;
    } catch {
        return step;
    }
    if (!config || !Object.hasOwn(config, 'compensationActionId')) return step;
    const migrated = WithWorkflowCompensation(config, {});
    if (migrated.failurePolicy === 'CompensateCompleted') {
        const settings: IFlowAgentTypeConfiguration = JSON.parse(draft.Agent.TypeConfiguration || '{}');
        draft.Agent.TypeConfiguration = CanonicalWorkflowJSON({ ...settings, failurePolicy: 'CompensateCompleted' });
    }
    return { ...step, Configuration: serialized ? CanonicalWorkflowJSON(migrated) : migrated };
}

/** Normalize IDs without copying ownership, foreign graph IDs or mutable arrays into Agent. */
export function AgentSpecToWorkflowDraft(
    spec: AgentSpec,
    triggers: readonly WorkflowTrigger[] = [],
    options: WorkflowImportOptions = {}
): WorkflowDraftDocument {
    const { ID, OwnerUserID, Steps, Paths, Actions, Prompts, SubAgents, ...agent } = spec;
    const d = CreateWorkflowDraft(structuredClone(agent) as WorkflowAgentFields);
    d.Base = { AgentID: ID || undefined, ...options.Base };
    d.Revision = options.Revision ?? 0;
    const paths = [...(Paths ?? [])];
    for (const [i, { ID: key, Paths: nested, ...step }] of (Steps ?? []).entries()) {
        if (nested?.length) paths.push(...nested);
        insert(d.StepsByID, key || 'step-' + i, importStep(step as WorkflowDraftStep, d));
    }
    importPaths(d, paths);
    for (const [i, { AgentActionID, ...action }] of (Actions ?? []).entries())
        insert(d.ActionsByID, AgentActionID || 'action-' + i, action);
    for (const [i, { ID: key, ...prompt }] of (Prompts ?? []).entries()) insert(d.PromptsByID, key || 'prompt-' + i, prompt);
    for (const { AgentRelationshipID, ...sub } of SubAgents ?? []) {
        insert(d.SubAgentsByID, AgentRelationshipID || sub.SubAgent.ID, JSON.parse(JSON.stringify(sub)));
    }
    triggers.forEach((t, i) => insert(d.TriggersByID, options.TriggerIDs?.[i] || 'trigger-' + i, draftTrigger(t)));
    const n = options.Notifications;
    if (n) d.Notifications = { Condition: n.condition, Recipients: [...n.recipients] };
    return JSON.parse(JSON.stringify(d));
}

function dependency(value?: string): TaskGraphDependency['dependencyType'] {
    if (value === undefined) return undefined;
    if (value === 'Prerequisite' || value === 'Corequisite' || value === 'Optional') return value;
    throw new Error('Unsupported dependency type');
}
type IdentitySection = 'StepsByID' | 'PathsByID' | 'SubAgentsByID' | 'PromptsByID' | 'ActionsByID';

function resolveID(key: string, section: IdentitySection, opts: WorkflowMaterializationOptions): string {
    const resolved = opts.ServerKeyMap?.[key] ?? WorkflowKey(key);
    if (
        opts.ServerBaseline !== undefined &&
        IsValidUUID(resolved) &&
        !Object.hasOwn(opts.ServerBaseline?.[section] ?? {}, WorkflowKey(resolved))
    ) {
        throw new Error('Unrecognized persisted ' + section + ' identity ' + key);
    }
    return resolved;
}
function sorted<T>(map: Record<string, T>): [string, T][] {
    return Object.entries(map).sort(([a], [b]) => a.localeCompare(b));
}
function materializePaths(d: WorkflowDraftDocument, spec: AgentSpec, opts: WorkflowMaterializationOptions): void {
    const paths = sorted(d.PathsByID).sort(([, a], [, b]) => b.Priority - a.Priority || a.Sequence - b.Sequence);
    const config: IFlowAgentTypeConfiguration = JSON.parse(spec.TypeConfiguration || '{}');
    if (!config || typeof config !== 'object' || Array.isArray(config) || config.paths)
        throw new Error('Use PathsByID for workflow path settings');
    if (!paths.length) return;
    const settings: NonNullable<IFlowAgentTypeConfiguration['paths']> = {};
    const origins = new Set<string>();
    const forks = new Set<string>();
    for (const [, path] of paths) {
        if (origins.has(path.OriginStepID)) forks.add(path.OriginStepID);
        origins.add(path.OriginStepID);
    }
    spec.Paths = paths.map(([key, path]) => {
        const { Sequence, DependencyType, ExclusiveGroup, ...fields } = path;
        const ID = resolveID(key, 'PathsByID', opts);
        const from = resolveID(fields.OriginStepID, 'StepsByID', opts);
        const exclusive = config.traversalMode !== 'parallel' && forks.has(fields.OriginStepID);
        const group =
            ExclusiveGroup === undefined && exclusive
                ? from
                : ExclusiveGroup && Object.hasOwn(d.StepsByID, ExclusiveGroup)
                  ? resolveID(ExclusiveGroup, 'StepsByID', opts)
                  : (ExclusiveGroup ?? undefined);
        if (Object.hasOwn(settings, ID.toLowerCase())) throw new Error('Ambiguous path identity');
        settings[ID.toLowerCase()] = { sequence: Sequence, exclusiveGroup: group, dependencyType: dependency(DependencyType) };
        return { ...fields, ID, OriginStepID: from, DestinationStepID: resolveID(fields.DestinationStepID, 'StepsByID', opts) };
    });
    spec.TypeConfiguration = CanonicalWorkflowJSON({ ...config, paths: settings });
}

function validateForPublish(d: WorkflowDraftDocument): void {
    const errors = ValidateWorkflowDraftStructure(d)
        .filter((issue) => issue.Severity === 'error')
        .map((issue) => issue.Message);
    if (errors.length) throw new Error(errors.join('\n'));
    RequirePublishableFields(d);
    if (
        d.Notifications &&
        (d.Notifications.Condition === 'OnChange' ||
            d.Notifications.Recipients.length > 1 ||
            !Object.keys(d.TriggersByID).length ||
            Object.values(d.TriggersByID).some((t) => t.Type !== 'Schedule'))
    ) {
        errors.push('Notifications require schedules and one recipient, with Always or OnFailure delivery.');
    }
    if (errors.length) throw new Error(errors.join('\n'));
}

/** Never infer update authority from the draft's Base when a server baseline is supplied. */
export function WorkflowDraftToAgentSpec(d: WorkflowDraftDocument, opts: WorkflowMaterializationOptions = {}): MaterializedWorkflow {
    if (opts.StrictForPublish) validateForPublish(d);
    const id = (key: string, section: IdentitySection) => resolveID(key, section, opts);
    const stepIDs = Object.keys(d.StepsByID).map((k) => WorkflowKey(id(k, 'StepsByID')));
    if (new Set(stepIDs).size !== stepIDs.length) throw new Error('Ambiguous step identity.');
    const relation = (key: string, section: IdentitySection) => {
        const value = id(key, section);
        return IsValidUUID(value) ? value : '';
    };
    const spec: AgentSpec = {
        StartingPayloadValidationMode: 'Fail',
        ...(structuredClone(d.Agent) as Partial<AgentSpec>),
        ID: (opts.ServerBaseline === undefined ? d.Base : opts.ServerBaseline?.Base)?.AgentID ?? '',
        Name: d.Agent.Name,
        Steps: sorted(d.StepsByID)
            .sort(([, a], [, b]) => (a.Sequence ?? 0) - (b.Sequence ?? 0))
            .map(([key, { Sequence, ...s }]) => {
                const ID = id(key, 'StepsByID');
                const owned = opts.ServerBaseline?.StepsByID[WorkflowKey(ID)]?.OwnedPromptID;
                if (opts.ServerBaseline !== undefined && s.OwnedPromptID && !UUIDsEqual(owned, s.OwnedPromptID)) {
                    throw new Error('The inline prompt does not belong to this step.');
                }
                // Even if the editor omits the marker, a new instruction reuses the server's binding.
                if (owned && s.PromptText && !s.PromptID) s.OwnedPromptID = owned;
                return { ...s, ID } as AgentStep;
            }),
        Paths: [],
        Actions: sorted(d.ActionsByID).map(([k, a]) => ({ ...a, AgentActionID: relation(k, 'ActionsByID') }) as AgentActionSpec),
        Prompts: sorted(d.PromptsByID).map(([k, p]) => ({ ...p, ID: relation(k, 'PromptsByID') }) as AgentPromptSpec),
        SubAgents: sorted(d.SubAgentsByID).map(([k, s]) => {
            const sub: SubAgentSpec = JSON.parse(JSON.stringify(s));
            if (sub.Type === 'related') sub.AgentRelationshipID = relation(k, 'SubAgentsByID');
            else if (!UUIDsEqual(k, sub.SubAgent.ID) && IsValidUUID(k)) throw new Error('Mismatched child agent');
            return sub;
        }),
    };
    delete spec.OwnerUserID;
    materializePaths(d, spec, opts);
    const n = d.Notifications;
    return {
        Spec: structuredClone(spec),
        Triggers: sorted(d.TriggersByID).map(([, t]) => liveTrigger(t)),
        Notifications: n ? { condition: n.Condition, recipients: [...n.Recipients] } : undefined,
    };
}

/** Normalize unordered database result sets while retaining full configuration and nested payload order. */
export function ComputeWorkflowLiveFingerprint(
    spec: AgentSpec,
    triggers: readonly WorkflowTrigger[],
    notifications?: WorkflowNotifications
): Promise<string> {
    const ordered = <T extends object>(rows?: readonly T[]) =>
        [...(rows ?? [])].sort((a, b) => CanonicalWorkflowJSON(a).localeCompare(CanonicalWorkflowJSON(b)));
    const normalized = {
        ...spec,
        Steps: ordered(spec.Steps),
        Paths: ordered(spec.Paths),
        Actions: ordered(spec.Actions),
        Prompts: ordered(spec.Prompts),
        SubAgents: ordered(spec.SubAgents),
    };
    return ComputeContentHashAsync({ Spec: normalized, Triggers: ordered(triggers), Notifications: notifications ?? null });
}
