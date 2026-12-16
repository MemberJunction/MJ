/**
 * @fileoverview The default {@link WorkflowEnrollmentGraphStarter}: compiles the enrollment's Flow
 * agent with the SAME compiler every Flow run uses (`CompileFlowToTaskGraph`) and submits it as a
 * durable task graph, so one enrollment is exactly one root graph whose tasks carry their Flow
 * step IDs (`Configuration.stepId`) — the identity progress sync maps onto `CurrentStepID`.
 *
 * Reads steps, paths and the names behind their IDs straight from the provider rather than from
 * `AIEngine`'s caches: an enrollment worker may run in a process whose AI caches were never loaded,
 * and a stale cache here would start a journey on a superseded version of the flow.
 *
 * The subject travels into the graph as `inputPayload.WorkflowEnrollment` on every root node, with
 * `Configuration.ContextInputs` (and per-subject inputs) merged alongside, so the first step can
 * address `payload.WorkflowEnrollment.SubjectRecordID` without a lookup.
 *
 * @module @memberjunction/task-graph
 */
import { type IMetadataProvider, RunView, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentEntity, MJAIAgentStepPathEntity } from '@memberjunction/core-entities';
import { MJEnvironmentEntityExtended } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDMap } from '@memberjunction/global';
import {
    CompileFlowToTaskGraph,
    type FlowCompilerPath,
    type FlowCompilerStep,
    type TaskGraphSpec,
} from '@memberjunction/ai-core-plus';
import { TaskGraphService } from './TaskGraphService';
import type {
    WorkflowEnrollmentGraphStarter,
    WorkflowEnrollmentGraphStartRequest,
    WorkflowEnrollmentGraphStartResult,
} from './workflow-enrollment-types';

type NamedRow = { ID: string; Name: string };

const STEP_FIELDS: Array<keyof FlowCompilerStep> = [
    'ID', 'Name', 'Description', 'StepType', 'StartingStep', 'Status', 'ActionID', 'SubAgentID', 'PromptID', 'LoopBodyType',
    'Configuration', 'ActionInputMapping', 'ActionOutputMapping', 'TimeoutSeconds', 'RetryCount', 'OnErrorBehavior',
    'PositionX', 'PositionY', 'Width', 'Height',
];

/** Compiles the enrollment's Flow agent and submits it as a durable graph. */
export class FlowAgentEnrollmentGraphStarter implements WorkflowEnrollmentGraphStarter {
    public async StartEnrollmentGraph(request: WorkflowEnrollmentGraphStartRequest): Promise<WorkflowEnrollmentGraphStartResult> {
        try {
            const spec = await this.compile(request);
            if (typeof spec === 'string') return { Success: false, ErrorMessage: spec };
            const submitted = await new TaskGraphService().Submit(spec, {
                EnvironmentID: MJEnvironmentEntityExtended.DefaultEnvironmentID,
                ContextUser: request.ContextUser,
                Provider: request.Provider,
            });
            return submitted.Success && submitted.ParentTaskID
                ? { Success: true, RootTaskID: submitted.ParentTaskID }
                : { Success: false, ErrorMessage: submitted.ErrorMessage ?? 'Graph submission returned no root task.' };
        } catch (e) {
            return { Success: false, ErrorMessage: e instanceof Error ? e.message : String(e) };
        }
    }

    /** Builds the spec, or returns an author-facing error message. */
    private async compile(request: WorkflowEnrollmentGraphStartRequest): Promise<TaskGraphSpec | string> {
        const { Enrollment: enrollment, Provider: provider, ContextUser: user } = request;
        const rv = RunView.FromMetadataProvider(provider);
        const [agentRes, stepRes] = await Promise.all([
            rv.RunView<Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Isolation'>>(
                { EntityName: 'MJ: AI Agents', ExtraFilter: `ID='${enrollment.AgentID}'`, Fields: ['ID', 'Name', 'Isolation'], ResultType: 'simple' },
                user,
            ),
            rv.RunView<FlowCompilerStep>(
                { EntityName: 'MJ: AI Agent Steps', ExtraFilter: `AgentID='${enrollment.AgentID}'`, Fields: STEP_FIELDS, ResultType: 'simple', BypassCache: true },
                user,
            ),
        ]);
        const agent = agentRes.Results?.[0];
        if (!agent) return `Flow agent ${enrollment.AgentID} was not found.`;
        const steps = stepRes.Results ?? [];
        if (steps.length === 0) return `Flow agent '${agent.Name}' has no steps to run.`;

        const [paths, names] = await Promise.all([this.loadPaths(rv, steps, user), this.loadNames(rv, steps, user)]);
        const compiled = CompileFlowToTaskGraph(steps, paths, {
            WorkflowName: agent.Name,
            Reasoning: `Workflow enrollment ${enrollment.ID} for record ${enrollment.SubjectRecordID}.`,
            Isolation: agent.Isolation,
            ResolveAgentName: (id) => names.Get(id) ?? null,
            ResolveActionName: (id) => names.Get(id) ?? null,
            ResolvePromptName: (id) => names.Get(id) ?? null,
            TraversalMode: 'sequential',
        });
        if (!compiled.Success || !compiled.Spec) return compiled.Errors.map((e) => `[${e.Code}] ${e.Message}`).join('\n') || 'Flow did not compile.';
        return WithEnrollmentInputs(compiled.Spec, request);
    }

    private async loadPaths(rv: RunView, steps: FlowCompilerStep[], user: UserInfo): Promise<FlowCompilerPath[]> {
        const ids = steps.map((s) => `'${EscapeSQLString(s.ID)}'`).join(',');
        const result = await rv.RunView<FlowCompilerPath>(
            {
                EntityName: 'MJ: AI Agent Step Paths',
                ExtraFilter: `OriginStepID IN (${ids})`,
                Fields: ['ID', 'OriginStepID', 'DestinationStepID', 'Condition', 'Priority', 'PathPoints'] satisfies Array<keyof MJAIAgentStepPathEntity>,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        return result.Results ?? [];
    }

    /** One lookup per referenced entity type, merged into a single ID → name map. */
    private async loadNames(rv: RunView, steps: FlowCompilerStep[], user: UserInfo): Promise<UUIDMap<string>> {
        const pick = (field: 'ActionID' | 'SubAgentID' | 'PromptID'): string[] =>
            steps.map((s) => s[field]).filter((id): id is string => !!id);
        const lookups: Array<{ entity: string; ids: string[] }> = [
            { entity: 'MJ: Actions', ids: pick('ActionID') },
            { entity: 'MJ: AI Agents', ids: pick('SubAgentID') },
            { entity: 'MJ: AI Prompts', ids: pick('PromptID') },
        ].filter((l) => l.ids.length > 0);
        const names = new UUIDMap<string>();
        if (lookups.length === 0) return names;
        const params: RunViewParams[] = lookups.map((l) => ({
            EntityName: l.entity,
            ExtraFilter: `ID IN (${l.ids.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`, // pk-filter-ok: l.entity is always one of three MJ core entities keyed by ID (MJ: Actions / AI Agents / AI Prompts)
            Fields: ['ID', 'Name'],
            ResultType: 'simple',
        }));
        for (const res of await rv.RunViews<NamedRow>(params, user)) {
            for (const row of res.Results ?? []) names.Set(row.ID, row.Name);
        }
        return names;
    }
}

/**
 * Stamps the enrollment's subject and inputs onto every root node and makes the graph durable with
 * no conversational continuation (a journey has no conversation to answer). Exported for tests.
 */
export function WithEnrollmentInputs(spec: TaskGraphSpec, request: Pick<WorkflowEnrollmentGraphStartRequest, 'Enrollment' | 'ContextInputs'>): TaskGraphSpec {
    const e = request.Enrollment;
    const enrollmentInput = {
        EnrollmentID: e.ID,
        AgentID: e.AgentID,
        SubjectEntityID: e.SubjectEntityID,
        SubjectRecordID: e.SubjectRecordID,
        EnrollmentSource: e.EnrollmentSource,
        SourceListID: e.SourceListID,
    };
    return {
        ...spec,
        durable: true,
        continuation: 'none',
        tasks: spec.tasks.map((node) =>
            (node.dependsOn ?? []).length === 0
                ? { ...node, inputPayload: { ...(node.inputPayload ?? {}), ...request.ContextInputs, WorkflowEnrollment: enrollmentInput } }
                : node,
        ),
    };
}
