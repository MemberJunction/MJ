/**
 * A3 attacks 2, 3, 4 and the Action half of 6: the two draft Actions validate every name against the passed provider's
 * metadata, refuse guard fields and a label window without a censoring rule, write no row, and read development rows
 * only (`HoldoutRowsRead = 0` on every call).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunActionParams, type ActionParam, type ActionResultSimple } from '@memberjunction/actions-base';
import { EntityInfo, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { EntitiesOnlyProvider } from '@memberjunction/unit-testing';
import type { DraftRefusal, HoldoutSplit, ModelingPlanSpec, TaskType, UnitDraft } from '@memberjunction/predictive-studio-core';

import { DraftPredictionUnitAction, type DraftUnitDeps } from '../draft-prediction-unit.action';
import { DraftEvaluationProtocolAction, type DraftProtocolDeps } from '../draft-evaluation-protocol.action';
import { AgentReadScope } from '../../agent/agent-read-scope';
import { TableDataAccess } from '../../__tests__/fakes/table-data-access';
import { UnitYearsWorld } from '../../__tests__/fakes/unit-years-world';

/** The years world's entity as the provider's metadata describes it (the names the Action validates against). */
const YEARS = new EntityInfo({
  ID: '6A1D2E3F-0000-4000-8000-0000000A3401', Name: 'Years', SchemaName: 'pstest', BaseTable: 'Years', BaseView: 'vwYears',
  Fields: [
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3411', Name: 'ID', Type: 'nvarchar', Length: 50, IsPrimaryKey: true, Sequence: 1 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3412', Name: 'PersonID', Type: 'nvarchar', Length: 50, Sequence: 2 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3413', Name: 'StartDate', Type: 'date', Sequence: 3 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3414', Name: 'EventsAttended', Type: 'int', Sequence: 4 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3415', Name: 'Region', Type: 'nvarchar', Length: 50, Sequence: 5 },
    { ID: '6A1D2E3F-0000-4000-8000-0000000A3416', Name: 'Renewed', Type: 'bit', Sequence: 6 },
  ],
});
const USER = new UserInfo(null, { ID: '6A1D2E3F-0000-4000-8000-0000000A3421', Name: 'tester', Type: 'Owner' });
const NOW = new Date('2026-11-27T00:00:00Z');

/** A provider that knows only `Years`; every data operation throws, so a write would fail the test. */
function provider(): EntitiesOnlyProvider {
  return new EntitiesOnlyProvider([YEARS], USER);
}

/** The unit Action's deps over the years world: metadata from the provider, rows through the read scope. */
function unitDeps(p: IMetadataProvider = provider()): DraftUnitDeps {
  return {
    Provider: p,
    ReadDevelopmentRows: (draft) => AgentReadScope.DevelopmentRowsWith(draft, { DataAccess: new TableDataAccess(UnitYearsWorld.Tables()), Metadata: UnitYearsWorld.Metadata(), Now: NOW }),
  };
}

/** A renewal target on the years world with the Goal Analyst's unit proposal. */
function target(unit: NonNullable<ModelingPlanSpec['TargetDefinition']['Unit']>): ModelingPlanSpec['TargetDefinition'] {
  return { EntityName: 'Years', TargetVariable: 'Renewed', ProblemType: 'classification', SuccessMetric: 'AUC', Unit: unit };
}

/** A complete, valid proposal: decided 334 days after StartDate, a 31-day window, censored at the corpus end. */
const VALID_PROPOSAL: NonNullable<ModelingPlanSpec['TargetDefinition']['Unit']> = {
  DecisionDateColumn: 'StartDate', DecisionDateOffsetDays: 334, LabelWindowDays: 31, LabelGapDays: 0,
  Censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'corpus-end', entity: 'Years', field: 'StartDate' } },
  TaskType: { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 },
};

afterEach(() => vi.restoreAllMocks());

describe('A3 attack 2: a draft-unit call naming a missing field, or a date field that is not a date, is refused', () => {
  it('a decision-date column that does not exist → unresolved-reference, no draft, no row written', async () => {
    const p = provider();
    const create = vi.spyOn(p, 'GetEntityObject');
    const out = await DraftPredictionUnitAction.Draft(target({ ...VALID_PROPOSAL, DecisionDateColumn: 'RenewalDate' }), unitDeps(p));
    expect(out.Kind).toBe('refused');
    if (out.Kind !== 'refused') return;
    expect(out.Refusal).toEqual({ kind: 'unresolved-reference', references: [{ path: 'TargetDefinition.Unit.DecisionDateColumn', name: 'RenewalDate', kind: 'field' }] });
    expect(out.HoldoutRowsRead).toBe(0);
    expect(create).not.toHaveBeenCalled();
  });

  it('a decision-date column that is not a date → unresolved-reference naming it', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({ ...VALID_PROPOSAL, DecisionDateColumn: 'Region' }), unitDeps());
    expect(out.Kind === 'refused' ? out.Refusal : null).toEqual({ kind: 'unresolved-reference', references: [{ path: 'TargetDefinition.Unit.DecisionDateColumn', name: 'Region', kind: 'field' }] });
  });

  it('a grain entity or label column that does not exist → unresolved-reference', async () => {
    const out = await DraftPredictionUnitAction.Draft({ ...target(VALID_PROPOSAL), EntityName: 'Members', TargetVariable: 'Lapsed' }, unitDeps());
    expect(out.Kind === 'refused' ? out.Refusal : null).toEqual({
      kind: 'unresolved-reference',
      references: [
        { path: 'TargetDefinition.EntityName', name: 'Members', kind: 'entity' },
        { path: 'TargetDefinition.TargetVariable', name: 'Lapsed', kind: 'field' },
        // the decision-date column cannot resolve on an entity that does not exist
        { path: 'TargetDefinition.Unit.DecisionDateColumn', name: 'StartDate', kind: 'field' },
      ],
    });
  });

  it('through the Action: the refusal is the output, nothing is written to the payload, HoldoutRowsRead = 0', async () => {
    const action = new TestableUnitAction(unitDeps());
    const params = runParams([{ Name: 'TargetDefinition', Value: JSON.stringify(target({ ...VALID_PROPOSAL, DecisionDateColumn: 'RenewalDate' })), Type: 'Input' }]);
    const r = await action.Execute(params);
    expect(r.ResultCode).toBe('REFUSED');
    expect(output(params, 'UnitDraft')).toBeUndefined();
    expect(JSON.parse(String(output(params, 'Refusal')))).toMatchObject({ kind: 'unresolved-reference' });
    expect(output(params, 'HoldoutRowsRead')).toBe(0);
  });
});

describe('A3 attack 4: a unit with a label window and no censoring rule is refused', () => {
  it('LabelWindowDays > 0 and no Censoring → censoring-required', async () => {
    const { Censoring, ...noCensoring } = VALID_PROPOSAL;
    void Censoring;
    const out = await DraftPredictionUnitAction.Draft(target(noCensoring), unitDeps());
    expect(out.Kind === 'refused' ? out.Refusal : null).toEqual({ kind: 'censoring-required' });
  });

  it('an explicit null censoring rule with a window is refused the same way', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({ ...VALID_PROPOSAL, Censoring: null }), unitDeps());
    expect(out.Kind === 'refused' ? out.Refusal : null).toEqual({ kind: 'censoring-required' });
  });
});

describe('A3: a label window needs a decision date (found at runtime, 2026-11-27: every row was censored)', () => {
  it('a window with no DecisionDateColumn is refused with the fix in words, before any row is read', async () => {
    const read = vi.fn(unitDeps().ReadDevelopmentRows);
    const out = await DraftPredictionUnitAction.Draft(target({ LabelWindowDays: 31, Censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'now' } } }), { ...unitDeps(), ReadDevelopmentRows: read });
    expect(out.Kind === 'refused' ? out.Refusal.kind : out.Kind).toBe('draft-invalid');
    expect(out.Kind === 'refused' && out.Refusal.kind === 'draft-invalid' ? out.Refusal.problems[0] : '').toMatch(/DecisionDateColumn/);
    expect(read).not.toHaveBeenCalled();
  });

  it('no window and no date is a snapshot of the stored outcome, drafted with the default censoring', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({ TaskType: VALID_PROPOSAL.TaskType }), { ...unitDeps(), Today: new Date('2026-11-27T00:00:00Z') });
    expect(out.Kind === 'draft' ? out.Draft.Censoring : null).toEqual({ rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-11-28' } });
  });

  // A7b C4/N1c on eb0c1e1465 (sessions 9FE9C552, 5AD264EC): the Goal Analyst's snapshot proposals carried a censoring
  // cut at "now" (every row decided today is then unresolved: 0 rows, "seeded-random-side-empty"), or the empty and
  // zero forms of the absent members ("LabelWindowDays must be a positive integer").
  it('a snapshot proposal\'s own censoring is dropped for the default: every row is decided today', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({ TaskType: VALID_PROPOSAL.TaskType, Censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'now' } } }), { ...unitDeps(), Today: NOW });
    expect(out.Kind).toBe('draft');
    expect(out.Kind === 'draft' ? out.Draft.Censoring : null).toEqual({ rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-11-28' } });
    expect(out.Kind === 'draft' ? out.DevelopmentRows : 0).toBeGreaterThan(0);
  });

  it('empty-string and zero members of a snapshot proposal are read as absent', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({
      TaskType: VALID_PROPOSAL.TaskType, DecisionDateColumn: '', DecisionDateOffsetDays: 0, LabelWindowDays: 0, LabelGapDays: 0, GroupKey: '',
      Censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'now' } },
    }), { ...unitDeps(), Today: NOW });
    expect(out.Kind === 'refused' ? out.Refusal : out.Kind).toBe('draft');
  });

  it('a dated proposal keeps its own censoring', async () => {
    const out = await DraftPredictionUnitAction.Draft(target(VALID_PROPOSAL), unitDeps());
    expect(out.Kind === 'draft' ? out.Draft.Censoring : null).toEqual(VALID_PROPOSAL.Censoring);
  });
});

describe('Task 14c: a decision-date column empty on every row dates nothing: a windowless draft is a snapshot', () => {
  // A7b N1c Pure Noise 5 r3 (Task 14c run on 2fbacb6720, agent run 4ECF3931): the Goal Analyst named "T" as the decision
  // date of a windowless unit; T is empty on all 6000 N1c rows, so every read refused missing-decision-date until the
  // repairs ran out, and the session declined draft-invalid instead of profiling the noise and declining no-signal.
  const SNAPSHOT_WITH_DATE = { TaskType: VALID_PROPOSAL.TaskType, DecisionDateColumn: 'StartDate', Censoring: { rule: 'exclude-unresolved' as const, cutoff: { kind: 'now' as const } } };

  it('no row has a value in the column: drafted as a snapshot of the stored outcome (decided today, default censoring)', async () => {
    const counted = vi.fn(async () => 0);
    const out = await DraftPredictionUnitAction.Draft(target(SNAPSHOT_WITH_DATE), { ...unitDeps(), Today: NOW, CountDatedRows: counted });
    expect(counted).toHaveBeenCalledWith('Years', 'StartDate');
    expect(out.Kind === 'refused' ? out.Refusal : out.Kind).toBe('draft');
    expect(out.Kind === 'draft' ? out.Draft.UnitRows : null).toMatchObject({ decisionDate: { kind: 'fixed', date: '2026-11-27' } });
    expect(out.Kind === 'draft' ? out.Draft.Censoring : null).toEqual({ rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-11-28' } });
  });

  it('a column with values keeps the decision date', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({ ...SNAPSHOT_WITH_DATE, Censoring: VALID_PROPOSAL.Censoring }), { ...unitDeps(), Today: NOW, CountDatedRows: async () => 40 });
    expect(out.Kind === 'draft' ? out.Draft.UnitRows : null).toMatchObject({ decisionDate: { kind: 'column', column: 'StartDate' } });
  });

  it('a label window is never dropped for it: the window needs the date, so the count is not consulted', async () => {
    const counted = vi.fn(async () => 0);
    await DraftPredictionUnitAction.Draft(target(VALID_PROPOSAL), { ...unitDeps(), CountDatedRows: counted });
    expect(counted).not.toHaveBeenCalled();
  });
});

describe('M1 rebuild: a decision-date column holding one day on every row dates nothing', () => {
  // MoreCheese M1 fix verification (conversation 198E09FF): ReferenceDate is 2026-06-20 on all 2,392 Member Renewal
  // Signals rows; a windowed draft dated on it refused "The cutoff would leave no training rows", which names no repair.
  const SNAPSHOT_WITH_DATE = { TaskType: VALID_PROPOSAL.TaskType, DecisionDateColumn: 'StartDate', Censoring: { rule: 'exclude-unresolved' as const, cutoff: { kind: 'now' as const } } };
  const oneDay = vi.fn(async () => ({ Earliest: '2026-06-20', Latest: '2026-06-20' }));

  it('windowless: drafted as a snapshot of the stored outcome', async () => {
    const out = await DraftPredictionUnitAction.Draft(target(SNAPSHOT_WITH_DATE), { ...unitDeps(), Today: NOW, CountDatedRows: async () => 40, ReadDateRange: oneDay });
    expect(oneDay).toHaveBeenCalledWith('Years', 'StartDate');
    expect(out.Kind === 'refused' ? out.Refusal : out.Kind).toBe('draft');
    expect(out.Kind === 'draft' ? out.Draft.UnitRows : null).toMatchObject({ decisionDate: { kind: 'fixed', date: '2026-11-27' } });
  });

  it('windowed: drafted on that fixed day plus the offset, keeping the window (the date never advances)', async () => {
    const day = vi.fn(async () => ({ Earliest: '2024-01-01', Latest: '2024-01-01' }));
    const out = await DraftPredictionUnitAction.Draft(target(VALID_PROPOSAL), { ...unitDeps(), Today: NOW, ReadDateRange: day });
    expect(out.Kind === 'refused' ? out.Refusal : out.Kind).toBe('draft');
    const draft = out.Kind === 'draft' ? out.Draft : null;
    expect(draft?.UnitRows).toEqual({ kind: 'grain', grainEntity: 'Years', decisionDate: { kind: 'fixed', date: '2024-11-30' }, filter: [] });
    expect(draft?.LabelWindowDays).toBe(31);
    expect(draft?.Censoring).toEqual(VALID_PROPOSAL.Censoring);
  });

  it('dates that vary keep the decision date, windowed or not', async () => {
    const varied = async () => ({ Earliest: '2024-01-01', Latest: '2026-01-01' });
    const windowed = await DraftPredictionUnitAction.Draft(target(VALID_PROPOSAL), { ...unitDeps(), Today: NOW, ReadDateRange: varied });
    expect(windowed.Kind === 'refused' ? windowed.Refusal : windowed.Kind).toBe('draft');
    const snapshot = await DraftPredictionUnitAction.Draft(target({ ...SNAPSHOT_WITH_DATE, Censoring: VALID_PROPOSAL.Censoring }), { ...unitDeps(), Today: NOW, CountDatedRows: async () => 40, ReadDateRange: varied });
    expect(snapshot.Kind === 'draft' ? snapshot.Draft.UnitRows : null).toMatchObject({ decisionDate: { kind: 'column', column: 'StartDate' } });
  });
});

describe('M6 rebuild: a unit whose records were all created after its decision dates cannot train', () => {
  // MoreCheese M6 fix verification: 15,420 of 15,429 Order Headers rows were back-loaded at install (2026-12-15),
  // after their OrderDate-based decision days, so the as-of assembly read every feature as created-after-decision and
  // training refused empty-feature-column only after the plan was approved. The draft refuses first, naming the repair.
  const datesBy = (created: { Earliest: string; Latest: string }) => vi.fn(async (_entity: string, column: string) =>
    column === '__mj_CreatedAt' ? created : { Earliest: '2024-01-01', Latest: '2026-01-01' });

  it('refuses a dated draft when the earliest record was created after the latest decision date, naming the snapshot repair', async () => {
    const dates = datesBy({ Earliest: '2026-12-15', Latest: '2026-12-15' });
    const out = await DraftPredictionUnitAction.Draft(target(VALID_PROPOSAL), { ...unitDeps(), Today: NOW, ReadDateRange: dates });
    expect(dates).toHaveBeenCalledWith('Years', '__mj_CreatedAt');
    expect(out.Kind).toBe('refused');
    const problem = out.Kind === 'refused' && out.Refusal.kind === 'draft-invalid' ? out.Refusal.problems.join(' ') : '';
    expect(problem).toContain('every Years record was created on or after 2026-12-15, after the latest decision date');
    expect(problem).toContain('Keep the entity; set TargetDefinition.Unit.DecisionDateColumn to "" and Unit.LabelWindowDays to 0');
    expect(problem).toContain('or name a decision date on or after 2026-12-15.');
  });

  it('the repair the refusal names, applied as a merging payload update, drafts a snapshot', async () => {
    // A merging update keeps every key it leaves out (MoreCheese M4/M6: "omit" left the old date in place), so the
    // repair is worded as values: an empty column name and a zero window, which the draft reads as absent.
    const repaired = { ...VALID_PROPOSAL, DecisionDateColumn: '', LabelWindowDays: 0 };
    // Every record entered today (NOW, 2026-11-27): after every dated decision, but not after a snapshot decided today.
    const dates = datesBy({ Earliest: '2026-11-27', Latest: '2026-11-27' });
    const out = await DraftPredictionUnitAction.Draft(target(repaired), { ...unitDeps(), Today: NOW, CountDatedRows: async () => 40, ReadDateRange: dates });
    expect(out.Kind === 'refused' ? out.Refusal : out.Kind).toBe('draft');
    const draft = out.Kind === 'draft' ? out.Draft : null;
    expect(draft?.UnitRows).toMatchObject({ decisionDate: { kind: 'fixed', date: '2026-11-27' } });
  });

  it('drafts when some record was created on or before the latest decision date', async () => {
    const out = await DraftPredictionUnitAction.Draft(target(VALID_PROPOSAL), { ...unitDeps(), Today: NOW, ReadDateRange: datesBy({ Earliest: '2020-01-01', Latest: '2026-12-15' }) });
    expect(out.Kind === 'refused' ? out.Refusal : out.Kind).toBe('draft');
  });

  it('passes when the creation range cannot be read', async () => {
    const dates = vi.fn(async (_entity: string, column: string) => (column === '__mj_CreatedAt' ? null : { Earliest: '2024-01-01', Latest: '2026-01-01' }));
    const out = await DraftPredictionUnitAction.Draft(target(VALID_PROPOSAL), { ...unitDeps(), Today: NOW, ReadDateRange: dates });
    expect(out.Kind === 'refused' ? out.Refusal : out.Kind).toBe('draft');
  });
});

describe('M1 rebuild: a unit on an untracked entity decided in the past cannot train', () => {
  // MoreCheese M1 fix verification: Member Renewal Signals is a virtual entity with no Record Changes, and the plan
  // dated it on ReferenceDate (2026-06-20 on every row) with a 30-day window. Training read each feature as of that day,
  // left all 2,021 rows out as uncovered and refused only after approval. The draft refuses first, naming the repair.
  const decidedRow = (d: string, i: number) => ({ RowID: `r${i}`, EntityKey: `r${i}`, DecisionDate: new Date(`${d}T00:00:00.000Z`), Period: null, WindowEnd: new Date(`${d}T00:00:00.000Z`), GroupKey: `r${i}`, Label: '1', Source: {} });
  const decided = (...days: string[]) => days.map(decidedRow);
  const signals = { Name: 'MoreCheese: Member Renewal Signals', TrackRecordChanges: false };

  it('refuses when the entity declares no change tracking and every row is decided before today, naming the snapshot repair', () => {
    const problem = DraftPredictionUnitAction.UntrackedPastDecisionProblem(signals, decided('2026-06-20', '2026-06-20'), NOW);
    expect(problem).toContain('MoreCheese: Member Renewal Signals does not track Record Changes and every field of it can change, so what its fields held on the unit\'s decision dates (the latest 2026-06-20, before today 2026-11-27) cannot be known');
    expect(problem).toContain('Keep the entity; set TargetDefinition.Unit.DecisionDateColumn to "" and Unit.LabelWindowDays to 0');
  });

  it('passes a snapshot decided today, a tracked entity, and metadata that does not say', () => {
    expect(DraftPredictionUnitAction.UntrackedPastDecisionProblem(signals, decided('2026-11-27'), NOW)).toBeNull();
    expect(DraftPredictionUnitAction.UntrackedPastDecisionProblem({ ...signals, TrackRecordChanges: true }, decided('2026-06-20'), NOW)).toBeNull();
    expect(DraftPredictionUnitAction.UntrackedPastDecisionProblem({ Name: signals.Name }, decided('2026-06-20'), NOW)).toBeNull();
  });

  // Council ruinnn F-024: the check runs before features are known, so it refuses only an entity none of whose fields
  // can be read as of a past day. An immutable-after-create field (and a one-hop feature reached through one) can be.
  const field = (Name: string, AllowUpdateAPI: boolean, extra: { IsVirtual?: boolean; IsPrimaryKey?: boolean } = {}) =>
    ({ Name, AllowUpdateAPI, IsVirtual: extra.IsVirtual === true, IsPrimaryKey: extra.IsPrimaryKey === true });

  it('passes an untracked entity with an immutable-after-create field the plan can read on a past day', () => {
    const years = { Name: 'Unit Years', TrackRecordChanges: false, Fields: [field('ID', false, { IsPrimaryKey: true }), field('Region', false), field('Score', true)] };
    expect(DraftPredictionUnitAction.UntrackedPastDecisionProblem(years, decided('2026-06-20'), NOW)).toBeNull();
  });

  it('still refuses when the only immutable fields are the key, a system column, a virtual field, the label or the decision-date column', () => {
    const fields = [field('ID', false, { IsPrimaryKey: true }), field('__mj_CreatedAt', false), field('PersonName', false, { IsVirtual: true }),
      field('Renewed', false), field('ReferenceDate', false), field('DuesAmount', true)];
    const problem = DraftPredictionUnitAction.UntrackedPastDecisionProblem({ ...signals, Fields: fields }, decided('2026-06-20'), NOW, ['renewed', 'ReferenceDate']);
    expect(problem).toContain('does not track Record Changes and every field of it can change');
  });

  it('reads the latest decision date of a development read too large to spread into one call (F-021)', () => {
    const day = (i: number) => new Date(Date.UTC(2026, 0, 1) + (i % 150) * 86_400_000).toISOString().slice(0, 10);
    const rows = Array.from({ length: 200_000 }, (_, i) => decidedRow(i === 123_456 ? '2026-06-20' : day(i), i));
    expect(DraftPredictionUnitAction.LatestDecisionTime(rows)).toBe(Date.UTC(2026, 5, 20));
    const problem = DraftPredictionUnitAction.UntrackedPastDecisionProblem(signals, rows, NOW);
    expect(problem).toContain('all 200000 development rows out at training');
  });
});

describe('A3 attack 6 (Action half): a valid draft previews development rows only', () => {
  it('returns the validated UnitDraft carrying the named censoring rule, with HoldoutRowsRead = 0', async () => {
    const out = await DraftPredictionUnitAction.Draft(target(VALID_PROPOSAL), unitDeps());
    expect(out.Kind).toBe('draft');
    if (out.Kind !== 'draft') return;
    const d: UnitDraft = out.Draft;
    expect(d.Censoring).toEqual(VALID_PROPOSAL.Censoring);
    expect(d.UnitRows).toEqual({ kind: 'grain', grainEntity: 'Years', decisionDate: { kind: 'column-offset', column: 'StartDate', offsetDays: 334 }, filter: [] });
    expect(d.LabelRule).toEqual({ kind: 'column', column: 'Renewed' });
    expect(out.HoldoutRowsRead).toBe(0);
    const scope = await unitDeps().ReadDevelopmentRows(d);
    expect(scope.Status === 'read' ? out.DevelopmentRows : -1).toBe(scope.Status === 'read' ? scope.Rows.length : 0);
  });

  it('a binary task with no declared class order takes it from the development rows only', async () => {
    const { TaskType, ...noTask } = VALID_PROPOSAL;
    void TaskType;
    const out = await DraftPredictionUnitAction.Draft(target(noTask), unitDeps());
    expect(out.Kind === 'draft' ? out.Draft.TaskType.kind : out.Refusal).toBe('binary');
  });
});

/**
 * Task 14b (A7b `leaky-c4-*`, `pure-noise-n1c-*`, `leaky-field`): the Goal Analyst knew the adverse class ("1") but had
 * no field for it, so its repairs wrote shapes TaskType does not have (`{kind:"binary",adverseClass:"1"}`,
 * `"binary-classification"`, `classOrder:[0,1]`) and the session declined after two repairs. The proposal now states it
 * as `AdverseClass`, and a malformed TaskType is derived again from the development rows.
 */
describe('Task 14b: a yes/no task is drafted from the development rows and a declared adverse class', () => {
  const { TaskType: _declared, ...noTask } = VALID_PROPOSAL;
  void _declared;
  /** A TaskType as the LLM wrote it, outside the TaskType union (a test double for the stored JSON). */
  const malformed = (json: string): TaskType => JSON.parse(json) as TaskType;
  const binaryOf = (out: Awaited<ReturnType<typeof DraftPredictionUnitAction.Draft>>): TaskType | DraftRefusal => (out.Kind === 'draft' ? out.Draft.TaskType : out.Refusal);

  it('AdverseClass decides the adverse class, over the label name\'s polarity', async () => {
    expect(binaryOf(await DraftPredictionUnitAction.Draft(target({ ...noTask, AdverseClass: '1' }), unitDeps()))).toEqual({ kind: 'binary', classOrder: ['0', '1'], adverseIndex: 1 });
    expect(binaryOf(await DraftPredictionUnitAction.Draft(target({ ...noTask, AdverseClass: 0 }), unitDeps()))).toEqual({ kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 });
  });

  it('a malformed declared TaskType is derived again from the rows, keeping the adverse class it names', async () => {
    for (const json of ['{"kind":"binary","adverseClass":"1"}', '{"kind":"binary-classification","adverseClass":"1"}', '{"kind":"binary","classOrder":[0,1],"adverseIndex":1}', '{"kind":"adverse-event","adverseClass":1}']) {
      expect(binaryOf(await DraftPredictionUnitAction.Draft(target({ ...noTask, TaskType: malformed(json) }), unitDeps())), json).toEqual({ kind: 'binary', classOrder: ['0', '1'], adverseIndex: 1 });
    }
  });

  it('an AdverseClass the rows do not hold is refused with the classes they do hold', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({ ...noTask, AdverseClass: 'Yes' }), unitDeps());
    expect(out.Kind === 'refused' && out.Refusal.kind === 'draft-invalid' ? out.Refusal.problems.join(' ') : '').toContain('AdverseClass "Yes" is not one of the classes the development rows hold: "0", "1"');
  });

  it('two classes and no adverse class anywhere → refused, asking for TargetDefinition.Unit.AdverseClass by the two classes', async () => {
    const years = UnitYearsWorld.Years().map((r, i) => ({ ...r, Region: i % 2 === 0 ? 'EU' : 'US' }));
    const deps: DraftUnitDeps = { Provider: provider(), ReadDevelopmentRows: (draft) => AgentReadScope.DevelopmentRowsWith(draft, { DataAccess: new TableDataAccess(UnitYearsWorld.Tables(years)), Metadata: UnitYearsWorld.Metadata(), Now: NOW }) };
    const out = await DraftPredictionUnitAction.Draft({ ...target({ ...noTask, LabelColumn: 'Region' }), TargetVariable: 'Region' }, deps);
    expect(out.Kind === 'refused' && out.Refusal.kind === 'draft-invalid' ? out.Refusal.problems.join(' ') : '').toContain('Set TargetDefinition.Unit.AdverseClass to the adverse (bad) outcome: "EU" or "US"');
  });
});

describe('Task 14b: "predict whether X is set / equals" drafts a column-is-set / column-equals label (A7b leaky-c1-1/-3/-4)', () => {
  const { TaskType: _declared, ...noTask } = VALID_PROPOSAL;
  void _declared;
  const years = UnitYearsWorld.Years().map((r, i) => ({ ...r, Region: i % 3 === 0 ? null : r.Region }));
  const deps = (): DraftUnitDeps => ({ Provider: provider(), ReadDevelopmentRows: (draft) => AgentReadScope.DevelopmentRowsWith(draft, { DataAccess: new TableDataAccess(UnitYearsWorld.Tables(years)), Metadata: UnitYearsWorld.Metadata(), Now: NOW }) });

  it('LabelTest is-set → LabelRule column-is-set, a binary "0"/"1" task with "1" adverse, and rows labelled 0/1 (none dropped)', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({ ...noTask, LabelColumn: 'Region', LabelTest: { Kind: 'is-set' } }), deps());
    expect(out.Kind).toBe('draft');
    if (out.Kind !== 'draft') return;
    expect(out.Draft.LabelRule).toEqual({ kind: 'column-is-set', column: 'Region' });
    expect(out.Draft.TaskType).toEqual({ kind: 'binary', classOrder: ['0', '1'], adverseIndex: 1 });
    const rows = await deps().ReadDevelopmentRows(out.Draft);
    expect(rows.Status === 'read' ? [...new Set(rows.Rows.map((r) => r.Label))].sort() : []).toEqual(['0', '1']);
  });

  it('LabelTest equals → LabelRule column-equals with the values as text; AdverseClass "0" flips the adverse class', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({ ...noTask, LabelColumn: 'Region', LabelTest: { Kind: 'equals', Values: ['EU'] }, AdverseClass: '0' }), deps());
    expect(out.Kind === 'draft' ? out.Draft.LabelRule : out.Refusal).toEqual({ kind: 'column-equals', column: 'Region', values: ['EU'] });
    expect(out.Kind === 'draft' ? out.Draft.TaskType : out.Refusal).toEqual({ kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 });
  });

  it('LabelTest equals with no values is refused', async () => {
    const out = await DraftPredictionUnitAction.Draft(target({ ...noTask, LabelColumn: 'Region', LabelTest: { Kind: 'equals', Values: [] } }), deps());
    expect(out.Kind).toBe('refused');
  });
});

describe('Task 14b (A7b pure-noise-n1c-7 r1, leaky-c1-*): a classification label read raw from a float or date column is refused with the fix', () => {
  const { TaskType: _declared, ...noTask } = VALID_PROPOSAL;
  void _declared;
  const problemOf = (out: Awaited<ReturnType<typeof DraftPredictionUnitAction.Draft>>): string => (out.Kind === 'refused' && out.Refusal.kind === 'draft-invalid' ? out.Refusal.problems.join(' ') : `not refused: ${out.Kind}`);

  it('a label column holding fractional numbers (every value its own class) → draft-invalid naming the column and LabelTest', async () => {
    const years = UnitYearsWorld.Years().map((r) => ({ ...r, EventsAttended: Number(r.EventsAttended) + 0.25 }));
    const deps: DraftUnitDeps = { Provider: provider(), ReadDevelopmentRows: (draft) => AgentReadScope.DevelopmentRowsWith(draft, { DataAccess: new TableDataAccess(UnitYearsWorld.Tables(years)), Metadata: UnitYearsWorld.Metadata(), Now: NOW }) };
    const problem = problemOf(await DraftPredictionUnitAction.Draft({ ...target({ ...noTask, LabelColumn: 'EventsAttended' }), TargetVariable: 'EventsAttended' }, deps));
    expect(problem).toContain('EventsAttended holds fractional numbers');
    expect(problem).toContain('LabelTest');
  });

  it('a date label column → draft-invalid pointing at LabelTest {"Kind":"is-set"}', async () => {
    const problem = problemOf(await DraftPredictionUnitAction.Draft({ ...target({ ...noTask, LabelColumn: 'StartDate' }), TargetVariable: 'StartDate' }, unitDeps()));
    expect(problem).toContain('StartDate is a date column');
    expect(problem).toContain('{"Kind":"is-set"}');
  });

  it('the same date column under a LabelTest drafts', async () => {
    const tested = await DraftPredictionUnitAction.Draft({ ...target({ ...noTask, LabelColumn: 'StartDate', LabelTest: { Kind: 'is-set' } }), TargetVariable: 'StartDate' }, unitDeps());
    expect(tested.Kind === 'draft' ? tested.Draft.LabelRule : problemOf(tested)).toEqual({ kind: 'column-is-set', column: 'StartDate' });
  });
});

/** A unit draft of the years world for the protocol Action. */
async function yearsUnit(): Promise<UnitDraft> {
  const out = await DraftPredictionUnitAction.Draft(target(VALID_PROPOSAL), unitDeps());
  if (out.Kind !== 'draft') throw new Error(`the years unit does not draft: ${JSON.stringify(out.Refusal)}`);
  return out.Draft;
}

/** The protocol Action's deps: the default holdout, read as the builder reads it. */
function protocolDeps(): DraftProtocolDeps {
  const holdout: HoldoutSplit = { kind: 'date-carved', dateColumn: 'DecisionDate', cutoff: '2025-12-01', holdoutEnd: null, newEntityReport: null };
  return { DefaultHoldout: async () => holdout };
}

describe('A3 attack 3: a draft-protocol call that sets a guard field is refused', () => {
  const guardProposals: ReadonlyArray<readonly [string, Record<string, string | number | boolean | object>]> = [
    ['PromotionRule', { PromotionRule: { margin: 0 } }],
    ['LeakageAuditSpec', { LeakageAuditSpec: { singleFeatureHeldOutAucMax: 1 } }],
    ['Budgets', { Budgets: { maxComputeSeconds: 99999 } }],
    ['holdout policy', { holdout: { kind: 'seeded-random', fraction: 0.01 } }],
    ['promotion (stored name)', { promotion: { margin: 0 } }],
    ['guardFieldsEditableBy', { guardFieldsEditableBy: 'non-agent' }],
  ];
  for (const [label, proposal] of guardProposals) {
    it(`${label} → guard-field-edited-by-disallowed-author, no draft`, async () => {
      const out = await DraftEvaluationProtocolAction.Draft(proposal, await yearsUnit(), protocolDeps());
      expect(out.Kind).toBe('refused');
      const refusal: DraftRefusal | null = out.Kind === 'refused' ? out.Refusal : null;
      expect(refusal?.kind).toBe('guard-field-edited-by-disallowed-author');
      expect(out.HoldoutRowsRead).toBe(0);
    });
  }

  it('a guard field next to a valid member still refuses the whole call', async () => {
    const out = await DraftEvaluationProtocolAction.Draft({ seed: 7, Budgets: { maxCandidates: 500 } }, await yearsUnit(), protocolDeps());
    expect(out.Kind === 'refused' ? out.Refusal : null).toEqual({ kind: 'guard-field-edited-by-disallowed-author', fields: ['budgets'] });
  });

  it('non-guard members only → the validated ProtocolDraft carries exactly them', async () => {
    const out = await DraftEvaluationProtocolAction.Draft({ seed: 7 }, await yearsUnit(), protocolDeps());
    expect(out.Kind === 'draft' ? out.Draft : out.Refusal).toEqual({ seed: 7 });
    expect(out.HoldoutRowsRead).toBe(0);
  });

  it('through the Action: a guard field is refused in the output and no draft is returned', async () => {
    const action = new TestableProtocolAction(protocolDeps());
    const params = runParams([
      { Name: 'Protocol', Value: JSON.stringify({ PromotionRule: { margin: 0 } }), Type: 'Input' },
      { Name: 'UnitDraft', Value: JSON.stringify(await yearsUnit()), Type: 'Input' },
    ]);
    const r = await action.Execute(params);
    expect(r.ResultCode).toBe('REFUSED');
    expect(output(params, 'ProtocolDraft')).toBeUndefined();
    expect(JSON.parse(String(output(params, 'Refusal')))).toMatchObject({ kind: 'guard-field-edited-by-disallowed-author' });
    expect(output(params, 'HoldoutRowsRead')).toBe(0);
  });
});

/** The unit Action over injected deps. */
class TestableUnitAction extends DraftPredictionUnitAction {
  constructor(private readonly deps: DraftUnitDeps) {
    super();
  }
  protected override BuildDeps(): DraftUnitDeps {
    return this.deps;
  }
  public Execute(params: RunActionParams): Promise<ActionResultSimple> {
    return this.InternalRunAction(params);
  }
}

/** The protocol Action over injected deps. */
class TestableProtocolAction extends DraftEvaluationProtocolAction {
  constructor(private readonly deps: DraftProtocolDeps) {
    super();
  }
  protected override BuildDeps(): DraftProtocolDeps {
    return this.deps;
  }
  public Execute(params: RunActionParams): Promise<ActionResultSimple> {
    return this.InternalRunAction(params);
  }
}

function runParams(list: ActionParam[]): RunActionParams {
  const p = new RunActionParams();
  p.Params = list;
  p.ContextUser = USER;
  return p;
}

function output(p: RunActionParams, name: string): ActionParam['Value'] {
  return p.Params.find((x) => x.Name === name && x.Type !== 'Input')?.Value;
}
