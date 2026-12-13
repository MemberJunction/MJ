function KanbanBoard({
  records,
  entityName,
  groupByField,
  columnOrder,
  wipLimits,
  sortByField,
  sortDirection = 'asc',
  includeUnassignedColumn = true,
  unassignedLabel = 'Unassigned',
  onCardClick,
  utilities,
  callbacks,
  styles,
}: KanbanBoardProps) {
  const themeColors = styles?.colors;
  const textColor = themeColors?.text || 'var(--mj-text-primary)';
  const secondaryColor = themeColors?.textSecondary || 'var(--mj-text-secondary)';
  const mutedColor = themeColors?.textTertiary || 'var(--mj-text-muted)';
  const surfaceColor = themeColors?.surface || 'var(--mj-bg-surface)';
  const cardSurfaceColor = themeColors?.surfaceCard || themeColors?.background || 'var(--mj-bg-surface-card)';
  const borderColor = themeColors?.border || 'var(--mj-border-default)';
  const warningColor = themeColors?.warning || 'var(--mj-status-warning)';
  const warningLight = themeColors?.warningLight || 'var(--mj-status-warning-subtle)';

  const entityInfo = React.useMemo(() => {
    if (!entityName || !utilities?.md?.Entities) {
      return null;
    }
    return utilities.md.Entities.find((e) => e.Name === entityName) ?? null;
  }, [entityName, utilities]);

  const effectiveGroupField = React.useMemo(() => {
    if (groupByField && groupByField.trim().length > 0) {
      return groupByField.trim();
    }
    if (utilities?.views?.ResolveKanbanFields && entityInfo) {
      const candidates = utilities.views.ResolveKanbanFields(entityInfo);
      if (candidates.length > 0) {
        return candidates[0].Name;
      }
    }
    const metaField = entityInfo?.Fields.find((f) =>
      ['status', 'stage', 'state', 'priority', 'category'].some((kw) => f.Name.toLowerCase().includes(kw)),
    );
    if (metaField) {
      return metaField.Name;
    }
    return 'Status';
  }, [groupByField, utilities, entityInfo]);

  const projection = React.useMemo(() => {
    if (utilities?.views?.GroupForKanban) {
      return utilities.views.GroupForKanban(
        records,
        {
          GroupByField: effectiveGroupField,
          ColumnOrder: columnOrder,
          IncludeUnassignedColumn: includeUnassignedColumn,
          UnassignedLabel: unassignedLabel,
          WipLimits: wipLimits as Readonly<Record<string, number>> | undefined,
          SortByField: sortByField,
          SortDirection: sortDirection === 'desc' ? 'desc' : 'asc',
        },
        entityInfo,
      );
    }

    const bucketMap = new Map<string, Array<Record<string, MJRunViewCellValue>>>();
    for (const row of records) {
      const raw = row[effectiveGroupField];
      const key = raw === null || raw === undefined || String(raw).trim().length === 0 ? '__unassigned__' : String(raw);
      const list = bucketMap.get(key) ?? [];
      list.push(row);
      bucketMap.set(key, list);
    }
    const columns: Array<{
      Key: string;
      Label: string;
      Records: Array<Record<string, MJRunViewCellValue>>;
      Count: number;
      WipLimit?: number;
      IsOverWipLimit: boolean;
      IsUnassigned: boolean;
    }> = Array.from(bucketMap.entries()).map(([key, rows]) => {
      const isUnassigned = key === '__unassigned__';
      return {
        Key: key,
        Label: isUnassigned ? unassignedLabel : key,
        Records: rows,
        Count: rows.length,
        IsOverWipLimit: false,
        IsUnassigned: isUnassigned,
      };
    });
    return {
      GroupByField: effectiveGroupField,
      Columns: columns,
      TotalRecords: records.length,
      RestrictedByFls: false,
    };
  }, [records, effectiveGroupField, columnOrder, includeUnassignedColumn, unassignedLabel, wipLimits, sortByField, sortDirection, utilities, entityInfo]);

  if (projection.RestrictedByFls) {
    return (
      <div
        style={{
          padding: '20px',
          backgroundColor: warningLight,
          border: `1px solid ${warningColor}`,
          borderRadius: '8px',
          color: textColor,
          fontSize: '13px',
        }}
      >
        Kanban grouping by "{projection.GroupByField}" is restricted by field-level security permissions.
      </div>
    );
  }

  const titleField = entityInfo?.Fields.find((f) => f.IsNameField)?.Name
    ?? entityInfo?.Fields.find((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_') && f.Name !== effectiveGroupField)?.Name
    ?? 'Name';

  const handleSelectCard = (record: Record<string, MJRunViewCellValue>) => {
    let canceled = false;
    onCardClick?.({ record: record as Record<string, MJJsonValue>, cancel: canceled });
    if (!canceled && entityName && callbacks?.OpenEntityRecord) {
      const pkFields = entityInfo?.Fields.filter((f) => f.IsPrimaryKey).map((f) => f.Name) ?? ['ID'];
      const kvps: Array<{ FieldName: string; Value: string | number }> = [];
      for (const pk of pkFields) {
        const val = record[pk];
        if (typeof val === 'string' || typeof val === 'number') {
          kvps.push({ FieldName: pk, Value: val });
        }
      }
      if (kvps.length > 0) {
        callbacks.OpenEntityRecord(entityName, { KeyValuePairs: kvps });
      }
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        gap: '14px',
        overflowX: 'auto',
        paddingBottom: '8px',
      }}
      data-testid="mj-kanban-board"
    >
      {projection.Columns.map((col) => (
        <div
          key={col.Key}
          style={{
            minWidth: '260px',
            flex: '1 1 260px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            padding: '12px',
            backgroundColor: surfaceColor,
            border: `1px solid ${col.IsOverWipLimit ? warningColor : borderColor}`,
            borderRadius: '8px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', fontWeight: 600, color: textColor }}>{col.Label}</span>
            <span
              style={{
                padding: '2px 8px',
                borderRadius: '999px',
                fontSize: '11px',
                fontWeight: 600,
                backgroundColor: col.IsOverWipLimit ? warningLight : cardSurfaceColor,
                color: col.IsOverWipLimit ? warningColor : secondaryColor,
                border: `1px solid ${col.IsOverWipLimit ? warningColor : borderColor}`,
              }}
            >
              {col.WipLimit ? `${col.Count} / ${col.WipLimit}` : col.Count}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {col.Records.map((row, idx) => {
              const title = row[titleField] != null ? String(row[titleField]) : `Record #${idx + 1}`;
              return (
                <div
                  key={String(row.ID ?? idx)}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleSelectCard(row)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleSelectCard(row);
                    }
                  }}
                  style={{
                    padding: '10px 12px',
                    backgroundColor: cardSurfaceColor,
                    border: `1px solid ${borderColor}`,
                    borderRadius: '6px',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ fontSize: '13px', fontWeight: 600, color: textColor }}>{title}</div>
                  {row.Description != null && String(row.Description).trim().length > 0 && (
                    <div style={{ fontSize: '12px', color: mutedColor, marginTop: '4px' }}>
                      {String(row.Description).slice(0, 120)}
                    </div>
                  )}
                </div>
              );
            })}
            {col.Records.length === 0 && (
              <div style={{ fontSize: '12px', color: mutedColor, textAlign: 'center', padding: '12px 0' }}>
                Empty column
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
