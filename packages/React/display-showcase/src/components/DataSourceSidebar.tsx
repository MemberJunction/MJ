import { useMemo, useState } from 'react';
import type {
  DataSourceKind,
  EntityCatalogItem,
  QueryCatalogItem,
} from '../lib/mjapi-client.js';

export interface DataSourceSidebarProps {
  SourceKind: DataSourceKind;
  Entities: readonly EntityCatalogItem[];
  Queries: readonly QueryCatalogItem[];
  SelectedEntityName: string | null;
  SelectedQueryId: string | null;
  MaxRows: number;
  ExtraFilter: string;
  QueryParams: Record<string, string>;
  IsLoading: boolean;
  IsConnected: boolean;
  OnSourceKindChange: (kind: DataSourceKind) => void;
  OnSelectEntity: (entityName: string) => void;
  OnSelectQuery: (queryId: string) => void;
  OnMaxRowsChange: (maxRows: number) => void;
  OnExtraFilterChange: (filter: string) => void;
  OnQueryParamChange: (paramName: string, value: string) => void;
  OnReload: () => void;
}

const ROW_LIMIT_OPTIONS = [25, 50, 100, 250, 500] as const;

/** Left sidebar letting users browse and execute live MJ Entities and live MJ Queries. */
export function DataSourceSidebar(props: DataSourceSidebarProps) {
  const {
    SourceKind,
    Entities,
    Queries,
    SelectedEntityName,
    SelectedQueryId,
    MaxRows,
    ExtraFilter,
    QueryParams,
    IsLoading,
    IsConnected,
    OnSourceKindChange,
    OnSelectEntity,
    OnSelectQuery,
    OnMaxRowsChange,
    OnExtraFilterChange,
    OnQueryParamChange,
    OnReload,
  } = props;

  const [searchText, setSearchText] = useState('');

  const filteredEntities = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return Entities;
    return Entities.filter(
      (item) =>
        item.DisplayName.toLowerCase().includes(q) ||
        item.Name.toLowerCase().includes(q) ||
        item.SchemaName.toLowerCase().includes(q),
    );
  }, [Entities, searchText]);

  const filteredQueries = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return Queries;
    return Queries.filter(
      (item) =>
        item.Name.toLowerCase().includes(q) ||
        item.Category.toLowerCase().includes(q) ||
        item.Description.toLowerCase().includes(q),
    );
  }, [Queries, searchText]);

  const selectedQuery = useMemo(
    () => Queries.find((q) => q.ID === SelectedQueryId) ?? null,
    [Queries, SelectedQueryId],
  );

  const hasVisibleOptions =
    IsConnected &&
    (SourceKind === 'entity' ? filteredEntities.length > 0 : filteredQueries.length > 0);

  return (
    <aside className="showcase-sidebar" aria-label="Live MJ data sources">
      <div className="showcase-sidebar-header">
        <div className="showcase-segmented" role="group" aria-label="Data source type">
          <button
            type="button"
            className="showcase-segmented-btn"
            aria-pressed={SourceKind === 'entity'}
            onClick={() => OnSourceKindChange('entity')}
            data-testid="source-kind-entity"
          >
            Entities ({Entities.length})
          </button>
          <button
            type="button"
            className="showcase-segmented-btn"
            aria-pressed={SourceKind === 'query'}
            onClick={() => OnSourceKindChange('query')}
            data-testid="source-kind-query"
          >
            Queries ({Queries.length})
          </button>
        </div>

        <div className="showcase-field">
          <label className="showcase-sr-only" htmlFor="source-search-input">
            Filter live {SourceKind === 'entity' ? 'entities' : 'queries'}
          </label>
          <input
            id="source-search-input"
            className="showcase-input"
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder={SourceKind === 'entity' ? 'Search entities...' : 'Search queries...'}
            data-testid="source-search-input"
          />
        </div>
      </div>

      <div
        className="showcase-source-list"
        role={hasVisibleOptions ? 'listbox' : 'status'}
        aria-label={SourceKind === 'entity' ? 'Live MJ Entities' : 'Live MJ Queries'}
        data-testid="source-list"
      >
        {!IsConnected ? (
          <p className="showcase-prop-desc">
            Connect to live MJAPI to browse Entities and Queries.
          </p>
        ) : SourceKind === 'entity' ? (
          filteredEntities.length === 0 ? (
            <p className="showcase-prop-desc">No matching entities found.</p>
          ) : (
            filteredEntities.map((entity) => {
              const selected = entity.Name === SelectedEntityName;
              return (
                <button
                  key={entity.ID}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className="showcase-source-item"
                  onClick={() => OnSelectEntity(entity.Name)}
                  data-testid={`entity-option-${entity.Name}`}
                >
                  <span className="showcase-source-item-title">{entity.DisplayName}</span>
                  <span className="showcase-source-item-meta">
                    {entity.SchemaName} · {entity.FieldCount} fields
                    {entity.RowCountEstimate !== null ? ` · ~${entity.RowCountEstimate} rows` : ''}
                  </span>
                </button>
              );
            })
          )
        ) : filteredQueries.length === 0 ? (
          <p className="showcase-prop-desc">No matching queries found.</p>
        ) : (
          filteredQueries.map((query) => {
            const selected = query.ID === SelectedQueryId;
            return (
              <button
                key={query.ID}
                type="button"
                role="option"
                aria-selected={selected}
                className="showcase-source-item"
                onClick={() => OnSelectQuery(query.ID)}
                data-testid={`query-option-${query.Name}`}
              >
                <span className="showcase-source-item-title">{query.Name}</span>
                <span className="showcase-source-item-meta">
                  {query.Category} · {query.Status}
                  {query.ParameterCount > 0 ? ` · ${query.ParameterCount} params` : ''}
                </span>
              </button>
            );
          })
        )}
      </div>

      <div className="showcase-sidebar-footer">
        <div className="showcase-prop-row">
          <div className="showcase-field" style={{ flex: 1 }}>
            <label className="showcase-label" htmlFor="max-rows-select">
              Max Rows
            </label>
            <select
              id="max-rows-select"
              className="showcase-select"
              value={MaxRows}
              onChange={(e) => OnMaxRowsChange(Number(e.target.value))}
              data-testid="max-rows-select"
            >
              {ROW_LIMIT_OPTIONS.map((limit) => (
                <option key={limit} value={limit}>
                  {limit}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="showcase-btn"
            style={{ alignSelf: 'flex-end' }}
            disabled={!IsConnected || IsLoading}
            onClick={OnReload}
            data-testid="reload-data-btn"
          >
            {IsLoading ? 'Loading...' : 'Run'}
          </button>
        </div>

        {SourceKind === 'entity' ? (
          <div className="showcase-field">
            <label className="showcase-label" htmlFor="extra-filter-input">
              Extra Filter (SQL)
            </label>
            <input
              id="extra-filter-input"
              className="showcase-input"
              type="text"
              value={ExtraFilter}
              onChange={(e) => OnExtraFilterChange(e.target.value)}
              placeholder="e.g. Status = 'Active'"
              data-testid="extra-filter-input"
            />
          </div>
        ) : selectedQuery && selectedQuery.Parameters.length > 0 ? (
          <div className="showcase-field">
            <span className="showcase-label">Query Parameters</span>
            {selectedQuery.Parameters.map((param) => (
              <div key={param.Name} className="showcase-field">
                <label className="showcase-prop-desc" htmlFor={`qp-${param.Name}`}>
                  {param.Name} ({param.Type}){param.IsRequired ? ' *' : ''}
                </label>
                <input
                  id={`qp-${param.Name}`}
                  className="showcase-input"
                  type="text"
                  value={QueryParams[param.Name] ?? param.DefaultValue ?? ''}
                  onChange={(e) => OnQueryParamChange(param.Name, e.target.value)}
                  placeholder={param.SampleValue || param.Description || param.Name}
                />
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
