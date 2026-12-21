interface ViewSummaryOption {
  ID: string;
  Name: string;
  Entity: string;
}

function UserViewViewer({
  viewId,
  viewName,
  entityName,
  viewMode = 'grid',
  showViewSwitcher = true,
  showFilterPills = true,
  showOpenInExplorer = true,
  extraFilter,
  pageSize = 20,
  kanbanGroupByField,
  pivotConfig,
  onViewChanged,
  onViewModeChanged,
  onRowClick,
  utilities,
  styles,
  components,
  callbacks,
  savedUserSettings,
  onSaveUserSettings,
}: UserViewViewerProps) {
  const { EntityDataGrid, ViewingQueryHelpers } = components;
  const themeColors = styles?.colors;
  const textColor = themeColors?.text || 'var(--mj-text-primary)';
  const mutedColor = themeColors?.textSecondary || 'var(--mj-text-secondary)';
  const surfaceColor = themeColors?.surface || 'var(--mj-bg-surface)';
  const borderColor = themeColors?.border || 'var(--mj-border-default)';
  const primaryColor = themeColors?.primary || 'var(--mj-brand-primary)';
  const primaryLight = themeColors?.primaryLight || 'var(--mj-brand-primary-subtle)';

  const persistedMode =
    savedUserSettings && typeof savedUserSettings.viewMode === 'string'
      ? savedUserSettings.viewMode
      : viewMode;

  const [selectedViewId, setSelectedViewId] = React.useState<string | undefined>(viewId);
  const [activeMode, setActiveMode] = React.useState<'grid' | 'cards' | 'kanban' | 'pivot'>(
    ViewingQueryHelpers
      ? ViewingQueryHelpers.normalizeViewingMode(persistedMode)
      : persistedMode === 'cards' || persistedMode === 'kanban' || persistedMode === 'pivot'
        ? persistedMode
        : 'grid',
  );
  const [availableViews, setAvailableViews] = React.useState<ViewSummaryOption[]>([]);
  const [resolvedEntity, setResolvedEntity] = React.useState<string>(entityName || '');
  const [activeFilterAst, setActiveFilterAst] = React.useState<Record<string, MJJsonValue> | null>(null);
  const [activeViewTitle, setActiveViewTitle] = React.useState<string>(viewName || entityName || 'Saved View');

  React.useEffect(() => {
    setSelectedViewId(viewId);
  }, [viewId]);

  React.useEffect(() => {
    const loadMetadata = async () => {
      if (!utilities?.views) {
        return;
      }
      if (selectedViewId || viewName) {
        const view = await utilities.views.GetView({
          viewId: selectedViewId,
          viewName: selectedViewId ? undefined : viewName,
          entityName: entityName || undefined,
        });
        if (view) {
          const vName = typeof view.Name === 'string' ? view.Name : 'Saved View';
          const vEntity = typeof view.Entity === 'string' ? view.Entity : entityName || '';
          const vId = typeof view.ID === 'string' ? view.ID : selectedViewId;
          setActiveViewTitle(vName);
          if (vEntity) setResolvedEntity(vEntity);
          setActiveFilterAst((view.FilterState as Record<string, MJJsonValue>) ?? null);
          if (vId && !selectedViewId) setSelectedViewId(vId);
          onViewChanged?.({ viewId: vId || '', viewName: vName, entityName: vEntity });
        }
      }

      const listEntity = entityName || resolvedEntity;
      if (showViewSwitcher && listEntity) {
        const views = await utilities.views.ListViewsForEntity(listEntity);
        const mapped: ViewSummaryOption[] = views
          .filter((v) => typeof v.ID === 'string' && typeof v.Name === 'string')
          .map((v) => ({
            ID: String(v.ID),
            Name: String(v.Name),
            Entity: typeof v.Entity === 'string' ? v.Entity : listEntity,
          }));
        setAvailableViews(mapped);
      }
    };

    void loadMetadata();
  }, [selectedViewId, viewName, entityName, showViewSwitcher, utilities]);

  const handleModeChange = (nextMode: 'grid' | 'cards' | 'kanban' | 'pivot') => {
    setActiveMode(nextMode);
    onViewModeChanged?.({ viewMode: nextMode });
    onSaveUserSettings?.({ ...savedUserSettings, viewMode: nextMode });
  };

  const handleViewSelect = (nextId: string) => {
    setSelectedViewId(nextId || undefined);
  };

  const handleOpenInExplorer = () => {
    callbacks?.OpenUserView?.({
      viewId: selectedViewId,
      viewName: selectedViewId ? undefined : viewName,
      entityName: resolvedEntity || entityName,
      openInNewTab: false,
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' }} data-testid="mj-user-view-viewer">
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          padding: '10px 14px',
          backgroundColor: surfaceColor,
          border: `1px solid ${borderColor}`,
          borderRadius: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '15px', fontWeight: 600, color: textColor }}>{activeViewTitle}</span>
          {resolvedEntity && <span style={{ fontSize: '12px', color: mutedColor }}>({resolvedEntity})</span>}
          {showViewSwitcher && availableViews.length > 0 && (
            <select
              aria-label="Select Saved View"
              value={selectedViewId || ''}
              onChange={(e) => handleViewSelect(e.target.value)}
              style={{
                padding: '4px 8px',
                border: `1px solid ${borderColor}`,
                borderRadius: '4px',
                fontSize: '13px',
                color: textColor,
              }}
            >
              {availableViews.map((v) => (
                <option key={v.ID} value={v.ID}>
                  {v.Name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {(['grid', 'cards', 'kanban', 'pivot'] as const).map((mode) => {
            const isSelected = activeMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => handleModeChange(mode)}
                style={{
                  padding: '4px 10px',
                  fontSize: '12px',
                  fontWeight: isSelected ? 600 : 500,
                  color: isSelected ? primaryColor : mutedColor,
                  backgroundColor: isSelected ? primaryLight : 'transparent',
                  border: `1px solid ${isSelected ? primaryColor : borderColor}`,
                  borderRadius: '4px',
                  cursor: 'pointer',
                  textTransform: 'capitalize',
                }}
              >
                {mode}
              </button>
            );
          })}

          {showOpenInExplorer && callbacks?.OpenUserView && (
            <button
              type="button"
              onClick={handleOpenInExplorer}
              style={{
                padding: '4px 10px',
                fontSize: '12px',
                fontWeight: 500,
                color: primaryColor,
                backgroundColor: 'transparent',
                border: `1px solid ${primaryColor}`,
                borderRadius: '4px',
                cursor: 'pointer',
              }}
            >
              Open in Explorer
            </button>
          )}
        </div>
      </div>

      {EntityDataGrid ? (
        <EntityDataGrid
          entityName={resolvedEntity || entityName || ''}
          viewId={selectedViewId}
          viewName={selectedViewId ? undefined : viewName}
          viewMode={activeMode}
          showFilterPills={showFilterPills}
          compositeFilter={activeFilterAst ?? undefined}
          extraFilter={extraFilter}
          pageSize={pageSize}
          kanbanGroupByField={kanbanGroupByField}
          pivotConfig={pivotConfig}
          onRowClick={onRowClick}
          utilities={utilities}
          styles={styles}
          components={components}
          callbacks={callbacks}
          savedUserSettings={savedUserSettings}
          onSaveUserSettings={onSaveUserSettings}
        />
      ) : (
        <div style={{ padding: '16px', color: mutedColor }}>EntityDataGrid dependency is not registered.</div>
      )}
    </div>
  );
}
