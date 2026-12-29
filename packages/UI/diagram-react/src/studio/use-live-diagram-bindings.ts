/**
 * L2R React 19 hook managing live data binding resolution for EVERY dynamic group
 * AND EVERY standalone live entity card in a DiagramDocument, projecting a transient
 * render document via shared L0 `BuildProjectedLiveDiagramDocument` (H11).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    BuildBindingKey,
    BuildLiveScopeKey,
    BuildProjectedLiveDiagramDocument,
    type DiagramDocument,
    type LiveDiagramBinding,
    type LiveFrame,
    type LiveProjectionScopeInput,
    type LiveReconciliation,
    type ProjectedLiveNodeIdentity,
    type ProjectedMember,
} from '@memberjunction/diagram-core';

/** Status payload returned by an injected viewer-scoped live binding resolver. */
export interface LiveBindingResolutionPayload {
    Status: 'ok' | 'restricted' | 'error';
    Members: readonly ProjectedMember[];
    FlsGuardActive: boolean;
    ResolvedAt: string;
    ErrorMessage?: string;
}

/** Injected host resolver executing viewer-scoped live data queries (never touches server internals directly). */
export type LiveDiagramBindingResolver = { ResolveBinding: (binding: LiveDiagramBinding) => Promise<LiveBindingResolutionPayload> } | ((binding: LiveDiagramBinding) => Promise<LiveBindingResolutionPayload>);

/** Options for {@link useLiveDiagramBindings}. */
export interface UseLiveDiagramBindingsOptions {
    Document: DiagramDocument;
    Resolver: LiveDiagramBindingResolver | null;
    Paused?: boolean;
}

/** Return value of {@link useLiveDiagramBindings}. */
export interface UseLiveDiagramBindingsResult {
    RenderDocument: DiagramDocument;
    ProjectedNodeIdentityByRenderNodeId: ReadonlyMap<string, ProjectedLiveNodeIdentity>;
    ReconciliationsByScopeKey: ReadonlyMap<string, LiveReconciliation>;
    ParkedDecorationIDs: readonly string[];
    LiveRecordCount: number;
    Loading: boolean;
    FlsGuardActive: boolean;
    Status: 'idle' | 'ok' | 'restricted' | 'error';
    ErrorMessage: string | null;
    LastSyncedAt: string | null;
    RefreshNow: () => void;
}

interface ResolvedBindingBatch {
    GroupMembersByScopeKey: Map<string, { PageID: string; OwnerID: string; Members: readonly ProjectedMember[] }>;
    SingleMembersByNodeId: Map<string, ProjectedMember>;
    FlsGuardActive: boolean;
    Status: 'idle' | 'ok' | 'restricted' | 'error';
    ErrorMessage: string | null;
    ResolvedAt: string | null;
}

/** Resolves EVERY live group & standalone live record in `Document` and builds a transient RenderDocument. */
export function UseLiveDiagramBindings(options: UseLiveDiagramBindingsOptions): UseLiveDiagramBindingsResult {
    const [loading, setLoading] = useState(false);
    const [batch, setBatch] = useState<ResolvedBindingBatch>({
        GroupMembersByScopeKey: new Map(),
        SingleMembersByNodeId: new Map(),
        FlsGuardActive: false,
        Status: 'idle',
        ErrorMessage: null,
        ResolvedAt: null,
    });
    const prevFramesRef = useRef<Map<string, LiveFrame>>(new Map());
    const requestSeqRef = useRef(0);
    const prevDocIdRef = useRef<string>(options.Document.ID);

    const defaultPageId = options.Document.Pages?.[0]?.ID ?? 'page_default';

    const bindings = useMemo(() => {
        const list: Array<{
            Kind: 'group' | 'node';
            PageID: string;
            OwnerID: string;
            Binding: LiveDiagramBinding;
        }> = [];
        for (const g of options.Document.Groups) {
            if (g.Binding) {
                list.push({
                    Kind: 'group',
                    PageID: g.PageID ?? defaultPageId,
                    OwnerID: g.ID,
                    Binding: g.Binding,
                });
            }
        }
        for (const n of options.Document.Nodes) {
            if (n.Card?.Kind === 'LiveEntityRecord') {
                list.push({
                    Kind: 'node',
                    PageID: n.PageID ?? defaultPageId,
                    OwnerID: n.ID,
                    Binding: n.Card,
                });
            }
        }
        return list;
    }, [defaultPageId, options.Document.Groups, options.Document.Nodes]);

    const runResolve = useCallback(async () => {
        if (!options.Resolver || bindings.length === 0 || options.Paused) {
            return;
        }
        const seq = ++requestSeqRef.current;
        setLoading(true);
        try {
            const results = await Promise.all(
                bindings.map(async (entry) => ({
                    entry,
                    payload: typeof options.Resolver === "function" ? await options.Resolver(entry.Binding) : await options.Resolver!.ResolveBinding(entry.Binding),
                })),
            );
            if (seq !== requestSeqRef.current) return;

            const groupMap = new Map<string, { PageID: string; OwnerID: string; Members: readonly ProjectedMember[] }>();
            const singleMap = new Map<string, ProjectedMember>();
            let anyFls = false;
            let status: 'idle' | 'ok' | 'restricted' | 'error' = 'ok';
            let errorMsg: string | null = null;
            let latestResolvedAt: string | null = null;

            for (const { entry, payload } of results) {
                if (payload.FlsGuardActive) anyFls = true;
                if (payload.ResolvedAt) latestResolvedAt = payload.ResolvedAt;
                if (payload.Status === 'error') {
                    status = 'error';
                    errorMsg = payload.ErrorMessage ?? 'Live data resolution failed.';
                } else if (payload.Status === 'restricted' && status !== 'error') {
                    status = 'restricted';
                }
                if (entry.Kind === 'group') {
                    groupMap.set(BuildLiveScopeKey(entry.PageID, entry.OwnerID), {
                        PageID: entry.PageID,
                        OwnerID: entry.OwnerID,
                        Members: payload.Members,
                    });
                } else if (payload.Members[0]) {
                    singleMap.set(entry.OwnerID, payload.Members[0]);
                }
            }

            setBatch({
                GroupMembersByScopeKey: groupMap,
                SingleMembersByNodeId: singleMap,
                FlsGuardActive: anyFls,
                Status: status,
                ErrorMessage: errorMsg,
                ResolvedAt: latestResolvedAt,
            });
        } catch (err) {
            if (seq !== requestSeqRef.current) return;
            setBatch((prev) => ({
                ...prev,
                Status: 'error',
                ErrorMessage: err instanceof Error ? err.message : 'Live data refresh failed.',
            }));
        } finally {
            if (seq === requestSeqRef.current) {
                setLoading(false);
            }
        }
    }, [bindings, options.Paused, options.Resolver]);

    // H17: Clear stale resolved frames immediately whenever the active Document ID changes
    useEffect(() => {
        if (prevDocIdRef.current !== options.Document.ID) {
            prevDocIdRef.current = options.Document.ID;
            requestSeqRef.current++;
            prevFramesRef.current.clear();
            setBatch({
                GroupMembersByScopeKey: new Map(),
                SingleMembersByNodeId: new Map(),
                FlsGuardActive: false,
                Status: 'idle',
                ErrorMessage: null,
                ResolvedAt: null,
            });
        }
    }, [options.Document.ID]);

    useEffect(() => {
        if (!options.Resolver || bindings.length === 0 || options.Paused) return;
        void runResolve();
    }, [bindings, options.Document.ID, options.Paused, options.Resolver, runResolve]);

    // H18: Restore automatic interval refresh scheduling when any binding configures RefreshMode.Kind === 'interval'
    const minIntervalMs = useMemo(() => {
        let minSec: number | null = null;
        for (const entry of bindings) {
            if (entry.Binding.RefreshMode.Kind === 'interval') {
                const sec = entry.Binding.RefreshMode.Seconds;
                if (Number.isFinite(sec) && sec > 0) {
                    minSec = minSec === null ? sec : Math.min(minSec, sec);
                }
            }
        }
        return minSec !== null ? Math.max(1000, Math.round(minSec * 1000)) : null;
    }, [bindings]);

    useEffect(() => {
        if (!minIntervalMs || !options.Resolver || bindings.length === 0 || options.Paused) return;
        const timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            void runResolve();
        }, minIntervalMs);
        return () => clearInterval(timer);
    }, [bindings.length, minIntervalMs, options.Paused, options.Resolver, runResolve]);

    const projection = useMemo(() => {
        const groupScopes: LiveProjectionScopeInput[] = [];
        for (const [scopeKey, entry] of batch.GroupMembersByScopeKey.entries()) {
            groupScopes.push({
                PageID: entry.PageID,
                OwnerID: entry.OwnerID,
                Members: entry.Members,
                PreviousFrame: prevFramesRef.current.get(scopeKey),
            });
        }
        const verifiedSingleMembers = new Map<string, ProjectedMember>();
        for (const node of options.Document.Nodes) {
            if (node.Card?.Kind !== 'LiveEntityRecord') continue;
            const candidate = batch.SingleMembersByNodeId.get(node.ID);
            if (!candidate) continue;
            const expectedKey = BuildBindingKey(node.Card.EntityName, node.Card.RecordID);
            if (candidate.Key === expectedKey) {
                verifiedSingleMembers.set(node.ID, candidate);
            }
        }
        const proj = BuildProjectedLiveDiagramDocument(options.Document, {
            GroupScopes: groupScopes,
            SingleRecordMembersByNodeId: verifiedSingleMembers,
        });
        for (const [scopeKey, rec] of proj.ReconciliationsByScopeKey.entries()) {
            prevFramesRef.current.set(scopeKey, rec.Frame);
        }
        return proj;
    }, [batch.GroupMembersByScopeKey, batch.SingleMembersByNodeId, options.Document]);

    return {
        RenderDocument: projection.RenderDocument,
        ProjectedNodeIdentityByRenderNodeId: projection.ProjectedNodeIdentityByRenderNodeId,
        ReconciliationsByScopeKey: projection.ReconciliationsByScopeKey,
        ParkedDecorationIDs: projection.ParkedDecorationIDs,
        LiveRecordCount: projection.LiveRecordCount,
        Loading: loading,
        FlsGuardActive: batch.FlsGuardActive,
        Status: batch.Status,
        ErrorMessage: batch.ErrorMessage,
        LastSyncedAt: batch.ResolvedAt,
        RefreshNow: () => {
            void runResolve();
        },
    };
}

/** @deprecated React hook alias for {@link UseLiveDiagramBindings}. */
export const useLiveDiagramBindings = UseLiveDiagramBindings;
