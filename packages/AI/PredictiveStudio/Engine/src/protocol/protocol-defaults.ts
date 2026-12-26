/**
 * @module protocol/protocol-defaults
 *
 * The one owner of a Prediction Unit's default locked holdout and the default protocol seed. The agent builder binds a
 * default protocol with it, and the truth-suite fixtures choose their year-cutoff holdout with it, so the two never
 * derive the default differently.
 */
import {
  DEFAULT_YEAR_CUTOFF_SHARE,
  HoldoutCarve,
  PredictionUnit,
  type HoldoutSplit,
  type PredictionUnitSpec,
  type UnitResolutionCounts,
} from '@memberjunction/predictive-studio-core';
import { PredictionUnitRowReader, type UnitReadDeps } from '../prediction-unit/unit-row-reader';

/** What reading the unit's rows needs when the default holdout is carved on their decision dates. */
export type ProtocolDefaultsReadDeps = Pick<UnitReadDeps, 'DataAccess' | 'Metadata' | 'Now'>;

/** A unit's default holdout and the defaults behind it. */
export class ProtocolDefaults {
  /**
   * The snapshot repair, worded as edits a planning sub-agent can make. Its payload changes merge (`updateElements`),
   * so a key it leaves out keeps its old value: told to "omit" the decision date, the MoreCheese M4 and M6 Goal Analyst
   * re-sent the unit without it and the old date stayed. An empty name and a zero window are read as absent
   * ({@link DraftPredictionUnitAction.NormalizedProposal}), and with neither the unit's censoring falls away too.
   */
  public static readonly SNAPSHOT_REPAIR = 'set TargetDefinition.Unit.DecisionDateColumn to "" and Unit.LabelWindowDays to 0 to predict the stored ' +
    'outcome column as it stands, decided today (an empty name and a zero window are read as absent, and censoring falls away with them; ' +
    'a key left out of a payload update keeps its old value)';
  /** Rolling origins of a forecast's default holdout: the fewest the protocol rules accept. */
  public static readonly ROLLING_ORIGINS = 5;
  /** Periods every rolling origin trains on at least (one year of monthly periods). */
  public static readonly MIN_TRAIN_PERIODS = 12;
  /** The share of rows a seeded row-hash holdout puts in the holdout. */
  public static readonly SEEDED_RANDOM_FRACTION = 0.25;
  /** The protocol seed a default protocol is created with (the truth-suite fixtures' measured runs use it too). */
  public static readonly DEFAULT_SEED = 0;

  /**
   * The default holdout of a unit that needs no row read: the last rolling origins for a forecast, a seeded row hash
   * when every row shares one fixed decision date; null when the holdout is carved on the rows' decision dates.
   */
  public static HoldoutWithoutRows(unit: PredictionUnitSpec): HoldoutSplit | null {
    if (unit.label.outcome.kind === 'forecast') {
      return {
        kind: 'rolling-origin', origins: ProtocolDefaults.ROLLING_ORIGINS, horizonPeriods: unit.temporal?.horizonPeriods || 1,
        gapPeriods: 0, minTrainPeriods: ProtocolDefaults.MIN_TRAIN_PERIODS, window: 'expanding',
      };
    }
    if (unit.rows.kind === 'grain' && unit.rows.decisionDate.kind === 'fixed') {
      return { kind: 'seeded-random', fraction: ProtocolDefaults.SEEDED_RANDOM_FRACTION };
    }
    return null;
  }

  /** The date-carved holdout on the decision date at the year cutoff over the given decision dates (`yyyy-mm-dd`). */
  public static DateCarvedHoldout(decisionDates: readonly string[]): HoldoutSplit {
    return {
      kind: 'date-carved', dateColumn: 'DecisionDate', cutoff: HoldoutCarve.YearCutoff(decisionDates, DEFAULT_YEAR_CUTOFF_SHARE),
      holdoutEnd: null, newEntityReport: null,
    };
  }

  /**
   * A unit's default holdout: {@link HoldoutWithoutRows} when it needs no rows, else the year cutoff over the unit's
   * resolved decision dates, read the way training reads them.
   *
   * @throws Error naming the refusal when the unit's rows cannot be read
   */
  public static async DefaultHoldoutFor(unit: PredictionUnitSpec, deps: ProtocolDefaultsReadDeps): Promise<HoldoutSplit> {
    const fixed = ProtocolDefaults.HoldoutWithoutRows(unit);
    if (fixed !== null) return fixed;
    const read = await new PredictionUnitRowReader().Read(unit, { ...deps, Read: { mode: 'complete' } });
    if (read.Status !== 'read') throw new Error(`Prediction Unit "${unit.name}" rows could not be read to choose the holdout cutoff: ${JSON.stringify(read.Refusal)}`);
    // An empty read would reach the cutoff as "YearCutoff needs at least one date" (A7b W3, D6-T14b-13), which names nothing to repair.
    if (read.Rows.length === 0) throw new Error(ProtocolDefaults.NoResolvedRowProblem(unit, read.Counts));
    const days = read.Rows.map((r) => r.DecisionDate.toISOString().slice(0, 10));
    try {
      return ProtocolDefaults.DateCarvedHoldout(days);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      throw new Error(ProtocolDefaults.OneYearProblem(unit, days));
    }
  }

  /**
   * Why a unit resolved no row, worded as the fix. Rows were read but every one was excluded: the exclusions are named
   * with their counts, since retargeting the entity does not repair a window that has not closed by the cutoff (the
   * MoreCheese M1 rebuild switched entity on the old wording). No row was read: the entity holds none to predict.
   */
  public static NoResolvedRowProblem(unit: PredictionUnitSpec, counts: UnitResolutionCounts): string {
    const entity = PredictionUnit.UnitRowEntityName(unit.rows);
    const head = `Prediction Unit "${unit.name}" has no resolved row on ${entity}`;
    if (counts.rowsRead === 0) return `${head}: that entity holds no row whose outcome is known. Target the entity that holds the rows the request is about.`;
    const excluded = [
      counts.censoredRowsExcluded > 0 ? `${counts.censoredRowsExcluded} censored (the outcome window had not closed by the cutoff ${counts.dataCutoff})` : null,
      counts.labelKnownRowsExcluded > 0 ? `${counts.labelKnownRowsExcluded} with the outcome already known at the decision date` : null,
      (counts.gapOutcomeRowsExcluded || 0) > 0 ? `${counts.gapOutcomeRowsExcluded} with the outcome inside the label gap` : null,
      counts.emptyLabelRowsExcluded > 0 ? `${counts.emptyLabelRowsExcluded} with an empty label` : null,
    ].filter((x): x is string => x !== null);
    if (excluded.length === 0) return `${head}: none of the ${counts.rowsRead} rows read matches the unit's row filter. Widen or remove TargetDefinition.Unit.Filter.`;
    return `${head}: all ${counts.rowsRead} rows read were excluded — ${excluded.join(', ')}. ` +
      'Keep the entity; move the decision date earlier, shorten the label window or move the censoring cutoff later so outcomes close before it, ' +
      `or ${ProtocolDefaults.SNAPSHOT_REPAIR}.`;
  }

  /**
   * Why a date-carved holdout cannot be cut on the unit's decision dates, worded as the fix: the year cutoff needs
   * resolved rows dated before the 1 January it cuts at, and these all fall in the last year (one day, at the extreme).
   */
  public static OneYearProblem(unit: PredictionUnitSpec, days: readonly string[]): string {
    const sorted = [...days].sort();
    const first = sorted[0] || '';
    const last = sorted[sorted.length - 1] || '';
    const span = first === last ? `on ${first}` : `between ${first} and ${last}`;
    return `Prediction Unit "${unit.name}" cannot carve an out-of-time holdout: all ${days.length} resolved rows are decided ${span}, ` +
      'and the holdout cuts at 1 January, so no row would be left to train on. Name a decision-date column whose dates span more than one year, ' +
      `or ${ProtocolDefaults.SNAPSHOT_REPAIR}.`;
  }
}
