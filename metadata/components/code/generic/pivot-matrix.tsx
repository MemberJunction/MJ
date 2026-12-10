interface NormalizedPivotValue {
  Field: string;
  Op: 'sum' | 'avg' | 'count' | 'count_distinct' | 'min' | 'max';
  Label?: string;
}

function PivotMatrix({
  records,
  entityName,
  rowFields,
  columnFields = [],
  values,
  blankLabel = '(Blank)',
  utilities,
  styles,
}: PivotMatrixProps) {
  const themeColors = styles?.colors;
  const textColor = themeColors?.text || 'var(--mj-text-primary)';
  const mutedColor = themeColors?.textSecondary || 'var(--mj-text-secondary)';
  const surfaceColor = themeColors?.surface || 'var(--mj-bg-surface)';
  const surfaceAltColor = themeColors?.surfaceHover || 'var(--mj-bg-surface-hover)';
  const borderColor = themeColors?.border || 'var(--mj-border-default)';
  const warningColor = themeColors?.warning || 'var(--mj-status-warning)';
  const warningLight = themeColors?.warningLight || 'var(--mj-status-warning-subtle)';

  const entityInfo = React.useMemo(() => {
    if (!entityName || !utilities?.md?.Entities) {
      return null;
    }
    return utilities.md.Entities.find((e) => e.Name === entityName) ?? null;
  }, [entityName, utilities]);

  const effectiveRowFields = React.useMemo(() => {
    if (Array.isArray(rowFields) && rowFields.length > 0) {
      return rowFields;
    }
    const candidate = entityInfo?.Fields.find((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_'))?.Name;
    return candidate ? [candidate] : [];
  }, [rowFields, entityInfo]);

  const effectiveValues: NormalizedPivotValue[] = React.useMemo(() => {
    if (Array.isArray(values) && values.length > 0) {
      return values.map((v) => ({
        Field: typeof v.Field === 'string' ? v.Field : '*',
        Op: v.Op === 'sum' || v.Op === 'avg' || v.Op === 'count_distinct' || v.Op === 'min' || v.Op === 'max' ? v.Op : 'count',
        Label: typeof v.Label === 'string' ? v.Label : undefined,
      }));
    }
    return [{ Field: '*', Op: 'count', Label: 'Count' }];
  }, [values]);

  const projection = React.useMemo(() => {
    if (utilities?.views?.AggregateForPivot) {
      return utilities.views.AggregateForPivot(
        records,
        {
          RowFields: effectiveRowFields,
          ColumnFields: columnFields,
          Values: effectiveValues,
          BlankLabel: blankLabel,
        },
        entityInfo,
      );
    }

    const totalMetricLabel = effectiveValues[0].Label || `${effectiveValues[0].Op}(${effectiveValues[0].Field})`;
    return {
      RowFields: effectiveRowFields,
      ColumnFields: columnFields,
      MetricLabels: [totalMetricLabel],
      ColumnKeys: ['Total'],
      ColumnHeaders: [['Total']],
      Rows: [
        {
          Key: 'all',
          RowLabels: effectiveRowFields.length > 0 ? ['All'] : ['Total'],
          Cells: { Total: { [totalMetricLabel]: records.length } },
          RowTotals: { [totalMetricLabel]: records.length },
        },
      ],
      ColumnTotals: { Total: { [totalMetricLabel]: records.length } },
      GrandTotals: { [totalMetricLabel]: records.length },
      TotalInputRecords: records.length,
      OmittedFlsFields: [] as string[],
    };
  }, [records, effectiveRowFields, columnFields, effectiveValues, blankLabel, utilities, entityInfo]);

  const formatMetric = (num: number | null | undefined): string => {
    if (num === null || num === undefined || !Number.isFinite(num)) {
      return '—';
    }
    return Number.isInteger(num) ? num.toLocaleString() : num.toLocaleString(undefined, { maximumFractionDigits: 2 });
  };

  if (records.length === 0) {
    return (
      <div
        style={{
          padding: '24px',
          textAlign: 'center',
          color: mutedColor,
          backgroundColor: surfaceColor,
          border: `1px solid ${borderColor}`,
          borderRadius: '8px',
        }}
      >
        No records available for pivot aggregation.
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }} data-testid="mj-pivot-matrix">
      {projection.OmittedFlsFields.length > 0 && (
        <div
          style={{
            padding: '8px 12px',
            backgroundColor: warningLight,
            border: `1px solid ${warningColor}`,
            borderRadius: '6px',
            fontSize: '12px',
            color: textColor,
          }}
        >
          Omitted restricted fields: {projection.OmittedFlsFields.join(', ')}
        </div>
      )}

      <div style={{ overflowX: 'auto', border: `1px solid ${borderColor}`, borderRadius: '8px' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', color: textColor }}>
          <thead>
            <tr style={{ backgroundColor: surfaceAltColor, borderBottom: `1px solid ${borderColor}` }}>
              {(projection.RowFields.length > 0 ? projection.RowFields : ['Summary']).map((rf) => (
                <th key={rf} style={{ padding: '8px 12px', textAlign: 'left', fontWeight: 600 }}>
                  {rf}
                </th>
              ))}
              {projection.ColumnKeys.map((colKey, colIdx) =>
                projection.MetricLabels.map((metricLabel) => (
                  <th
                    key={`${colKey}::${metricLabel}`}
                    style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 600 }}
                  >
                    {projection.ColumnFields.length > 0
                      ? `${projection.ColumnHeaders[colIdx]?.join(' / ') || colKey} · ${metricLabel}`
                      : metricLabel}
                  </th>
                )),
              )}
              {projection.ColumnFields.length > 0 &&
                projection.MetricLabels.map((metricLabel) => (
                  <th
                    key={`total::${metricLabel}`}
                    style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700 }}
                  >
                    Row Total ({metricLabel})
                  </th>
                ))}
            </tr>
          </thead>
          <tbody>
            {projection.Rows.map((row) => (
              <tr key={row.Key} style={{ borderBottom: `1px solid ${borderColor}`, backgroundColor: surfaceColor }}>
                {row.RowLabels.map((label, idx) => (
                  <td key={idx} style={{ padding: '8px 12px', fontWeight: 500 }}>
                    {label}
                  </td>
                ))}
                {projection.ColumnKeys.map((colKey) => {
                  const cellMap = row.Cells[colKey];
                  return projection.MetricLabels.map((metricLabel) => (
                    <td key={`${row.Key}::${colKey}::${metricLabel}`} style={{ padding: '8px 12px', textAlign: 'right' }}>
                      {formatMetric(cellMap ? cellMap[metricLabel] : null)}
                    </td>
                  ));
                })}
                {projection.ColumnFields.length > 0 &&
                  projection.MetricLabels.map((metricLabel) => (
                    <td
                      key={`${row.Key}::rowtotal::${metricLabel}`}
                      style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 600 }}
                    >
                      {formatMetric(row.RowTotals[metricLabel])}
                    </td>
                  ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr style={{ backgroundColor: surfaceAltColor, borderTop: `2px solid ${borderColor}`, fontWeight: 700 }}>
              <td colSpan={Math.max(1, projection.RowFields.length)} style={{ padding: '8px 12px' }}>
                Grand Total ({projection.TotalInputRecords} rows)
              </td>
              {projection.ColumnKeys.map((colKey) => {
                const colTotals = projection.ColumnTotals[colKey];
                return projection.MetricLabels.map((metricLabel) => (
                  <td key={`coltotal::${colKey}::${metricLabel}`} style={{ padding: '8px 12px', textAlign: 'right' }}>
                    {formatMetric(colTotals ? colTotals[metricLabel] : null)}
                  </td>
                ));
              })}
              {projection.ColumnFields.length > 0 &&
                projection.MetricLabels.map((metricLabel) => (
                  <td key={`grand::${metricLabel}`} style={{ padding: '8px 12px', textAlign: 'right' }}>
                    {formatMetric(projection.GrandTotals[metricLabel])}
                  </td>
                ))}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
