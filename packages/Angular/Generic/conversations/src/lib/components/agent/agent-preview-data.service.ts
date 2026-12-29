import { Injectable, OnDestroy } from '@angular/core';
import {
  BaseEntity,
  type BaseEntityEvent,
  type IMetadataProvider,
  Metadata,
  RunView,
  type UserInfo,
} from '@memberjunction/core';
import {
  USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
  USER_CONNECTED_ACCOUNT_ENTITY_NAME,
  USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
  EscapeSQLString,
  type MJEvent,
  MJEventType,
  MJGlobal,
  NormalizeUUID,
  UUIDsEqual,
} from '@memberjunction/global';
import type { Subscription } from 'rxjs';
import {
  ACCOUNT_TYPE_PREVIEW_FIELDS,
  AGENT_PREVIEW_FIELDS,
  BuildAgentPreviewAccountBindings,
  BuildOptimisticAgentPreviewSummary,
  CONNECTED_ACCOUNT_BINDING_PREVIEW_FIELDS,
  CONNECTED_ACCOUNT_PREVIEW_FIELDS,
  NormalizeAgentPreviewIconClass,
  SanitizeAgentPreviewImageUrl,
  type AgentPreviewSummary,
  type SimpleAgentPreviewRow,
  type SimpleConnectedAccountBindingPreviewRow,
  type SimpleConnectedAccountPreviewRow,
  type SimpleConnectedAccountTypePreviewRow,
} from './agent-preview-popover.model';

const INVALIDATION_ENTITY_NAMES = new Set<string>([
  'mj: ai agents',
  USER_CONNECTED_ACCOUNT_ENTITY_NAME.toLowerCase(),
  USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME.toLowerCase(),
  USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME.toLowerCase(),
]);

/**
 * Per-provider, per-`(userId, agentId)` session cache and batched `RunViews` loader
 * for `<mj-agent-preview-popover>`.
 *
 * Uses `WeakMap<IMetadataProvider, ...>` so provider lifetimes are never pinned,
 * deduplicates concurrent in-flight lookups with deterministic `.finally()` cleanup,
 * and auto-invalidates on `BaseEntity` save/delete/remote-invalidate events for
 * agents, connected accounts, and bindings.
 */
@Injectable({ providedIn: 'root' })
export class AgentPreviewDataService implements OnDestroy {
  private readonly cachesByProvider = new WeakMap<IMetadataProvider, Map<string, AgentPreviewSummary>>();
  private readonly inFlightByProvider = new WeakMap<
    IMetadataProvider,
    Map<string, Promise<AgentPreviewSummary>>
  >();
  private entityEventSub: Subscription | null = null;

  constructor() {
    this.subscribeToEntityInvalidations();
  }

  public ngOnDestroy(): void {
    this.entityEventSub?.unsubscribe();
    this.entityEventSub = null;
  }

  /** Returns an instant optimistic summary from `AIEngineBase` cache (or cached session entry) without waiting on network I/O. */
  public GetOptimisticSummary(params: {
    AgentID: string;
    FallbackName?: string | null;
    CurrentUser?: UserInfo | null;
    Provider?: IMetadataProvider | null;
  }): AgentPreviewSummary {
    const md = this.resolveProvider(params.Provider);
    const userId = this.resolveUserId(params.CurrentUser, md);
    const cacheKey = this.buildCacheKey(userId, params.AgentID);
    const cached = md ? this.cachesByProvider.get(md)?.get(cacheKey) : undefined;
    if (cached) {
      return cached;
    }
    const cachedAgent = this.findCachedAgent(params.AgentID, md);
    return BuildOptimisticAgentPreviewSummary({
      AgentID: params.AgentID,
      FallbackName: params.FallbackName,
      CachedAgent: cachedAgent,
    });
  }

  /**
   * Loads live agent metadata plus the signed-in user's connected accounts and binding state
   * for `AgentID` in a single batched `RunViews` call (`ResultType: 'simple'` + `Fields` projection).
   */
  public async LoadAgentPreview(params: {
    AgentID: string;
    FallbackName?: string | null;
    CurrentUser?: UserInfo | null;
    Provider?: IMetadataProvider | null;
    ForceRefresh?: boolean;
  }): Promise<AgentPreviewSummary> {
    const md = this.resolveProvider(params.Provider);
    const userId = this.resolveUserId(params.CurrentUser, md);
    if (!md) {
      return BuildOptimisticAgentPreviewSummary({
        AgentID: params.AgentID,
        FallbackName: params.FallbackName,
      });
    }

    const cacheKey = this.buildCacheKey(userId, params.AgentID);
    const providerCache = this.getOrCreateCache(md);
    if (!params.ForceRefresh) {
      const hit = providerCache.get(cacheKey);
      if (hit) {
        return hit;
      }
    }

    const inFlightMap = this.getOrCreateInFlight(md);
    const existingPromise = inFlightMap.get(cacheKey);
    if (existingPromise && !params.ForceRefresh) {
      return existingPromise;
    }

    const loadPromise = this.fetchAgentPreview(md, userId, params.AgentID, params.FallbackName ?? null)
      .then((summary) => {
        providerCache.set(cacheKey, summary);
        return summary;
      })
      .finally(() => {
        if (inFlightMap.get(cacheKey) === loadPromise) {
          inFlightMap.delete(cacheKey);
        }
      });

    inFlightMap.set(cacheKey, loadPromise);
    return loadPromise;
  }

  /** Invalidates cached preview entries for a specific agent (e.g. after editing bindings in the drawer). */
  public InvalidateAgent(agentId: string, provider?: IMetadataProvider | null): void {
    const md = this.resolveProvider(provider);
    if (!md) {
      return;
    }
    const providerCache = this.cachesByProvider.get(md);
    if (!providerCache) {
      return;
    }
    const suffix = `::${NormalizeUUID(agentId)}`;
    for (const key of Array.from(providerCache.keys())) {
      if (key.endsWith(suffix)) {
        providerCache.delete(key);
      }
    }
  }

  /** Clears all cached agent preview summaries for a provider. */
  public InvalidateAll(provider?: IMetadataProvider | null): void {
    const md = this.resolveProvider(provider);
    if (!md) {
      return;
    }
    this.cachesByProvider.get(md)?.clear();
  }

  private async fetchAgentPreview(
    md: IMetadataProvider,
    userId: string | null,
    agentId: string,
    fallbackName: string | null
  ): Promise<AgentPreviewSummary> {
    const rv = RunView.FromMetadataProvider(md);
    const escapedAgentId = EscapeSQLString(agentId);
    const ownerFilter = userId ? `UserID='${EscapeSQLString(userId)}'` : '1 = 0';
    const aiAgentsEntityId = md.EntityByName?.('MJ: AI Agents')?.ID ?? null;

    const [agentRes, typesRes, accountsRes, bindingsRes] = await rv.RunViews([
      {
        EntityName: 'MJ: AI Agents',
        Fields: [...AGENT_PREVIEW_FIELDS],
        ExtraFilter: `ID='${escapedAgentId}'`,
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'simple',
      },
      {
        EntityName: USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
        Fields: [...ACCOUNT_TYPE_PREVIEW_FIELDS],
        OrderBy: 'Name ASC',
        ResultType: 'simple',
      },
      {
        EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
        Fields: [...CONNECTED_ACCOUNT_PREVIEW_FIELDS],
        ExtraFilter: `${ownerFilter} AND Status='Connected'`,
        OrderBy: 'Type ASC, Label ASC',
        ResultType: 'simple',
      },
      {
        EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
        Fields: [...CONNECTED_ACCOUNT_BINDING_PREVIEW_FIELDS],
        ExtraFilter: ownerFilter,
        ResultType: 'simple',
      },
    ]);

    const cachedAgent = this.findCachedAgent(agentId, md);
    const agentRow =
      agentRes?.Success && agentRes.Results?.length > 0
        ? (agentRes.Results[0] as SimpleAgentPreviewRow)
        : null;
    const types = typesRes?.Success ? (typesRes.Results as SimpleConnectedAccountTypePreviewRow[]) : [];
    const accounts = accountsRes?.Success ? (accountsRes.Results as SimpleConnectedAccountPreviewRow[]) : [];
    const bindings = bindingsRes?.Success
      ? (bindingsRes.Results as SimpleConnectedAccountBindingPreviewRow[])
      : [];

    const accountBindings = BuildAgentPreviewAccountBindings({
      AgentID: agentId,
      AiAgentsEntityID: aiAgentsEntityId,
      AccountTypes: types,
      Accounts: accounts,
      Bindings: bindings,
    });
    const boundAccountCount = accountBindings.filter((item) => item.BindingStatus === 'bound').length;

    return {
      AgentID: agentId,
      Name: agentRow?.Name?.trim() || cachedAgent?.Name?.trim() || fallbackName?.trim() || 'AI Agent',
      Status: agentRow?.Status ?? cachedAgent?.Status ?? 'Active',
      Description: agentRow?.Description?.trim() || cachedAgent?.Description?.trim() || null,
      IconClass: NormalizeAgentPreviewIconClass(agentRow?.IconClass ?? cachedAgent?.IconClass),
      LogoURL: SanitizeAgentPreviewImageUrl(agentRow?.LogoURL ?? cachedAgent?.LogoURL),
      AccountBindings: accountBindings,
      BoundAccountCount: boundAccountCount,
      TotalAccountCount: accountBindings.length,
    };
  }

  private findCachedAgent(
    agentId: string,
    provider: IMetadataProvider | null
  ): Partial<SimpleAgentPreviewRow> | null {
    try {
      const engine = provider
        ? (AIEngineBase.GetProviderInstance<AIEngineBase>(provider, AIEngineBase) as AIEngineBase)
        : AIEngineBase.Instance;
      const match = engine?.ReadableAgents?.find((a) => UUIDsEqual(a.ID, agentId));
      if (!match) {
        return null;
      }
      return {
        ID: match.ID,
        Name: match.Name,
        Description: match.Description,
        Status: match.Status,
        IconClass: match.IconClass,
        LogoURL: match.LogoURL,
      };
    } catch {
      return null;
    }
  }

  private subscribeToEntityInvalidations(): void {
    try {
      this.entityEventSub = MJGlobal.Instance.GetEventListener(false).subscribe((event: MJEvent) => {
        if (
          event.event !== MJEventType.ComponentEvent ||
          event.eventCode !== BaseEntity.BaseEventCode ||
          !event.args
        ) {
          return;
        }
        const args = event.args as BaseEntityEvent;
        const entityName =
          args.type === 'remote-invalidate'
            ? args.entityName
            : args.baseEntity?.EntityInfo?.Name;
        const normalized = entityName?.trim().toLowerCase() ?? '';
        if (!INVALIDATION_ENTITY_NAMES.has(normalized)) {
          return;
        }
        const eventProvider =
          args.type === 'remote-invalidate'
            ? args.provider
            : this.asMetadataProvider(args.baseEntity?.ProviderToUse);
        this.InvalidateAll(eventProvider ?? null);
      });
    } catch {
      // Non-browser or minimal test environments without MJGlobal event listener.
    }
  }

  private asMetadataProvider(candidate: object | null | undefined): IMetadataProvider | null {
    if (!candidate || typeof candidate !== 'object') {
      return null;
    }
    return 'EntityByName' in candidate ? (candidate as IMetadataProvider) : null;
  }

  private resolveProvider(provider?: IMetadataProvider | null): IMetadataProvider | null {
    return provider ?? Metadata.Provider ?? null;
  }

  private resolveUserId(user: UserInfo | null | undefined, provider: IMetadataProvider | null): string | null {
    return user?.ID?.trim() || provider?.CurrentUser?.ID?.trim() || null;
  }

  private buildCacheKey(userId: string | null, agentId: string): string {
    const userPart = userId ? NormalizeUUID(userId) : 'anon';
    return `${userPart}::${NormalizeUUID(agentId)}`;
  }

  private getOrCreateCache(provider: IMetadataProvider): Map<string, AgentPreviewSummary> {
    let cache = this.cachesByProvider.get(provider);
    if (!cache) {
      cache = new Map<string, AgentPreviewSummary>();
      this.cachesByProvider.set(provider, cache);
    }
    return cache;
  }

  private getOrCreateInFlight(
    provider: IMetadataProvider
  ): Map<string, Promise<AgentPreviewSummary>> {
    let map = this.inFlightByProvider.get(provider);
    if (!map) {
      map = new Map<string, Promise<AgentPreviewSummary>>();
      this.inFlightByProvider.set(provider, map);
    }
    return map;
  }
}
