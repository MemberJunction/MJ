/**
 * @fileoverview Pure validation of a submitted task graph.
 *
 * Kept free of database access on purpose so it runs identically in three places: inside the agent
 * loop (where a failure becomes a retry corrective rather than an exception), inside
 * `TaskGraphService.Submit` as the server-side source of truth, and in unit tests without a
 * database. Agent-name resolution is the one check that genuinely needs the database, so it lives
 * in the service rather than here.
 *
 * Every check returns ALL failures rather than throwing on the first — a producer fixing a
 * malformed graph should see every problem at once, not discover them one round-trip at a time.
 *
 * @module @memberjunction/ai-core-plus
 */
import { SafeExpressionEvaluator } from '@memberjunction/global';
import type { ForEachOperation } from '../foreach-operation';
import type { WhileOperation } from '../while-operation';
import { CONDITION_ROOTS, LoopStepReferencesIn, UnknownConditionRoots } from './condition-roots';
import {
    DecisionChoiceTestOf,
    DecisionReferencesIn,
    DecisionsReadAsProperty,
    DecisionValueComparisonsIn,
    type DecisionReference,
} from './decision-conditions';
import {
    ComputeCertainlyRun,
    ComputeDownstream,
    ComputeUpstream,
    DetectCycle,
    type RoutedTaskGraphEdge,
    type TaskGraphEdge,
    type TaskGraphNode,
} from '@memberjunction/graph';
import { IsTaskGraphIsolationLevel, TASK_GRAPH_ISOLATION_LEVELS } from '@memberjunction/core';
import {
    ConfigOf,
    DECISION_ANSWER_FIELDS,
    GetMaxTasksPerGraph,
    MAX_TASKS_PER_GRAPH,
    TaskGraphSpec,
    TaskGraphSpecNode,
    TaskGraphValidationError,
    TaskGraphValidationOptions,
    TaskGraphValidationResult,
    NormalizeDependency,
    type TaskGraphDecisionQuestion,
    type TaskGraphNodeConfigMap,
    type TaskGraphNodeKind,
} from './task-graph-spec';

/**
 * One evaluator for the whole module — it caches compiled expressions, and validation is the one
 * caller that sees the same conditions repeatedly (every save of the same workflow).
 */
const CONDITION_SYNTAX = new SafeExpressionEvaluator();

/**
 * True when this build knows how to configure `kind`.
 *
 * Read off {@link REQUIRED_CONFIG_FIELDS}, which is typed `Record<TaskGraphNodeKind, …>` and so
 * cannot compile without an entry for every kind. This used to be a separate hand-written list whose
 * comment claimed it was derived from that map; it was not, and adding the `Wait` kind left it behind,
 * so every Wait step was refused as an unknown kind.
 */
function isKnownKind(kind: unknown): kind is TaskGraphNodeKind {
    return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(REQUIRED_CONFIG_FIELDS, kind);
}

/** A graph's Decision steps by `tempId`, with their configuration already narrowed. */
type DecisionSteps = ReadonlyMap<string, { Name: string; Config: TaskGraphNodeConfigMap['Decision'] }>;

/** Where a condition sits, for messages that name it the way its author would. */
type ConditionSite = {
    Label: string;
    Where: string;
    TempId: string;
    /** A While loop's condition, which is evaluated per iteration and has no `decisions` root. */
    IsLoopCondition: boolean;
    /** For an edge condition, the step the edge leaves: its condition is decided when that step finishes. */
    Origin?: string;
};

/**
 * Where the steps sit relative to one another, which is what decides whether a decision a condition
 * reads can have answered by the time the condition is decided. Computed once per graph, lazily.
 */
type StepOrder = {
    /** The steps certain to have run whenever this one has, itself included; `null` in a cyclic graph. */
    CertainBy(tempId: string): ReadonlySet<string> | null;
    /** Every step that depends on this one, directly or not. */
    Downstream(tempId: string): ReadonlySet<string>;
    /** Every step this one depends on, directly or not. */
    Upstream(tempId: string): ReadonlySet<string>;
};

/** What checking a condition's decision references needs to know about the graph. */
type DecisionContext = {
    Steps: DecisionSteps;
    Order: StepOrder;
    NameOf: (tempId: string) => string;
};

/** The graph's step order, from its dependencies. An edge with a condition or an exclusive group can be cut. */
function buildStepOrder(tasks: readonly TaskGraphSpecNode[]): StepOrder {
    const ids = tasks.map((t) => t.tempId).filter((id): id is string => !!id);
    const known = new Set(ids);
    const edges: RoutedTaskGraphEdge[] = tasks.flatMap((t) =>
        (t.dependsOn ?? [])
            .map(NormalizeDependency)
            .filter((d) => known.has(d.tempId) && d.tempId !== t.tempId)
            .map((d) => ({
                taskId: t.tempId,
                dependsOnTaskId: d.tempId,
                dependencyType: d.dependencyType,
                mayBeCut: !!d.condition?.trim() || !!d.exclusiveGroup,
            })),
    );

    let certain: Map<string, ReadonlySet<string>> | null | undefined;
    const downstream = new Map<string, ReadonlySet<string>>();
    const upstream = new Map<string, ReadonlySet<string>>();
    const cached = (cache: Map<string, ReadonlySet<string>>, id: string, compute: () => ReadonlySet<string>): ReadonlySet<string> => {
        const hit = cache.get(id);
        if (hit) return hit;
        const value = compute();
        cache.set(id, value);
        return value;
    };
    return {
        CertainBy: (id) => {
            if (certain === undefined) certain = ComputeCertainlyRun(ids, edges);
            return certain?.get(id) ?? null;
        },
        Downstream: (id) => cached(downstream, id, () => ComputeDownstream(id, edges)),
        Upstream: (id) => cached(upstream, id, () => ComputeUpstream(id, edges)),
    };
}

/**
 * Refuses an edge condition that cannot parse, at the door.
 *
 * **Syntax only.** An unknown identifier PASSES: the condition envelope is genuinely dynamic
 * (`payload`, `stepResult`, `flowContext`, `data`, `context`), and refusing on identifiers would
 * encode a scope contract here that the runtime may widen later. `payload.x.y` and
 * `payload.title.includes('x')` pass for the same reason — whether they resolve is a question about
 * a run that has not happened yet. `payload.x >` and `foo(` do not pass, because no run makes those
 * mean anything.
 *
 * **Why refuse at all, now that an unevaluable condition HOLDS rather than opening the gate.**
 * P2 made the failure safe; this makes it legible. A typo used to execute the step it was guarding;
 * it now stalls the branch instead — better, but the author still finds out by reading server logs
 * for a graph that silently stopped. Refusing at authoring time, naming the step and quoting the
 * condition, turns that into a sentence.
 *
 * **This can newly refuse a workflow that saved yesterday.** A step whose condition never parsed has
 * been failing at runtime all along; the change is only that the failure now arrives at save time,
 * which is why the message has to carry enough to explain itself to someone who was editing an
 * unrelated step in an old flow.
 */
function checkConditionSyntax(
    task: TaskGraphSpecNode,
    decisions: DecisionContext,
    errors: TaskGraphValidationError[],
): void {
    // C7: name steps the way their author does. On the compiled-flow path `tempId` is a UUID, and a
    // message reading `Task "9f1c2d33-…" has a condition on its dependency "4a7b0e91-…"` is illegible
    // in exactly the place it has to explain itself — to somebody editing an unrelated step in an
    // old flow who has just been told their save failed.
    const label = task.name?.trim() || task.tempId;
    const nameOf = decisions.NameOf;
    const report = (where: string, condition: string, origin?: string): void => {
        const verdict = CONDITION_SYNTAX.validateSyntax(condition);
        // Undecidable means this host cannot compile at all (a strict CSP) — not that the condition
        // is wrong. Refusing then would reject every condition in the browser while the same spec
        // validated fine on the server.
        if (!verdict.Valid && !verdict.Undecidable) {
            errors.push({
                Code: 'InvalidCondition',
                Message: `Task "${label}" has ${where} that cannot be parsed: ${verdict.Error}. `
                    + `The condition was: ${condition}`,
                TempId: task.tempId,
            });
            return;
        }

        // UNKNOWN ROOTS ARE DECIDABLE NOW, and leaving them to run time earns a permanent stall.
        // Data absence reads as a false verdict since R2-3, so an unknown root is the one remaining
        // way a condition holds a branch forever — on a terminal origin whose output can never
        // change, the identical evaluation repeats until somebody reads a server log. The envelope
        // is a closed set defined in code; this is the same knowledge, applied one step earlier.
        const unknown = UnknownConditionRoots(condition);
        if (unknown.length > 0) {
            errors.push({
                Code: 'InvalidCondition',
                Message: `Task "${label}" has ${where} referring to ${unknown.map((u) => `"${u}"`).join(' and ')}, `
                    + `which a condition cannot see. Available: ${[...CONDITION_ROOTS].sort().join(', ')}. `
                    + `The condition was: ${condition}`,
                TempId: task.tempId,
            });
        }

        // A DECISION REFERENCE IS DECIDABLE NOW TOO. The graph's Decision steps and their questions
        // are all in the spec, so `decisions.triage.intnet.value` is a typo we can name at the door
        // rather than an answer that never arrives and holds the branch forever.
        checkDecisionReferences(
            condition,
            { Label: label, Where: where, TempId: task.tempId, IsLoopCondition: origin === undefined, Origin: origin },
            decisions,
            errors,
        );
    };

    for (const raw of task.dependsOn ?? []) {
        const dep = NormalizeDependency(raw);
        if (dep.condition?.trim()) report(`a condition on its dependency "${nameOf(dep.tempId)}"`, dep.condition, dep.tempId);
    }

    // A While step's loop condition is the same grammar evaluated by the same evaluator, and a typo
    // there fails the task on iteration one — louder than a held edge, but still only after the run
    // has started and only for whoever reads the error.
    if (task.kind === 'While') {
        const loopCondition = (task.configuration as { condition?: unknown } | undefined)?.condition;
        if (typeof loopCondition === 'string' && loopCondition.trim()) {
            report('a loop condition', loopCondition);
        }
    }
}

/**
 * Refuses a condition that reads a decision the graph does not make, or cannot have made in time.
 *
 * Every way to be wrong here is answerable from the spec alone:
 *
 * - a use of `decisions` that names no step and question;
 * - a step that is not a Decision step in this graph, a question that step does not ask, or an
 *   answer field that question's kind does not have — which would read `undefined` and turn every
 *   comparison into a silent `false`;
 * - a Choice compared with a value that is not one of its options, which can never match;
 * - a decision that cannot have answered by the time the edge is decided — the edge's own target, a
 *   step after it, or one on a branch that may be skipped. The edge would hold waiting for it, and
 *   the graph would stall forever;
 * - an answer read through a step's OUTPUT (`payload.decisions…`) rather than the root. That copy is
 *   for later steps to read, and a condition reading it is never held: a below-threshold answer is
 *   missing from it, and a missing answer reads as `false`.
 *
 * A loop condition may not read `decisions` at all. It is evaluated between iterations against the
 * loop's own payload, where there is no `decisions` root, and none of the hold rules apply there.
 */
function checkDecisionReferences(
    condition: string,
    site: ConditionSite,
    decisions: DecisionContext,
    errors: TaskGraphValidationError[],
): void {
    const scan = DecisionReferencesIn(condition);
    const refuse = (problem: string): void => {
        errors.push({
            Code: 'InvalidCondition',
            Message: `Task "${site.Label}" has ${site.Where} that ${problem}. The condition was: ${condition}`,
            TempId: site.TempId,
        });
    };

    // Only where a Decision step exists can a `decisions` property be one's answers; elsewhere it is
    // an ordinary payload field, and refusing it would reject workflows that have nothing to do with
    // decisions.
    if (decisions.Steps.size > 0) {
        for (const read of new Set(DecisionsReadAsProperty(condition))) {
            refuse(site.IsLoopCondition
                ? `reads Decision answers through "${read}". Only an edge condition can read a Decision step's answers, `
                    + 'through the decisions root; route on the decision with a conditional dependency instead'
                : `reads Decision answers through "${read}", a copy a condition cannot hold on: an answer below its `
                    + 'minConfidence, or from a failed call, is missing there and reads as false. '
                    + 'Read it through the decisions root instead, for example decisions.<step>.<question>.value');
        }
    }

    if (site.IsLoopCondition) {
        if (scan.References.length > 0 || scan.Malformed.length > 0) {
            refuse('reads "decisions". Only an edge condition can read a Decision step\'s answers; route on the decision with a conditional dependency instead');
        }
        return;
    }
    for (const malformed of scan.Malformed) {
        refuse(`reads "decisions" without naming a Decision step and one of its questions (${malformed}). `
            + 'Write it as decisions.<step>.<question>, for example decisions.triage.intent.value');
    }
    const timed = new Set<string>();
    for (const reference of scan.References) {
        const problem = decisionReferenceProblem(reference, decisions.Steps);
        if (problem) {
            refuse(problem);
            continue;
        }
        // One message per decision, however many of its questions the condition reads.
        if (site.Origin === undefined || timed.has(reference.NodeId)) continue;
        timed.add(reference.NodeId);
        const late = decisionTimingProblem(reference.NodeId, site.Origin, site.TempId, decisions);
        if (late) refuse(late);
    }
    const compared = new Set<string>();
    for (const comparison of DecisionValueComparisonsIn(condition)) {
        const key = JSON.stringify([comparison.NodeId, comparison.QuestionKey, comparison.Value]);
        if (compared.has(key)) continue;
        compared.add(key);
        const problem = choiceValueProblem(comparison.NodeId, comparison.QuestionKey, comparison.Value, decisions.Steps);
        if (problem) refuse(problem);
    }
}

/**
 * Why a decision cannot have answered by the time an edge's condition is decided, or `null` when it
 * certainly has.
 *
 * A condition is decided when the edge's origin finishes, so the decision must be certain to have
 * run by then: the origin itself, or a step the origin cannot run without. Anything else is a hold
 * that may never end — which the dispatcher cannot tell from a slow decision, so it is refused here.
 */
function decisionTimingProblem(
    decisionID: string,
    originID: string,
    targetID: string,
    decisions: DecisionContext,
): string | null {
    const certain = decisions.Order.CertainBy(originID);
    // A cyclic graph has no order to reason about; the cycle is refused on its own.
    if (!certain || certain.has(decisionID)) return null;

    const decision = decisions.NameOf(decisionID);
    const origin = decisions.NameOf(originID);
    const target = decisions.NameOf(targetID);
    const forever = 'so the edge would wait for it forever';
    if (decisionID === targetID) {
        return `reads the decision of "${decision}", the step this edge leads to. It can only answer after this `
            + `condition lets it run, ${forever}`;
    }
    if (decisions.Order.Downstream(targetID).has(decisionID)) {
        return `reads the decision of "${decision}", which comes after "${target}". It can only answer once this `
            + `condition has let "${target}" run, ${forever}`;
    }
    if (decisions.Order.Upstream(originID).has(decisionID)) {
        return `reads the decision of "${decision}", which is on a branch that can be skipped while "${origin}" still `
            + `runs. A skipped decision never answers, ${forever}. Read it only from a step that cannot run without it`;
    }
    return `reads the decision of "${decision}", which "${origin}" does not wait for: it may not have answered when `
        + `this condition is decided, and if its branch is skipped it never will. Make "${origin}" depend on `
        + `"${decision}" through steps that cannot be skipped, or read the decision from a step that does`;
}

/** Why a Choice compared with `value` can never match, or `null` when `value` is one of its options. */
function choiceValueProblem(nodeID: string, questionKey: string, value: string, decisionSteps: DecisionSteps): string | null {
    const step = decisionSteps.get(nodeID);
    const questions = step?.Config.questions ?? {};
    const question = Object.prototype.hasOwnProperty.call(questions, questionKey) ? questions[questionKey] : undefined;
    // Anything but a well-formed Choice is reported by the reference and configuration checks.
    if (!step || question?.kind !== 'Choice' || !Array.isArray(question.options)) return null;
    const options = question.options.map((o) => o.value);
    if (options.includes(value)) return null;
    return `compares the Choice question "${questionKey}" of Decision step "${step.Name}" with "${value}", which is not `
        + `one of its options (${options.map((o) => `"${o}"`).join(', ')}), so the comparison can never be true`;
}

/** What is wrong with one `decisions.<step>.<question>[.<field>]` reference, or `null`. */
function decisionReferenceProblem(reference: DecisionReference, decisionSteps: DecisionSteps): string | null {
    const step = decisionSteps.get(reference.NodeId);
    if (!step) {
        const known = [...decisionSteps.keys()].map((id) => `"${id}"`).join(', ') || 'none';
        return `reads the decision "${reference.NodeId}", but no Decision step has that tempId (Decision steps in this graph: ${known})`;
    }
    const questions = step.Config.questions ?? {};
    const question = Object.prototype.hasOwnProperty.call(questions, reference.QuestionKey)
        ? questions[reference.QuestionKey]
        : undefined;
    if (!question) {
        const asked = Object.keys(questions).map((k) => `"${k}"`).join(', ') || 'nothing';
        return `reads the question "${reference.QuestionKey}" of Decision step "${step.Name}", which asks only ${asked}`;
    }
    const fields = DECISION_ANSWER_FIELDS[question.kind];
    if (reference.Field && fields && !fields.includes(reference.Field)) {
        return `reads "${reference.Field}" from the ${question.kind} question "${reference.QuestionKey}" of Decision step "${step.Name}", `
            + `whose answer has only ${fields.map((f) => `"${f}"`).join(', ')}`;
    }
    return null;
}

/**
 * Which `configuration` fields each kind requires.
 *
 * `Human` requires nothing — an unassigned person step is a legitimate "somebody needs to look at
 * this", and `assignToUserID` stays optional until self-assignment lands (#3524).
 */
const REQUIRED_CONFIG_FIELDS: Record<TaskGraphNodeKind, readonly string[]> = {
    Agent: ['agentName'],
    Action: ['actionName'],
    Human: [],
    Prompt: ['promptName'],
    // `itemVariable` is NOT required (C6): the type marks it optional and `TaskLoopExecutor` defaults
    // it to `item`, so requiring it here refused compiled legacy flows at Submit for a setting the
    // runtime was always going to supply. Either `collectionPath` or inline `items` supplies the
    // collection (checked in `checkConfiguration` so absent collection reports missing `collectionPath`).
    ForEach: [],
    // A While loop has NO items — it repeats until a condition stops holding — so `itemVariable`
    // is a ForEach concept and requiring it here rejected every valid While graph with a message
    // about a setting that does not apply to it.
    While: ['condition'],
    External: ['domain'],
    // `topic` defaults to `Limits.TaskGraphQueue.DefaultEnqueueTopicName` when omitted, and
    // `correlationKey` defaults deterministically to `<graphRunId>:<stepInvocationId>`.
    Enqueue: [],
    // Neither field alone is required — exactly one of `until` / `durationSeconds` is, which the
    // per-kind check below says in words rather than as a missing field.
    Wait: [],
    // `promptName` and `state` both have defaults (`Default Decision`, the whole payload); nothing
    // can default the questions.
    Decision: ['questions'],
};

/**
 * Reports a Wait, External or Human step whose waiting settings could not work.
 *
 * Checked at submit because each failure is otherwise silent at run time: a Wait with neither
 * `until` nor `durationSeconds` has no moment to wait for, a negative deadline expires the step the
 * instant it is reached, and an empty correlation key can never be signalled.
 */
function checkWaitingStepConfiguration(task: TaskGraphSpecNode, errors: TaskGraphValidationError[]): void {
    const problems = WaitingStepConfigurationProblems(task);
    if (problems.length > 0) {
        errors.push({
            Code: 'InvalidConfiguration',
            Message: `${task.kind} step "${task.name?.trim() || task.tempId}" cannot run: ${problems.join('; ')}.`,
            TempId: task.tempId,
        });
    }
}

/** What is wrong with a waiting step's settings, as phrases. Empty when it can run. Exported for the flow editor. */
export function WaitingStepConfigurationProblems(task: TaskGraphSpecNode): string[] {
    const problems: string[] = [];
    const wait = ConfigOf(task, 'Wait');
    if (wait) {
        const hasUntil = typeof wait.until === 'string' && wait.until.trim().length > 0;
        const hasDuration = wait.durationSeconds !== undefined && wait.durationSeconds !== null;
        if (hasUntil === hasDuration) {
            problems.push('set exactly one of "until" (a timestamp or payload path) and "durationSeconds"');
        }
        if (hasDuration && !(typeof wait.durationSeconds === 'number' && Number.isFinite(wait.durationSeconds) && wait.durationSeconds >= 0)) {
            problems.push('"durationSeconds" must be a number of seconds, zero or more');
        }
        if (hasUntil && !PAYLOAD_PATH.test(wait.until!.trim()) && Number.isNaN(Date.parse(wait.until!.trim()))) {
            problems.push(`"until" is "${wait.until}", which is neither an ISO-8601 timestamp nor "payload.<path>"`);
        }
    }
    const external = ConfigOf(task, 'External');
    if (external) {
        if (external.correlationKey !== undefined && !(typeof external.correlationKey === 'string' && external.correlationKey.trim())) {
            problems.push('its correlationKey is empty; omit it to signal the step by its task ID');
        }
        problems.push(...deadlineProblems(external.expiresInHours));
    }
    const enqueue = ConfigOf(task, 'Enqueue');
    if (enqueue) {
        if (enqueue.topic !== undefined && !(typeof enqueue.topic === 'string' && enqueue.topic.trim())) {
            problems.push('its topic is empty; omit it to use the default enqueue topic');
        }
        if (enqueue.correlationKey !== undefined && !(typeof enqueue.correlationKey === 'string' && enqueue.correlationKey.trim())) {
            problems.push('its correlationKey is empty; omit it to derive one automatically');
        }
        if (enqueue.maxRetries !== undefined && !(typeof enqueue.maxRetries === 'number' && Number.isInteger(enqueue.maxRetries) && enqueue.maxRetries >= 0)) {
            problems.push('"maxRetries" must be a non-negative integer');
        }
        problems.push(...deadlineProblems(enqueue.expiresInHours));
    }
    const human = ConfigOf(task, 'Human');
    if (human) {
        if (human.provider !== undefined && !(typeof human.provider === 'string' && human.provider.trim())) {
            problems.push('its provider is empty; omit it to use the built-in inbox');
        }
        problems.push(...deadlineProblems(human.expiresInHours));
    }
    return problems;
}

function deadlineProblems(expiresInHours: number | undefined): string[] {
    if (expiresInHours === undefined || expiresInHours === null) return [];
    return typeof expiresInHours === 'number' && Number.isFinite(expiresInHours) && expiresInHours > 0
        ? []
        : ['"expiresInHours" must be a positive number of hours; omit it for no deadline'];
}

/** `payload`, or `payload.<path>` — the only states a Decision step can resolve at run time. */
const PAYLOAD_PATH = /^payload(?:\.[^.\s]+)*$/;

/**
 * Reports a Decision step whose configuration could not run, or could not be checked.
 *
 * Checked here rather than left to the decision driver because the rest of the graph depends on it
 * at submit: an exhaustive fork is only as sound as the options it is checked against, and a
 * question the driver will refuse fails the step after the graph has started.
 */
function checkDecisionConfiguration(task: TaskGraphSpecNode, errors: TaskGraphValidationError[]): void {
    const config = ConfigOf(task, 'Decision');
    if (!config) return;

    const problems = DecisionConfigurationProblems(config);
    if (problems.length > 0) {
        errors.push({
            Code: 'InvalidConfiguration',
            Message: `Decision step "${task.name?.trim() || task.tempId}" cannot run: ${problems.join('; ')}.`,
            TempId: task.tempId,
        });
    }
}

/**
 * What is wrong with a Decision step's settings, as phrases naming each problem. Empty when it can run.
 *
 * The checks a task-graph Decision node gets at submit, exported so a Flow agent's Decision step is
 * held to exactly the same ones rather than to a copy that drifts. Absent `questions` is not reported
 * here — a task graph reports it as missing configuration — so a caller that requires them says so.
 */
export function DecisionConfigurationProblems(config: TaskGraphNodeConfigMap['Decision']): string[] {
    const problems: string[] = [];
    if (config.promptName !== undefined && !(typeof config.promptName === 'string' && config.promptName.trim())) {
        problems.push('its promptName is empty; omit it to use the Default Decision prompt');
    }
    if (config.state !== undefined && !(typeof config.state === 'string' && PAYLOAD_PATH.test(config.state.trim()))) {
        problems.push(`its state "${String(config.state)}" is not "payload" or "payload.<path>"`);
    }
    // Absent questions are already reported as missing configuration; only a present-but-empty or
    // malformed set is reported here.
    const questions: unknown = config.questions;
    if (questions !== undefined && questions !== null) {
        if (typeof questions !== 'object' || Array.isArray(questions) || Object.keys(questions).length === 0) {
            problems.push('it asks no questions');
        } else {
            for (const [key, question] of Object.entries(config.questions)) problems.push(...questionProblems(key, question));
        }
    }
    return problems;
}

/** What is wrong with one question, as phrases naming it. Empty when it is well formed. */
function questionProblems(key: string, question: TaskGraphDecisionQuestion): string[] {
    const problems: string[] = [];
    // Read through `unknown`: a spec arrives as JSON from a model or a canvas, and nothing but this
    // check stands between a malformed question and the decision driver.
    const value: unknown = question;
    if (!value || typeof value !== 'object') return [`question "${key}" is not an object`];
    const raw = value as Record<string, unknown>;
    if (typeof raw.instructions !== 'string' || !raw.instructions.trim()) {
        problems.push(`question "${key}" has no instructions`);
    }
    if (raw.kind === 'Choice') problems.push(...choiceOptionProblems(key, raw.options));
    else if (raw.kind === 'Score') problems.push(...scoreLevelProblems(key, raw.levels));
    else if (raw.kind !== 'Likelihood') {
        problems.push(`question "${key}" has kind "${String(raw.kind)}"; use Likelihood, Choice or Score`);
    }
    const min = raw.minConfidence;
    if (min !== undefined && !(typeof min === 'number' && min >= 0 && min <= 1)) {
        problems.push(`question "${key}" has minConfidence ${String(min)}; use a number from 0 to 1`);
    }
    return problems;
}

/** A Choice needs two or more options, each with a distinct value and a description. */
function choiceOptionProblems(key: string, options: unknown): string[] {
    if (!Array.isArray(options) || options.length < 2) return [`Choice question "${key}" needs at least two options`];
    const problems: string[] = [];
    const seen = new Set<string>();
    options.forEach((option: unknown, index) => {
        const record = option && typeof option === 'object' ? option as Record<string, unknown> : {};
        const value = record.value;
        if (typeof value !== 'string' || !value.trim()) {
            problems.push(`option ${index + 1} of Choice question "${key}" has no value`);
        } else if (seen.has(value)) {
            problems.push(`Choice question "${key}" has the option value "${value}" twice`);
        } else {
            seen.add(value);
        }
        if (typeof record.description !== 'string' || !record.description.trim()) {
            problems.push(`option ${index + 1} of Choice question "${key}" has no description`);
        }
    });
    return problems;
}

/** A Score needs two or more levels, each a description. */
function scoreLevelProblems(key: string, levels: unknown): string[] {
    if (!Array.isArray(levels) || levels.length < 2) return [`Score question "${key}" needs at least two levels`];
    return levels.some((level: unknown) => typeof level !== 'string' || !level.trim())
        ? [`Score question "${key}" has an empty level`]
        : [];
}

/**
 * A fork on a Choice must have a path for every option.
 *
 * **The one correctness property here that ordinary conditions cannot have.** A condition is
 * untyped truthiness over whatever lands in the payload, so an `exclusiveGroup` has no notion of
 * coverage: when no edge is satisfied every edge loses and the fork silently ends the branch. A
 * Choice enumerates its options when the graph is written, so when every edge of a group tests one
 * Choice question's `value`, which options have no path is known before anything runs.
 *
 * Applies only to that shape. A group with an unconditional (default) edge, an edge testing anything
 * else, or edges testing different questions is left alone — it either covers everything by
 * construction or cannot be checked.
 */
function checkExhaustiveForks(
    tasks: readonly TaskGraphSpecNode[],
    decisionSteps: DecisionSteps,
    errors: TaskGraphValidationError[],
): void {
    for (const [group, edges] of exclusiveEdgesByGroup(tasks)) {
        const fork = choiceForkOf(edges, decisionSteps);
        if (!fork) continue;
        const missing = fork.Options.filter((option) => !fork.Covered.has(option));
        if (missing.length === 0) continue;

        const unknown = [...fork.Covered].filter((value) => !fork.Options.includes(value));
        const quoted = (values: readonly string[]): string => values.map((v) => `"${v}"`).join(', ');
        errors.push({
            Code: 'IncompleteFork',
            Message: `Exclusive group "${group}" routes on the Choice question "${fork.QuestionKey}" of Decision step `
                + `"${fork.StepName}" but has no path for ${quoted(missing)}. A choice always picks one of its options, `
                + 'so whenever the model picks a missing one every path loses and the branch ends silently. '
                + 'Add a path for each missing option, or an unconditional path in the group as the default.'
                + (unknown.length > 0 ? ` Its paths also test ${quoted(unknown)}, which the question does not offer (its options: ${quoted(fork.Options)}).` : ''),
            TempId: edges[0].Origin,
        });
    }
}

/** Every exclusive edge's origin and condition, grouped by `exclusiveGroup`. */
function exclusiveEdgesByGroup(
    tasks: readonly TaskGraphSpecNode[],
): Map<string, Array<{ Origin: string; Condition: string | undefined }>> {
    const groups = new Map<string, Array<{ Origin: string; Condition: string | undefined }>>();
    for (const task of tasks) {
        for (const raw of task.dependsOn ?? []) {
            const dep = NormalizeDependency(raw);
            if (!dep.exclusiveGroup) continue;
            const edges = groups.get(dep.exclusiveGroup) ?? [];
            edges.push({ Origin: dep.tempId, Condition: dep.condition });
            groups.set(dep.exclusiveGroup, edges);
        }
    }
    return groups;
}

/**
 * The Choice a group forks on and the options its edges cover, or `null` when the group is not a
 * fork on exactly one Choice question.
 */
function choiceForkOf(
    edges: ReadonlyArray<{ Condition: string | undefined }>,
    decisionSteps: DecisionSteps,
): { StepName: string; QuestionKey: string; Options: string[]; Covered: Set<string> } | null {
    const tests = edges.map((e) => (e.Condition?.trim() ? DecisionChoiceTestOf(e.Condition) : null));
    const first = tests[0];
    if (!first || tests.some((t) => !t || t.NodeId !== first.NodeId || t.QuestionKey !== first.QuestionKey)) return null;

    const step = decisionSteps.get(first.NodeId);
    const questions = step?.Config.questions ?? {};
    const question = Object.prototype.hasOwnProperty.call(questions, first.QuestionKey) ? questions[first.QuestionKey] : undefined;
    if (!step || question?.kind !== 'Choice' || !Array.isArray(question.options)) return null;

    return {
        StepName: step.Name,
        QuestionKey: first.QuestionKey,
        Options: question.options.map((o) => o.value),
        Covered: new Set(tests.flatMap((t) => t?.Values ?? [])),
    };
}

/** The graph's Decision steps by `tempId`. */
function collectDecisionSteps(tasks: readonly TaskGraphSpecNode[]): DecisionSteps {
    const steps = new Map<string, { Name: string; Config: TaskGraphNodeConfigMap['Decision'] }>();
    for (const task of tasks) {
        const config = ConfigOf(task, 'Decision');
        if (config && task.tempId) steps.set(task.tempId, { Name: task.name?.trim() || task.tempId, Config: config });
    }
    return steps;
}

/** Reports a ForEach/While node with conflicting loop bodies or malformed `steps[]` entries. */
function checkLoopConfiguration(
    task: TaskGraphSpecNode,
    decisions: DecisionContext,
    errors: TaskGraphValidationError[],
): void {
    if (task.kind !== 'ForEach' && task.kind !== 'While') return;

    const label = task.name?.trim() || task.tempId;
    const config = (task.configuration ?? {}) as Record<string, unknown>;
    const bodyArms = (['action', 'steps', 'subAgent', 'prompt', 'enqueue'] as const).filter(
        (arm) => config[arm] !== undefined && config[arm] !== null,
    );
    if (bodyArms.length > 1) {
        errors.push({
            Code: 'InvalidConfiguration',
            Message: `Task "${label}" is a ${task.kind} step and declares multiple loop bodies (${bodyArms.join(', ')}); choose only one of action, steps, subAgent, prompt, or enqueue.`,
            TempId: task.tempId,
        });
    }
    if (task.kind === 'While' && config['enqueue'] !== undefined && config['enqueue'] !== null) {
        errors.push({
            Code: 'InvalidConfiguration',
            Message: `Task "${label}" is a While step; enqueue fan-out loop bodies are only supported on ForEach steps.`,
            TempId: task.tempId,
        });
    }
    const rawEnqueue = config['enqueue'];
    if (rawEnqueue !== undefined && rawEnqueue !== null) {
        if (typeof rawEnqueue !== 'object' || Array.isArray(rawEnqueue)) {
            errors.push({
                Code: 'InvalidConfiguration',
                Message: `Task "${label}" is a ${task.kind} step whose enqueue configuration must be an object.`,
                TempId: task.tempId,
            });
        } else {
            const enq = rawEnqueue as Record<string, unknown>;
            if (enq['topic'] !== undefined && !(typeof enq['topic'] === 'string' && enq['topic'].trim().length > 0)) {
                errors.push({
                    Code: 'InvalidConfiguration',
                    Message: `Task "${label}" enqueue.topic must be a non-empty string when provided.`,
                    TempId: task.tempId,
                });
            }
            for (const positiveKey of ['publishConcurrency', 'maxActiveRunners'] as const) {
                const v = enq[positiveKey];
                if (v !== undefined && !(typeof v === 'number' && Number.isInteger(v) && v >= 1)) {
                    errors.push({
                        Code: 'InvalidConfiguration',
                        Message: `Task "${label}" enqueue.${positiveKey} must be a positive integer >= 1.`,
                        TempId: task.tempId,
                    });
                }
            }
            if (enq['maxRetries'] !== undefined && !(typeof enq['maxRetries'] === 'number' && Number.isInteger(enq['maxRetries']) && enq['maxRetries'] >= 0)) {
                errors.push({
                    Code: 'InvalidConfiguration',
                    Message: `Task "${label}" enqueue.maxRetries must be a non-negative integer.`,
                    TempId: task.tempId,
                });
            }
        }
    }

    const rawSteps = config['steps'];
    if (rawSteps === undefined || rawSteps === null) return;

    if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
        errors.push({
            Code: 'InvalidConfiguration',
            Message: `Task "${label}" is a ${task.kind} step whose steps must be a non-empty array of action steps.`,
            TempId: task.tempId,
        });
        return;
    }

    const loopRoots = new Set<string>([
        'steps',
        'scratchpad',
        'item',
        'index',
        'iteration',
        'attempt',
        'attemptNumber',
        'totalAttempts',
        ...(typeof config['itemVariable'] === 'string' && config['itemVariable'].trim() ? [config['itemVariable'].trim()] : []),
        ...(typeof config['indexVariable'] === 'string' && config['indexVariable'].trim() ? [config['indexVariable'].trim()] : []),
    ]);

    const seenIds = new Set<string>();
    const priorStepHandles = new Set<string>();
    rawSteps.forEach((rawStep: unknown, idx: number) => {
        if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
            errors.push({
                Code: 'InvalidConfiguration',
                Message: `Task "${label}" step[${idx}] must be an object with at least a name and params.`,
                TempId: task.tempId,
            });
            priorStepHandles.add(`step_${idx}`);
            return;
        }
        const step = rawStep as Record<string, unknown>;
        const stepName = step['name'];
        if (typeof stepName !== 'string' || stepName.trim().length === 0) {
            errors.push({
                Code: 'InvalidConfiguration',
                Message: `Task "${label}" step[${idx}] is missing a non-empty action name.`,
                TempId: task.tempId,
            });
        }

        const stepId = step['id'];
        let validTrimmedId: string | null = null;
        if (stepId !== undefined) {
            if (typeof stepId !== 'string' || stepId.trim().length === 0) {
                errors.push({
                    Code: 'InvalidConfiguration',
                    Message: `Task "${label}" step[${idx}] has an empty id; omit id or provide a non-empty string.`,
                    TempId: task.tempId,
                });
            } else if (seenIds.has(stepId.trim())) {
                errors.push({
                    Code: 'InvalidConfiguration',
                    Message: `Task "${label}" has duplicate loop step id "${stepId.trim()}". Each step in steps[] needs a unique id.`,
                    TempId: task.tempId,
                });
            } else {
                validTrimmedId = stepId.trim();
                seenIds.add(validTrimmedId);
            }
        }

        const params = step['params'];
        if (params !== undefined && (!params || typeof params !== 'object' || Array.isArray(params))) {
            errors.push({
                Code: 'InvalidConfiguration',
                Message: `Task "${label}" step[${idx}] params must be a JSON object.`,
                TempId: task.tempId,
            });
        } else if (params && typeof params === 'object') {
            const paramStepRefs = new Set<string>();
            collectLoopStepRefsFromParamValue(params, paramStepRefs);
            for (const refStepId of paramStepRefs) {
                if (!priorStepHandles.has(refStepId)) {
                    const availableSteps = priorStepHandles.size > 0
                        ? [...priorStepHandles].join(', ')
                        : '(none — this is the first step)';
                    const stepDisplay = validTrimmedId ?? `step_${idx}`;
                    errors.push({
                        Code: 'InvalidConfiguration',
                        Message: `Task "${label}" loop step "${stepDisplay}" params read "steps.${refStepId}", which has not run before step[${idx}]. Available prior step ids: ${availableSteps}.`,
                        TempId: task.tempId,
                    });
                }
            }
        }

        const outputMapping = step['outputMapping'];
        if (outputMapping !== undefined) {
            if (typeof outputMapping !== 'string') {
                errors.push({
                    Code: 'InvalidConfiguration',
                    Message: `Task "${label}" step[${idx}] outputMapping must be a JSON string.`,
                    TempId: task.tempId,
                });
            } else if (outputMapping.trim().length > 0) {
                try {
                    const parsed: unknown = JSON.parse(outputMapping);
                    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                        errors.push({
                            Code: 'InvalidConfiguration',
                            Message: `Task "${label}" step[${idx}] outputMapping must parse to a JSON object.`,
                            TempId: task.tempId,
                        });
                    }
                } catch (e) {
                    const detail = e instanceof Error ? e.message : String(e);
                    errors.push({
                        Code: 'InvalidConfiguration',
                        Message: `Task "${label}" step[${idx}] outputMapping is not valid JSON: ${detail}.`,
                        TempId: task.tempId,
                    });
                }
            }
        }

        const condition = step['condition'];
        if (condition !== undefined) {
            if (typeof condition !== 'string') {
                errors.push({
                    Code: 'InvalidConfiguration',
                    Message: `Task "${label}" step[${idx}] condition must be a string expression.`,
                    TempId: task.tempId,
                });
            } else if (condition.trim().length > 0) {
                const where = `a condition on loop step "${typeof stepId === 'string' && stepId.trim() ? stepId.trim() : `step_${idx}`}"`;
                const verdict = CONDITION_SYNTAX.validateSyntax(condition);
                if (!verdict.Valid && !verdict.Undecidable) {
                    errors.push({
                        Code: 'InvalidCondition',
                        Message: `Task "${label}" has ${where} that cannot be parsed: ${verdict.Error}. The condition was: ${condition}`,
                        TempId: task.tempId,
                    });
                } else {
                    const unknown = UnknownConditionRoots(condition, loopRoots);
                    if (unknown.length > 0) {
                        const available = [...new Set([...CONDITION_ROOTS, ...loopRoots])].filter((r) => r !== 'decisions').sort();
                        errors.push({
                            Code: 'InvalidCondition',
                            Message: `Task "${label}" has ${where} referring to ${unknown.map((u) => `"${u}"`).join(' and ')}, `
                                + `which a loop step condition cannot see. Available: ${available.join(', ')}. `
                                + `The condition was: ${condition}`,
                            TempId: task.tempId,
                        });
                    }
                    for (const refStepId of LoopStepReferencesIn(condition)) {
                        if (!priorStepHandles.has(refStepId)) {
                            const availableSteps = priorStepHandles.size > 0
                                ? [...priorStepHandles].join(', ')
                                : '(none — this is the first step)';
                            errors.push({
                                Code: 'InvalidCondition',
                                Message: `Task "${label}" has ${where} reading "steps.${refStepId}", which has not run before step[${idx}]. `
                                    + `Available prior step ids: ${availableSteps}. The condition was: ${condition}`,
                                TempId: task.tempId,
                            });
                        }
                    }
                    checkDecisionReferences(
                        condition,
                        { Label: label, Where: where, TempId: task.tempId, IsLoopCondition: true },
                        decisions,
                        errors,
                    );
                }
            }
        }

        priorStepHandles.add(`step_${idx}`);
        if (validTrimmedId) {
            priorStepHandles.add(validTrimmedId);
        }
    });
}

/**
 * Extracts `steps.<id>` / `payload.steps.<id>` references from a `LoopBodyActionStep.params` value:
 * - Inline `{{...}}` placeholders (scanned in linear `O(n)` time without regex backtracking)
 * - Whole-value unbraced binding paths (`"steps.s1.Result"` or `"payload.steps.s1.Result"`, excluding `static:...`)
 */
function collectLoopStepRefsFromParamValue(value: unknown, out: Set<string>): void {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.length === 0 || trimmed.toLowerCase().startsWith('static:')) {
            return;
        }
        if (trimmed.includes('{{')) {
            let cursor = 0;
            while (cursor < trimmed.length) {
                const openIdx = trimmed.indexOf('{{', cursor);
                if (openIdx === -1) break;
                const braceIdx = trimmed.indexOf('}', openIdx + 2);
                if (braceIdx === -1 || braceIdx + 1 >= trimmed.length) break;
                if (trimmed[braceIdx + 1] !== '}' || braceIdx === openIdx + 2) {
                    cursor = braceIdx + 1;
                    continue;
                }
                for (const ref of LoopStepReferencesIn(trimmed.slice(openIdx + 2, braceIdx))) {
                    out.add(ref);
                }
                cursor = braceIdx + 2;
            }
            return;
        }
        const wholeValueMatch = /^(?:payload\.)?steps\.([A-Za-z_$][A-Za-z0-9_$]*)(?:$|\.|\[)/.exec(trimmed);
        if (wholeValueMatch) {
            out.add(wholeValueMatch[1]);
        }
        return;
    }
    if (Array.isArray(value)) {
        for (const el of value) {
            collectLoopStepRefsFromParamValue(el, out);
        }
        return;
    }
    if (value && typeof value === 'object') {
        for (const v of Object.values(value as Record<string, unknown>)) {
            collectLoopStepRefsFromParamValue(v, out);
        }
    }
}

/**
 * Validates the structural configuration of an in-turn or durable `ForEach` / `While` loop
 * operation (mutual exclusion of `action` / `steps` / `subAgent` / `prompt`, non-empty `steps[]`,
 * unique `step.id`, JSON-object `step.outputMapping`, and `step.condition` syntax, roots, and
 * prior-step references `steps.<prevId>`).
 *
 * Shared by `ValidateTaskGraphSpec` and `BaseAgent` so both engines enforce one identical contract.
 *
 * @since 6.2.0
 */
export function ValidateLoopOperationStructure(
    kind: 'ForEach' | 'While',
    op: ForEachOperation | WhileOperation,
    label: string = kind,
): TaskGraphValidationError[] {
    const errors: TaskGraphValidationError[] = [];
    const syntheticNode: TaskGraphSpecNode = {
        tempId: label,
        name: label,
        description: '',
        kind,
        configuration: op as unknown as TaskGraphSpecNode['configuration'],
        dependsOn: [],
    };
    const emptyDecisions: DecisionContext = {
        Steps: new Map(),
        Order: buildStepOrder([]),
        NameOf: (tempId: string): string => tempId,
    };
    checkLoopConfiguration(syntheticNode, emptyDecisions, errors);
    return errors;
}

/** Reports a node whose `configuration` is missing something its `kind` needs. */
function checkConfiguration(task: TaskGraphSpecNode, errors: TaskGraphValidationError[]): void {
    if (!task.kind) return;   // absence is reported as NoAssignment, not as a configuration fault

    if (!isKnownKind(task.kind)) {
        errors.push({
            Code: 'UnknownKind',
            Message: `Task "${task.tempId}" has kind "${task.kind}", which this version does not know how to run.`,
            TempId: task.tempId,
        });
        return;
    }

    const config = (task.configuration ?? {}) as Record<string, unknown>;
    const missing = REQUIRED_CONFIG_FIELDS[task.kind].filter((f) => {
        const v = config[f];
        return v === undefined || v === null || (typeof v === 'string' && v.trim().length === 0);
    });
    if (task.kind === 'ForEach') {
        const rawPath = config['collectionPath'];
        const hasPath = typeof rawPath === 'string' && rawPath.trim().length > 0;
        const hasItems = Array.isArray(config['items']);
        if (!hasPath && !hasItems) {
            missing.push('collectionPath');
        }
    }
    if (missing.length > 0) {
        errors.push({
            Code: 'InvalidConfiguration',
            Message: `Task "${task.tempId}" is a ${task.kind} step but its configuration is missing ${missing.join(' and ')}.`,
            TempId: task.tempId,
        });
    }
}

/**
 * Exclusive groups must be sibling edges — every member has to leave the SAME origin.
 *
 * A group spanning two origins is not an exclusive choice at all: the two origins complete
 * independently, so "pick one winner" has no single moment at which to be decided, and the loser
 * subtree would be Skipped on the say-so of a branch that never ran.
 */
function checkExclusiveGroups(tasks: readonly TaskGraphSpecNode[], errors: TaskGraphValidationError[]): void {
    // group key -> the set of origin tempIds its member edges leave from
    const originsByGroup = new Map<string, Set<string>>();
    for (const task of tasks) {
        for (const raw of task.dependsOn ?? []) {
            const dep = NormalizeDependency(raw);
            if (!dep.exclusiveGroup) continue;
            let origins = originsByGroup.get(dep.exclusiveGroup);
            if (!origins) { origins = new Set<string>(); originsByGroup.set(dep.exclusiveGroup, origins); }
            origins.add(dep.tempId);
        }
    }
    for (const [group, origins] of originsByGroup) {
        if (origins.size > 1) {
            errors.push({
                Code: 'InvalidExclusiveGroup',
                Message: `Exclusive group "${group}" contains edges from ${origins.size} different origins (${[...origins].join(', ')}). An exclusive choice is decided at one origin; edges from different origins cannot be alternatives to each other.`,
            });
        }
    }
}

/**
 * Validates a spec's structure.
 *
 * Does NOT verify that agent names resolve — that requires metadata and is done by the service,
 * which reports unresolvable agents as a hard error rather than silently dropping those nodes.
 */
export function ValidateTaskGraphSpec(spec: TaskGraphSpec, options?: TaskGraphValidationOptions): TaskGraphValidationResult {
    const errors: TaskGraphValidationError[] = [];

    if (!spec.workflowName || spec.workflowName.trim().length === 0) {
        errors.push({ Code: 'MissingWorkflowName', Message: 'workflowName is required.' });
    }

    if (spec.isolation !== undefined && !IsTaskGraphIsolationLevel(spec.isolation)) {
        errors.push({
            Code: 'InvalidIsolation',
            Message: `Invalid isolation level "${String(spec.isolation)}". Expected one of: ${TASK_GRAPH_ISOLATION_LEVELS.join(', ')}.`,
        });
    }

    const tasks = [...(spec.tasks ?? []), ...(spec.finallyTasks ?? [])];
    const cleanupIDs = new Set((spec.finallyTasks ?? []).map((t) => t.tempId));
    for (const task of tasks) {
        const cleanup = cleanupIDs.has(task.tempId) || task.isFinallyStep;
        if (cleanup && (task.kind !== 'Action' || (task.dependsOn ?? []).length > 0)) {
            errors.push({ Code: 'InvalidConfiguration', Message: 'Finally steps must be standalone actions.', TempId: task.tempId });
        }
        if (task.dependsOn?.some((d) => cleanupIDs.has(NormalizeDependency(d).tempId))) {
            errors.push({ Code: 'InvalidConfiguration', Message: 'Forward steps cannot depend on a finally action.', TempId: task.tempId });
        }
        const group = task.policy?.concurrencyGroup;
        const cost = task.policy?.maxCostUsd;
        if ((group !== undefined && (typeof group?.key !== 'string' || !group.key.trim() || !Number.isSafeInteger(group.maxActive) || group.maxActive < 1)) ||
            (cost !== undefined && (!Number.isFinite(cost) || cost < 0)) ||
            (task.joinMode !== undefined && task.joinMode !== 'Any' && task.joinMode !== 'All')) {
            errors.push({ Code: 'InvalidConfiguration', Message: 'Invalid concurrency group, step cost limit or join mode.', TempId: task.tempId });
        }
    }
    if (tasks.length === 0) {
        errors.push({ Code: 'EmptyGraph', Message: 'A task graph must contain at least one task.' });
        // Nothing further is meaningful without nodes.
        return { Valid: errors.length === 0, Errors: errors };
    }

    const ceiling = GetMaxTasksPerGraph();
    const maxTasks = Math.min(options?.MaxTasks ?? ceiling, ceiling);
    if (tasks.length > maxTasks) {
        errors.push({
            Code: 'TooManyTasks',
            Message: `A task graph may contain at most ${maxTasks} tasks; received ${tasks.length}.`,
        });
    }

    // --- per-node checks -----------------------------------------------------
    // Built once so every message can name a step the way its author does rather than by tempId,
    // which is a UUID on the compiled-flow path. C7.
    const nameByTempId = new Map<string, string>(
        tasks.filter((t) => t.tempId && t.name?.trim()).map((t) => [t.tempId, t.name.trim()]),
    );
    // Built once, before any condition is read: a condition may read a Decision step declared
    // anywhere in the graph, including after the task that carries it.
    const decisionSteps = collectDecisionSteps(tasks);
    const decisionContext: DecisionContext = {
        Steps: decisionSteps,
        Order: buildStepOrder(tasks),
        NameOf: (tempId: string): string => nameByTempId.get(tempId) || tempId,
    };
    const seen = new Set<string>();
    for (const task of tasks) {
        if (!task.tempId || task.tempId.trim().length === 0) {
            errors.push({ Code: 'MissingTempId', Message: `Task "${task.name ?? '(unnamed)'}" has no tempId.` });
            continue;
        }
        if (seen.has(task.tempId)) {
            errors.push({
                Code: 'DuplicateTempId',
                Message: `Duplicate tempId "${task.tempId}". Each task needs a unique handle so dependencies resolve unambiguously.`,
                TempId: task.tempId,
            });
        }
        seen.add(task.tempId);

        // A node carries exactly one `kind`, so a CONFLICTING assignment is unrepresentable — there
        // is no rule to write, which is the point of the union. Only absence is still reachable, and
        // only from a JavaScript caller the compiler never saw.
        if (!task.kind) {
            errors.push({
                Code: 'NoAssignment',
                Message: `Task "${task.tempId}" has no kind; nothing would execute it.`,
                TempId: task.tempId,
            });
        }

        checkConfiguration(task, errors);
        checkLoopConfiguration(task, decisionContext, errors);
        checkDecisionConfiguration(task, errors);
        checkWaitingStepConfiguration(task, errors);
        checkConditionSyntax(task, decisionContext, errors);

        for (const raw of task.dependsOn ?? []) {
            // NORMALISE before comparing. The object form `{ tempId: <own> }` used to slip past this
            // check (it compared the raw union against a string), and because a self-dependency is
            // then excluded from BOTH the UnknownDependency check and cycle detection, an
            // object-form self-edge passed validation entirely and produced a task that could never
            // become eligible.
            if (NormalizeDependency(raw).tempId === task.tempId) {
                errors.push({
                    Code: 'SelfDependency',
                    Message: `Task "${task.tempId}" depends on itself.`,
                    TempId: task.tempId,
                });
            }
        }
    }

    checkExclusiveGroups(tasks, errors);
    checkExhaustiveForks(tasks, decisionSteps, errors);

    // --- graph-level checks --------------------------------------------------
    const known = new Set(tasks.map((t) => t.tempId).filter(Boolean));
    for (const task of tasks) {
        for (const raw of task.dependsOn ?? []) {
            const dep = NormalizeDependency(raw).tempId;
            if (dep !== task.tempId && !known.has(dep)) {
                errors.push({
                    Code: 'UnknownDependency',
                    Message: `Task "${task.tempId}" depends on "${dep}", which is not a task in this graph.`,
                    TempId: task.tempId,
                });
            }
        }
    }

    // Cycle detection reuses the Phase 1 algorithm rather than reimplementing traversal — the same
    // code that guards execution guards submission, so the two can never disagree.
    const nodes: TaskGraphNode[] = tasks.filter((t) => !!t.tempId).map((t) => ({ id: t.tempId, status: 'Pending' }));
    const edges: TaskGraphEdge[] = tasks.flatMap((t) =>
        (t.dependsOn ?? [])
            .map(NormalizeDependency)
            .filter((d) => known.has(d.tempId) && d.tempId !== t.tempId)
            .map((d) => ({ taskId: t.tempId, dependsOnTaskId: d.tempId, dependencyType: d.dependencyType })),
    );
    const cycle = DetectCycle(nodes, edges);
    if (cycle.hasCycle) {
        errors.push({
            Code: 'CycleDetected',
            Message: `Dependency cycle detected: ${cycle.path.join(' -> ')}. A cyclic graph can never execute — nothing would ever become eligible.`,
        });
    }

    return { Valid: errors.length === 0, Errors: errors };
}

/** Renders validation errors as one human/LLM-readable message. */
export function FormatValidationErrors(errors: readonly TaskGraphValidationError[]): string {
    return errors.map((e) => `[${e.Code}] ${e.Message}`).join('\n');
}
