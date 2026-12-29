import { ApplicationInfo, EntityInfo } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import { AppEntityGroup, DataExplorerFilter, RecentRecordAccess } from './models/explorer-state.interface';

/** Summary item for the quick-access recent record entity filter pills. */
export interface UniqueRecentRecordEntity {
  EntityId: string;
  EntityName: string;
  Icon: string;
  Count: number;
}

/** Filters an entity list by a case-insensitive search substring across name, display name, description, and schema. */
export function FilterEntitiesByText(entities: EntityInfo[], filterText: string): EntityInfo[] {
  const search = filterText.trim().toLowerCase();
  if (!search) {
    return entities;
  }
  return entities.filter(
    (e) =>
      e.Name.toLowerCase().includes(search) ||
      (e.DisplayName && e.DisplayName.toLowerCase().includes(search)) ||
      (e.Description && e.Description.toLowerCase().includes(search)) ||
      (e.SchemaName && e.SchemaName.toLowerCase().includes(search))
  );
}

/** Builds sorted `AppEntityGroup[]` groupings from metadata applications and visible entities. */
export function BuildAppEntityGroupsFromApplications(
  applications: ApplicationInfo[],
  entities: EntityInfo[],
  expandedAppGroups: readonly string[]
): AppEntityGroup[] {
  const entityIdToApps = new Map<string, ApplicationInfo[]>();
  const groupMap = new Map<string, AppEntityGroup>();

  for (const app of applications) {
    for (const appEntity of app.ApplicationEntities) {
      const apps = entityIdToApps.get(appEntity.EntityID);
      if (apps) {
        apps.push(app);
      } else {
        entityIdToApps.set(appEntity.EntityID, [app]);
      }
    }
  }

  const ungroupedEntities: EntityInfo[] = [];
  for (const entity of entities) {
    const apps = entityIdToApps.get(entity.ID);
    if (apps) {
      for (const app of apps) {
        let group = groupMap.get(app.ID);
        if (!group) {
          group = {
            applicationId: app.ID,
            applicationName: app.Name,
            applicationIcon: app.Icon || 'fa-solid fa-cube',
            applicationColor: app.Color,
            entities: [],
            isExpanded: false,
          };
          groupMap.set(app.ID, group);
        }
        group.entities.push(entity);
      }
    } else {
      ungroupedEntities.push(entity);
    }
  }

  const groups = Array.from(groupMap.values()).sort((a, b) =>
    a.applicationName.localeCompare(b.applicationName)
  );

  if (ungroupedEntities.length > 0) {
    groups.push({
      applicationId: '__system_other__',
      applicationName: 'System & Other',
      applicationIcon: 'fa-solid fa-ellipsis',
      applicationColor: 'var(--mj-text-disabled)',
      entities: ungroupedEntities,
      isExpanded: false,
    });
  }

  const expandedSet = new UUIDSet(expandedAppGroups);
  for (const group of groups) {
    group.isExpanded = expandedSet.Has(group.applicationId);
  }

  return groups;
}

/** Filters application groups for search text and favorites-only home mode. */
export function FilterAppEntityGroups(
  groups: AppEntityGroup[],
  homeViewMode: 'all' | 'favorites',
  filterText: string,
  favoriteIds: ReadonlySet<string>
): AppEntityGroup[] {
  const hasSearch = Boolean(filterText.trim());
  return groups
    .map((group) => {
      let matched = group.entities;
      if (homeViewMode === 'favorites') {
        matched = matched.filter((e) => favoriteIds.has(e.ID));
      }
      if (hasSearch) {
        matched = FilterEntitiesByText(matched, filterText);
      }
      return {
        ...group,
        entities: matched,
        isExpanded: hasSearch ? true : group.isExpanded,
      };
    })
    .filter((group) => group.entities.length > 0);
}

/** Aggregates unique entities represented in recent record accesses for filter chips. */
export function ComputeUniqueRecentRecordEntities(
  recentRecords: RecentRecordAccess[],
  resolveIcon: (entityId: string) => string
): UniqueRecentRecordEntity[] {
  const map = new Map<string, UniqueRecentRecordEntity>();
  for (const record of recentRecords) {
    const existing = map.get(record.entityId);
    if (existing) {
      existing.Count++;
    } else {
      map.set(record.entityId, {
        EntityId: record.entityId,
        EntityName: record.entityName,
        Icon: resolveIcon(record.entityId),
        Count: 1,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => b.Count - a.Count);
}

/** Filters a flat list of recent records by optional entity ID. */
export function FilterRecentRecordsList(
  records: RecentRecordAccess[],
  entityFilterId: string | null
): RecentRecordAccess[] {
  if (!entityFilterId) {
    return records;
  }
  return records.filter((r) => r.entityId === entityFilterId);
}

/** Resolves an optional entity filter for flat entity lists in home/app view. */
export function FilterFlatEntitiesList(
  entities: EntityInfo[],
  homeViewMode: 'all' | 'favorites',
  filterText: string,
  favoriteIds: ReadonlySet<string>,
  entityFilter: DataExplorerFilter | null
): EntityInfo[] {
  if (!entityFilter?.applicationId && !filterText.trim() && homeViewMode !== 'favorites') {
    return [];
  }
  let result = entities;
  if (homeViewMode === 'favorites') {
    result = result.filter((e) => favoriteIds.has(e.ID));
  }
  if (filterText.trim()) {
    result = FilterEntitiesByText(result, filterText);
  }
  return result;
}

/** Pre-computes a relative time label ("2m ago", "3h ago") off the Angular change-detection cycle. */
export function FormatRelativeTimeLabel(date: Date): string {
  if (!date) return '';
  const msPerMinute = 60000;
  const msPerHour = 3600000;
  const msPerDay = 86400000;
  const diff = Date.now() - new Date(date).getTime();
  const minutes = Math.floor(diff / msPerMinute);
  const hours = Math.floor(diff / msPerHour);
  const days = Math.floor(diff / msPerDay);

  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return new Date(date).toLocaleDateString();
}
