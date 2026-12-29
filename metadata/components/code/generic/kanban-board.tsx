/**
 * Thin TSX wrapper over the host-injected `props.displays.KanbanBoard` (L1R).
 * Zero duplicated grouping/drag/WIP logic — all rendering, keyboard movement,
 * and cancelable events are delegated directly to `@memberjunction/display-react`.
 */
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
  displays,
  utilities,
  callbacks,
}: KanbanBoardProps) {
  const HostKanbanBoard = displays?.KanbanBoard;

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
    return 'Status';
  }, [groupByField, utilities, entityInfo]);

  const config = React.useMemo<Record<string, MJJsonValue>>(() => {
    const out: Record<string, MJJsonValue> = {
      groupByField: effectiveGroupField,
      sortDirection: sortDirection === 'desc' ? 'desc' : 'asc',
      includeUnassignedColumn,
      unassignedLabel,
    };
    if (Array.isArray(columnOrder)) {
      out['columnOrder'] = [...columnOrder];
    }
    if (wipLimits && typeof wipLimits === 'object') {
      out['wipLimits'] = wipLimits;
    }
    if (sortByField) {
      out['sortByField'] = sortByField;
    }
    return out;
  }, [effectiveGroupField, columnOrder, wipLimits, sortByField, sortDirection, includeUnassignedColumn, unassignedLabel]);

  const handleOpenRecord = (row: Readonly<Record<string, MJRunViewCellValue>>): boolean => {
    const payload = { record: row as Record<string, MJJsonValue>, cancel: false };
    onCardClick?.(payload);
    if (!payload.cancel && entityName && callbacks?.OpenEntityRecord) {
      const pkFields = entityInfo?.Fields.filter((f) => f.IsPrimaryKey).map((f) => f.Name) ?? ['ID'];
      const keyPairs: Array<{ FieldName: string; Value: string | number }> = [];
      for (const pk of pkFields) {
        const val = row[pk];
        if (typeof val === 'string' || typeof val === 'number') {
          keyPairs.push({ FieldName: pk, Value: val });
        }
      }
      if (keyPairs.length > 0) {
        callbacks.OpenEntityRecord(entityName, { KeyValuePairs: keyPairs });
      }
    }
    return payload.cancel;
  };

  if (!HostKanbanBoard) {
    return (
      <div
        role="alert"
        data-testid="mj-kanban-board-unavailable"
        style={{
          padding: '16px',
          border: '1px solid var(--mj-status-error)',
          borderRadius: '4px',
          color: 'var(--mj-status-error)',
        }}
      >
        Kanban display widget is unavailable: host did not inject props.displays.KanbanBoard.
      </div>
    );
  }

  return (
    <HostKanbanBoard
      Data={records}
      Config={config}
      ReadOnly={true}
      AriaLabel={entityName ? `${entityName} Kanban board` : 'Kanban board'}
      TestId="mj-kanban-board"
      OnBeforeCardActivate={(args) => {
        if (!args.Record) {
          return;
        }
        const canceled = handleOpenRecord(args.Record);
        if (canceled) {
          args.Cancel = true;
        }
      }}
    />
  );
}
