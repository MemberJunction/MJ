/**
 * @module feature-assembly/as-of/as-of-assembler
 *
 * The one assembly function for training and scoring. Every value is read as of the row's decision day from a dated
 * source; every column is typed; refusals name what is wrong and there is no partial matrix. Values are read by key
 * through the same functions in both contexts, so a row assembled for training and for scoring at the same decision
 * date is identical.
 *
 * "As of the decision day" means everything recorded on or before that UTC day: a change or an effective date counts
 * when it falls before the start of the following day.
 *
 * Current values: a value read from the stored row (an `immutable-field` source, the key field a row joins through, or
 * the fields a windowed aggregate reads from its child rows) is used only when it is the value the row held on every
 * decision day. A field the metadata declares not updatable is read (on a tracked entity its history is read too, only
 * to learn when the record was created); an updatable field is read only when the entity
 * tracks Record Changes, its history covers the decision day (else `decision-date-before-change-history`, naming where
 * the history starts) and none of them updated it afterwards (else `select-changes-after-decision-date`); an updatable
 * field of an untracked entity refuses `decision-date-before-change-history`, since its past value cannot be known.
 * Both refusals count distinct unit rows. One rule covers a row whose decision day is on or after the assembly's own
 * UTC day (`AssembledAt`, the clock training and scoring are run with), for a field read directly, replayed, as a join
 * key or as a child row's field: on a tracked entity the history is consulted first, and only where it does not reach
 * that day (no history, or one that starts after it) is the stored value read, as covered — except that a history
 * whose rows in force end in a Delete reads as deleted even with a current row and no anchor, on every reader and for a
 * field declared not updatable; a history that does not reach a past decision day excludes the row under
 * exclude-and-count on both updatable readers (the replayed field and the stored read of an updatable field); a field
 * declared not updatable reads its stored value there, as it does through a continuity mismatch; on the stored-value
 * reader of an updatable field a change row after
 * the decision outranks the coverage judgement and refuses `select-changes-after-decision-date` under either policy
 * (the precedence of stored-read verdicts is deleted, created after, changed after the decision, continuity mismatch
 * and an ineligible external row, coverage, value: a later change refuses through a mismatch); a covering history replays
 * (or, read directly, refuses an update dated after the day, exactly as for a past day). On an untracked entity
 * nothing can be consulted, so the stored value is read for such a row. A record created after the decision day still
 * reads as missing. Rows with a past decision day keep the rule above. On any decision day, past or later, a record
 * whose history reaches the day but cannot be replayed (a continuity mismatch, a deletion, an ineligible external row)
 * makes the rows reading it uncovered, read directly or replayed alike; it never reads the stored value, except for a
 * field declared not updatable read directly, which reads its stored value through a continuity mismatch, an
 * ineligible external row and an unreached history by the not-updatable rule above (only a deletion, the creation
 * instant and an earlier incarnation are consulted for it: a record re-created after the decision day reads the
 * incarnation that stood then, from the Delete row that ended it). Child rows are judged for the whole batch, against the earliest decision day: a child row re-owned or re-dated
 * after a decision day can move between owners, so every child row read passes the rule for its owner key, date, value
 * and filter fields (void and end dates are compared with the decision day and need no check), and one the rule
 * excludes makes every unit row uncovered. On a child entity that tracks Record Changes, the child rows include every
 * child hard-deleted since (its history ends in a Delete, no current row is left) that an owner of the batch ever held:
 * for an owner row decided while it stood (its Delete at or after the row's as-of instant) it is read and judged on its
 * Delete row exactly as a present child is; for a row decided after its Delete it is absent, neither counted nor judged.
 * A child row, or the unit row a join key is read through, deleted and re-created after a decision day is read for
 * that day from the Delete row that ended the incarnation standing then (the child's owner key, date, value and filter
 * fields; the unit row's key field), as a field declared not updatable is, never from the re-created row.
 *
 * Coverage: every Record Changes history the assembly reads (replayed fields and the stable-value rule) is reported in
 * the result's `Coverage`, one entry per entity and field. A history is loaded once per assembly for one entity, field
 * list and key set, however many features read it (a windowed aggregate loads its child entity's history over every
 * child row it read, present and hard-deleted, judged or not, so each child record is counted once); two loads of one
 * field (other keys, another join, a child entity) merge: no history start wins, else the later start, and the
 * continuity counts add.
 *
 * Record creation: a record created after a row's decision day did not exist then, so its value reads as missing
 * (version `created-after-decision`), never the stored value and never as uncovered. When creation is known: on an
 * entity that tracks Record Changes, from the record's own Create row (a history that starts with a Snapshot says
 * nothing about creation, and the column below is consulted instead); on any entity that lists `__mj_CreatedAt`, from
 * that column, unless the history holds a change row before the column's instant other than its own opening Create
 * (an earlier incarnation: the column then dates a re-creation and is ignored); when both tell, the later of the two (a record is never read before either
 * says it existed); when neither tells, the unit's premise that its records exist on their decision days applies. The rule
 * is consulted on every current read: fields declared not updatable and the key a unit row joins through included,
 * and by the stable-value rule before it judges a history that starts after the decision day. A
 * unit row created after its decision day resolves its join key as null, so every value read through that key is
 * missing. A child row created after an owner row's decision day (late-entered) is dropped from that owner's window
 * before its aggregate is computed; the number of drops is recorded on the column's provenance (`lateEnteredDropped`).
 *
 * System timestamp columns: `__mj_CreatedAt` and `__mj_UpdatedAt` are requested only when the entity's metadata lists
 * them. An immutable field's provenance carries the record's creation instant when it is known (version
 * `created:<instant>`), else the record key only (version `immutable-after-create`, computed at the assembly time);
 * without `__mj_UpdatedAt`, a windowed aggregate's version hashes the IDs of the child rows it read.
 *
 * Categorical columns: when a column has more distinct levels than its encoding's `cardinalityCap`, the least frequent
 * levels beyond the cap (by count, ties by value) fold into one `__other` level, recorded on the column's provenance.
 * The kept levels are a fitted encoding step, like the sidecar's one-hot vocabulary: training returns them
 * (`CategoryLevels` on the result) and scoring passes them back (`CategoryLevels` on the input), so a value is folded
 * the same way in both contexts; a value not among the kept levels becomes `__other` and nothing is recounted. A
 * scoring assembly without training's levels for a categorical column fails, and so does a stored value equal to
 * `__other`, which the fold could not tell apart from folded levels.
 * One-hot is the only categorical method the sidecar fits; any other method fails loudly.
 */
import { createHash } from 'node:crypto';
import type {
  AssemblyRefusal, ChangeHistoryCoverage, ColumnEncoding, ColumnEncodingKind, ColumnProvenance, FeatureColumnSpec, FeatureValuePin, FeatureVersionPin,
  PredictionFeaturePin, PredictionUnitSpec, PreprocessingOp, ReadPolicy, UncoveredRowsCount, ValueProvenance, WindowedAggregateSource,
} from '@memberjunction/predictive-studio-core';
import { FeatureValuePins, UtcDay, MS_PER_DAY, type CellValue } from '@memberjunction/predictive-studio-core';
import type { MJFeatureValueEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, OrdinalCompare, UUIDsEqual } from '@memberjunction/global';
import type { ICountingDataAccess, SourceRow } from '../data-access';
import type { AssemblyEntityInfo, IAssemblyMetadata } from '../assembly-metadata';
import type { FeatureAssemblyResult } from '../feature-assembly-executor';
import { CompleteReader } from '../read-policy';
import { KeyedReader } from './read-by-keys';
import { RecordHistory, type EntityHistory, type IRecordHistoryReader } from './record-history';
import { AssemblyRefused } from './refusal';
import { WindowedAggregates, type ChildRow, type ChildRowIndex } from './windowed-aggregate';
import { SeriesFeatures, type SeriesHistory } from './series-features';

/** The provenance version of a value read as missing because its record was created after the row's decision day. */
export const CREATED_AFTER_DECISION = 'created-after-decision';

/** One unit row to assemble: its id, its entity key, the day it is decided on and (for period units) its period. */
export interface AssemblyRowRef { readonly RowID: string; readonly EntityKey: string; readonly DecisionDate: Date; readonly Period: Date | null }
/** One raw matrix value; preprocessing (imputation, one-hot) is fitted by the sidecar, never here. */
export type MatrixCell = string | number | null;
/** One matrix column: a feature can produce several (date parts). `Encoding` is `numeric` or `categorical`. */
export interface AssembledColumn { readonly Name: string; readonly Encoding: ColumnEncodingKind; readonly SourceColumn: string; readonly FeatureName: string }
/** One assembled row: its values in column order and the provenance of each feature's value. */
export interface AssembledRow { readonly RowID: string; readonly Values: readonly MatrixCell[]; readonly Provenance: readonly ValueProvenance[] }

export interface AsOfAssemblyInput {
  readonly Context: 'train' | 'score';
  readonly Unit: PredictionUnitSpec;
  readonly RowEntity: AssemblyEntityInfo;
  readonly Rows: readonly AssemblyRowRef[];
  readonly Features: readonly FeatureColumnSpec[];
  readonly SeriesHistory: SeriesHistory | null;
  readonly Read: ReadPolicy;
  readonly DataAccess: ICountingDataAccess;
  readonly History: IRecordHistoryReader;
  readonly Metadata: IAssemblyMetadata;
  readonly AssembledAt: Date;
  readonly ExplicitOps?: readonly PreprocessingOp[];
  /**
   * The kept levels of each categorical column, by column name, as training produced them (the result's
   * `CategoryLevels`). Scoring must pass training's levels so a value folds into `__other` exactly as it did in
   * training; a column listed here is folded to these levels without recounting. Absent (training), the levels are
   * computed from the assembled rows.
   */
  readonly CategoryLevels?: ReadonlyMap<string, readonly string[]>;
  /**
   * Training only: the ids of the rows, among the assembled ones, whose values the categorical fold counts its levels
   * over (the carve's development rows). The other rows (the locked holdout) are folded to those levels as scoring folds
   * a row, so a level seen only there becomes `__other` and never enters the kept levels. Absent, every assembled row
   * is counted.
   */
  readonly DevelopmentRowsOf?: (rows: readonly AssembledRow[]) => ReadonlySet<string>;
}

export type AsOfAssemblyResult =
  | {
      readonly Status: 'assembled';
      readonly Columns: readonly AssembledColumn[];
      readonly Rows: readonly AssembledRow[];
      readonly ExcludedRowIDs: ReadonlySet<string>;
      /** Each excluded row's uncovered fields (`Entity.Field`, in the order first met): why that row was left out. */
      readonly UncoveredFieldsByRow: ReadonlyMap<string, readonly string[]>;
      readonly UncoveredRowsExcluded: readonly UncoveredRowsCount[];
      readonly Coverage: readonly ChangeHistoryCoverage[];
      readonly Preprocessing: readonly PreprocessingOp[];
      readonly ColumnProvenance: readonly ColumnProvenance[];
      /** The kept levels of every categorical column, by column name: persist them with the model and pass them back at scoring. */
      readonly CategoryLevels: ReadonlyMap<string, readonly string[]>;
    }
  | { readonly Status: 'refused'; readonly Refusal: AssemblyRefusal };

/** An assembled matrix (the successful outcome of {@link AsOfFeatureAssembler.Assemble}). */
export type AsOfAssembledMatrix = Extract<AsOfAssemblyResult, { Status: 'assembled' }>;

interface RawValue { readonly Value: CellValue; readonly Provenance: ValueProvenance }
/**
 * A row a reader cannot give a value as of its decision date. `Feature` is set for a Feature Value column (the value
 * in effect is unknown there), which the `refuse` policy reports as `decision-date-before-feature-history`.
 */
interface Uncovered { readonly Uncovered: true; readonly Entity: string; readonly Field: string; readonly HistoryStart: string | null; readonly Feature?: string }
type FeatureReader = (row: AssemblyRowRef) => RawValue | Uncovered;
interface ColumnReader { readonly Spec: FeatureColumnSpec; readonly Read: FeatureReader }
type KeyOf = (row: AssemblyRowRef) => string | null;
/**
 * How rows resolve a join key, and which rows have none: created after their decision day (the key is unknown, the
 * values read through it missing), or uncovered for the key field (the rows are uncovered).
 */
interface JoinKeys { readonly KeyOf: KeyOf; readonly CreatedAfter: (row: AssemblyRowRef) => boolean; readonly UncoveredFor: (row: AssemblyRowRef) => Uncovered | null }
type FieldSource = Extract<FeatureColumnSpec['source'], { kind: 'immutable-field' | 'record-changes' }>;
type FeatureValueSource = Extract<FeatureColumnSpec['source'], { kind: 'feature-value' }>;
type SeriesSource = Extract<FeatureColumnSpec['source'], { kind: 'series' }>;
type DateParts = Extract<ColumnEncoding, { kind: 'date-parts' }>['parts'];
interface UncoveredTally { readonly Entity: string; readonly Field: string; readonly HistoryStart: string | null; readonly Feature?: string; Rows: number }
interface AssembledRows { readonly Rows: AssembledRow[]; readonly Excluded: Set<string>; readonly UncoveredFields: Map<string, string[]>; readonly Uncovered: UncoveredTally[] }
/** One stored record the stable-value rule judges, with the unit rows whose values its stored fields stand for. */
interface StableRead { readonly Key: string; readonly Rows: readonly AssemblyRowRef[] }
/** A windowed aggregate's child rows as read (see `childIndex`); `DeletedAt` holds each hard-deleted child's Delete instant. */
interface ChildRowsRead {
  readonly Child: AssemblyEntityInfo; readonly Index: ChildRowIndex; readonly Keys: readonly string[];
  readonly CreatedAt: ReadonlyMap<string, CellValue>; readonly DeletedAt: ReadonlyMap<string, Date>;
}
/** An owner's child rows as they stood at an as-of instant (see `childRowsAt`), by owner key and instant. */
type OwnerRowsAt = (owner: string, asOf: Date) => readonly ChildRow[];
/**
 * The children re-created after one instant: the lower-cased keys whose incarnation then ended with a later Delete,
 * and that incarnation's rows as the Delete rows recorded them, indexed by owner.
 */
interface EarlierIncarnations { readonly Ended: ReadonlySet<string>; readonly Rows: ChildRowIndex }
/** The rule's verdict on a stored record; `changed` and `uncovered` refuse the assembly and are never returned. */
type StableOutcome = 'stable' | 'created-after' | 'changed' | 'uncovered' | 'excluded';
/**
 * The verdicts of a stable-value check, aligned with its reads, the history it read (null when none was) and where it
 * starts. `ExcludedInstants` holds every decision instant (epoch ms) at which at least one read is `excluded`.
 */
interface StableValues {
  readonly Outcomes: readonly StableOutcome[];
  readonly ExcludedInstants: ReadonlySet<number>;
  readonly History: EntityHistory | null;
  readonly HistoryStart: string | null;
}
/** How severe a verdict is: a read's verdict is its most severe one over its rows' decision instants. */
const STABLE_OUTCOME_SEVERITY: Readonly<Record<StableOutcome, number>> = { 'created-after': 0, stable: 1, excluded: 2, uncovered: 3, changed: 4 };
type CategoryFold = NonNullable<ColumnProvenance['categoryFold']>;
/** Coverage per entity and field (`entity|field`): one entry for every history the assembly read. */
type CoverageByField = Map<string, ChangeHistoryCoverage>;
/**
 * The state of one assembly: the coverage read so far, the histories loaded (one per entity, field list and key set)
 * and, per windowed-aggregate column, the late-entered child rows dropped from owner windows.
 */
interface AssemblyState { readonly Coverage: CoverageByField; readonly Histories: Map<string, EntityHistory>; readonly LateEntered: Map<string, number> }
/**
 * What a replayed field reads: the history of every row's record, and the stored rows of the rows decided on or after
 * the assembly's day, read only where the history does not reach the day (no history, or one that starts after it); a
 * history that reaches it but cannot be replayed leaves the row uncovered.
 */
interface ReplaySources {
  readonly History: EntityHistory;
  readonly Stored: ReadonlyMap<string, SourceRow>;
  /** `__mj_CreatedAt` by lower-cased key, only for records whose history has no Create row (the one creation rule's second source). */
  readonly CreatedAt: ReadonlyMap<string, CellValue>;
}

/** The level the least frequent categories beyond a column's cardinality cap fold into. */
export const OTHER_CATEGORY_LEVEL = '__other';

/** The Feature Value columns a pinned read selects. */
const FEATURE_VALUE_FIELDS = ['ID', 'RecordID', 'Source', 'EffectiveAsOf', 'EffectiveTo', 'ComputedAt', 'InTraining', 'ValueNumeric', 'ValueText', 'ValueBoolean', 'ValueDate'];
/** The Feature Value sources the reader selects on (`MJ: Feature Values.Source`). */
const PIPELINE_SOURCE: MJFeatureValueEntity['Source'] = 'Pipeline';
const HUMAN_SOURCE: MJFeatureValueEntity['Source'] = 'Human';
const MODEL_SOURCE: MJFeatureValueEntity['Source'] = 'Model';
/** The role whose values feed models; a `Challenger` row is a shadow value and is never read (`MJ: Feature Values.Role`). */
const CHAMPION_ROLE: MJFeatureValueEntity['Role'] = 'Champion';
/** The entity a Feature Value column's uncovered rows are counted against. */
const FEATURE_VALUES_ENTITY = 'MJ: Feature Values';

/** The rows a Feature Value column reads, by record, and the earliest decision day a value of it may be read for. */
interface FeatureValueRows { readonly ByRecord: Map<string, SourceRow[]>; readonly EarliestDay: Date | null }

export class AsOfFeatureAssembler {
  /** Impute (with a missing indicator) every column, one-hot every categorical, then the pipeline's explicit ops. */
  public static BuildPreprocessingOps(columns: readonly AssembledColumn[], features: readonly FeatureColumnSpec[], explicit: readonly PreprocessingOp[] = []): PreprocessingOp[] {
    const ops: PreprocessingOp[] = [];
    const byFeature = new Map(features.map((f) => [f.name, f]));
    for (const c of columns) {
      const f = byFeature.get(c.FeatureName);
      if (!f) continue;
      const fill = f.missing.impute === 'constant' && f.missing.constant !== null ? { fillValue: f.missing.constant } : {};
      ops.push({ op: 'impute', col: c.Name, strategy: f.missing.impute, ...fill, indicator: f.missing.indicator });
      if (c.Encoding === 'categorical') ops.push({ op: 'onehot', col: c.Name });
    }
    return [...ops, ...explicit];
  }

  /**
   * Adapter for the training step and the sidecar request: matrix + schema + preprocessing. With `labels` the label is
   * appended as `labelColumn` (training); with null no label column is added (scoring).
   */
  public static ToFeatureAssemblyResult(assembled: AsOfAssembledMatrix, labels: ReadonlyMap<string, string | number> | null, labelColumn: string): FeatureAssemblyResult {
    const names = assembled.Columns.map((c) => c.Name);
    return {
      matrix: {
        columns: labels === null ? names : [...names, labelColumn],
        // `??`: a label of 0 is a real label (count tasks); only a missing one becomes null.
        rows: assembled.Rows.map((r) => (labels === null ? [...r.Values] : [...r.Values, labels.get(r.RowID) ?? null])),
      },
      featureSchema: assembled.Columns.map((c) => ({ Name: c.Name, Kind: c.Encoding === 'categorical' ? 'categorical' : 'numeric' })),
      preprocessing: [...assembled.Preprocessing],
    };
  }

  /** Assembles the dated matrix, or the first refusal met (caught with `instanceof`, never by message). */
  public async Assemble(input: AsOfAssemblyInput): Promise<AsOfAssemblyResult> {
    try {
      return await this.assemble(input);
    } catch (e) {
      if (e instanceof AssemblyRefused) return { Status: 'refused', Refusal: e.Refusal };
      throw e;
    }
  }

  private async assemble(input: AsOfAssemblyInput): Promise<AsOfAssemblyResult> {
    const state: AssemblyState = { Coverage: new Map(), Histories: new Map(), LateEntered: new Map() };
    const readers = await this.buildReaders(input, state);
    const columns = readers.flatMap((r) => AsOfFeatureAssembler.ColumnsFor(r.Spec));
    const assembled = this.assembleRows(input, readers);
    const first = assembled.Uncovered[0];
    if (input.Unit.history.onUncoveredRow === 'refuse' && first) {
      if (first.Feature !== undefined) throw new AssemblyRefused({ kind: 'decision-date-before-feature-history', featureName: first.Feature, rowsAffected: first.Rows });
      throw new AssemblyRefused({ kind: 'decision-date-before-change-history', entity: first.Entity, field: first.Field, historyStart: first.HistoryStart, rowsAffected: first.Rows });
    }
    const counted = input.DevelopmentRowsOf ? input.DevelopmentRowsOf(assembled.Rows) : null;
    const folded = AsOfFeatureAssembler.foldCategoricals(columns, input.Features, assembled.Rows, counted, input.CategoryLevels, input.Context);
    return {
      Status: 'assembled',
      Columns: columns,
      Rows: folded.Rows,
      ExcludedRowIDs: assembled.Excluded,
      UncoveredFieldsByRow: assembled.UncoveredFields,
      UncoveredRowsExcluded: assembled.Uncovered.map((u) => ({ entity: u.Entity, field: u.Field, rows: u.Rows })),
      Coverage: [...state.Coverage.values()],
      Preprocessing: AsOfFeatureAssembler.BuildPreprocessingOps(columns, input.Features, input.ExplicitOps || []),
      ColumnProvenance: readers.map((r) => AsOfFeatureAssembler.columnProvenance(r.Spec, input, state, folded.Folds.get(r.Spec.name))),
      CategoryLevels: folded.Levels,
    };
  }

  private static columnProvenance(spec: FeatureColumnSpec, input: AsOfAssemblyInput, state: AssemblyState, fold: CategoryFold | undefined): ColumnProvenance {
    const base: ColumnProvenance = { column: spec.name, source: spec.source.kind, sourceRef: AsOfFeatureAssembler.describeSource(spec), sourceVersion: AsOfFeatureAssembler.columnVersion(spec, input, state) };
    const dropped = state.LateEntered.get(spec.name);
    const withDrops: ColumnProvenance = dropped === undefined ? base : { ...base, lateEnteredDropped: dropped };
    return fold && fold.folded.length > 0 ? { ...withDrops, categoryFold: fold } : withDrops;
  }

  /**
   * Caps every categorical column's levels. With training's kept levels for a column (`given`), every other value becomes
   * `__other`. Otherwise the levels are counted over the `counted` rows (every row when null) and the most frequent
   * `cap` of them are kept (count descending, then value ascending, so the fold is deterministic); every value of any
   * row outside the kept levels becomes `__other` and is listed as folded. Returns the kept levels of every categorical
   * column and the fold of each column that folded anything.
   */
  private static foldCategoricals(
    columns: readonly AssembledColumn[], features: readonly FeatureColumnSpec[], rows: readonly AssembledRow[], counted: ReadonlySet<string> | null,
    given: ReadonlyMap<string, readonly string[]> | undefined, context: AsOfAssemblyInput['Context'],
  ): { readonly Rows: AssembledRow[]; readonly Folds: Map<string, CategoryFold>; readonly Levels: Map<string, readonly string[]> } {
    const byFeature = new Map(features.map((f) => [f.name, f]));
    const folds = new Map<string, CategoryFold>();
    const levels = new Map<string, readonly string[]>();
    const kept = new Map<number, ReadonlySet<string>>();
    columns.forEach((c, i) => {
      const encoding = byFeature.get(c.FeatureName)?.encoding;
      if (c.Encoding !== 'categorical' || !encoding || encoding.kind !== 'categorical') return;
      const values = rows.map((r) => r.Values[i]);
      AsOfFeatureAssembler.assertFoldable(c.Name, values, given, context);
      // The kept levels: training's, else those of the counted rows; every row is then folded to them, as scoring folds.
      const countedValues = counted === null ? null : rows.filter((r) => counted.has(r.RowID)).map((r) => r.Values[i]);
      const keptLevels = given?.get(c.Name) || (countedValues === null ? undefined : AsOfFeatureAssembler.levelFold(countedValues, encoding.cardinalityCap, undefined).kept);
      const fold = AsOfFeatureAssembler.levelFold(values, encoding.cardinalityCap, keptLevels);
      levels.set(c.Name, fold.kept);
      folds.set(c.Name, fold);
      if (fold.folded.length > 0) kept.set(i, new Set(fold.kept));
    });
    if (kept.size === 0) return { Rows: [...rows], Folds: folds, Levels: levels };
    const foldedRows = rows.map((r) => ({ ...r, Values: r.Values.map((v, i) => AsOfFeatureAssembler.foldedValue(v, kept.get(i))) }));
    return { Rows: foldedRows, Folds: folds, Levels: levels };
  }

  /** A string outside its column's kept levels becomes the other level; a column with no fold (no kept set) keeps its values. */
  private static foldedValue<V>(v: V, keptLevels: ReadonlySet<string> | undefined): V | typeof OTHER_CATEGORY_LEVEL {
    return typeof v === 'string' && keptLevels !== undefined && !keptLevels.has(v) ? OTHER_CATEGORY_LEVEL : v;
  }

  /** A column the fold cannot treat honestly fails: scoring without training's levels, or a stored `__other` value. */
  private static assertFoldable(column: string, values: readonly MatrixCell[], given: ReadonlyMap<string, readonly string[]> | undefined, context: AsOfAssemblyInput['Context']): void {
    if (context === 'score' && !given?.has(column)) {
      throw new Error(`Column ${column}: a scoring assembly needs the categorical levels training kept for it, and none were given`);
    }
    if (values.some((v) => v === OTHER_CATEGORY_LEVEL)) {
      throw new Error(`Column ${column}: a stored value equals the fold level "${OTHER_CATEGORY_LEVEL}", which would merge it with folded levels`);
    }
  }

  /**
   * The kept and folded levels of one column's values. With `trained` levels the kept levels are exactly those and the
   * folded ones are the other values seen; without, the most frequent `cap` levels are kept.
   */
  private static levelFold(values: readonly MatrixCell[], cap: number, trained: readonly string[] | undefined): CategoryFold {
    const counts = new Map<string, number>();
    for (const v of values) if (typeof v === 'string') counts.set(v, (counts.get(v) || 0) + 1);
    const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1] || OrdinalCompare(a[0], b[0])).map(([level]) => level);
    if (trained) {
      const keep = new Set(trained);
      return { kept: [...trained], folded: ordered.filter((level) => !keep.has(level)) };
    }
    return { kept: ordered.slice(0, cap), folded: ordered.slice(cap) };
  }

  /** One dated reader per non-identifier column; record-changes readers append their coverage. */
  private async buildReaders(input: AsOfAssemblyInput, state: AssemblyState): Promise<ColumnReader[]> {
    const readers: ColumnReader[] = [];
    for (const spec of input.Features) {
      if (!AsOfFeatureAssembler.isAssembled(spec)) continue;
      AsOfFeatureAssembler.assertEncodable(spec);
      readers.push({ Spec: spec, Read: await this.readerFor(spec, input, state) });
    }
    return readers;
  }

  /** One-hot is the only categorical method the sidecar fits; any other is a pipeline the assembly cannot honour. */
  private static assertEncodable(spec: FeatureColumnSpec): void {
    if (spec.encoding.kind === 'categorical' && spec.encoding.method !== 'onehot') {
      throw new Error(`Column ${spec.name}: the categorical method "${spec.encoding.method}" is not supported; only one-hot is fitted`);
    }
  }

  /**
   * Reads every row through every reader. A row with an uncovered value is excluded; every reader still runs, so the row
   * is counted once against each entity/field it is uncovered for (in the order first met), and the `refuse` policy can
   * name the first one with its row count. An excluded row's other values are not encoded.
   */
  private assembleRows(input: AsOfAssemblyInput, readers: readonly ColumnReader[]): AssembledRows {
    const out: AssembledRows = { Rows: [], Excluded: new Set<string>(), UncoveredFields: new Map<string, string[]>(), Uncovered: [] };
    const tallies = new Map<string, UncoveredTally>();
    for (const row of input.Rows) {
      const values: MatrixCell[] = [];
      const provenance: ValueProvenance[] = [];
      const uncovered: Uncovered[] = [];
      for (const r of readers) {
        const raw = r.Read(row);
        if ('Uncovered' in raw) {
          if (!uncovered.some((u) => u.Entity === raw.Entity && u.Field === raw.Field)) uncovered.push(raw);
          continue;
        }
        if (uncovered.length > 0) continue;
        values.push(...this.encode(r.Spec, raw.Value, row.DecisionDate));
        provenance.push(raw.Provenance);
      }
      if (uncovered.length === 0) {
        out.Rows.push({ RowID: row.RowID, Values: values, Provenance: provenance });
        continue;
      }
      out.Excluded.add(row.RowID);
      out.UncoveredFields.set(row.RowID, uncovered.map((u) => `${u.Entity}.${u.Field}`));
      for (const u of uncovered) AsOfFeatureAssembler.tally(tallies, out.Uncovered, u);
    }
    return out;
  }

  /** Counts one uncovered row against its entity/field. */
  private static tally(tallies: Map<string, UncoveredTally>, ordered: UncoveredTally[], u: Uncovered): void {
    const k = `${u.Entity}|${u.Field}`;
    const existing = tallies.get(k);
    if (existing) { existing.Rows++; return; }
    const created: UncoveredTally = { Entity: u.Entity, Field: u.Field, HistoryStart: u.HistoryStart, ...(u.Feature !== undefined ? { Feature: u.Feature } : {}), Rows: 1 };
    tallies.set(k, created);
    ordered.push(created);
  }

  /**
   * The names of the matrix columns the assembly writes for these feature columns, in order: one per column, one per
   * date part of a date column (`<name>__<part>`), none for an identifier. The assembler names its columns with
   * {@link ColumnsFor}, so a caller that needs the names before assembling (training checks a protocol's slice fields
   * against them) gets exactly the assembled names.
   */
  public static ColumnNamesOf(features: readonly FeatureColumnSpec[]): string[] {
    return features.filter((spec) => AsOfFeatureAssembler.isAssembled(spec)).flatMap((spec) => AsOfFeatureAssembler.ColumnsFor(spec).map((c) => c.Name));
  }

  /** An identifier column is excluded from the matrix; every other feature column is assembled. */
  private static isAssembled(spec: FeatureColumnSpec): boolean {
    return spec.encoding.kind !== 'identifier';
  }

  /** The matrix columns one feature column is written as (its date parts for a date column). */
  public static ColumnsFor(spec: FeatureColumnSpec): AssembledColumn[] {
    const source = AsOfFeatureAssembler.describeSource(spec);
    if (spec.encoding.kind === 'date-parts') {
      return spec.encoding.parts.map((p) => ({ Name: `${spec.name}__${p.replace(/-/g, '_')}`, Encoding: 'numeric', SourceColumn: source, FeatureName: spec.name }));
    }
    return [{ Name: spec.name, Encoding: spec.encoding.kind === 'boolean' ? 'numeric' : spec.encoding.kind, SourceColumn: source, FeatureName: spec.name }];
  }

  /** Typed encoding: no variant writes 0 for a value it cannot read; non-numeric text in a numeric column refuses. */
  private encode(spec: FeatureColumnSpec, value: CellValue, decision: Date): MatrixCell[] {
    const missing = value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
    switch (spec.encoding.kind) {
      case 'numeric': return [missing ? null : AsOfFeatureAssembler.numberOf(spec, value)];
      case 'boolean': return [missing ? null : AsOfFeatureAssembler.booleanOf(spec, value)];
      case 'categorical': return [missing ? null : value instanceof Date ? UtcDay.UtcDayIso(value) : String(value).trim()];
      case 'date-parts': return this.encodeDateParts(spec, spec.encoding.parts, missing ? null : value, decision);
      case 'identifier': return [];
    }
  }

  /** A present value as a finite number; a boolean reads as 1/0, a date or text that is not a number refuses. */
  private static numberOf(spec: FeatureColumnSpec, value: CellValue): number {
    const n = typeof value === 'number' ? value
      : typeof value === 'boolean' ? (value ? 1 : 0)
      : value instanceof Date ? Number.NaN
      : Number(String(value).trim());
    if (!Number.isFinite(n)) {
      throw new AssemblyRefused({ kind: 'non-numeric-in-numeric-column', column: spec.name, sampleValue: value instanceof Date ? value.toISOString() : String(value) });
    }
    return n;
  }

  /** A present value as 1/0; anything that is not a recognisable boolean refuses. */
  private static booleanOf(spec: FeatureColumnSpec, value: CellValue): number {
    if (value === true || value === 1 || value === '1' || value === 'true') return 1;
    if (value === false || value === 0 || value === '0' || value === 'false') return 0;
    throw new AssemblyRefused({ kind: 'non-numeric-in-numeric-column', column: spec.name, sampleValue: String(value) });
  }

  /** Date parts of a dated value; a value that is not a date refuses (never 0). */
  private encodeDateParts(spec: FeatureColumnSpec, parts: DateParts, value: CellValue, decision: Date): MatrixCell[] {
    const day = value === null ? null : UtcDay.ToUtcDay(value);
    if (value !== null && day === null) throw new AssemblyRefused({ kind: 'non-numeric-in-numeric-column', column: spec.name, sampleValue: String(value) });
    const decisionDay = AsOfFeatureAssembler.decisionDay(decision);
    return parts.map((p) => {
      if (day === null) return null;
      switch (p) {
        case 'days-since-decision': return Math.round((decisionDay.getTime() - day.getTime()) / MS_PER_DAY);
        case 'year': return day.getUTCFullYear();
        case 'month': return day.getUTCMonth() + 1;
        case 'dow': return day.getUTCDay();
      }
    });
  }

  private async readerFor(spec: FeatureColumnSpec, input: AsOfAssemblyInput, state: AssemblyState): Promise<FeatureReader> {
    const source = spec.source;
    switch (source.kind) {
      case 'immutable-field':
      case 'record-changes': return this.fieldReader(spec, source, input, state);
      case 'windowed-aggregate': return this.aggregateReader(spec, source, input, state);
      case 'series': return this.seriesReader(spec, source, input);
      case 'feature-value': return this.featureValueReader(spec, source, input);
    }
  }

  /**
   * A field read as of the decision day: replayed from Record Changes (updatable fields), or read from the stored row
   * when the stable-value rule says the stored value is the value on every decision day.
   */
  private async fieldReader(spec: FeatureColumnSpec, source: FieldSource, input: AsOfAssemblyInput, state: AssemblyState): Promise<FeatureReader> {
    const entity = source.entity === input.RowEntity.Name ? input.RowEntity : input.Metadata.Entity(source.entity);
    if (!entity) throw new AssemblyRefused({ kind: 'unresolved-column', entity: source.entity, field: source.field });
    const join = await this.keyResolver(source.keyField, input, (row) => row.RowID, state);
    const keyOf = join.KeyOf;
    if (source.kind === 'immutable-field') return AsOfFeatureAssembler.throughJoin(spec, join, await this.currentValueReader(spec, source, entity, keyOf, input, state), input);
    if (entity.Fields.some((f) => f.Name === source.field && f.IsVirtual)) return AsOfFeatureAssembler.throughJoin(spec, join, await AsOfFeatureAssembler.virtualFieldReader(spec, source, entity, keyOf, input), input);
    const today = input.Rows.filter((r) => AsOfFeatureAssembler.onAssemblyDayOrLater(r, input));
    const keysOf = (rs: readonly AssemblyRowRef[]): string[] => rs.map((r) => keyOf(r)).filter((k): k is string => k !== null);
    const history = await AsOfFeatureAssembler.loadHistory(entity, keysOf(input.Rows), [source.field], input, state);
    const stored = today.length > 0 ? await AsOfFeatureAssembler.presentOrDeleted(entity, keysOf(today), [source.field], input, async () => history) : new Map<string, SourceRow>();
    const createdAt = await AsOfFeatureAssembler.storedCreatedAts(entity, history, keysOf(input.Rows), input);
    return AsOfFeatureAssembler.throughJoin(spec, join, this.replayReader(spec, source, entity, keyOf, { History: history, Stored: stored, CreatedAt: createdAt }, input), input);
  }

  /**
   * `__mj_CreatedAt` of the records whose history gives no creation instant (it starts with a Snapshot, or is empty),
   * read by key in one read; empty, with no read, when the entity does not list the column or every history starts
   * with a Create row. A hard-deleted record's is the one its Delete row recorded (null when it recorded none). The keys
   * go to the read as given (the keyed read matches case-insensitively and keys its rows lower-cased); a lower-cased key
   * would miss a mixed-case key on a case-sensitive collation.
   */
  private static async storedCreatedAts(entity: AssemblyEntityInfo, history: EntityHistory, keys: readonly string[], input: AsOfAssemblyInput): Promise<ReadonlyMap<string, CellValue>> {
    const none = new Map<string, CellValue>();
    if (!AsOfFeatureAssembler.hasField(entity, '__mj_CreatedAt')) return none;
    const unknown = AsOfFeatureAssembler.uniqueKeys(keys).filter((k) => history.CreatedAt(k) === null);
    if (unknown.length === 0) return none;
    const rows = await AsOfFeatureAssembler.presentOrDeleted(entity, unknown, ['__mj_CreatedAt'], input, async () => history);
    return new Map(AsOfFeatureAssembler.uniqueKeys(unknown).map((k) => [k.toLowerCase(), AsOfFeatureAssembler.storedFieldOf(rows, history, k, '__mj_CreatedAt', input)] as const));
  }

  /**
   * A virtual field: the entity's view joins it from a related record, so its stored value is that record's value
   * today and no history replays it. It is read by the module's one rule for rows decided on the assembly's day or
   * later (the stored value is the value on that day); a row decided earlier refuses the whole read (`virtual-field`),
   * since nothing can say what the joined value was then.
   */
  private static async virtualFieldReader(spec: FeatureColumnSpec, source: FieldSource, entity: AssemblyEntityInfo, keyOf: KeyOf, input: AsOfAssemblyInput): Promise<FeatureReader> {
    if (input.Rows.some((r) => !AsOfFeatureAssembler.onAssemblyDayOrLater(r, input))) throw new AssemblyRefused({ kind: 'virtual-field', entity: entity.Name, field: source.field });
    const keys = input.Rows.map((r) => keyOf(r)).filter((k): k is string => k !== null);
    // The history is read only to explain a key with no stored row (a hard-deleted record). Nothing replays a virtual
    // field, so the read records no coverage entry: one would report a continuity check of a field no history serves.
    let history: EntityHistory | null = null;
    const historyOf = async (): Promise<EntityHistory | null> => {
      history = entity.TrackRecordChanges ? await input.History.Load(entity, AsOfFeatureAssembler.uniqueKeys(keys), [source.field], input.Unit.history, input.AssembledAt) : null;
      return history;
    };
    const stored = keys.length > 0 ? await AsOfFeatureAssembler.presentOrDeleted(entity, keys, [source.field], input, historyOf) : new Map<string, SourceRow>();
    return (row) => {
      const key = keyOf(row);
      return key === null ? AsOfFeatureAssembler.missingValue(spec, 'none', 'none', input) : AsOfFeatureAssembler.storedOnDecisionDay(spec, source, entity, key, row, stored, history, input);
    };
  }

  /**
   * The stored rows of `keys` with `fields`, by lower-cased key. A key with no row is explained only when the entity's
   * history says the record was hard-deleted (`EntityHistory.DeletedRecordAt` is not null), and its stored values are
   * then read through that history; any other key with no row is a short read. `historyOf` is asked only when a key
   * has no row, and gives null for an entity without change history, which explains no missing key.
   *
   * @throws AssemblyRefused `truncated-read` when a key with no row is not a hard-deleted record
   */
  private static async presentOrDeleted(
    entity: AssemblyEntityInfo, keys: readonly string[], fields: readonly string[], input: AsOfAssemblyInput, historyOf: () => Promise<EntityHistory | null>,
  ): Promise<ReadonlyMap<string, SourceRow>> {
    const read = await KeyedReader.ReadPresentByKeys(input.DataAccess, entity.Name, entity.PrimaryKey, keys, fields);
    if (read.MissingKeys.length === 0) return read.Rows;
    const history = await historyOf();
    if (read.MissingKeys.some((k) => history === null || history.DeletedRecordAt(k, input.AssembledAt) === null)) {
      throw new AssemblyRefused({ kind: 'truncated-read', entity: entity.Name, rowsExpected: read.Rows.size + read.MissingKeys.length, rowsRead: read.Rows.size });
    }
    return read.Rows;
  }

  /**
   * A field of `key` as stored: from its current row, else from the record a hard-deleted record's Delete row recorded
   * (the instant does not change the recorded row), else null.
   */
  private static storedFieldOf(rows: ReadonlyMap<string, SourceRow>, history: EntityHistory | null, key: string, field: string, input: AsOfAssemblyInput): CellValue {
    const rec = rows.get(key.toLowerCase());
    if (rec !== undefined) return rec[field] ?? null;
    return history?.DeletedRecordAt(key, input.AssembledAt)?.Row.get(field) ?? null;
  }

  /**
   * The entity's history for `keys` and `fields`, loaded once per assembly for one entity, field list and key set (keys
   * case-folded and deduplicated), so every feature that reads the same records shares one load, and that load's
   * coverage is recorded once.
   */
  private static async loadHistory(entity: AssemblyEntityInfo, keys: readonly string[], fields: readonly string[], input: AsOfAssemblyInput, state: AssemblyState): Promise<EntityHistory> {
    const unique = AsOfFeatureAssembler.uniqueKeys(keys);
    const cacheKey = JSON.stringify([entity.Name, [...fields].sort(OrdinalCompare), unique.map((k) => k.toLowerCase()).sort(OrdinalCompare)]);
    const cached = state.Histories.get(cacheKey);
    if (cached) return cached;
    const history = await input.History.Load(entity, unique, fields, input.Unit.history, input.AssembledAt);
    state.Histories.set(cacheKey, history);
    for (const field of fields) AsOfFeatureAssembler.recordCoverage(state.Coverage, entity, field, history);
    return history;
  }

  /**
   * Records one history load for one entity and field. A second load of the same field (another key set, through
   * another join or as a child entity's field) merges into the first: no history start wins over any start, else the
   * later start, and the continuity counts add.
   */
  private static recordCoverage(coverage: CoverageByField, entity: AssemblyEntityInfo, field: string, history: EntityHistory): void {
    const k = `${entity.Name}|${field}`;
    const read: ChangeHistoryCoverage = { ...history.Coverage, field };
    const prior = coverage.get(k);
    coverage.set(k, prior ? AsOfFeatureAssembler.mergeCoverage(prior, read) : read);
  }

  private static mergeCoverage(a: ChangeHistoryCoverage, b: ChangeHistoryCoverage): ChangeHistoryCoverage {
    // History starts are ISO instants, so the ordinal order is the time order.
    const historyStart = a.historyStart === null || b.historyStart === null ? null : OrdinalCompare(a.historyStart, b.historyStart) >= 0 ? a.historyStart : b.historyStart;
    return {
      ...a,
      historyStart,
      continuity: { checkedAt: a.continuity.checkedAt, recordsReplayed: a.continuity.recordsReplayed + b.continuity.recordsReplayed, recordsMismatched: a.continuity.recordsMismatched + b.continuity.recordsMismatched },
    };
  }

  /**
   * The value Record Changes say the field held as of the decision day. A row with no join key has no record to replay,
   * so its value is missing; so is a record created after the decision day. A row the history cannot replay is uncovered,
   * with one exception, the module's one rule: a row decided on the assembly's day or later whose history does not reach
   * that day (no history, or one that starts after it) reads the stored value as covered. A history that reaches the day
   * but cannot be replayed (an ineligible external change, a continuity mismatch, a deletion) stays uncovered.
   */
  private replayReader(spec: FeatureColumnSpec, source: FieldSource, entity: AssemblyEntityInfo, keyOf: KeyOf, reads: ReplaySources, input: AsOfAssemblyInput): FeatureReader {
    return (row) => {
      const key = keyOf(row);
      if (key === null) return AsOfFeatureAssembler.missingValue(spec, 'none', 'none', input);
      const history = reads.History;
      const asOf = AsOfFeatureAssembler.asOfInstant(row.DecisionDate);
      const hv = history.ValueAt(key, source.field, asOf);
      if (hv.Status === 'uncovered') {
        // A Delete in force reads as deleted before any other verdict: a record re-created later was not created after the decision.
        if (hv.Reason === 'deleted') return { Uncovered: true, Entity: entity.Name, Field: source.field, HistoryStart: history.Coverage.historyStart };
        const unreached = hv.Reason === 'no-history' || hv.Reason === 'before-history-start';
        if (unreached && AsOfFeatureAssembler.onAssemblyDayOrLater(row, input)) return AsOfFeatureAssembler.storedOnDecisionDay(spec, source, entity, key, row, reads.Stored, history, input);
        if (AsOfFeatureAssembler.createdAfter(history, key, asOf, reads.CreatedAt.get(key.toLowerCase()) ?? null)) return AsOfFeatureAssembler.missingValue(spec, AsOfFeatureAssembler.fieldRef(entity, key, source.field), CREATED_AFTER_DECISION, input);
        return { Uncovered: true, Entity: entity.Name, Field: source.field, HistoryStart: history.Coverage.historyStart };
      }
      return {
        Value: hv.Value,
        Provenance: { column: spec.name, source: 'record-changes', sourceRef: AsOfFeatureAssembler.fieldRef(entity, key, source.field), sourceVersion: hv.ChangeID, computedAt: hv.ChangedAt.toISOString() },
      };
    };
  }

  /**
   * The stored value of a field for a row decided on the assembly's day or later. A key with no stored row is a
   * hard-deleted record (the stored read refused any other, see {@link presentOrDeleted}): it reads the value its
   * Delete row recorded when the Delete is not before the row's as-of instant, and is uncovered (`deleted`) when it is.
   *
   * @throws Error when a key has neither a stored row nor a hard-deleted history: the stored read was built from other keys
   */
  private static storedOnDecisionDay(
    spec: FeatureColumnSpec, source: FieldSource, entity: AssemblyEntityInfo, key: string, row: AssemblyRowRef, stored: ReadonlyMap<string, SourceRow>,
    history: EntityHistory | null, input: AsOfAssemblyInput,
  ): RawValue | Uncovered {
    const rec = stored.get(key.toLowerCase());
    const sourceRef = AsOfFeatureAssembler.fieldRef(entity, key, source.field);
    if (rec !== undefined) return { Value: rec[source.field], Provenance: { column: spec.name, source: 'record-changes', sourceRef, sourceVersion: 'stored-on-decision-day', computedAt: input.AssembledAt.toISOString() } };
    const deleted = history === null ? null : history.DeletedRecordAt(key, AsOfFeatureAssembler.asOfInstant(row.DecisionDate));
    if (history === null || deleted === null) throw new Error(`AsOfFeatureAssembler: ${sourceRef} has no stored row and no hard-deleted history; the stored read was built from other keys`);
    if (deleted.Status === 'deleted') return { Uncovered: true, Entity: entity.Name, Field: source.field, HistoryStart: history.Coverage.historyStart };
    return { Value: deleted.Row.get(source.field) ?? null, Provenance: { column: spec.name, source: 'record-changes', sourceRef, sourceVersion: deleted.ChangeID, computedAt: deleted.ChangedAt.toISOString() } };
  }

  /**
   * The stored value of a field the stable-value rule admits. A record created after a row's decision day (by the one
   * creation rule, `creationInstant`) reads as missing, never as its stored value; a record the rule excludes makes its
   * row uncovered. The provenance carries the creation instant when it is known. A hard-deleted record (no stored row)
   * is read from its Delete row: the value that row recorded when the Delete is not before the row's as-of instant
   * (provenance naming the Delete row), uncovered (`deleted`) when it is. A field declared not updatable of a record
   * re-created after a row's as-of instant reads the incarnation that stood then: the Delete row that ended it
   * ({@link EntityHistory.EarlierIncarnationEnd}), provenance naming that row.
   */
  private async currentValueReader(spec: FeatureColumnSpec, source: FieldSource, entity: AssemblyEntityInfo, keyOf: KeyOf, input: AsOfAssemblyInput, state: AssemblyState): Promise<FeatureReader> {
    const reads = AsOfFeatureAssembler.rowReads(input.Rows, keyOf);
    const keys = reads.map((r) => r.Key);
    const hasCreatedAt = AsOfFeatureAssembler.hasField(entity, '__mj_CreatedAt');
    // Read first: a key with no record is a short read, whatever the history of the records that exist, unless the
    // history says the record was deleted (the same load the stable-value rule then reuses).
    let history: EntityHistory | null = null;
    const historyOf = async (): Promise<EntityHistory | null> => {
      history = entity.TrackRecordChanges ? await AsOfFeatureAssembler.loadHistory(entity, keys, [source.field], input, state) : null;
      return history;
    };
    const current = await AsOfFeatureAssembler.presentOrDeleted(entity, keys, hasCreatedAt ? [source.field, '__mj_CreatedAt'] : [source.field], input, historyOf);
    const storedCreatedAt = (key: string): CellValue => (hasCreatedAt ? AsOfFeatureAssembler.storedFieldOf(current, history, key, '__mj_CreatedAt', input) : null);
    const stable = await this.assertStableCurrentValue(entity, source.field, reads, storedCreatedAt, input, state);
    const outcomes = AsOfFeatureAssembler.outcomesByRow(reads, stable);
    const notUpdatable = entity.Fields.some((f) => f.Name === source.field && f.AllowUpdateAPI === false);
    return (row) => {
      const key = keyOf(row);
      if (outcomes.get(row.RowID) === 'excluded') return { Uncovered: true, Entity: entity.Name, Field: source.field, HistoryStart: stable.HistoryStart };
      const asOf = AsOfFeatureAssembler.asOfInstant(row.DecisionDate);
      const ended = key === null || !notUpdatable || stable.History === null ? null : stable.History.EarlierIncarnationEnd(key, asOf);
      const rec = key === null || ended !== null ? undefined : current.get(key.toLowerCase());
      const deleted = ended ?? (key === null || rec !== undefined || stable.History === null ? null : stable.History.DeletedRecordAt(key, asOf));
      if (deleted?.Status === 'deleted') return { Uncovered: true, Entity: entity.Name, Field: source.field, HistoryStart: stable.HistoryStart };
      const created = key === null ? null : AsOfFeatureAssembler.creationInstant(stable.History, key, storedCreatedAt(key));
      const createdAfter = !AsOfFeatureAssembler.existedBefore(created, asOf);
      const fromDeleteRow = deleted !== null && !createdAfter;
      const version = createdAfter ? CREATED_AFTER_DECISION : fromDeleteRow ? deleted.ChangeID : created !== null ? `created:${created.toISOString()}` : 'immutable-after-create';
      const value = createdAfter ? null : rec ? rec[source.field] : deleted ? deleted.Row.get(source.field) ?? null : null;
      return {
        Value: value,
        Provenance: {
          column: spec.name, source: 'immutable-field', sourceRef: AsOfFeatureAssembler.fieldRef(entity, key, source.field), sourceVersion: version,
          computedAt: fromDeleteRow ? deleted.ChangedAt.toISOString() : created !== null ? created.toISOString() : input.AssembledAt.toISOString(),
        },
      };
    };
  }

  /**
   * The stable-value rule for values read from stored rows: a field, the key field a row joins through, or the fields a
   * windowed aggregate reads from its child rows. Each read is one stored record and the unit rows whose values its
   * stored fields stand for; it is judged at each of those rows' decision instants, and its verdict is the most severe
   * one (`changed`, then `uncovered`, `excluded`, `stable`, and `created-after` only when the record existed at none).
   * The instants at which a read is `excluded` are reported, so a caller can mark only the rows decided then.
   * The stored value stands (`stable`) when the field is declared not updatable, or the entity tracks Record Changes,
   * the history covers that instant and no change row follows it that changed the field or replaced the record (an
   * Update listing it, a Delete, or a row of any type recording a different value). A record created after a row's decision
   * instant did not exist then (`created-after`); one the history cannot replay for another reason (a continuity
   * mismatch, a deletion, an ineligible external row) is `excluded`, as a replayed field treats it. An update after the
   * instant refuses `select-changes-after-decision-date`; a history that starts after it with a Snapshot, or no history,
   * refuses `decision-date-before-change-history` under the `refuse` policy and is `excluded` under `exclude-and-count`,
   * as a replayed field's uncovered row is; both refusals count the distinct unit rows whose own decision instant is
   * affected. A Delete in force at an instant is `excluded` before any other verdict, a field declared not updatable
   * included. An updatable field of an untracked entity cannot be known on a past day and refuses for every unit row.
   * On a tracked entity the history is read for every field, a field declared not updatable included: its stored value
   * is the value since creation, so only the creation instant is consulted for it (the reader reads an earlier
   * incarnation's value from the Delete row that ended it, see `currentValueReader`). Creation follows the one creation
   * rule, so a record whose history starts with a Snapshot after the decision day but whose `__mj_CreatedAt`
   * (`storedCreatedAt`, null when the entity does not list it) is after it too did not exist then, and is not uncovered.
   * The history is loaded over `historyKeys` (by default the reads' keys); a caller that reads other records of the
   * entity too passes the whole key set, so the entity's history is loaded, and its coverage recorded, once.
   */
  private async assertStableCurrentValue(
    entity: AssemblyEntityInfo, field: string, reads: readonly StableRead[], storedCreatedAt: (key: string) => CellValue, input: AsOfAssemblyInput, state: AssemblyState,
    historyKeys: readonly string[] = reads.map((r) => r.Key),
  ): Promise<StableValues> {
    const info = entity.Fields.find((f) => f.Name === field);
    if (!info) throw new AssemblyRefused({ kind: 'unresolved-column', entity: entity.Name, field });
    const unread: StableValues = { Outcomes: reads.map(() => 'stable'), ExcludedInstants: new Set<number>(), History: null, HistoryStart: null };
    if (reads.length === 0) return unread;
    if (!entity.TrackRecordChanges) {
      if (info.AllowUpdateAPI === false) return unread;
      // Only rows decided before the assembly's day are refused: the stored value is the value on today or later.
      const pastRows = AsOfFeatureAssembler.distinctPastRows(reads, input);
      if (pastRows === 0) return unread;
      throw new AssemblyRefused({ kind: 'decision-date-before-change-history', entity: entity.Name, field, historyStart: null, rowsAffected: pastRows });
    }
    const history = await AsOfFeatureAssembler.loadHistory(entity, historyKeys, [field], input, state);
    const onDayOrLater = AsOfFeatureAssembler.asOfInstant(input.AssembledAt).getTime();
    // Under exclude-and-count a history that does not reach a past decision day excludes its rows, as a replayed field does.
    const uncoveredVerdict: StableOutcome = input.Unit.history.onUncoveredRow === 'refuse' ? 'uncovered' : 'excluded';
    const judgeOnce = (key: string, at: Date): StableOutcome => {
      if (info.AllowUpdateAPI === false) {
        const hv = history.ValueAt(key, field, at);
        if (hv.Status === 'uncovered' && hv.Reason === 'deleted') return 'excluded';
        return AsOfFeatureAssembler.createdAfter(history, key, at, storedCreatedAt(key)) ? 'created-after' : 'stable';
      }
      const verdict = AsOfFeatureAssembler.judgeStoredValue(history, key, field, at, storedCreatedAt(key));
      if (verdict !== 'uncovered') return verdict;
      // The replay rule: only a history that does not reach a day on or after the assembly's reads the stored value.
      return at.getTime() >= onDayOrLater ? 'stable' : uncoveredVerdict;
    };
    // A verdict depends on the instant only through the change rows before it, whether the record existed then and
    // whether the instant is on or after the assembly's day; judging each such combination once keeps a child read,
    // judged at every unit row's instant, linear in the instants.
    const verdicts = new Map<string, StableOutcome>();
    const judge = (key: string, at: Date): StableOutcome => {
      const existed = !AsOfFeatureAssembler.createdAfter(history, key, at, storedCreatedAt(key));
      const signature = `${key.toLowerCase()}|${history.RowsBefore(key, at)}|${existed}|${at.getTime() >= onDayOrLater}`;
      const known = verdicts.get(signature);
      if (known !== undefined) return known;
      const verdict = judgeOnce(key, at);
      verdicts.set(signature, verdict);
      return verdict;
    };
    const instants = AsOfFeatureAssembler.instantsOf(reads);
    const excludedInstants = new Set<number>();
    const outcomes = reads.map((r) => AsOfFeatureAssembler.outcomeOf(r, AsOfFeatureAssembler.instantsFor(instants, r.Rows), judge, excludedInstants));
    const changed = AsOfFeatureAssembler.affectedRows(reads, outcomes, 'changed', judge);
    if (changed > 0) throw new AssemblyRefused({ kind: 'select-changes-after-decision-date', entity: entity.Name, field, changesAfter: changed });
    const uncovered = AsOfFeatureAssembler.affectedRows(reads, outcomes, 'uncovered', judge);
    if (uncovered > 0) throw new AssemblyRefused({ kind: 'decision-date-before-change-history', entity: entity.Name, field, historyStart: history.Coverage.historyStart, rowsAffected: uncovered });
    return { Outcomes: outcomes, ExcludedInstants: excludedInstants, History: history, HistoryStart: history.Coverage.historyStart };
  }

  /**
   * The rule's verdict on one stored record at one instant, in the stored-read precedence (D3-251): deleted, created
   * after, changed after the decision, then what the replay says (a continuity mismatch or an ineligible external row
   * excludes, an unreached history is uncovered, else the value stands).
   */
  private static judgeStoredValue(history: EntityHistory, key: string, field: string, at: Date, storedCreatedAt: CellValue): StableOutcome {
    const hv = history.ValueAt(key, field, at);
    if (hv.Status === 'uncovered' && hv.Reason === 'deleted') return 'excluded';
    if (AsOfFeatureAssembler.createdAfter(history, key, at, storedCreatedAt)) return 'created-after';
    if (history.ChangesAfter(key, field, at) > 0) return 'changed';
    if (hv.Status === 'value') return 'stable';
    return hv.Reason === 'before-history-start' || hv.Reason === 'no-history' ? 'uncovered' : 'excluded';
  }

  /**
   * Whether the record came into existence (by the one creation rule, `stored` being its `__mj_CreatedAt` or null) at
   * or after `at`: it did not exist on the decision day `at` closes.
   */
  private static createdAfter(history: EntityHistory, key: string, at: Date, stored: CellValue): boolean {
    return !AsOfFeatureAssembler.existedBefore(AsOfFeatureAssembler.creationInstant(history, key, stored), at);
  }

  /**
   * The one rule for when a record came into existence: its own Create row when the entity tracks Record Changes and
   * its history starts with one; else `__mj_CreatedAt` when the entity lists the column (`stored` is its value for the
   * record); when both are known, the later one, so neither source can make a record readable before the other says it
   * existed; else null, and the unit's premise that its records exist on their decision days applies. A change row
   * before the column's instant (other than the history's own opening Create, which dates the same incarnation) proves
   * an earlier incarnation; the column then dates a re-creation and is ignored, so creation is unknown and the premise
   * applies, unless the history's opening Create dates it.
   */
  private static creationInstant(history: EntityHistory | null, key: string, stored: CellValue): Date | null {
    const fromHistory = history === null ? null : history.CreatedAt(key);
    const fromColumn = AsOfFeatureAssembler.instantOf(stored);
    const column = fromColumn !== null && AsOfFeatureAssembler.earlierIncarnation(history, key, fromHistory, fromColumn) ? null : fromColumn;
    if (fromHistory === null || column === null) return fromHistory || column;
    return fromHistory.getTime() >= column.getTime() ? fromHistory : column;
  }

  /**
   * Whether the history holds a change row before `columnAt` (the stored `__mj_CreatedAt`) other than its own opening
   * Create (`createdAt`, from {@link EntityHistory.CreatedAt}): the record existed before the column's instant, so the
   * column dates a re-creation.
   */
  private static earlierIncarnation(history: EntityHistory | null, key: string, createdAt: Date | null, columnAt: Date): boolean {
    if (history === null) return false;
    const openingCreateBefore = createdAt !== null && createdAt.getTime() < columnAt.getTime() ? 1 : 0;
    return history.RowsBefore(key, columnAt) - openingCreateBefore > 0;
  }

  /** Whether a record with creation instant `created` (null = unknown, the premise applies) existed before `at`. */
  private static existedBefore(created: Date | null, at: Date): boolean {
    return created === null || created.getTime() < at.getTime();
  }

  /**
   * A read's verdict: the most severe of its verdicts at each of its instants, or `created-after` when the record
   * existed at none. Every instant at which the read is `excluded` is added to `excludedInstants`.
   */
  private static outcomeOf(read: StableRead, instants: readonly Date[], judge: (key: string, at: Date) => StableOutcome, excludedInstants: Set<number>): StableOutcome {
    let worst: StableOutcome = 'created-after';
    for (const at of instants) {
      const outcome = judge(read.Key, at);
      if (outcome === 'excluded') excludedInstants.add(at.getTime());
      if (STABLE_OUTCOME_SEVERITY[outcome] > STABLE_OUTCOME_SEVERITY[worst]) worst = outcome;
    }
    return worst;
  }

  /** The distinct unit rows whose own decision instant gives `outcome`, over the reads whose verdict it is. */
  private static affectedRows(reads: readonly StableRead[], outcomes: readonly StableOutcome[], outcome: StableOutcome, judge: (key: string, at: Date) => StableOutcome): number {
    const ids = new Set<string>();
    reads.forEach((r, i) => {
      if (outcomes[i] !== outcome) return;
      const byInstant = new Map<number, boolean>();
      for (const row of r.Rows) {
        const at = AsOfFeatureAssembler.asOfInstant(row.DecisionDate);
        if (!byInstant.has(at.getTime())) byInstant.set(at.getTime(), judge(r.Key, at) === outcome);
        if (byInstant.get(at.getTime())) ids.add(row.RowID);
      }
    });
    return ids.size;
  }

  /** The distinct decision instants of each reads' rows, ascending, computed once per rows list (child reads share one). */
  private static instantsOf(reads: readonly StableRead[]): Map<readonly AssemblyRowRef[], readonly Date[]> {
    const out = new Map<readonly AssemblyRowRef[], readonly Date[]>();
    for (const r of reads) {
      if (out.has(r.Rows)) continue;
      const times = [...new Set(r.Rows.map((row) => AsOfFeatureAssembler.asOfInstant(row.DecisionDate).getTime()))].sort((a, b) => a - b);
      out.set(r.Rows, times.map((t) => new Date(t)));
    }
    return out;
  }

  /**
   * The decision instants of one read's rows. `instantsOf` keys every read's `Rows` array, so a miss means the map was
   * built from other reads: an internal error, not a data condition.
   *
   * @throws Error when the rows have no entry
   */
  private static instantsFor(instants: ReadonlyMap<readonly AssemblyRowRef[], readonly Date[]>, rows: readonly AssemblyRowRef[]): readonly Date[] {
    const found = instants.get(rows);
    if (found === undefined) throw new Error('AsOfFeatureAssembler: no decision instants for a read; the instants were built from other reads');
    return found;
  }

  /** The number of distinct unit rows the reads stand for whose decision day is before the assembly's day. */
  private static distinctPastRows(reads: readonly StableRead[], input: AsOfAssemblyInput): number {
    const ids = new Set<string>();
    for (const rows of new Set(reads.map((r) => r.Rows))) {
      for (const row of rows) if (!AsOfFeatureAssembler.onAssemblyDayOrLater(row, input)) ids.add(row.RowID);
    }
    return ids.size;
  }

  /** Whether a row's decision day is on or after the assembly's own UTC day: its stored values are the values on that day. */
  private static onAssemblyDayOrLater(row: AssemblyRowRef, input: AsOfAssemblyInput): boolean {
    return AsOfFeatureAssembler.decisionDay(row.DecisionDate).getTime() >= AsOfFeatureAssembler.decisionDay(input.AssembledAt).getTime();
  }

  /** One read per unit row with a key: the record it reads, standing for that row alone. */
  private static rowReads(rows: readonly AssemblyRowRef[], keyOf: KeyOf): StableRead[] {
    const reads: StableRead[] = [];
    for (const row of rows) {
      const key = keyOf(row);
      if (key !== null) reads.push({ Key: key, Rows: [row] });
    }
    return reads;
  }

  /** The verdict of each unit row's own read (reads built by `rowReads`), by row id. */
  private static outcomesByRow(reads: readonly StableRead[], stable: StableValues): Map<string, StableOutcome> {
    return new Map(reads.map((r, i) => [r.Rows[0].RowID, stable.Outcomes[i]]));
  }

  /** The keys with case-insensitive duplicates removed (first spelling kept), as a keyed read deduplicates them. */
  private static uniqueKeys(keys: readonly string[]): string[] {
    const seen = new Map<string, string>();
    for (const k of keys) if (!seen.has(k.toLowerCase())) seen.set(k.toLowerCase(), k);
    return [...seen.values()];
  }

  /**
   * A windowed aggregate over the owner's child rows; its version hashes the contributing rows (and their update times).
   * Every child row read passes the stable-value rule before any value is used, and a child row that did not exist on
   * the owner row's decision day (late-entered) is dropped from that owner's window; the drops are recorded per column.
   * A child hard-deleted after an owner row's decision day counts for that row as its Delete row recorded it, and one
   * deleted before is absent (see {@link childIndex}). A child deleted and re-created after an owner row's decision day
   * counts for that row as the incarnation that stood then, read from the Delete row that ended it (see
   * {@link childRowsAt}).
   */
  private async aggregateReader(spec: FeatureColumnSpec, source: WindowedAggregateSource, input: AsOfAssemblyInput, state: AssemblyState): Promise<FeatureReader> {
    // The contract: a null owner key field means the row's entity key.
    const join = await this.keyResolver(source.ownerKeyField, input, (row) => row.EntityKey, state);
    const ownerKeys = AsOfFeatureAssembler.uniqueKeys(input.Rows.map((row) => join.KeyOf(row)).filter((k): k is string => k !== null));
    const { Child: child, Index: index, Keys: keys, CreatedAt: createdAt, DeletedAt: deletedAt } = await this.childIndex(source, ownerKeys, input);
    const excludedFor = await this.assertStableChildRows(child, source, keys, deletedAt, (key) => createdAt.get(key.toLowerCase()) || null, input, state);
    const history = child.TrackRecordChanges && keys.length > 0 ? await AsOfFeatureAssembler.loadHistory(child, keys, [source.foreignKey], input, state) : null;
    const rowsAt = AsOfFeatureAssembler.childRowsAt(child, source, index, keys, history, input.Rows);
    const existedAt = (c: ChildRow, at: Date): boolean => AsOfFeatureAssembler.existedBefore(AsOfFeatureAssembler.creationInstant(history, c.Id, createdAt.get(c.Id.toLowerCase())), at)
      && AsOfFeatureAssembler.standsAt(deletedAt, c.Id, at);
    const values = new Map<AssemblyRowRef, RawValue>();
    let dropped = 0;
    for (const row of input.Rows) {
      if (join.CreatedAfter(row) || join.UncoveredFor(row) !== null || excludedFor(row) !== null) continue;
      const owner = join.KeyOf(row);
      if (owner === null) {
        values.set(row, AsOfFeatureAssembler.aggregateValue(spec, source, null, row, [], null, input));
        continue;
      }
      const agg = AsOfFeatureAssembler.aggregateOfPresentRows(rowsAt, owner, row, source, existedAt, deletedAt);
      dropped += agg.Dropped;
      values.set(row, AsOfFeatureAssembler.aggregateValue(spec, source, owner, row, agg.Contributors, agg.Value, input));
    }
    // A column whose every row is uncovered read no window, so it has no drop count to report.
    if (!(input.Rows.length > 0 && input.Rows.every((row) => excludedFor(row) !== null))) state.LateEntered.set(spec.name, dropped);
    return AsOfFeatureAssembler.throughJoin(spec, join, (row) => {
      const excluded = excludedFor(row);
      if (excluded) return excluded;
      const v = values.get(row);
      if (!v) throw new Error(`Windowed aggregate ${spec.name}: row ${row.RowID} was not computed`);
      return v;
    }, input);
  }

  /**
   * One owner's aggregate as of its decision day over the child rows that existed then: the rows the full window would
   * have read but that were entered after the decision day are dropped and counted, and the aggregate is recomputed
   * over the owner's remaining rows. The owner's rows are those that stood at the as-of instant (`rowsAt`). A
   * hard-deleted child whose Delete is before the decision instant (`deletedAt`, by lower-cased child key) is not in the
   * full window at all: it is absent, not late-entered.
   */
  private static aggregateOfPresentRows(
    rowsAt: OwnerRowsAt, owner: string, row: AssemblyRowRef, source: WindowedAggregateSource, existedAt: (c: ChildRow, at: Date) => boolean, deletedAt: ReadonlyMap<string, Date>,
  ): { readonly Value: number | null; readonly Contributors: readonly ChildRow[]; readonly Dropped: number } {
    const asOf = AsOfFeatureAssembler.asOfInstant(row.DecisionDate);
    const standing = rowsAt(owner, asOf).filter((c) => AsOfFeatureAssembler.standsAt(deletedAt, c.Id, asOf));
    const window: ChildRowIndex = new Map([[owner.toLowerCase(), standing]]);
    const full = WindowedAggregates.ComputeWindowedAggregate(window, owner, row.DecisionDate, source);
    const late = full.Contributors.filter((c) => !existedAt(c, asOf)).length;
    if (late === 0) return { ...full, Dropped: 0 };
    const present = standing.filter((c) => existedAt(c, asOf));
    const recomputed = WindowedAggregates.ComputeWindowedAggregate(new Map([[owner.toLowerCase(), present]]), owner, row.DecisionDate, source);
    return { ...recomputed, Dropped: late };
  }

  /**
   * Every child row the index was built from passes the stable-value rule for the fields that decide what an aggregate
   * reads, judged at every unit row's decision instant (each read stands for every unit row): a child row re-owned or
   * re-dated after a decision day can move between owners, so none is exempt for contributing to no row. Every field is
   * judged, so a later field's refusal is never hidden by an earlier field's exclusion. A child row the rule excludes
   * at a unit row's decision instant makes that row uncovered for that field, since the child's owner on that day cannot
   * be trusted; rows decided at instants where every child row is stable are read. A hard-deleted child (`deletedAt`,
   * by lower-cased key) stands for the unit rows decided while it stood (its Delete at or after their as-of instant),
   * judged on its Delete row as its stored value; after its Delete it is absent and judged for no row. Each field's
   * history is loaded over every child key read (`keys`), judged or not, so the aggregate's own load of the owner key
   * is the same load and coverage counts each child record once. Returns, per unit row, the first such field's
   * marker, else null.
   */
  private async assertStableChildRows(
    child: AssemblyEntityInfo, source: WindowedAggregateSource, keys: readonly string[], deletedAt: ReadonlyMap<string, Date>, storedCreatedAt: (key: string) => CellValue,
    input: AsOfAssemblyInput, state: AssemblyState,
  ): Promise<(row: AssemblyRowRef) => Uncovered | null> {
    const reads = AsOfFeatureAssembler.childReads(keys, deletedAt, input.Rows);
    const excludedByField: { readonly Instants: ReadonlySet<number>; readonly Marker: Uncovered }[] = [];
    for (const field of AsOfFeatureAssembler.childStableFields(source)) {
      const stable = await this.assertStableCurrentValue(child, field, reads, storedCreatedAt, input, state, keys);
      if (stable.ExcludedInstants.size > 0) excludedByField.push({ Instants: stable.ExcludedInstants, Marker: { Uncovered: true, Entity: child.Name, Field: field, HistoryStart: stable.HistoryStart } });
    }
    return (row) => {
      const at = AsOfFeatureAssembler.asOfInstant(row.DecisionDate).getTime();
      const hit = excludedByField.find((e) => e.Instants.has(at));
      return hit ? hit.Marker : null;
    };
  }

  /**
   * One read per child key: a present child stands for every unit row; a hard-deleted one for the rows decided while it
   * stood, and for none after its Delete (it is then dropped). Hard-deleted children deleted at one instant share one
   * rows list, so their decision instants are computed once.
   */
  private static childReads(keys: readonly string[], deletedAt: ReadonlyMap<string, Date>, rows: readonly AssemblyRowRef[]): StableRead[] {
    const byDelete = new Map<number, readonly AssemblyRowRef[]>();
    const reads: StableRead[] = [];
    for (const key of keys) {
      const del = deletedAt.get(key.toLowerCase());
      if (del === undefined) { reads.push({ Key: key, Rows: rows }); continue; }
      const standing = byDelete.get(del.getTime()) || rows.filter((row) => AsOfFeatureAssembler.standsAt(deletedAt, key, AsOfFeatureAssembler.asOfInstant(row.DecisionDate)));
      byDelete.set(del.getTime(), standing);
      if (standing.length > 0) reads.push({ Key: key, Rows: standing });
    }
    return reads;
  }

  /** Whether a child still stood at `at`: it is not hard-deleted, or its Delete is at or after `at` (as `DeletedRecordAt` reads `held`). */
  private static standsAt(deletedAt: ReadonlyMap<string, Date>, key: string, at: Date): boolean {
    const del = deletedAt.get(key.toLowerCase());
    return del === undefined || del.getTime() >= at.getTime();
  }

  /**
   * An owner's child rows as they stood at an as-of instant. A child whose incarnation at the instant ended with a later
   * Delete that a later change row follows (deleted and re-created after it, {@link EntityHistory.EarlierIncarnationEnd})
   * is read from that Delete row, owner key, date, value and filter fields included, so it counts under the owner it
   * had then and the rows read today stand only for the instants after the re-creation. Re-creation can happen only
   * after the earliest instant if it happens after any, so only the children re-created after the earliest decision
   * instant are consulted, once per instant. Without a history (an untracked child entity) the rows read are the rows.
   */
  private static childRowsAt(
    child: AssemblyEntityInfo, source: WindowedAggregateSource, index: ChildRowIndex, keys: readonly string[], history: EntityHistory | null, rows: readonly AssemblyRowRef[],
  ): OwnerRowsAt {
    const read = (owner: string): readonly ChildRow[] => index.get(owner.toLowerCase()) || [];
    if (history === null || rows.length === 0) return read;
    const earliest = new Date(AsOfFeatureAssembler.earliestAsOf(rows));
    const recreated = AsOfFeatureAssembler.uniqueKeys(keys).filter((k) => history.EarlierIncarnationEnd(k, earliest) !== null);
    if (recreated.length === 0) return read;
    const byInstant = new Map<number, EarlierIncarnations>();
    return (owner, asOf) => {
      const at = byInstant.get(asOf.getTime()) || AsOfFeatureAssembler.earlierIncarnationsAt(child, source, recreated, history, asOf);
      byInstant.set(asOf.getTime(), at);
      if (at.Ended.size === 0) return read(owner);
      const kept = read(owner).filter((c) => !at.Ended.has(c.Id.toLowerCase()));
      return [...kept, ...(at.Rows.get(owner.toLowerCase()) || [])].sort(WindowedAggregates.CompareChildRows);
    };
  }

  /** The incarnations of the `recreated` children that stood at `asOf` and ended with a later Delete, as those Delete rows recorded them. */
  private static earlierIncarnationsAt(
    child: AssemblyEntityInfo, source: WindowedAggregateSource, recreated: readonly string[], history: EntityHistory, asOf: Date,
  ): EarlierIncarnations {
    const ended = new Set<string>();
    const deleteRows: SourceRow[] = [];
    for (const key of recreated) {
      const end = history.EarlierIncarnationEnd(key, asOf);
      if (end === null) continue;
      ended.add(key.toLowerCase());
      deleteRows.push(AsOfFeatureAssembler.recordedChildRow(child, key, end.Row));
    }
    return { Ended: ended, Rows: WindowedAggregates.BuildChildRowIndex(deleteRows, source, child.PrimaryKey) };
  }

  /** One aggregate value; a row with no owner key has no child rows ('' would read the bucket of ownerless child rows). */
  private static aggregateValue(
    spec: FeatureColumnSpec, source: WindowedAggregateSource, owner: string | null, row: AssemblyRowRef, contributors: readonly ChildRow[], value: number | null, input: AsOfAssemblyInput,
  ): RawValue {
    const sourceRef = owner === null ? 'none'
      : `${source.childEntity}?${source.foreignKey}=${owner.toLowerCase()}&as-of=${UtcDay.UtcDayIso(AsOfFeatureAssembler.decisionDay(row.DecisionDate))}&aggregate=${source.aggregate}`;
    return { Value: value, Provenance: { column: spec.name, source: 'windowed-aggregate', sourceRef, sourceVersion: AsOfFeatureAssembler.ContributorsVersion(contributors), computedAt: input.AssembledAt.toISOString() } };
  }

  /** The child fields whose stored values decide what an aggregate reads: the owner key, the date, the value and every filter. */
  private static childStableFields(source: WindowedAggregateSource): string[] {
    return [...new Set([source.foreignKey, source.dateField, source.valueField, ...source.filter.map((f) => f.field)].filter((f): f is string => !!f))];
  }

  /** A declared lag or rolling window of the unit's own series, read as of the row's decision day and the assembly day ({@link SeriesFeatures.ComputeSeriesFeature}). */
  private seriesReader(spec: FeatureColumnSpec, source: SeriesSource, input: AsOfAssemblyInput): FeatureReader {
    const t = input.Unit.temporal;
    const history = input.SeriesHistory;
    if (!t || !history) throw new AssemblyRefused({ kind: 'unresolved-column', entity: input.RowEntity.Name, field: `TemporalSpec.${source.feature.kind}[${source.feature.index}]` });
    return (row) => {
      const s = SeriesFeatures.ComputeSeriesFeature(history, row.EntityKey, row.Period || row.DecisionDate, t, source.feature, row.DecisionDate, input.AssembledAt);
      return {
        Value: s.Value,
        Provenance: { column: spec.name, source: 'series', sourceRef: `${input.RowEntity.Name}/label/${s.SourceRowIDs.join('+')}`, sourceVersion: `labelVersion:${input.Unit.label.labelVersion}`, computedAt: input.AssembledAt.toISOString() },
      };
    };
  }

  /**
   * The Feature Value in effect at each row's decision day (DD-8, DD-11): among the rows the pin selects, those with
   * `EffectiveAsOf` on or before the decision day and not closed by its end, the one with the greatest `EffectiveAsOf`
   * (a `Human` row wins a tie). A row with no value in effect — decided before the first effective value, or, for a
   * prediction, before the pinned model's `DataCutoff` — is uncovered and follows `onUncoveredRow`; today's value is
   * never read. An unpinned source is refused.
   */
  private async featureValueReader(spec: FeatureColumnSpec, source: FeatureValueSource, input: AsOfAssemblyInput): Promise<FeatureReader> {
    const pin = AsOfFeatureAssembler.pinOf(source);
    const read = FeatureValuePins.IsPrediction(pin) ? await this.predictionRows(source.featureName, pin, input) : await this.pipelineRows(source.featureName, pin, input);
    const version = FeatureValuePins.VersionOf(pin);
    const uncovered: Uncovered = { Uncovered: true, Entity: FEATURE_VALUES_ENTITY, Field: source.featureName, HistoryStart: null, Feature: source.featureName };
    return (row) => {
      const day = AsOfFeatureAssembler.decisionDay(row.DecisionDate);
      if (read.EarliestDay !== null && day.getTime() < read.EarliestDay.getTime()) return uncovered;
      const v = AsOfFeatureAssembler.valueInEffect(read.ByRecord.get(row.RowID.toLowerCase()) || [], row.DecisionDate);
      if (!v) return uncovered;
      return {
        // `??`: 0, '' and false are real feature values; only an absent typed column falls through to the next.
        Value: v.ValueNumeric ?? v.ValueText ?? v.ValueBoolean ?? v.ValueDate ?? null,
        Provenance: { column: spec.name, source: 'feature-value', sourceRef: `MJ: Feature Values/${String(v.ID).toLowerCase()}`, sourceVersion: version, computedAt: AsOfFeatureAssembler.isoOf(v.ComputedAt) },
      };
    };
  }

  /** A pipeline pin's rows: the pinned version's `Pipeline` rows and the same Record Process's `Human` rows (DD-8). */
  private async pipelineRows(featureName: string, pin: FeatureVersionPin, input: AsOfAssemblyInput): Promise<FeatureValueRows> {
    const pipeline = await this.readFeatureValues(AsOfFeatureAssembler.featureValueFilter(input.RowEntity, featureName, pin), input);
    const human = await this.readFeatureValues(AsOfFeatureAssembler.humanValueFilter(input.RowEntity, featureName, pin), input);
    return { ByRecord: AsOfFeatureAssembler.featureValuesByRecord([...pipeline, ...human]), EarliestDay: null };
  }

  /**
   * A prediction pin's rows (DD-11): the binding's `Model` rows scored by the pinned model, except those of records the
   * model was trained on (`InTraining = 1`), and no value for a decision day before the model's `DataCutoff`. Read as
   * the run's user, so PR 4's row filter applies: a user without the binding's view authorization reads none.
   */
  private async predictionRows(featureName: string, pin: PredictionFeaturePin, input: AsOfAssemblyInput): Promise<FeatureValueRows> {
    await this.assertBindingTargetsRowEntity(featureName, pin, input);
    const cutoff = await this.pinnedModelDataCutoff(featureName, pin, input);
    const rows = await this.readFeatureValues(AsOfFeatureAssembler.predictionValueFilter(input.RowEntity, featureName, pin), input);
    return { ByRecord: AsOfFeatureAssembler.featureValuesByRecord(rows.filter((v) => v.InTraining !== true && v.InTraining !== 1)), EarliestDay: cutoff };
  }

  /** The binding's predictions are about the unit's row entity; a binding on another entity names no column of this unit. */
  private async assertBindingTargetsRowEntity(featureName: string, pin: PredictionFeaturePin, input: AsOfAssemblyInput): Promise<void> {
    const binding = (await this.readOne('MJ: ML Model Scoring Bindings', pin.mlModelScoringBindingId, ['ID', 'TargetEntityID'], input))[0];
    if (!binding) throw new AssemblyRefused({ kind: 'unpinned-feature-version', featureName });
    if (!UUIDsEqual(String(binding.TargetEntityID), input.RowEntity.ID)) throw new AssemblyRefused({ kind: 'unresolved-column', entity: input.RowEntity.Name, field: featureName });
  }

  /** The pinned model's Training Snapshot `DataCutoff` as a UTC day; a pin naming no trained model is refused unpinned. */
  private async pinnedModelDataCutoff(featureName: string, pin: PredictionFeaturePin, input: AsOfAssemblyInput): Promise<Date> {
    const model = (await this.readOne('MJ: ML Models', pin.mlModelId, ['ID', 'TrainingSnapshotID'], input))[0];
    const snapshotId = model?.TrainingSnapshotID;
    const snapshot = snapshotId ? (await this.readOne('MJ: ML Training Snapshots', String(snapshotId), ['ID', 'DataCutoff'], input))[0] : undefined;
    const cutoff = snapshot ? UtcDay.ToUtcDay(snapshot.DataCutoff) : null;
    if (cutoff === null) throw new AssemblyRefused({ kind: 'unpinned-feature-version', featureName });
    return cutoff;
  }

  /** One row by primary key, as the run's user. */
  private async readOne(entityName: string, id: string, fields: string[], input: AsOfAssemblyInput): Promise<SourceRow[]> {
    const res = await input.DataAccess.fetchRows({ EntityName: entityName, ExtraFilter: `[ID]='${EscapeSQLString(id)}'`, Fields: fields });
    if (!res.Success) throw new Error(`As-of assembly: reading ${entityName} ${id} failed: ${res.ErrorMessage || 'unknown error'}`);
    return res.Rows;
  }

  /** A complete read of the Feature Values a filter selects (a truncated read refuses). */
  private async readFeatureValues(filter: string, input: AsOfAssemblyInput): Promise<readonly SourceRow[]> {
    const read = await CompleteReader.ReadCompletely(input.DataAccess, { EntityName: 'MJ: Feature Values', KeyField: 'ID', ExtraFilter: filter, Fields: FEATURE_VALUE_FIELDS }, input.Read);
    if (read.Status === 'refused') throw new AssemblyRefused(read.Refusal);
    return read.Rows;
  }

  /**
   * The value in effect at the end of the decision day among one record's rows (in effective-date order): effective on
   * or before the day (`≤`, by UTC day) and not closed before the next day starts; the greatest `EffectiveAsOf` wins, a
   * `Human` row on a tie.
   */
  private static valueInEffect(rows: readonly SourceRow[], decision: Date): SourceRow | null {
    const day = AsOfFeatureAssembler.decisionDay(decision).getTime();
    const endOfDay = AsOfFeatureAssembler.asOfInstant(decision).getTime();
    let best: SourceRow | null = null;
    for (const v of rows) {
      const effectiveDay = UtcDay.ToUtcDay(v.EffectiveAsOf);
      if (effectiveDay === null || effectiveDay.getTime() > day) continue;
      const closedAt = AsOfFeatureAssembler.instantOf(v.EffectiveTo);
      if (closedAt !== null && closedAt.getTime() < endOfDay) continue;
      if (best === null || AsOfFeatureAssembler.effectiveAt(v) > AsOfFeatureAssembler.effectiveAt(best) || (AsOfFeatureAssembler.effectiveAt(v) === AsOfFeatureAssembler.effectiveAt(best) && v.Source === HUMAN_SOURCE)) best = v;
    }
    return best;
  }

  /**
   * The source's pin, when it names a version: a prediction pin, or a pipeline pin with a whole-number pipeline version
   * (0 included) or a prompt version hash. No pin, a fractional version, or a pipeline pin naming neither refuses: such
   * a pin cannot select one version of a value.
   */
  private static pinOf(source: FeatureValueSource): FeatureValuePin {
    const pin = source.pin;
    const unpinned = new AssemblyRefused({ kind: 'unpinned-feature-version', featureName: source.featureName });
    if (pin === null) throw unpinned;
    if (FeatureValuePins.IsPrediction(pin)) return pin;
    if (pin.pipelineVersion !== null && !Number.isInteger(pin.pipelineVersion)) throw unpinned;
    if (pin.pipelineVersion === null && !pin.promptVersionHash) throw unpinned;
    return pin;
  }

  /** The filter terms every Feature Value read of one feature of the row entity starts with; undated values are never read. */
  private static featureTerms(rowEntity: AssemblyEntityInfo, featureName: string, source: MJFeatureValueEntity['Source']): string[] {
    // Every value interpolated here comes from metadata or a pin (JSON), so each is escaped.
    return [
      `[EntityID]='${EscapeSQLString(rowEntity.ID)}'`, `[FeatureName]='${EscapeSQLString(featureName)}'`,
      `[Source]='${source}'`, `[Role]='${CHAMPION_ROLE}'`, '[EffectiveAsOf] IS NOT NULL',
    ];
  }

  /**
   * The `Pipeline` rows of one feature a pipeline pin selects: B1's open-row identity (D5-27), the Record Process and
   * pipeline version, plus the version's prompt, model and parameters terms (constant within a version).
   */
  private static featureValueFilter(rowEntity: AssemblyEntityInfo, featureName: string, pin: FeatureVersionPin): string {
    return [
      ...AsOfFeatureAssembler.featureTerms(rowEntity, featureName, PIPELINE_SOURCE),
      `[RecordProcessID]='${EscapeSQLString(pin.featurePipelineRecordProcessId)}'`,
      ...(pin.promptVersionHash ? [`[PromptVersionHash]='${EscapeSQLString(pin.promptVersionHash)}'`] : []),
      ...(pin.pipelineVersion !== null ? [`[PipelineVersion]=${pin.pipelineVersion}`] : []),
      ...(pin.aiModelId ? [`[AIModelID]='${EscapeSQLString(pin.aiModelId)}'`] : []),
      ...(pin.parametersHash ? [`[ParametersHash]='${EscapeSQLString(pin.parametersHash)}'`] : []),
    ].join(' AND ');
  }

  /** The `Human` rows of one feature of the pinned Record Process (DD-8): never another Record Process's (F-010). */
  private static humanValueFilter(rowEntity: AssemblyEntityInfo, featureName: string, pin: FeatureVersionPin): string {
    return [...AsOfFeatureAssembler.featureTerms(rowEntity, featureName, HUMAN_SOURCE), `[RecordProcessID]='${EscapeSQLString(pin.featurePipelineRecordProcessId)}'`].join(' AND ');
  }

  /** The `Model` rows of one prediction feature: the pinned binding's, scored by the pinned model only. */
  private static predictionValueFilter(rowEntity: AssemblyEntityInfo, featureName: string, pin: PredictionFeaturePin): string {
    return [
      ...AsOfFeatureAssembler.featureTerms(rowEntity, featureName, MODEL_SOURCE),
      `[MLModelScoringBindingID]='${EscapeSQLString(pin.mlModelScoringBindingId)}'`, `[MLModelID]='${EscapeSQLString(pin.mlModelId)}'`,
    ].join(' AND ');
  }

  /** Feature Values keyed by lower-cased record key, each list in effective-date order. */
  private static featureValuesByRecord(rows: readonly SourceRow[]): Map<string, SourceRow[]> {
    const byRecord = new Map<string, SourceRow[]>();
    for (const v of rows) {
      const k = RecordHistory.KeyOfRecordID(String(v.RecordID));
      const list = byRecord.get(k) || [];
      list.push(v);
      byRecord.set(k, list);
    }
    for (const list of byRecord.values()) list.sort((a, b) => AsOfFeatureAssembler.effectiveAt(a) - AsOfFeatureAssembler.effectiveAt(b));
    return byRecord;
  }

  private static effectiveAt(v: SourceRow): number {
    return (v.EffectiveAsOf instanceof Date ? v.EffectiveAsOf : new Date(String(v.EffectiveAsOf))).getTime();
  }

  /**
   * How a row finds the record a source reads: through a key field on the row entity, or (no key field) `fallback` —
   * the row's own id for a field, the row's entity key for an aggregate owner. A unit row deleted and re-created after
   * its decision day resolves the key its earlier incarnation's Delete row recorded
   * ({@link EntityHistory.EarlierIncarnationEnd}).
   */
  private async keyResolver(keyField: string | null, input: AsOfAssemblyInput, fallback: KeyOf, state: AssemblyState): Promise<JoinKeys> {
    if (keyField === null) return { KeyOf: fallback, CreatedAfter: () => false, UncoveredFor: () => null };
    const reads = AsOfFeatureAssembler.rowReads(input.Rows, (row) => row.RowID);
    const hasCreatedAt = AsOfFeatureAssembler.hasField(input.RowEntity, '__mj_CreatedAt');
    // Read first, as a current value is: a unit row with no record is a short read, whatever its history.
    const rowsById = await KeyedReader.ReadByKeys(input.DataAccess, input.RowEntity.Name, input.RowEntity.PrimaryKey, reads.map((r) => r.Key), hasCreatedAt ? [keyField, '__mj_CreatedAt'] : [keyField]);
    if (rowsById.Status === 'refused') throw new AssemblyRefused(rowsById.Refusal);
    const storedCreatedAt = (key: string): CellValue => (hasCreatedAt ? rowsById.Rows.get(key.toLowerCase())?.__mj_CreatedAt : null);
    const stable = await this.assertStableCurrentValue(input.RowEntity, keyField, reads, storedCreatedAt, input, state);
    const outcomes = AsOfFeatureAssembler.outcomesByRow(reads, stable);
    const createdAfter = (row: AssemblyRowRef): boolean => {
      const created = AsOfFeatureAssembler.creationInstant(stable.History, row.RowID, storedCreatedAt(row.RowID));
      return !AsOfFeatureAssembler.existedBefore(created, AsOfFeatureAssembler.asOfInstant(row.DecisionDate));
    };
    const uncoveredFor = (row: AssemblyRowRef): Uncovered | null =>
      (outcomes.get(row.RowID) === 'excluded' ? { Uncovered: true, Entity: input.RowEntity.Name, Field: keyField, HistoryStart: stable.HistoryStart } : null);
    return {
      CreatedAfter: createdAfter,
      UncoveredFor: uncoveredFor,
      KeyOf: (row) => {
        if (createdAfter(row) || uncoveredFor(row) !== null) return null;
        // A unit row deleted and re-created after its decision day joins through the key its earlier incarnation recorded.
        const ended = stable.History === null ? null : stable.History.EarlierIncarnationEnd(row.RowID, AsOfFeatureAssembler.asOfInstant(row.DecisionDate));
        const v = ended !== null ? ended.Row.get(keyField) : rowsById.Rows.get(row.RowID.toLowerCase())?.[keyField];
        return v === null || v === undefined ? null : String(v);
      },
    };
  }

  /** A reader behind a join: a row uncovered for the key field is uncovered; one created after its decision day reads as missing. */
  private static throughJoin(spec: FeatureColumnSpec, join: JoinKeys, read: FeatureReader, input: AsOfAssemblyInput): FeatureReader {
    return (row) => {
      const uncovered = join.UncoveredFor(row);
      if (uncovered !== null) return uncovered;
      return join.CreatedAfter(row) ? AsOfFeatureAssembler.missingValue(spec, 'none', CREATED_AFTER_DECISION, input) : read(row);
    };
  }

  /** A missing value with the given source reference and version, computed at the assembly time. */
  private static missingValue(spec: FeatureColumnSpec, sourceRef: string, sourceVersion: string, input: AsOfAssemblyInput): RawValue {
    return { Value: null, Provenance: { column: spec.name, source: spec.source.kind, sourceRef, sourceVersion, computedAt: input.AssembledAt.toISOString() } };
  }

  /**
   * The child entity, its indexed rows, the keys of every row read (the index skips undated and filtered-out rows),
   * when the entity lists `__mj_CreatedAt` each row's value of it by lower-cased key, and the Delete instant of every
   * hard-deleted child by lower-cased key. On a child entity that tracks Record Changes the rows read are the current
   * rows plus every child whose history ends in a Delete, that has no current row and that one of `ownerKeys` held
   * (`IRecordHistoryReader.LoadDeletedChildren`), read from its Delete row: a child deleted after an owner row's
   * decision day existed then, and today's set of rows would silently leave it out of that row's aggregate. Only a
   * hard-deleted child that bears on a unit row is read (its Delete at or after the as-of instant of at least one row
   * of the batch); one deleted before every row's as-of instant is absent for every row, so it is left out of the
   * child history's key set and shapes neither its history start nor its continuity counts.
   */
  private async childIndex(source: WindowedAggregateSource, ownerKeys: readonly string[], input: AsOfAssemblyInput): Promise<ChildRowsRead> {
    const child = input.Metadata.Entity(source.childEntity);
    if (!child) throw new AssemblyRefused({ kind: 'unresolved-column', entity: source.childEntity, field: '*' });
    const hasCreatedAt = AsOfFeatureAssembler.hasField(child, '__mj_CreatedAt');
    const fields = [
      child.PrimaryKey, source.foreignKey, source.dateField, source.endDateField, source.voidedAtField, source.valueField, ...source.filter.map((f) => f.field),
      AsOfFeatureAssembler.hasField(child, '__mj_UpdatedAt') ? '__mj_UpdatedAt' : null, hasCreatedAt ? '__mj_CreatedAt' : null,
    ].filter((f): f is string => !!f);
    const read = await CompleteReader.ReadCompletely(input.DataAccess, { EntityName: child.Name, KeyField: child.PrimaryKey, Fields: [...new Set(fields)] }, input.Read);
    if (read.Status === 'refused') throw new AssemblyRefused(read.Refusal);
    const keyOf = (r: SourceRow): string => String(r[child.PrimaryKey]);
    const present = new Set(read.Rows.map((r) => keyOf(r).toLowerCase()));
    const earliest = AsOfFeatureAssembler.earliestAsOf(input.Rows);
    const deleted = child.TrackRecordChanges && ownerKeys.length > 0
      ? (await input.History.LoadDeletedChildren(child, source.foreignKey, ownerKeys)).filter((d) => !present.has(d.Key) && d.ChangedAt.getTime() >= earliest)
      : [];
    const rowsRead = [...read.Rows, ...deleted.map((d) => AsOfFeatureAssembler.recordedChildRow(child, d.Key, d.Row))];
    return {
      Child: child,
      Index: WindowedAggregates.BuildChildRowIndex(rowsRead, source, child.PrimaryKey),
      Keys: rowsRead.map(keyOf),
      CreatedAt: new Map(hasCreatedAt ? rowsRead.map((r) => [keyOf(r).toLowerCase(), r.__mj_CreatedAt] as const) : []),
      DeletedAt: new Map(deleted.map((d) => [d.Key, d.ChangedAt] as const)),
    };
  }

  /** The earliest as-of instant of the rows, in epoch milliseconds (positive infinity for no rows). */
  private static earliestAsOf(rows: readonly AssemblyRowRef[]): number {
    return rows.reduce((min, row) => Math.min(min, AsOfFeatureAssembler.asOfInstant(row.DecisionDate).getTime()), Number.POSITIVE_INFINITY);
  }

  /** A child as a Delete row recorded it, as a stored row: the row's fields, keyed by `key` when the row omits the key. */
  private static recordedChildRow(child: AssemblyEntityInfo, key: string, recordedRow: ReadonlyMap<string, CellValue>): SourceRow {
    const row: SourceRow = {};
    for (const [f, v] of recordedRow) row[f] = v;
    const recorded = row[child.PrimaryKey];
    if (recorded === null || recorded === undefined) row[child.PrimaryKey] = key;
    return row;
  }

  /**
   * A windowed aggregate's source version: the sha-256 of the contributing rows, `ID:updatedAt` per row (or the ID
   * alone when the row has no update time), sorted, one per line. The one rule for the version, so a reader that
   * rebuilds the contributor set can check a stored version against it.
   */
  public static ContributorsVersion(contributors: readonly ChildRow[]): string {
    const lines = contributors.map((c) => (c.UpdatedAt ? `${c.Id}:${c.UpdatedAt}` : c.Id)).sort();
    return createHash('sha256').update(lines.join('\n')).digest('hex');
  }

  /** The per-column version summary stored on the snapshot (per-value versions are in the provenance file). */
  private static columnVersion(spec: FeatureColumnSpec, input: AsOfAssemblyInput, state: AssemblyState): string {
    const s = spec.source;
    switch (s.kind) {
      case 'record-changes': return `history-start:${state.Coverage.get(`${s.entity}|${s.field}`)?.historyStart || 'none'}`;
      case 'immutable-field': return 'immutable-after-create';
      case 'windowed-aggregate': return `window:${s.windowDays === null ? 'all' : s.windowDays};aggregate:${s.aggregate}`;
      case 'series': return `labelVersion:${input.Unit.label.labelVersion}`;
      case 'feature-value': return s.pin ? FeatureValuePins.VersionOf(s.pin) : 'unpinned';
    }
  }

  private static describeSource(spec: FeatureColumnSpec): string {
    const s = spec.source;
    switch (s.kind) {
      case 'immutable-field':
      case 'record-changes': return `${s.entity}.${s.field}`;
      case 'windowed-aggregate': return `${s.childEntity}.${s.valueField || s.dateField}`;
      case 'series': return `series.${s.feature.kind}[${s.feature.index}]`;
      case 'feature-value': return `feature-value.${s.featureName}`;
    }
  }

  /** `<entity>/<lower-cased key>/<field>`: the record and field a value was read from. */
  private static fieldRef(entity: AssemblyEntityInfo, key: string | null, field: string): string {
    return `${entity.Name}/${(key || '').toLowerCase()}/${field}`;
  }

  private static hasField(entity: AssemblyEntityInfo, name: string): boolean {
    return entity.Fields.some((f) => f.Name === name);
  }

  /** A stored timestamp as an instant; an absent or unparseable one is null. */
  private static instantOf(value: CellValue): Date | null {
    const d = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null;
    return d === null || Number.isNaN(d.getTime()) ? null : d;
  }

  /** A stored timestamp as an ISO instant; an absent one is ''. */
  private static isoOf(value: CellValue): string {
    if (value instanceof Date) return value.toISOString();
    return value === null || value === undefined ? '' : String(value);
  }

  /** The decision's UTC day; an invalid decision date is a caller defect, not a refusal. */
  private static decisionDay(decision: Date): Date {
    const day = UtcDay.ToUtcDay(decision);
    if (day === null) throw new Error('As-of assembly: a row has an invalid decision date');
    return day;
  }

  /** The start of the day after the decision day: anything strictly before it was known on the decision day. */
  private static asOfInstant(decision: Date): Date {
    return UtcDay.AddUtcDays(AsOfFeatureAssembler.decisionDay(decision), 1);
  }
}
