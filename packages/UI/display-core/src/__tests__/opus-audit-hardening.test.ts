import { describe, expect, it } from 'vitest';
import {
  ResolveSmartDisplayDefaults,
  EscapeCsvCell,
  EscapeTsvCell,
  ExportRecordsToCsv,
  ExportRecordsToTsv,
  FieldFormatterEngine,
  GridFormattingEngine,
  InferDatasetSchema,
  InferFieldSemanticRole,
  InferPercentScaleFromSamples,
  IsCurrencyFieldName,
  IsNonGroupedIntegerFieldName,
  IsPercentFieldName,
  TokenizeFieldName,
  TryBuildChildFilterClause,
  TryBuildRowFilterBindingsClause,
} from '../index.js';

describe('Field name token classifier & formatting hardening', () => {
  it('tokenizes PascalCase, camelCase, acronyms, and snake_case cleanly', () => {
    expect(TokenizeFieldName('DurationWeeks')).toEqual(['duration', 'weeks']);
    expect(TokenizeFieldName('TotalEnrollments')).toEqual(['total', 'enrollments']);
    expect(TokenizeFieldName('CourseYear')).toEqual(['course', 'year']);
    expect(TokenizeFieldName('CustomerID')).toEqual(['customer', 'id']);
    expect(TokenizeFieldName('total_amount_usd')).toEqual(['total', 'amount', 'usd']);
  });

  it('eliminates false-positive currency and percent classification across common column names', () => {
    const nonCurrencyNonPercent = [
      'DurationWeeks',
      'TotalEnrollments',
      'TotalCount',
      'RegistrationCount',
      'ConfigurationCount',
      'StrategyCount',
      'IterationNumber',
      'HourlyRate',
      'BudgetYear',
      'CostCenterNumber',
      'SalaryGrade',
      'PriceTier',
      'TotalHours',
      'CourseYear',
      'ZipCode',
      'Port',
      'CustomerID',
    ];
    for (const name of nonCurrencyNonPercent) {
      expect(IsCurrencyFieldName(name), `${name} must NOT be currency`).toBe(false);
      expect(IsPercentFieldName(name), `${name} must NOT be percent`).toBe(false);
    }

    for (const name of ['TotalAmount', 'UnitPrice', 'Revenue', 'AnnualBudget', 'Salary', 'LineCost', 'Balance']) {
      expect(IsCurrencyFieldName(name), `${name} should be currency`).toBe(true);
    }

    for (const name of ['DiscountPercent', 'CompletionPct', 'WinRatio', 'GrossMargin']) {
      expect(IsPercentFieldName(name), `${name} should be percent`).toBe(true);
    }
    expect(IsPercentFieldName('ConversionRate', { SampleMaxAbs: 0.42 })).toBe(true);
    expect(IsPercentFieldName('HourlyRate', { SampleMaxAbs: 45 })).toBe(false);
  });

  it('formats CourseYear, ZipCode, Port, CustomerID without thousands separators', () => {
    for (const name of ['CourseYear', 'FiscalYear', 'ZipCode', 'Port', 'CustomerID']) {
      expect(IsNonGroupedIntegerFieldName(name), `${name} should be non-grouped integer`).toBe(true);
    }
    expect(FieldFormatterEngine.FormatWithSpec(2025, { Kind: 'integer', UseGrouping: false })).toBe('2025');
    expect(FieldFormatterEngine.FormatDisplayValue(2025, { Name: 'CourseYear', DataType: 'number' })).toBe('2025');
    expect(FieldFormatterEngine.FormatDisplayValue(90210, { Name: 'ZipCode', DataType: 'number' })).toBe('90210');
    expect(FieldFormatterEngine.FormatDisplayValue(96, { Name: 'TotalEnrollments', DataType: 'number' })).toBe('96');
  });

  it('keeps percent scale consistent across a column (no per-value >1 flip)', () => {
    expect(InferPercentScaleFromSamples([0.9, 1.0, 1.5, 2.0])).toBe('whole');
    expect(InferPercentScaleFromSamples([0.15, 0.5, 1.0])).toBe('fraction');

    const wholeSpec = { Kind: 'percent' as const, Decimals: 1, Scale: 'whole' as const };
    expect(FieldFormatterEngine.FormatWithSpec(1.0, wholeSpec)).toBe('1.0%');
    expect(FieldFormatterEngine.FormatWithSpec(1.5, wholeSpec)).toBe('1.5%');

    const fracSpec = { Kind: 'percent' as const, Decimals: 1, Scale: 'fraction' as const };
    expect(FieldFormatterEngine.FormatWithSpec(0.5, fracSpec)).toBe('50.0%');
    expect(FieldFormatterEngine.FormatWithSpec(1.0, fracSpec)).toBe('100.0%');
  });

  it('handles unknown FormatWithSpec Kind, custom duration Unit, and negative compact currency', () => {
    expect(
      FieldFormatterEngine.FormatWithSpec(42, { Kind: 'unknown_kind' as unknown as 'integer' }),
    ).toBe('42');
    expect(FieldFormatterEngine.FormatWithSpec(10, { Kind: 'duration', Unit: 'w' })).toBe('10w');
    expect(FieldFormatterEngine.FormatCompactNumber(-2_500_000, 'TotalAmount')).toBe('-2.5M');
    expect(FieldFormatterEngine.FormatCompactNumber(-500, 'TotalAmount')).toBe('-$500');
  });

  it('uses whole tokens for start-date / end-date semantic roles and skips non-aggregatable measures', () => {
    expect(InferFieldSemanticRole('AttendanceDate', 'date')).toBeUndefined();
    expect(InferFieldSemanticRole('CalendarDate', 'date')).toBeUndefined();
    expect(InferFieldSemanticRole('VendorDate', 'date')).toBeUndefined();
    expect(InferFieldSemanticRole('EndDate', 'date')).toBe('end-date');
    expect(InferFieldSemanticRole('DueDate', 'date')).toBe('end-date');
    expect(InferFieldSemanticRole('StartDate', 'date')).toBe('start-date');

    const schema = InferDatasetSchema([
      { Name: 'A', CustomerID: 101, TotalAmount: 500 },
      { Name: 'B', CustomerID: 102, TotalAmount: 750 },
    ]);
    const cidField = schema.Fields.find((f) => f.Name === 'CustomerID')!;
    cidField.Capabilities = { ...cidField.Capabilities, Aggregatable: false };
    const defaults = ResolveSmartDisplayDefaults(schema);
    expect(defaults.ChartMeasureField).toBe('TotalAmount');
    expect(defaults.RankedMeasureFields.find((c) => c.Field.Name === 'CustomerID')?.Tier).toBe('penalized');
  });
});

describe('Canonical CSV/TSV export & master-detail SQL hardening', () => {
  it('neutralizes spreadsheet formula strings while keeping negative numbers numeric in CSV & TSV', () => {
    expect(EscapeCsvCell(-5)).toBe('-5');
    expect(EscapeTsvCell(-5)).toBe('-5');
    expect(EscapeCsvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(EscapeTsvCell('=SUM(A1:A5)')).toBe("'=SUM(A1:A5)");

    const csv = ExportRecordsToCsv([{ Name: '=CMD()', Delta: -12.5 }], ['Name', 'Delta']);
    expect(csv).toBe("Name,Delta\n'=CMD(),-12.5");

    const tsv = GridFormattingEngine.FormatRangeAsTsv([{ Name: '+1+1', Delta: -3 }], ['Name', 'Delta'], true);
    expect(tsv).toBe("Name\tDelta\n'+1+1\t-3");
    expect(ExportRecordsToTsv([{ Name: '@evil', Delta: -3 }], ['Name', 'Delta'], true)).toBe("Name\tDelta\n'@evil\t-3");
  });

  it('formats Date scalar literals as ISO-8601 and enforces DeniedParentFields on composite keyBindings', () => {
    const dt = new Date('2026-06-15T12:30:00.000Z');
    const binding = TryBuildRowFilterBindingsClause(
      [{ targetField: 'OrderDate', op: 'gte', source: 'parent-field', parentField: 'StartDate' }],
      { StartDate: dt },
      'sqlserver',
    );
    expect(binding.Ok).toBe(true);
    if (binding.Ok) {
      expect(binding.Clause).toContain("'2026-06-15T12:30:00.000Z'");
    }

    const denied = TryBuildChildFilterClause(
      {
        id: 'p1',
        type: 'related-view',
        title: 'Composite',
        entityName: 'Orders',
        keyBindings: [{ parentField: 'SecretKey', childField: 'TenantKey' }],
      },
      { SecretKey: 'top-secret' },
      'sqlserver',
      'ID',
      { DeniedParentFields: ['SecretKey'] },
    );
    expect(denied.Ok).toBe(false);
  });

  it('R2-L2: handles unsampled percent fractions, StartedAt/EndedAt roles, money totals/per-unit/dues/digits, and 10 --mj-viz tokens', async () => {
    // Unsampled percent fraction (0.15) renders as 15% (not 0.2%)
    expect(FieldFormatterEngine.FormatWithSpec(0.15, { Kind: 'percent' })).toBe('15%');
    expect(FieldFormatterEngine.FormatWithSpec(85, { Kind: 'percent' })).toBe('85%');

    // Start/End date tokens recognize MJ core entity timestamps
    const {
      InferFieldSemanticRole,
      IsCurrencyFieldName,
      IsPercentFieldName,
      IsNonGroupedIntegerFieldName,
      CLUSTER_PALETTE_TOKENS,
      ResolveSmartDisplayDefaults,
    } = await import('../index.js');

    for (const s of ['StartedAt', 'StartsAt', 'BeganAt', 'StartDate']) {
      expect(InferFieldSemanticRole(s, 'datetime'), s).toBe('start-date');
    }
    for (const e of ['EndedAt', 'EndsAt', 'ValidTo', 'EndDate']) {
      expect(InferFieldSemanticRole(e, 'datetime'), e).toBe('end-date');
    }

    // Currency expansion + digit splitting (bare `Total` is excluded here so int counters don't turn into currency)
    for (const c of ['OrderTotal', 'GrandTotal', 'LineTotal', 'PricePerHour', 'CostPerUnit', 'RevenuePerStudent', 'AnnualDues', 'Revenue2024']) {
      expect(IsCurrencyFieldName(c), c).toBe(true);
    }
    expect(IsCurrencyFieldName('Total')).toBe(false);
    expect(IsNonGroupedIntegerFieldName('Zip5')).toBe(true);
    expect(IsNonGroupedIntegerFieldName('PriorYearEnrollments')).toBe(false);
    expect(IsNonGroupedIntegerFieldName('FiscalYearBudget')).toBe(false);
    expect(IsPercentFieldName('CompletionRate')).toBe(true);
    expect(IsPercentFieldName('HourlyRate')).toBe(false);
    expect(IsPercentFieldName('MemberRate')).toBe(false);
    expect(IsPercentFieldName('EarlyBirdRate', { SampleMaxAbs: 150 })).toBe(false);
    expect(InferFieldSemanticRole('EffectiveTo', 'datetime')).toBe('end-date');
    expect(InferFieldSemanticRole('EffectiveEndDate', 'datetime')).toBe('end-date');
    expect(InferFieldSemanticRole('PromotedToCoHostAt', 'datetime')).toBeUndefined();

    // ZipCode / PostalCode / PortNumber penalized out of recommended measures
    const ranked = ResolveSmartDisplayDefaults({
      Name: 'Locations',
      Fields: [
        { Name: 'ZipCode', DisplayName: 'Zip', DataType: 'number', Sequence: 1 },
        { Name: 'PostalCode', DisplayName: 'Postal', DataType: 'number', Sequence: 2 },
        { Name: 'PortNumber', DisplayName: 'Port', DataType: 'number', Sequence: 3 },
        { Name: 'Revenue', DisplayName: 'Revenue', DataType: 'number', Sequence: 4 },
      ],
    }).RankedMeasureFields;
    expect(ranked.find((r) => r.Field.Name === 'ZipCode')?.IsRecommended).toBe(false);
    expect(ranked.find((r) => r.Field.Name === 'PostalCode')?.IsRecommended).toBe(false);
    expect(ranked.find((r) => r.Field.Name === 'PortNumber')?.IsRecommended).toBe(false);
    expect(ranked.find((r) => r.Field.Name === 'Revenue')?.IsRecommended).toBe(true);

    // Cluster palette has 10 distinct canonical --mj-viz-* tokens
    expect(CLUSTER_PALETTE_TOKENS).toHaveLength(10);
    expect(new Set(CLUSTER_PALETTE_TOKENS).size).toBe(10);
    expect(CLUSTER_PALETTE_TOKENS.every((t) => t.startsWith('var(--mj-viz-'))).toBe(true);
  });

  it('R4-L1-M & R4-L2-L2/L3/L4: ResolveStableRowKeys emits canonical composite keys for multi-PK entities, leading Year* integers stay non-grouped, DiscountRate/EarlyBirdRate/fractional Total behave cleanly', async () => {
    const {
      ResolveStableRowKeys,
      IsNonGroupedIntegerFieldName,
      IsPercentFieldName,
      InferDatasetSchema,
    } = await import('../index.js');

    // Composite-PK entity rows produce distinct canonical `Field1|Val1||Field2|Val2` keys (never collide on OrderID=5)
    const compositeKeys = ResolveStableRowKeys(
      [
        { OrderID: 5, LineNo: 1, Qty: 2 },
        { OrderID: 5, LineNo: 2, Qty: 4 },
      ],
      {
        Name: 'OrderLines',
        KeyFields: ['OrderID', 'LineNo'],
        Fields: [
          { Name: 'OrderID', DisplayName: 'Order ID', DataType: 'number', IsKey: true, Sequence: 1 },
          { Name: 'LineNo', DisplayName: 'Line No', DataType: 'number', IsKey: true, Sequence: 2 },
          { Name: 'Qty', DisplayName: 'Qty', DataType: 'number', Sequence: 3 },
        ],
      },
      'OrderID',
    );
    expect(compositeKeys).toEqual(['OrderID|5||LineNo|1', 'OrderID|5||LineNo|2']);

    // Leading Year* metadata columns stay non-grouped while measures with Year prefix are not penalized
    expect(IsNonGroupedIntegerFieldName('YearFounded')).toBe(true);
    expect(IsNonGroupedIntegerFieldName('YearOfBirth')).toBe(true);
    expect(IsNonGroupedIntegerFieldName('YearEstablished')).toBe(true);
    expect(IsNonGroupedIntegerFieldName('YearToDateSales')).toBe(false);
    expect(IsNonGroupedIntegerFieldName('YearToDateGifts')).toBe(false);
    expect(IsNonGroupedIntegerFieldName('YearToDateDonations')).toBe(false);
    expect(IsNonGroupedIntegerFieldName('YearToDateClosed')).toBe(false);
    expect(IsNonGroupedIntegerFieldName('YearToDateOpened')).toBe(false);
    expect(IsNonGroupedIntegerFieldName('YearOfIncorporation')).toBe(true);
    expect(IsNonGroupedIntegerFieldName('YearOfGraduation')).toBe(true);
    expect(IsNonGroupedIntegerFieldName('YearOfEstablishment')).toBe(true);

    // DiscountRate / RefundRate / MemberRetentionRate / EarlyRenewalRate / GroupDiscountRate are percentages; EarlyBirdRate is NOT
    expect(IsPercentFieldName('DiscountRate')).toBe(true);
    expect(IsPercentFieldName('RefundRate')).toBe(true);
    expect(IsPercentFieldName('MemberRetentionRate')).toBe(true);
    expect(IsPercentFieldName('EarlyRenewalRate')).toBe(true);
    expect(IsPercentFieldName('GroupDiscountRate')).toBe(true);
    expect(IsPercentFieldName('EarlyBirdRate', { SampleMaxAbs: 0 })).toBe(false);

    // Sample-inferred fractional bare `Total` formats as currency; integer bare `Total` does not
    const fracSchema = InferDatasetSchema([{ Name: 'A', Total: 12.5 }, { Name: 'B', Total: 48.25 }], 'Totals');
    expect(fracSchema.Fields.find((f) => f.Name === 'Total')?.Format?.Kind).toBe('currency');
    const intSchema = InferDatasetSchema([{ Name: 'A', Total: 12 }, { Name: 'B', Total: 48 }], 'Counts');
    expect(intSchema.Fields.find((f) => f.Name === 'Total')?.Format?.Kind).not.toBe('currency');
  });
});
