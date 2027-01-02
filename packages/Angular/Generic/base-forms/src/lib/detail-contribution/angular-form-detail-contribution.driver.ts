import { ComponentRef, ViewContainerRef } from '@angular/core';
import {
  BaseEntity,
  CompositeKey,
  EntityInfo,
  IMetadataProvider,
  LogError,
  UserInfo,
} from '@memberjunction/core';
import { InteractiveFormsEngine } from '@memberjunction/core-entities';
import { BaseSingleton, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  BaseFormDetailContributionDriver,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  type FormDetailContributionCategoryBadge,
  type FormDetailContributionDescriptor,
  type FormDetailContributionMountHandle,
  type FormDetailContributionMountRequest,
} from '@memberjunction/viewing-core';
import { BaseFormPanel } from '../panel-slot/base-form-panel';
import { CollectFormContributionRegistrations } from '../panel-slot/collect-form-contribution-registrations';
import {
  ResolveContributionKey,
  ResolveFormContributionWinners,
  type FormContributionRegistration,
} from '../panel-slot/form-contribution';
import { MountFormContribution } from '../panel-slot/mount-form-contribution';
import { RefreshMountedPanelView, ResolveMountedComponentCdr } from '../panel-slot/refresh-mounted-panel-view';
import type { FormContext } from '../types/form-types';
import { EmbeddedFormPanelHostAdapter } from './embedded-form-panel-host-adapter';

type DetailRawRecord = FormDetailContributionMountRequest['RawRecord'];
type DetailPanelConfig = FormDetailContributionMountRequest['PanelConfig'];

type EntityRefreshListener = (entity: BaseEntity) => void;

interface HydratedEntityCacheEntry {
  Promise: Promise<BaseEntity>;
  RefCount: number;
  Listeners: Set<EntityRefreshListener>;
}

/**
 * Process-wide per-provider ref-counted store of hydrated `BaseEntity` instances
 * shared across all `AngularFormDetailContributionDriver` instances so switching or
 * stacking detail tabs on the same expanded row reuses one `InnerLoad` round-trip
 * and evicts automatically when all mounted panels for that row are destroyed.
 */
class DetailHydratedEntityStore extends BaseSingleton<DetailHydratedEntityStore> {
  private readonly cachesByProvider = new WeakMap<IMetadataProvider, Map<string, HydratedEntityCacheEntry>>();

  public static get Instance(): DetailHydratedEntityStore {
    return super.getInstance<DetailHydratedEntityStore>();
  }

  private getProviderCache(provider: IMetadataProvider): Map<string, HydratedEntityCacheEntry> {
    let map = this.cachesByProvider.get(provider);
    if (!map) {
      map = new Map<string, HydratedEntityCacheEntry>();
      this.cachesByProvider.set(provider, map);
    }
    return map;
  }

  public async Acquire(
    provider: IMetadataProvider,
    cacheKey: string,
    factory: () => Promise<BaseEntity>,
    listener?: EntityRefreshListener,
  ): Promise<BaseEntity> {
    const cache = this.getProviderCache(provider);
    const existing = cache.get(cacheKey);
    if (existing) {
      existing.RefCount++;
      if (listener) existing.Listeners.add(listener);
      try {
        return await existing.Promise;
      } catch (err) {
        this.Release(provider, cacheKey, listener);
        throw err;
      }
    }

    const promise = factory();
    const listeners = new Set<EntityRefreshListener>();
    if (listener) listeners.add(listener);
    const entry: HydratedEntityCacheEntry = { Promise: promise, RefCount: 1, Listeners: listeners };
    cache.set(cacheKey, entry);
    try {
      return await promise;
    } catch (err) {
      this.Release(provider, cacheKey, listener);
      throw err;
    }
  }

  public async Refresh(
    provider: IMetadataProvider,
    cacheKey: string,
    factory: () => Promise<BaseEntity>,
  ): Promise<BaseEntity> {
    const cache = this.getProviderCache(provider);
    const entry = cache.get(cacheKey);
    const previousPromise = entry?.Promise;
    const promise = factory();
    if (entry) {
      entry.Promise = promise;
    }
    try {
      const freshEntity = await promise;
      if (entry && entry.Promise === promise) {
        for (const listener of Array.from(entry.Listeners)) {
          try {
            listener(freshEntity);
          } catch {
            // Listener isolation
          }
        }
      }
      return freshEntity;
    } catch (err) {
      if (entry && entry.Promise === promise && previousPromise) {
        entry.Promise = previousPromise;
      }
      throw err;
    }
  }

  public Release(
    provider: IMetadataProvider,
    cacheKey: string,
    listener?: EntityRefreshListener,
  ): void {
    const cache = this.cachesByProvider.get(provider);
    const entry = cache?.get(cacheKey);
    if (!cache || !entry) {
      return;
    }
    if (listener) {
      entry.Listeners.delete(listener);
    }
    entry.RefCount--;
    if (entry.RefCount <= 0) {
      cache.delete(cacheKey);
    }
  }
}

function humanizeContributionKey(raw: string): string {
  const cleaned = raw
    .replace(/^form-panel:[^:]+:/i, '')
    .replace(/^related:/i, '')
    .replace(/[:_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
  if (!cleaned) {
    return 'Form Panel';
  }
  return cleaned
    .split(/\s+/)
    .map((word) => (word.length > 0 ? word[0]!.toUpperCase() + word.slice(1) : ''))
    .join(' ');
}

function resolveCategoryBadge(reg: FormContributionRegistration): FormDetailContributionCategoryBadge {
  const meta = reg.Metadata;
  if (meta.entity === '*') {
    return 'Global Wildcard';
  }
  if (reg.Source === 'metadata') {
    return 'Custom Widget';
  }
  const keyLower = (meta.contributionKey ?? '').toLowerCase();
  if (meta.slot === 'header' || meta.slot === 'before-fields' || keyLower.includes('overview')) {
    return 'Overview';
  }
  if (meta.relatedEntity || meta.entity.includes(':')) {
    return 'BizApps Panel';
  }
  return 'Form Panel';
}

function resolveDescriptorTitle(reg: FormContributionRegistration, contributionKey: string): string {
  const meta = reg.Metadata;
  if (reg.Title?.trim()) {
    return reg.Title.trim();
  }
  const metaTitle = typeof meta['title'] === 'string' ? meta['title'].trim() : '';
  if (metaTitle) {
    return metaTitle;
  }
  if (meta.relatedEntity?.trim()) {
    const colonIdx = meta.relatedEntity.lastIndexOf(':');
    return colonIdx >= 0 ? meta.relatedEntity.slice(colonIdx + 1).trim() : meta.relatedEntity.trim();
  }
  return humanizeContributionKey(contributionKey || reg.Registration?.Key || 'Form Panel');
}

function resolveDescriptorIcon(reg: FormContributionRegistration, badge: FormDetailContributionCategoryBadge): string {
  const metaIcon = typeof reg.Metadata['icon'] === 'string' ? reg.Metadata['icon'].trim() : '';
  if (metaIcon) {
    return metaIcon;
  }
  switch (badge) {
    case 'Overview':
      return 'fa-solid fa-address-card';
    case 'BizApps Panel':
      return 'fa-solid fa-layer-group';
    case 'Custom Widget':
      return 'fa-solid fa-puzzle-piece';
    case 'Global Wildcard':
      return 'fa-solid fa-wand-magic-sparkles';
    default:
      return 'fa-solid fa-window-maximize';
  }
}

function readRawField(record: DetailRawRecord, fieldName: string): unknown {
  if (fieldName in record) {
    return record[fieldName];
  }
  const lower = fieldName.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) {
      return record[key];
    }
  }
  return undefined;
}

function buildCompositeKeyFromRaw(
  entityInfo: EntityInfo | null | undefined,
  rawRecord: DetailRawRecord,
  rowKey: string,
): CompositeKey | null {
  const pks = entityInfo?.PrimaryKeys ?? [];
  if (pks.length > 0) {
    const pairs: Array<{ FieldName: string; Value: unknown }> = [];
    for (const pk of pks) {
      const val = readRawField(rawRecord, pk.Name);
      if (val !== null && val !== undefined && String(val).trim().length > 0) {
        pairs.push({ FieldName: pk.Name, Value: val });
      }
    }
    if (pairs.length === pks.length) {
      return new CompositeKey(pairs);
    }
  }
  if (pks.length === 1 && rowKey && rowKey.trim().length > 0 && !/^row-\d+$/i.test(rowKey.trim())) {
    return new CompositeKey([{ FieldName: pks[0]!.Name, Value: rowKey.trim() }]);
  }
  return null;
}

function matchesPanelConfig(
  reg: FormContributionRegistration,
  panel: DetailPanelConfig,
): boolean {
  if (panel.source && reg.Source !== panel.source) {
    return false;
  }
  if (panel.rowId?.trim()) {
    return Boolean(reg.RowID && UUIDsEqual(reg.RowID, panel.rowId.trim()));
  }
  if (panel.contributionKey?.trim()) {
    const target = panel.contributionKey.trim().toLowerCase();
    const resolvedKey = ResolveContributionKey(reg.Metadata).toLowerCase();
    const explicitKey = (reg.Metadata.contributionKey ?? '').trim().toLowerCase();
    if (resolvedKey === target || explicitKey === target) {
      return true;
    }
  }
  if (panel.registrationKey?.trim()) {
    const target = panel.registrationKey.trim().toLowerCase();
    const regKey = (reg.Registration?.Key ?? '').trim().toLowerCase();
    if (regKey && regKey === target) {
      return true;
    }
  }
  return false;
}

/**
 * Angular ClassFactory driver implementing {@link BaseFormDetailContributionDriver}
 * under `FORM_DETAIL_CONTRIBUTION_DRIVER_KEY`.
 *
 * Lists all winning compiled `BaseFormPanel` and metadata `MJ: Entity Form Contributions`
 * for an entity (excluding any tagged `detailEligible: false`), hydrates a real `BaseEntity`
 * via the shared per-provider ref-counted `DetailHydratedEntityStore`, wraps it in an
 * {@link EmbeddedFormPanelHostAdapter} with frameless `EmbeddedInDetailRow: true` `FormContext`,
 * and mounts via `MountFormContribution()` inside a defensive error boundary.
 */
@RegisterClass(BaseFormDetailContributionDriver, FORM_DETAIL_CONTRIBUTION_DRIVER_KEY)
export class AngularFormDetailContributionDriver extends BaseFormDetailContributionDriver<ViewContainerRef> {
  public async ListContributionsForEntity(
    entityName: string,
    provider: IMetadataProvider,
    contextUser?: UserInfo,
  ): Promise<FormDetailContributionDescriptor[]> {
    const trimmed = entityName?.trim();
    if (!trimmed || !provider) {
      return [];
    }

    await this.ensureInteractiveFormsLoaded(provider, contextUser);

    const entity = provider.EntityByName(trimmed);
    const registrations = CollectFormContributionRegistrations(entity, provider);
    const { Winners } = ResolveFormContributionWinners(trimmed, registrations);

    const descriptors: FormDetailContributionDescriptor[] = [];
    for (const reg of Winners) {
      if (reg.Metadata.detailEligible === false) {
        continue;
      }
      const contributionKey = ResolveContributionKey(reg.Metadata) || reg.Registration?.Key || reg.RowID || '';
      if (!contributionKey && !reg.Registration?.Key && !reg.RowID) {
        continue;
      }
      const badge = resolveCategoryBadge(reg);
      descriptors.push({
        ContributionKey: contributionKey,
        ...(reg.Registration?.Key ? { RegistrationKey: reg.Registration.Key } : {}),
        ...(reg.RowID ? { RowId: reg.RowID } : {}),
        Source: reg.Source ?? 'class',
        Title: resolveDescriptorTitle(reg, contributionKey),
        Icon: resolveDescriptorIcon(reg, badge),
        Slot: reg.Metadata.slot,
        CategoryBadge: badge,
        ...(reg.Metadata.relatedEntity ? { RelatedEntity: reg.Metadata.relatedEntity } : {}),
        DetailEligible: true,
        IsWildcard: reg.Metadata.entity === '*',
      });
    }

    descriptors.sort((a, b) => {
      if (a.IsWildcard !== b.IsWildcard) {
        return a.IsWildcard ? 1 : -1;
      }
      return a.Title.localeCompare(b.Title);
    });

    return descriptors;
  }

  public async MountContribution(
    host: ViewContainerRef,
    request: FormDetailContributionMountRequest,
  ): Promise<FormDetailContributionMountHandle> {
    const entityName = request.EntityName.trim();
    const provider = request.Provider;
    const user = request.ContextUser ?? provider.CurrentUser;

    await this.ensureInteractiveFormsLoaded(provider, user);

    const entityInfo = provider.EntityByName(entityName);
    const registrations = CollectFormContributionRegistrations(entityInfo, provider);
    const { Winners } = ResolveFormContributionWinners(entityName, registrations);
    const matched = Winners.find((reg) => matchesPanelConfig(reg, request.PanelConfig));

    if (!matched) {
      throw new Error(
        `Form contribution "${request.PanelConfig.title || request.PanelConfig.contributionKey || request.PanelConfig.registrationKey || request.PanelConfig.rowId || 'unknown'}" is not registered for ${entityName}.`,
      );
    }
    if (matched.Metadata.detailEligible === false) {
      throw new Error(
        `Form contribution "${request.PanelConfig.title || matched.Metadata.contributionKey || entityName}" is not eligible for Grid Master-Detail embedding.`,
      );
    }

    const store = DetailHydratedEntityStore.Instance;
    let currentCacheKey = this.buildHydrationCacheKey(entityName, request.RowKey);
    let compRef: ComponentRef<BaseFormPanel> | null = null;
    let adapter: EmbeddedFormPanelHostAdapter | null = null;
    let destroyed = false;

    const onSharedEntityRefreshed: EntityRefreshListener = (freshEntity) => {
      if (destroyed || !compRef || !adapter) {
        return;
      }
      adapter.UpdateRecord(freshEntity);
      compRef.setInput('Record', freshEntity);
      RefreshMountedPanelView(compRef);
    };

    const currentEntity = await store.Acquire(
      provider,
      currentCacheKey,
      () => this.hydrateEntityObject(entityName, entityInfo, request.RawRecord, request.RowKey, provider, user),
      onSharedEntityRefreshed,
    );

    const formContext: FormContext = {
      sectionFilter: '',
      showEmptyFields: false,
      showValidation: false,
      validationErrors: [],
      allowSectionReorder: false,
      collapsibleSections: false,
      enableRecordLinks: true,
      enableAppLinks: false, // the panel host adapter only forwards record navigation
      EmbeddedInDetailRow: request.PanelConfig.showChrome !== true,
    };

    adapter = new EmbeddedFormPanelHostAdapter({
      Record: currentEntity,
      Provider: provider,
      FormContext: formContext,
      OnNavigate: request.OnNavigate,
      OnRowCountChange: request.OnRowCountChange,
    });

    try {
      compRef = MountFormContribution(host, matched);
      if (!compRef) {
        throw new Error(`Unable to instantiate form contribution for ${entityName}.`);
      }

      adapter.SetCdr(ResolveMountedComponentCdr(compRef) ?? compRef.changeDetectorRef);
      this.bindPanelInputs(compRef, currentEntity, adapter, formContext, matched);
      compRef.changeDetectorRef.detectChanges();
    } catch (err) {
      adapter.Dispose();
      if (compRef) {
        try {
          compRef.destroy();
        } catch {
          // Best-effort cleanup after failed mount
        }
      }
      store.Release(provider, currentCacheKey, onSharedEntityRefreshed);
      LogError('AngularFormDetailContributionDriver: failed to mount contribution', undefined, err);
      throw err instanceof Error ? err : new Error('Failed to mount form contribution panel.');
    }

    let updateSeq = 0;

    return {
      Destroy: () => {
        if (destroyed) {
          return;
        }
        destroyed = true;
        updateSeq++;
        adapter?.Dispose();
        if (compRef) {
          try {
            compRef.destroy();
          } catch {
            // Protect grid collapse from throwing third-party ngOnDestroy
          }
          compRef = null;
        }
        store.Release(provider, currentCacheKey, onSharedEntityRefreshed);
      },
      UpdateRecord: async (nextRawRecord: DetailRawRecord, nextRowKey: string) => {
        if (destroyed || !compRef || !adapter) {
          return;
        }
        const mySeq = ++updateSeq;
        const nextCacheKey = this.buildHydrationCacheKey(entityName, nextRowKey);

        // Same row refreshed: cleanly re-hydrate via InnerLoad (with LoadFromData fallback)
        // and broadcast the refreshed full BaseEntity to every mounted panel on this row.
        if (nextCacheKey === currentCacheKey) {
          await store.Refresh(provider, currentCacheKey, () =>
            this.hydrateEntityObject(entityName, entityInfo, nextRawRecord, nextRowKey, provider, user),
          );
          return;
        }

        const nextEntity = await store.Acquire(
          provider,
          nextCacheKey,
          () => this.hydrateEntityObject(entityName, entityInfo, nextRawRecord, nextRowKey, provider, user),
          onSharedEntityRefreshed,
        );
        if (destroyed || !compRef || !adapter || mySeq !== updateSeq) {
          store.Release(provider, nextCacheKey, onSharedEntityRefreshed);
          return;
        }
        const previousCacheKey = currentCacheKey;
        currentCacheKey = nextCacheKey;
        store.Release(provider, previousCacheKey, onSharedEntityRefreshed);

        adapter.UpdateRecord(nextEntity);
        try {
          compRef.setInput('Record', nextEntity);
          compRef.changeDetectorRef.detectChanges();
        } catch (err) {
          LogError('AngularFormDetailContributionDriver: failed to update contribution record', undefined, err);
          throw err instanceof Error ? err : new Error('Failed to update form contribution record.');
        }
      },
    };
  }

  private bindPanelInputs(
    compRef: ComponentRef<BaseFormPanel>,
    record: BaseEntity,
    adapter: EmbeddedFormPanelHostAdapter,
    formContext: FormContext,
    matched: FormContributionRegistration,
  ): void {
    compRef.setInput('Record', record);
    compRef.setInput('FormComponent', adapter);
    compRef.setInput('FormContext', formContext);
    compRef.setInput('RegistrationMetadata', matched.Metadata);
  }

  private async ensureInteractiveFormsLoaded(
    provider: IMetadataProvider,
    contextUser?: UserInfo,
  ): Promise<void> {
    try {
      const engine = InteractiveFormsEngine.Instance;
      if (!engine || engine.Loaded || engine.IsPermissionConstrained) {
        return;
      }
      if (engine.ProviderToUse && engine.ProviderToUse !== provider) {
        return;
      }
      await engine.Config(false, contextUser ?? provider.CurrentUser, provider);
    } catch {
      // Non-fatal: compiled class registrations still work even when metadata engine is unavailable
    }
  }

  private buildHydrationCacheKey(entityName: string, rowKey: string): string {
    return `${entityName.toLowerCase()}::${rowKey.trim().toLowerCase()}`;
  }

  private async hydrateEntityObject(
    entityName: string,
    entityInfo: EntityInfo | null | undefined,
    rawRecord: DetailRawRecord,
    rowKey: string,
    provider: IMetadataProvider,
    user: UserInfo | undefined,
  ): Promise<BaseEntity> {
    const entityObj = await provider.GetEntityObject<BaseEntity>(entityName, user);
    if (!entityObj) {
      throw new Error(`Unable to construct entity object for "${entityName}".`);
    }

    const compositeKey = buildCompositeKeyFromRaw(entityInfo, rawRecord, rowKey);
    if (compositeKey) {
      try {
        const loaded = await entityObj.InnerLoad(compositeKey);
        if (loaded) {
          return entityObj;
        }
      } catch {
        // Fall back to LoadFromData below so offline / partial payloads still render cleanly
      }
    }

    await entityObj.LoadFromData({ ...rawRecord });
    return entityObj;
  }
}

/**
 * Tree-shake guard imported by bootstrap manifests so `@RegisterClass` executes and
 * populates `BaseFormDetailContributionDriver` -> `FORM_DETAIL_CONTRIBUTION_DRIVER_KEY`.
 */
export function LoadAngularFormDetailContributionDriver(): void {
  void AngularFormDetailContributionDriver;
}
