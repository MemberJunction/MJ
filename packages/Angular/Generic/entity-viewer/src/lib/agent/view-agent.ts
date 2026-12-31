import type { UserInfo } from '@memberjunction/core';
import { ApplyViewerAgentSort } from './viewer-sort';
import type { AgentComponentAction, AgentComponentDefinition } from '@memberjunction/ui-primitives-core/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { EntityViewerComponent } from '../entity-viewer/entity-viewer.component';
import type { ViewSelectorComponent } from '../view-selector/view-selector.component';
import type { ViewWorkspaceComponent } from '../view-workspace/view-workspace.component';
import { PageAction, SearchAction } from './grid-agent';

// Keep inspection concise even when hundreds of views have been shared with the caller.
const viewPreviewSize = 16;

type WorkspaceHost = Pick<ViewWorkspaceComponent, 'Entity' | 'SelectedViewId' | 'HasAnyDraftChanges' | 'HasPendingViewChanges' |
  'IsDrawerVisible' | 'CurrentJustAskViewType' | 'FilterText' | 'FilterTextChanged' | 'OnFilterTextChanged' | 'InnerEntityViewerRef'>;

export function WorkspaceSummary(host: WorkspaceHost) {
  return {
    viewType: host.CurrentJustAskViewType,
    hasSearch: !!host.FilterText,
    hasDraftChanges: host.HasAnyDraftChanges,
    detailOpen: host.IsDrawerVisible,
  };
}

export function WorkspaceAgent(host: WorkspaceHost, selector: () => ViewSelectorComponent | undefined): AgentComponentDefinition {
  const views = () => {
    const current = selector();
    if (!current || current.IsLoading || !host.Entity) return [];
    // The selector's list is already permission filtered. Reject stale entries during entity changes.
    return [...current.MyViews, ...current.SharedViews].filter(v =>
      UUIDsEqual(v.entity.EntityID, host.Entity?.ID) && v.entity.UserCanView);
  };
  const projectedViews = () => views().map(v => ({
    id: v.id, name: v.name, selected: UUIDsEqual(v.id, host.SelectedViewId)
  }));
  const ready = () => !!host.InnerEntityViewerRef && !host.InnerEntityViewerRef.IsLoading;
  const canSwitch = () => ready() && !host.HasPendingViewChanges && !!selector() && !selector()?.IsLoading;
  return {
    Type: 'viewWorkspace',
    Label: () => host.Entity?.Name ?? 'View workspace',
    Identity: () => JSON.stringify([host.Entity?.ID, host.SelectedViewId]),
    Enabled: () => !!host.Entity,
    State: () => {
      const saved = projectedViews();
      return {
        ...WorkspaceSummary(host),
        savedViewCount: saved.length,
        savedViews: saved.slice(0, viewPreviewSize)
      };
    },
    Actions: (): AgentComponentAction[] => [
      PageAction('listSavedViews', 'savedViews', viewPreviewSize, projectedViews),
      SearchAction(() => ready() && host.FilterTextChanged.observed && !host.InnerEntityViewerRef?.EffectiveConfig.showFilter,
        text => host.OnFilterTextChanged(text), 'Search this workspace using its host search box.'),
      {
        Name: 'switchView',
        Description: 'Switch to an accessible saved view by ID or use default for the entity default. Requires no pending changes.',
        Effect: 'navigate',
        Parameters: { view: { Type: 'string', Required: true } },
        Available: canSwitch,
        Execute: ({ view }) => {
          const current = selector();
          if (!current || !canSwitch() || typeof view !== 'string') return { Success: false, Message: 'View switching unavailable.' };
          if (view === 'default') current.SelectDefault();
          else {
            const item = views().find(v => UUIDsEqual(v.id, view));
            if (!item) return { Success: false, Message: 'Choose an accessible saved view ID.' };
            current.SelectView(item);
          }
          return { Success: true };
        }
      }
    ]
  };
}

type ViewerHost = Pick<EntityViewerComponent, 'EffectiveEntity' | 'ViewEntity' | 'IsLoading' | 'CurrentPageNumber' |
  'TotalPageCount' | 'TotalRecords' | 'CurrentPageSize' | 'EffectiveConfig' | 'EffectiveFilterText' |
  'OnFilterChange' | 'GoToPageNumber' | 'Records' | 'ActiveViewTypeKey' | 'ApplySort' | 'GetExportColumns'>;

export function ViewerAgent(host: ViewerHost, user: () => UserInfo | null): AgentComponentDefinition {
  const paged = () => !host.IsLoading && !host.Records && host.EffectiveConfig.showPagination;
  const sortable = () => !host.IsLoading && !host.Records && host.EffectiveConfig.serverSideSorting &&
    host.ActiveViewTypeKey === 'GridViewType';
  return {
    Type: 'entityViewer',
    Label: () => host.EffectiveEntity?.Name ?? 'Entity viewer',
    Identity: () => JSON.stringify([host.EffectiveEntity?.ID, host.ViewEntity?.ID, host.ActiveViewTypeKey]),
    Enabled: () => !!host.EffectiveEntity,
    State: () => ({
      viewType: host.ActiveViewTypeKey, loading: host.IsLoading,
      page: host.CurrentPageNumber, pages: host.TotalPageCount, pageSize: host.CurrentPageSize,
      totalRecords: host.TotalRecords, hasSearch: !!host.EffectiveFilterText
    }),
    Actions: (): AgentComponentAction[] => [
      SearchAction(() => !host.IsLoading && host.EffectiveConfig.showFilter,
        text => host.OnFilterChange(text), 'Set the viewer search box. Results update after the normal debounce.'),
      {
        Name: 'goToPage',
        Description: 'Navigate to a numbered page, starting at 1.',
        Effect: 'navigate',
        Parameters: { page: { Type: 'number', Required: true } },
        Available: () => paged() && host.TotalPageCount > 1,
        Execute: ({ page }) => ({
          Success: paged() && typeof page === 'number' && Number.isSafeInteger(page) &&
            page >= 1 && page <= host.TotalPageCount && host.GoToPageNumber(page) === page
        })
      },
      {
        Name: 'sort',
        Description: 'Temporarily sort the full result set by a visible grid field.',
        Effect: 'navigate',
        Parameters: {
          field: { Type: 'string', Required: true },
          direction: { Type: 'string', Required: true, Values: ['asc', 'desc'] }
        },
        Available: sortable,
        Execute: ({ field, direction }) => {
          if (!sortable() || typeof field !== 'string' || typeof direction !== 'string') return { Success: false };
          const result = ApplyViewerAgentSort({
            Entity: host.EffectiveEntity, User: user(), Column: field, Direction: direction,
            VisibleFields: host.GetExportColumns().map(c => c.name),
            Apply: (name, dir) => host.ApplySort(name, dir)
          });
          return { Success: result.Success, Message: result.ErrorMessage, Data: result.Data };
        }
      }
    ]
  };
}
