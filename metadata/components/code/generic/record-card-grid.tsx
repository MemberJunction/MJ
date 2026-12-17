interface ResolvedCardTemplate {
  titleFields: string[];
  subtitleField: string | null;
  descriptionField: string | null;
  displayFields: Array<{ name: string; type: string; label: string }>;
  thumbnailFields: string[];
  badgeField: string | null;
}

function RecordCardGrid({
  records,
  entityName,
  columns = 3,
  maxDisplayFields = 4,
  emptyMessage = 'No matching records found.',
  onCardClick,
  utilities,
  callbacks,
  styles,
}: RecordCardGridProps) {
  const themeColors = styles?.colors;
  const textColor = themeColors?.text || 'var(--mj-text-primary)';
  const secondaryColor = themeColors?.textSecondary || 'var(--mj-text-secondary)';
  const mutedColor = themeColors?.textTertiary || 'var(--mj-text-muted)';
  const surfaceColor = themeColors?.surfaceCard || themeColors?.surface || 'var(--mj-bg-surface-card)';
  const borderColor = themeColors?.border || 'var(--mj-border-default)';
  const primaryColor = themeColors?.primary || 'var(--mj-brand-primary)';
  const primaryLight = themeColors?.primaryLight || 'var(--mj-brand-primary-subtle)';

  const entityInfo = React.useMemo(() => {
    if (!entityName || !utilities?.md?.Entities) {
      return null;
    }
    return utilities.md.Entities.find((e) => e.Name === entityName) ?? null;
  }, [entityName, utilities]);

  const template: ResolvedCardTemplate = React.useMemo(() => {
    if (utilities?.views?.GenerateCardTemplate && entityInfo) {
      const generated = utilities.views.GenerateCardTemplate(entityInfo);
      if (generated) {
        return generated;
      }
    }
    const candidateFields = entityInfo?.Fields
      ? entityInfo.Fields.filter((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_')).map((f) => f.Name)
      : records.length > 0
        ? Object.keys(records[0]).filter((k) => !k.startsWith('__mj_') && k !== 'ID')
        : [];
    const titleField = candidateFields[0] || 'Name';
    const displayFields = candidateFields.slice(1, 1 + maxDisplayFields).map((name) => ({
      name,
      type: 'text',
      label: name,
    }));
    return {
      titleFields: [titleField],
      subtitleField: null,
      descriptionField: candidateFields[1] ?? null,
      displayFields,
      thumbnailFields: [],
      badgeField: null,
    };
  }, [entityInfo, utilities, records, maxDisplayFields]);

  const formatCell = (fieldName: string, record: Record<string, MJRunViewCellValue>): string => {
    const rawVal = record[fieldName];
    if (rawVal === null || rawVal === undefined) {
      return '—';
    }
    const fieldMeta = entityInfo?.Fields.find((f) => f.Name === fieldName);
    if (utilities?.views?.FormatFieldValue && fieldMeta) {
      return utilities.views.FormatFieldValue(rawVal, fieldMeta, { friendlyDates: true });
    }
    if (rawVal instanceof Date) {
      return rawVal.toISOString().split('T')[0];
    }
    return String(rawVal);
  };

  const handleSelectRecord = (record: Record<string, MJRunViewCellValue>) => {
    let canceled = false;
    const cancelToken = {
      record: record as Record<string, MJJsonValue>,
      get cancel() {
        return canceled;
      },
      set cancel(val: boolean) {
        canceled = val;
      },
    };
    onCardClick?.({ record: cancelToken.record, cancel: canceled });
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

  if (!records || records.length === 0) {
    return (
      <div
        style={{
          padding: '32px',
          textAlign: 'center',
          color: mutedColor,
          backgroundColor: surfaceColor,
          border: `1px solid ${borderColor}`,
          borderRadius: '8px',
        }}
      >
        {emptyMessage}
      </div>
    );
  }

  const colCount = Math.max(1, Math.min(4, Math.floor(columns)));

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))`,
        gap: '16px',
      }}
      data-testid="mj-record-card-grid"
    >
      {records.map((record, index) => {
        const title = template.titleFields
          .map((f) => formatCell(f, record))
          .filter((v) => v && v !== '—')
          .join(' — ') || `Record #${index + 1}`;
        const subtitle = template.subtitleField ? formatCell(template.subtitleField, record) : null;
        const badge = template.badgeField ? formatCell(template.badgeField, record) : null;
        const description = template.descriptionField ? formatCell(template.descriptionField, record) : null;

        return (
          <div
            key={String(record.ID ?? index)}
            role="button"
            tabIndex={0}
            onClick={() => handleSelectRecord(record)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleSelectRecord(record);
              }
            }}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              padding: '16px',
              backgroundColor: surfaceColor,
              border: `1px solid ${borderColor}`,
              borderRadius: '8px',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
              <div>
                <div style={{ fontSize: '15px', fontWeight: 600, color: textColor }}>{title}</div>
                {subtitle && subtitle !== '—' && (
                  <div style={{ fontSize: '12px', color: mutedColor, marginTop: '2px' }}>{subtitle}</div>
                )}
              </div>
              {badge && badge !== '—' && (
                <span
                  style={{
                    padding: '2px 8px',
                    fontSize: '11px',
                    fontWeight: 600,
                    color: primaryColor,
                    backgroundColor: primaryLight,
                    borderRadius: '999px',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {badge}
                </span>
              )}
            </div>

            {description && description !== '—' && (
              <div style={{ fontSize: '13px', color: secondaryColor, lineHeight: 1.4 }}>{description}</div>
            )}

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: '8px',
                paddingTop: '8px',
                borderTop: `1px solid ${borderColor}`,
              }}
            >
              {template.displayFields.slice(0, maxDisplayFields).map((df) => (
                <div key={df.name} style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '11px', color: mutedColor }}>{df.label}</div>
                  <div
                    style={{
                      fontSize: '13px',
                      color: textColor,
                      fontWeight: 500,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {formatCell(df.name, record)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
