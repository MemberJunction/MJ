/**
 * @fileoverview Authoritative provider-scoped Canon graph classification helpers (Astra R5-H5).
 *
 * Ensures that both replay verification (`CanonReplayVerifierRuntime`) and workflow graph
 * authorization (`canon-learning-auth.helpers`) verify Canon graph membership strictly against
 * the caller's `IMetadataProvider` (never falling back to stale cross-connection `GraphEngine`
 * singleton state and never treating missing/empty `MJ: Graph Types` metadata as permissive).
 *
 * @module @memberjunction/ai-agents
 */

import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { GraphEngine, IsCanonGraph, type MJGraphEntity } from '@memberjunction/core-entities';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { IsEngineBoundToProvider } from '../learning/CanonLearningPromptUtils';
import { CanonGovernanceError } from './CanonGovernanceError';

export type ProviderCanonGraphTypeResolution =
    | { readonly Ok: true; readonly CanonTypeIDs: UUIDSet }
    | { readonly Ok: false; readonly ErrorMessage: string };

/**
 * Loads active Canon `MJ: Graph Types` IDs strictly from `provider` (or from `GraphEngine.Instance`
 * ONLY when `GraphEngine.Instance` is bound to `provider` and already populated).
 *
 * Fails closed (`Ok: false`) whenever `MJ: Graph Types` metadata is absent, unreadable, or contains
 * zero Canon graph types.
 */
export async function ResolveProviderCanonGraphTypeIDs(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    contextLabel: string,
): Promise<ProviderCanonGraphTypeResolution> {
    let graphTypes: ReadonlyArray<{ ID: string; IsCanon?: boolean }> = [];
    if (IsEngineBoundToProvider(GraphEngine.Instance, provider)) {
        graphTypes = GraphEngine.Instance.GraphTypes ?? [];
    }

    if (graphTypes.length === 0) {
        if (!provider.EntityByName?.('MJ: Graph Types')) {
            return {
                Ok: false,
                ErrorMessage: `${contextLabel}: cannot verify Canon graph classification because 'MJ: Graph Types' entity metadata is unavailable on the active provider (fail closed).`,
            };
        }
        const gtRes = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; IsCanon?: boolean }>(
            {
                EntityName: 'MJ: Graph Types',
                Fields: ['ID', 'IsCanon'],
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!gtRes.Success) {
            return {
                Ok: false,
                ErrorMessage: `${contextLabel}: failed querying 'MJ: Graph Types': ${gtRes.ErrorMessage ?? 'unknown error'} (fail closed).`,
            };
        }
        graphTypes = gtRes.Results ?? [];
    }

    const canonTypeIds = new UUIDSet(graphTypes.filter((gt) => gt.IsCanon === true).map((gt) => gt.ID));
    if (canonTypeIds.Size === 0) {
        return {
            Ok: false,
            ErrorMessage: `${contextLabel}: cannot verify Canon graph classification because 'MJ: Graph Types' contains zero Canon graph types (fail closed).`,
        };
    }

    return { Ok: true, CanonTypeIDs: canonTypeIds };
}

/**
 * Asserts positively that `graph` is classified as a Canon graph under `provider`'s authoritative
 * `MJ: Graph Types` catalog, throwing `CanonGovernanceError('OUT_OF_SCOPE', ...)` otherwise.
 */
export async function AssertGraphIsAuthoritativeCanonGraph(
    graph: Pick<MJGraphEntity, 'ID' | 'Name' | 'GraphTypeID'>,
    provider: IMetadataProvider,
    contextUser: UserInfo,
    contextLabel: string,
): Promise<void> {
    const resolved = await ResolveProviderCanonGraphTypeIDs(provider, contextUser, contextLabel);
    if (resolved.Ok === false) {
        throw new CanonGovernanceError('OUT_OF_SCOPE', resolved.ErrorMessage);
    }
    if (!IsCanonGraph(graph, resolved.CanonTypeIDs)) {
        throw new CanonGovernanceError(
            'OUT_OF_SCOPE',
            `${contextLabel}: authoritative graph '${graph.Name?.trim() || graph.ID}' is not a Canon graph.`,
        );
    }
}

/**
 * Loads active Canon graphs strictly from `provider` (falling back to `GraphEngine.Instance.Graphs`
 * only when `GraphEngine.Instance` is bound to `provider`).
 */
export async function LoadProviderActiveCanonGraphs(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    canonTypeIds: UUIDSet,
): Promise<{ readonly Ok: true; readonly Graphs: ReadonlyArray<Pick<MJGraphEntity, 'ID' | 'Name' | 'Status' | 'GraphTypeID'>> } | { readonly Ok: false; readonly ErrorMessage: string }> {
    if (IsEngineBoundToProvider(GraphEngine.Instance, provider) && Array.isArray(GraphEngine.Instance.Graphs) && GraphEngine.Instance.Graphs.length > 0) {
        return {
            Ok: true,
            Graphs: GraphEngine.Instance.Graphs.filter(
                (g) => g.Status === 'Active' && IsCanonGraph(g, canonTypeIds),
            ),
        };
    }
    if (!provider.EntityByName?.('MJ: Graphs')) {
        return { Ok: true, Graphs: [] };
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphEntity, 'ID' | 'Name' | 'Status' | 'GraphTypeID'>>(
        {
            EntityName: 'MJ: Graphs',
            Fields: ['ID', 'Name', 'Status', 'GraphTypeID'],
            ExtraFilter: `Status = 'Active'`,
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!res.Success) {
        return { Ok: false, ErrorMessage: res.ErrorMessage ?? "Failed loading active 'MJ: Graphs'." };
    }
    return {
        Ok: true,
        Graphs: (res.Results ?? []).filter((g) => g.Status === 'Active' && IsCanonGraph(g, canonTypeIds)),
    };
}

/**
 * Resolves a single active graph by ID or Name strictly from `provider` when `GraphEngine.Instance`
 * is bound to a different connection.
 */
export async function FindProviderActiveGraphByNameOrID(
    graphNameOrId: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<Pick<MJGraphEntity, 'ID' | 'Name' | 'Status' | 'GraphTypeID'> | null> {
    const trimmed = graphNameOrId.trim();
    if (!trimmed) {
        return null;
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphEntity, 'ID' | 'Name' | 'Status' | 'GraphTypeID'>>(
        {
            EntityName: 'MJ: Graphs',
            Fields: ['ID', 'Name', 'Status', 'GraphTypeID'],
            ExtraFilter: `Status = 'Active'`,
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!res.Success) {
        return null;
    }
    const lower = trimmed.toLowerCase();
    return (
        (res.Results ?? []).find(
            (g) =>
                g.Status === 'Active' &&
                (UUIDsEqual(g.ID, trimmed) || (g.Name ?? '').trim().toLowerCase() === lower),
        ) ?? null
    );
}
