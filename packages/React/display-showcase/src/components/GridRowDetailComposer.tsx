import { useEffect, useMemo, useState } from 'react';
import type { PlatformSQL } from '@memberjunction/core';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
  BuildNextAncestorKeys,
  CanExpandFurther,
  ClampMasterDetailMaxDepth,
  DEFAULT_DETAIL_PANEL_MAX_ROWS,
  MAX_DETAIL_PANEL_ROWS,
  FieldFormatterEngine,
  ResolveEffectiveDetailLayout,
  SelectRecordOverviewFields,
  TryBuildChildFilterClause,
  WouldCreateCycle,
  type DisplayFieldValue,
  type DisplayRecord,
  type GridDetailDashboardPanelConfig,
  type GridDetailPanelConfig,
  type GridDetailRecordOverviewPanelConfig,
  type GridDetailRelatedViewPanelConfig,
  type GridDetailSelfHierarchyPanelConfig,
  type GridMasterDetailSlotConfig,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import { DataGrid, type GridDetailRowContext } from '@memberjunction/display-react';
import { FetchLiveEntityDataset } from '../lib/mjapi-client.js';

export interface GridRowDetailComposerProps {
  Context: GridDetailRowContext;
  Schema: IDatasetSchema;
  AllRows: readonly DisplayRecord[];
  MasterDetail: GridMasterDetailSlotConfig;
  Provider?: GraphQLDataProvider | null;
  Depth?: number;
  AncestorKeys?: readonly string[];
}

interface ChildDatasetState {
  Loading: boolean;
  Error: string | null;
  Rows: readonly DisplayRecord[];
  Schema: IDatasetSchema | null;
}

function readRecordField(record: DisplayRecord, fieldName: string): DisplayFieldValue {
  if (fieldName in record) return record[fieldName];
  const lower = fieldName.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) return record[key];
  }
  return undefined;
}

function normalizeFaIcon(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return '';
  if (trimmed.includes('fa-')) {
    return /\bfa-(solid|regular|brands|light|thin|duotone)\b/.test(trimmed)
      ? trimmed
      : `fa-solid ${trimmed}`;
  }
  return trimmed;
}

function getPanelIcon(
  panel: GridDetailPanelConfig,
  schema: IDatasetSchema,
  provider?: GraphQLDataProvider | null,
): string {
  const explicit = panel.icon?.trim();
  if (explicit) return explicit;
  const parentEntity = provider?.Entities?.find((e) => e.Name.toLowerCase() === schema.Name.toLowerCase());
  const parentIcon = normalizeFaIcon(parentEntity?.Icon);
  switch (panel.type) {
    case 'record-overview':
      return parentIcon || 'fa-solid fa-id-card';
    case 'related-view': {
      const relEntity = provider?.Entities?.find(
        (e) => e.Name.toLowerCase() === panel.relatedEntityName.toLowerCase(),
      );
      const relIcon = normalizeFaIcon(relEntity?.Icon);
      if (relIcon) return relIcon;
      return panel.viewType === 'Chart' ? 'fa-solid fa-chart-column' : 'fa-solid fa-table-list';
    }
    case 'related-query':
      return panel.viewType === 'Chart' ? 'fa-solid fa-chart-column' : 'fa-solid fa-database';
    case 'self-hierarchy':
      return parentIcon || 'fa-solid fa-sitemap';
    case 'form-contribution':
      return parentIcon || 'fa-solid fa-puzzle-piece';
    case 'dashboard':
      return 'fa-solid fa-gauge-high';
    case 'custom-slot':
      return 'fa-solid fa-sliders';
  }
}

function getPanelTitle(panel: GridDetailPanelConfig, schema: IDatasetSchema): string {
  if (panel.title && panel.title.trim().length > 0) return panel.title;
  switch (panel.type) {
    case 'record-overview':
      return 'Record Overview';
    case 'related-view':
      return panel.relatedEntityName;
    case 'related-query':
      return panel.queryName || 'Query Results';
    case 'self-hierarchy':
      return `Child ${schema.DisplayName ?? schema.Name}`;
    case 'form-contribution':
      return panel.contributionKey || panel.registrationKey || 'Form Panel';
    case 'dashboard':
      return panel.dashboardName || panel.boundEntityName || 'Record Dashboard';
    case 'custom-slot':
      return 'Details';
  }
}

function DashboardDetailPanelView(props: {
  Panel: GridDetailDashboardPanelConfig;
  Record: DisplayRecord;
  RowKey: string;
}) {
  const { Panel, Record: rec, RowKey } = props;
  const fkField = Panel.sourceForeignKeyField?.trim();
  const boundKeyValue = fkField ? readRecordField(rec, fkField) : RowKey;
  const formattedKey =
    boundKeyValue === null || boundKeyValue === undefined || String(boundKeyValue).trim().length === 0
      ? '—'
      : String(boundKeyValue);
  const bindingEntries = Object.entries(Panel.propertyBindings ?? {});

  return (
    <div className="mj-detail-overview-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
      <div className="mj-detail-kv">
        <span className="mj-detail-kv-label">Dashboard</span>
        <span className="mj-detail-kv-value">{Panel.dashboardName || Panel.title || Panel.dashboardId}</span>
      </div>
      <div className="mj-detail-kv">
        <span className="mj-detail-kv-label">Bound Entity</span>
        <span className="mj-detail-kv-value">{Panel.boundEntityName}</span>
      </div>
      <div className="mj-detail-kv">
        <span className="mj-detail-kv-label">{fkField ? `Bound Key (${fkField})` : 'Bound Record Key'}</span>
        <span className="mj-detail-kv-value">{formattedKey}</span>
      </div>
      {bindingEntries.map(([propName, sourceField]) => {
        const val = readRecordField(rec, sourceField);
        return (
          <div key={propName} className="mj-detail-kv">
            <span className="mj-detail-kv-label">{propName}</span>
            <span className="mj-detail-kv-value">{val === null || val === undefined ? '—' : String(val)}</span>
          </div>
        );
      })}
    </div>
  );
}

function RecordOverviewPanelView(props: {
  Panel: GridDetailRecordOverviewPanelConfig;
  Record: DisplayRecord;
  Schema: IDatasetSchema;
}) {
  const { Panel, Record, Schema } = props;
  const fields = useMemo(
    () => SelectRecordOverviewFields(Schema, Record, Panel.fields),
    [Schema, Record, Panel.fields],
  );
  const colsClass = Panel.columns === 2 ? 'cols-2' : Panel.columns === 4 ? 'cols-4' : '';
  const modeClass = Panel.mode === 'form-section' ? 'mode-form-section' : '';

  return (
    <div className={`mj-detail-overview-grid ${colsClass} ${modeClass}`.trim()}>
      {fields.map((field) => {
        const raw = readRecordField(Record, field.Name);
        const displayVal = field.DisplayValueField ? (readRecordField(Record, field.DisplayValueField) ?? raw) : raw;
        const formatted = FieldFormatterEngine.FormatDisplayValue(displayVal, field, { EmptyPlaceholder: '—' });
        const isStatus =
          field.SemanticRole === 'status' ||
          field.Name.toLowerCase() === 'status' ||
          field.Name.toLowerCase() === 'state';
        return (
          <div key={field.Name} className="mj-detail-field-item">
            <span className="mj-detail-field-label">{field.DisplayName || field.Name}</span>
            {isStatus && formatted !== '—' ? (
              <span className="mj-detail-status-pill">{formatted}</span>
            ) : (
              <span className="mj-detail-field-value">{formatted}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function NestedChildPanelView(props: {
  Panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig;
  ParentRecord: DisplayRecord;
  ParentRowKey: string;
  ParentSchema: IDatasetSchema;
  AllRows: readonly DisplayRecord[];
  ParentMasterDetail: GridMasterDetailSlotConfig;
  Provider?: GraphQLDataProvider | null;
  Depth: number;
  AncestorKeys: readonly string[];
}) {
  const {
    Panel,
    ParentRecord,
    ParentRowKey,
    ParentSchema,
    AllRows,
    ParentMasterDetail,
    Provider,
    Depth,
    AncestorKeys,
  } = props;

  const isCycle = WouldCreateCycle(AncestorKeys, ParentRowKey, ParentSchema.Name);
  const effectiveMaxDepth = ClampMasterDetailMaxDepth(ParentMasterDetail.maxDepth);
  const canExpand = CanExpandFurther(AncestorKeys, ParentRowKey, effectiveMaxDepth, ParentSchema.Name);
  const defaultPk = ParentSchema.KeyFields?.[0] ?? 'ID';
  const sqlServerResult = TryBuildChildFilterClause(Panel, ParentRecord, 'sqlserver', defaultPk);
  const postgresResult = TryBuildChildFilterClause(Panel, ParentRecord, 'postgresql', defaultPk);
  const filterResult = sqlServerResult.Ok ? postgresResult : sqlServerResult;
  const platformFilter: PlatformSQL | null =
    sqlServerResult.Ok && postgresResult.Ok
      ? {
          default: sqlServerResult.Clause,
          sqlserver: sqlServerResult.Clause,
          postgresql: postgresResult.Clause,
        }
      : null;
  const filterKey = platformFilter ? `${platformFilter.sqlserver}|${platformFilter.postgresql}` : null;
  const nextAncestors = useMemo(
    () => BuildNextAncestorKeys(AncestorKeys, ParentRowKey, ParentSchema.Name),
    [AncestorKeys, ParentRowKey, ParentSchema.Name],
  );

  const [state, setState] = useState<ChildDatasetState>({
    Loading: false,
    Error: null,
    Rows: [],
    Schema: Panel.type === 'self-hierarchy' ? ParentSchema : null,
  });

  const panelType = Panel.type;
  const panelTargetEntity = Panel.type === 'related-view' ? Panel.relatedEntityName : ParentSchema.Name;
  const panelMaxRows = Math.min(Math.max(1, Math.floor(Panel.maxRows ?? DEFAULT_DETAIL_PANEL_MAX_ROWS)), MAX_DETAIL_PANEL_ROWS);
  const panelSelfKeyField = Panel.type === 'self-hierarchy' ? (Panel.keyField ?? defaultPk) : defaultPk;
  const panelSelfParentField = Panel.type === 'self-hierarchy' ? Panel.parentKeyField : '';

  useEffect(() => {
    if (isCycle || !canExpand || !platformFilter) return;
    let canceled = false;

    if (panelType === 'self-hierarchy') {
      const parentVal = readRecordField(ParentRecord, panelSelfKeyField);
      const localMatches = AllRows.filter((row) => {
        const childParentVal = readRecordField(row, panelSelfParentField);
        if (childParentVal === null || childParentVal === undefined || parentVal === null || parentVal === undefined) {
          return false;
        }
        return String(childParentVal).toLowerCase() === String(parentVal).toLowerCase();
      });

      if (localMatches.length > 0 || !Provider) {
        setState({ Loading: false, Error: null, Rows: localMatches, Schema: ParentSchema });
        return;
      }
    }

    if (!Provider) {
      setState({
        Loading: false,
        Error: 'Connect to MJAPI to load related entity rows.',
        Rows: [],
        Schema: null,
      });
      return;
    }

    setState((prev) => ({ ...prev, Loading: true, Error: null }));
    void FetchLiveEntityDataset(
      Provider,
      panelTargetEntity,
      panelMaxRows,
      platformFilter,
    )
      .then((payload) => {
        if (canceled) return;
        setState({
          Loading: false,
          Error: null,
          Rows: payload.Rows,
          Schema: payload.Schema,
        });
      })
      .catch((err: unknown) => {
        if (canceled) return;
        setState({
          Loading: false,
          Error: err instanceof Error ? err.message : 'Failed to load nested records.',
          Rows: [],
          Schema: null,
        });
      });

    return () => {
      canceled = true;
    };
  // Primitive dependency keys prevent spurious refetches when parent re-renders with new object references
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCycle, canExpand, filterKey, panelType, panelTargetEntity, panelMaxRows, panelSelfKeyField, panelSelfParentField, AllRows, Provider]);

  if (isCycle) {
    return (
      <div className="mj-detail-state-box is-warning" role="status" data-testid="showcase-cycle-guard">
        Circular hierarchy reference detected; further expansion stopped.
      </div>
    );
  }
  if (!canExpand) {
    return (
      <div className="mj-detail-state-box is-warning" role="status" data-testid="showcase-depth-guard">
        Maximum nesting depth reached ({effectiveMaxDepth}).
      </div>
    );
  }
  if (!filterResult.Ok) {
    return (
      <div
        className={filterResult.Reason === 'invalid-config' ? 'mj-detail-state-box is-warning' : 'mj-detail-state-box'}
        role="status"
        data-testid={filterResult.Reason === 'invalid-config' ? 'showcase-invalid-config' : undefined}
      >
        {filterResult.Reason === 'invalid-config'
          ? filterResult.Error
          : 'No parent key available for nested query.'}
      </div>
    );
  }
  if (state.Loading) {
    return (
      <div className="mj-detail-state-box" role="status" aria-busy="true">
        Loading nested records...
      </div>
    );
  }
  if (state.Error) {
    return (
      <div className="mj-detail-state-box is-error" role="alert">
        {state.Error}
      </div>
    );
  }
  if (state.Rows.length === 0) {
    if (Panel.type === 'self-hierarchy' && Panel.showEmptyChildrenState === false) {
      return null;
    }
    return <div className="mj-detail-state-box">No matching child records.</div>;
  }

  const childSchema = state.Schema ?? ParentSchema;
  const nestedMasterDetail: GridMasterDetailSlotConfig | undefined =
    Panel.type === 'self-hierarchy' ? ParentMasterDetail : Panel.masterDetail;
  const nestedExpandable = Boolean(nestedMasterDetail?.enabled);

  return (
    <div className="mj-detail-nested-host">
      <DataGrid
        Data={state.Rows}
        Schema={childSchema}
        Depth={Depth + 1}
        Config={{
          showToolbar: false,
          showColumnFilters: false,
          ...(nestedMasterDetail ? { masterDetail: nestedMasterDetail } : {}),
        }}
        RowExpandable={nestedExpandable}
        RenderDetailRow={
          nestedExpandable && nestedMasterDetail
            ? (childCtx) => (
                <GridRowDetailComposer
                  Context={childCtx}
                  Schema={childSchema}
                  AllRows={Panel.type === 'self-hierarchy' ? AllRows : state.Rows}
                  MasterDetail={nestedMasterDetail}
                  Provider={Provider}
                  Depth={Depth + 1}
                  AncestorKeys={nextAncestors}
                />
              )
            : undefined
        }
        AriaLabel={getPanelTitle(Panel, ParentSchema)}
      />
    </div>
  );
}

/** Declarative React Master-Detail composer rendering Stacked/Tabbed Overview, Self-Hierarchy, and Related-View panels. */
export function GridRowDetailComposer(props: GridRowDetailComposerProps) {
  const {
    Context,
    Schema,
    AllRows,
    MasterDetail,
    Provider,
    Depth = 0,
    AncestorKeys = [],
  } = props;

  const panels = useMemo<readonly GridDetailPanelConfig[]>(() => {
    if (MasterDetail.panels && MasterDetail.panels.length > 0) {
      return MasterDetail.panels;
    }
    return [
      {
        id: 'default-overview',
        type: 'record-overview',
        title: `Record Overview · Row #${Context.RowIndex + 1}`,
        columns: 3,
        showOpenRecordButton: false,
      },
    ];
  }, [MasterDetail.panels, Context.RowIndex]);

  const layout = ResolveEffectiveDetailLayout(MasterDetail);
  const [activeTabId, setActiveTabId] = useState<string>(panels[0]?.id ?? '');

  useEffect(() => {
    if (!panels.some((p) => p.id === activeTabId)) {
      setActiveTabId(panels[0]?.id ?? '');
    }
  }, [panels, activeTabId]);

  const visiblePanels =
    layout === 'tabbed' && panels.length > 1
      ? panels.filter((p) => p.id === activeTabId)
      : panels;

  return (
    <div
      className="mj-detail-composer"
      role="region"
      aria-label={`Details for row ${Context.RowKey}`}
      data-testid="grid-detail-panel"
      data-layout={layout}
      data-depth={Depth + 1}
    >
      {layout === 'tabbed' && panels.length > 1 ? (
        <div className="mj-detail-tabs" role="tablist" aria-label="Row detail panels">
          {panels.map((panel) => (
            <button
              key={panel.id}
              type="button"
              role="tab"
              className={`mj-detail-tab ${activeTabId === panel.id ? 'active' : ''}`}
              aria-selected={activeTabId === panel.id}
              onClick={() => setActiveTabId(panel.id)}
            >
              <i className={`${getPanelIcon(panel, Schema, Provider)} mj-detail-tab-icon`} aria-hidden="true" />
              <span>{getPanelTitle(panel, Schema)}</span>
            </button>
          ))}
        </div>
      ) : null}

      {visiblePanels.map((panel) => (
        <section key={panel.id} className="mj-detail-panel-card" data-panel-type={panel.type}>
          <div className="mj-detail-panel-header">
            <div className="mj-detail-panel-title-wrap">
              <h4 className="mj-detail-panel-title">{getPanelTitle(panel, Schema)}</h4>
              {panel.type === 'related-view' ? (
                <span className="mj-detail-panel-meta">
                  {panel.relatedEntityName} · {panel.viewType ?? 'Grid'}
                </span>
              ) : panel.type === 'self-hierarchy' ? (
                <span className="mj-detail-panel-meta">Children via {panel.parentKeyField}</span>
              ) : panel.type === 'dashboard' ? (
                <span className="mj-detail-panel-meta">{panel.boundEntityName} · Record Dashboard</span>
              ) : null}
            </div>
            <button
              type="button"
              className="showcase-btn showcase-btn-sm"
              onClick={Context.Collapse}
            >
              Collapse
            </button>
          </div>

          {panel.type === 'record-overview' ? (
            <RecordOverviewPanelView Panel={panel} Record={Context.Record} Schema={Schema} />
          ) : panel.type === 'related-view' || panel.type === 'self-hierarchy' ? (
            <NestedChildPanelView
              Panel={panel}
              ParentRecord={Context.Record}
              ParentRowKey={Context.RowKey}
              ParentSchema={Schema}
              AllRows={AllRows}
              ParentMasterDetail={MasterDetail}
              Provider={Provider}
              Depth={Depth}
              AncestorKeys={AncestorKeys}
            />
          ) : panel.type === 'dashboard' ? (
            <DashboardDetailPanelView Panel={panel} Record={Context.Record} RowKey={Context.RowKey} />
          ) : (
            <div className="mj-detail-state-box">Custom detail slot ({panel.title ?? panel.id}).</div>
          )}
        </section>
      ))}
    </div>
  );
}
