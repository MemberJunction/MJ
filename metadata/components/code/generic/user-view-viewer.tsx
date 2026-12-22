/**
 * Thin TSX wrapper over the host-injected `props.displays.UserViewViewer` (L3R).
 * Zero duplicated viewing logic — all execution, filter pills, FLS, and 13-modality
 * rendering are delegated directly to `@memberjunction/react-runtime` and
 * `@memberjunction/display-react`.
 */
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
  displays,
  utilities,
  callbacks,
  savedUserSettings,
  onSaveUserSettings,
}: UserViewViewerProps) {
  const HostUserViewViewer = displays.UserViewViewer;

  const activeConfig = React.useMemo<Record<string, MJJsonValue>>(() => {
    const config: Record<string, MJJsonValue> = { pageSize };
    if (kanbanGroupByField) {
      config['groupByField'] = kanbanGroupByField;
    }
    if (pivotConfig && typeof pivotConfig === 'object') {
      Object.assign(config, pivotConfig);
    }
    return config;
  }, [pageSize, kanbanGroupByField, pivotConfig]);

  const toLegacyMode = (mode: MJBuiltInDisplayType): 'grid' | 'cards' | 'kanban' | 'pivot' => {
    switch (mode) {
      case 'Cards':
        return 'cards';
      case 'Kanban':
        return 'kanban';
      case 'Pivot':
        return 'pivot';
      default:
        return 'grid';
    }
  };

  return (
    <HostUserViewViewer
      ViewID={viewId}
      ViewName={viewName}
      EntityName={entityName}
      ViewType={viewMode}
      Config={activeConfig}
      ShowViewSwitcher={showViewSwitcher}
      ShowViewTypeSwitcher={true}
      ShowFilterPills={showFilterPills}
      ShowOpenInExplorer={showOpenInExplorer}
      ExtraFilter={extraFilter}
      PageSize={pageSize}
      Utilities={utilities}
      Callbacks={callbacks}
      SavedUserSettings={savedUserSettings}
      OnSaveUserSettings={onSaveUserSettings}
      TestId="mj-user-view-viewer"
      OnViewChanged={(view) => {
        onViewChanged?.({
          viewId: typeof view['ID'] === 'string' ? view['ID'] : '',
          viewName: typeof view['Name'] === 'string' ? view['Name'] : '',
          entityName: typeof view['Entity'] === 'string' ? view['Entity'] : entityName ?? '',
        });
      }}
      OnViewTypeChanged={(nextType) => {
        onViewModeChanged?.({ viewMode: toLegacyMode(nextType) });
      }}
      OnBeforeRowSelect={(args) => {
        if (!onRowClick || !args.Record) {
          return;
        }
        const eventPayload = {
          record: args.Record as Record<string, MJJsonValue>,
          cancel: args.Cancel,
        };
        onRowClick(eventPayload);
        if (eventPayload.cancel) {
          args.Cancel = true;
        }
      }}
    />
  );
}
