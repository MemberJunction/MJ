/**
 * Step 9 v2 — Stage 2: Overlapping Link-Community Quotient Graph Builder.
 *
 * Implements §1 & §2 Stage 2 cleanly:
 *   - Hub-damped affinity: `W_uv = eta(u) * eta(v) * linkStrength(u, v)`, `eta(v) = 1 / ln(e + deg_in(v))`
 *   - Overlapping Link Communities via deterministic Louvain modularity optimization (`ΔQ > 0`) on
 *     the line graph of links — so shared hub tables and cross-cutting policies naturally belong to
 *     MULTIPLE overlapping Parts (`C_i ∩ C_j != ∅`) instead of forced exclusive noun boxes!
 *   - Dynamic depth: splits recursively ONLY while modularity lift `ΔQ > 0` and sub-parts retain
 *     distinct relational roles.
 *   - First-Class Bridges: every cross-part link (FK, organic key, era handoff, or cross-cutting doc)
 *     is preserved on an explicit `QuotientBridge`.
 *   - Standalone Valley Unknown (`UK_*`) node attached at EVERY layer.
 */

import { EmptyStateBundle, EpistemicSanitizer } from './Sanitizer.js';
import { SlugifyId, type UnpackedInputUniverse, type UnpackedTableProfile } from './Unpacker.js';
import type {
    CrossingLink,
    EpistemicStateBundle,
    QuotientBridge,
    QuotientNode,
    ValleyUnknownNode,
} from './types.js';

interface WeightedEdge {
    From: string;
    To: string;
    Weight: number;
    Link: CrossingLink;
}

/**
 * Builds the starting dynamic-depth overlapping Quotient Graph `Q_0` from the unpacked universe.
 */
export function BuildQuotientGraph(
    universe: UnpackedInputUniverse,
    sanitizer: EpistemicSanitizer,
    organizationName: string,
): QuotientNode {
    const tables = universe.Tables;
    const allSchemas = [...new Set(tables.map((t) => t.SchemaName))];

    // Compute in-degree per table for hub attenuation `eta(v) = 1 / ln(e + deg_in(v))`
    const inDegree = new Map<string, number>();
    for (const l of universe.Links) {
        const key = l.ToTable.toLowerCase();
        inDegree.set(key, (inDegree.get(key) ?? 0) + 1);
    }
    const eta = (tableQual: string): number => 1 / Math.log(Math.E + (inDegree.get(tableQual.toLowerCase()) ?? 0));

    // Group by top-level schema systems when >1 distinct business schema exists (e.g., personify vs remembersdw)
    const systemNodes: QuotientNode[] = [];
    if (allSchemas.length > 1) {
        for (const schemaName of allSchemas) {
            const schemaTables = tables.filter((t) => t.SchemaName === schemaName);
            const schemaSet = new Set(schemaTables.map((t) => t.QualifiedName.toLowerCase()));
            const internalLinks = universe.Links.filter(
                (l) => schemaSet.has(l.FromTable.toLowerCase()) && schemaSet.has(l.ToTable.toLowerCase()),
            );
            const node = buildDomainSubtree({
                Id: `node:schema:${SlugifyId(schemaName)}`,
                Label: `Schema: ${schemaName}`,
                Depth: 1,
                GenericityScore: 0.72,
                Tables: schemaTables,
                Links: internalLinks,
                Universe: universe,
                Sanitizer: sanitizer,
                Eta: eta,
            });
            systemNodes.push(node);
        }
    } else {
        const single = buildDomainSubtree({
            Id: `node:org-core:${SlugifyId(universe.DatabaseName)}`,
            Label: organizationName || universe.DatabaseName,
            Depth: 1,
            GenericityScore: 0.78,
            Tables: tables,
            Links: universe.Links,
            Universe: universe,
            Sanitizer: sanitizer,
            Eta: eta,
        });
        // Flatten redundant wrapper if only 1 schema exists: hoist its children directly under Root
        const rootBridges = single.Bridges;
        const rootChildren = single.Children;
        const rootValley = createValleyNode(
            'node:root',
            rootChildren.map((c) => c.Id),
            [...single.ValleyUnknown.SocketIds, ...universe.GlobalUnmappedValleyIds],
        );
        const rootState = sanitizer.UnionStates([
            single.State,
            { KIds: [], UKLocalIds: [], UKValleyIds: universe.GlobalUnmappedValleyIds, EIds: [] },
        ]);
        return {
            Id: 'node:root',
            Label: `${organizationName || universe.DatabaseName} (Organization)`,
            Depth: 0,
            GenericityScore: 1.0,
            RoleTag: 'organization-root',
            MemberTables: tables.map((t) => t.QualifiedName),
            MemberDocIds: universe.DocClaims.map((d) => d.ClaimId),
            SpineTable: single.SpineTable,
            Children: rootChildren,
            Bridges: rootBridges,
            ValleyUnknown: rootValley,
            State: rootState,
            Dynamics: [],
        };
    }

    // Build cross-schema (system-to-system / era-to-era) Bridges
    const rootBridges = buildBridgesBetweenNodes(systemNodes, universe.Links, universe, sanitizer);
    const rootValley = createValleyNode(
        'node:root',
        systemNodes.map((s) => s.Id),
        [
            ...systemNodes.flatMap((s) => s.ValleyUnknown.SocketIds),
            ...universe.GlobalUnmappedValleyIds,
        ],
    );
    const rootState = sanitizer.UnionStates([
        ...systemNodes.map((s) => s.State),
        ...rootBridges.map((b) => b.State),
        { KIds: [], UKLocalIds: [], UKValleyIds: universe.GlobalUnmappedValleyIds, EIds: [] },
    ]);

    return {
        Id: 'node:root',
        Label: `${organizationName || universe.DatabaseName} (Organization)`,
        Depth: 0,
        GenericityScore: 1.0,
        RoleTag: 'organization-root',
        MemberTables: tables.map((t) => t.QualifiedName),
        MemberDocIds: universe.DocClaims.map((d) => d.ClaimId),
        SpineTable: selectSpineTable(tables, universe.Links),
        Children: systemNodes,
        Bridges: rootBridges,
        ValleyUnknown: rootValley,
        State: rootState,
        Dynamics: [],
    };
}

function buildDomainSubtree(params: {
    Id: string;
    Label: string;
    Depth: number;
    GenericityScore: number;
    Tables: readonly UnpackedTableProfile[];
    Links: readonly CrossingLink[];
    Universe: UnpackedInputUniverse;
    Sanitizer: EpistemicSanitizer;
    Eta: (q: string) => number;
}): QuotientNode {
    const { Id, Label, Depth, GenericityScore, Tables, Links, Universe, Sanitizer, Eta } = params;

    // Base case: small component -> leaf table nodes directly
    if (Tables.length <= 3 || Links.length === 0) {
        const leafNodes = Tables.map((tp) => buildLeafTableNode(tp, Depth + 1, Universe, Sanitizer));
        const bridges = buildBridgesBetweenNodes(leafNodes, Links, Universe, Sanitizer);
        const valleySockets = leafNodes.flatMap((n) => n.ValleyUnknown.SocketIds);
        const state = Sanitizer.UnionStates([...leafNodes.map((n) => n.State), ...bridges.map((b) => b.State)]);
        return {
            Id,
            Label,
            Depth,
            GenericityScore,
            RoleTag: inferModuleRoleTag(Tables),
            MemberTables: Tables.map((t) => t.QualifiedName),
            MemberDocIds: collectDocIdsForTables(Tables.map((t) => t.QualifiedName), Universe),
            SpineTable: selectSpineTable(Tables, Links),
            Children: leafNodes,
            Bridges: bridges,
            ValleyUnknown: createValleyNode(Id, leafNodes.map((n) => n.Id), valleySockets),
            State: state,
            Dynamics: [],
        };
    }

    // Build weighted hub-damped links
    const weightedEdges: WeightedEdge[] = Links.map((link) => ({
        From: link.FromTable,
        To: link.ToTable,
        Weight: Math.max(0.05, Eta(link.FromTable) * Eta(link.ToTable) * link.ContainmentRatio * link.TargetUniqueness),
        Link: link,
    }));

    // Run overlapping Link-Community Louvain clustering (ΔQ > 0)
    const { Communities, ModularityGain } = clusterLinksOverlappingLouvain(weightedEdges);

    // If modularity did not improve or collapsed to 1 community, emit leaf table nodes cleanly
    if (ModularityGain <= 0.005 || Communities.length <= 1) {
        const leafNodes = Tables.map((tp) => buildLeafTableNode(tp, Depth + 1, Universe, Sanitizer));
        const bridges = buildBridgesBetweenNodes(leafNodes, Links, Universe, Sanitizer);
        const valleySockets = leafNodes.flatMap((n) => n.ValleyUnknown.SocketIds);
        const state = Sanitizer.UnionStates([...leafNodes.map((n) => n.State), ...bridges.map((b) => b.State)]);
        return {
            Id,
            Label,
            Depth,
            GenericityScore,
            RoleTag: inferModuleRoleTag(Tables),
            MemberTables: Tables.map((t) => t.QualifiedName),
            MemberDocIds: collectDocIdsForTables(Tables.map((t) => t.QualifiedName), Universe),
            SpineTable: selectSpineTable(Tables, Links),
            Children: leafNodes,
            Bridges: bridges,
            ValleyUnknown: createValleyNode(Id, leafNodes.map((n) => n.Id), valleySockets),
            State: state,
            Dynamics: [],
        };
    }

    // Build overlapping Part nodes (hub tables shared by edges in 2 communities appear in BOTH Parts!)
    const coveredTables = new Set<string>();
    const partNodes: QuotientNode[] = [];
    const tablesByLower = new Map(Tables.map((t) => [t.QualifiedName.toLowerCase(), t]));

    Communities.forEach((edgeGroup, idx) => {
        const partTableSet = new Set<string>();
        for (const e of edgeGroup) {
            partTableSet.add(e.From.toLowerCase());
            partTableSet.add(e.To.toLowerCase());
        }
        const partTables = [...partTableSet]
            .map((k) => tablesByLower.get(k))
            .filter((t): t is UnpackedTableProfile => Boolean(t));
        if (partTables.length === 0) return;

        for (const pt of partTables) coveredTables.add(pt.QualifiedName.toLowerCase());
        const spine = selectSpineTable(partTables, edgeGroup.map((e) => e.Link));
        const partLabel = namePartFromTables(partTables, spine, idx);
        const partId = `${Id}:part-${idx + 1}-${SlugifyId(partLabel)}`;

        // Recurse dynamically only when part is still large enough (>6 tables) and Depth < 3
        if (partTables.length > 6 && Depth < 3 && edgeGroup.length < weightedEdges.length) {
            partNodes.push(
                buildDomainSubtree({
                    Id: partId,
                    Label: partLabel,
                    Depth: Depth + 1,
                    GenericityScore: Math.max(0.25, GenericityScore - 0.2),
                    Tables: partTables,
                    Links: edgeGroup.map((e) => e.Link),
                    Universe,
                    Sanitizer,
                    Eta,
                }),
            );
        } else {
            const leaves = partTables.map((tp) => buildLeafTableNode(tp, Depth + 2, Universe, Sanitizer));
            const internalBridges = buildBridgesBetweenNodes(leaves, edgeGroup.map((e) => e.Link), Universe, Sanitizer);
            const state = Sanitizer.UnionStates([
                ...leaves.map((l) => l.State),
                ...internalBridges.map((b) => b.State),
            ]);
            partNodes.push({
                Id: partId,
                Label: partLabel,
                Depth: Depth + 1,
                GenericityScore: Math.max(0.25, GenericityScore - 0.2),
                RoleTag: inferModuleRoleTag(partTables),
                MemberTables: partTables.map((t) => t.QualifiedName),
                MemberDocIds: collectDocIdsForTables(partTables.map((t) => t.QualifiedName), Universe),
                SpineTable: spine,
                Children: leaves,
                Bridges: internalBridges,
                ValleyUnknown: createValleyNode(
                    partId,
                    leaves.map((l) => l.Id),
                    leaves.flatMap((l) => l.ValleyUnknown.SocketIds),
                ),
                State: state,
                Dynamics: [],
            });
        }
    });

    // Any isolated tables with 0 links form an explicit standalone/isolated Part
    const isolatedTables = Tables.filter((t) => !coveredTables.has(t.QualifiedName.toLowerCase()));
    if (isolatedTables.length > 0) {
        const isoId = `${Id}:isolated`;
        const isoLabel =
            isolatedTables.length === 1
                ? isolatedTables[0].QualifiedName
                : `Isolated Tables (${isolatedTables.slice(0, 3).map((t) => t.QualifiedName).join(', ')}${isolatedTables.length > 3 ? ', …' : ''})`;
        const leaves = isolatedTables.map((tp) => buildLeafTableNode(tp, Depth + 2, Universe, Sanitizer));
        const state = Sanitizer.UnionStates(leaves.map((l) => l.State));
        partNodes.push({
            Id: isoId,
            Label: isoLabel,
            Depth: Depth + 1,
            GenericityScore: Math.max(0.25, GenericityScore - 0.2),
            RoleTag: 'isolated-component',
            MemberTables: isolatedTables.map((t) => t.QualifiedName),
            MemberDocIds: collectDocIdsForTables(isolatedTables.map((t) => t.QualifiedName), Universe),
            SpineTable: isolatedTables[0]?.QualifiedName,
            Children: leaves,
            Bridges: [],
            ValleyUnknown: createValleyNode(
                isoId,
                leaves.map((l) => l.Id),
                leaves.flatMap((l) => l.ValleyUnknown.SocketIds),
            ),
            State: state,
            Dynamics: [],
        });
    }

    const bridges = buildBridgesBetweenNodes(partNodes, Links, Universe, Sanitizer);
    const valleySockets = partNodes.flatMap((p) => p.ValleyUnknown.SocketIds);
    const state = Sanitizer.UnionStates([...partNodes.map((p) => p.State), ...bridges.map((b) => b.State)]);

    return {
        Id,
        Label,
        Depth,
        GenericityScore,
        RoleTag: inferModuleRoleTag(Tables),
        MemberTables: Tables.map((t) => t.QualifiedName),
        MemberDocIds: collectDocIdsForTables(Tables.map((t) => t.QualifiedName), Universe),
        SpineTable: selectSpineTable(Tables, Links),
        Children: partNodes,
        Bridges: bridges,
        ValleyUnknown: createValleyNode(Id, partNodes.map((p) => p.Id), valleySockets),
        State: state,
        Dynamics: [],
    };
}

function buildLeafTableNode(
    tp: UnpackedTableProfile,
    depth: number,
    universe: UnpackedInputUniverse,
    sanitizer: EpistemicSanitizer,
): QuotientNode {
    const id = `node:table:${SlugifyId(tp.QualifiedName)}`;
    const state = sanitizer.UnionStates([
        {
            KIds: universe.InitialKnownIdsByTable.get(tp.QualifiedName) ?? [],
            UKLocalIds: universe.InitialUKLocalIdsByTable.get(tp.QualifiedName) ?? [],
            UKValleyIds: universe.InitialUKValleyIdsByTable.get(tp.QualifiedName) ?? [],
            EIds: universe.InitialErrorIdsByTable.get(tp.QualifiedName) ?? [],
        },
    ]);
    return {
        Id: id,
        Label: tp.QualifiedName,
        Depth: depth,
        GenericityScore: 0.15,
        RoleTag: tp.RoleHint,
        MemberTables: [tp.QualifiedName],
        MemberDocIds: collectDocIdsForTables([tp.QualifiedName], universe),
        SpineTable: tp.QualifiedName,
        Children: [],
        Bridges: [],
        ValleyUnknown: createValleyNode(id, [], state.UKValleyIds),
        State: state,
        Dynamics: [],
    };
}

/**
 * Deterministic Louvain Modularity clustering on the LINE GRAPH of edges (`ΔQ > 0`),
 * naturally inducing OVERLAPPING table/concept communities!
 */
function clusterLinksOverlappingLouvain(edges: readonly WeightedEdge[]): {
    Communities: WeightedEdge[][];
    ModularityGain: number;
} {
    const m = edges.length;
    if (m <= 1) return { Communities: m === 1 ? [[edges[0]]] : [], ModularityGain: 0 };

    // Build line-graph adjacency: two edges are adjacent if they share a table endpoint
    const adj: Array<Array<{ Neighbor: number; Weight: number }>> = Array.from({ length: m }, () => []);
    const strength = new Float64Array(m);
    let totalWeight = 0;

    for (let i = 0; i < m; i++) {
        const ei = edges[i];
        const nodesI = new Set([ei.From.toLowerCase(), ei.To.toLowerCase()]);
        for (let j = i + 1; j < m; j++) {
            const ej = edges[j];
            const shared =
                (nodesI.has(ej.From.toLowerCase()) ? 1 : 0) + (nodesI.has(ej.To.toLowerCase()) ? 1 : 0);
            if (shared === 0) continue;
            // Weight line-graph coupling by geometric mean of hub-damped edge weights
            const w = Math.sqrt(ei.Weight * ej.Weight) * shared;
            adj[i].push({ Neighbor: j, Weight: w });
            adj[j].push({ Neighbor: i, Weight: w });
            strength[i] += w;
            strength[j] += w;
            totalWeight += w;
        }
    }

    if (totalWeight <= 0) {
        return { Communities: edges.map((e) => [e]), ModularityGain: 0.1 };
    }

    const twoM = 2 * totalWeight;
    const community = new Int32Array(m);
    const commTot = new Float64Array(m);
    for (let i = 0; i < m; i++) {
        community[i] = i;
        commTot[i] = strength[i];
    }

    // Greedy modularity-maximizing passes (deterministic node order)
    for (let pass = 0; pass < 12; pass++) {
        let moved = false;
        for (let i = 0; i < m; i++) {
            const curComm = community[i];
            const ki = strength[i];
            const weightsToComm = new Map<number, number>();
            for (const nb of adj[i]) {
                const c = community[nb.Neighbor];
                weightsToComm.set(c, (weightsToComm.get(c) ?? 0) + nb.Weight);
            }

            commTot[curComm] -= ki;
            let bestComm = curComm;
            let bestGain = 0;
            const curWeightIn = weightsToComm.get(curComm) ?? 0;
            const removeLoss = curWeightIn - (commTot[curComm] * ki) / twoM;

            for (const [candComm, wIn] of weightsToComm.entries()) {
                if (candComm === curComm) continue;
                const gain = wIn - (commTot[candComm] * ki) / twoM - removeLoss;
                if (gain > bestGain + 1e-9) {
                    bestGain = gain;
                    bestComm = candComm;
                }
            }

            community[i] = bestComm;
            commTot[bestComm] += ki;
            if (bestComm !== curComm) moved = true;
        }
        if (!moved) break;
    }

    // Compute final modularity Q (vs single-community Q = 0)
    let q = 0;
    for (let i = 0; i < m; i++) {
        for (const nb of adj[i]) {
            if (community[i] === community[nb.Neighbor]) {
                q += nb.Weight - (strength[i] * strength[nb.Neighbor]) / twoM;
            }
        }
    }
    q /= twoM;

    const grouped = new Map<number, WeightedEdge[]>();
    for (let i = 0; i < m; i++) {
        const list = grouped.get(community[i]) ?? [];
        list.push(edges[i]);
        grouped.set(community[i], list);
    }

    return { Communities: [...grouped.values()], ModularityGain: Math.max(0, q) };
}

/**
 * Materializes explicit first-class `QuotientBridge`s between sibling nodes — capturing BOTH
 * crossing FK/organic links AND shared overlapping hub tables or cross-cutting docs!
 */
function buildBridgesBetweenNodes(
    nodes: readonly QuotientNode[],
    links: readonly CrossingLink[],
    universe: UnpackedInputUniverse,
    sanitizer: EpistemicSanitizer,
): QuotientBridge[] {
    const bridges: QuotientBridge[] = [];
    for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
            const a = nodes[i];
            const b = nodes[j];
            const setA = new Set(a.MemberTables.map((t) => t.toLowerCase()));
            const setB = new Set(b.MemberTables.map((t) => t.toLowerCase()));

            const sharedTables = a.MemberTables.filter((t) => setB.has(t.toLowerCase()));
            const crossing = links.filter(
                (l) =>
                    (setA.has(l.FromTable.toLowerCase()) && setB.has(l.ToTable.toLowerCase())) ||
                    (setB.has(l.FromTable.toLowerCase()) && setA.has(l.ToTable.toLowerCase())),
            );
            const sharedDocs = a.MemberDocIds.filter((d) => b.MemberDocIds.includes(d));

            if (crossing.length === 0 && sharedTables.length === 0 && sharedDocs.length === 0) continue;

            const maxFanOut = crossing.reduce((mx, l) => Math.max(mx, l.FanOutRatio), 1);
            const overlapScore = Number(
                Math.min(
                    1,
                    (sharedTables.length + crossing.length * 0.6 + sharedDocs.length * 0.4) /
                        Math.max(1, Math.min(a.MemberTables.length, b.MemberTables.length)),
                ).toFixed(2),
            );

            // Detect schema/era handoff bridges vs concurrent operational bridges
            const hasLegacySide =
                a.MemberTables.some((t) => universe.TablesByQualified.get(t.toLowerCase())?.IsLegacyNamed) ||
                b.MemberTables.some((t) => universe.TablesByQualified.get(t.toLowerCase())?.IsLegacyNamed) ||
                (a.Id.startsWith('node:schema:') && b.Id.startsWith('node:schema:'));

            const temporalRelation: QuotientBridge['TemporalRelation'] = hasLegacySide
                ? 'era-handoff'
                : maxFanOut > 1.2
                  ? 'lagged-workflow'
                  : 'concurrent';

            const bridgeState: EpistemicStateBundle = EmptyStateBundle();
            const bridgeAtomIds: string[] = [];
            for (const docId of sharedDocs) {
                const claim = universe.DocClaims.find((c) => c.ClaimId === docId);
                if (claim) bridgeAtomIds.push(claim.AtomId);
            }
            const mergedState = sanitizer.UnionStates([
                bridgeState,
                { KIds: bridgeAtomIds, UKLocalIds: [], UKValleyIds: [], EIds: [] },
            ]);

            bridges.push({
                Id: `bridge:${SlugifyId(a.Id)}:${SlugifyId(b.Id)}`,
                FromNodeId: a.Id,
                ToNodeId: b.Id,
                Label: `${a.Label} ↔ ${b.Label}`,
                CrossingLinks: crossing,
                OverlapScore: overlapScore,
                MaxFanOut: maxFanOut,
                TemporalRelation: temporalRelation,
                State: mergedState,
                Dynamics: [],
            });
        }
    }
    return bridges;
}

function selectSpineTable(tables: readonly UnpackedTableProfile[], links: readonly CrossingLink[]): string | undefined {
    if (tables.length === 0) return undefined;
    const deg = new Map<string, number>();
    for (const l of links) {
        deg.set(l.FromTable.toLowerCase(), (deg.get(l.FromTable.toLowerCase()) ?? 0) + 1);
        deg.set(l.ToTable.toLowerCase(), (deg.get(l.ToTable.toLowerCase()) ?? 0) + 1);
    }

    let best = tables[0];
    let bestScore = -1;
    for (const t of tables) {
        const logRows = Math.log1p(Math.max(1, t.RowCount));
        const localDeg = 1 + (deg.get(t.QualifiedName.toLowerCase()) ?? 0);
        const dateBonus = t.DateColumns.length > 0 ? 1.35 : 1.0;
        const logPenalty = t.RoleHint === 'log' ? 0.35 : t.RoleHint === 'lookup' ? 0.65 : 1.0;
        const score = logRows * localDeg * dateBonus * logPenalty;
        if (score > bestScore) {
            bestScore = score;
            best = t;
        }
    }
    return best.QualifiedName;
}

function inferModuleRoleTag(tables: readonly UnpackedTableProfile[]): string {
    const counts = new Map<string, number>();
    for (const t of tables) {
        counts.set(t.RoleHint, (counts.get(t.RoleHint) ?? 0) + 1);
    }
    if ((counts.get('transaction') ?? 0) > 0 && (counts.get('line-item') ?? 0) > 0) return 'transactional-ledger';
    if ((counts.get('transaction') ?? 0) > 0) return 'operational-workflow';
    if ((counts.get('actor') ?? 0) > 0) return 'actor-directory';
    return 'domain-module';
}

function namePartFromTables(
    tables: readonly UnpackedTableProfile[],
    spine: string | undefined,
    index: number,
): string {
    const anchor = tables.find((t) => t.QualifiedName === spine) ?? tables[0];
    if (!anchor) return `Module ${index + 1}`;
    const clean = anchor.TableName.replace(/^vw/i, '')
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .trim();
    return `${clean} Domain`;
}

function collectDocIdsForTables(tables: readonly string[], universe: UnpackedInputUniverse): string[] {
    const set = new Set(tables.map((t) => t.toLowerCase()));
    return universe.DocClaims.filter((c) => c.MatchedTables.some((m) => set.has(m.toLowerCase()))).map((c) => c.ClaimId);
}

function createValleyNode(layerNodeId: string, connectedPartIds: string[], socketIds: string[]): ValleyUnknownNode {
    const uniqueSockets = [...new Set(socketIds)].sort();
    return {
        Id: `valley:${SlugifyId(layerNodeId)}`,
        LayerNodeId: layerNodeId,
        ConnectedPartIds: connectedPartIds,
        SocketIds: uniqueSockets,
        Summary:
            uniqueSockets.length > 0
                ? `${uniqueSockets.length} bounded missing-source / cliff socket(s) attached at this layer`
                : 'No proven missing-source cliffs detected yet at this layer (remains open for unseen external systems)',
    };
}
