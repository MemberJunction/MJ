interface PillItem {
  Id: string;
  Kind: string;
  Label: string;
  Path: number[];
  Removable: boolean;
}

function FilterPillBar({
  filter,
  entityName,
  readOnly = false,
  onFilterChanged,
  onPillRemoved,
  onClearAll,
  utilities,
  styles,
  components,
}: FilterPillBarProps) {
  const { ViewingFilterHelpers } = components;
  const themeColors = styles?.colors;
  const textColor = themeColors?.text || 'var(--mj-text-primary)';
  const mutedColor = themeColors?.textSecondary || 'var(--mj-text-secondary)';
  const surfaceColor = themeColors?.surface || 'var(--mj-bg-surface-card)';
  const borderColor = themeColors?.border || 'var(--mj-border-default)';
  const primaryColor = themeColors?.primary || 'var(--mj-brand-primary)';
  const primaryLight = themeColors?.primaryLight || 'var(--mj-brand-primary-subtle)';

  const entityInfo = React.useMemo(() => {
    if (!entityName || !utilities?.md?.Entities) {
      return null;
    }
    return utilities.md.Entities.find((e) => e.Name === entityName) ?? null;
  }, [entityName, utilities]);

  const pills: PillItem[] = React.useMemo(() => {
    if (!filter) {
      return [];
    }
    if (utilities?.views?.BuildFilterPills) {
      return utilities.views.BuildFilterPills(
        filter,
        entityInfo ? { EntityInfo: entityInfo } : undefined,
      );
    }
    const rawFilters = Array.isArray(filter.filters) ? filter.filters : [];
    const fallbackPills: PillItem[] = [];
    for (let i = 0; i < rawFilters.length; i++) {
      const item = rawFilters[i];
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const record = item as Record<string, MJJsonValue>;
        const field = typeof record.field === 'string' ? record.field : '';
        const op = typeof record.operator === 'string' ? record.operator : '';
        const val = record.value !== undefined && record.value !== null ? String(record.value) : '';
        if (field.length > 0) {
          fallbackPills.push({
            Id: `pill-${i}`,
            Kind: 'field',
            Label: val.length > 0 ? `${field} ${op} ${val}` : `${field} ${op}`,
            Path: [i],
            Removable: true,
          });
        }
      }
    }
    return fallbackPills;
  }, [filter, utilities, entityInfo]);

  if (pills.length === 0) {
    return null;
  }

  const logicRaw = filter && typeof filter.logic === 'string' && filter.logic === 'or' ? 'or' : 'and';
  const combinatorLabel = ViewingFilterHelpers
    ? ViewingFilterHelpers.formatCombinatorLabel(logicRaw)
    : logicRaw === 'or'
      ? 'ANY of'
      : 'ALL of';

  const handleRemove = (pill: PillItem) => {
    if (readOnly || !pill.Removable || !filter) {
      return;
    }
    let nextFilter: Record<string, MJJsonValue>;
    if (utilities?.views?.RemoveFilterPill) {
      nextFilter = utilities.views.RemoveFilterPill(filter, pill.Path);
    } else {
      const existingFilters = Array.isArray(filter.filters) ? filter.filters : [];
      const removeIdx = pill.Path[0];
      nextFilter = {
        logic: logicRaw,
        filters: existingFilters.filter((_, idx) => idx !== removeIdx),
      };
    }
    onPillRemoved?.({ pillId: pill.Id, path: pill.Path, nextFilter });
    onFilterChanged?.({ filter: nextFilter });
  };

  const handleClear = () => {
    if (readOnly) {
      return;
    }
    const cleared: Record<string, MJJsonValue> = ViewingFilterHelpers
      ? { logic: ViewingFilterHelpers.clearFilterGroup(logicRaw).logic, filters: [] }
      : { logic: logicRaw, filters: [] };
    onClearAll?.({ previousCount: pills.length });
    onFilterChanged?.({ filter: cleared });
  };

  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '8px',
        padding: '8px 12px',
        backgroundColor: surfaceColor,
        border: `1px solid ${borderColor}`,
        borderRadius: '6px',
      }}
      data-testid="mj-filter-pill-bar"
    >
      <span style={{ fontSize: '12px', fontWeight: 600, color: mutedColor }}>
        Match {combinatorLabel}:
      </span>
      {pills.map((pill) => (
        <span
          key={pill.Id}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '3px 10px',
            fontSize: '12px',
            fontWeight: 500,
            color: textColor,
            backgroundColor: primaryLight,
            border: `1px solid ${primaryColor}`,
            borderRadius: '999px',
          }}
        >
          <span>{pill.Label}</span>
          {!readOnly && pill.Removable && (
            <button
              type="button"
              aria-label={`Remove ${pill.Label}`}
              onClick={() => handleRemove(pill)}
              style={{
                background: 'transparent',
                border: 'none',
                color: primaryColor,
                cursor: 'pointer',
                fontSize: '13px',
                lineHeight: 1,
                padding: 0,
              }}
            >
              ×
            </button>
          )}
        </span>
      ))}
      {!readOnly && pills.length > 0 && (
        <button
          type="button"
          onClick={handleClear}
          style={{
            marginLeft: 'auto',
            background: 'transparent',
            border: 'none',
            color: primaryColor,
            cursor: 'pointer',
            fontSize: '12px',
            fontWeight: 500,
          }}
        >
          Clear all ({pills.length})
        </button>
      )}
    </div>
  );
}
