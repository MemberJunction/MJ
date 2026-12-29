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
 * **Authorization belongs to the requester.** `request.ContextUser` is the ORIGINATING principal of
 * the enrollment (never the worker's system user): the agent and its steps are read as that user,
 * the agent must be an `Active` agent of type `Flow` that the user may `run`, and
 * `TaskGraphService.Submit` authorizes every agent/action/prompt node against — and records graph
 * ownership as — that user, while doing its own internal persistence with the service identity.
 *
 * **A host that suppressed graph submission never starts one.** `MJ_DISABLE_TASK_GRAPH_DISPATCHER=1`
 * turns submission off process-wide (`SuppressTaskGraphSubmission`) so the host neither accepts nor
 * runs graphs. The generic submitter seam honors that by handing out no submitter; this starter calls
 * `TaskGraphService.Submit` DIRECTLY, so it checks the same switch itself and refuses — RETRYABLY,
 * because a host on the same database that does dispatch can take the redelivery. (The check is not
 * pushed into `TaskGraphService.Submit` for every caller: the integration suite drives its own
 * dispatcher through a server that runs with the flag set, and relies on that server still accepting
 * graphs through its operations.)
 *
 * **Failures say whether retrying helps.** An author/permission problem (agent missing, inactive, not
 * a Flow, no steps, does not compile, not runnable by the requester) is `Retryable: false`; a read
 * that FAILED (as opposed to returning nothing) throws, which the worker treats as retryable — a
 * failed path lookup must never compile and submit a truncated flow.
 *
 * @module @memberjunction/task-graph
 */
import { type IMetadataProvider, RunView, type RunViewParams, type RunViewResult, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentEntity, MJAIAgentStepPathEntity } from '@memberjunction/core-entities';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJEnvironmentEntityExtended } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    CompileFlowToTaskGraph,
    TaskGraphSubmissionSuppressedBecause,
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

/** The agent type name the enrollment journey must have — only Flow agents compile to a task graph. */
export const ENROLLMENT_AGENT_TYPE = 'Flow';

type AgentRow = Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Isolation' | 'Status' | 'Type'>;

/** Throws when a read FAILED — an empty result and a failed query must never look alike here. */
function requireSuccess<T>(result: RunViewResult<T>, what: string): T[] {
    if (!result.Success) throw new Error(`Reading ${what} failed: ${result.ErrorMessage ?? 'unknown error'}`);
    return result.Results ?? [];
}

/** Compiles the enrollment's Flow agent and submits it as a durable graph. */
export class FlowAgentEnrollmentGraphStarter implements WorkflowEnrollmentGraphStarter {
    public async StartEnrollmentGraph(request: WorkflowEnrollmentGraphStartRequest): Promise<WorkflowEnrollmentGraphStartResult> {
        const suppressed = TaskGraphSubmissionSuppressedBecause();
        if (suppressed) {
            return { Success: false, ErrorMessage: `Task-graph submission is suppressed on this host (${suppressed}); the journey was not started.`, Retryable: true };
        }
        try {
            const spec = await this.compile(request);
            if (typeof spec === 'string') return { Success: false, ErrorMessage: spec, Retryable: false };
            const submitted = await new TaskGraphService().Submit(spec, {
                EnvironmentID: MJEnvironmentEntityExtended.DefaultEnvironmentID,
                ContextUser: request.ContextUser,
                Provider: request.Provider,
            });
            return submitted.Success && submitted.ParentTaskID
                ? { Success: true, RootTaskID: submitted.ParentTaskID }
                : { Success: false, ErrorMessage: submitted.ErrorMessage ?? 'Graph submission returned no root task.', Retryable: true };
        } catch (e) {
            return { Success: false, ErrorMessage: e instanceof Error ? e.message : String(e), Retryable: true };
        }
    }

    /** Builds the spec, or returns an author-facing (permanent) error message. Throws on a failed read. */
    private async compile(request: WorkflowEnrollmentGraphStartRequest): Promise<TaskGraphSpec | string> {
        const { Enrollment: enrollment, Provider: provider, ContextUser: user } = request;
        const rv = RunView.FromMetadataProvider(provider);
        const [agentRes, stepRes] = await Promise.all([
            rv.RunView<AgentRow>(
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `ID='${EscapeSQLString(enrollment.AgentID)}'`,
                    Fields: ['ID', 'Name', 'Isolation', 'Status', 'Type'],
                    ResultType: 'simple',
                    BypassCache: true,
                },
                user,
            ),
            rv.RunView<FlowCompilerStep>(
                { EntityName: 'MJ: AI Agent Steps', ExtraFilter: `AgentID='${EscapeSQLString(enrollment.AgentID)}'`, Fields: STEP_FIELDS, ResultType: 'simple', BypassCache: true },
                user,
            ),
        ]);
        const agent = requireSuccess(agentRes, `Flow agent ${enrollment.AgentID}`)[0];
        if (!agent) return `Flow agent ${enrollment.AgentID} was not found.`;
        const agentProblem = await AgentRunProblem(agent, user);
        if (agentProblem) return agentProblem;
        const steps = requireSuccess(stepRes, `steps of agent '${agent.Name}'`);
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
        return requireSuccess(result, 'Flow step paths');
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
        const results = await rv.RunViews<NamedRow>(params, user);
        lookups.forEach((lookup, i) => {
            const res = results[i];
            if (!res) throw new Error(`Reading ${lookup.entity} names failed: no result returned.`);
            for (const row of requireSuccess(res, `${lookup.entity} names`)) names.Set(row.ID, row.Name);
        });
        return names;
    }
}

/**
 * The enrollment's agent-run authorization check, distinguishing "denied" from "could not decide".
 *
 * `AIAgentPermissionHelper.HasPermission` fails closed by converting ANY error — including a
 * transient failure to load the permission cache — into "denied". For an interactive request that
 * is right; for an enrollment it is wrong, because the worker dead-letters a denial permanently, so
 * one database blip would discard valid work on its first attempt. Here a load failure, or an agent
 * the (freshly loaded) cache does not know yet, THROWS — which the worker retries — and only a
 * successfully computed denial returns `false`. The decision itself is the helper's own
 * `ComputeEffectivePermissionsSync` (RBAC matrix + ancestor `CanRun` invariant), so the semantics
 * cannot drift.
 */
export class EnrollmentAgentPermissions {
    /** `true` / `false` = the user may / may not run the agent. Throws when that cannot be decided. */
    public static async CanRun(agentID: string, user: UserInfo): Promise<boolean> {
        await AIEngineBase.Instance.Config(false, user);
        const agents = AIEngineBase.Instance.Agents;
        const agent = agents.find((a) => UUIDsEqual(a.ID, agentID));
        if (!agent) {
            throw new Error(`Agent ${agentID} is not in the AI metadata cache yet, so its run permission cannot be evaluated (transient).`);
        }
        return AIAgentPermissionHelper.ComputeEffectivePermissionsSync(agent, agents, AIEngineBase.Instance.AgentPermissions, user).canRun;
    }
}

/**
 * Why `user` may not start a journey on `agent`, or `null` when they may: the agent must be `Active`,
 * of type {@link ENROLLMENT_AGENT_TYPE}, and runnable by the user. THROWS (retryable) when the run
 * permission cannot be evaluated — see {@link EnrollmentAgentPermissions}. Exported for tests.
 */
export async function AgentRunProblem(agent: AgentRow, user: UserInfo): Promise<string | null> {
    if (agent.Status !== 'Active') return `Agent '${agent.Name}' is ${agent.Status}, not Active; it cannot start a workflow.`;
    if ((agent.Type ?? '').trim().toLowerCase() !== ENROLLMENT_AGENT_TYPE.toLowerCase()) {
        return `Agent '${agent.Name}' is a ${agent.Type ?? 'untyped'} agent, not a ${ENROLLMENT_AGENT_TYPE} agent; only Flow agents run enrollments.`;
    }
    if (!(await EnrollmentAgentPermissions.CanRun(agent.ID, user))) {
        return `User ${user.Email ?? user.ID} may not run agent '${agent.Name}'.`;
    }
    return null;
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
