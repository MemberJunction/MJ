import { describe, expect, it } from 'vitest';
import { FieldFormatterEngine } from '@memberjunction/display-core';
import { InferSQLFieldFormat } from '../schema/sql-type-mapping.util.js';
import { AnalyzeDatasetGrain } from '../interoperability/dataset-grain.analyzer.js';
import type { IMJDatasetSchema } from '../schema/mj-dataset-schema.js';

describe('InferSQLFieldFormat whole-token hardening (Course Enrollment Summary regressions)', () => {
  it('formats all 13 reproduced false-positive columns accurately', () => {
    const cases: Array<{ Name: string; SqlType: string; Value: number; Expected: string; IsSummary?: boolean; IsFK?: boolean }> = [
      { Name: 'CourseYear', SqlType: 'int', Value: 2025, Expected: '2025' },
      { Name: 'DurationWeeks', SqlType: 'int', Value: 10, Expected: '10' },
      { Name: 'TotalEnrollments', SqlType: 'int', Value: 96, Expected: '96', IsSummary: true },
      { Name: 'TotalCount', SqlType: 'int', Value: 42, Expected: '42', IsSummary: true },
      { Name: 'RegistrationCount', SqlType: 'int', Value: 42, Expected: '42' },
      { Name: 'ConfigurationCount', SqlType: 'int', Value: 3, Expected: '3' },
      { Name: 'StrategyCount', SqlType: 'int', Value: 4, Expected: '4' },
      { Name: 'IterationNumber', SqlType: 'int', Value: 3, Expected: '3' },
      { Name: 'HourlyRate', SqlType: 'decimal', Value: 45, Expected: '45.00' },
      { Name: 'BudgetYear', SqlType: 'int', Value: 2025, Expected: '2025' },
      { Name: 'CostCenterNumber', SqlType: 'int', Value: 310, Expected: '310' },
      { Name: 'SalaryGrade', SqlType: 'int', Value: 7, Expected: '7' },
      { Name: 'PriceTier', SqlType: 'int', Value: 2, Expected: '2' },
      { Name: 'TotalHours', SqlType: 'int', Value: 12, Expected: '12' },
      { Name: 'ZipCode', SqlType: 'int', Value: 90210, Expected: '90210' },
      { Name: 'Port', SqlType: 'int', Value: 8080, Expected: '8080' },
      { Name: 'CustomerID', SqlType: 'int', Value: 12345, Expected: '12345', IsFK: true },
      // Positive currency & percent cases
      { Name: 'TotalAmount', SqlType: 'decimal', Value: 125.5, Expected: '$125.50' },
      { Name: 'DiscountPercent', SqlType: 'decimal', Value: 15, Expected: '15.0%' },
    ];

    for (const c of cases) {
      const fmt = InferSQLFieldFormat(c.SqlType, 'number', c.Name, false, undefined, {
        IsSummary: c.IsSummary,
        IsForeignKey: c.IsFK,
      });
      const rendered = fmt
        ? FieldFormatterEngine.FormatWithSpec(c.Value, fmt)
        : FieldFormatterEngine.FormatDisplayValue(c.Value, { Name: c.Name, DataType: 'number' });
      expect(rendered, `${c.Name} (${c.SqlType}, ${c.Value})`).toBe(c.Expected);
    }
  });

  it('recognizes PascalCase CourseYear and OrderMonth in DatasetGrainAnalyzer', () => {
    const schema: IMJDatasetSchema = {
      Name: 'Course Enrollment Summary',
      DisplayName: 'Course Enrollment Summary',
      SourceKind: 'query',
      Fields: [
        { Name: 'CourseYear', DisplayName: 'Course Year', DataType: 'number', Sequence: 1 },
        { Name: 'OrderMonth', DisplayName: 'Order Month', DataType: 'string', Sequence: 2 },
        { Name: 'TotalEnrollments', DisplayName: 'Total Enrollments', DataType: 'number', IsAggregate: true, Sequence: 3 },
      ],
    };
    const analysis = AnalyzeDatasetGrain(schema);
    const yearDim = analysis.Dimensions.find((d) => d.FieldName === 'CourseYear');
    const monthDim = analysis.Dimensions.find((d) => d.FieldName === 'OrderMonth');
    expect(yearDim?.DetectedDateBucket).toBe('year');
    expect(monthDim?.DetectedDateBucket).toBe('month');
  });

  it('R2-L2-H1 & L1: omits percent Scale when unsampled so 0.15 renders as 15.0%, and rejects cyclic DayOfWeek/HourOfDay/constructor in grain analyzer', async () => {
    const unsampledPct = InferSQLFieldFormat('decimal', 'number', 'MarginPct', false);
    expect(unsampledPct?.Kind).toBe('percent');
    expect(unsampledPct?.Scale).toBeUndefined();
    expect(FieldFormatterEngine.FormatWithSpec(0.15, unsampledPct!)).toBe('15.0%');

    const unsampledRate = InferSQLFieldFormat('decimal', 'number', 'CompletionRate', false);
    expect(unsampledRate?.Kind).toBe('percent');

    // Int bare `Total` (e.g. MJ: ML Scoring Runs.Total) stays integer; decimal bare `Total` is currency
    expect(InferSQLFieldFormat('int', 'number', 'Total', false)?.Kind).toBe('integer');
    expect(InferSQLFieldFormat('decimal', 'number', 'Total', false)?.Kind).toBe('currency');

    // Association pricing `*Rate` columns must NOT format as percent
    expect(InferSQLFieldFormat('decimal', 'number', 'MemberRate', false)?.Kind).toBe('decimal');
    expect(InferSQLFieldFormat('decimal', 'number', 'EarlyBirdRate', false, undefined, { SampleValues: [95, 150] })?.Kind).toBe('decimal');

    const cyclicSchema: IMJDatasetSchema = {
      Name: 'Calendar Stats',
      DisplayName: 'Calendar Stats',
      SourceKind: 'query',
      Fields: [
        { Name: 'DayOfWeek', DisplayName: 'Day Of Week', DataType: 'number', Sequence: 1 },
        { Name: 'HourOfDay', DisplayName: 'Hour Of Day', DataType: 'number', Sequence: 2 },
        { Name: 'DayOfMonth', DisplayName: 'Day Of Month', DataType: 'number', Sequence: 3 },
        { Name: 'MonthOfYear', DisplayName: 'Month Of Year', DataType: 'number', Sequence: 4 },
        { Name: 'constructor', DisplayName: 'Constructor', DataType: 'string', Sequence: 5 },
      ],
    };
    const grain = AnalyzeDatasetGrain(cyclicSchema);
    for (const dim of grain.Dimensions) {
      expect(dim.DetectedDateBucket ?? null, dim.FieldName).toBeNull();
    }

    const { CompileViewFilterBindings } = await import('../interoperability/target-binding.compiler.js');
    const flsBlocked = CompileViewFilterBindings(
      {
        id: 'rel-1',
        type: 'related-view',
        title: 'Orders',
        entityName: 'Orders',
        keyBindings: [{ parentField: 'SecretTenantID', childField: 'TenantID' }],
      },
      { ID: '1', SecretTenantID: 't-1' },
      { DeniedFieldNames: new Set(['SecretTenantID']) },
    );
    expect(flsBlocked.Ok).toBe(false);
    if (!flsBlocked.Ok) {
      expect(flsBlocked.Reason).toBe('fls-denied');
    }
  });
});
