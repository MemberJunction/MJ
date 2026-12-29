/**
 * Thin TSX wrapper over the host-injected `props.displays.PivotTable` (L1R).
 * Zero duplicated pivot aggregation logic — all rollups, subtotals, heatmap shading,
 * keyboard expand/collapse, and export are delegated directly to `@memberjunction/display-react`.
 */
function PivotMatrix({
  records,
  entityName,
  rowFields,
  columnFields = [],
  values,
  blankLabel = '(Blank)',
  displays,
}: PivotMatrixProps) {
  const HostPivotTable = displays?.PivotTable;

  const config = React.useMemo<Record<string, MJJsonValue>>(() => {
    const normalizedValues = Array.isArray(values) && values.length > 0
      ? values.map((v) => ({
          field: typeof v.Field === 'string' ? v.Field : '*',
          op: v.Op,
          ...(typeof v.Label === 'string' ? { label: v.Label } : {}),
        }))
      : [{ field: '*', op: 'count', label: 'Count' }];

    return {
      rowFields: Array.isArray(rowFields) ? [...rowFields] : [],
      columnFields: Array.isArray(columnFields) ? [...columnFields] : [],
      values: normalizedValues,
      blankLabel,
    };
  }, [rowFields, columnFields, values, blankLabel]);

  if (!HostPivotTable) {
    return (
      <div
        role="alert"
        data-testid="mj-pivot-matrix-unavailable"
        style={{
          padding: '16px',
          border: '1px solid var(--mj-status-error)',
          borderRadius: '4px',
          color: 'var(--mj-status-error)',
        }}
      >
        Pivot display widget is unavailable: host did not inject props.displays.PivotTable.
      </div>
    );
  }

  return (
    <HostPivotTable
      Data={records}
      Config={config}
      AriaLabel={entityName ? `${entityName} pivot matrix` : 'Pivot matrix'}
      TestId="mj-pivot-matrix"
    />
  );
}
