import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EvaluateDisplayAvailability,
  type BuiltInViewTypeName,
  type IDisplayConfiguration,
  type IFieldDisplayOverride,
  type SortDirection,
} from '@memberjunction/display-core';
import type { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import {
  ApplyFieldOverridesToSchema,
  ApplySmartDefaultsToAllViewTypes,
  ApplyUniversalSettingsToRows,
  BuildSmartConfigForViewType,
  CreateDefaultDisplayConfiguration,
  GetViewTypeConfig,
  ReplaceViewTypeConfig,
  UpdateUniversalSettings,
  UpdateViewTypeConfigProperty,
  UpsertFieldOverride,
} from '../lib/display-config-state.js';
import {
  ConnectToLiveMJAPI,
  FetchLiveEntityDataset,
  FetchLiveQueryDataset,
  ToShowcaseError,
  type DataSourceKind,
  type EntityCatalogItem,
  type LiveDatasetPayload,
  type QueryCatalogItem,
  type ShowcaseQueryError,
} from '../lib/mjapi-client.js';
import {
  ResolveInitialConnectionSettings,
  type MJAPIConnectionSettings,
} from '../lib/mjapi-config.js';
import { BindingRequestShowcasePanel } from './BindingRequestShowcasePanel.js';
import { ConnectionBar } from './ConnectionBar.js';
import { DataSourceSidebar } from './DataSourceSidebar.js';
import { DisplayStage, type ShowcaseEventRecord } from './DisplayStage.js';
import { EntityFormDrawer, type FormNavigationEntry } from './EntityFormDrawer.js';
import { HeaderBar, type ConnectionStatus, type ShowcaseSurfaceTab, type ShowcaseTheme } from './HeaderBar.js';
import { HtmlEditorSection } from './HtmlEditorSection.js';
import { CalendarShowcaseTab } from './CalendarShowcaseTab.js';
import { InboxShowcaseTab } from './InboxShowcaseTab.js';
import { MediaStudioShowcaseTab } from './MediaStudioShowcaseTab.js';
import { RecordDigestsShowcaseTab } from './RecordDigestsShowcaseTab.js';
import { SchedulingShowcaseTab } from './SchedulingShowcaseTab.js';
import { ModalityTabs, type HierarchyRenderMode } from './ModalityTabs.js';
import { PropertySheet } from './PropertySheet.js';
import { RecordPreviewShowcasePanel } from './RecordPreviewShowcasePanel.js';
import { StateBanner } from './StateBanner.js';

const DEFAULT_MAX_ROWS = 100; // Sensible initial live preview limit before user increases it
const MAX_EVENT_LOG_ENTRIES = 60; // Bounds on-screen interactive event inspector history

export interface AppProps {
  InitialSettings?: MJAPIConnectionSettings;
  AutoConnect?: boolean;
}

/** Root L5R host application for the MemberJunction React Display Showcase. */
export function App(props: AppProps) {
  const initialSettings = useMemo(
    () =>
      props.InitialSettings ??
      ResolveInitialConnectionSettings(
        {
          BaseUrl: import.meta.env.VITE_MJAPI_URL,
          WsUrl: import.meta.env.VITE_MJAPI_WS_URL,
          Token: import.meta.env.VITE_MJAPI_TOKEN,
          UserApiKey: import.meta.env.VITE_MJAPI_API_KEY,
        },
        typeof window !== 'undefined' ? window.location.search : '',
      ),
    [props.InitialSettings],
  );

  const [settings, setSettings] = useState<MJAPIConnectionSettings>(initialSettings);
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [connectionError, setConnectionError] = useState<ShowcaseQueryError | null>(null);
  const [provider, setProvider] = useState<GraphQLDataProvider | null>(null);
  const [userName, setUserName] = useState<string | null>(null);
  const [entities, setEntities] = useState<EntityCatalogItem[]>([]);
  const [queries, setQueries] = useState<QueryCatalogItem[]>([]);

  const [sourceKind, setSourceKind] = useState<DataSourceKind>('entity');
  const [selectedEntityName, setSelectedEntityName] = useState<string | null>(null);
  const [selectedQueryId, setSelectedQueryId] = useState<string | null>(null);
  const [maxRows, setMaxRows] = useState<number>(DEFAULT_MAX_ROWS);
  const [extraFilter, setExtraFilter] = useState<string>('');
  const [queryParams, setQueryParams] = useState<Record<string, string>>({});

  const [dataset, setDataset] = useState<LiveDatasetPayload | null>(null);
  const [datasetLoading, setDatasetLoading] = useState<boolean>(false);
  const [datasetError, setDatasetError] = useState<ShowcaseQueryError | null>(null);

  const [activeViewType, setActiveViewType] = useState<BuiltInViewTypeName>('Grid');
  const [hierarchyMode, setHierarchyMode] = useState<HierarchyRenderMode>('canvas');
  const [displayConfig, setDisplayConfig] = useState<IDisplayConfiguration>(() =>
    CreateDefaultDisplayConfiguration(),
  );

  const [theme, setTheme] = useState<ShowcaseTheme>(() => {
    if (typeof window !== 'undefined') {
      const t = new URLSearchParams(window.location.search).get('theme');
      if (t === 'dark' || t === 'light') return t;
    }
    return 'light';
  });
  const [activeSurfaceTab, setActiveSurfaceTab] = useState<ShowcaseSurfaceTab>(() => {
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab');
      if (tab === 'inbox' || tab === 'scheduling' || tab === 'media' || tab === 'record-digests' || tab === 'displays') return tab;
    }
    return 'displays';
  });
  const [showBindingRequestDemo, setShowBindingRequestDemo] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('demo') === 'binding-request';
    }
    return false;
  });
  const [showConnectionBar, setShowConnectionBar] = useState<boolean>(true);
  const [showPropertySheet, setShowPropertySheet] = useState<boolean>(true);
  const [showHtmlEditor, setShowHtmlEditor] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('section') === 'html-editor';
  });

  const skipAutoConnect = useMemo(() => {
    if (props.AutoConnect !== undefined) {
      return !props.AutoConnect;
    }
    if (typeof window === 'undefined') {
      return false;
    }
    const params = new URLSearchParams(window.location.search);
    const autoConnectParam = params.get('autoconnect')?.toLowerCase();
    return params.get('section') === 'html-editor' || autoConnectParam === '0' || autoConnectParam === 'false';
  }, [props.AutoConnect]);
  const [events, setEvents] = useState<ShowcaseEventRecord[]>([]);
  const [cancelBeforeEvents, setCancelBeforeEvents] = useState<boolean>(false);
  const [formStack, setFormStack] = useState<FormNavigationEntry[]>([]);

  const autoConnectedRef = useRef(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const loadDataset = useCallback(
    async (
      activeProvider: GraphQLDataProvider,
      kind: DataSourceKind,
      entityName: string | null,
      queryId: string | null,
      rowLimit: number,
      filter: string,
      params: Record<string, string>,
    ) => {
      if (kind === 'entity' && !entityName) return;
      if (kind === 'query' && !queryId) return;

      setDatasetLoading(true);
      setDatasetError(null);
      try {
        const nextDataset =
          kind === 'entity'
            ? await FetchLiveEntityDataset(activeProvider, entityName ?? '', rowLimit, filter)
            : await FetchLiveQueryDataset(activeProvider, queryId ?? '', rowLimit, params);
        setDataset(nextDataset);
        setDisplayConfig((prev) => ApplySmartDefaultsToAllViewTypes(prev, nextDataset.Schema, nextDataset.Rows));
      } catch (error) {
        setDataset(null);
        setDatasetError(ToShowcaseError(error));
      } finally {
        setDatasetLoading(false);
      }
    },
    [],
  );

  const handleConnect = useCallback(
    async (nextSettings: MJAPIConnectionSettings) => {
      setSettings(nextSettings);
      setStatus('connecting');
      setConnectionError(null);
      setDataset(null);
      setDatasetError(null);

      try {
        const result = await ConnectToLiveMJAPI(nextSettings);
        setProvider(result.Provider);
        setUserName(result.UserName);
        setEntities(result.Entities);
        setQueries(result.Queries);
        setStatus('connected');

        const preferredDefaultEntities = ['MJ: Entities', 'MJ: Queries'];
        const firstEntity =
          preferredDefaultEntities
            .map((name) => result.Entities.find((e) => e.Name === name)?.Name)
            .find((name): name is string => Boolean(name)) ??
          result.Entities[0]?.Name ??
          null;
        const firstQuery = result.Queries[0]?.ID ?? null;
        setSelectedEntityName(firstEntity);
        setSelectedQueryId(firstQuery);

        if (firstEntity) {
          setSourceKind('entity');
          await loadDataset(result.Provider, 'entity', firstEntity, firstQuery, maxRows, extraFilter, queryParams);
        } else if (firstQuery) {
          setSourceKind('query');
          await loadDataset(result.Provider, 'query', firstEntity, firstQuery, maxRows, extraFilter, queryParams);
        }
      } catch (error) {
        const structured = ToShowcaseError(error);
        setProvider(null);
        setUserName(null);
        setEntities([]);
        setQueries([]);
        setConnectionError(structured);
        setStatus(structured.Kind === 'auth' ? 'auth' : 'error');
      }
    },
    [extraFilter, loadDataset, maxRows, queryParams],
  );

  useEffect(() => {
    if (!skipAutoConnect && !autoConnectedRef.current) {
      autoConnectedRef.current = true;
      void handleConnect(initialSettings);
    }
  }, [handleConnect, initialSettings, skipAutoConnect]);

  const handleDisconnect = () => {
    setProvider(null);
    setUserName(null);
    setEntities([]);
    setQueries([]);
    setDataset(null);
    setDatasetError(null);
    setConnectionError(null);
    setSelectedEntityName(null);
    setSelectedQueryId(null);
    setStatus('disconnected');
  };

  const handleSelectEntity = (entityName: string) => {
    setSourceKind('entity');
    setSelectedEntityName(entityName);
    if (provider) {
      void loadDataset(provider, 'entity', entityName, selectedQueryId, maxRows, extraFilter, queryParams);
    }
  };

  const handleSelectQuery = (queryId: string) => {
    setSourceKind('query');
    setSelectedQueryId(queryId);
    setQueryParams({});
    if (provider) {
      void loadDataset(provider, 'query', selectedEntityName, queryId, maxRows, extraFilter, {});
    }
  };

  const handleReload = () => {
    if (!provider) return;
    void loadDataset(provider, sourceKind, selectedEntityName, selectedQueryId, maxRows, extraFilter, queryParams);
  };

  const handleRecordEvent = useCallback((entry: ShowcaseEventRecord) => {
    setEvents((prev) => [entry, ...prev].slice(0, MAX_EVENT_LOG_ENTRIES));
  }, []);

  const effectiveSchema = useMemo(
    () => (dataset ? ApplyFieldOverridesToSchema(dataset.Schema, displayConfig.universalSettings) : null),
    [dataset, displayConfig.universalSettings],
  );

  const effectiveRows = useMemo(
    () => (dataset ? ApplyUniversalSettingsToRows(dataset.Rows, displayConfig.universalSettings) : []),
    [dataset, displayConfig.universalSettings],
  );

  const availability = useMemo(
    () => (effectiveSchema ? EvaluateDisplayAvailability(effectiveSchema) : null),
    [effectiveSchema],
  );

  const activeViewConfig = useMemo(
    () => GetViewTypeConfig(displayConfig, activeViewType),
    [displayConfig, activeViewType],
  );

  const handleApplySmartDefaults = () => {
    if (!dataset) return;
    const nextViewConfig = BuildSmartConfigForViewType(activeViewType, dataset.Schema, activeViewConfig, dataset.Rows);
    setDisplayConfig((prev) => ReplaceViewTypeConfig(prev, activeViewType, nextViewConfig));
  };

  const handleUniversalSort = (field: string, direction: SortDirection) => {
    setDisplayConfig((prev) =>
      UpdateUniversalSettings(prev, {
        sort: field && direction ? [{ field, direction }] : [],
      }),
    );
  };

  const handleUpsertFieldOverride = (
    fieldName: string,
    patch: Partial<Omit<IFieldDisplayOverride, 'fieldName'>>,
  ) => {
    setDisplayConfig((prev) => UpsertFieldOverride(prev, fieldName, patch));
  };

  const renderMainStage = () => {
    if (status === 'connecting') {
      return (
        <StateBanner
          Tone="loading"
          Title="Connecting to live MJAPI..."
          Description={`Loading entity and query metadata from ${settings.BaseUrl}.`}
          TestId="state-connecting"
        />
      );
    }

    if (status === 'auth') {
      return (
        <StateBanner
          Tone="auth"
          Title="Authentication required for MJAPI"
          Description={connectionError?.Message ?? 'Provide a valid Bearer JWT or User API Key (mj_sk_*) in the Connection bar above.'}
          CodeHint="VITE_MJAPI_URL=http://localhost:4085\nVITE_MJAPI_API_KEY=mj_sk_your_key_here"
          Actions={
            <button
              type="button"
              className="showcase-btn"
              data-variant="primary"
              onClick={() => setShowConnectionBar(true)}
            >
              Open Connection Bar
            </button>
          }
          TestId="state-auth"
        />
      );
    }

    if (status === 'error') {
      return (
        <StateBanner
          Tone="error"
          Title="Could not connect to live MJAPI"
          Description={connectionError?.Message ?? `Failed to reach ${settings.BaseUrl}.`}
          CodeHint={`Expected live MJAPI endpoint: ${settings.BaseUrl}/graphql\nStart MJAPI on port 4085 or update VITE_MJAPI_URL.`}
          Actions={
            <button
              type="button"
              className="showcase-btn"
              data-variant="primary"
              onClick={() => void handleConnect(settings)}
            >
              Retry Connection
            </button>
          }
          TestId="state-connection-error"
        />
      );
    }

    if (status === 'disconnected' || !provider) {
      return (
        <StateBanner
          Tone="neutral"
          Title="Connect to live MJAPI to inspect all 13 React display modalities"
          Description="Connect to a running MJAPI server to browse live Entities and Queries."
          CodeHint={`Default endpoint: ${settings.BaseUrl}/graphql`}
          Actions={
            <button
              type="button"
              className="showcase-btn"
              data-variant="primary"
              onClick={() => void handleConnect(settings)}
            >
              Connect Now
            </button>
          }
          TestId="state-disconnected"
        />
      );
    }

    if (datasetLoading) {
      return (
        <StateBanner
          Tone="loading"
          Title="Loading live records..."
          Description={`Executing ${sourceKind === 'entity' ? 'RunView' : 'RunQuery'} against ${settings.BaseUrl}.`}
          TestId="state-loading-data"
        />
      );
    }

    if (datasetError) {
      return (
        <StateBanner
          Tone={datasetError.Kind === 'auth' ? 'auth' : 'error'}
          Title={datasetError.Kind === 'auth' ? 'Permission denied' : 'Query execution failed'}
          Description={datasetError.Message}
          Actions={
            <button
              type="button"
              className="showcase-btn"
              data-variant="primary"
              onClick={handleReload}
            >
              Retry
            </button>
          }
          TestId="state-dataset-error"
        />
      );
    }

    if (!dataset || !effectiveSchema) {
      return (
        <StateBanner
          Tone="neutral"
          Title="Select a live Entity or Query"
          Description="Choose a data source in the left sidebar to execute live queries and switch across all 13 @memberjunction/display-react modalities."
          TestId="state-no-source"
        />
      );
    }

    if (effectiveRows.length === 0) {
      return (
        <StateBanner
          Tone="neutral"
          Title={`No rows returned for "${dataset.SourceName}"`}
          Description="The live request succeeded with 0 matching records. Adjust the filter, query parameters, or pick another Entity or Query."
          Actions={
            <button type="button" className="showcase-btn" onClick={handleReload}>
              Re-run
            </button>
          }
          TestId="state-empty-rows"
        />
      );
    }

    return (
      <>
        <div className="showcase-stage-summary" data-testid="dataset-summary">
          <span>
            <strong>{dataset.SourceKind === 'entity' ? 'Entity' : 'Query'}:</strong> {dataset.SourceName}
          </span>
          <span>
            {effectiveRows.length} / {dataset.TotalRowCount} rows · {effectiveSchema.Fields.length} fields · {dataset.ExecutionTimeMs}ms
          </span>
          {sourceKind === 'entity' && selectedEntityName ? (
            <div className="showcase-form-actions">
              {effectiveRows.length > 0 ? (
                <button
                  type="button"
                  className="showcase-btn showcase-btn-sm"
                  data-variant="primary"
                  data-testid="showcase-open-first-form-btn"
                  onClick={() => {
                    const firstRow = effectiveRows[0];
                    const pkField = effectiveSchema.KeyFields?.[0];
                    const rowId = firstRow && pkField ? String(firstRow[pkField] ?? '') : '';
                    if (rowId) {
                      setFormStack([{ EntityName: selectedEntityName, RecordId: rowId }]);
                    }
                  }}
                >
                  Open Form
                </button>
              ) : null}
              <button
                type="button"
                className="showcase-btn showcase-btn-sm"
                data-testid="showcase-new-record-btn"
                onClick={() => setFormStack([{ EntityName: selectedEntityName, RecordId: null }])}
              >
                + New Record
              </button>
            </div>
          ) : null}
        </div>
        <DisplayStage
          ActiveViewType={activeViewType}
          HierarchyMode={hierarchyMode}
          Rows={effectiveRows}
          Schema={effectiveSchema}
          ViewConfig={activeViewConfig}
          Provider={provider}
          CancelBeforeEvents={cancelBeforeEvents}
          CanOpenEntityForm={sourceKind === 'entity' && Boolean(selectedEntityName)}
          OnOpenEntityForm={(recordId) => {
            if (selectedEntityName && recordId) {
              setFormStack([{ EntityName: selectedEntityName, RecordId: recordId }]);
            }
          }}
          OnRecordEvent={handleRecordEvent}
        />
      </>
    );
  };

  return (
    <div className="showcase-app" data-theme={theme} data-mj-ui-layer="L5" data-mj-ui-name="React Display Showcase">
      <HeaderBar
        Status={status}
        MJAPIBaseUrl={settings.BaseUrl}
        UserName={userName}
        EntityCount={entities.length}
        QueryCount={queries.length}
        Theme={theme}
        ActiveSurfaceTab={activeSurfaceTab}
        ShowConnectionBar={showConnectionBar}
        ShowPropertySheet={showPropertySheet}
        OnSelectSurfaceTab={setActiveSurfaceTab}
        ShowBindingRequestDemo={showBindingRequestDemo}
        OnToggleBindingRequestDemo={() => setShowBindingRequestDemo((v) => !v)}
        ShowHtmlEditor={showHtmlEditor}
        OnToggleConnectionBar={() => setShowConnectionBar((prev) => !prev)}
        OnToggleTheme={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}
        OnTogglePropertySheet={() => setShowPropertySheet((prev) => !prev)}
        OnToggleHtmlEditor={() => setShowHtmlEditor((prev) => !prev)}
      />

      {showConnectionBar && !showHtmlEditor ? (
        <ConnectionBar
          Settings={settings}
          IsConnecting={status === 'connecting'}
          IsConnected={status === 'connected'}
          OnConnect={(next) => void handleConnect(next)}
          OnDisconnect={handleDisconnect}
        />
      ) : null}

      {showBindingRequestDemo ? (
        <BindingRequestShowcasePanel />
      ) : activeSurfaceTab === 'calendar' ? (
        <div className="showcase-workspace">
          <CalendarShowcaseTab OnRecordEvent={handleRecordEvent} />
        </div>
      ) : activeSurfaceTab === 'inbox' ? (
        <div className="showcase-workspace">
          <InboxShowcaseTab OnRecordEvent={handleRecordEvent} />
        </div>
      ) : activeSurfaceTab === 'scheduling' ? (
        <div className="showcase-workspace">
          <SchedulingShowcaseTab OnRecordEvent={handleRecordEvent} />
        </div>
      ) : activeSurfaceTab === 'media' ? (
        <div className="showcase-workspace">
          <MediaStudioShowcaseTab Provider={provider} />
        </div>
      ) : activeSurfaceTab === 'record-digests' ? (
        <div className="showcase-workspace">
          <RecordDigestsShowcaseTab OnRecordEvent={handleRecordEvent} />
        </div>
      ) : (
        <>
          <RecordPreviewShowcasePanel OnRecordEvent={handleRecordEvent} />

          <div className="showcase-workspace">
            {!showHtmlEditor ? (
              <DataSourceSidebar
                SourceKind={sourceKind}
                Entities={entities}
                Queries={queries}
                SelectedEntityName={selectedEntityName}
                SelectedQueryId={selectedQueryId}
                MaxRows={maxRows}
                ExtraFilter={extraFilter}
                QueryParams={queryParams}
                IsLoading={datasetLoading}
                IsConnected={status === 'connected'}
                OnSourceKindChange={setSourceKind}
                OnSelectEntity={handleSelectEntity}
                OnSelectQuery={handleSelectQuery}
                OnMaxRowsChange={setMaxRows}
                OnExtraFilterChange={setExtraFilter}
                OnQueryParamChange={(name, value) =>
                  setQueryParams((prev) => ({ ...prev, [name]: value }))
                }
                OnReload={handleReload}
              />
            ) : null}

            <main id="showcase-main" className="showcase-main">
              {showHtmlEditor ? (
                <div className="showcase-stage">
                  <HtmlEditorSection />
                </div>
              ) : (
                <>
                  <ModalityTabs
                    ActiveViewType={activeViewType}
                    Availability={availability}
                    HierarchyMode={hierarchyMode}
                    OnSelectViewType={setActiveViewType}
                    OnHierarchyModeChange={setHierarchyMode}
                  />
                  <div
                    id="showcase-tabpanel"
                    role="tabpanel"
                    aria-labelledby={`tab-${activeViewType}`}
                    className="showcase-stage"
                  >
                    {renderMainStage()}
                  </div>
                </>
              )}
            </main>

            {showPropertySheet && !showHtmlEditor ? (
              <PropertySheet
                ActiveViewType={activeViewType}
                DisplayConfig={displayConfig}
                ActiveViewConfig={activeViewConfig}
                Schema={effectiveSchema}
                Events={events}
                CancelBeforeEvents={cancelBeforeEvents}
                OnUpdateViewProperty={(prop, value) =>
                  setDisplayConfig((prev) => UpdateViewTypeConfigProperty(prev, activeViewType, prop, value))
                }
                OnUpdateUniversalSearch={(searchText) =>
                  setDisplayConfig((prev) => UpdateUniversalSettings(prev, { searchText }))
                }
                OnUpdateUniversalSort={handleUniversalSort}
                OnUpsertFieldOverride={handleUpsertFieldOverride}
                OnApplySmartDefaults={handleApplySmartDefaults}
                OnReplaceFullConfig={setDisplayConfig}
                OnToggleCancelBeforeEvents={setCancelBeforeEvents}
                OnClearEvents={() => setEvents([])}
              />
            ) : null}
          </div>
        </>
      )}

      {provider && formStack.length > 0 ? (
        <EntityFormDrawer
          Stack={formStack}
          Provider={provider}
          OnNavigate={(entityName, recordId) =>
            setFormStack((prev) => [...prev, { EntityName: entityName, RecordId: recordId }])
          }
          OnBack={() => setFormStack((prev) => prev.slice(0, -1))}
          OnClose={() => setFormStack([])}
          OnSaved={() => handleReload()}
          OnDeleted={() => {
            setFormStack([]);
            handleReload();
          }}
        />
      ) : null}
    </div>
  );
}
