import { describe, it, expect, vi } from 'vitest';
import { PredictionUnit, type PredictionUnitSpec } from '@memberjunction/predictive-studio-core';
import { ProtocolDefaults } from '../protocol-defaults';
import { UnitYearsWorld } from '../../__tests__/fakes/unit-years-world';
import { TableDataAccess } from '../../__tests__/fakes/table-data-access';

function worldUnit(): PredictionUnitSpec {
  const parsed = PredictionUnit.ParsePredictionUnitRow(UnitYearsWorld.UnitColumns());
  if (parsed.Ok === false) throw new Error(parsed.Errors.join('; '));
  return parsed.Value;
}

/** Read deps whose every read fails the test: the branches that need no rows must never read. */
const noReads = { DataAccess: new TableDataAccess({}), Metadata: { Entity: () => { throw new Error('no read expected'); } }, Now: new Date('2026-10-12T00:00:00Z') };

describe('ProtocolDefaults', () => {
  const unit = worldUnit();

  it('gives a forecast the last rolling origins, a fixed-date grain a seeded row hash, and leaves a dated unit to its rows', () => {
    const forecast: PredictionUnitSpec = {
      ...unit, label: { ...unit.label, outcome: { kind: 'forecast', valueKind: 'continuous' } },
      temporal: { timeColumn: 'Month', horizonPeriods: 3, lags: [3], rollingWindows: [], period: 'month', seasonality: 12 },
    };
    expect(ProtocolDefaults.HoldoutWithoutRows(forecast)).toEqual({ kind: 'rolling-origin', origins: 5, horizonPeriods: 3, gapPeriods: 0, minTrainPeriods: 12, window: 'expanding' });
    const fixed: PredictionUnitSpec = { ...unit, rows: { kind: 'grain', grainEntity: 'Years', decisionDate: { kind: 'fixed', date: '2020-01-01' }, filter: [] } };
    expect(ProtocolDefaults.HoldoutWithoutRows(fixed)).toEqual({ kind: 'seeded-random', fraction: 0.25 });
    expect(ProtocolDefaults.HoldoutWithoutRows(unit)).toBeNull();
  });

  it('carves a dated unit on its decision dates at the year cutoff, reading its rows the way training does', async () => {
    const holdout = await ProtocolDefaults.DefaultHoldoutFor(unit, { DataAccess: new TableDataAccess(UnitYearsWorld.Tables()), Metadata: UnitYearsWorld.Metadata(), Now: new Date('2026-10-12T00:00:00Z') });
    // The 2024 and 2025 cycles resolve; the 2026 cycle is decided after the corpus end and is censored.
    expect(holdout).toEqual({ kind: 'date-carved', dateColumn: 'DecisionDate', cutoff: '2025-01-01', holdoutEnd: null, newEntityReport: null });
  });

  it('reads no row for a unit whose default holdout needs none', async () => {
    const fixed: PredictionUnitSpec = { ...unit, rows: { kind: 'grain', grainEntity: 'Years', decisionDate: { kind: 'fixed', date: '2020-01-01' }, filter: [] } };
    await expect(ProtocolDefaults.DefaultHoldoutFor(fixed, noReads)).resolves.toEqual({ kind: 'seeded-random', fraction: 0.25 });
  });

  it('M1 rebuild: a year cutoff that leaves no training row is refused naming the dates and the snapshot repair', async () => {
    const carve = vi.spyOn(ProtocolDefaults, 'DateCarvedHoldout').mockImplementation(() => { throw new RangeError('The cutoff would leave no training rows.'); });
    try {
      const read = ProtocolDefaults.DefaultHoldoutFor(unit, { DataAccess: new TableDataAccess(UnitYearsWorld.Tables()), Metadata: UnitYearsWorld.Metadata(), Now: new Date('2026-10-12T00:00:00Z') });
      await expect(read).rejects.toThrow(/cannot carve an out-of-time holdout: all \d+ resolved rows are decided between 2024-\d\d-\d\d and 2025-/);
    } finally {
      carve.mockRestore();
    }
    expect(ProtocolDefaults.OneYearProblem(unit, ['2026-06-20', '2026-06-20'])).toContain('all 2 resolved rows are decided on 2026-06-20');
    expect(ProtocolDefaults.OneYearProblem(unit, ['2026-06-20'])).toContain('omit DecisionDateColumn, LabelWindowDays and Censoring');
  });

  it('M1 rebuild: a unit whose read rows were all excluded names the exclusions and keeps the entity, rather than retargeting it', () => {
    const counts = { rowsRead: 2392, censoredRowsExcluded: 2021, labelKnownRowsExcluded: 0, gapOutcomeRowsExcluded: 0, emptyLabelRowsExcluded: 371, duplicateRowsRemoved: 0, resolvedRows: 0, dataCutoff: '2026-06-20' };
    const text = ProtocolDefaults.NoResolvedRowProblem(unit, counts);
    expect(text).toContain('all 2392 rows read were excluded — 2021 censored (the outcome window had not closed by the cutoff 2026-06-20), 371 with an empty label');
    expect(text).toContain('Keep the entity');
    expect(text).not.toContain('Target the entity');
  });

  it('a unit that read no row at all still names the entity as the thing to repair', () => {
    const counts = { rowsRead: 0, censoredRowsExcluded: 0, labelKnownRowsExcluded: 0, emptyLabelRowsExcluded: 0, duplicateRowsRemoved: 0, resolvedRows: 0, dataCutoff: '2026-06-20' };
    expect(ProtocolDefaults.NoResolvedRowProblem(unit, counts)).toContain('that entity holds no row whose outcome is known. Target the entity');
  });

  it('rows read but none matching the row filter names the filter', () => {
    const counts = { rowsRead: 12, censoredRowsExcluded: 0, labelKnownRowsExcluded: 0, emptyLabelRowsExcluded: 0, duplicateRowsRemoved: 0, resolvedRows: 0, dataCutoff: '2026-06-20' };
    expect(ProtocolDefaults.NoResolvedRowProblem(unit, counts)).toContain("none of the 12 rows read matches the unit's row filter");
  });

  it('takes the year cutoff that leaves at most a quarter of the dates in the holdout', () => {
    expect(ProtocolDefaults.DateCarvedHoldout(['2023-03-01', '2023-05-01', '2024-02-01', '2025-01-15'])).toEqual({ kind: 'date-carved', dateColumn: 'DecisionDate', cutoff: '2025-01-01', holdoutEnd: null, newEntityReport: null });
  });
});
