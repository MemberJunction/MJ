import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import {
  BuildDateBucketRange,
  BuildDateBucketSqlPredicate,
  ChartDateBucket,
  ChartSeriesEngine,
  FormatDateBucket,
  PivotAggregatorEngine,
} from '../index.js';

function createOrdersEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E0000901-0000-0000-0000-000000000901',
    Name: 'Orders',
    Status: 'Active',
    BaseTable: 'Order',
    BaseView: 'vwOrders',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'OrderDate', Type: 'date', AllowsNull: true, Sequence: 1 },
      { ID: 'F3', Name: 'Amount', Type: 'decimal', AllowsNull: false, Sequence: 2 },
    ],
  });
}

describe('Date-Bucket Drill-Down Helpers (viewing-core)', () => {
  describe('FormatDateBucket', () => {
    it('formats ISO strings and Date objects accurately across all 5 granularities', () => {
      const sampleIso = '2025-10-14T15:30:00.000Z'; // Tuesday, Oct 14 2025 (Monday of that week is 2025-10-13)
      const sampleDate = new Date(sampleIso);

      expect(FormatDateBucket(sampleIso, 'day', true)).toBe('2025-10-14');
      expect(FormatDateBucket(sampleIso, 'week', true)).toBe('2025-10-13');
      expect(FormatDateBucket(sampleIso, 'month', true)).toBe('2025-10');
      expect(FormatDateBucket(sampleIso, 'quarter', true)).toBe('2025-Q4');
      expect(FormatDateBucket(sampleIso, 'year', true)).toBe('2025');

      expect(FormatDateBucket(sampleDate, 'day', true)).toBe('2025-10-14');
      expect(FormatDateBucket(sampleDate, 'week', true)).toBe('2025-10-13');
      expect(FormatDateBucket(sampleDate, 'month', true)).toBe('2025-10');
      expect(FormatDateBucket(sampleDate, 'quarter', true)).toBe('2025-Q4');
      expect(FormatDateBucket(sampleDate, 'year', true)).toBe('2025');
    });

    it('maps Sunday and year-boundary dates to the Monday starting their week', () => {
      // Sunday Oct 19, 2025 -> Monday Oct 13, 2025
      expect(FormatDateBucket('2025-10-19T00:00:00.000Z', 'week', true)).toBe('2025-10-13');
      // Wednesday Jan 1, 2025 -> Monday Dec 30, 2024
      expect(FormatDateBucket('2025-01-01T00:00:00.000Z', 'week', true)).toBe('2024-12-30');
    });

    it('returns (Blank) (or custom blankLabel) for null, undefined, and empty values', () => {
      expect(FormatDateBucket(null, 'month')).toBe('(Blank)');
      expect(FormatDateBucket(undefined, 'month')).toBe('(Blank)');
      expect(FormatDateBucket('', 'month')).toBe('(Blank)');
      expect(FormatDateBucket('   ', 'month')).toBe('(Blank)');
      expect(FormatDateBucket(null, 'month', true, 'Unassigned')).toBe('Unassigned');
    });

    it('falls back to trimmed string for unparseable date values', () => {
      expect(FormatDateBucket('not-a-date', 'month')).toBe('not-a-date');
    });

    it('agrees 100% with ChartSeriesEngine.Build categories across all 5 date buckets', () => {
      const entity = createOrdersEntity();
      const records = [
        { ID: '1', OrderDate: '2025-10-03T12:00:00Z', Amount: 100 },
        { ID: '2', OrderDate: '2025-10-28T00:00:00Z', Amount: 200 },
        { ID: '3', OrderDate: '2025-11-01T00:00:00Z', Amount: 300 },
        { ID: '4', OrderDate: null, Amount: 50 },
      ];
      const buckets: ChartDateBucket[] = ['day', 'week', 'month', 'quarter', 'year'];

      for (const bucket of buckets) {
        const proj = ChartSeriesEngine.Build(
          records,
          { ChartType: 'combo', CategoryField: 'OrderDate', ValueField: 'Amount', Op: 'sum', DateBucket: bucket },
          entity
        );
        for (const cat of proj.Categories) {
          const matched = records.filter((r) => FormatDateBucket(r.OrderDate, bucket, true) === cat);
          expect(matched.length).toBeGreaterThan(0);
        }
      }
    });
  });

  describe('BuildDateBucketRange', () => {
    it('builds exact half-open [StartDate, EndExclusiveDate) bounds for year', () => {
      expect(BuildDateBucketRange('2025', 'year')).toEqual({
        StartDate: '2025-01-01',
        EndExclusiveDate: '2026-01-01',
      });
    });

    it('builds exact quarter bounds including Q4 year-rollover', () => {
      expect(BuildDateBucketRange('2025-Q1', 'quarter')).toEqual({
        StartDate: '2025-01-01',
        EndExclusiveDate: '2025-04-01',
      });
      expect(BuildDateBucketRange('2025-Q2', 'quarter')).toEqual({
        StartDate: '2025-04-01',
        EndExclusiveDate: '2025-07-01',
      });
      expect(BuildDateBucketRange('2025-Q3', 'quarter')).toEqual({
        StartDate: '2025-07-01',
        EndExclusiveDate: '2025-10-01',
      });
      expect(BuildDateBucketRange('2025-Q4', 'quarter')).toEqual({
        StartDate: '2025-10-01',
        EndExclusiveDate: '2026-01-01',
      });
    });

    it('builds exact month bounds including December year-rollover', () => {
      expect(BuildDateBucketRange('2025-10', 'month')).toEqual({
        StartDate: '2025-10-01',
        EndExclusiveDate: '2025-11-01',
      });
      expect(BuildDateBucketRange('2025-12', 'month')).toEqual({
        StartDate: '2025-12-01',
        EndExclusiveDate: '2026-01-01',
      });
      expect(BuildDateBucketRange('2025-13', 'month')).toBeNull();
    });

    it('supports both Monday YYYY-MM-DD and ISO YYYY-Www week formats cleanly', () => {
      expect(BuildDateBucketRange('2025-10-13', 'week')).toEqual({
        StartDate: '2025-10-13',
        EndExclusiveDate: '2025-10-20',
      });
      expect(BuildDateBucketRange('2025-12-29', 'week')).toEqual({
        StartDate: '2025-12-29',
        EndExclusiveDate: '2026-01-05',
      });
      // ISO week 2025-W42 starts Monday 2025-10-13
      expect(BuildDateBucketRange('2025-W42', 'week')).toEqual({
        StartDate: '2025-10-13',
        EndExclusiveDate: '2025-10-20',
      });
      // ISO week 2025-W01 starts Monday 2024-12-30
      expect(BuildDateBucketRange('2025-W01', 'week')).toEqual({
        StartDate: '2024-12-30',
        EndExclusiveDate: '2025-01-06',
      });
      // 2020 has 53 ISO weeks; 2025 has only 52
      expect(BuildDateBucketRange('2020-W53', 'week')).toEqual({
        StartDate: '2020-12-28',
        EndExclusiveDate: '2021-01-04',
      });
      expect(BuildDateBucketRange('2025-W53', 'week')).toBeNull();
    });

    it('builds exact day bounds including leap day and New Year rollover', () => {
      expect(BuildDateBucketRange('2025-10-14', 'day')).toEqual({
        StartDate: '2025-10-14',
        EndExclusiveDate: '2025-10-15',
      });
      expect(BuildDateBucketRange('2024-02-29', 'day')).toEqual({
        StartDate: '2024-02-29',
        EndExclusiveDate: '2024-03-01',
      });
      expect(BuildDateBucketRange('2025-12-31', 'day')).toEqual({
        StartDate: '2025-12-31',
        EndExclusiveDate: '2026-01-01',
      });
      expect(BuildDateBucketRange('2025-02-30', 'day')).toBeNull();
    });

    it('returns null for (Blank) and unparseable labels', () => {
      expect(BuildDateBucketRange('(Blank)', 'month')).toBeNull();
      expect(BuildDateBucketRange('', 'day')).toBeNull();
      expect(BuildDateBucketRange('invalid-label', 'quarter')).toBeNull();
      expect(BuildDateBucketRange('2025-Q5', 'quarter')).toBeNull();
    });
  });

  describe('BuildDateBucketSqlPredicate', () => {
    it('emits range SQL predicates for all 5 date buckets', () => {
      expect(BuildDateBucketSqlPredicate('OrderDate', '2025-10-14', 'day')).toBe(
        "([OrderDate] >= '2025-10-14' AND [OrderDate] < '2025-10-15')"
      );
      expect(BuildDateBucketSqlPredicate('OrderDate', '2025-10-13', 'week')).toBe(
        "([OrderDate] >= '2025-10-13' AND [OrderDate] < '2025-10-20')"
      );
      expect(BuildDateBucketSqlPredicate('OrderDate', '2025-W42', 'week')).toBe(
        "([OrderDate] >= '2025-10-13' AND [OrderDate] < '2025-10-20')"
      );
      expect(BuildDateBucketSqlPredicate('OrderDate', '2025-10', 'month')).toBe(
        "([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01')"
      );
      expect(BuildDateBucketSqlPredicate('OrderDate', '2025-12', 'month')).toBe(
        "([OrderDate] >= '2025-12-01' AND [OrderDate] < '2026-01-01')"
      );
      expect(BuildDateBucketSqlPredicate('OrderDate', '2025-Q4', 'quarter')).toBe(
        "([OrderDate] >= '2025-10-01' AND [OrderDate] < '2026-01-01')"
      );
      expect(BuildDateBucketSqlPredicate('OrderDate', '2025', 'year')).toBe(
        "([OrderDate] >= '2025-01-01' AND [OrderDate] < '2026-01-01')"
      );
    });

    it('emits [Field] IS NULL for (Blank) and safely escapes brackets/quotes on fallback', () => {
      expect(BuildDateBucketSqlPredicate('OrderDate', '(Blank)', 'month')).toBe('[OrderDate] IS NULL');
      expect(BuildDateBucketSqlPredicate('Order]Date', '(Blank)', 'month')).toBe('[Order]]Date] IS NULL');
      expect(BuildDateBucketSqlPredicate('OrderDate', "O'Brien", 'month')).toBe("[OrderDate] = 'O''Brien'");
    });
  });

  describe('P1-11: Timezone-aligned Date-Bucket Range Bounds (DateOnly true vs false across all 5 buckets)', () => {
    const boundaryTimestamps: readonly string[] = [
      // Year boundaries
      '2025-12-31T00:00:00.000Z',
      '2025-12-31T14:59:59.000Z',
      '2025-12-31T15:00:00.000Z', // Jan 1 00:00 in Asia/Tokyo
      '2025-12-31T23:30:00.000Z',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T05:30:00.000Z', // Dec 31 23:30 in America/Chicago
      '2026-01-01T06:00:00.000Z', // Jan 1 00:00 in America/Chicago
      // America/Chicago spring-forward DST day (Mar 8, 2026: 23 hours, 06:00Z .. Mar 9 05:00Z)
      '2026-03-08T05:30:00.000Z', // Mar 7 23:30 CST
      '2026-03-08T06:00:00.000Z', // Mar 8 00:00 CST
      '2026-03-08T07:59:59.000Z', // Mar 8 01:59:59 CST
      '2026-03-08T08:00:00.000Z', // Mar 8 03:00 CDT
      '2026-03-09T04:30:00.000Z', // Mar 8 23:30 CDT (Astra probe!)
      '2026-03-09T05:00:00.000Z', // Mar 9 00:00 CDT
      // Quarter boundary (Mar 31 / Apr 1)
      '2026-03-31T15:30:00.000Z', // Apr 1 00:30 JST
      '2026-04-01T04:30:00.000Z', // Mar 31 23:30 CDT
      '2026-04-01T05:00:00.000Z', // Apr 1 00:00 CDT
      // America/Chicago fall-back DST day (Nov 1, 2026: 25 hours, 05:00Z .. Nov 2 06:00Z)
      '2026-11-01T04:30:00.000Z', // Oct 31 23:30 CDT
      '2026-11-01T05:00:00.000Z', // Nov 1 00:00 CDT
      '2026-11-01T06:30:00.000Z', // Nov 1 01:30 CDT (first 01:30)
      '2026-11-01T07:30:00.000Z', // Nov 1 01:30 CST (second 01:30)
      '2026-11-02T05:30:00.000Z', // Nov 1 23:30 CST
      '2026-11-02T06:00:00.000Z', // Nov 2 00:00 CST
    ];

    const allBuckets: readonly ChartDateBucket[] = ['day', 'week', 'month', 'quarter', 'year'];

    it('has 0 mismatches between FormatDateBucket and BuildDateBucketRange across all 5 buckets for DateOnly: false in active timezone', () => {
      let mismatches = 0;

      for (const bucket of allBuckets) {
        for (const iso of boundaryTimestamps) {
          const tsMs = new Date(iso).getTime();
          const label = FormatDateBucket(iso, bucket, false);
          const range = BuildDateBucketRange(label, bucket, { DateOnly: false });
          expect(range).not.toBeNull();

          const startMs = new Date(range!.StartDate).getTime();
          const endMs = new Date(range!.EndExclusiveDate).getTime();
          if (!(tsMs >= startMs && tsMs < endMs)) {
            mismatches++;
          }

          // SQL predicate uses the exact same UTC instant bounds
          const sql = BuildDateBucketSqlPredicate('CreatedAt', label, bucket, { DateOnly: false });
          expect(sql).toBe(`([CreatedAt] >= '${range!.StartDate}' AND [CreatedAt] < '${range!.EndExclusiveDate}')`);
        }
      }

      expect(mismatches).toBe(0);
    });

    it('has 0 mismatches for DateOnly: true (UTC calendar dates) across all 5 buckets and matches PivotAggregatorEngine', () => {
      const entity = new EntityInfo({
        ID: 'E0000902-0000-0000-0000-000000000902',
        Name: 'Events',
        Status: 'Active',
        BaseTable: 'Event',
        BaseView: 'vwEvents',
        Fields: [
          { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
          { ID: 'F2', Name: 'EventDate', Type: 'date', AllowsNull: true, Sequence: 1 },
          { ID: 'F3', Name: 'OccurredAt', Type: 'datetimeoffset', AllowsNull: true, Sequence: 2 },
          { ID: 'F4', Name: 'CountVal', Type: 'int', AllowsNull: false, Sequence: 3 },
        ],
      });

      const records = boundaryTimestamps.map((iso, idx) => ({
        ID: `R-${idx}`,
        EventDate: iso.slice(0, 10),
        OccurredAt: iso,
        CountVal: 1,
      }));

      for (const bucket of allBuckets) {
        // DateOnly: true check
        for (const iso of boundaryTimestamps) {
          const bareDate = iso.slice(0, 10);
          const label = FormatDateBucket(bareDate, bucket, true);
          const range = BuildDateBucketRange(label, bucket, { DateOnly: true });
          expect(range).not.toBeNull();
          expect(bareDate >= range!.StartDate && bareDate < range!.EndExclusiveDate).toBe(true);
        }

        // PivotAggregatorEngine uses FormatDateBucket identically to ChartSeriesEngine for both date and datetimeoffset
        for (const fieldName of ['EventDate', 'OccurredAt'] as const) {
          const chartProj = ChartSeriesEngine.Build(
            records,
            { ChartType: 'bar', CategoryField: fieldName, ValueField: 'CountVal', Op: 'sum', DateBucket: bucket },
            entity
          );
          const pivotProj = PivotAggregatorEngine.Build(
            records,
            {
              RowFields: [fieldName],
              ColumnFields: [],
              Values: [{ Field: 'CountVal', Op: 'sum' }],
              DateBuckets: { [fieldName]: bucket },
            },
            entity
          );
          const pivotCategories = pivotProj.Rows.map((r) => r.RowLabels[0]).sort();
          const chartCategories = [...chartProj.Categories].sort();
          expect(pivotCategories).toEqual(chartCategories);
        }
      }
    });

    it('matches America/Chicago DST spring-forward probe 2026-03-09T04:30:00.000Z inside local 2026-03-08 bounds', () => {
      const previousTz = process.env['TZ'];
      process.env['TZ'] = 'America/Chicago';
      try {
        const probeIso = '2026-03-09T04:30:00.000Z'; // 2026-03-08 23:30 CDT
        const label = FormatDateBucket(probeIso, 'day', false);
        expect(label).toBe('2026-03-08');

        const range = BuildDateBucketRange(label, 'day', { DateOnly: false })!;
        expect(range).toEqual({
          StartDate: '2026-03-08T06:00:00.000Z',
          EndExclusiveDate: '2026-03-09T05:00:00.000Z',
        });

        const probeMs = new Date(probeIso).getTime();
        expect(probeMs).toBeGreaterThanOrEqual(new Date(range.StartDate).getTime());
        expect(probeMs).toBeLessThan(new Date(range.EndExclusiveDate).getTime());
      } finally {
        if (previousTz === undefined) {
          delete process.env['TZ'];
        } else {
          process.env['TZ'] = previousTz;
        }
      }
    });
  });
});
