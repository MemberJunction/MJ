import { Injectable } from '@angular/core';
import {
    CompositeKey,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    type DiagramCard,
} from '@memberjunction/diagram-core';
import type { DiagramStudioCardDisplay } from '@memberjunction/ng-diagram-studio';

/** Maximum live nested traversal hops for diagram artifact cards (§2.7.1). */
export const DEFAULT_MAX_CARD_TRAVERSAL_HOPS = 3; // Configurable initial hop ceiling per §2.7.1.
/** Maximum visible descendant cards resolved per render cycle (§2.7.1). */
export const DEFAULT_MAX_VISIBLE_CARD_DESCENDANTS = 32; // Configurable initial fan-out budget per §2.7.1.
/** Maximum rows rendered inside a compact diagram table card. */
const MAX_CARD_PREVIEW_ROWS = 5; // Bounds compact card DOM height inside diagram nodes.

/** Resolution options threading provider, user, permission epoch, and traversal guards (§2.7.1). */
export interface DiagramCardResolveOptions {
    Provider: IMetadataProvider;
    ContextUser?: UserInfo;
    PermissionEpoch: string;
    SourceVersionID: string;
    AncestorArtifactIDs?: ReadonlySet<string>;
    CurrentHop?: number;
    MaxHops?: number;
    MaxDescendants?: number;
    /** Optional provenance verifier for SavedQuery cards; unverified queries are masked fail-closed (§2.7.1). */
    VerifySavedQueryProvenance?: (queryId: string, valueField?: string) => boolean;
}

/**
 * Source-bound Angular service that resolves `DiagramCard` references (`EntityView`,
 * `SavedQuery`, `Artifact`) into safe {@link DiagramStudioCardDisplay} DTOs under the
 * caller's `IMetadataProvider` and `UserInfo` (§2.7.1).
 *
 * Enforces FLS/entity read denial masking, cycle & hop budgets, fail-closed SavedQuery
 * provenance masking, and provider/user/epoch/version-scoped ephemeral WeakMap caching.
 * Never persists resolved values into artifact JSON, CRDT state, or previews.
 */
@Injectable({ providedIn: 'root' })
export class DiagramCardService {
    private readonly cacheByProvider = new WeakMap<IMetadataProvider, Map<string, DiagramStudioCardDisplay>>();

    /** Resolves a batch of diagram cards into safe display DTOs keyed by OwnerID. */
    public async ResolveCards(
        cards: ReadonlyArray<{ OwnerID: string; Card: DiagramCard }>,
        options: DiagramCardResolveOptions,
    ): Promise<Record<string, DiagramStudioCardDisplay>> {
        const result: Record<string, DiagramStudioCardDisplay> = {};
        const maxDescendants = Math.max(1, options.MaxDescendants ?? DEFAULT_MAX_VISIBLE_CARD_DESCENDANTS);
        const maxHops = Math.max(1, options.MaxHops ?? DEFAULT_MAX_CARD_TRAVERSAL_HOPS);
        const currentHop = options.CurrentHop ?? 0;

        for (let i = 0; i < cards.length; i++) {
            const item = cards[i];
            if (i >= maxDescendants || currentHop >= maxHops) {
                result[item.OwnerID] = this.buildMaskedDisplay(item.OwnerID, 'Display budget reached');
                continue;
            }
            result[item.OwnerID] = await this.ResolveSingleCard(item.OwnerID, item.Card, options);
        }
        return result;
    }

    /** Resolves one card reference with provider/user/epoch/version-scoped caching and FLS masking. */
    public async ResolveSingleCard(
        ownerId: string,
        card: DiagramCard,
        options: DiagramCardResolveOptions,
    ): Promise<DiagramStudioCardDisplay> {
        const user = options.ContextUser ?? options.Provider.CurrentUser;
        if (!user) {
            return this.buildMaskedDisplay(ownerId);
        }

        const cacheKey = this.buildCacheKey(user.ID, options.PermissionEpoch, options.SourceVersionID, ownerId, card);
        const providerCache = this.getProviderCache(options.Provider);
        const cached = providerCache.get(cacheKey);
        if (cached) {
            return { ...cached };
        }

        let resolved: DiagramStudioCardDisplay;
        if (card.Kind === 'EntityView') {
            resolved = await this.resolveEntityViewCard(ownerId, card, options.Provider, user);
        } else if (card.Kind === 'SavedQuery') {
            resolved = this.resolveSavedQueryCard(ownerId, card, options);
        } else if (card.Kind === 'Artifact') {
            resolved = await this.resolveArtifactCard(ownerId, card, options);
        } else {
            resolved = {
                OwnerID: ownerId,
                Title: card.EntityName,
                Subtitle: card.RecordID,
                Status: 'ready',
                TargetEntityName: card.EntityName,
                TargetRecordID: card.RecordID,
            };
        }

        providerCache.set(cacheKey, resolved);
        return { ...resolved };
    }

    /** Clears all ephemeral cached card results for a provider (call on permission revoke or viewer destroy). */
    public ClearCacheForProvider(provider: IMetadataProvider | null | undefined): void {
        if (!provider) return;
        this.cacheByProvider.delete(provider);
    }

    private async resolveEntityViewCard(
        ownerId: string,
        card: Extract<DiagramCard, { Kind: 'EntityView' }>,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<DiagramStudioCardDisplay> {
        const viewId = card.ViewID?.trim();
        const entityInfo = provider.EntityByName(card.EntityName);
        if (!entityInfo || !viewId) {
            return this.buildMaskedDisplay(ownerId);
        }
        const perms = entityInfo.GetUserPermisions(user);
        if (!perms?.CanRead) {
            return this.buildMaskedDisplay(ownerId);
        }

        // Enforce Field-Level Security via real MJCore EntityInfo.IsFieldReadableByUser (F-10, §2.7.1).
        let canonicalValueField: string | undefined;
        if (card.ValueField) {
            const field = entityInfo.Fields.find(
                (f) => f.Name.trim().toLowerCase() === card.ValueField!.trim().toLowerCase(),
            );
            if (!field || !entityInfo.IsFieldReadableByUser(field.Name, user)) {
                return this.buildMaskedDisplay(ownerId);
            }
            canonicalValueField = field.Name;
        }

        const pkFields = (entityInfo.PrimaryKeys ?? [])
            .map((pk) => pk.Name)
            .filter((name): name is string => Boolean(name && name.trim()));
        if (pkFields.length === 0) {
            return this.buildMaskedDisplay(ownerId);
        }

        try {
            const rv = RunView.FromMetadataProvider(provider);
            // Authorize and verify the saved view belongs to card.EntityName before executing (F-6).
            const viewLookup = await rv.RunView<{
                ID: string;
                Name?: string | null;
                EntityID?: string | null;
                Entity?: string | null;
            }>(
                {
                    EntityName: 'MJ: User Views',
                    ExtraFilter: `ID='${EscapeSQLString(viewId)}'`,
                    Fields: ['ID', 'Name', 'EntityID', 'Entity'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            const viewRow = viewLookup.Success ? viewLookup.Results?.[0] : undefined;
            if (!viewRow) {
                return this.buildMaskedDisplay(ownerId);
            }
            const matchesEntityId = Boolean(viewRow.EntityID && entityInfo.ID && UUIDsEqual(viewRow.EntityID, entityInfo.ID));
            const matchesEntityName = Boolean(
                viewRow.Entity && viewRow.Entity.trim().toLowerCase() === entityInfo.Name.trim().toLowerCase(),
            );
            if (!matchesEntityId && !matchesEntityName) {
                return this.buildMaskedDisplay(ownerId);
            }

            const fields = canonicalValueField
                ? Array.from(new Set([...pkFields, canonicalValueField]))
                : pkFields;
            const res = await rv.RunView<Record<string, string | number | boolean | null | undefined>>(
                {
                    ViewID: viewRow.ID,
                    Fields: fields,
                    MaxRows: MAX_CARD_PREVIEW_ROWS,
                    ResultType: 'simple',
                },
                user,
            );
            if (!res.Success) {
                return this.buildMaskedDisplay(ownerId);
            }
            const rows = res.Results ?? [];
            const totalCount =
                typeof res.TotalRowCount === 'number' && Number.isFinite(res.TotalRowCount) && res.TotalRowCount >= rows.length
                    ? res.TotalRowCount
                    : rows.length;
            const firstVal = canonicalValueField && rows[0] ? rows[0][canonicalValueField] : undefined;
            const primaryValue =
                card.Display === 'kpi'
                    ? firstVal !== undefined && firstVal !== null
                        ? String(firstVal)
                        : `${totalCount} record${totalCount === 1 ? '' : 's'}`
                    : `${totalCount} record${totalCount === 1 ? '' : 's'}`;

            let targetRecordId: string | undefined;
            if (rows[0]) {
                try {
                    targetRecordId = CompositeKey.FromEntityRecord(entityInfo, rows[0]).ToCompactURLSegment() || undefined;
                } catch {
                    targetRecordId = undefined;
                }
            }

            const permittedTableColumns =
                card.Display === 'table'
                    ? fields.filter((f) => entityInfo.IsFieldReadableByUser(f, user))
                    : [];

            return {
                OwnerID: ownerId,
                Title: viewRow.Name?.trim() || entityInfo.DisplayNameOrName,
                PrimaryValue: primaryValue,
                Subtitle:
                    card.Display === 'table'
                        ? `Top ${rows.length} of ${totalCount} rows`
                        : entityInfo.DisplayNameOrName,
                Status: 'ready',
                ...(card.Display === 'table' && permittedTableColumns.length > 0
                    ? {
                          Columns: permittedTableColumns,
                          Rows: rows.map((r) => permittedTableColumns.map((col) => String(r[col] ?? '—'))),
                      }
                    : {}),
                ActionLabel: 'Open Entity',
                TargetEntityName: entityInfo.Name,
                ...(targetRecordId ? { TargetRecordID: targetRecordId } : {}),
            };
        } catch {
            return this.buildMaskedDisplay(ownerId);
        }
    }

    private resolveSavedQueryCard(
        ownerId: string,
        card: Extract<DiagramCard, { Kind: 'SavedQuery' }>,
        options: DiagramCardResolveOptions,
    ): DiagramStudioCardDisplay {
        // Saved queries without verifiable entity/column provenance are masked fail-closed (§2.7.1).
        const hasProvenance = options.VerifySavedQueryProvenance?.(card.QueryID, card.ValueField) ?? false;
        if (!hasProvenance) {
            return this.buildMaskedDisplay(ownerId);
        }
        return {
            OwnerID: ownerId,
            Title: 'Verified Query Card',
            PrimaryValue: card.Display === 'kpi' ? 'Live' : 'Summary',
            Subtitle: card.ValueField ? `Field: ${card.ValueField}` : 'Authorized query',
            Status: 'ready',
        };
    }

    private async resolveArtifactCard(
        ownerId: string,
        card: Extract<DiagramCard, { Kind: 'Artifact' }>,
        options: DiagramCardResolveOptions,
    ): Promise<DiagramStudioCardDisplay> {
        const normTarget = NormalizeUUID(card.ArtifactID);
        if (!normTarget) {
            return this.buildMaskedDisplay(ownerId);
        }
        // Detect source cycles by normalized artifact ID (§2.7.1).
        if (options.AncestorArtifactIDs) {
            for (const ancestor of options.AncestorArtifactIDs) {
                if (UUIDsEqual(ancestor, card.ArtifactID)) {
                    return this.buildMaskedDisplay(ownerId, 'Cycle detected');
                }
            }
        }
        const user = options.ContextUser ?? options.Provider.CurrentUser;
        try {
            const rv = RunView.FromMetadataProvider(options.Provider);
            const res = await rv.RunView<{ ID: string; Name: string; Type: string }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID='${EscapeSQLString(normTarget)}'`,
                    Fields: ['ID', 'Name', 'Type'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                user,
            );
            const row = res.Success ? res.Results?.[0] : undefined;
            if (!row) {
                return this.buildMaskedDisplay(ownerId);
            }
            return {
                OwnerID: ownerId,
                Title: row.Name || 'Linked Artifact',
                Subtitle: row.Type || 'Artifact',
                Status: 'ready',
                ActionLabel: 'Open Artifact',
                TargetArtifactID: row.ID,
            };
        } catch {
            return this.buildMaskedDisplay(ownerId);
        }
    }

    private buildMaskedDisplay(ownerId: string, reason?: string): DiagramStudioCardDisplay {
        return {
            OwnerID: ownerId,
            Title: RESTRICTED_CARD_PLACEHOLDER_LABEL,
            ...(reason ? { Subtitle: reason } : {}),
            Status: 'restricted',
        };
    }

    private getProviderCache(provider: IMetadataProvider): Map<string, DiagramStudioCardDisplay> {
        let map = this.cacheByProvider.get(provider);
        if (!map) {
            map = new Map<string, DiagramStudioCardDisplay>();
            this.cacheByProvider.set(provider, map);
        }
        return map;
    }

    private buildCacheKey(
        userId: string,
        permissionEpoch: string,
        sourceVersionId: string,
        ownerId: string,
        card: DiagramCard,
    ): string {
        return `${NormalizeUUID(userId) || userId}|${permissionEpoch}|${sourceVersionId}|${ownerId}|${JSON.stringify(card)}`;
    }
}
