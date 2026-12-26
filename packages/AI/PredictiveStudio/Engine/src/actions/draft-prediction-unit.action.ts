/**
 * @module actions/draft-prediction-unit.action
 *
 * **Draft Prediction Unit** — the agent's draft-only unit tool (PR 5, A3; D5-25, §5.1.2). It turns the plan's target
 * and the Goal Analyst's unit proposal (`TargetDefinition.Unit`) into a validated `UnitDraft` and writes no row: every
 * name is resolved against the passed provider's metadata (the grain entity, the label column, the decision-date
 * column, which must be a date, the group key and the filter fields), a unit with a label window must name its
 * censoring rule, a classification task takes its class order from the development rows only
 * (`AgentReadScope.DevelopmentRows`), and the draft passes PR 3's unit parser. The output is the draft or a typed
 * `DraftRefusal`, with `HoldoutRowsRead` (always 0) and the development-row preview counts. The control path stores
 * the draft in the plan payload; the Pipeline Builder saves unit version 1 from it after approval.
 */
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { RegisterClass } from '@memberjunction/global';
import { LogError, Metadata, RunView, type EntityFieldInfo, type EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import { BaseAction } from '@memberjunction/actions';
import {
  JsonParse, LegacyPipelines, PredictionUnit, ProtocolRows, TaskTypeRules, UtcDay,
  type CensoringRule, type DecisionDateRule, type DraftRefusal, type JsonValue, type LabelRule, type ModelingPlanSpec, type TaskType, type UnitDraft, type UnitProposal,
  type UnresolvedReference,
} from '@memberjunction/predictive-studio-core';

import { AgentReadScope, type AgentRowSet } from '../agent/agent-read-scope';
import type { UnitRow } from '../prediction-unit/unit-row-reader';
import { ProtocolDefaults } from '../protocol/protocol-defaults';
import { PredictiveStudioPipelineBuilder } from '../agent/pipeline-builder';
import { FeatureResolver } from '../feature-assembly/as-of/feature-resolution';
import { BasePredictiveStudioAction } from './base-predictive-studio.action';
export { DRAFT_PREDICTION_UNIT_DRIVER_CLASS } from './driver-classes';
import { DRAFT_PREDICTION_UNIT_DRIVER_CLASS } from './driver-classes';

/** The plan's target as the Action reads it (the unit proposal is `Unit`). */
export type DraftUnitTarget = ModelingPlanSpec['TargetDefinition'];

/** What drafting a unit reads: the provider's entity metadata and the draft unit's development rows. */
export interface DraftUnitDeps {
  readonly Provider: Pick<IMetadataProvider, 'EntityByName' | 'Entities'>;
  /** The draft unit's development rows (production: `AgentReadScope.DevelopmentRows` as the run's user). */
  readonly ReadDevelopmentRows: (unit: UnitDraft) => Promise<AgentRowSet>;
  /** The day a fixed decision date is drafted on; default today (UTC). */
  readonly Today?: Date;
  /**
   * How many rows of `entityName` hold a value in `column` (production: a count read as the run's user); null when it
   * cannot be counted. Absent: never consulted.
   */
  readonly CountDatedRows?: (entityName: string, column: string) => Promise<number | null>;
  /**
   * The earliest and latest value (`yyyy-mm-dd`, UTC) `column` holds on the rows of `entityName` (production: read as
   * the run's user); null when it holds none or cannot be read. Absent: never consulted.
   */
  readonly ReadDateRange?: (entityName: string, column: string) => Promise<DecisionDateRange | null>;
}

/** The earliest and latest day a decision-date column holds (`yyyy-mm-dd`, UTC). */
export interface DecisionDateRange {
  readonly Earliest: string;
  readonly Latest: string;
}

/** A drafted unit, or why there is none; never a row. */
export type UnitDraftOutcome =
  | { readonly Kind: 'draft'; readonly Draft: UnitDraft; readonly DevelopmentRows: number; readonly HoldoutRowsExcluded: number; readonly HoldoutRowsRead: 0 }
  | { readonly Kind: 'refused'; readonly Refusal: DraftRefusal; readonly HoldoutRowsRead: 0 };

/** The proposal's names, resolved. */
interface ResolvedUnitNames {
  readonly Grain: EntityInfo;
  readonly LabelColumn: string;
  readonly DecisionColumn: string | null;
}

/** A grain-entity field as {@link DraftPredictionUnitAction.HasPastReadableField} reads it. */
interface UntrackedGrainField { readonly Name: string; readonly AllowUpdateAPI: boolean; readonly IsVirtual: boolean; readonly IsPrimaryKey: boolean }

/** The grain entity as {@link DraftPredictionUnitAction.UntrackedPastDecisionProblem} reads it. */
export interface UntrackedGrain { readonly Name: string; readonly TrackRecordChanges?: boolean; readonly Fields?: readonly UntrackedGrainField[] }

/** The task a draft is drafted with, or why it has none (worded as the fix). */
type TaskOutcome = { readonly Ok: true; readonly Task: TaskType } | { readonly Ok: false; readonly Problem: string };

/** The defaults a proposal leaves to the Action. */
const DEFAULT_LABEL_WINDOW_DAYS = 1; // the legacy mapping's window: the outcome is the row's stored value
/** The refusal text of {@link DraftPredictionUnitAction.WindowWithoutDecisionDate}, worded as the fix. */
const WINDOW_NEEDS_DATE = 'LabelWindowDays is set but DecisionDateColumn is not: with no decision-date column every row is decided today, so no outcome window has closed and every row is censored. Set TargetDefinition.Unit.DecisionDateColumn to a date column of the grain entity (when each row\'s prediction is made), or ' + ProtocolDefaults.SNAPSHOT_REPAIR + '.';
const DEFAULT_DECISION: UnitDraft['DecisionSpec'] = { action: 'review', actorRole: 'analyst', capacityPerPeriod: null, period: 'month' };

/** Draft-only Prediction Unit tool. */
@RegisterClass(BaseAction, DRAFT_PREDICTION_UNIT_DRIVER_CLASS)
export class DraftPredictionUnitAction extends BasePredictiveStudioAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      const target = this.getJsonObjectParam(params, 'TargetDefinition');
      if (!target || !DraftPredictionUnitAction.IsTarget(target)) return this.fail('MISSING_TARGET', 'TargetDefinition (the plan\'s target, with its Unit proposal) is required.');
      const outcome = await DraftPredictionUnitAction.Draft(target, this.BuildDeps(params));
      return this.writeOutcome(params, outcome);
    } catch (e) {
      LogError(e);
      return this.fail('DRAFT_FAILED', e instanceof Error ? e.message : String(e));
    }
  }

  /** The Action's deps from the run params (the request's provider and user); overridable so tests inject fakes. */
  protected BuildDeps(params: RunActionParams): DraftUnitDeps {
    const provider = params.Provider || Metadata.Provider; // global-provider-ok: RunActionParams.Provider is optional; ActionEngine contract falls back to the global provider (ActionEngine-Base.ts:413-419)
    return {
      Provider: provider,
      ReadDevelopmentRows: (unit) => AgentReadScope.DevelopmentRows(unit, provider, params.ContextUser),
      CountDatedRows: (entityName, column) => DraftPredictionUnitAction.CountDatedRows(provider, params, entityName, column),
      ReadDateRange: (entityName, column) => DraftPredictionUnitAction.ReadDateRange(provider, params, entityName, column),
    };
  }

  /**
   * The earliest and latest value of `column` on the rows of `entityName`, read as the run's user (one row each, ordered
   * by the column); null when the column is not a field of the entity, holds no value, or a read fails. The column name
   * comes from the entity's metadata, never from the proposal's text.
   */
  public static async ReadDateRange(provider: IMetadataProvider, params: RunActionParams, entityName: string, column: string): Promise<DecisionDateRange | null> {
    const field = provider.EntityByName(entityName)?.Fields.find((f) => f.Name.toLowerCase() === column.trim().toLowerCase());
    if (!field) return null;
    const rv = RunView.FromMetadataProvider(provider);
    const end = async (direction: 'ASC' | 'DESC'): Promise<string | null> => {
      const result = await rv.RunView<Record<string, Date | string | null>>({
        EntityName: entityName, ExtraFilter: `${field.Name} IS NOT NULL`, OrderBy: `${field.Name} ${direction}`, Fields: [field.Name], MaxRows: 1, ResultType: 'simple',
      }, params.ContextUser);
      const day = result.Success && result.Results.length > 0 ? UtcDay.ToUtcDay(result.Results[0][field.Name] ?? null) : null;
      return day === null ? null : UtcDay.UtcDayIso(day);
    };
    const [earliest, latest] = await Promise.all([end('ASC'), end('DESC')]);
    return earliest === null || latest === null ? null : { Earliest: earliest, Latest: latest };
  }

  /**
   * Rows of `entityName` with a value in `column`, counted as the run's user; null when the column is not a field of the
   * entity or the count fails. The column name comes from the entity's metadata, never from the proposal's text.
   */
  public static async CountDatedRows(provider: IMetadataProvider, params: RunActionParams, entityName: string, column: string): Promise<number | null> {
    const field = provider.EntityByName(entityName)?.Fields.find((f) => f.Name.toLowerCase() === column.trim().toLowerCase());
    if (!field) return null;
    const result = await RunView.FromMetadataProvider(provider).RunView({ EntityName: entityName, ExtraFilter: `${field.Name} IS NOT NULL`, ResultType: 'count_only' }, params.ContextUser);
    return result.Success ? result.TotalRowCount : null;
  }

  /**
   * The validated draft of `target`'s unit, or the refusal: names first, then the censoring rule, then the task, then
   * PR 3's parser and the development-row read.
   */
  public static async Draft(target: DraftUnitTarget, deps: DraftUnitDeps): Promise<UnitDraftOutcome> {
    const named: UnitProposal = DraftPredictionUnitAction.NormalizedProposal(target.Unit || {});
    const firstNames = DraftPredictionUnitAction.ResolveNames(target, named, deps.Provider);
    if ('references' in firstNames) return DraftPredictionUnitAction.refused({ kind: 'unresolved-reference', references: firstNames.references });
    const proposal = await DraftPredictionUnitAction.WithoutEmptyDecisionDate(named, firstNames, deps);
    const names = proposal === named ? firstNames : DraftPredictionUnitAction.ResolveNames(target, proposal, deps.Provider);
    if ('references' in names) return DraftPredictionUnitAction.refused({ kind: 'unresolved-reference', references: names.references });
    if (DraftPredictionUnitAction.NeedsCensoring(proposal)) return DraftPredictionUnitAction.refused({ kind: 'censoring-required' });
    if (DraftPredictionUnitAction.WindowWithoutDecisionDate(proposal)) return DraftPredictionUnitAction.refused({ kind: 'draft-invalid', problems: [WINDOW_NEEDS_DATE] });
    const rule = DraftPredictionUnitAction.LabelRuleOf(proposal, names.LabelColumn);
    if (typeof rule === 'string') return DraftPredictionUnitAction.refused({ kind: 'draft-invalid', problems: [rule] });
    const dateLabel = DraftPredictionUnitAction.DateLabelProblem(target, rule, names);
    if (dateLabel !== null) return DraftPredictionUnitAction.refused({ kind: 'draft-invalid', problems: [dateLabel] });
    const today = UtcDay.UtcDayIso(deps.Today || new Date());
    const oneDay = await DraftPredictionUnitAction.OneDecisionDay(proposal, names, deps);
    const provisional = DraftPredictionUnitAction.BuildDraft(target, proposal, names, { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 }, today, rule, oneDay);
    const problems = DraftPredictionUnitAction.ParseProblems(provisional);
    if (problems.length > 0) return DraftPredictionUnitAction.refused({ kind: 'draft-invalid', problems });
    const task = await DraftPredictionUnitAction.TaskOf(target, proposal, provisional, deps);
    if (task.Ok === false) return DraftPredictionUnitAction.refused({ kind: 'draft-invalid', problems: [task.Problem] });
    const draft: UnitDraft = { ...provisional, TaskType: task.Task };
    const finalProblems = DraftPredictionUnitAction.ParseProblems(draft);
    if (finalProblems.length > 0) return DraftPredictionUnitAction.refused({ kind: 'draft-invalid', problems: finalProblems });
    const preview = await deps.ReadDevelopmentRows(draft);
    if (preview.Status !== 'read') return DraftPredictionUnitAction.refused({ kind: 'draft-invalid', problems: [preview.Reason] });
    const late = await DraftPredictionUnitAction.CreatedAfterEveryDecisionProblem(names.Grain.Name, preview.Rows, deps);
    if (late !== null) return DraftPredictionUnitAction.refused({ kind: 'draft-invalid', problems: [late] });
    const untracked = DraftPredictionUnitAction.UntrackedPastDecisionProblem(names.Grain, preview.Rows, deps.Today || new Date(), [names.LabelColumn, names.DecisionColumn]);
    if (untracked !== null) return DraftPredictionUnitAction.refused({ kind: 'draft-invalid', problems: [untracked] });
    return { Kind: 'draft', Draft: draft, DevelopmentRows: preview.Rows.length, HoldoutRowsExcluded: preview.HoldoutRowsExcluded, HoldoutRowsRead: 0 };
  }

  /**
   * Why a draft cannot train when even the earliest-created record of its grain entity was created after the latest
   * decision date of its development rows, or null. Training reads every feature as of each row's decision date, and a
   * record created after that date reads as nothing recorded, so every feature column would be empty on every row and
   * training would refuse only after the plan was approved (the MoreCheese M6 rebuild: Order Headers back-loaded at
   * install, decided on their OrderDate). Refusing at the draft lets the Goal Analyst re-plan the unit while it still
   * can. The creation day is read from `__mj_CreatedAt`; an entity without it, or a range that cannot be read, passes.
   */
  public static async CreatedAfterEveryDecisionProblem(grainEntity: string, rows: readonly UnitRow[], deps: DraftUnitDeps): Promise<string | null> {
    if (!deps.ReadDateRange || rows.length === 0) return null;
    const latestDecision = UtcDay.UtcDayIso(new Date(DraftPredictionUnitAction.LatestDecisionTime(rows)));
    const created = await deps.ReadDateRange(grainEntity, '__mj_CreatedAt');
    if (created === null || created.Earliest <= latestDecision) return null;
    return `every ${grainEntity} record was created on or after ${created.Earliest}, after the latest decision date of the unit's ` +
      `${rows.length} development rows (${latestDecision}), so as of each row's decision date nothing about it was recorded and every ` +
      `feature would be empty. Keep the entity; ${ProtocolDefaults.SNAPSHOT_REPAIR}, or name a decision date on or after ${created.Earliest}.`;
  }

  /**
   * Why a draft cannot train when its grain entity declares that it does not track Record Changes, every development
   * row is decided before today, and no field of the entity can be read as of a past day, or null. Training reads each
   * updatable field of such an entity as of the row's decision day, and with no change history what the field held on a
   * past day cannot be known, so every row reading it is left out and training refuses only after the plan was approved
   * (the MoreCheese M1 rebuild: Member Renewal Signals, a virtual entity whose every field is updatable, dated on a
   * one-day ReferenceDate with a 30-day window). A field that is immutable after creation
   * ({@link FeatureResolver.IsImmutableAfterCreate}) reads its stored value on any day, and so does a one-hop feature
   * reached through it, so an entity with one (other than its key, the label and the decision-date column, named in
   * `notFeatures`) passes: the plan may read only those, and training refuses `decision-date-before-change-history` if
   * it does not. Only an explicit `false` counts: metadata that does not say passes, as a range that cannot be read does above.
   */
  public static UntrackedPastDecisionProblem(grain: UntrackedGrain, rows: readonly UnitRow[], today: Date, notFeatures: readonly (string | null)[] = []): string | null {
    if (grain.TrackRecordChanges !== false || rows.length === 0) return null;
    if (DraftPredictionUnitAction.HasPastReadableField(grain, notFeatures)) return null;
    const latestDecision = UtcDay.UtcDayIso(new Date(DraftPredictionUnitAction.LatestDecisionTime(rows)));
    const day = UtcDay.UtcDayIso(today);
    if (latestDecision >= day) return null;
    return `${grain.Name} does not track Record Changes and every field of it can change, so what its fields held on the unit's decision dates (the latest ${latestDecision}, ` +
      `before today ${day}) cannot be known: every feature read from it would leave all ${rows.length} development rows out at training. ` +
      `Keep the entity; ${ProtocolDefaults.SNAPSHOT_REPAIR}.`;
  }

  /**
   * Whether the grain entity has a field, other than its primary key, a system column and the names in `notFeatures`
   * (compared case-insensitively), whose stored value is its value since creation ({@link FeatureResolver.IsImmutableAfterCreate}).
   */
  public static HasPastReadableField(grain: UntrackedGrain, notFeatures: readonly (string | null)[]): boolean {
    const skip = new Set(notFeatures.filter((n): n is string => typeof n === 'string').map((n) => n.trim().toLowerCase()));
    return (grain.Fields || []).some((f) => !f.IsPrimaryKey && !skip.has(f.Name.trim().toLowerCase()) && FeatureResolver.IsImmutableAfterCreate(f));
  }

  /**
   * The latest decision instant of `rows` (epoch ms), read in one pass: spreading every row into `Math.max` throws a
   * RangeError once the development read passes the engine's argument limit (about 125k rows in V8). Rows must be non-empty.
   */
  public static LatestDecisionTime(rows: readonly UnitRow[]): number {
    let latest = -Infinity;
    for (const r of rows) latest = Math.max(latest, r.DecisionDate.getTime());
    return latest;
  }

  /**
   * The proposal as the Goal Analyst meant it (A7b C4/N1c, D6-T14b-19): an empty-string name and a zero window, gap or
   * offset are absent members, and a snapshot proposal (no decision-date column) drops its own censoring for the
   * default, since every row of a snapshot is decided today and a cut at "now" leaves none resolved.
   */
  public static NormalizedProposal(proposal: UnitProposal): UnitProposal {
    const out: UnitProposal = { ...proposal };
    for (const key of ['GrainEntity', 'LabelColumn', 'DecisionDateColumn', 'GroupKey'] as const) {
      const value = out[key];
      if (typeof value === 'string' && value.trim() === '') delete out[key];
    }
    for (const key of ['DecisionDateOffsetDays', 'LabelWindowDays', 'LabelGapDays'] as const) {
      if (out[key] === 0 || out[key] === null) delete out[key];
    }
    if (!out.DecisionDateColumn && !out.LabelWindowDays) delete out.Censoring;
    return out;
  }

  /**
   * The proposal as a snapshot of the stored outcome when its decision-date column dates nothing on the grain entity
   * ({@link DatesNothing}: no value on any row, or one day on every row) and it sets no label window (Task 14c, A7b N1c
   * Pure Noise 5: "T" is empty on every N1c row, so every read refused missing-decision-date): such a column orders no
   * row before another, so every row is decided today, as in a proposal with no date ({@link NormalizedProposal}). A
   * window needs the date, so a windowed proposal is unchanged ({@link OneDecisionDay} fixes one dated on one day); so
   * is one whose column cannot be read or holds dates that vary.
   */
  public static async WithoutEmptyDecisionDate(proposal: UnitProposal, names: ResolvedUnitNames, deps: DraftUnitDeps): Promise<UnitProposal> {
    if (!names.DecisionColumn || proposal.LabelWindowDays) return proposal;
    if (!(await DraftPredictionUnitAction.DatesNothing(names.Grain.Name, names.DecisionColumn, deps))) return proposal;
    const snapshot: UnitProposal = { ...proposal };
    delete snapshot.DecisionDateColumn;
    delete snapshot.DecisionDateOffsetDays;
    return DraftPredictionUnitAction.NormalizedProposal(snapshot);
  }

  /**
   * True when `column` dates no row apart from another: it holds no value on any row (counted), or one day on every row
   * (its earliest and latest values are the same day; the MoreCheese renewal signals' ReferenceDate is 2026-06-20 on all
   * 2,392 rows, and a draft dated on it carved no holdout: "The cutoff would leave no training rows"). False when it
   * cannot be read.
   */
  public static async DatesNothing(entity: string, column: string, deps: DraftUnitDeps): Promise<boolean> {
    if (deps.CountDatedRows && (await deps.CountDatedRows(entity, column)) === 0) return true;
    if (!deps.ReadDateRange) return false;
    const range = await deps.ReadDateRange(entity, column);
    return range !== null && range.Earliest === range.Latest;
  }

  /**
   * The one day a windowed proposal's decision-date column holds on every row of the grain entity, or null (no window —
   * {@link WithoutEmptyDecisionDate} drafts that as a snapshot — no column, a range it cannot read, or dates that vary).
   * Such a column decides every row on that day, so the draft dates its rows with that fixed day (plus the offset)
   * rather than the column: the label window is kept, and the default holdout is the seeded row hash a fixed decision
   * date takes, since a date-carved holdout has no earlier day to train on (the MoreCheese renewal signals' ReferenceDate
   * drafted on the column refused "The cutoff would leave no training rows").
   */
  public static async OneDecisionDay(proposal: UnitProposal, names: ResolvedUnitNames, deps: DraftUnitDeps): Promise<string | null> {
    if (!names.DecisionColumn || !proposal.LabelWindowDays || !deps.ReadDateRange) return null;
    const range = await deps.ReadDateRange(names.Grain.Name, names.DecisionColumn);
    return range !== null && range.Earliest === range.Latest ? range.Earliest : null;
  }

  /**
   * A label window with no decision-date column: every row would be decided today, so no outcome window has closed and
   * every row is censored. The proposal must date its rows, or describe a snapshot of the stored outcome (no window).
   */
  public static WindowWithoutDecisionDate(proposal: UnitProposal): boolean {
    return (proposal.LabelWindowDays || 0) > DEFAULT_LABEL_WINDOW_DAYS && !proposal.DecisionDateColumn;
  }

  /** A label window the proposal sets explicitly needs an explicit censoring rule. */
  public static NeedsCensoring(proposal: UnitProposal): boolean {
    return (proposal.LabelWindowDays || 0) > 0 && !proposal.Censoring;
  }

  /**
   * Every name the proposal uses, resolved on the provider: the grain entity, the label column, the decision-date
   * column (a date or datetime field), the group key and the filter fields; the unresolved ones otherwise.
   */
  public static ResolveNames(
    target: DraftUnitTarget, proposal: UnitProposal, provider: DraftUnitDeps['Provider'],
  ): ResolvedUnitNames | { readonly references: readonly UnresolvedReference[] } {
    const refs: UnresolvedReference[] = [];
    const grainName = proposal.GrainEntity || target.EntityName;
    const grain = PredictiveStudioPipelineBuilder.ResolveEntity(grainName, provider) || null;
    if (!grain) refs.push({ path: proposal.GrainEntity ? 'TargetDefinition.Unit.GrainEntity' : 'TargetDefinition.EntityName', name: grainName, kind: 'entity' });
    const label = DraftPredictionUnitAction.field(grain, proposal.LabelColumn || target.TargetVariable);
    if (!label) refs.push({ path: proposal.LabelColumn ? 'TargetDefinition.Unit.LabelColumn' : 'TargetDefinition.TargetVariable', name: proposal.LabelColumn || target.TargetVariable, kind: 'field' });
    const dateName = proposal.DecisionDateColumn || null;
    const date = dateName === null ? null : DraftPredictionUnitAction.field(grain, dateName);
    if (dateName !== null && (!date || date.TSType !== 'Date')) refs.push({ path: 'TargetDefinition.Unit.DecisionDateColumn', name: dateName, kind: 'field' });
    if (proposal.GroupKey && !DraftPredictionUnitAction.field(grain, proposal.GroupKey)) refs.push({ path: 'TargetDefinition.Unit.GroupKey', name: proposal.GroupKey, kind: 'field' });
    (proposal.Filter || []).forEach((f, i) => {
      if (!DraftPredictionUnitAction.field(grain, f.field)) refs.push({ path: `TargetDefinition.Unit.Filter[${i}].field`, name: f.field, kind: 'field' });
    });
    if (refs.length > 0 || !grain || !label) return { references: refs };
    return { Grain: grain, LabelColumn: label.Name, DecisionColumn: date ? date.Name : null };
  }

  /**
   * The label rule of a proposal: the label column's own values, or a yes/no test on it (`LabelTest` is-set →
   * `column-is-set`, equals → `column-equals` with the values as text); the problem, worded as the fix, otherwise.
   */
  public static LabelRuleOf(proposal: UnitProposal, column: string): LabelRule | string {
    const test = proposal.LabelTest;
    if (!test) return { kind: 'column', column };
    if (test.Kind === 'is-set') return { kind: 'column-is-set', column };
    if (test.Kind === 'equals') {
      const values = (Array.isArray(test.Values) ? test.Values : []).map((v) => String(v).trim()).filter((v) => v.length > 0);
      return values.length > 0 ? { kind: 'column-equals', column, values } : 'TargetDefinition.Unit.LabelTest {"Kind":"equals"} needs the values that count as the outcome in "Values" (e.g. ["Voided"]).';
    }
    return `TargetDefinition.Unit.LabelTest must be {"Kind":"is-set"} or {"Kind":"equals","Values":[...]}; got ${JSON.stringify(test)}.`;
  }

  /**
   * A classification whose label is a date column's raw value (each date its own class), worded as the fix: a "was it
   * reversed / cancelled" outcome is a LabelTest is-set on that column. Null for any other draft.
   */
  public static DateLabelProblem(target: DraftUnitTarget, rule: LabelRule, names: ResolvedUnitNames): string | null {
    if (target.ProblemType !== 'classification' || rule.kind !== 'column') return null;
    if (DraftPredictionUnitAction.field(names.Grain, rule.column)?.TSType !== 'Date') return null;
    return `${rule.column} is a date column: its dates are not classes. To predict whether it is set (e.g. whether the record was reversed), set TargetDefinition.Unit.LabelTest to {"Kind":"is-set"} with LabelColumn "${rule.column}"; otherwise set TargetVariable and Unit.LabelColumn to the outcome column.`;
  }

  /**
   * A classification label holding fractional numbers (each value its own class: a measurement, not an outcome),
   * worded as the fix; null when every label is a class label.
   */
  public static FractionalLabelProblem(column: string, classes: readonly string[]): string | null {
    const fractional = classes.find((c) => Number.isFinite(Number(c)) && !Number.isInteger(Number(c)));
    if (fractional === undefined) return null;
    return `${column} holds fractional numbers (e.g. ${fractional}), so each value would be its own class: it is a measurement, not a yes/no or category outcome. Set TargetDefinition.TargetVariable and Unit.LabelColumn to the outcome column (columns the person predicts *with* are features), or describe the outcome with TargetDefinition.Unit.LabelTest.`;
  }

  /**
   * The adverse class the proposal declares, as text: `AdverseClass`, else what a declared (even malformed) TaskType
   * names — its `adverseClass` member or `classOrder[adverseIndex]`. Null when it declares none.
   */
  public static DeclaredAdverseClass(proposal: UnitProposal): string | null {
    const text = (v: JsonValue | undefined): string | null => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') && String(v).trim().length > 0 ? String(v).trim() : null;
    const own = proposal.AdverseClass;
    if (own !== undefined && own !== null && String(own).trim().length > 0) return String(own).trim();
    const raw = DraftPredictionUnitAction.declaredTaskJson(proposal);
    if (raw === null || !JsonParse.IsJsonObject(raw)) return null;
    const named = text(raw['adverseClass']);
    if (named !== null) return named;
    const order = raw['classOrder'];
    const index = raw['adverseIndex'];
    return Array.isArray(order) && (index === 0 || index === 1) ? text(order[index]) : null;
  }

  /**
   * The draft's task: binary over "0"/"1" for a yes/no label test ("1" adverse unless the declared adverse class is
   * "0"); the declared TaskType when it parses; otherwise the classes of the development rows (a malformed declared
   * TaskType is derived again, keeping the adverse class it names).
   */
  public static async TaskOf(target: DraftUnitTarget, proposal: UnitProposal, provisional: UnitDraft, deps: DraftUnitDeps): Promise<TaskOutcome> {
    const declared = DraftPredictionUnitAction.DeclaredAdverseClass(proposal);
    const kind = provisional.LabelRule.kind;
    if (kind === 'column-is-set' || kind === 'column-equals') return { Ok: true, Task: { kind: 'binary', classOrder: ['0', '1'], adverseIndex: declared === '0' ? 0 : 1 } };
    const raw = DraftPredictionUnitAction.declaredTaskJson(proposal);
    const parsed = raw === null ? null : TaskTypeRules.ParseTaskType(raw);
    if (parsed !== null && parsed.Ok) return { Ok: true, Task: parsed.Value };
    return DraftPredictionUnitAction.TaskFromDevelopmentRows(target, provisional, deps, declared);
  }

  /** The proposal's declared TaskType as JSON, or null when it declares none. */
  private static declaredTaskJson(proposal: UnitProposal): JsonValue | null {
    if (proposal.TaskType === undefined || proposal.TaskType === null) return null;
    const parsed = JsonParse.ParseJsonText(JSON.stringify(proposal.TaskType), 'TaskType');
    return parsed.Ok ? parsed.Value : null;
  }

  /** The draft from the resolved names, the proposal's choices and the defaults, with `task` as its task and `rule` as its label. */
  public static BuildDraft(
    target: DraftUnitTarget, proposal: UnitProposal, names: ResolvedUnitNames, task: TaskType, today: string,
    rule: LabelRule = { kind: 'column', column: names.LabelColumn }, oneDay: string | null = null,
  ): UnitDraft {
    const offset = proposal.DecisionDateOffsetDays || 0;
    const decisionDate = oneDay === null ? DraftPredictionUnitAction.decisionDate(names.DecisionColumn, offset, today) : DraftPredictionUnitAction.fixedDay(oneDay, offset);
    return {
      Name: `${names.Grain.Name} — ${target.TargetVariable} unit`,
      Description: `Drafted by the Model Development Agent from the plan's target (${target.EntityName}.${target.TargetVariable}).`,
      UnitRows: { kind: 'grain', grainEntity: names.Grain.Name, decisionDate, filter: proposal.Filter || [] },
      LabelRule: rule,
      LabelWindowDays: proposal.LabelWindowDays ?? DEFAULT_LABEL_WINDOW_DAYS, // ?? : 0 is a real window (an outcome known at the decision)
      LabelGapDays: proposal.LabelGapDays || 0,
      TaskType: task,
      Censoring: proposal.Censoring || DraftPredictionUnitAction.defaultCensoring(names.DecisionColumn, today),
      ChangeHistoryPolicy: { onUncoveredRow: 'exclude-and-count', externalSourceRows: 'ineligible' },
      GroupKey: proposal.GroupKey || null,
      TemporalSpec: null,
      DecisionSpec: proposal.DecisionSpec || DEFAULT_DECISION,
      IncumbentHeuristic: { kind: 'none' },
    };
  }

  /**
   * The task of a draft with no (well-formed) declared task: continuous for a regression; for a classification, the
   * classes the development rows hold — two → binary whose adverse class is `declaredAdverse` (when the rows hold it)
   * or the one the target's name declares; three or more → multiclass, `declaredAdverse` its adverse class.
   */
  public static async TaskFromDevelopmentRows(target: DraftUnitTarget, provisional: UnitDraft, deps: DraftUnitDeps, declaredAdverse: string | null = null): Promise<TaskOutcome> {
    if (target.ProblemType === 'regression') return { Ok: true, Task: { kind: 'continuous' } };
    const rows = await deps.ReadDevelopmentRows(provisional);
    if (rows.Status !== 'read') return { Ok: false, Problem: rows.Reason };
    const classes = [...new Set(rows.Rows.map((r) => String(r.Label).trim()).filter((l) => l.length > 0))].sort();
    const [first, second] = classes;
    const fractional = DraftPredictionUnitAction.FractionalLabelProblem(provisional.LabelRule.kind === 'column' ? provisional.LabelRule.column : target.TargetVariable, classes);
    if (fractional !== null) return { Ok: false, Problem: fractional };
    if (classes.length < 2 || first === undefined || second === undefined) return { Ok: false, Problem: `the development rows hold ${classes.length} class of ${target.TargetVariable}; a classification needs two or more` };
    const quoted = classes.map((c) => `"${c}"`);
    const declaredIndex = declaredAdverse === null ? -1 : classes.indexOf(declaredAdverse);
    if (declaredAdverse !== null && declaredIndex < 0) return { Ok: false, Problem: `TargetDefinition.Unit.AdverseClass "${declaredAdverse}" is not one of the classes the development rows hold: ${quoted.join(', ')}.` };
    if (classes.length > 2) return { Ok: true, Task: { kind: 'multiclass', classOrder: classes, adverseIndices: declaredIndex < 0 ? [] : [declaredIndex] } };
    if (declaredIndex === 0 || declaredIndex === 1) return { Ok: true, Task: { kind: 'binary', classOrder: [first, second], adverseIndex: declaredIndex } };
    const outcome = LegacyPipelines.LegacyOutcomeCandidates({ FeatureSteps: null, Hyperparameters: null, ModelLineage: null, TargetVariable: target.TargetVariable, ProblemType: target.ProblemType });
    const adverse = LegacyPipelines.LegacyAdverseClass([first, second], outcome);
    if (adverse.Kind === 'undetermined') return { Ok: false, Problem: `${adverse.Reason} Set TargetDefinition.Unit.AdverseClass to the adverse (bad) outcome: ${quoted.join(' or ')}.` };
    return { Ok: true, Task: { kind: 'binary', classOrder: [first, second], adverseIndex: adverse.AdverseIndex } };
  }

  /** PR 3's unit parser's problems with a draft (empty when it parses). */
  public static ParseProblems(draft: UnitDraft): string[] {
    const parsed = PredictionUnit.ParsePredictionUnitRow({
      ...ProtocolRows.UnitDraftColumns(draft), ID: AgentReadScope.DRAFT_UNIT_ID, LineageRootID: AgentReadScope.DRAFT_UNIT_ID, Version: 1, LabelVersion: 1,
      AuthoredBy: JSON.stringify({ kind: 'system', component: 'agent-draft' }),
    });
    return parsed.Ok === false ? [...parsed.Errors] : [];
  }

  /** True for a JSON object shaped as the plan's target. */
  public static IsTarget(value: Record<string, unknown>): value is Record<string, unknown> & DraftUnitTarget {
    return typeof value['EntityName'] === 'string' && typeof value['TargetVariable'] === 'string' && (value['ProblemType'] === 'classification' || value['ProblemType'] === 'regression');
  }

  /** The decision date: the column (plus the offset), or one fixed day advancing each run. */
  private static decisionDate(column: string | null, offsetDays: number, today: string): DecisionDateRule {
    if (column === null) return { kind: 'fixed', date: today, advance: 'each-run' };
    return offsetDays === 0 ? { kind: 'column', column } : { kind: 'column-offset', column, offsetDays };
  }

  /** A fixed decision date that never moves: `day` (`yyyy-mm-dd`) plus `offsetDays`. */
  private static fixedDay(day: string, offsetDays: number): DecisionDateRule {
    const start = UtcDay.ToUtcDay(day);
    return { kind: 'fixed', date: start === null ? day : UtcDay.UtcDayIso(UtcDay.AddUtcDays(start, offsetDays)) };
  }

  /** The censoring a proposal without a window gets (the legacy mapping's): now for a dated unit, the next day for a fixed one. */
  private static defaultCensoring(column: string | null, today: string): CensoringRule {
    if (column !== null) return { rule: 'exclude-unresolved', cutoff: { kind: 'now' } };
    const day = UtcDay.ToUtcDay(today);
    return { rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: day === null ? today : UtcDay.UtcDayIso(UtcDay.AddUtcDays(day, 1)) } };
  }

  /** The field of `entity` named `name` (case-insensitive), or null. */
  private static field(entity: EntityInfo | null, name: string): EntityFieldInfo | null {
    const wanted = (name || '').trim().toLowerCase();
    return entity?.Fields.find((f) => f.Name.toLowerCase() === wanted) || null;
  }

  private static refused(refusal: DraftRefusal): UnitDraftOutcome {
    return { Kind: 'refused', Refusal: refusal, HoldoutRowsRead: 0 };
  }

  /** The outcome as output params: the draft or the refusal, with the read counts. */
  private writeOutcome(params: RunActionParams, outcome: UnitDraftOutcome): ActionResultSimple {
    this.addOutputParam(params, 'HoldoutRowsRead', outcome.HoldoutRowsRead);
    if (outcome.Kind === 'refused') {
      this.addOutputParam(params, 'Refusal', JSON.stringify(outcome.Refusal));
      return { Success: true, ResultCode: 'REFUSED', Message: `No unit drafted: ${JSON.stringify(outcome.Refusal)}`, Params: params.Params };
    }
    this.addOutputParam(params, 'UnitDraft', JSON.stringify(outcome.Draft));
    this.addOutputParam(params, 'DevelopmentRows', outcome.DevelopmentRows);
    this.addOutputParam(params, 'HoldoutRowsExcluded', outcome.HoldoutRowsExcluded);
    return this.ok(params, `Unit drafted on ${outcome.DevelopmentRows} development rows (${outcome.HoldoutRowsExcluded} holdout rows left unread).`);
  }
}
