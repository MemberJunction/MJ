import { describe, it, expect } from 'vitest';
import type { PredictionUnitSpec } from '@memberjunction/predictive-studio-core';
import { PredictionUnitRowReader } from '../unit-row-reader';
import { TableDataAccess } from '../../__tests__/fakes/table-data-access';
import type { SourceRow } from '../../feature-assembly/data-access';
import type { IAssemblyMetadata, AssemblyEntityInfo } from '../../feature-assembly/assembly-metadata';

const tables: Record<string, SourceRow[]> = {
  Periods: [
    // P1: next period 365 days later → renewed=1
    { ID: 'a1', PersonID: 'A', PeriodIndex: 1, OrderDate: '2022-01-10' },
    { ID: 'a2', PersonID: 'A', PeriodIndex: 2, OrderDate: '2023-01-10' },
    // a2's next period is missing → renewed=0 (window closes 2024-02-14 <= cutoff)
    // B: next period 401 days later → outside the 400-day window → 0
    { ID: 'b1', PersonID: 'B', PeriodIndex: 1, OrderDate: '2022-03-01' },
    { ID: 'b2', PersonID: 'B', PeriodIndex: 2, OrderDate: '2023-04-06' },
    // C: P2 dated on or before P1 → label known at decision → excluded
    { ID: 'c1', PersonID: 'C', PeriodIndex: 1, OrderDate: '2022-06-01' },
    { ID: 'c2', PersonID: 'C', PeriodIndex: 2, OrderDate: '2022-06-01' },
    // D: decided 2025-07-01, window would close 2026-08-05 > cutoff 2026-07-30 → censored
    { ID: 'd1', PersonID: 'D', PeriodIndex: 1, OrderDate: '2025-07-01' },
  ],
  Orders: [{ ID: 'o1', OrderDate: '2026-07-30' }, { ID: 'o2', OrderDate: '2025-01-01' }],
  People: [{ ID: 'A' }, { ID: 'B' }, { ID: 'C' }, { ID: 'D' }],
};

const field = (Name: string, TSType: 'string' | 'number' | 'Date' | 'boolean' = 'string') => ({ Name, SqlType: 'nvarchar', TSType, AllowUpdateAPI: false, IsPrimaryKey: Name === 'ID', RelatedEntity: null, IsVirtual: false });
const entities: Record<string, AssemblyEntityInfo> = {
  Periods: { ID: 'E-P', Name: 'Periods', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('PersonID'), field('PeriodIndex', 'number'), field('OrderDate', 'Date')] },
  Orders: { ID: 'E-O', Name: 'Orders', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('OrderDate', 'Date')] },
  People: { ID: 'E-PE', Name: 'People', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID')] },
};
const metadata: IAssemblyMetadata = { Entity: (n) => entities[n] || null };

const unit: PredictionUnitSpec = {
  id: 'U1', lineageRootId: 'U1', version: 1, name: 'mini renewal unit',
  rows: { kind: 'grain-x-periods', grainEntity: 'People', childEntity: 'Periods', foreignKey: 'PersonID', periodDate: 'OrderDate', filter: [] },
  label: { rule: { kind: 'next-period', periodIndexField: 'PeriodIndex', offset: 1 }, windowDays: 400, gapDays: 0, outcome: { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 }, labelVersion: 1 },
  censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'corpus-end', entity: 'Orders', field: 'OrderDate' } },
  history: { onUncoveredRow: 'refuse', externalSourceRows: 'ineligible' },
  groupKey: null, temporal: null,
  decision: { action: 'outreach', actorRole: 'team', capacityPerPeriod: null, period: 'month' },
  incumbent: { kind: 'none' }, authoredBy: { kind: 'human', userId: 'U' },
};

describe('PredictionUnitRowReader', () => {
  it('yields resolved person-periods with their labels and counts every exclusion', async () => {
    const out = await new PredictionUnitRowReader().Read(unit, { DataAccess: new TableDataAccess(tables), Metadata: metadata, Read: { mode: 'complete' }, Now: new Date('2026-10-12T00:00:00Z') });
    expect(out.Status).toBe('read');
    if (out.Status !== 'read') return;
    expect(out.Rows.map((r) => [r.RowID, r.Label])).toEqual([
      ['a1', '1'], ['b1', '0'], ['c2', '0'], ['a2', '0'], ['b2', '0'],
    ]);
    expect(out.Counts).toEqual({ rowsRead: 7, censoredRowsExcluded: 1, labelKnownRowsExcluded: 1, gapOutcomeRowsExcluded: 0, emptyLabelRowsExcluded: 0, duplicateRowsRemoved: 0, resolvedRows: 5, dataCutoff: '2026-07-30' });
    expect(out.Rows[0].EntityKey).toBe('A');
    expect(out.Rows[0].DecisionDate.toISOString()).toBe('2022-01-10T00:00:00.000Z');
  });
  it('refuses a unit whose row entity is not registered', async () => {
    const out = await new PredictionUnitRowReader().Read({ ...unit, rows: { kind: 'grain-x-periods', grainEntity: 'People', childEntity: 'Nope', foreignKey: 'PersonID', periodDate: 'OrderDate', filter: [] } }, { DataAccess: new TableDataAccess(tables), Metadata: metadata, Read: { mode: 'complete' }, Now: new Date() });
    expect(out).toEqual({ Status: 'refused', Refusal: { stage: 'unit', reason: { kind: 'unresolved-reference', entity: 'Nope', field: null } } });
  });
  it('excludes an empty-string label as unlabelled instead of keeping it as a class', async () => {
    tables.Grain = [{ ID: 'g1', D: '2020-01-01', Y: 'yes' }, { ID: 'g2', D: '2020-01-01', Y: '' }, { ID: 'g3', D: '2020-01-01', Y: 'no' }];
    entities.Grain = { ID: 'E-G', Name: 'Grain', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('D', 'Date'), field('Y')] };
    try {
      const grainUnit: PredictionUnitSpec = {
        ...unit,
        rows: { kind: 'grain', grainEntity: 'Grain', decisionDate: { kind: 'column', column: 'D' }, filter: [] },
        label: { ...unit.label, rule: { kind: 'column', column: 'Y' }, windowDays: 30, outcome: { kind: 'binary', classOrder: ['no', 'yes'], adverseIndex: 0 } },
        censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-01-01' } },
      };
      const out = await new PredictionUnitRowReader().Read(grainUnit, { DataAccess: new TableDataAccess(tables), Metadata: metadata, Read: { mode: 'complete' }, Now: new Date() });
      expect(out.Status === 'read' && out.Counts.emptyLabelRowsExcluded).toBe(1);
      expect(out.Status === 'read' && out.Rows.map((r) => r.Label)).toEqual(['yes', 'no']);
    } finally {
      delete tables.Grain;
      delete entities.Grain;
    }
  });
  it('refuses a forecast unit whose rows have no period in the Temporal Spec\'s time column, counting them, before any series is built', async () => {
    tables.Series = [{ ID: 's1', T: '2024-01-01', Y: 3 }, { ID: 's2', T: null, Y: 4 }, { ID: 's3', T: '2024-03-01', Y: 5 }];
    entities.Series = { ID: 'E-S', Name: 'Series', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('T', 'Date'), field('Y', 'number')] };
    try {
      const forecast: PredictionUnitSpec = {
        ...unit,
        rows: { kind: 'grain', grainEntity: 'Series', decisionDate: { kind: 'fixed', date: '2024-06-01' }, filter: [] },
        label: { ...unit.label, rule: { kind: 'column', column: 'Y' }, windowDays: 1, outcome: { kind: 'forecast', valueKind: 'continuous' } },
        censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-01-01' } },
        temporal: { timeColumn: 'T', horizonPeriods: 1, lags: [1], rollingWindows: [], period: 'month', seasonality: null },
      };
      const out = await new PredictionUnitRowReader().Read(forecast, { DataAccess: new TableDataAccess(tables), Metadata: metadata, Read: { mode: 'complete' }, Now: new Date() });
      expect(out).toEqual({ Status: 'refused', Refusal: { stage: 'unit', reason: { kind: 'missing-period', entity: 'Series', field: 'T', rows: 1 } } });
    } finally {
      delete tables.Series;
      delete entities.Series;
    }
  });
  it('fails on a period row with no foreign key instead of keying it as "undefined"', async () => {
    tables.Periods.push({ ID: 'x1', PeriodIndex: 1, OrderDate: '2022-02-01' });
    try {
      await expect(new PredictionUnitRowReader().Read(unit, { DataAccess: new TableDataAccess(tables), Metadata: metadata, Read: { mode: 'complete' }, Now: new Date('2026-10-12T00:00:00Z') })).rejects.toThrow();
    } finally {
      tables.Periods.pop();
    }
  });
  it('fails on a period row with no period index instead of labelling it against period 0', async () => {
    tables.Periods.push({ ID: 'x2', PersonID: 'A', OrderDate: '2022-02-01' });
    try {
      await expect(new PredictionUnitRowReader().Read(unit, { DataAccess: new TableDataAccess(tables), Metadata: metadata, Read: { mode: 'complete' }, Now: new Date('2026-10-12T00:00:00Z') })).rejects.toThrow(/PeriodIndex/);
    } finally {
      tables.Periods.pop();
    }
  });
  it('fails on a summed child-event value that is not a number instead of labelling NaN', async () => {
    tables.Grain = [{ ID: 'g1', D: '2020-01-01' }];
    tables.Gifts = [{ ID: 'e1', OwnerID: 'g1', At: '2020-01-05', Amount: '12' }, { ID: 'e2', OwnerID: 'g1', At: '2020-01-06', Amount: 'abc' }];
    entities.Grain = { ID: 'E-G', Name: 'Grain', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('D', 'Date')] };
    entities.Gifts = { ID: 'E-GF', Name: 'Gifts', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('OwnerID'), field('At', 'Date'), field('Amount', 'number')] };
    try {
      const sumUnit: PredictionUnitSpec = {
        ...unit,
        rows: { kind: 'grain', grainEntity: 'Grain', decisionDate: { kind: 'column', column: 'D' }, filter: [] },
        label: { ...unit.label, rule: { kind: 'child-event', childEntity: 'Gifts', foreignKey: 'OwnerID', dateField: 'At', aggregate: 'sum', valueField: 'Amount', ownerKeyField: null, filter: [] }, windowDays: 30, outcome: { kind: 'continuous' } },
        censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-01-01' } },
      };
      await expect(new PredictionUnitRowReader().Read(sumUnit, { DataAccess: new TableDataAccess(tables), Metadata: metadata, Read: { mode: 'complete' }, Now: new Date() })).rejects.toThrow(/Gifts\.Amount of e2 is not a number/);
    } finally {
      delete tables.Grain;
      delete tables.Gifts;
      delete entities.Grain;
      delete entities.Gifts;
    }
  });
});

describe('PredictionUnitRowReader.UnitRowRef — the one row rule training and scoring share', () => {
  it('keys a row by a Date-typed foreign key as its UTC day, exactly as the reader keys its own rows', async () => {
    const day = (person: string) => new Date(`2020-01-0${'ABCD'.indexOf(person) + 1}T00:00:00Z`);
    const dated: Record<string, SourceRow[]> = { ...tables, Periods: tables.Periods.map((r) => ({ ...r, PersonID: day(String(r.PersonID)) })) };
    const out = await new PredictionUnitRowReader().Read(unit, { DataAccess: new TableDataAccess(dated), Metadata: metadata, Read: { mode: 'complete' }, Now: new Date() });
    expect(out.Status).toBe('read');
    if (out.Status !== 'read') return;
    const a1 = out.Rows.find((r) => r.RowID === 'a1');
    expect(a1?.EntityKey).toBe('2020-01-01');
    const source = dated.Periods.find((r) => r.ID === 'a1')!;
    const ref = PredictionUnitRowReader.UnitRowRef(unit, entities.Periods, source, a1!.DecisionDate);
    expect(ref).toEqual({ RowID: a1!.RowID, EntityKey: a1!.EntityKey, DecisionDate: a1!.DecisionDate, Period: a1!.Period });
  });
});

describe('PredictionUnitRowReader — outcomes in the gap, the row filter and duplicate period indices', () => {
  const periodEntities: Record<string, AssemblyEntityInfo> = {
    Periods: { ID: 'E-P', Name: 'Periods', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('PersonID'), field('PeriodIndex', 'number'), field('OrderDate', 'Date'), field('Status')] },
    People: { ID: 'E-PE', Name: 'People', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID')] },
    Grain: { ID: 'E-G', Name: 'Grain', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('D', 'Date')] },
    Gifts: { ID: 'E-GF', Name: 'Gifts', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('OwnerID'), field('At', 'Date')] },
  };
  const periodMetadata: IAssemblyMetadata = { Entity: (n) => periodEntities[n] || null };
  const gapUnit: PredictionUnitSpec = {
    ...unit,
    label: { ...unit.label, windowDays: 90, gapDays: 14 },
    censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-01-01' } },
  };
  const readWith = (u: PredictionUnitSpec, data: Record<string, SourceRow[]>) =>
    new PredictionUnitRowReader().Read(u, { DataAccess: new TableDataAccess(data), Metadata: periodMetadata, Read: { mode: 'complete' }, Now: new Date('2026-06-01T00:00:00Z') });

  it('excludes and counts a row whose next period falls inside the gap, after the decision and on or before the window start', async () => {
    const out = await readWith(gapUnit, {
      Periods: [
        { ID: 'm1', PersonID: 'M1', PeriodIndex: 1, OrderDate: '2025-01-01', Status: 'Paid' },
        { ID: 'm2', PersonID: 'M1', PeriodIndex: 2, OrderDate: '2025-01-10', Status: 'Paid' },
        // n1's next period is exactly on the window start (decision + 14 days): still inside the gap
        { ID: 'n1', PersonID: 'N1', PeriodIndex: 1, OrderDate: '2025-01-01', Status: 'Paid' },
        { ID: 'n2', PersonID: 'N1', PeriodIndex: 2, OrderDate: '2025-01-15', Status: 'Paid' },
      ],
      People: [{ ID: 'M1' }, { ID: 'N1' }],
    });
    expect(out.Status).toBe('read');
    if (out.Status !== 'read') return;
    expect(out.Rows.map((r) => [r.RowID, r.Label])).toEqual([['m2', '0'], ['n2', '0']]);
    expect(out.Counts.gapOutcomeRowsExcluded).toBe(2);
    expect(out.Counts.labelKnownRowsExcluded).toBe(0);
  });

  it('excludes and counts a row whose child event falls inside the gap under an exists label', async () => {
    const childUnit: PredictionUnitSpec = {
      ...gapUnit,
      rows: { kind: 'grain', grainEntity: 'Grain', decisionDate: { kind: 'column', column: 'D' }, filter: [] },
      label: { ...gapUnit.label, rule: { kind: 'child-event', childEntity: 'Gifts', foreignKey: 'OwnerID', dateField: 'At', aggregate: 'exists', valueField: null, ownerKeyField: null, filter: [] }, windowDays: 30 },
    };
    const out = await readWith(childUnit, {
      Grain: [{ ID: 'g1', D: '2025-01-01' }, { ID: 'g2', D: '2025-01-01' }, { ID: 'g3', D: '2025-01-01' }],
      // g1: event in the gap (decision + 5) → excluded; g2: event in the window → 1; g3: event on the decision day → 0
      Gifts: [{ ID: 'e1', OwnerID: 'g1', At: '2025-01-06' }, { ID: 'e2', OwnerID: 'g2', At: '2025-01-20' }, { ID: 'e3', OwnerID: 'g3', At: '2025-01-01' }],
    });
    expect(out.Status).toBe('read');
    if (out.Status !== 'read') return;
    expect(out.Rows.map((r) => [r.RowID, r.Label])).toEqual([['g2', '1'], ['g3', '0']]);
    expect(out.Counts.gapOutcomeRowsExcluded).toBe(1);
  });

  describe('a count or sum label measures the window only: events inside the gap are not counted and the row is kept', () => {
    const amounts: Record<string, AssemblyEntityInfo> = {
      ...periodEntities,
      Gifts: { ID: 'E-GF', Name: 'Gifts', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('OwnerID'), field('At', 'Date'), field('Amount', 'number')] },
    };
    const volumeUnit = (aggregate: 'count' | 'sum'): PredictionUnitSpec => ({
      ...gapUnit,
      rows: { kind: 'grain', grainEntity: 'Grain', decisionDate: { kind: 'column', column: 'D' }, filter: [] },
      label: {
        ...gapUnit.label,
        rule: { kind: 'child-event', childEntity: 'Gifts', foreignKey: 'OwnerID', dateField: 'At', aggregate, valueField: aggregate === 'sum' ? 'Amount' : null, ownerKeyField: null, filter: [] },
        windowDays: 30, outcome: aggregate === 'count' ? { kind: 'count' } : { kind: 'continuous' },
      },
    });
    // Decided 2025-01-01 with a 14-day gap: the window is (2025-01-15, 2025-02-14]. h1 recurs in the gap and the window;
    // h2 has events in the gap only (one exactly on the window start); h3 has one in the window only.
    const data: Record<string, SourceRow[]> = {
      Grain: [{ ID: 'h1', D: '2025-01-01' }, { ID: 'h2', D: '2025-01-01' }, { ID: 'h3', D: '2025-01-01' }],
      Gifts: [
        { ID: 'e1', OwnerID: 'h1', At: '2025-01-05', Amount: 7 }, { ID: 'e2', OwnerID: 'h1', At: '2025-01-20', Amount: 10 }, { ID: 'e3', OwnerID: 'h1', At: '2025-02-10', Amount: 5 },
        { ID: 'e4', OwnerID: 'h2', At: '2025-01-06', Amount: 4 }, { ID: 'e5', OwnerID: 'h2', At: '2025-01-15', Amount: 3 },
        { ID: 'e6', OwnerID: 'h3', At: '2025-02-01', Amount: 9 },
      ],
    };
    const read = (u: PredictionUnitSpec) =>
      new PredictionUnitRowReader().Read(u, { DataAccess: new TableDataAccess(data), Metadata: { Entity: (n) => amounts[n] || null }, Read: { mode: 'complete' }, Now: new Date('2026-06-01T00:00:00Z') });

    it('counts the window\'s events only and keeps every row', async () => {
      const out = await read(volumeUnit('count'));
      expect(out.Status === 'read' && out.Rows.map((r) => [r.RowID, r.Label])).toEqual([['h1', 2], ['h2', 0], ['h3', 1]]);
      expect(out.Status === 'read' && out.Counts.gapOutcomeRowsExcluded).toBe(0);
    });

    it('sums the window\'s events only and keeps every row', async () => {
      const out = await read(volumeUnit('sum'));
      expect(out.Status === 'read' && out.Rows.map((r) => [r.RowID, r.Label])).toEqual([['h1', 15], ['h2', 0], ['h3', 9]]);
      expect(out.Status === 'read' && out.Counts.gapOutcomeRowsExcluded).toBe(0);
    });
  });

  it('labels from the rows the unit\'s filter keeps: a filtered-out next period is not a renewal', async () => {
    const filtered: PredictionUnitSpec = { ...unit, label: { ...unit.label, windowDays: 90 }, censoring: gapUnit.censoring, rows: { ...unit.rows, filter: [{ field: 'Status', op: 'eq', values: ['Paid'] }] } as PredictionUnitSpec['rows'] };
    const out = await readWith(filtered, {
      Periods: [
        { ID: 'k1', PersonID: 'M2', PeriodIndex: 1, OrderDate: '2025-01-01', Status: 'Paid' },
        { ID: 'k2', PersonID: 'M2', PeriodIndex: 2, OrderDate: '2025-02-01', Status: 'Cancelled' },
      ],
      People: [{ ID: 'M2' }],
    });
    expect(out.Status === 'read' && out.Rows.map((r) => [r.RowID, r.Label])).toEqual([['k1', '0']]);
  });

  it('refuses a unit with two kept rows at one (grain key, period index) instead of letting the later one decide the label', async () => {
    const out = await readWith({ ...unit, label: { ...unit.label, windowDays: 60 }, censoring: gapUnit.censoring }, {
      Periods: [
        { ID: 'j1', PersonID: 'M3', PeriodIndex: 1, OrderDate: '2025-01-01', Status: 'Paid' },
        { ID: 'j2', PersonID: 'M3', PeriodIndex: 2, OrderDate: '2025-02-01', Status: 'Paid' },
        { ID: 'j3', PersonID: 'M3', PeriodIndex: 2, OrderDate: '2025-06-01', Status: 'Cancelled' },
      ],
      People: [{ ID: 'M3' }],
    });
    expect(out).toEqual({ Status: 'refused', Refusal: { stage: 'unit', reason: { kind: 'duplicate-period-index', entity: 'Periods', field: 'PeriodIndex', entityKey: 'M3', periodIndex: 2 } } });
  });
});

describe('Task 14b: "column is set" and "column equals" labels', () => {
  const orderRows: SourceRow[] = [
    { ID: 'r1', D: '2020-01-01', ReversedOn: '2020-03-01', Status: 'Voided' },
    { ID: 'r2', D: '2020-01-01', ReversedOn: null, Status: 'Confirmed' },
    { ID: 'r3', D: '2020-01-01', ReversedOn: '', Status: null },
    { ID: 'r4', D: '2020-01-01', ReversedOn: '2020-02-01', Status: ' Voided ' },
  ];
  const orderUnit = (rule: PredictionUnitSpec['label']['rule']): PredictionUnitSpec => ({
    ...unit,
    rows: { kind: 'grain', grainEntity: 'SaleOrders', decisionDate: { kind: 'column', column: 'D' }, filter: [] },
    label: { ...unit.label, rule, windowDays: 1, outcome: { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 1 } },
    censoring: { rule: 'exclude-unresolved', cutoff: { kind: 'fixed', at: '2026-01-01' } },
  });
  const readOrders = async (rule: PredictionUnitSpec['label']['rule']): Promise<Array<[string, string | number]>> => {
    tables.SaleOrders = orderRows;
    entities.SaleOrders = { ID: 'E-S', Name: 'SaleOrders', PrimaryKey: 'ID', TrackRecordChanges: true, Fields: [field('ID'), field('D', 'Date'), field('ReversedOn', 'Date'), field('Status')] };
    try {
      const out = await new PredictionUnitRowReader().Read(orderUnit(rule), { DataAccess: new TableDataAccess(tables), Metadata: metadata, Read: { mode: 'complete' }, Now: new Date() });
      return out.Status === 'read' ? out.Rows.map((r): [string, string | number] => [r.RowID, r.Label]) : [];
    } finally {
      delete tables.SaleOrders;
      delete entities.SaleOrders;
    }
  };

  it('column-is-set labels a row "1" when the column holds a value and "0" when it is empty, keeping every row', async () => {
    expect(await readOrders({ kind: 'column-is-set', column: 'ReversedOn' })).toEqual([['r1', '1'], ['r2', '0'], ['r3', '0'], ['r4', '1']]);
  });

  it('column-equals labels a row "1" when the column holds one of the values (trimmed) and "0" otherwise, an empty cell included', async () => {
    expect(await readOrders({ kind: 'column-equals', column: 'Status', values: ['Voided'] })).toEqual([['r1', '1'], ['r2', '0'], ['r3', '0'], ['r4', '1']]);
  });

  it('refuses either rule naming a column the row entity does not have', async () => {
    expect(await readOrders({ kind: 'column-is-set', column: 'Nope' })).toEqual([]);
  });
});
