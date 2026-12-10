import { CompositeKey, EntityInfo, IMetadataProvider, RunView } from '@memberjunction/core';
import { MJApplicationEntityEntity, MJUserViewEntityExtended, UserViewEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { buildCompositeKey, buildPkString } from '@memberjunction/viewing-core';
import { DataExplorerDeepLink, DataExplorerFilter, DataExplorerState } from './models/explorer-state.interface';
import { ExplorerStateService } from './services/explorer-state.service';

/** Loads every `MJ: Application Entities` membership ID for `applicationId` without row-cap truncation. */
export async function LoadApplicationEntityIDs(
  provider: IMetadataProvider,
  applicationId: string,
  targetSet: Set<string>
): Promise<void> {
  targetSet.clear();
  const rv = RunView.FromMetadataProvider(provider);
  const result = await rv.RunView<MJApplicationEntityEntity>({
    EntityName: 'MJ: Application Entities',
    ExtraFilter: `ApplicationID = '${applicationId}'`,
    ResultType: 'entity_object',
    IgnoreMaxRows: true,
  });

  if (result.Success && result.Results) {
    for (const appEntity of result.Results) {
      targetSet.add(appEntity.EntityID);
    }
  }
}

/** Filters an accessible entity list against `entityFilter` and an application-membership ID set. */
export function FilterExplorerEntities(
  entities: EntityInfo[],
  entityFilter: DataExplorerFilter | null,
  applicationEntityIds: ReadonlySet<string>
): EntityInfo[] {
  if (!entityFilter) {
    return entities;
  }

  return entities.filter((entity) => {
    if (entityFilter.applicationId && !applicationEntityIds.has(entity.ID)) {
      return false;
    }
    if (entityFilter.schemaNames && entityFilter.schemaNames.length > 0) {
      if (!entityFilter.schemaNames.includes(entity.SchemaName)) {
        return false;
      }
    }
    if (entityFilter.entityNames && entityFilter.entityNames.length > 0) {
      const normalized = entity.Name.toLowerCase();
      if (!entityFilter.entityNames.some((n) => n.toLowerCase() === normalized)) {
        return false;
      }
    }
    if (!entityFilter.includeSystemEntities) {
      if (entity.Name.startsWith('__') || entity.SchemaName === '__mj') {
        return false;
      }
    }
    return true;
  });
}

/** Ensures a Font Awesome icon class string is normalized for entity cards and breadcrumbs. */
export function FormatEntityIconClass(icon?: string | null): string {
  if (!icon) {
    return 'fa-solid fa-table';
  }
  if (icon.startsWith('fa-') || icon.startsWith('fa ')) {
    if (
      icon.startsWith('fa-solid') ||
      icon.startsWith('fa-regular') ||
      icon.startsWith('fa-light') ||
      icon.startsWith('fa-brands') ||
      icon.startsWith('fa ')
    ) {
      return icon;
    }
    return `fa-solid ${icon}`;
  }
  return `fa-solid fa-${icon}`;
}

/** Resolves a human-readable record title using entity NameField or PrimaryKey fallback. */
export function ResolveRecordDisplayName(
  record: Record<string, unknown>,
  entityInfo: EntityInfo | null
): string {
  if (!entityInfo) {
    return 'Record';
  }
  if (entityInfo.NameField && record[entityInfo.NameField.Name]) {
    return String(record[entityInfo.NameField.Name]);
  }
  const commonNameFields = ['Name', 'Title', 'Subject', 'DisplayName', 'FullName', 'Email'];
  for (const fieldName of commonNameFields) {
    if (record[fieldName]) {
      return String(record[fieldName]);
    }
  }
  const ck = buildCompositeKey(record, entityInfo);
  if (ck.KeyValuePairs.length > 0 && ck.KeyValuePairs[0]?.Value != null) {
    return String(ck.KeyValuePairs[0].Value);
  }
  return 'Record';
}

/** Parses URL framework query params into a normalized `DataExplorerDeepLink` or `null`. */
export function BuildDeepLinkFromQueryParams(params: Record<string, string>): DataExplorerDeepLink | null {
  const entity = params['entity'] || null;
  const record = params['record'] || params['recordId'] || null;
  const filterParam = params['filter'] || null;
  const viewId = params['viewId'] || null;
  const abv = params['abv'] || null;

  if (!entity && !record && !filterParam && !viewId && !abv) {
    return null;
  }

  return {
    entity: entity || undefined,
    record: record || undefined,
    filter: filterParam || undefined,
    viewId: viewId || undefined,
    abv: abv || undefined,
  };
}

/** Serializes the active explorer selection into URL query parameters for round-tripping. */
export function BuildQueryParamsFromExplorerState(params: {
  selectedEntityName: string | null;
  selectedViewId: string | null;
  selectedRecordId: string | null;
  selectedAlternateBaseView: string | null;
}): Record<string, string | null> {
  const hasEntity = Boolean(params.selectedEntityName);
  const hasViewId = Boolean(params.selectedViewId && hasEntity);

  return {
    entity: params.selectedEntityName || null,
    record: params.selectedRecordId && hasEntity ? params.selectedRecordId : null,
    filter: null,
    viewId: hasViewId ? params.selectedViewId : null,
    abv: !hasViewId && hasEntity && params.selectedAlternateBaseView ? params.selectedAlternateBaseView : null,
  };
}

/** Builds a key-stub record object from a URL `record` / `recordId` segment so the inspector drawer can hydrate even if the row is off page 1. */
export function BuildStubRecordFromKeySegment(
  entity: EntityInfo,
  recordKey: string
): Record<string, unknown> | null {
  const trimmed = recordKey.trim();
  if (!trimmed) {
    return null;
  }
  const ck = CompositeKey.FromURLSegment(entity, trimmed);
  if (ck.KeyValuePairs.length > 0) {
    const stub: Record<string, unknown> = {};
    for (const kv of ck.KeyValuePairs) {
      stub[kv.FieldName] = kv.Value;
    }
    return stub;
  }
  if (entity.PrimaryKeys.length === 1) {
    const pkField = entity.FirstPrimaryKey.Name; // first-pk-ok: guarded by entity.PrimaryKeys.length === 1
    return { [pkField]: trimmed };
  }
  return null;
}

/** Checks whether `recordKey` matches `record` under `entity` using composite key comparison. */
export function MatchesExplorerRecordKey(
  record: Record<string, unknown>,
  entity: EntityInfo,
  recordKey: string
): boolean {
  const key: CompositeKey = buildCompositeKey(record, entity);
  const normalizedTarget = recordKey.trim().toLowerCase();
  return (
    key.ToConcatenatedString().toLowerCase() === normalizedTarget ||
    key.ToCompactURLSegment().toLowerCase() === normalizedTarget
  );
}

/** Checks whether `viewId` equals `selectedViewId` using UUID-normalized equality. */
export function IsSameSelectedViewId(
  selectedViewId: string | undefined,
  candidateViewId: string | undefined
): boolean {
  if (!candidateViewId || !selectedViewId) {
    return !candidateViewId && !selectedViewId;
  }
  return UUIDsEqual(selectedViewId, candidateViewId);
}

/** Narrow mutable host contract used by URL/deep-link synchronization helpers. */
export interface DataExplorerUrlStateHost {
  Entities: EntityInfo[];
  State: DataExplorerState;
  StateService: ExplorerStateService;
  SelectedEntity: EntityInfo | null;
  SelectedRecord: Record<string, unknown> | null;
  DetailPanelEntity: EntityInfo | null;
  SelectedViewEntity: MJUserViewEntityExtended | null;
  SelectedAlternateBaseView: string | null;
  LiveFilterText: string;
  DebouncedFilterText: string;
  LoadedRecords: Record<string, unknown>[];
  PendingRecordSelection: string | null;
  ResetRecordCounts(): void;
  WasDeletedInSession(entity: EntityInfo | null, recordKey: string): boolean;
  PushCurrentStateToUrl(): void;
  DetectChanges(): void;
}

/** Navigates the explorer host directly to a deep-linked entity, smart filter, and pending record key. */
export function ApplyDeepLinkToDashboard(
  host: DataExplorerUrlStateHost,
  deepLink: DataExplorerDeepLink
): void {
  if (!deepLink.entity) {
    return;
  }
  const entity = host.Entities.find((e) => e.Name.toLowerCase() === deepLink.entity!.toLowerCase());
  if (!entity) {
    console.warn(`[DataExplorer] Deep link entity not found: ${deepLink.entity}`);
    return;
  }

  host.ResetRecordCounts();
  host.SelectedEntity = entity;
  host.SelectedAlternateBaseView = deepLink.abv || null;
  host.StateService.selectEntity(entity.Name);

  if (deepLink.filter) {
    host.StateService.setSmartFilterPrompt(deepLink.filter);
  }
  if (deepLink.record) {
    host.PendingRecordSelection = deepLink.record;
  }
}

/** Restores a saved view for `entity` from URL `viewId` after warming `UserViewEngine`. */
export async function RestoreViewForUrl(
  host: DataExplorerUrlStateHost,
  viewId: string,
  entity: EntityInfo
): Promise<void> {
  await UserViewEngine.Instance.Config(false);
  const accessibleViews = UserViewEngine.Instance.GetAccessibleViewsForEntity(entity.ID);
  const view = accessibleViews.find((v) => UUIDsEqual(v.ID, viewId)) || null;

  if (view) {
    host.SelectedViewEntity = view;
    host.StateService.selectView(viewId);
    if (view.SmartFilterEnabled && view.SmartFilterPrompt) {
      host.StateService.setSmartFilterPrompt(view.SmartFilterPrompt);
    }
  } else {
    console.warn('[DataExplorer] restoreViewFromUrl: view NOT FOUND, falling back to default. viewId=', viewId);
    host.SelectedViewEntity = null;
    host.StateService.selectView(null);
  }

  host.DetectChanges();
}

/** Applies parsed URL state onto the Data Explorer dashboard host while ignoring echoed self-writes. */
export async function ApplyUrlStateToDashboard(
  host: DataExplorerUrlStateHost,
  urlState: DataExplorerDeepLink
): Promise<void> {
  if (!urlState.entity) {
    host.SelectedEntity = null;
    host.SelectedRecord = null;
    host.DetailPanelEntity = null;
    host.StateService.selectEntity(null);
    host.StateService.closeDetailPanel();
    host.DetectChanges();
    return;
  }

  const entity = host.Entities.find((e) => e.Name.toLowerCase() === urlState.entity!.toLowerCase());
  if (!entity) {
    host.DetectChanges();
    return;
  }

  const entityChanged = host.SelectedEntity?.Name !== entity.Name;
  const previousAbv = host.SelectedAlternateBaseView;
  host.SelectedAlternateBaseView = urlState.viewId ? null : (urlState.abv || null);

  if (entityChanged) {
    host.ResetRecordCounts();
    host.SelectedEntity = entity;
    host.StateService.selectEntity(entity.Name);
  }

  const viewChanged = entityChanged || !IsSameSelectedViewId(host.SelectedViewEntity?.ID, urlState.viewId);
  if (viewChanged) {
    if (urlState.viewId) {
      await RestoreViewForUrl(host, urlState.viewId, entity);
    } else {
      host.SelectedViewEntity = null;
      host.StateService.selectView(null);
    }
  }

  if (!entityChanged && previousAbv !== host.SelectedAlternateBaseView) {
    host.PushCurrentStateToUrl();
  }
  if (entityChanged && !urlState.viewId) {
    host.StateService.setSmartFilterPrompt('');
  }
  if (viewChanged) {
    host.LiveFilterText = '';
    host.DebouncedFilterText = '';
  }

  const alreadySelected =
    Boolean(urlState.record) &&
    !entityChanged &&
    Boolean(host.SelectedRecord) &&
    Boolean(host.SelectedEntity) &&
    MatchesExplorerRecordKey(host.SelectedRecord!, host.SelectedEntity!, urlState.record!);

  if (urlState.record && host.WasDeletedInSession(entity, urlState.record)) {
    host.SelectedRecord = null;
    host.DetailPanelEntity = null;
    host.StateService.closeDetailPanel();
  } else if (alreadySelected) {
    // Already showing this record — echo back from our own param write.
  } else if (urlState.record) {
    if (entityChanged) {
      host.PendingRecordSelection = urlState.record;
      // Preserve the record key in ExplorerState immediately so ngOnInit's
      // pushCurrentStateToUrl() never strips `record=` from the URL before data loads.
      host.StateService.selectRecord(urlState.record, host.State.selectedRecordName || undefined);
    } else if (host.SelectedEntity) {
      const currentEntity = host.SelectedEntity;
      const matched = host.LoadedRecords.find((r) => MatchesExplorerRecordKey(r, currentEntity, urlState.record!));
      if (matched) {
        host.SelectedRecord = matched;
        host.DetailPanelEntity = currentEntity;
        host.StateService.selectRecord(
          buildPkString(matched, currentEntity),
          ResolveRecordDisplayName(matched, currentEntity)
        );
      } else {
        const stub = BuildStubRecordFromKeySegment(currentEntity, urlState.record);
        if (stub) {
          host.SelectedRecord = stub;
          host.DetailPanelEntity = currentEntity;
        } else {
          host.PendingRecordSelection = urlState.record;
        }
        host.StateService.selectRecord(urlState.record, host.State.selectedRecordName || undefined);
      }
    }
  } else {
    host.SelectedRecord = null;
    host.DetailPanelEntity = null;
    host.StateService.closeDetailPanel();
  }

  host.DetectChanges();
}
