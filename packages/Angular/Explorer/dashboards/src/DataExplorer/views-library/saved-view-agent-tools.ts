import { UUIDsEqual } from '@memberjunction/global';
import { FindSavedViewMatches, type SavedViewCardModel, VIEWS_LIBRARY_AGENT_NAME_CAP } from './user-views-library.helper';

/** Supply the current UI collections at invocation time, including after async loading and filter changes. */
export interface SavedViewAgentHost {
  readonly SavedViewsLoading: boolean;
  readonly AccessibleSavedViews: readonly SavedViewCardModel[];
  readonly VisibleSavedViews: readonly SavedViewCardModel[];
  OpenSavedView(card: SavedViewCardModel): void | Promise<void>;
}

/** Deliberately omit the view entity, filters, owner and record data from model input. */
function describeView(card: SavedViewCardModel) {
  return {
    ViewId: card.ID, ViewName: card.Name, EntityName: card.EntityName,
    ViewType: card.ViewTypeLabel, IsPinned: card.IsPinned,
  };
}

export function DescribeSavedViews(cards: readonly SavedViewCardModel[]) {
  return cards.slice(0, VIEWS_LIBRARY_AGENT_NAME_CAP).map(describeView);
}

function loadingViews() {
  return { Success: false, ErrorMessage: 'Saved views are loading. Retry ListSavedViews when loading finishes.' };
}

function listViews(host: SavedViewAgentHost, params: Record<string, unknown>) {
  if (host.SavedViewsLoading) return loadingViews();
  const scope = params['scope'] ?? 'all';
  const offset = params['offset'] ?? 0;
  const query = params['query'] ?? '';
  if (scope !== 'visible' && scope !== 'all' && scope !== 'pinned') {
    return { Success: false, ErrorMessage: 'Use scope all, visible or pinned.' };
  }
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || typeof query !== 'string') {
    return { Success: false, ErrorMessage: 'Use a text query and a non-negative integer offset.' };
  }
  const source = scope === 'visible' ? host.VisibleSavedViews : host.AccessibleSavedViews;
  const text = query.trim().toLowerCase();
  const matches = source.filter(card => (scope !== 'pinned' || card.IsPinned) &&
    (!text || [card.Name, card.EntityName, card.EntityDisplayName].some(value => value.toLowerCase().includes(text))));
  const views = DescribeSavedViews(matches.slice(offset, offset + VIEWS_LIBRARY_AGENT_NAME_CAP));
  const next = offset + views.length;
  return { Success: true, Data: { Views: views, Total: matches.length, NextOffset: next < matches.length ? next : null } };
}

/** Shared by Home cards, the entity view selector, and the Views tab's preview/open actions. */
export async function UseSavedView(
  params: Record<string, unknown>,
  cards: readonly SavedViewCardModel[],
  action: (card: SavedViewCardModel) => void | Promise<void>,
  loading: boolean
) {
  if (loading) return loadingViews();
  const id = params['viewId'] ?? params['viewID'];
  const raw = id ?? params['view'] ?? params['viewName'] ?? params['name'];
  if (typeof raw !== 'string' || !raw.trim()) {
    return { Success: false, ErrorMessage: 'Supply a view name or viewId from ListSavedViews.' };
  }
  const matches = id != null ? cards.filter(card => UUIDsEqual(card.ID, raw.trim())) : FindSavedViewMatches(raw, cards);
  if (!matches.length) {
    return { Success: false, ErrorMessage: 'No accessible saved view matched. Use ListSavedViews, then OpenSavedViewInExplorer with viewId.' };
  }
  if (matches.length > 1) {
    const choices = matches.slice(0, VIEWS_LIBRARY_AGENT_NAME_CAP).map(v => `${v.Name} (${v.EntityName}, ${v.ID})`);
    return {
      Success: false,
      ErrorMessage: `Multiple saved views match. Ask which one and retry with viewId. ${choices.join('; ')}. Use ListSavedViews for all matches.`,
    };
  }
  await action(matches[0]);
  return { Success: true, Data: describeView(matches[0]) };
}

export const SAVED_VIEW_PARAMETERS = {
  type: 'object',
  properties: {
    view: { type: 'string', description: 'Saved view name or ID. Supply this or viewId.' },
    viewName: { type: 'string', description: 'Saved view name, alternative to view.' },
    viewId: { type: 'string', description: 'Exact saved view ID from ListSavedViews.' },
  },
};

export function BuildSavedViewAgentTools(host: SavedViewAgentHost) {
  return [
    {
      Name: 'ListSavedViews',
      Description: 'List accessible saved views and IDs across entities. Use visible for the current cards in display order or pinned for the rail. Continue with NextOffset.',
      ParameterSchema: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['all', 'visible', 'pinned'] },
          query: { type: 'string', description: 'Optional part of a view or entity name.' },
          offset: { type: 'integer', minimum: 0 },
        },
      },
      Handler: async (params: Record<string, unknown>) => listViews(host, params),
    },
    {
      Name: 'OpenSavedViewInExplorer',
      Description: 'Open a saved view card or pinned view in Data Explorer by ID or unique name, including from Home or another entity.',
      ParameterSchema: SAVED_VIEW_PARAMETERS,
      Handler: (params: Record<string, unknown>) => UseSavedView(params, host.AccessibleSavedViews, card => host.OpenSavedView(card), host.SavedViewsLoading),
    },
  ];
}
