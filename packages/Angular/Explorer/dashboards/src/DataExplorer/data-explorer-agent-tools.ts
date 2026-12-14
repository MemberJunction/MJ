import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJUserViewEntityExtended, UserViewEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { CreateLiveSheetHelperForProvider, type LiveSheetToolResult } from '@memberjunction/ng-artifacts';
import {
  entityDisplayName,
  isValidEntityBrowserMode,
  isValidViewMode,
  RecordSelectionRequest,
  resolveEntityByName,
  resolveRecordSelection,
} from './data-explorer-agent-context';
import { AppEntityGroup, DataExplorerFilter, DataExplorerViewMode } from './models/explorer-state.interface';
import { ExplorerStateService } from './services/explorer-state.service';
import {
  validateEnumParam,
  validateNonNegativeNumberParam,
  validateStringParam,
  VALID_ENTITY_BROWSER_MODES_FOR_VALIDATION,
} from '../shared/agent-tool-validation';

/** Upper bound on rows extracted when agents materialize a live spreadsheet from a view. */
const MAX_LIVESHEET_ROWS = 5000;

/** Shape of each client tool registered with `NavigationService.SetAgentClientTools`. */
export interface DataExplorerAgentToolDefinition {
  Name: string;
  Description: string;
  ParameterSchema: Record<string, unknown>;
  Handler: (params: Record<string, unknown>) => Promise<unknown>;
}

/** Narrow host contract implemented by `DataExplorerDashboardComponent` for agent tool execution. */
export interface DataExplorerAgentToolHost {
  Entities: EntityInfo[];
  SelectedEntity: EntityInfo | null;
  SelectedViewEntity: MJUserViewEntityExtended | null;
  SelectedRecord: Record<string, unknown> | null;
  EntityFilter: DataExplorerFilter | null;
  EntityFilterText: string;
  FilteredEntityCount: number;
  AppEntityGroups: AppEntityGroup[];
  LoadedRecords: Record<string, unknown>[];
  ProviderToUse: IMetadataProvider;
  CurrentUser: UserInfo;
  StateService: ExplorerStateService;
  GetAccessibleViewsForSelectedEntity(): MJUserViewEntityExtended[];
  GetAvailableViewTypesForSelectedEntity(): string[];
  GetVisibleRecordNames(): string[];
  GetRecordDisplayName(record: Record<string, unknown>, entity?: EntityInfo): string;
  OnEntitySelected(entity: EntityInfo): void;
  OnFilterInputChanged(filterText: string): void;
  ClearRecordFilter(): void;
  ApplyRecordSelection(record: Record<string, unknown>): void;
  OpenSelectedRecordInForm(): void;
  OnCreateNewRecord(): void;
  NavigateToRelatedEntity(entityName: string, filter: string): void;
  SetHomeViewMode(mode: 'all' | 'favorites'): void;
  ToggleAppGroup(groupId: string): void;
  GoToEntityBrowser(): void;
  PublishAgentContext(): void;
  RequestDetectChanges(): void;
  ExportCurrentView(format?: 'csv' | 'excel' | 'json'): Promise<boolean>;
  OpenConfigureViewPanel(): boolean;
  NextPage(): number | null;
  PreviousPage(): number | null;
  GoToPage(page: number): number | null;
  SetPageSize(size: number): number | null;
  SetSort(fieldName: string, direction: 'asc' | 'desc'): boolean;
}

function makeTool(
  Name: string,
  Description: string,
  ParameterSchema: Record<string, unknown>,
  Handler: (params: Record<string, unknown>) => Promise<unknown>
): DataExplorerAgentToolDefinition {
  return { Name, Description, ParameterSchema, Handler };
}

function entityNotFoundError(host: DataExplorerAgentToolHost, input: string): string {
  const sample = host.Entities.slice(0, 6).map((e) => entityDisplayName(e.Name, e.DisplayName)).join(', ');
  return `Entity "${input}" is not available in this explorer. Available entities include: ${sample || '(none)'}.`;
}

export function ParseRecordSelectionRequest(params: Record<string, unknown>): RecordSelectionRequest {
  const rawPosition = params['position'];
  const request: RecordSelectionRequest = {};
  if (typeof rawPosition === 'number') {
    request.position = rawPosition;
  } else if (typeof rawPosition === 'string') {
    const trimmed = rawPosition.trim().toLowerCase();
    if (trimmed === 'first' || trimmed === 'last') {
      request.position = trimmed;
    } else if (trimmed) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) {
        request.position = n;
      } else {
        request.name = rawPosition;
      }
    }
  }
  if (params['name'] != null) {
    request.name = String(params['name']);
  }
  return request;
}

export function NormalizeExportFormat(raw: unknown): 'csv' | 'excel' | 'json' | null | 'invalid' {
  if (raw == null || raw === '') {
    return null;
  }
  const value = String(raw).toLowerCase();
  if (value === 'csv' || value === 'excel' || value === 'json') {
    return value;
  }
  return 'invalid';
}

function toolOpenEntityData(host: DataExplorerAgentToolHost, params: Record<string, unknown>) {
  const entityName = String(params['entityName'] ?? '');
  const entity = resolveEntityByName(entityName, host.Entities);
  if (!entity) {
    return { Success: false, ErrorMessage: entityNotFoundError(host, entityName) };
  }
  host.OnEntitySelected(entity);
  return { Success: true, Data: { EntityName: entity.Name } };
}

function toolSetViewMode(host: DataExplorerAgentToolHost, params: Record<string, unknown>) {
  const mode = params['mode'];
  const available = host.GetAvailableViewTypesForSelectedEntity();
  if (!isValidViewMode(mode, available)) {
    return {
      Success: false,
      ErrorMessage: `Invalid view mode "${String(mode)}". Valid modes: ${available.join(', ') || 'grid, cards, timeline, map'}.`,
    };
  }
  host.StateService.setViewMode(mode as DataExplorerViewMode);
  return { Success: true, Data: { ViewMode: mode } };
}

function toolSelectView(host: DataExplorerAgentToolHost, params: Record<string, unknown>) {
  if (!host.SelectedEntity) {
    return { Success: false, ErrorMessage: 'No entity is selected, so there are no saved views to choose from.' };
  }
  const raw = String(params['view'] ?? params['viewId'] ?? '').trim();
  if (!raw) {
    return { Success: false, ErrorMessage: 'A view name or view ID is required.' };
  }

  const accessibleViews = host.GetAccessibleViewsForSelectedEntity();
  const lowered = raw.toLowerCase();
  const match =
    accessibleViews.find((v) => UUIDsEqual(v.ID, raw)) ??
    accessibleViews.find((v) => v.Name.toLowerCase() === lowered);

  if (!match) {
    const available = accessibleViews.map((v) => v.Name).join(', ') || '(none)';
    return {
      Success: false,
      ErrorMessage: `No saved view named or identified by "${raw}" for "${host.SelectedEntity.Name}". Available views: ${available}.`,
    };
  }

  host.StateService.selectView(match.ID);
  return { Success: true, Data: { ViewId: match.ID, ViewName: match.Name } };
}

function toolSelectRecord(host: DataExplorerAgentToolHost, params: Record<string, unknown>) {
  if (!host.SelectedEntity) {
    return { Success: false, ErrorMessage: 'No entity is selected, so there are no records to select.' };
  }
  const request = ParseRecordSelectionRequest(params);
  const recordNames = host.GetVisibleRecordNames();
  const resolution = resolveRecordSelection(recordNames, request);
  if (!resolution.Ok) {
    return { Success: false, ErrorMessage: resolution.Error };
  }
  const record = host.LoadedRecords[resolution.Index];
  if (!record) {
    return { Success: false, ErrorMessage: 'The resolved record is no longer loaded in the view.' };
  }
  host.ApplyRecordSelection(record);
  return {
    Success: true,
    Data: { SelectedRecordName: host.GetRecordDisplayName(record), Index: resolution.Index + 1 },
  };
}

async function toolToggleEntityFavorite(host: DataExplorerAgentToolHost, params: Record<string, unknown>) {
  const validated = validateStringParam(params['entityName'], 'entityName');
  if (!validated.ok) {
    return validated.result;
  }
  const entity = resolveEntityByName(validated.value, host.Entities);
  if (!entity) {
    return { Success: false, ErrorMessage: entityNotFoundError(host, validated.value) };
  }
  const wasFavorited = host.StateService.isEntityFavorited(entity.ID);
  const ok = wasFavorited
    ? await host.StateService.removeEntityFromFavorites(entity.ID)
    : await host.StateService.addEntityToFavorites(entity.Name, entity.ID);
  if (!ok) {
    return {
      Success: false,
      ErrorMessage: `Failed to ${wasFavorited ? 'remove' : 'add'} "${entity.Name}" ${wasFavorited ? 'from' : 'to'} favorites.`,
    };
  }
  host.PublishAgentContext();
  host.RequestDetectChanges();
  return { Success: true, Data: { EntityName: entity.Name, Favorited: !wasFavorited } };
}

function toolSetAppGroupExpanded(host: DataExplorerAgentToolHost, params: Record<string, unknown>, expand: boolean) {
  if (host.EntityFilter?.applicationId) {
    return {
      Success: false,
      ErrorMessage: 'The entity browser is scoped to a single application, so there are no groups to expand or collapse.',
    };
  }
  const validated = validateStringParam(params['appName'], 'appName');
  if (!validated.ok) {
    return validated.result;
  }
  const lowered = validated.value.trim().toLowerCase();
  const group = host.AppEntityGroups.find((g) => g.applicationName.toLowerCase() === lowered);
  if (!group) {
    const available = host.AppEntityGroups.map((g) => g.applicationName).join(', ') || '(none)';
    return {
      Success: false,
      ErrorMessage: `No application group named "${validated.value}". Available groups: ${available}.`,
    };
  }
  if (group.isExpanded !== expand) {
    host.ToggleAppGroup(group.applicationId);
  }
  host.PublishAgentContext();
  return { Success: true, Data: { AppName: group.applicationName, Expanded: expand } };
}

async function toolCreateLiveSheetFromView(
  host: DataExplorerAgentToolHost,
  params: Record<string, unknown>
): Promise<LiveSheetToolResult> {
  const opt = (key: string): string | undefined => {
    const v = params[key];
    return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
  };

  const requestedEntity = opt('entityName');
  const entity = requestedEntity
    ? resolveEntityByName(requestedEntity, host.Entities)
    : host.SelectedEntity;
  if (!entity) {
    return {
      Success: false,
      ErrorMessage: requestedEntity
        ? entityNotFoundError(host, requestedEntity)
        : 'No entity is selected and no entityName was provided.',
    };
  }

  const helper = CreateLiveSheetHelperForProvider(host.ProviderToUse, host.CurrentUser);
  if (!helper) {
    return { Success: false, ErrorMessage: 'GraphQL provider or signed-in user context is unavailable.' };
  }

  let resolvedView =
    !requestedEntity || UUIDsEqual(entity.ID, host.SelectedEntity?.ID) ? host.SelectedViewEntity : null;

  const requestedViewRaw = opt('view') ?? opt('viewId');
  if (requestedViewRaw) {
    const lowered = requestedViewRaw.toLowerCase();
    const userViewEngine = host.ProviderToUse
      ? (UserViewEngine.GetProviderInstance(host.ProviderToUse, UserViewEngine) as UserViewEngine)
      : UserViewEngine.Instance;
    const entityViews = userViewEngine.GetAccessibleViewsForEntity(entity.ID);
    const match =
      entityViews.find((v) => UUIDsEqual(v.ID, requestedViewRaw)) ??
      entityViews.find((v) => v.Name.toLowerCase() === lowered);
    if (!match) {
      return {
        Success: false,
        ErrorMessage: `No accessible saved view "${requestedViewRaw}" found for "${entity.Name}".`,
      };
    }
    resolvedView = match;
  }

  const rawFields = params['fields'];
  const fields = Array.isArray(rawFields)
    ? rawFields.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
    : undefined;
  const rawMaxRows = params['maxRows'];
  const maxRows =
    typeof rawMaxRows === 'number' && Number.isFinite(rawMaxRows) && rawMaxRows > 0
      ? Math.min(Math.trunc(rawMaxRows), MAX_LIVESHEET_ROWS)
      : undefined;

  return helper.CreateLiveSheetFromView({
    EntityName: entity.Name,
    ViewID: resolvedView?.ID,
    ViewName: resolvedView?.Name,
    ExtraFilter: opt('extraFilter'),
    Fields: fields,
    Title: opt('title'),
    SheetName: opt('sheetName'),
    TableTitle: opt('tableTitle'),
    MaxRows: maxRows,
    AnchorCell: opt('anchorCell'),
    ExistingArtifactID: opt('existingArtifactId'),
  });
}

function applyPageAction(host: DataExplorerAgentToolHost, action: () => number | null) {
  if (!host.SelectedEntity) {
    return { Success: false, ErrorMessage: 'No entity is selected, so there is no record grid to page.' };
  }
  const page = action();
  if (page == null) {
    return { Success: false, ErrorMessage: 'The record grid is not ready to page yet.' };
  }
  host.PublishAgentContext();
  return { Success: true, Data: { CurrentPage: page } };
}

/** Builds all common + mode-scoped AI agent client tools for Data Explorer. */
export function BuildDataExplorerAgentTools(
  host: DataExplorerAgentToolHost,
  mode: 'home' | 'entity'
): DataExplorerAgentToolDefinition[] {
  const common: DataExplorerAgentToolDefinition[] = [
    makeTool(
      'BackToEntityBrowser',
      'Deselect the current entity and return to the entity browser (home screen).',
      { type: 'object', properties: {} },
      async () => {
        if (!host.SelectedEntity) {
          return { Success: false, ErrorMessage: 'Already at the entity browser — no entity is selected.' };
        }
        host.GoToEntityBrowser();
        return { Success: true, Data: { AtHomeLevel: true } };
      }
    ),
  ];

  if (mode === 'home') {
    return [
      ...common,
      makeTool(
        'OpenEntityData',
        'Open and load data for an entity by its name.',
        { type: 'object', properties: { entityName: { type: 'string' } }, required: ['entityName'] },
        async (p) => toolOpenEntityData(host, p)
      ),
      makeTool(
        'OpenEntity',
        'Open and load data for an entity by its name (alias of OpenEntityData).',
        { type: 'object', properties: { entityName: { type: 'string' } }, required: ['entityName'] },
        async (p) => toolOpenEntityData(host, p)
      ),
      makeTool(
        'SearchEntities',
        'Filter the home-screen entity browser by search query.',
        { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        async (p) => {
          const validated = validateStringParam(p['query'], 'query');
          if (!validated.ok) return validated.result;
          host.EntityFilterText = validated.value;
          host.PublishAgentContext();
          host.RequestDetectChanges();
          return { Success: true, Data: { Query: validated.value, VisibleEntityCount: host.FilteredEntityCount } };
        }
      ),
      makeTool(
        'SetEntityBrowserMode',
        'Switch between showing all entities and favorites only (all | favorites).',
        { type: 'object', properties: { mode: { type: 'string' } }, required: ['mode'] },
        async (p) => {
          const validated = validateEnumParam(p['mode'], VALID_ENTITY_BROWSER_MODES_FOR_VALIDATION, 'mode');
          if (!validated.ok) return validated.result;
          if (!isValidEntityBrowserMode(validated.value)) {
            return { Success: false, ErrorMessage: `Invalid mode "${String(p['mode'])}".` };
          }
          host.SetHomeViewMode(validated.value);
          return { Success: true, Data: { EntityBrowserMode: validated.value } };
        }
      ),
      makeTool(
        'ToggleEntityFavorite',
        'Add or remove an entity from favorites by entity name.',
        { type: 'object', properties: { entityName: { type: 'string' } }, required: ['entityName'] },
        async (p) => toolToggleEntityFavorite(host, p)
      ),
      makeTool(
        'ExpandAppGroup',
        'Expand an application group in the home-screen entity browser.',
        { type: 'object', properties: { appName: { type: 'string' } }, required: ['appName'] },
        async (p) => toolSetAppGroupExpanded(host, p, true)
      ),
      makeTool(
        'CollapseAppGroup',
        'Collapse an application group in the home-screen entity browser.',
        { type: 'object', properties: { appName: { type: 'string' } }, required: ['appName'] },
        async (p) => toolSetAppGroupExpanded(host, p, false)
      ),
    ];
  }

  return [
    ...common,
    makeTool(
      'SelectView',
      'Select a saved view for the current entity.',
      { type: 'object', properties: { view: { type: 'string' }, viewId: { type: 'string' } } },
      async (p) => toolSelectView(host, p)
    ),
    makeTool(
      'ChangeViewType',
      'Change the record-view type for the selected entity.',
      { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] },
      async (p) => toolSetViewMode(host, { mode: p['type'] })
    ),
    makeTool(
      'SetViewMode',
      'Set the record-view mode (alias of ChangeViewType).',
      { type: 'object', properties: { mode: { type: 'string' } }, required: ['mode'] },
      async (p) => toolSetViewMode(host, p)
    ),
    makeTool(
      'FilterRecords',
      'Set the record filter text for the current entity view.',
      { type: 'object', properties: { filterText: { type: 'string' } }, required: ['filterText'] },
      async (p) => {
        if (!host.SelectedEntity) return { Success: false, ErrorMessage: 'No entity is selected to filter.' };
        host.OnFilterInputChanged(String(p['filterText'] ?? ''));
        return { Success: true };
      }
    ),
    makeTool(
      'ClearRecordFilter',
      'Clear the current record filter for the selected entity.',
      { type: 'object', properties: {} },
      async () => {
        host.ClearRecordFilter();
        return { Success: true };
      }
    ),
    makeTool(
      'SelectRecord',
      'Select a row in the current view by position or display name.',
      { type: 'object', properties: { position: { type: 'string' }, name: { type: 'string' } } },
      async (p) => toolSelectRecord(host, p)
    ),
    makeTool(
      'OpenRecord',
      'Open the currently-selected record in its full record form.',
      { type: 'object', properties: {} },
      async () => {
        if (!host.SelectedRecord) return { Success: false, ErrorMessage: 'No record is currently selected to open.' };
        host.OpenSelectedRecordInForm();
        return { Success: true };
      }
    ),
    makeTool(
      'CreateNewRecord',
      'Open a new-record form for the currently-selected entity.',
      { type: 'object', properties: {} },
      async () => {
        if (!host.SelectedEntity) return { Success: false, ErrorMessage: 'No entity is selected to create a record for.' };
        host.OnCreateNewRecord();
        return { Success: true };
      }
    ),
    makeTool(
      'NavigateToRelated',
      'Navigate to a related entity with optional SQL filter.',
      { type: 'object', properties: { entityName: { type: 'string' }, filter: { type: 'string' } }, required: ['entityName'] },
      async (p) => {
        const entityName = String(p['entityName'] ?? '');
        const entity = resolveEntityByName(entityName, host.Entities);
        if (!entity) return { Success: false, ErrorMessage: entityNotFoundError(host, entityName) };
        host.NavigateToRelatedEntity(entity.Name, p['filter'] != null ? String(p['filter']) : '');
        return { Success: true };
      }
    ),
    makeTool(
      'ExportView',
      'Export the current view records to csv, excel, or json.',
      { type: 'object', properties: { format: { type: 'string' } } },
      async (p) => {
        if (!host.SelectedEntity) return { Success: false, ErrorMessage: 'No entity is selected to export.' };
        const format = NormalizeExportFormat(p['format']);
        if (format === 'invalid') {
          return { Success: false, ErrorMessage: `Invalid format "${String(p['format'])}". Valid formats: csv, excel, json.` };
        }
        try {
          const ok = await host.ExportCurrentView(format ?? undefined);
          return ok
            ? { Success: true, Data: { EntityName: host.SelectedEntity.Name, Format: format ?? 'excel' } }
            : { Success: false, ErrorMessage: 'Export is not available for the current view.' };
        } catch (err) {
          return { Success: false, ErrorMessage: `Export failed: ${err instanceof Error ? err.message : String(err)}` };
        }
      }
    ),
    makeTool(
      'OpenViewProperties',
      'Open the view configuration panel.',
      { type: 'object', properties: {} },
      async () => {
        if (!host.SelectedEntity) return { Success: false, ErrorMessage: 'No entity is selected.' };
        return host.OpenConfigureViewPanel()
          ? { Success: true }
          : { Success: false, ErrorMessage: 'The view workspace is not ready yet.' };
      }
    ),
    makeTool('NextPage', 'Advance grid to next page.', { type: 'object', properties: {} }, async () =>
      applyPageAction(host, () => host.NextPage())
    ),
    makeTool('PreviousPage', 'Move grid to previous page.', { type: 'object', properties: {} }, async () =>
      applyPageAction(host, () => host.PreviousPage())
    ),
    makeTool(
      'GoToPage',
      'Jump grid to a specific 1-based page.',
      { type: 'object', properties: { page: { type: 'number' } }, required: ['page'] },
      async (p) => {
        const v = validateNonNegativeNumberParam(p['page'], 'page');
        if (!v.ok) return v.result;
        if (v.value < 1) return { Success: false, ErrorMessage: 'page must be 1 or greater.' };
        return applyPageAction(host, () => host.GoToPage(v.value));
      }
    ),
    makeTool(
      'SetPageSize',
      'Set server-side page size for the grid.',
      { type: 'object', properties: { size: { type: 'number' } }, required: ['size'] },
      async (p) => {
        if (!host.SelectedEntity) return { Success: false, ErrorMessage: 'No entity is selected.' };
        const v = validateNonNegativeNumberParam(p['size'], 'size');
        if (!v.ok) return v.result;
        if (v.value < 1) return { Success: false, ErrorMessage: 'size must be 1 or greater.' };
        const applied = host.SetPageSize(v.value);
        if (applied == null) return { Success: false, ErrorMessage: 'The record grid is not ready yet.' };
        host.PublishAgentContext();
        return { Success: true, Data: { PageSize: applied } };
      }
    ),
    makeTool(
      'SetSort',
      'Sort the record grid by a column.',
      { type: 'object', properties: { column: { type: 'string' }, direction: { type: 'string' } }, required: ['column'] },
      async (p) => {
        if (!host.SelectedEntity) return { Success: false, ErrorMessage: 'No entity is selected.' };
        const col = validateStringParam(p['column'], 'column');
        if (!col.ok) return col.result;
        const columnName = col.value.trim();
        const field = host.SelectedEntity.Fields.find(
          (f) => f.Name.toLowerCase() === columnName.toLowerCase() || f.DisplayNameOrName.toLowerCase() === columnName.toLowerCase()
        );
        if (!field) return { Success: false, ErrorMessage: `No column named "${columnName}" on "${host.SelectedEntity.Name}".` };
        const rawDir = p['direction'] != null ? String(p['direction']).toLowerCase() : 'asc';
        if (rawDir !== 'asc' && rawDir !== 'desc') {
          return { Success: false, ErrorMessage: `Invalid direction "${String(p['direction'])}".` };
        }
        const applied = host.SetSort(field.Name, rawDir);
        if (!applied) return { Success: false, ErrorMessage: 'The record grid is not ready to sort yet.' };
        host.PublishAgentContext();
        return { Success: true, Data: { SortColumn: field.Name, SortDirection: rawDir } };
      }
    ),
    makeTool(
      'CreateLiveSheetFromView',
      'Create a live EntityView-backed spreadsheet artifact.',
      {
        type: 'object',
        properties: {
          entityName: { type: 'string' },
          view: { type: 'string' },
          extraFilter: { type: 'string' },
          fields: { type: 'array', items: { type: 'string' } },
          title: { type: 'string' },
          sheetName: { type: 'string' },
          tableTitle: { type: 'string' },
          maxRows: { type: 'number' },
          anchorCell: { type: 'string' },
          existingArtifactId: { type: 'string' },
        },
      },
      async (p) => toolCreateLiveSheetFromView(host, p)
    ),
  ];
}
