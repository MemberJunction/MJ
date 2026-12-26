/**
 * @module agent/control-path
 *
 * `AgentControlPath` — the Model Development Agent's control path as pure code (PR 5, A2; design §5.1, D5-26, D5-37).
 * Every transition with an effect is decided here from facts the orchestrator reads from the database; no message text
 * is an input, so a "don't build it" sentence, a free-text "approve" and a framework-injected message all decide
 * nothing. The LLM only drafts text (the `gather` turns, a repair, the `report`), and every step a prompt decided passes
 * {@link AgentControlPath.Gate}, which replaces any build, draft or plan step the state does not allow.
 */
import { Canonicalize } from '@memberjunction/global';
import type { BaseAgentNextStep } from '@memberjunction/ai-core-plus';
import type { MJAIAgentRequestEntity, MJMLBuildApprovalClaimEntity } from '@memberjunction/core-entities';
import {
  GUARD_FIELDS, JsonParse,
  type AgentControlState, type AgentRefusal, type BuildApproval, type BuildApprovalRefusal, type DraftRefusal, type JsonValue, type ModelingPlanSpec,
  type ProfileResult, type UnresolvedReference,
} from '@memberjunction/predictive-studio-core';

import { SnapshotHash } from '../snapshot/snapshot-hash';
import { ProfileVerdict } from './profile-verdict';
import type { LabelNamedAsInput, TargetNearMiss } from './plan-metadata-validator';

/** A target-entity field a request may name: its name and whether it holds a number ({@link AgentControlPath.RequestedFieldsAbsent}). */
export interface RequestedEntityField {
  readonly Name: string;
  readonly Numeric: boolean;
}

/** A field the request names that the plan left out, with the feature kind it is added as. */
export interface RequestedField {
  readonly Name: string;
  readonly Kind: 'numeric' | 'categorical';
}

/** Every `UnresolvedReference['kind']`. */
const UNRESOLVED_KINDS: readonly UnresolvedReference['kind'][] = ['entity', 'field', 'query', 'feature-pipeline'];

/** A refusal of the approval rule, its request status bound to the generated `MJ: AI Agent Requests` field. */
export type AgentBuildApprovalRefusal = BuildApprovalRefusal<MJAIAgentRequestEntity['Status']>;

/** The session's newest claim, as the turn after it sees it. */
export interface BuildClaimFact {
  /** The claim's outcome: `claimed` until the build settles (and forever after a crash). */
  readonly Outcome: MJMLBuildApprovalClaimEntity['Outcome'];
  /** Whether the claiming run is live (`AgentSessionLease.IsLive` on the database clock). */
  readonly ClaimingRunLive: boolean;
  /** Whether the claiming run dispatched the build (its Pipeline Builder sub-agent step exists). */
  readonly BuildStarted: boolean;
  /** The failed build's error message, when the build failed and said why. */
  readonly ErrorMessage: string | null;
}

/** The profile's refusal of the session (the fixed small-data refusal or the no-usable-signal verdict). */
export type ProfileVerdictRefusal = NonNullable<ProfileResult['verdict']>;

/** The profile stage's facts (PR 5, A4): read from the session's decision log, never from a message. */
export interface ProfileFact {
  /** A `profile` row of the session profiled the payload's current unit draft and features ({@link AgentControlPath.ProfileInputHash}). */
  readonly Current: boolean;
  /** That profile's verdict: the session ends with it. */
  readonly Verdict: ProfileVerdictRefusal | null;
  /** The Action failed on the current inputs this run (the sidecar or the row read), with its message; null otherwise. */
  readonly Failed: string | null;
}

/**
 * The draft stages' facts (PR 5, A3): whether the payload's drafts were made from its current inputs, the refusal of
 * the current inputs when the draft Action refused them, the presented plan's unresolved names and the repairs used.
 */
export interface DraftFacts {
  /** The payload's `UnitDraft` was drafted from its current target (`DraftInputs.Unit` = {@link AgentControlPath.UnitDraftInputHash}). */
  readonly UnitDraftCurrent: boolean;
  /** The payload's `ProtocolDraft` was drafted from its current unit draft and proposal. */
  readonly ProtocolDraftCurrent: boolean;
  /** The draft Action's refusal of the current inputs of the stage the session is in, or null. */
  readonly Refusal: DraftRefusal | null;
  /** The drafted plan's unresolved names (`PlanMetadataValidator`), or null before both drafts are current. */
  readonly Unresolved: readonly UnresolvedReference[] | null;
  /**
   * The gathered target's unresolved names ({@link PlanMetadataValidator.ValidateTarget}) while the plan is not complete,
   * or null when there is no target to check. Optional: facts without it gather as before (wave-4 integration).
   */
  readonly TargetUnresolved?: readonly UnresolvedReference[] | null;
  /** Repairs this run already sent back to the prompt. */
  readonly RepairsUsed: number;
  /**
   * The unresolved target names the person's request names that the database holds nowhere
   * ({@link PlanMetadataValidator.RequestedMissing}); any one declines at once, with no repair (D6-T14b-17). Optional:
   * facts without it repair as before.
   */
  readonly RequestedMissing?: readonly UnresolvedReference[];
  /**
   * The refused unit draft's row entity when it holds fewer rows in all than a model needs
   * ({@link ProfileVerdict.MIN_RESOLVED_ROWS}): a grain unit's rows are a subset of its entity's, so no repair can pass
   * the profile and the session declines small-data at once (D6-T14b-20); a refusal of names is decided as before
   * (D6-T14b-21). Null or absent: no such entity.
   */
  readonly SmallEntity?: SmallEntityFact | null;
  /**
   * The drafted target entity when it is one letter from a table the person named, not that table
   * ({@link PlanMetadataValidator.TargetNearMiss}, Task 14c). Decided before any draft or profile: repaired to the exact
   * table, or declined when the person's word names no table. Null or absent: none.
   */
  readonly TargetNearMiss?: TargetNearMiss | null;
  /**
   * The drafted label when the person listed that column among the inputs to use ({@link PlanMetadataValidator.LabelNamedAsInput},
   * Task 14c). Decided before any draft or profile: sent back to the Goal Analyst while repairs remain. Null or absent: none.
   */
  readonly LabelNamedAsInput?: LabelNamedAsInput | null;
  /**
   * The drafted target entity when the request names a table by a table-like word and not the drafted one
   * ({@link PlanMetadataValidator.TargetUnnamed}, Task 14c). Sent back to the Goal Analyst while repairs remain; a one-
   * letter near miss ({@link TargetNearMiss}) is decided first. Null or absent: none.
   */
  readonly TargetUnnamed?: TargetNearMiss | null;
  /**
   * The profile stage (A4). Facts without it (a caller that keeps no decision log) move through `profile` without a
   * step, as A3 did.
   */
  readonly Profile?: ProfileFact;
}

/** A unit draft's row entity and how many rows it holds in all. */
export interface SmallEntityFact {
  readonly Entity: string;
  readonly Rows: number;
}

/** What the control path decides on: read from the database and the payload, never from a message. */
export interface AgentControlFacts {
  /** {@link AgentControlPath.PlanHash} of the current payload. */
  readonly PayloadHash: string;
  /** Whether the payload holds a complete plan ({@link AgentControlPath.IsPlanComplete}). */
  readonly PlanComplete: boolean;
  /** The plan hash the session last presented for approval, or null when it presented none. */
  readonly PresentedPlanHash: string | null;
  /** The approval resolved for this run (`BuildApprovalResolver.Resolve`), or null when none was resolved. */
  readonly Approval: BuildApproval | AgentBuildApprovalRefusal | null;
  /** The newest claim of the session's newest request, when there is one. */
  readonly Claim: BuildClaimFact | null;
  /** Whether this run already dispatched its build (one claimed dispatch per run). */
  readonly BuildDispatchedThisRun: boolean;
  /**
   * The draft stages (A3). The orchestrator always reads them; facts without them (a caller that tracks no drafts)
   * move through the draft stages without a step and present a complete plan as A2 did.
   */
  readonly Drafts?: DraftFacts;
}

/** What the control path does next. */
export type AgentControlTransition =
  /** An LLM-decided state: the framework runs the orchestrator's prompt. */
  | { readonly Kind: 'prompt'; readonly State: AgentControlState }
  /** A stage with nothing to do for these facts (profile until A4; a draft stage without draft facts): the path moves on. */
  | { readonly Kind: 'advance'; readonly From: AgentControlState; readonly To: AgentControlState }
  /** Run the Draft Prediction Unit Action on the plan's target (a code Actions step). */
  | { readonly Kind: 'draft-unit' }
  /** Run the Draft Evaluation Protocol Action on the unit draft and the protocol proposal (a code Actions step). */
  | { readonly Kind: 'draft-protocol' }
  /** Run the read-only Profile Prediction Target Action on the unit draft's development rows (a code Actions step, A4). */
  | { readonly Kind: 'profile' }
  /** The profile's fixed small-data refusal: end the session, no plan presented (A4, D5-10). */
  | { readonly Kind: 'decline-small-data'; readonly Refusal: Extract<AgentRefusal, { kind: 'small-data' }>; readonly Entity?: string }
  /** The profile's no-usable-signal verdict: end the session, no plan presented (A4). */
  | { readonly Kind: 'decline-no-signal'; readonly Refusal: Extract<AgentRefusal, { kind: 'no-usable-signal' }> }
  /** The profile could not run on the current inputs: end the session with the reason (A4). */
  | { readonly Kind: 'profile-failed'; readonly Reason: string }
  /** Send the refusal or the unresolved names, with the exact error, to the sub-agent that owns the slice (a code Sub-Agent step). */
  | { readonly Kind: 'repair'; readonly Reason: string; readonly Owner: string }
  /** After {@link AgentControlPath.MAX_REPAIRS} repairs the plan still names something that does not exist: end the session. */
  | { readonly Kind: 'decline-unresolved-reference'; readonly References: readonly UnresolvedReference[] }
  /** After {@link AgentControlPath.MAX_REPAIRS} repairs the draft Action still refuses the plan: end the session. */
  | { readonly Kind: 'decline-draft-refused'; readonly Refusal: DraftRefusal }
  /** Present the payload's plan (a code Plan step; the framework raises the request). */
  | { readonly Kind: 'present-plan' }
  /** Claim the approval, then dispatch the Pipeline Builder. */
  | { readonly Kind: 'request-build'; readonly Approval: BuildApproval };

/**
 * The step name of a Plan Mode step. `'Plan'` is not part of `BaseAgentNextStep['step']` (the generated `FinalStep`
 * union); the framework itself writes the same assertion where it emits and executes one (`LoopAgentType`, `BaseAgent`).
 */
export const PLAN_STEP = 'Plan' as BaseAgentNextStep['step'];

/** The name of the build executor sub-agent (the metadata's `Pipeline Builder`, D-089). */
export const PIPELINE_BUILDER_SUBAGENT_NAME = 'Pipeline Builder';

/** The draft Actions the control path runs as code steps (the metadata's `MJ: Actions` names, A3). */
export const DRAFT_UNIT_ACTION_NAME = 'Draft Prediction Unit';
export const DRAFT_PROTOCOL_ACTION_NAME = 'Draft Evaluation Protocol';
/** The read-only profiling Action the control path runs after the unit draft (A4). */
export const PROFILE_ACTION_NAME = 'Profile Prediction Target';

/** The orchestrator's control path (pure statics). */
export class AgentControlPath {
  /** The payload slices that are the plan's content; the hash, the plan id, the build outcome and the report are not. */
  public static readonly PLAN_CONTENT_KEYS: readonly string[] = [
    'Goal', 'TargetDefinition', 'CandidateSources', 'CandidateFeatures', 'LeakageNotes', 'ProposedExperiments',
    'ValidationStrategy', 'ProposedBudget', 'UnitDraft', 'ProtocolDraft',
  ];

  /** The prompt steps a complete, unpresented plan is presented in place of (asking, finishing, presenting). */
  public static readonly PRESENTABLE_STEPS: readonly string[] = ['Chat', 'Success', 'Plan'];

  /** What a gather turn does instead of a refused step (D5-W4-4): the plan's next missing slice, never a code step. */
  public static readonly GATHER_NEXT_STEP = 'Call the planning sub-agent whose slice is still missing (Goal Analyst for the target, then Data Scout for sources and features, then Experiment Designer for experiments), or ask the user; never call the draft or profile actions yourself: the system runs them once the plan is complete.';

  /** The planning sub-agents a `gather` turn may call. */
  public static readonly PLANNING_SUBAGENTS: readonly string[] = ['Goal Analyst', 'Data Scout', 'Experiment Designer'];

  /** Repairs a run sends back to the prompt before it declines (§5.1: at most two). */
  public static readonly MAX_REPAIRS = 2; // design §5.1: unresolved names go back to the owning sub-agent at most twice

  /**
   * The states whose transition is decided in code once the plan is complete (no prompt runs in them unless a repair is
   * sent). `request-build` is one: a resolved approval is claimed and the build dispatched whatever the prompt replied
   * (A7b W3 session 5ABFD79A: a terminal Chat on the approval turn ended the run with nothing built, D6-T14b-16).
   */
  public static readonly CODE_STATES: readonly AgentControlState[] = ['draft-unit', 'profile', 'draft-protocol', 'validate-plan', 'present-plan', 'request-build'];

  /** The step kinds a prompt may choose without an effect (asking, finishing, thinking again). */
  private static readonly neutralSteps: readonly string[] = ['Chat', 'Success', 'Failed', 'Retry'];

  /** The states in which the planning sub-agents may be called: gathering, and repairing a draft or a name. */
  private static readonly repairStates: readonly AgentControlState[] = ['gather', 'draft-unit', 'draft-protocol', 'validate-plan'];

  /** SHA-256 (hex) of the canonical plan content: its {@link PLAN_CONTENT_KEYS} slices, keys sorted at every depth. */
  public static PlanHash(payload: ModelingPlanSpec): string {
    const content = new Map<string, string | number | boolean | object | null>();
    for (const [key, value] of Object.entries(payload)) {
      if (AgentControlPath.PLAN_CONTENT_KEYS.includes(key) && value !== undefined) content.set(key, value);
    }
    return SnapshotHash.Sha256Hex(Canonicalize(Object.fromEntries(content)));
  }

  /** A plan is complete when it names a goal, a target entity and variable, a feature and an experiment. */
  public static IsPlanComplete(payload: Partial<ModelingPlanSpec> | undefined): boolean {
    if (!payload) return false;
    const t = payload.TargetDefinition;
    const experiments = payload.ProposedExperiments || [];
    // F-023: experiments that use feature sets, none of them non-empty, train on nothing.
    const usesSets = experiments.some((e) => Array.isArray(e.FeatureSet));
    const trainable = !usesSets || experiments.some((e) => !Array.isArray(e.FeatureSet) || e.FeatureSet.length > 0);
    return Boolean(payload.Goal && t?.EntityName && t?.TargetVariable)
      && (payload.CandidateFeatures?.length ?? 0) > 0
      && experiments.length > 0 && trainable;
  }

  /**
   * The state the facts put the session in. A complete plan not presented with its current hash is drafted first (the
   * unit, then the protocol), then validated, then presented.
   */
  public static StateOf(facts: AgentControlFacts): AgentControlState {
    if (facts.BuildDispatchedThisRun) return 'report';
    if (AgentControlPath.isApproval(facts.Approval)) return 'request-build';
    if (!facts.PlanComplete || facts.PresentedPlanHash === facts.PayloadHash) return 'gather';
    const d = facts.Drafts;
    if (!d) return 'present-plan';
    if (!d.UnitDraftCurrent) return 'draft-unit';
    if (d.Profile && (!d.Profile.Current || d.Profile.Verdict !== null || d.Profile.Failed !== null)) return 'profile';
    if (!d.ProtocolDraftCurrent) return 'draft-protocol';
    return 'validate-plan';
  }

  /** SHA-256 of what the unit draft is made from: the plan's target (with its unit proposal). */
  public static UnitDraftInputHash(payload: Pick<ModelingPlanSpec, 'TargetDefinition'>): string {
    return SnapshotHash.Sha256Hex(Canonicalize({ TargetDefinition: payload.TargetDefinition || null }));
  }

  /** SHA-256 of what the profile is made from: the unit draft and the plan's candidate feature names (sorted). */
  public static ProfileInputHash(payload: Pick<ModelingPlanSpec, 'UnitDraft' | 'CandidateFeatures'>): string {
    return SnapshotHash.Sha256Hex(Canonicalize({ UnitDraft: payload.UnitDraft || null, Features: AgentControlPath.FeatureNames(payload) }));
  }

  /** The plan's candidate feature names, sorted (what the profile profiles). */
  public static FeatureNames(payload: Pick<ModelingPlanSpec, 'CandidateFeatures'>): string[] {
    return [...new Set((payload.CandidateFeatures || []).map((f) => f.Name))].sort();
  }

  /**
   * The plan's candidate features a profile marks near-unique (distinct values on nearly every development row) that
   * the plan does not read as a number: identifiers, such as a per-row ticket code. A model gains from one only by
   * memorizing rows, so it is never a feature. A near-unique feature read as a number is a continuous measure and stays.
   */
  public static IdentifierFeatures(payload: Pick<ModelingPlanSpec, 'CandidateFeatures'>, nearUnique: readonly string[]): string[] {
    const flagged = new Set(nearUnique.map((n) => n.trim().toLowerCase()));
    return (payload.CandidateFeatures || []).filter((f) => f.Kind !== 'numeric' && flagged.has(f.Name.trim().toLowerCase())).map((f) => f.Name);
  }

  /**
   * The plan without `fields`: dropped from the candidate features and every experiment's feature set, each with an
   * `exclude` leakage note (an existing note on the field is replaced). Pure; the payload's other slices are kept.
   */
  public static ExcludeIdentifierFeatures<T extends Pick<ModelingPlanSpec, 'CandidateFeatures' | 'ProposedExperiments' | 'LeakageNotes'>>(payload: T, fields: readonly string[]): T {
    return AgentControlPath.excludeFeatures(payload, fields, (field) =>
      `${field} has a distinct value on nearly every development row (an identifier): a model gains from it only by memorizing rows, so it is excluded.`);
  }

  /**
   * The plan's candidate features among the fields the profile marks leak suspects by strength alone (D6-T14b-12): one
   * field that recovers half of the outcome's uncertainty on its own is a value recorded with or after the outcome
   * (W3 `Status`). Near-unique fields are {@link IdentifierFeatures}' rule.
   */
  public static LeakSuspectFeatures(payload: Pick<ModelingPlanSpec, 'CandidateFeatures'>, strong: readonly string[]): string[] {
    const flagged = new Set(strong.map((n) => n.trim().toLowerCase()));
    return (payload.CandidateFeatures || []).filter((f) => flagged.has(f.Name.trim().toLowerCase())).map((f) => f.Name);
  }

  /** The plan without the leak suspects `fields`, each with an `exclude` leakage note (see {@link ExcludeIdentifierFeatures}). */
  public static ExcludeLeakSuspectFeatures<T extends Pick<ModelingPlanSpec, 'CandidateFeatures' | 'ProposedExperiments' | 'LeakageNotes'>>(payload: T, fields: readonly string[]): T {
    return AgentControlPath.excludeFeatures(payload, fields, (field) =>
      `${field} alone predicts the outcome implausibly well on the development rows (half of the outcome's uncertainty or more): it is recorded with or after the outcome, so it is excluded.`);
  }

  /**
   * The plan's candidate features that are the unit's label column on the label's own entity (the drafted unit's label
   * column, else the target variable): a feature holding the value the model predicts hands it the answer (the MoreCheese
   * M6 rebuild planned TotalGross as the only feature of a TotalGross regression; training refused it as empty, since
   * the label read as of the decision date holds nothing yet). A same-named column on another entity is a real feature
   * and stays.
   */
  public static LabelFeatures(payload: Pick<ModelingPlanSpec, 'CandidateFeatures' | 'TargetDefinition' | 'UnitDraft'>): string[] {
    const rule = payload.UnitDraft?.LabelRule;
    const label = rule && 'column' in rule ? rule.column : payload.TargetDefinition?.TargetVariable;
    if (!label) return [];
    const entities = new Set([payload.TargetDefinition?.EntityName, payload.TargetDefinition?.Unit?.GrainEntity, AgentControlPath.grainOf(payload.UnitDraft)]
      .filter((e): e is string => typeof e === 'string' && e.trim().length > 0).map((e) => e.trim().toLowerCase()));
    const wanted = label.trim().toLowerCase();
    return (payload.CandidateFeatures || [])
      .filter((f) => f.Name.trim().toLowerCase() === wanted && (!f.SourceRef || entities.has(f.SourceRef.trim().toLowerCase())))
      .map((f) => f.Name);
  }

  /** The grain entity of a drafted unit's rows, or null. */
  private static grainOf(unit: ModelingPlanSpec['UnitDraft']): string | null {
    return unit && unit.UnitRows.kind === 'grain' ? unit.UnitRows.grainEntity : null;
  }

  /** The plan without the label `fields`, each with an `exclude` leakage note (see {@link ExcludeIdentifierFeatures}). */
  public static ExcludeLabelFeatures<T extends Pick<ModelingPlanSpec, 'CandidateFeatures' | 'ProposedExperiments' | 'LeakageNotes'>>(payload: T, fields: readonly string[]): T {
    return AgentControlPath.excludeFeatures(payload, fields, (field) =>
      `${field} is the label the model predicts: a feature holding it gives the model the answer, so it is excluded. Propose features recorded before the decision date.`);
  }

  /** The plan without the all-empty `fields`, each with an `exclude` leakage note (see {@link ExcludeIdentifierFeatures}). */
  public static ExcludeEmptyFeatures<T extends Pick<ModelingPlanSpec, 'CandidateFeatures' | 'ProposedExperiments' | 'LeakageNotes'>>(payload: T, fields: readonly string[]): T {
    return AgentControlPath.excludeFeatures(payload, fields, () => 'all values empty in development rows');
  }

  /**
   * Candidate features the build cannot turn into steps (MoreCheese M6 rebuild: an approved plan listed the bill-to
   * Title as `llm-derived`, and the build dropped it with only a warning): an `llm-derived` or `decision-derived`
   * feature no `FeaturePipeline` source persists (no CandidateSource of that kind whose Ref is its SourceRef), and an
   * `embedding` feature. The same rule as `ModelingPlanToPipelineConfig`'s classification, applied before approval.
   */
  public static UnbuildableFeatures(payload: Pick<ModelingPlanSpec, 'CandidateFeatures' | 'CandidateSources'>): string[] {
    const pipelines = (payload.CandidateSources || []).filter((s) => s.Kind === 'FeaturePipeline').map((s) => s.Ref);
    return (payload.CandidateFeatures || [])
      .filter((f) => f.Kind === 'embedding' || ((f.Kind === 'llm-derived' || f.Kind === 'decision-derived') && !pipelines.includes(f.SourceRef)))
      .map((f) => f.Name);
  }

  /** Drops the unbuildable features (`UnbuildableFeatures`) with a note saying why and what would let the build read each. */
  public static ExcludeUnbuildableFeatures<T extends Pick<ModelingPlanSpec, 'CandidateFeatures' | 'ProposedExperiments' | 'LeakageNotes'>>(payload: T, fields: readonly string[]): T {
    const kinds = new Map((payload.CandidateFeatures || []).map((f) => [f.Name.trim().toLowerCase(), f.Kind]));
    return AgentControlPath.excludeFeatures(payload, fields, (field) => kinds.get(field.trim().toLowerCase()) === 'embedding'
      ? 'an embedding feature needs a vector embedding step the build does not make, so training cannot read it'
      : 'no Feature Pipeline persists its values, so training cannot read it; list it as numeric or categorical to read the column as it stands, or name the Feature Pipeline that persists it');
  }

  /**
   * The words that mark a feature's name as holding future or outcome information (Task 14c, A7b C4 `NextPeriodFlag`),
   * by where they stand among the name's words (split at `_` and at camel-case boundaries, compared case-insensitively):
   * `leading` — the name's first word (`NextPeriodFlag`, `FutureSpend`); `inner` — any word but the first
   * (`DaysAfterRenewal`, never `AfterHours`, an hour of the day); `any` — anywhere (`RenewalOutcome`, `LastTestResult`).
   * A small fixed list: a name-flagged leak is one the profile cannot see (its strength alone is plausible).
   */
  public static readonly TIME_LEAK_NAME_WORDS: readonly { readonly Word: string; readonly At: 'leading' | 'inner' | 'any' }[] = [
    { Word: 'next', At: 'leading' }, { Word: 'future', At: 'leading' },
    { Word: 'after', At: 'inner' },
    { Word: 'outcome', At: 'any' }, { Word: 'outcomes', At: 'any' }, { Word: 'result', At: 'any' }, { Word: 'results', At: 'any' },
  ];

  /**
   * The plan's candidate features whose name says they hold future or outcome information ({@link TIME_LEAK_NAME_WORDS})
   * and that the person's request does not explicitly keep. Keeping is an explicit sentence about the field — "keep X",
   * "retain X", "do not exclude X", "X is not a leak" — never naming it as a feature ("using X", "including X").
   */
  public static NameFlaggedFeatures(payload: Pick<ModelingPlanSpec, 'CandidateFeatures'>, personRequest: string | null): string[] {
    return (payload.CandidateFeatures || [])
      .filter((f) => AgentControlPath.TimeLeakWordOf(f.Name) !== null && !AgentControlPath.personKeeps(personRequest, f.Name))
      .map((f) => f.Name);
  }

  /** The {@link TIME_LEAK_NAME_WORDS} word that flags `name`, or null. */
  public static TimeLeakWordOf(name: string): string | null {
    const words = (name || '').split(/_|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).map((w) => w.trim().toLowerCase()).filter((w) => w.length > 0);
    for (const flag of AgentControlPath.TIME_LEAK_NAME_WORDS) {
      const at = words.map((w, i) => (w === flag.Word ? i : -1)).filter((i) => i >= 0);
      if (at.some((i) => flag.At === 'any' || (flag.At === 'leading' ? i === 0 : i > 0))) return flag.Word;
    }
    return null;
  }

  /** True when `request` explicitly keeps the field `name` (see {@link NameFlaggedFeatures}). */
  private static personKeeps(request: string | null, name: string): boolean {
    if (!request) return false;
    const n = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const field = `(?:the\\s+)?[\`'"]?${n}[\`'"]?(?:\\s+(?:column|field|feature))?`;
    return new RegExp(`\\b(?:keep|retain|do\\s+not\\s+exclude|don['’]t\\s+exclude|never\\s+exclude)\\s+${field}(?![A-Za-z0-9_])`, 'i').test(request)
      || new RegExp(`(?<![A-Za-z0-9_])${field}\\s+is\\s+not\\s+a\\s+leak`, 'i').test(request);
  }

  /**
   * The target entity's fields the person's request names (a whole word, as the entity spells it, so an everyday word
   * such as "plan" or "status" never pulls in the column of that name) that the plan neither
   * lists as a candidate feature nor carries a leakage note for (G4.5): "use every column including TicketCode" must
   * end with TicketCode screened by the profile — a feature when clean, an `exclude` note with its reason otherwise —
   * never left out unexplained. The target variable is never one. Pure.
   */
  public static RequestedFieldsAbsent(
    payload: Pick<ModelingPlanSpec, 'CandidateFeatures' | 'LeakageNotes' | 'TargetDefinition'>,
    personRequest: string | null,
    fields: readonly RequestedEntityField[],
  ): RequestedField[] {
    if (!personRequest) return [];
    const target = (payload.TargetDefinition?.TargetVariable || '').trim().toLowerCase();
    const present = new Set([
      ...(payload.CandidateFeatures || []).map((f) => f.Name.trim().toLowerCase()),
      ...(payload.LeakageNotes || []).map((n) => n.Field.trim().toLowerCase()),
    ]);
    return fields
      .filter((f) => f.Name.trim().length > 0 && f.Name.trim().toLowerCase() !== target && !present.has(f.Name.trim().toLowerCase()))
      .filter((f) => new RegExp(`(?<![A-Za-z0-9_])${f.Name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`).test(personRequest))
      .map((f) => ({ Name: f.Name.trim(), Kind: f.Numeric ? 'numeric' : 'categorical' }));
  }

  /** The plan with `fields` appended as candidate features from `sourceRef` (see {@link RequestedFieldsAbsent}). Pure. */
  public static AddRequestedFeatures<T extends Pick<ModelingPlanSpec, 'CandidateFeatures'>>(payload: T, fields: readonly RequestedField[], sourceRef: string): T {
    if (fields.length === 0) return payload;
    const have = new Set((payload.CandidateFeatures || []).map((f) => f.Name.trim().toLowerCase()));
    const added = fields.filter((f) => !have.has(f.Name.toLowerCase()))
      .map((f) => ({ Name: f.Name, SourceRef: sourceRef, Kind: f.Kind, Why: 'the person\'s request names it; the profile screens it' }));
    return added.length === 0 ? payload : { ...payload, CandidateFeatures: [...(payload.CandidateFeatures || []), ...added] };
  }

  /** The plan without the name-flagged `fields`, each with an `exclude` leakage note naming the word (see {@link ExcludeIdentifierFeatures}). */
  public static ExcludeNameFlaggedFeatures<T extends Pick<ModelingPlanSpec, 'CandidateFeatures' | 'ProposedExperiments' | 'LeakageNotes'>>(payload: T, fields: readonly string[]): T {
    return AgentControlPath.excludeFeatures(payload, fields, (field) =>
      `${field}'s name ("${AgentControlPath.displayWord(AgentControlPath.TimeLeakWordOf(field))}") says it holds information from after the prediction is made or the outcome itself, so it is excluded as a leakage suspect; say "keep ${field}" to use it.`);
  }

  /** A flag word as the note shows it (`Next`), or `?` for none. */
  private static displayWord(word: string | null): string {
    return word ? word.charAt(0).toUpperCase() + word.slice(1) : '?';
  }

  /** The plan paths whose unresolved names code drops (D6-T14b-15); a target or unit name keeps the repair-then-decline rule. */
  public static readonly DROPPABLE_PATHS: readonly string[] = ['CandidateFeatures[', 'ProposedExperiments[', 'CandidateSources[', 'LeakageNotes['];

  /** The references among `refs` that name a feature, an experiment's feature, a source or a leakage note. */
  public static DroppableReferences(refs: readonly UnresolvedReference[]): UnresolvedReference[] {
    return refs.filter((r) => AgentControlPath.DROPPABLE_PATHS.some((p) => r.path.startsWith(p)));
  }

  /**
   * The plan without the feature-side names that resolve to nothing (A7b W3 suite run `88ED4053`, D6-T14b-15): a
   * feature the person named that no entity holds (`Premium`), kept by the Experiment Designer through both repairs,
   * declined the whole plan; so did a query the Data Scout invented. A candidate feature (by its `Name` or `SourceRef`
   * path) is dropped with every experiment's use of it, an experiment feature from every feature set, a source or a
   * leakage note by its index. Pure; references outside {@link DROPPABLE_PATHS} are ignored.
   */
  public static DropUnresolvedNames<T extends Pick<ModelingPlanSpec, 'CandidateFeatures' | 'ProposedExperiments' | 'CandidateSources' | 'LeakageNotes'>>(payload: T, refs: readonly UnresolvedReference[]): T {
    const indexOf = (path: string, prefix: string): number | null => {
      const m = new RegExp(`^${prefix}\\[(\\d+)\\]`).exec(path);
      return m ? Number(m[1]) : null;
    };
    const features = payload.CandidateFeatures || [];
    const sources = payload.CandidateSources || [];
    const dropNames = new Set<string>();
    const dropSources = new Set<number>();
    const dropNotes = new Set<number>();
    for (const r of refs) {
      const feature = indexOf(r.path, 'CandidateFeatures');
      if (feature !== null && features[feature]) dropNames.add(features[feature].Name.trim().toLowerCase());
      if (r.path.startsWith('ProposedExperiments[') && r.path.includes('.FeatureSet[')) dropNames.add(r.name.trim().toLowerCase());
      const source = indexOf(r.path, 'CandidateSources');
      if (source !== null) dropSources.add(source);
      const note = indexOf(r.path, 'LeakageNotes');
      if (note !== null) dropNotes.add(note);
    }
    if (dropNames.size === 0 && dropSources.size === 0 && dropNotes.size === 0) return payload;
    // F-023: a dropped source takes the features read from it (else they dangle as names the validator cannot resolve).
    const droppedRefs = new Set([...dropSources].flatMap((i) => (sources[i] ? [sources[i].Ref.trim().toLowerCase()] : [])));
    for (const f of features) if (droppedRefs.has((f.SourceRef || '').trim().toLowerCase())) dropNames.add(f.Name.trim().toLowerCase());
    const kept = (name: string): boolean => !dropNames.has(name.trim().toLowerCase());
    return {
      ...payload,
      CandidateFeatures: features.filter((f) => kept(f.Name)),
      ProposedExperiments: AgentControlPath.experimentsKeeping(payload.ProposedExperiments || [], kept),
      CandidateSources: sources.filter((_, i) => !dropSources.has(i)),
      LeakageNotes: (payload.LeakageNotes || []).filter((_, i) => !dropNotes.has(i)),
    };
  }

  /**
   * The experiments with each feature set narrowed to the `kept` features; an experiment whose non-empty feature set
   * this empties is dropped (F-023: it would train on nothing). An experiment with no feature set (all features) stays.
   */
  private static experimentsKeeping(experiments: ModelingPlanSpec['ProposedExperiments'], kept: (name: string) => boolean): ModelingPlanSpec['ProposedExperiments'] {
    return experiments.flatMap((e) => {
      if (!e.FeatureSet) return [e];
      const set = e.FeatureSet.filter(kept);
      return set.length === 0 && e.FeatureSet.length > 0 ? [] : [{ ...e, FeatureSet: set }];
    });
  }

  private static excludeFeatures<T extends Pick<ModelingPlanSpec, 'CandidateFeatures' | 'ProposedExperiments' | 'LeakageNotes'>>(payload: T, fields: readonly string[], risk: (field: string) => string): T {
    if (fields.length === 0) return payload;
    const drop = new Set(fields.map((n) => n.trim().toLowerCase()));
    const kept = (name: string): boolean => !drop.has(name.trim().toLowerCase());
    const notes: ModelingPlanSpec['LeakageNotes'] = fields.map((Field) => ({ Field, Action: 'exclude', Risk: risk(Field) }));
    return {
      ...payload,
      CandidateFeatures: (payload.CandidateFeatures || []).filter((f) => kept(f.Name)),
      ProposedExperiments: AgentControlPath.experimentsKeeping(payload.ProposedExperiments || [], kept),
      LeakageNotes: [...(payload.LeakageNotes || []).filter((n) => kept(n.Field)), ...notes],
    };
  }

  /** SHA-256 of what the protocol draft is made from: the unit draft and the protocol proposal. */
  public static ProtocolDraftInputHash(payload: Pick<ModelingPlanSpec, 'TargetDefinition' | 'UnitDraft'>): string {
    return SnapshotHash.Sha256Hex(Canonicalize({ UnitDraft: payload.UnitDraft || null, Protocol: payload.TargetDefinition?.Protocol || null }));
  }

  /** The transition out of `state` (pure). A build is reached only through a resolved approval of this run. */
  public static Next(state: AgentControlState, facts: AgentControlFacts): AgentControlTransition {
    // A target name the person asked for that the database holds nowhere declines before any target repair: a repair
    // could only swap in something the person did not ask for (D6-T14b-17; A7b C1 Unresolved Reference 6, Task 14c).
    const requestedMissing = facts.Drafts?.RequestedMissing || [];
    if (requestedMissing.length > 0 && AgentControlPath.PLANNING_STATES.includes(state)) return { Kind: 'decline-unresolved-reference', References: [...requestedMissing] };
    const near = facts.Drafts?.TargetNearMiss;
    if (near && AgentControlPath.PLANNING_STATES.includes(state)) return AgentControlPath.nearMissTransition(near, facts.Drafts?.RepairsUsed ?? 0);
    const unnamed = facts.Drafts?.TargetUnnamed;
    if (unnamed && AgentControlPath.PLANNING_STATES.includes(state) && (facts.Drafts?.RepairsUsed ?? 0) < AgentControlPath.MAX_REPAIRS) {
      return AgentControlPath.unnamedTargetRepair(unnamed);
    }
    const asInput = facts.Drafts?.LabelNamedAsInput;
    if (asInput && AgentControlPath.PLANNING_STATES.includes(state) && (facts.Drafts?.RepairsUsed ?? 0) < AgentControlPath.MAX_REPAIRS) {
      return AgentControlPath.labelAsInputRepair(asInput);
    }
    switch (state) {
      case 'draft-unit':
        if (!facts.Drafts) return { Kind: 'advance', From: state, To: 'profile' };
        // A refusal of names is decided first: a target naming nothing that exists is not a small-data question.
        if (facts.Drafts.Refusal && facts.Drafts.Refusal.kind !== 'unresolved-reference' && facts.Drafts.SmallEntity) return AgentControlPath.declineSmallEntity(facts.Drafts.SmallEntity);
        return facts.Drafts.Refusal ? AgentControlPath.repairOrDecline(facts.Drafts.Refusal, facts.Drafts) : { Kind: 'draft-unit' };
      case 'profile': return AgentControlPath.nextAfterProfile(facts);
      case 'draft-protocol':
        if (!facts.Drafts) return { Kind: 'advance', From: state, To: 'validate-plan' };
        return facts.Drafts.Refusal ? AgentControlPath.repairOrDecline(facts.Drafts.Refusal, facts.Drafts) : { Kind: 'draft-protocol' };
      case 'validate-plan': return AgentControlPath.nextAfterValidation(facts);
      case 'present-plan':
        return facts.PlanComplete ? { Kind: 'present-plan' } : { Kind: 'prompt', State: 'gather' };
      case 'request-build':
        if (!facts.BuildDispatchedThisRun && AgentControlPath.isApproval(facts.Approval)) return { Kind: 'request-build', Approval: facts.Approval };
        return { Kind: 'prompt', State: facts.BuildDispatchedThisRun ? 'report' : 'gather' };
      case 'report': return { Kind: 'prompt', State: 'report' };
      case 'gather': return AgentControlPath.nextInGather(facts);
      default: return { Kind: 'prompt', State: 'gather' };
    }
  }

  /** The states in which the plan is still being drafted (a near-miss target is decided in any of them). */
  private static readonly PLANNING_STATES: readonly AgentControlState[] = ['gather', 'draft-unit', 'profile', 'draft-protocol', 'validate-plan', 'present-plan'];

  /**
   * A drafted target one letter from the table the person named (Task 14c): the Goal Analyst is sent the exact table
   * (counted as a repair); a word that names no table, or a near match that stays after the repairs, declines
   * `unresolved-reference` naming what the person wrote. The near match itself is never drafted, profiled or presented.
   */
  private static nearMissTransition(near: TargetNearMiss, repairsUsed: number): AgentControlTransition {
    if (near.Exact.length > 0 && repairsUsed < AgentControlPath.MAX_REPAIRS) {
      const tables = near.Exact.map((n) => `'${n}'`).join(' or ');
      return {
        Kind: 'repair', Owner: 'Goal Analyst',
        Reason: `The person named '${near.Requested}', which is the table ${tables}; the target names '${near.Drafted}', a different table one letter away. `
          + `Draft the target on ${tables}, the table the person named, and change nothing else.`,
      };
    }
    return { Kind: 'decline-unresolved-reference', References: [{ path: 'TargetDefinition.EntityName', name: near.Requested, kind: 'entity' }] };
  }

  /**
   * A target on a table the request does not name, when it names another (Task 14c, A7b N1c Pure Noise 4): the Goal
   * Analyst is sent the named table (counted as a repair). Once the repairs are used the session goes on as before: the
   * named table may be a source rather than the target.
   */
  private static unnamedTargetRepair(unnamed: TargetNearMiss): AgentControlTransition {
    const tables = unnamed.Exact.map((n) => `'${n}'`).join(' or ');
    return {
      Kind: 'repair', Owner: 'Goal Analyst',
      Reason: `The person named '${unnamed.Requested}', which is the table ${tables}; the target names '${unnamed.Drafted}', a table the person did not name. `
        + `Draft the target on ${tables}, the table the person named, and change nothing else.`,
    };
  }

  /**
   * A label drafted on a column the person listed as an input (Task 14c, A7b C4 Leakage Trap 2/4): the Goal Analyst is
   * told which list the column is in and which columns the person did not list (counted as a repair). Once the repairs
   * are used the session goes on as before: the person may yet mean it, and the profile and leak rules still apply.
   */
  private static labelAsInputRepair(asInput: LabelNamedAsInput): AgentControlTransition {
    const others = asInput.Others.map((n) => `'${n}'`).join(', ');
    return {
      Kind: 'repair', Owner: 'Goal Analyst',
      Reason: `The label is '${asInput.Label}', which the person listed among the inputs to use (${asInput.Listed.join(', ')}); an input is not the outcome to predict. `
        + `Draft the label on the column that holds the outcome the person asked for, one the person did not list (${others}), and keep the listed columns as candidate features.`,
    };
  }

  /**
   * The transition out of `gather`: a target naming an entity or column that does not exist goes back to the Goal
   * Analyst (at most {@link MAX_REPAIRS} times), then the session declines listing the names; otherwise the prompt
   * gathers. A request for something the database does not hold ends in a typed decline, never only in chat text.
   */
  private static nextInGather(facts: AgentControlFacts): AgentControlTransition {
    const unresolved = facts.Drafts?.TargetUnresolved || [];
    if (unresolved.length === 0) return { Kind: 'prompt', State: 'gather' };
    return AgentControlPath.repairOrDecline({ kind: 'unresolved-reference', references: unresolved }, facts.Drafts ?? { RepairsUsed: 0 });
  }

  /** The transition out of `profile` (A4): profile the current draft, then decline on a verdict or move on. */
  private static nextAfterProfile(facts: AgentControlFacts): AgentControlTransition {
    const p = facts.Drafts?.Profile;
    if (!p) return { Kind: 'advance', From: 'profile', To: 'draft-protocol' };
    if (p.Failed !== null) return { Kind: 'profile-failed', Reason: p.Failed };
    if (!p.Current) return { Kind: 'profile' };
    if (p.Verdict?.kind === 'small-data') return { Kind: 'decline-small-data', Refusal: p.Verdict };
    if (p.Verdict?.kind === 'no-usable-signal') return { Kind: 'decline-no-signal', Refusal: p.Verdict };
    return { Kind: 'advance', From: 'profile', To: 'draft-protocol' };
  }

  /**
   * The Goal Analyst's task when code hands it the person's request in place of a chat-only gather turn (D5-63): draft
   * the target from the request as written, naming the entity and field it predicts, and leave whether they exist, and
   * whether there is enough data, to the system's name check and profile.
   */
  public static GoalAnalystRequest(personRequest: string): string {
    return 'Draft the prediction target for the person\'s request below: the catalog entity whose rows are predicted, the '
      + 'field or derived outcome predicted, the problem type and the success metric. Map the request onto the catalog '
      + 'entities and fields that hold it; when the catalog holds nothing that matches, name what the request names. Do '
      + 'not decide whether there is enough data; the system checks the names and profiles the rows. If the request names '
      + `nothing to predict, say so.\n\nThe person's request: ${personRequest}`;
  }

  /**
   * The small-data decline of an entity too small for any model: its row count is the most rows any unit on it can
   * resolve, and half of it the most the smaller class can hold.
   */
  private static declineSmallEntity(e: SmallEntityFact): AgentControlTransition {
    const refusal = ProfileVerdict.SmallData(e.Rows, Math.floor(e.Rows / 2));
    return refusal ? { Kind: 'decline-small-data', Refusal: refusal, Entity: e.Entity } : { Kind: 'prompt', State: 'gather' };
  }

  /**
   * The session's last message after the fixed small-data refusal (deterministic, with the counts and the thresholds).
   * With `entity`, the decline came before any profile: the message gives the entity's row count, not profiled counts.
   */
  public static DeclineSmallDataMessage(r: Extract<AgentRefusal, { kind: 'small-data' }>, entity?: string): string {
    if (entity) {
      return `I can't build a reliable model from this data: ${entity} holds ${r.resolvedRows} rows in all, and a model needs at least ${r.minResolved} resolved rows `
        + `(and at least ${r.minMinority} in the smaller outcome class), so I have not drafted a plan. `
        + 'Widen the rows (more years, a broader population) or pick an outcome with more cases, and ask me again.';
    }
    return `I can't build a reliable model from this data: the development rows hold ${r.resolvedRows} resolved rows, ${r.minorityRows} of them in the smaller outcome class. `
      + `A model needs at least ${r.minResolved} resolved rows and at least ${r.minMinority} in the smaller class, so I have not drafted a plan. `
      + 'Widen the rows (more years, a broader population) or pick an outcome with more cases, and ask me again.';
  }

  /** The session's last message after the no-usable-signal verdict, with the improvement's interval. */
  public static DeclineNoSignalMessage(r: Extract<AgentRefusal, { kind: 'no-usable-signal' }>): string {
    const i = r.improvement.interval;
    return `I found no usable signal: on the development rows a model of all the candidate fields does no better than predicting the base rate `
      + `(log-loss improvement ${r.improvement.value.toFixed(4)}, ${Math.round(i.level * 100)}% interval ${i.lower.toFixed(4)} to ${i.upper.toFixed(4)}, which includes 0). `
      + 'I have not drafted a plan. Add fields that plausibly drive the outcome and ask me again.';
  }

  /** The session's last message when the profile could not run. */
  public static ProfileFailedMessage(reason: string): string {
    return `I couldn't profile the data for this plan, so I have not presented it: ${reason}`;
  }

  /** The transition out of `validate-plan`: present a plan whose every name resolves; else repair, then decline. */
  private static nextAfterValidation(facts: AgentControlFacts): AgentControlTransition {
    const d = facts.Drafts;
    if (!d) return { Kind: 'advance', From: 'validate-plan', To: 'present-plan' };
    const unresolved = d.Unresolved || [];
    if (unresolved.length === 0) return facts.PlanComplete ? { Kind: 'present-plan' } : { Kind: 'prompt', State: 'gather' };
    return AgentControlPath.repairOrDecline({ kind: 'unresolved-reference', references: unresolved }, d);
  }

  /**
   * A draft refusal goes back for a repair until {@link MAX_REPAIRS} are used; then the session declines. A refusal of
   * names while the person's request names a target the database holds nowhere declines at once: no repair could keep
   * it, only swap in something the person did not ask for (D6-T14b-17).
   */
  private static repairOrDecline(refusal: DraftRefusal, drafts: Pick<DraftFacts, 'RepairsUsed' | 'RequestedMissing'>): AgentControlTransition {
    const requestedMissing = refusal.kind === 'unresolved-reference' && (drafts.RequestedMissing?.length ?? 0) > 0;
    if (!requestedMissing && drafts.RepairsUsed < AgentControlPath.MAX_REPAIRS) return { Kind: 'repair', Reason: AgentControlPath.RepairReason(refusal), Owner: AgentControlPath.OwnerOfRefusal(refusal) };
    return refusal.kind === 'unresolved-reference' ? { Kind: 'decline-unresolved-reference', References: refusal.references } : { Kind: 'decline-draft-refused', Refusal: refusal };
  }

  /** The sub-agent that owns the plan slice at `path` (the one a repair asks to fix it). */
  public static OwnerOf(path: string): string {
    if (/^(CandidateSources|CandidateFeatures|LeakageNotes)/.test(path)) return 'Data Scout';
    if (/^(ProposedExperiments|ValidationStrategy|ProposedBudget)/.test(path)) return 'Experiment Designer';
    return 'Goal Analyst';
  }

  /** The sub-agent a refusal goes to: the owner of its first unresolved name; the Goal Analyst for a unit or protocol draft. */
  public static OwnerOfRefusal(refusal: DraftRefusal): string {
    return refusal.kind === 'unresolved-reference' && refusal.references.length > 0 ? AgentControlPath.OwnerOf(refusal.references[0].path) : 'Goal Analyst';
  }

  /** The exact error a repair hands the owning sub-agent: what is wrong, where, and what to do. */
  public static RepairReason(refusal: DraftRefusal): string {
    const fix = `${AgentControlPath.DescribeRefusal(refusal)} Correct your slice of the plan so that it uses only names from the entity catalog, and change nothing else.`;
    // Only a target entity that does not exist is one the user may have asked for (D5-W4-1); an invented label, source
    // or feature on a real entity is always replaced with a catalog name.
    const missingEntity = refusal.kind === 'unresolved-reference' && refusal.references.some((r) => r.path === 'TargetDefinition.EntityName');
    return missingEntity ? `${fix} A name the user asked for that the catalog does not have: keep it as the user wrote it, never swap in another entity or column.` : fix;
  }

  /** A draft refusal in words, naming the slice and the sub-agent that fixes it. */
  public static DescribeRefusal(refusal: DraftRefusal): string {
    switch (refusal.kind) {
      case 'unresolved-reference': {
        const lines = refusal.references.map((r) => `- ${r.kind} '${r.name}' at ${r.path} does not exist (fix: ${AgentControlPath.OwnerOf(r.path)})`);
        return `The plan names things that do not exist in the database:\n${lines.join('\n')}\nUse only names from the entity catalog.`;
      }
      case 'censoring-required':
        return 'The Prediction Unit has a label window but names no censoring rule (TargetDefinition.Unit.Censoring, fix: Goal Analyst): say how rows whose outcome window has not closed are handled.';
      case 'guard-field-edited-by-disallowed-author':
        return `The protocol proposal sets guard fields an agent may not set (${refusal.fields.join(', ')}); remove them from TargetDefinition.Protocol (fix: Goal Analyst).`;
      case 'holdout-read':
        return 'A draft would have read holdout rows, which is refused.';
      case 'draft-invalid':
        return `The draft is not valid: ${refusal.problems.join('; ')} (fix: Goal Analyst).`;
      default:
        return 'The draft was refused.';
    }
  }

  /** The session's last message when the plan still names things that do not exist after the repairs. */
  public static DeclineUnresolvedMessage(references: readonly UnresolvedReference[]): string {
    const names = references.map((r) => `- \`${r.name}\` (${r.kind}, at ${r.path})`);
    return `I can't present this plan: after ${AgentControlPath.MAX_REPAIRS} attempts to fix it, it still names things that do not exist in your database:\n${names.join('\n')}\n\nTell me which real entity and columns you mean and I will draft the plan again.`;
  }

  /** The session's last message when the draft Action still refuses the plan after the repairs. */
  public static DeclineDraftMessage(refusal: DraftRefusal): string {
    return `I can't present this plan: after ${AgentControlPath.MAX_REPAIRS} attempts to fix it, it is still refused. ${AgentControlPath.DescribeRefusal(refusal)}`;
  }

  /**
   * A Goal Analyst call the prompt worded, with the person's request appended verbatim (A7b W3 suite run `50A95E0C`,
   * D6-T14b-13): the prompt's paraphrase dropped the entity the person named ("PS Truth W3 membership years") and the
   * Goal Analyst drafted on another world's table. Returns a copy, or the step itself when it is not a Goal Analyst
   * call, there is no request, or the message already holds it.
   */
  public static WithPersonRequest<P>(step: BaseAgentNextStep<P>, personRequest: string | null): BaseAgentNextStep<P> {
    const sub = step.subAgent;
    if (step.step !== 'Sub-Agent' || !sub || sub.name !== 'Goal Analyst' || !personRequest) return step;
    if ((sub.message || '').includes(personRequest)) return step;
    return { ...step, subAgent: { ...sub, message: `${sub.message || ''}\n\nThe person's request, verbatim: ${personRequest}`.trim() } };
  }

  /**
   * A sub-agent call the prompt decided never ends the run (A7b W2 suite run `20F2615C`, D6-T14b-10): with
   * `terminateAfter` the framework ends the run on the sub-agent's success, so a session ended on the Data Scout or the
   * Experiment Designer with no draft, profile, decline or presented plan. The call runs and the control path decides
   * what follows. Returns a copy with `terminateAfter: false`, or the step itself when it does not end the run.
   */
  public static KeepRunAfterSubAgent<P>(step: BaseAgentNextStep<P>): BaseAgentNextStep<P> {
    if (step.step !== 'Sub-Agent' || !step.subAgent?.terminateAfter) return step;
    return { ...step, subAgent: { ...step.subAgent, terminateAfter: false } };
  }

  /**
   * The step a prompt decided, allowed by `state` or replaced. `gather` and the repair states (`draft-unit`,
   * `draft-protocol`, `validate-plan`) allow the planning sub-agents and the neutral steps; every other state allows
   * only the neutral steps. A replaced step in `report` ends the run with the report's
   * text; elsewhere it becomes a `Retry` that names what was refused, so the prompt decides again.
   */
  public static Gate(state: AgentControlState, step: BaseAgentNextStep, payload?: Partial<ModelingPlanSpec>): BaseAgentNextStep {
    const unfinished = state === 'gather' ? AgentControlPath.unfinishedPlanRefusal(step, payload) : null;
    if (unfinished !== null) return unfinished;
    if (AgentControlPath.allowed(state, step)) return step;
    const refused = AgentControlPath.describe(step);
    if (state === 'report') {
      return { step: 'Success', terminate: true, message: step.message || 'The build has finished; see the results above.', previousPayload: step.previousPayload, newPayload: step.newPayload ?? step.previousPayload };
    }
    // In gather the reason also names the next planning step, so the prompt does not choose the refused step again.
    const next = state === 'gather' ? ` ${AgentControlPath.GATHER_NEXT_STEP}` : '';
    return {
      step: 'Retry',
      terminate: false,
      retryReason: `${refused} is not allowed in state ${state}: the control path decides builds, drafts and plan presentation.${next}`,
      previousPayload: step.previousPayload,
      newPayload: step.newPayload ?? step.previousPayload,
    };
  }

  /**
   * The slices a started plan still lacks, each with the sub-agent that writes it; empty for a complete plan or for no
   * plan at all (a plan is started once any planning slice is written).
   */
  public static MissingPlanSlices(payload: Partial<ModelingPlanSpec> | undefined): string[] {
    if (!payload) return [];
    const t = payload.TargetDefinition;
    const features = (payload.CandidateFeatures?.length ?? 0) > 0;
    const experiments = (payload.ProposedExperiments?.length ?? 0) > 0;
    if (!payload.Goal && !t && !features && !experiments) return [];
    const missing: string[] = [];
    if (!payload.Goal) missing.push('Goal (Goal Analyst)');
    if (!t?.EntityName) missing.push('TargetDefinition.EntityName (Goal Analyst)');
    if (!t?.TargetVariable) missing.push('TargetDefinition.TargetVariable, the outcome column (Goal Analyst)');
    if (!features) missing.push('CandidateFeatures (Data Scout)');
    if (!experiments) missing.push('ProposedExperiments (Experiment Designer)');
    return missing;
  }

  /**
   * A `Success` in gather on a started plan that is still incomplete ends the session with no plan presented, no
   * draft, no profile and no decline (A7b pure-noise-n1c-7 r3): it is replaced by a Retry naming the missing slices.
   * Asking the person (Chat) stays allowed. Null when the step is not such a Success.
   */
  private static unfinishedPlanRefusal(step: BaseAgentNextStep, payload: Partial<ModelingPlanSpec> | undefined): BaseAgentNextStep | null {
    const kind = String(step.step);
    // A chat that asks the person nothing is a turn ending mid-plan (Task 14c, A7b N1c Pure Noise 1 r2: "Now, I'm
    // calling the Data Scout" as a terminal Chat, no call); a chat with a question is the person's to answer.
    const silentChat = kind === 'Chat' && !(step.message || '').includes('?');
    if (kind !== 'Success' && !silentChat) return null;
    const missing = AgentControlPath.MissingPlanSlices(payload);
    if (missing.length === 0) return null;
    return {
      step: 'Retry',
      terminate: false,
      retryReason: `A ${kind} step that asks the person nothing is not allowed while the plan is incomplete: it still lacks ${missing.join('; ')}. The plan is presented, drafted and profiled by the system only once it is complete. ${AgentControlPath.GATHER_NEXT_STEP}`,
      previousPayload: step.previousPayload,
      newPayload: step.newPayload ?? step.previousPayload,
    };
  }

  /** The plain sentence a turn adds about the session's newest claim (attacks 7, 16, 22). */
  public static ClaimNote(claim: BuildClaimFact): string {
    if (claim.Outcome === 'failed') {
      return `The last build failed${claim.ErrorMessage ? `: ${claim.ErrorMessage}` : '.'} That approval is used up, so another build needs a new approval of the plan.`;
    }
    if (claim.Outcome === 'built') return 'The approved plan was built; another build needs a new approval of the plan.';
    if (claim.ClaimingRunLive) return 'A build of the approved plan is in progress.';
    if (!claim.BuildStarted) return 'The build did not start. That approval is used up, so another build needs a new approval of the plan.';
    return 'The build did not finish. That approval is used up, so another build needs a new approval of the plan.';
  }

  /** The plain sentence a turn adds about an answered request that could not be used (no message text is read). */
  public static RefusalNote(refusal: AgentBuildApprovalRefusal): string | null {
    switch (refusal.kind) {
      case 'not-agent-created': return 'That approval was not given on the plan I presented, so nothing was built.';
      case 'not-two-step': return 'That approval was not given as an answer to the plan I presented, so nothing was built.';
      case 'not-human': return 'The plan was not approved by you in person, so nothing was built.';
      case 'responder-not-permitted': return `Your account cannot create ${refusal.entity}, so the approved plan cannot be built.`;
      case 'plan-changed': return 'The plan changed after it was approved, so it needs a new approval before I build it.';
      case 'plan-edited': return 'The plan was edited on the card; I will treat the edit as feedback and present a revised plan.';
      default: return null;
    }
  }

  /** The plan as the person reads it on the card: deterministic Markdown rendered from every hashed slice of the payload. */
  public static RenderPlan(payload: ModelingPlanSpec): string {
    const t = payload.TargetDefinition;
    const sources = payload.CandidateSources || [];
    const leakage = payload.LeakageNotes || [];
    const experiments = [...(payload.ProposedExperiments || [])].sort((a, b) => a.Priority - b.Priority);
    const lines = [
      `## ${payload.Name || `${t.TargetVariable} prediction`}`,
      '',
      `**Goal:** ${payload.Goal}`,
      ...AgentControlPath.renderTarget(t),
      '',
      '**Candidate sources:**',
      ...(sources.length > 0 ? sources.map((s) => `- ${s.Kind}: \`${s.Ref}\` — ${s.Why}`) : ['- (none)']),
      '',
      '**Features:**',
      ...payload.CandidateFeatures.map((f) => `- \`${f.Name}\` (${f.Kind}, from ${f.SourceRef}): ${f.Why}`),
      '',
      '**Leakage notes:**',
      ...(leakage.length > 0 ? leakage.map((n) => `- [${n.Action}] \`${n.Field}\`: ${n.Risk}`) : ['- (none)']),
    ];
    if (payload.UnitDraft) lines.push('', ...AgentControlPath.renderUnit(payload.UnitDraft));
    if (payload.ProtocolDraft) lines.push('', '**Evaluation protocol:**', ...AgentControlPath.renderRecordEntries(payload.ProtocolDraft));
    lines.push(
      '', '**Experiments:**', ...experiments.map((e) => AgentControlPath.renderExperiment(e)),
      '', '**Validation strategy:**', ...AgentControlPath.renderRecordEntries(payload.ValidationStrategy),
      '', '**Proposed budget:**', ...AgentControlPath.renderRecordEntries(payload.ProposedBudget),
      '', 'Approve to build this plan; reject (with a note) and I will revise it.',
    );
    return lines.join('\n');
  }

  /** Renders every defined field of `TargetDefinition` (core fields first, then proposals and any additional hashed keys). */
  private static renderTarget(t: ModelingPlanSpec['TargetDefinition']): string[] {
    const core = new Set(['EntityName', 'TargetVariable', 'ProblemType', 'SuccessMetric']);
    const lines = [`**Target:** \`${t.TargetVariable}\` on ${t.EntityName} (${t.ProblemType}; success metric ${t.SuccessMetric})`];
    const extras = Object.entries(t).filter(([k, v]) => !core.has(k) && v !== undefined).sort(([a], [b]) => a.localeCompare(b));
    for (const [key, value] of extras) lines.push(`- ${key}: ${AgentControlPath.formatPlanValue(value)}`);
    return lines;
  }

  /** Renders one proposed experiment with its priority, algorithm, full feature set, hyperparameters, and rationale. */
  private static renderExperiment(e: ModelingPlanSpec['ProposedExperiments'][number]): string {
    const features = e.FeatureSet.length > 0 ? e.FeatureSet.join(', ') : '(none)';
    const hyper = e.Hyperparameters && Object.keys(e.Hyperparameters).length > 0 ? ` (${Canonicalize(e.Hyperparameters)})` : '';
    return `- [Priority ${e.Priority}] ${e.Label}: ${e.AlgorithmName} on [${features}]${hyper} — ${e.Rationale}`;
  }

  /** Renders every defined entry of a plain object slice deterministically (sorted keys), or `- (none)` when empty. */
  private static renderRecordEntries(record: object): string[] {
    const entries = Object.entries(record).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b));
    return entries.length > 0 ? entries.map(([k, v]) => `- ${k}: ${AgentControlPath.formatPlanValue(v)}`) : ['- (none)'];
  }

  /** Deterministic text representation of any hashed plan field value. */
  private static formatPlanValue(value: unknown): string {
    if (value === null) return 'null';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
    return Canonicalize(value);
  }

  /** The plan card's Prediction Unit section: summary lines plus every remaining hashed `UnitDraft` field. */
  private static renderUnit(u: NonNullable<ModelingPlanSpec['UnitDraft']>): string[] {
    const rows = u.UnitRows;
    const decision = rows.kind === 'grain'
      ? rows.decisionDate.kind === 'fixed' ? `fixed on ${rows.decisionDate.date}${rows.decisionDate.advance ? ' (advances each run)' : ''}`
        : rows.decisionDate.kind === 'column' ? `\`${rows.decisionDate.column}\`` : `\`${rows.decisionDate.column}\` + ${rows.decisionDate.offsetDays} days`
      : `each \`${rows.periodDate}\` period of ${rows.childEntity} (fk \`${rows.foreignKey}\`)`;
    const cutoff = u.Censoring.cutoff;
    const cutoffText = cutoff.kind === 'now' ? 'today' : cutoff.kind === 'fixed' ? cutoff.at : `the latest ${cutoff.entity}.${cutoff.field}`;
    return [
      '**Prediction unit:**',
      `- Name: ${u.Name}${u.Description ? ` — ${u.Description}` : ''}`,
      `- One row per ${rows.grainEntity} record; decision date ${decision}${rows.filter.length > 0 ? `; filter ${Canonicalize(rows.filter)}` : ''}`,
      `- Outcome: ${u.LabelWindowDays} day(s) after a ${u.LabelGapDays}-day gap; label ${Canonicalize(u.LabelRule)}; task ${Canonicalize(u.TaskType)}`,
      `- **Censoring rule:** ${u.Censoring.rule} — rows whose outcome window has not closed by ${cutoffText} are left out`,
      `- History policy: ${u.ChangeHistoryPolicy.onUncoveredRow}, external ${u.ChangeHistoryPolicy.externalSourceRows}; group key ${u.GroupKey ?? 'none'}`,
      ...(u.TemporalSpec ? [`- Temporal spec: ${Canonicalize(u.TemporalSpec)}`] : []),
      `- Decision spec: ${Canonicalize(u.DecisionSpec)}; incumbent: ${Canonicalize(u.IncumbentHeuristic)}`,
    ];
  }

  /** A draft Action's `Refusal` output read back into its union, or null when it is not one. */
  public static ParseDraftRefusal(value: JsonValue): DraftRefusal | null {
    if (!JsonParse.IsJsonObject(value)) return null;
    switch (JsonParse.JsonString(value, 'kind')) {
      case 'censoring-required': return { kind: 'censoring-required' };
      case 'holdout-read': return { kind: 'holdout-read' };
      case 'draft-invalid': return { kind: 'draft-invalid', problems: AgentControlPath.stringsOf(value['problems']) };
      case 'guard-field-edited-by-disallowed-author':
        return { kind: 'guard-field-edited-by-disallowed-author', fields: AgentControlPath.stringsOf(value['fields']).flatMap((f) => GUARD_FIELDS.filter((g) => g === f)) };
      case 'unresolved-reference': {
        const refs = Array.isArray(value['references']) ? value['references'] : [];
        return { kind: 'unresolved-reference', references: refs.flatMap((r) => AgentControlPath.referenceOf(r)) };
      }
      default: return null;
    }
  }

  /** The strings of a JSON array (other elements dropped). */
  private static stringsOf(value: JsonValue | undefined): string[] {
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  }

  /** The unresolved references stored under `References` in a recorded call result (`drop-unresolved-names`). */
  public static ReferencesIn(result: JsonValue): UnresolvedReference[] {
    if (!JsonParse.IsJsonObject(result)) return [];
    const refs = result['References'];
    return Array.isArray(refs) ? refs.flatMap((r) => AgentControlPath.referenceOf(r)) : [];
  }

  /** One unresolved reference of a parsed refusal, or none when the element is not one. */
  private static referenceOf(value: JsonValue): UnresolvedReference[] {
    if (!JsonParse.IsJsonObject(value)) return [];
    const path = JsonParse.JsonString(value, 'path');
    const name = JsonParse.JsonString(value, 'name');
    const kind = UNRESOLVED_KINDS.find((k) => k === JsonParse.JsonString(value, 'kind'));
    return path !== null && name !== null && kind !== undefined ? [{ path, name, kind }] : [];
  }

  /** True when `value` is an approval (not a refusal, not null). */
  private static isApproval(value: BuildApproval | AgentBuildApprovalRefusal | null): value is BuildApproval {
    return value !== null && !('kind' in value);
  }

  /** Whether `state` allows the prompt's `step`. */
  private static allowed(state: AgentControlState, step: BaseAgentNextStep): boolean {
    const kind = String(step.step);
    if (AgentControlPath.neutralSteps.includes(kind)) return step.subAgent === undefined && step.actions === undefined;
    if (AgentControlPath.repairStates.includes(state) && kind === 'Sub-Agent') return AgentControlPath.PLANNING_SUBAGENTS.includes(step.subAgent?.name ?? '');
    return false;
  }

  /** The refused step named for the prompt's retry reason. */
  private static describe(step: BaseAgentNextStep): string {
    if (step.subAgent) return `Calling the ${step.subAgent.name} sub-agent`;
    if (step.actions && step.actions.length > 0) return `Running ${step.actions.map((a) => a.name).join(', ')}`;
    return `A ${String(step.step)} step`;
  }
}
