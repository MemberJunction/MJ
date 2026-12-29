import { createHash } from 'node:crypto';
import { CompileAndValidateFlowAgent, ComputeFlowDefinitionSha256, ResolvePinnedFlowDefinition } from '@memberjunction/ai-agents';
import { AIEngine } from '@memberjunction/aiengine';
import { ConfigOf } from '@memberjunction/ai-core-plus';
import { BindChildAssignmentRun } from './child-assignment';
import type { FlowSubGraphReference, TaskGraphSpec, TaskSecurityEnvelope } from '@memberjunction/ai-core-plus';
import { AssertRunViewNotTruncated, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { TaskStepConfiguration } from './decision-node';
import { ParseTaskGraphParentMetadata, TaskGraphService, type TaskGraphSubmitContext } from './TaskGraphService';
import { UpstreamCarriesTaint } from './task-security';
import type { TaskAgentRunResult, TaskGraphWorkflowBudgetContext } from './types';

export interface ChildFlowRequest {
    Step: MJTaskEntity;
    Reference: FlowSubGraphReference;
    Iteration: number;
    Input: Record<string, unknown>;
    Provider: IMetadataProvider;
    User: UserInfo;
    RuntimeUser: UserInfo;
    Envelope?: TaskSecurityEnvelope;
    Budget?: TaskGraphWorkflowBudgetContext;
    SpentUsd?: number;
    BatchSize?: number;
}

export type ChildFlowOutcome = TaskAgentRunResult & { WaitingForChild?: boolean; ChildGraphRootTaskID?: string };

/** A UUIDv8 for a single step and iteration. The root PK is the database uniqueness guard, even across workers. */
export function ChildFlowRootID(stepID: string, iteration: number): string {
    const bytes = createHash('sha256').update(`mj:child-flow:${stepID.toLowerCase()}:${iteration}`).digest();
    bytes[6] = 0x80 | (bytes[6] & 0x0f);
    bytes[8] = 0x80 | (bytes[8] & 0x3f);
    const hex = bytes.toString('hex');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}

/** No worker remains occupied while the child is waiting for a person or external signal. */
export async function AdvanceChildFlow(request: ChildFlowRequest): Promise<ChildFlowOutcome> {
    try {
        const { Step, Reference, Iteration, User } = request;
        if (!IsValidUUID(Step.ID) || !IsValidUUID(Step.ParentID) || !UUIDsEqual(Step.AgentID, Reference.flowAgentId)) {
            throw new Error('Child flow does not match its persisted step.');
        }
        const id = ChildFlowRootID(Step.ID, Iteration);
        const rows = await readTasks(request, `ID IN ('${Step.ParentID}','${id}')`);
        const parent = rows.find((row) => UUIDsEqual(row.ID, Step.ParentID));
        const root = rows.find((row) => UUIDsEqual(row.ID, id));
        const meta = ParseTaskGraphParentMetadata(parent?.InputPayload);
        if (!parent || !UUIDsEqual(meta.submittedByUserID, User.ID)) throw new Error('Child flow requires its submitting user.');
        if (!root) return await submitChild(request, parent, id);
        const child = ParseTaskGraphParentMetadata(root.InputPayload);
        if (!UUIDsEqual(root.TypeID, parent.TypeID) || root.ParentID || !UUIDsEqual(child.submittedByUserID, User.ID) ||
            !UUIDsEqual(child.templateRef?.flowAgentId, Step.AgentID) ||
            root.CorrelationKey !== `child:${Step.ID.toLowerCase()}:${Iteration}` ||
            (Reference.definitionSha256 && child.templateRef?.specSha256 !== Reference.definitionSha256)) {
            throw new Error('Child flow identity or release pin mismatch.');
        }
        if (root.Status === 'In Progress' || root.Status === 'Pending') return waiting(id);
        return await readOutcome(request, root);
    } catch (error) {
        return { Success: false, ErrorMessage: error instanceof Error ? error.message : String(error), IsOutputTainted: true };
    }
}

async function readTasks(request: ChildFlowRequest, filter: string): Promise<MJTaskEntity[]> {
    const rows = await RunView.FromMetadataProvider(request.Provider).RunView<MJTaskEntity>({
        EntityName: 'MJ: Tasks', ExtraFilter: filter, ResultType: 'entity_object', BypassCache: true, IgnoreMaxRows: true,
    }, request.RuntimeUser);
    return AssertRunViewNotTruncated(rows, { EntityName: 'MJ: Tasks', OperationName: 'AdvanceChildFlow' });
}

function waiting(id: string): ChildFlowOutcome {
    return { Success: false, WaitingForChild: true, ChildGraphRootTaskID: id };
}

// Reconstruct on each dispatch, including after restart. The ancestor run authorizes
// assignment only. Writing that ID to a child graph would alias its cost and lifecycle.
export async function ResolveChildAssignmentRun(request: ChildFlowRequest, parent: MJTaskEntity): Promise<string | undefined> {
    const seen = new Set<string>();
    let stepID = request.Step.ID;
    let agentID = request.Reference.flowAgentId;
    if (!IsValidUUID(stepID) || !IsValidUUID(parent.ID) || !UUIDsEqual(request.Step.ParentID, parent.ID)) {
        throw new Error('Invalid child assignment lineage.');
    }
    let [step] = await readTasks(request, `ID='${stepID}'`);
    let graph = parent;
    while (!seen.has(graph.ID.toLowerCase())) {
        seen.add(graph.ID.toLowerCase());
        const meta = ParseTaskGraphParentMetadata(graph.InputPayload);
        if (graph.ParentID || !UUIDsEqual(graph.EnvironmentID, parent.EnvironmentID) || !UUIDsEqual(graph.TypeID, parent.TypeID) ||
            !UUIDsEqual(meta.submittedByUserID, request.User.ID) || !step || !UUIDsEqual(step.ID, stepID) ||
            !UUIDsEqual(step.EnvironmentID, graph.EnvironmentID) || !UUIDsEqual(step.ParentID, graph.ID) || !UUIDsEqual(step.AgentID, agentID)) break;
        if (!graph.CorrelationKey?.startsWith('child:')) {
            if (!graph.AgentRunID && !meta.submittedByAgentRunID) return undefined;
            if (IsValidUUID(graph.AgentRunID) && UUIDsEqual(graph.AgentRunID, meta.submittedByAgentRunID)) return graph.AgentRunID!;
            break;
        }
        const link = /^child:([a-f0-9-]+):(0|[1-9][0-9]*)$/.exec(graph.CorrelationKey);
        if (!link || !IsValidUUID(link[1]) || !Number.isSafeInteger(Number(link[2])) ||
            !UUIDsEqual(ChildFlowRootID(link[1], Number(link[2])), graph.ID) || graph.AgentRunID ||
            meta.submittedByAgentRunID || !meta.templateRef?.flowAgentId) break;
        stepID = link[1];
        agentID = meta.templateRef.flowAgentId;
        const [caller] = await readTasks(request, `ID='${stepID}'`);
        if (!caller || !IsValidUUID(caller.ParentID)) break;
        const [ancestor] = await readTasks(request, `ID='${caller.ParentID}'`);
        if (!ancestor || !UUIDsEqual(ancestor.ID, caller.ParentID)) break;
        step = caller;
        graph = ancestor;
    }
    throw new Error('Could not verify the child assignment lineage.');
}

async function submitChild(request: ChildFlowRequest, parent: MJTaskEntity, id: string): Promise<ChildFlowOutcome> {
    const { Step, Reference, User, Provider, Iteration, Envelope, Input } = request;
    const meta = ParseTaskGraphParentMetadata(parent.InputPayload);
    const agent = AIEngine.Instance.Agents.find((a) => UUIDsEqual(a.ID, Reference.flowAgentId));
    if (!agent || agent.Status !== 'Active' || agent.Type !== 'Flow' || !(await AIEngine.Instance.CanUserRunAgent(agent.ID, User))) {
        throw new Error('Child flow is unavailable or not authorized.');
    }
    const hierarchy = meta.parentAgentHierarchy ?? [];
    if (UUIDsEqual(meta.submittedByAgentID, agent.ID) || hierarchy.some((name) => name.toLowerCase() === agent.Name.toLowerCase())) {
        throw new Error('Recursive child flow invocation refused.');
    }
    const release = meta.templateRef?.releaseId;
    if (release && !Reference.definitionSha256) throw new Error('A released workflow requires pinned child flows.');
    const compiled = release
        ? { Spec: await ResolvePinnedFlowDefinition({
            ...meta.templateRef!, flowAgentId: agent.ID, specSha256: Reference.definitionSha256!,
        }, Provider, User) }
        : CompileAndValidateFlowAgent(agent.ID, agent.Name, agent.Description ?? undefined, agent.Isolation);
    if ('ErrorMessage' in compiled) throw new Error(compiled.ErrorMessage);
    const digest = ComputeFlowDefinitionSha256(compiled.Spec);
    if (Reference.definitionSha256 && Reference.definitionSha256 !== digest) throw new Error('Child flow definition has changed.');
    const spec: TaskGraphSpec = {
        ...compiled.Spec, continuation: 'none', templateRef: { ...meta.templateRef, flowAgentId: agent.ID, specSha256: digest },
        tasks: compiled.Spec.tasks.map((t) => t.dependsOn.length ? t : { ...t, inputPayload: { ...Input, ...t.inputPayload } }),
    };
    const context: TaskGraphSubmitContext = {
        EnvironmentID: parent.EnvironmentID, Provider, ContextUser: User, AgentID: agent.ID, SecurityEnvelope: Envelope,
        ParentAgentHierarchy: [...hierarchy, agent.Name], ReinvokeDepth: meta.reinvokeDepth + 1,
        Invocation: { Data: Input, Context: meta.invocation?.context }, UserPolicyLimitsOverride: meta.userPolicyLimitsOverride,
        ChildGraph: { RootID: id, StepID: Step.ID, Iteration }, WorkflowBudget: childBudget(request, spec),
        Isolation: meta.isolation, RoutineID: meta.routineID,
    };
    if (spec.tasks.some(node => {
        const assignee = ConfigOf(node, 'Human')?.assignToUserID;
        return assignee && !UUIDsEqual(assignee, User.ID);
    })) BindChildAssignmentRun(context.ChildGraph!, await ResolveChildAssignmentRun(request, parent));
    const service = new TaskGraphService();
    const result = await service.Submit(spec, context);
    if (!result.Success) {
        // A concurrent claim may have inserted this same root. Recheck ownership on the next pass.
        if ((await readTasks(request, `ID='${id}'`)).length) return waiting(id);
        throw new Error(result.ErrorMessage ?? 'Could not start child flow.');
    }
    // A cancellation that beat the insert could not have found this root on its cascade.
    const [latest] = await readTasks(request, `ID='${Step.ID}'`);
    if (!latest || latest.Status === 'Cancelled') {
        const cancelled = await service.Cancel(id, context);
        if (!cancelled.Success) throw new Error(cancelled.ErrorMessage);
        throw new Error('Parent step cancelled.');
    }
    return waiting(id);
}

function childBudget(request: ChildFlowRequest, spec: TaskGraphSpec): TaskGraphSubmitContext['WorkflowBudget'] {
    const policy = (request.Step.ConfigurationObject as TaskStepConfiguration | null)?.policy;
    const minimum = (...values: (number | undefined)[]) => {
        const limits = values.filter((v): v is number => v != null);
        return limits.length ? Math.min(...limits) : undefined;
    };
    const remaining = minimum(request.Budget?.RemainingCostUsd, policy?.maxCostUsd);
    const cost = minimum(spec.workflowBudget?.MaxCostUsd, remaining == null ? undefined : (remaining - (request.SpentUsd ?? 0)) / (request.BatchSize ?? 1));
    const time = minimum(spec.workflowBudget?.MaxWallClockMs, request.Budget?.RemainingWallClockMs);
    if ((cost != null && cost <= 0) || (time != null && time <= 0)) throw new Error('Child flow budget exhausted.');
    return { MaxCostUsd: cost, MaxWallClockMs: time };
}

async function readOutcome(request: ChildFlowRequest, root: MJTaskEntity): Promise<ChildFlowOutcome> {
    const tasks = await readTasks(request, `ParentID='${root.ID}'`);
    if (!tasks.length) throw new Error('Child flow has no results.');
    let cost = 0, tokens = 0, tainted = request.Envelope?.IsRunTainted === true;
    let output: Record<string, unknown> = {};
    const config = (row: MJTaskEntity) => row.ConfigurationObject as TaskStepConfiguration | null;
    // sequence is the topological rank assigned by persistChildren. Break parallel ties by
    // authored step key, never by randomly allocated task IDs or database return order.
    const rank = (row: MJTaskEntity) => config(row)?.sequence ?? 0;
    const key = (row: MJTaskEntity) => config(row)?.stepId ?? '';
    for (const row of tasks.sort((a, b) => rank(a) - rank(b) || key(a).localeCompare(key(b)))) {
        const settings = config(row);
        cost += settings?.runtime?.governanceCostUsd ?? 0;
        tokens += settings?.runtime?.governanceTokensUsed ?? 0;
        if (row.Status !== 'Complete' || !row.OutputPayload || settings?.isFinallyStep || row.CompensatesTaskID) continue;
        tainted ||= UpstreamCarriesTaint(row, tainted);
        const value: object | null = JSON.parse(row.OutputPayload);
        if (value && typeof value === 'object' && !Array.isArray(value)) output = { ...output, ...value };
    }
    return {
        ChildGraphRootTaskID: root.ID, Success: root.Status === 'Complete', CostUsd: cost, TokensUsed: tokens,
        Output: output, IsOutputTainted: tainted,
        ErrorMessage: root.Status === 'Complete' ? undefined : `Child flow ended ${root.Status}.`,
    };
}
