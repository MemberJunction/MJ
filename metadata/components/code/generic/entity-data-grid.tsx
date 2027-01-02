function EntityDataGrid({
  entityName,
  viewId,
  viewName,
  viewMode = 'grid',
  showFilterPills = false,
  compositeFilter,
  kanbanGroupByField,
  pivotConfig,
  extraFilter,
  fields,
  orderBy,
  pageSize = 20,
  initialPage = 1,
  maxCachedRows = 1000,
  enablePageCache = true,
  showPageSizeChanger = true,
  enableSorting = true,
  enableFiltering = true,
  selectionMode = 'none',
  autoFitColumns = true,
  showRefreshButton = false,
  showCacheModeIndicator = false,
  warnOnPartialResults = false,
  onPageChanged,
  onDataLoaded,
  onLoadError,
  onCacheModeChanged,
  onRowClick,
  onSelectionChanged,
  onSortChanged,
  onFilterChanged,
  exportable = true,
  exportLabel,
  utilities,
  styles,
  primitives,
  displays,
  components,
  callbacks,
  savedUserSettings,
  onSaveUserSettings,
}: EntityDataGridProps) {
  const ENTITY_EXPORT_MAX_ROWS = 100000;
  const {
    DataGrid,
    ExportableData,
    FilterPillBar,
    RecordCardGrid,
    KanbanBoard,
    PivotMatrix,
    ViewingQueryHelpers,
  } = components;

  const themeColors = styles?.colors;
  const textColor = themeColors?.text || 'var(--mj-text-primary)';
  const bodyColor = themeColors?.textSecondary || 'var(--mj-text-secondary)';
  const mutedColor = themeColors?.textTertiary || 'var(--mj-text-muted)';
  const surfaceColor = themeColors?.background || 'var(--mj-bg-surface)';
  const surfaceMutedColor = themeColors?.surfaceHover || 'var(--mj-bg-surface-hover)';
  const borderColor = themeColors?.border || 'var(--mj-border-default)';
  const borderLightColor = themeColors?.borderLight || 'var(--mj-border-subtle)';
  const primaryColor = themeColors?.primary || 'var(--mj-brand-primary)';
  const errorColor = themeColors?.error || 'var(--mj-status-error)';
  const errorStrongColor = themeColors?.errorText || themeColors?.error || 'var(--mj-status-error)';
  const errorSurfaceColor = themeColors?.errorLight || 'var(--mj-status-error-subtle)';
  const successColor = themeColors?.success || 'var(--mj-status-success)';
  const successSurfaceColor = themeColors?.successLight || 'var(--mj-status-success-subtle)';
  const successBorderColor = themeColors?.successBorder || 'var(--mj-status-success)';
  const warningColor = themeColors?.warning || 'var(--mj-status-warning)';
  const warningStrongColor = themeColors?.warningText || themeColors?.warning || 'var(--mj-status-warning)';
  const warningTextColor = themeColors?.warningText || 'var(--mj-text-secondary)';
  const warningSurfaceColor = themeColors?.warningLight || 'var(--mj-status-warning-subtle)';
  const warningBorderColor = themeColors?.warningBorder || 'var(--mj-status-warning)';
  const infoColor = themeColors?.info || 'var(--mj-status-info)';
  const infoStrongColor = themeColors?.infoText || themeColors?.info || 'var(--mj-status-info)';
  const infoSurfaceColor = themeColors?.infoLight || 'var(--mj-status-info-subtle)';
  const infoBorderColor = themeColors?.infoBorder || 'var(--mj-status-info)';
  const overlayColor = themeColors?.overlay || 'var(--mj-bg-overlay)';

  const filterRowsByText = (
    rows: Array<Record<string, MJRunViewCellValue>>,
    activeFieldNames: string[],
    text: string,
  ): Array<Record<string, MJRunViewCellValue>> => {
    if (!text) return rows;
    const search = text.toLowerCase();
    return rows.filter(
      (row) => row && activeFieldNames.some((name) => row[name] != null && String(row[name]).toLowerCase().includes(search)),
    );
  };

  const [data, setData] = React.useState<Array<Record<string, MJRunViewCellValue>> | null>(null);
  const [allDataCache, setAllDataCache] = React.useState<Array<Record<string, MJRunViewCellValue>> | null>(null);
  const [originalDataOrder, setOriginalDataOrder] = React.useState<Array<Record<string, MJRunViewCellValue>> | null>(null);
  const [pageCache, setPageCache] = React.useState<Map<number, Array<Record<string, MJRunViewCellValue>>>>(() => new Map());
  const [cacheMode, setCacheMode] = React.useState<'full' | 'partial' | 'loading'>('loading');
  const [loading, setLoading] = React.useState(false);
  const [sortLoading, setSortLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [currentPage, setCurrentPage] = React.useState(initialPage);
  const [currentPageSize, setCurrentPageSize] = React.useState(pageSize);
  const [totalRecords, setTotalRecords] = React.useState<number | null>(null);
  const [resolvedEntityName, setResolvedEntityName] = React.useState<string>(entityName || '');
  const [currentOrderBy, setCurrentOrderBy] = React.useState<string>(orderBy || '');
  const [defaultOrderBy, setDefaultOrderBy] = React.useState<string>(orderBy || '');
  const [currentSortColumn, setCurrentSortColumn] = React.useState<string | null>(null);
  const [currentSortDirection, setCurrentSortDirection] = React.useState<'asc' | 'desc' | null>(null);
  const [currentFilter, setCurrentFilter] = React.useState<string>('');
  const [activeCompositeFilter, setActiveCompositeFilter] = React.useState<Record<string, MJJsonValue> | null>(
    (compositeFilter as Record<string, MJJsonValue> | null) ?? null,
  );
  const [viewFieldsFromMetadata, setViewFieldsFromMetadata] = React.useState<string[] | null>(null);
  const [refreshTrigger, setRefreshTrigger] = React.useState(0);
  const [showFilterWarning, setShowFilterWarning] = React.useState(false);

  React.useEffect(() => {
    setActiveCompositeFilter((compositeFilter as Record<string, MJJsonValue> | null) ?? null);
  }, [compositeFilter]);

  const effectiveEntityName = ViewingQueryHelpers
    ? ViewingQueryHelpers.resolveEffectiveEntityName(entityName, resolvedEntityName)
    : entityName || resolvedEntityName;
  const safeExtraFilter = extraFilter || '';

  const entityInfo = React.useMemo(() => {
    if (!effectiveEntityName || !utilities?.md?.Entities) {
      return null;
    }
    return utilities.md.Entities.find((e) => e.Name === effectiveEntityName) ?? null;
  }, [effectiveEntityName, utilities]);

  const autoDetectedFields = React.useMemo<Array<string | FieldDefinition> | null>(() => {
    if (fields && fields.length > 0) {
      if (!entityInfo?.Fields) {
        return fields;
      }
      const validFields: Array<string | FieldDefinition> = [];
      for (const fieldDef of fields) {
        const fname = typeof fieldDef === 'string' ? fieldDef : fieldDef.field;
        if (entityInfo.Fields.some((f) => f.Name === fname)) {
          validFields.push(fieldDef);
        }
      }
      return validFields.length > 0 ? validFields : null;
    }

    if (viewFieldsFromMetadata && viewFieldsFromMetadata.length > 0) {
      return viewFieldsFromMetadata;
    }

    if (!entityInfo?.Fields) return null;
    const detected = entityInfo.Fields.filter((f) => {
      if (f.Name.startsWith('__mj') && f.Name !== '__mj_CreatedAt' && f.Name !== '__mj_UpdatedAt') {
        return false;
      }
      const typeLower = (f.Type || '').toLowerCase();
      return !['image', 'varbinary', 'binary'].some((t) => typeLower.includes(t));
    })
      .slice(0, 15)
      .map((f) => f.Name);
    return detected.length > 0 ? detected : null;
  }, [entityInfo, fields, viewFieldsFromMetadata]);

  const fieldNames = React.useMemo(() => {
    if (!autoDetectedFields) return [];
    return autoDetectedFields.map((fd) => (typeof fd === 'string' ? fd : fd.field));
  }, [autoDetectedFields]);

  const autoDetectedPrimaryKeys = React.useMemo(() => {
    if (!entityInfo?.Fields) return ['ID'];
    const pks = entityInfo.Fields.filter((f) => f.IsPrimaryKey).map((f) => f.Name);
    return pks.length > 0 ? pks : ['ID'];
  }, [entityInfo]);

  const columnDefinitions = React.useMemo<Array<{
    field: string;
    header?: string;
    render?: MJComponentCallbackFn;
    width?: string | number;
    sortable?: boolean;
    sortOrder?: 'ascend' | 'descend';
  }> | null>(() => {
    if (!autoDetectedFields) return null;
    return autoDetectedFields.map((fieldDef) => {
      if (typeof fieldDef === 'object' && fieldDef.field) {
        const colSortable = fieldDef.sortable !== undefined ? fieldDef.sortable : enableSorting;
        return {
          ...fieldDef,
          sortable: colSortable,
          sortOrder:
            colSortable && fieldDef.field === currentSortColumn
              ? currentSortDirection === 'asc'
                ? 'ascend'
                : 'descend'
              : undefined,
        };
      }
      const fname = String(fieldDef);
      return {
        field: fname,
        sortable: enableSorting,
        sortOrder:
          enableSorting && fname === currentSortColumn
            ? currentSortDirection === 'asc'
              ? 'ascend'
              : 'descend'
            : undefined,
      };
    });
  }, [autoDetectedFields, enableSorting, currentSortColumn, currentSortDirection]);

  const effectiveOrderBy = React.useMemo(() => {
    if (currentOrderBy) return currentOrderBy;
    if (autoDetectedPrimaryKeys.length > 0) return autoDetectedPrimaryKeys.join(', ');
    if (entityInfo?.Fields && entityInfo.Fields.length > 0) return entityInfo.Fields[0].Name;
    return 'ID';
  }, [currentOrderBy, autoDetectedPrimaryKeys, entityInfo]);

  const searchableData = React.useMemo(() => {
    if (cacheMode === 'full' && allDataCache) {
      return allDataCache;
    }
    if (cacheMode === 'partial' && pageCache.size > 0) {
      const cachedPages = Array.from(pageCache.values()).flat();
      const uniqueMap = new Map<string, Record<string, MJRunViewCellValue>>();
      for (const row of cachedPages) {
        const key = autoDetectedPrimaryKeys.map((pk) => String(row[pk] ?? '')).join('|');
        uniqueMap.set(key, row);
      }
      return Array.from(uniqueMap.values());
    }
    return [];
  }, [cacheMode, allDataCache, pageCache, autoDetectedPrimaryKeys]);

  React.useEffect(() => {
    setAllDataCache(null);
    setPageCache(new Map());
    setCacheMode('loading');
    setCurrentPage(1);
    setShowFilterWarning(false);
  }, [entityName, viewId, viewName, extraFilter, activeCompositeFilter, refreshTrigger]);

  React.useEffect(() => {
    if ((!entityName && !viewId && !viewName) || (!utilities?.rv && !utilities?.views)) {
      setError('Missing required utilities, entityName, or view selector');
      setData([]);
      setCacheMode('partial');
      return;
    }

    const loadInitialData = async () => {
      setLoading(true);
      setError(null);
      try {
        if (!defaultOrderBy) {
          setDefaultOrderBy(effectiveOrderBy);
        }

        let resultSuccess = false;
        let resultError = '';
        let loadedData: Array<Record<string, MJRunViewCellValue>> = [];
        let totalCount = 0;

        if ((viewId || viewName || activeCompositeFilter) && utilities?.views?.ExecuteView) {
          const execRes = await utilities.views.ExecuteView({
            viewId,
            viewName,
            entityName: entityName || undefined,
            extraFilter: extraFilter || undefined,
            draftFilter: activeCompositeFilter,
            orderBy: currentOrderBy || undefined,
            maxRows: maxCachedRows,
            startRow: 0,
          });
          if (execRes.View) {
            if (typeof execRes.View.Entity === 'string' && execRes.View.Entity.length > 0) {
              setResolvedEntityName(execRes.View.Entity);
            }
            if (execRes.EffectiveFilter && !compositeFilter) {
              setActiveCompositeFilter(execRes.EffectiveFilter as Record<string, MJJsonValue>);
            }
            const rawGrid = execRes.View.GridState as Record<string, MJJsonValue> | undefined;
            const colSettings = rawGrid && Array.isArray(rawGrid.columnSettings)
              ? (rawGrid.columnSettings as ReadonlyArray<{ readonly Name: string; readonly hidden?: boolean }>)
              : null;
            if (colSettings && ViewingQueryHelpers) {
              const extracted = ViewingQueryHelpers.extractColumnFieldNames(colSettings);
              if (extracted.length > 0) {
                setViewFieldsFromMetadata(extracted);
              }
            }
          }
          resultSuccess = Boolean(execRes.RunViewResult?.Success);
          resultError = execRes.RunViewResult?.ErrorMessage || 'Failed to load view data';
          loadedData = execRes.RunViewResult?.Results || [];
          totalCount = execRes.TotalRowCount ?? loadedData.length;
        } else {
          const rvRes = await utilities.rv.RunView({
            EntityName: effectiveEntityName,
            ExtraFilter: safeExtraFilter,
            OrderBy: effectiveOrderBy,
            ResultType: 'simple',
            MaxRows: maxCachedRows,
            StartRow: 0,
          });
          resultSuccess = Boolean(rvRes?.Success);
          resultError = rvRes?.ErrorMessage || 'Failed to load data';
          loadedData = rvRes?.Results || [];
          totalCount = rvRes?.TotalRowCount ?? rvRes?.RowCount ?? loadedData.length;
        }

        if (resultSuccess) {
          setTotalRecords(totalCount);
          if (totalCount <= maxCachedRows) {
            setCacheMode('full');
            setAllDataCache(loadedData);
            setOriginalDataOrder(loadedData);
            setData(loadedData.slice(0, currentPageSize));
            setPageCache(new Map());
            onCacheModeChanged?.({
              cacheMode: 'full',
              totalRecords: totalCount,
              maxCachedRows,
            });
          } else {
            setCacheMode('partial');
            setAllDataCache(null);
            if (enablePageCache) {
              const nextCache = new Map<number, Array<Record<string, MJRunViewCellValue>>>();
              const pageCount = Math.ceil(loadedData.length / currentPageSize);
              for (let p = 1; p <= pageCount; p++) {
                const start = (p - 1) * currentPageSize;
                nextCache.set(p, loadedData.slice(start, start + currentPageSize));
              }
              setPageCache(nextCache);
            }
            setData(loadedData.slice(0, currentPageSize));
            onCacheModeChanged?.({
              cacheMode: 'partial',
              totalRecords: totalCount,
              maxCachedRows,
            });
          }

          onDataLoaded?.({
            data: loadedData as Array<Record<string, MJJsonValue>>,
            totalRecords: totalCount,
            pageNumber: 1,
            pageSize: currentPageSize,
            cacheMode: totalCount <= maxCachedRows ? 'full' : 'partial',
          });
        } else {
          setError(resultError);
          setData([]);
          setCacheMode('partial');
          onLoadError?.({
            error: resultError,
            extraFilter: extraFilter ?? undefined,
            entityName: effectiveEntityName,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load data';
        setError(msg);
        setData([]);
        setCacheMode('partial');
        onLoadError?.({
          error: msg,
          extraFilter: extraFilter ?? undefined,
          entityName: effectiveEntityName,
        });
      } finally {
        setLoading(false);
        setSortLoading(false);
      }
    };

    void loadInitialData();
  }, [entityName, viewId, viewName, extraFilter, activeCompositeFilter, effectiveOrderBy, refreshTrigger, maxCachedRows, utilities]);

  React.useEffect(() => {
    if (cacheMode === 'loading') return;

    const loadPage = async () => {
      if (cacheMode === 'full') {
        if (!allDataCache || allDataCache.length === 0) return;
        const startIdx = (currentPage - 1) * currentPageSize;
        const slice = allDataCache.slice(startIdx, startIdx + currentPageSize);
        setData(slice);
        onPageChanged?.({
          pageNumber: currentPage,
          pageSize: currentPageSize,
          totalRecords,
          totalPages: Math.ceil((totalRecords || 0) / currentPageSize),
          visibleRows: slice as Array<Record<string, MJJsonValue>>,
          cacheMode: 'full',
          cacheHit: true,
        });
      } else {
        const cachedPage = enablePageCache ? pageCache.get(currentPage) : undefined;
        if (cachedPage) {
          setData(cachedPage);
          onPageChanged?.({
            pageNumber: currentPage,
            pageSize: currentPageSize,
            totalRecords,
            totalPages: totalRecords ? Math.ceil(totalRecords / currentPageSize) : null,
            visibleRows: cachedPage as Array<Record<string, MJJsonValue>>,
            cacheMode: 'partial',
            cacheHit: true,
          });
        } else {
          setLoading(true);
          try {
            const skip = (currentPage - 1) * currentPageSize;
            let pageSuccess = false;
            let rows: Array<Record<string, MJRunViewCellValue>> = [];
            if ((viewId || viewName || activeCompositeFilter) && utilities?.views?.ExecuteView) {
              const execRes = await utilities.views.ExecuteView({
                viewId,
                viewName,
                entityName: effectiveEntityName || undefined,
                extraFilter: extraFilter || undefined,
                draftFilter: activeCompositeFilter,
                orderBy: currentOrderBy || undefined,
                maxRows: currentPageSize,
                startRow: skip,
              });
              pageSuccess = Boolean(execRes.RunViewResult?.Success);
              rows = execRes.RunViewResult?.Results || [];
            } else {
              const res = await utilities.rv.RunView({
                EntityName: effectiveEntityName,
                ExtraFilter: safeExtraFilter,
                OrderBy: effectiveOrderBy,
                ResultType: 'simple',
                MaxRows: currentPageSize,
                StartRow: skip,
              });
              pageSuccess = Boolean(res?.Success);
              rows = res?.Results || [];
            }
            if (pageSuccess) {
              setData(rows);
              if (enablePageCache) {
                const nextCache = new Map(pageCache);
                nextCache.set(currentPage, rows);
                if (nextCache.size > 10) {
                  const oldest = nextCache.keys().next().value;
                  if (oldest !== undefined) nextCache.delete(oldest);
                }
                setPageCache(nextCache);
              }
              onPageChanged?.({
                pageNumber: currentPage,
                pageSize: currentPageSize,
                totalRecords,
                totalPages: totalRecords ? Math.ceil(totalRecords / currentPageSize) : null,
                visibleRows: rows as Array<Record<string, MJJsonValue>>,
                cacheMode: 'partial',
                cacheHit: false,
              });
            }
          } finally {
            setLoading(false);
          }
        }
      }
    };

    void loadPage();
  }, [currentPage, cacheMode]);

  const handlePageChange = (nextPage: number) => {
    if (nextPage < 1) return;
    const maxPage = totalRecords ? Math.ceil(totalRecords / currentPageSize) : Infinity;
    if (nextPage > maxPage) return;
    setCurrentPage(nextPage);
  };

  const handlePageSizeChange = (nextSize: number) => {
    setCurrentPageSize(nextSize);
    setCurrentPage(1);
    if (cacheMode === 'full' && allDataCache) {
      setData(allDataCache.slice(0, nextSize));
    } else if (cacheMode === 'partial') {
      setPageCache(new Map());
      setRefreshTrigger((prev) => prev + 1);
    }
  };

  const handleSort = (sortEvent: MJJsonValue) => {
    if (!sortEvent || typeof sortEvent !== 'object' || !('sortState' in sortEvent)) return;
    const rawSortState = sortEvent.sortState;
    if (!rawSortState || typeof rawSortState !== 'object' || !('column' in rawSortState)) return;
    const column = typeof rawSortState.column === 'string' ? rawSortState.column : '';
    if (!column) return;
    const rawDir = 'direction' in rawSortState ? rawSortState.direction : null;
    const direction = rawDir === 'asc' || rawDir === 'desc' ? rawDir : null;

    if (direction === null) {
      setCurrentSortColumn(null);
      setCurrentSortDirection(null);
      setCurrentOrderBy(defaultOrderBy);
      if (cacheMode === 'full' && originalDataOrder) {
        setAllDataCache(originalDataOrder);
        setData(originalDataOrder.slice(0, currentPageSize));
        setCurrentPage(1);
      } else {
        setPageCache(new Map());
        setCurrentPage(1);
        setRefreshTrigger((prev) => prev + 1);
      }
    } else {
      const nextOrderBy = `${column} ${direction === 'asc' ? 'ASC' : 'DESC'}`;
      setCurrentSortColumn(column);
      setCurrentSortDirection(direction);
      if (cacheMode === 'full' && allDataCache) {
        const sorted = [...allDataCache].sort((a, b) => {
          const valA = a[column];
          const valB = b[column];
          if (valA == null) return 1;
          if (valB == null) return -1;
          if (typeof valA === 'string' && typeof valB === 'string') {
            const cmp = valA.localeCompare(valB);
            return direction === 'asc' ? cmp : -cmp;
          }
          if (typeof valA === 'number' && typeof valB === 'number') {
            return direction === 'asc' ? valA - valB : valB - valA;
          }
          const cmp = String(valA).localeCompare(String(valB));
          return direction === 'asc' ? cmp : -cmp;
        });
        setAllDataCache(sorted);
        const startIdx = (currentPage - 1) * currentPageSize;
        setData(sorted.slice(startIdx, startIdx + currentPageSize));
      } else {
        setSortLoading(true);
        setCurrentOrderBy(nextOrderBy);
        setPageCache(new Map());
        setCurrentPage(1);
        setRefreshTrigger((prev) => prev + 1);
      }
    }

    if (direction) {
      onSortChanged?.({ sortState: { column, direction } });
    }
  };

  const handleFilter = (filterInfo: { filterValue: string; matchingData: Array<Record<string, MJJsonValue>> }) => {
    const val =
      filterInfo && typeof filterInfo === 'object' && 'filterValue' in filterInfo && typeof filterInfo.filterValue === 'string'
        ? filterInfo.filterValue
        : '';
    setCurrentFilter(val);
    if (val && searchableData.length > 0) {
      const filtered = filterRowsByText(searchableData, fieldNames, val);
      setData(filtered);
      setTotalRecords(filtered.length);
      setCurrentPage(1);
      if (cacheMode === 'partial' && totalRecords != null && totalRecords > searchableData.length) {
        setShowFilterWarning(true);
      } else {
        setShowFilterWarning(false);
      }
    } else {
      if (cacheMode === 'full' && allDataCache) {
        const startIdx = (currentPage - 1) * currentPageSize;
        setData(allDataCache.slice(startIdx, startIdx + currentPageSize));
      } else if (cacheMode === 'partial' && pageCache.has(currentPage)) {
        setData(pageCache.get(currentPage) ?? []);
      }
      setShowFilterWarning(false);
    }
    onFilterChanged?.(filterInfo);
  };

  const handleRefresh = () => {
    setAllDataCache(null);
    setPageCache(new Map());
    setCurrentPage(1);
    setShowFilterWarning(false);
    setRefreshTrigger((prev) => prev + 1);
  };

  const paginationInfo = ViewingQueryHelpers
    ? ViewingQueryHelpers.computePaginationWindow(currentPage, currentPageSize, totalRecords, data?.length ?? 0)
    : {
        PageNumber: currentPage,
        PageSize: currentPageSize,
        StartRow: (currentPage - 1) * currentPageSize,
        TotalPages: totalRecords != null ? Math.ceil(totalRecords / currentPageSize) : null,
        StartRecord: totalRecords && totalRecords > 0 ? (currentPage - 1) * currentPageSize + 1 : 0,
        EndRecord: Math.min(currentPage * currentPageSize, totalRecords ?? (data?.length ?? 0)),
        HasPrevious: currentPage > 1,
        HasNext: totalRecords != null ? currentPage * currentPageSize < totalRecords : (data?.length ?? 0) === currentPageSize,
      };

  const exportEnabled = exportable !== false && Boolean(ExportableData);
  const exportTitle = exportLabel || effectiveEntityName || 'Data';
  const getExportRows = async (): Promise<
    Array<Record<string, MJRunViewCellValue>> | { rows: Array<Record<string, MJRunViewCellValue>>; note: string }
  > => {
    if (cacheMode === 'full' && allDataCache) {
      return filterRowsByText(allDataCache, fieldNames, currentFilter);
    }
    const exportFields = entityInfo ? Array.from(new Set([...autoDetectedPrimaryKeys, ...fieldNames])) : undefined;
    let rows: Array<Record<string, MJRunViewCellValue>> = [];
    let totalRowCount: number | null | undefined;
    if ((viewId || viewName || activeCompositeFilter) && utilities?.views?.ExecuteView) {
      const execRes = await utilities.views.ExecuteView({
        viewId,
        viewName,
        entityName: effectiveEntityName || undefined,
        extraFilter: extraFilter || undefined,
        draftFilter: activeCompositeFilter,
        orderBy: currentOrderBy || undefined,
        fields: exportFields,
        maxRows: ENTITY_EXPORT_MAX_ROWS,
        startRow: 0,
      });
      rows = execRes.RunViewResult?.Results || [];
      totalRowCount = execRes.TotalRowCount ?? execRes.RunViewResult?.TotalRowCount;
    } else {
      const rvRes = await utilities.rv.RunView({
        EntityName: effectiveEntityName,
        ExtraFilter: safeExtraFilter,
        OrderBy: effectiveOrderBy,
        Fields: exportFields,
        ResultType: 'simple',
        MaxRows: ENTITY_EXPORT_MAX_ROWS,
      });
      rows = rvRes?.Results || [];
      totalRowCount = rvRes?.TotalRowCount;
    }
    const filtered = filterRowsByText(rows, fieldNames, currentFilter);
    if (totalRowCount != null && totalRowCount > rows.length) {
      return {
        rows: filtered,
        note: `Partial export: only the first ${rows.length.toLocaleString()} of ${totalRowCount.toLocaleString()} records loaded.`,
      };
    }
    return filtered;
  };

  if (error) {
    return (
      <div
        style={{
          padding: '24px',
          border: `1px solid ${errorColor}`,
          borderRadius: '4px',
          backgroundColor: errorSurfaceColor,
          textAlign: 'center',
          color: errorStrongColor,
        }}
      >
        <div style={{ fontSize: '16px', fontWeight: 600, marginBottom: '6px' }}>Failed to Load Data</div>
        <div style={{ fontSize: '14px', marginBottom: '12px', color: textColor }}>{error}</div>
        <button
          type="button"
          onClick={handleRefresh}
          style={{
            padding: '6px 14px',
            backgroundColor: primaryColor,
            color: themeColors?.textInverse || 'var(--mj-text-inverse)',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
          }}
        >
          Retry
        </button>
      </div>
    );
  }

  if (loading && data === null) {
    return (
      <div style={{ padding: '40px', textAlign: 'center', color: mutedColor }}>
        Loading {effectiveEntityName || 'records'}...
      </div>
    );
  }

  const normalizedMode = ViewingQueryHelpers
    ? ViewingQueryHelpers.normalizeViewingMode(viewMode)
    : viewMode === 'cards' || viewMode === 'kanban' || viewMode === 'pivot'
      ? viewMode
      : 'grid';

  const activeRecords = data ?? [];

  return (
    <div style={{ width: '100%', position: 'relative', display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {showCacheModeIndicator && (
        <div
          style={{
            padding: '8px 12px',
            backgroundColor: cacheMode === 'full' ? successSurfaceColor : warningSurfaceColor,
            border: `1px solid ${cacheMode === 'full' ? successBorderColor : warningBorderColor}`,
            borderRadius: '4px',
            fontSize: '13px',
            color: cacheMode === 'full' ? successColor : warningColor,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>
            {cacheMode === 'full'
              ? `All ${totalRecords?.toLocaleString() || 0} records loaded (instant sort/filter)`
              : `Showing first ${maxCachedRows.toLocaleString()} of ${totalRecords?.toLocaleString() || '?'} records`}
          </span>
          {showRefreshButton && (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={loading}
              style={{
                padding: '4px 8px',
                backgroundColor: 'transparent',
                border: '1px solid currentColor',
                borderRadius: '3px',
                cursor: loading ? 'not-allowed' : 'pointer',
                fontSize: '12px',
                color: 'inherit',
              }}
            >
              Refresh
            </button>
          )}
        </div>
      )}

      {cacheMode === 'partial' && warnOnPartialResults && (
        <div
          style={{
            padding: '10px 14px',
            backgroundColor: warningSurfaceColor,
            border: `1px solid ${warningBorderColor}`,
            borderRadius: '4px',
            fontSize: '13px',
          }}
        >
          <div style={{ fontWeight: 600, color: warningStrongColor }}>Viewing Partial Results</div>
          <div style={{ color: warningTextColor }}>
            Loading {totalRecords?.toLocaleString()} records in paginated mode.
          </div>
        </div>
      )}

      {showFilterWarning && cacheMode === 'partial' && (
        <div
          style={{
            padding: '10px 14px',
            backgroundColor: infoSurfaceColor,
            border: `1px solid ${infoBorderColor}`,
            borderRadius: '4px',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            color: infoColor,
          }}
        >
          <span style={{ color: infoStrongColor }}>
            Searching {searchableData.length.toLocaleString()} cached records of {totalRecords?.toLocaleString()}.
          </span>
          <button
            type="button"
            onClick={() => setShowFilterWarning(false)}
            style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: infoColor }}
          >
            ×
          </button>
        </div>
      )}

      {showFilterPills && activeCompositeFilter && FilterPillBar && (
        <FilterPillBar
          filter={activeCompositeFilter}
          entityName={effectiveEntityName}
          onFilterChanged={(payload) => {
            if (payload && typeof payload === 'object' && !Array.isArray(payload) && 'filter' in payload) {
              const nextFilter = payload.filter;
              setActiveCompositeFilter(
                nextFilter && typeof nextFilter === 'object' && !Array.isArray(nextFilter)
                  ? (nextFilter as Record<string, MJJsonValue>)
                  : null,
              );
            }
          }}
          utilities={utilities}
          styles={styles}
          primitives={primitives}
          displays={displays}
          components={components}
          callbacks={callbacks}
          savedUserSettings={savedUserSettings}
          onSaveUserSettings={onSaveUserSettings}
        />
      )}

      <div style={{ position: 'relative' }}>
        {normalizedMode === 'cards' && RecordCardGrid ? (
          <RecordCardGrid
            records={activeRecords as Array<Record<string, MJJsonValue>>}
            entityName={effectiveEntityName}
            onCardClick={onRowClick}
            utilities={utilities}
            styles={styles}
            primitives={primitives}
            displays={displays}
            components={components}
            callbacks={callbacks}
            savedUserSettings={savedUserSettings}
            onSaveUserSettings={onSaveUserSettings}
          />
        ) : normalizedMode === 'kanban' && KanbanBoard ? (
          <KanbanBoard
            records={activeRecords as Array<Record<string, MJJsonValue>>}
            entityName={effectiveEntityName}
            groupByField={kanbanGroupByField}
            onCardClick={onRowClick}
            utilities={utilities}
            styles={styles}
            primitives={primitives}
            displays={displays}
            components={components}
            callbacks={callbacks}
            savedUserSettings={savedUserSettings}
            onSaveUserSettings={onSaveUserSettings}
          />
        ) : normalizedMode === 'pivot' && PivotMatrix ? (
          <PivotMatrix
            records={activeRecords as Array<Record<string, MJJsonValue>>}
            entityName={effectiveEntityName}
            rowFields={
              pivotConfig && Array.isArray(pivotConfig.rowFields)
                ? (pivotConfig.rowFields as string[])
                : undefined
            }
            columnFields={
              pivotConfig && Array.isArray(pivotConfig.columnFields)
                ? (pivotConfig.columnFields as string[])
                : undefined
            }
            utilities={utilities}
            styles={styles}
            primitives={primitives}
            displays={displays}
            components={components}
            callbacks={callbacks}
            savedUserSettings={savedUserSettings}
            onSaveUserSettings={onSaveUserSettings}
          />
        ) : DataGrid ? (
          <DataGrid
            data={activeRecords as Array<Record<string, MJJsonValue>>}
            entityName={effectiveEntityName}
            entityPrimaryKeys={autoDetectedPrimaryKeys}
            columns={columnDefinitions ?? undefined}
            sorting={false}
            paging={false}
            exportable={exportEnabled}
            exportLabel={exportTitle}
            exportGetRows={getExportRows}
            filtering={enableFiltering}
            selectionMode={selectionMode}
            autoFitColumns={autoFitColumns}
            onRowClick={onRowClick}
            onSelectionChanged={onSelectionChanged}
            onSortChanged={enableSorting ? handleSort : undefined}
            onFilterChanged={handleFilter}
            utilities={utilities}
            styles={styles}
            primitives={primitives}
            displays={displays}
            components={components}
            callbacks={callbacks}
            savedUserSettings={savedUserSettings}
            onSaveUserSettings={onSaveUserSettings}
          />
        ) : (
          <div
            style={{
              padding: '24px',
              border: `1px solid ${errorColor}`,
              borderRadius: '4px',
              backgroundColor: errorSurfaceColor,
              color: errorStrongColor,
              textAlign: 'center',
            }}
          >
            Error: DataGrid component not found in dependencies.
          </div>
        )}

        {sortLoading && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              backgroundColor: overlayColor,
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              zIndex: 10,
            }}
          >
            <div
              style={{
                padding: '12px 20px',
                backgroundColor: surfaceColor,
                border: `1px solid ${borderColor}`,
                borderRadius: '4px',
                color: bodyColor,
              }}
            >
              Sorting...
            </div>
          </div>
        )}
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          paddingTop: '10px',
          borderTop: `1px solid ${borderLightColor}`,
        }}
      >
        <div style={{ fontSize: '13px', color: bodyColor }}>
          {totalRecords != null ? (
            <span>
              {paginationInfo.StartRecord}-{paginationInfo.EndRecord} of {totalRecords.toLocaleString()}{' '}
              {effectiveEntityName || 'records'}
            </span>
          ) : (
            <span>
              Showing {activeRecords.length} {effectiveEntityName || 'records'}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          {showPageSizeChanger && (
            <select
              value={currentPageSize}
              onChange={(e) => handlePageSizeChange(Number(e.target.value))}
              style={{
                padding: '4px 8px',
                border: `1px solid ${borderColor}`,
                borderRadius: '4px',
                fontSize: '13px',
              }}
            >
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
              <option value={200}>200</option>
            </select>
          )}
          <button
            type="button"
            onClick={() => handlePageChange(currentPage - 1)}
            disabled={!paginationInfo.HasPrevious || loading}
            style={{
              padding: '5px 10px',
              backgroundColor: paginationInfo.HasPrevious && !loading ? surfaceColor : surfaceMutedColor,
              border: `1px solid ${borderColor}`,
              borderRadius: '4px',
              cursor: paginationInfo.HasPrevious && !loading ? 'pointer' : 'not-allowed',
              fontSize: '13px',
              color: textColor,
            }}
          >
            Previous
          </button>
          <span style={{ fontSize: '13px', color: textColor }}>
            Page {currentPage}
            {paginationInfo.TotalPages != null ? ` of ${paginationInfo.TotalPages}` : ''}
          </span>
          <button
            type="button"
            onClick={() => handlePageChange(currentPage + 1)}
            disabled={!paginationInfo.HasNext || loading}
            style={{
              padding: '5px 10px',
              backgroundColor: paginationInfo.HasNext && !loading ? surfaceColor : surfaceMutedColor,
              border: `1px solid ${borderColor}`,
              borderRadius: '4px',
              cursor: paginationInfo.HasNext && !loading ? 'pointer' : 'not-allowed',
              fontSize: '13px',
              color: textColor,
            }}
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
