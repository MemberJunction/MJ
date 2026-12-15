/**
 * Step 9 v2 (Converged) — Stage 1: InfoMap Quotient Graph Builder (`Q0-F`).
 *
 * Pure, deterministic, zero-domain-hardcoding topology decomposition over arbitrary
 * heterogeneous inputs (database tables + unstructured documents/claims):
 *
 *   1. Declared Foreign Keys (`declared-fk`, w = 1.0)
 *   2. Shannon Self-Information IDF key-stem affinities (`I(f) = log2(N / df(f))`, geometric-mean cosine)
 *   3. Modality-Centered Semantic Embeddings (mean-centers each modality separately before cosine
 *      so tables and documents align in a single isotropic space)
 *   4. Rescue-Only Empirical Key & Cross-Modal Doc Anchoring (strictly rescues degree-0 orphans
 *      without hairballing already-connected components)
 *   5. Map Equation Optimizer (`min L(M)` — Rosvall & Bergstrom) + 1 Macro Rollup pass
 *   6. Adaptive Dynamic Recursive Depth (`|P| > 25 && ΔL_internal >= 12%`)
 *   7. Unit Genericity Score (`Generic ↔ Specific` abstraction chain) + `Q_0 -> Q_1` Reshape
 */

export type QuotientUnitModality = 'table' | 'doc-section' | 'note' | 'query';

export interface QuotientUnitInput {
    Id: string;
    Title: string;
    Modality: QuotientUnitModality;
    Source: string;
    RowCount?: number;
    /** Key-like column stems or identifiers used for Shannon IDF affinity. */
    KeyStems: string[];
    /** Optional explicit foreign keys declared in schema metadata. */
    DeclaredFkTargets?: string[];
    /** Optional explicit mentions of other unit titles/tables (for docs/queries). */
    ExplicitRefTargets?: string[];
    /** Optional semantic embedding vector (e.g., text-embedding-3-small). */
    Embedding?: number[];
}

export interface EmpiricalKeyRescueEdge {
    FromUnitId: string;
    ToUnitId: string;
    OverlapScore: number;
    Detail: string;
}

export interface QuotientGraphEdge {
    From: string;
    To: string;
    Weight: number;
    Kind: 'declared-fk' | 'doc-ref' | 'idf-key' | 'semantic-same' | 'semantic-cross' | 'empirical-rescue';
    Detail?: string;
}

export interface QuotientUnitNode {
    Id: string;
    Title: string;
    Modality: QuotientUnitModality;
    Source: string;
    RowCount?: number;
    PartSpan: number;
    /** 0..1 score along the Generic <-> Specific abstraction chain (higher = more generic/spanning). */
    Genericity: number;
}

export interface QuotientSubPart {
    Id: string;
    Label: string;
    Depth: number;
    UnitIds: string[];
    InternalCompressionPct: number;
}

export interface QuotientMacroPart {
    Id: string;
    Label: string;
    Depth: number;
    IsIsolated: boolean;
    UnitIds: string[];
    Units: QuotientUnitNode[];
    Children: QuotientSubPart[];
}

export interface QuotientBridgeSummary {
    FromPartId: string;
    ToPartId: string;
    EdgeCount: number;
    TotalWeight: number;
    SampleEdges: Array<{ From: string; To: string; Kind: string; Weight: number }>;
}

export interface QuotientGraphV2 {
    TotalUnits: number;
    TotalEdges: number;
    EdgeCounts: Record<string, number>;
    BaseCodelengthBits: number;
    FinalCodelengthBits: number;
    CompressionPct: number;
    MaxDepth: number;
    UnattachedUnitIds: string[];
    Parts: QuotientMacroPart[];
    Bridges: QuotientBridgeSummary[];
    Edges: QuotientGraphEdge[];
}

export interface QuotientReshapeDelta {
    ReattachedUnits: Array<{ Unit: string; TargetPartId: string; Evidence: string }>;
    EvictedUnits: Array<{ Unit: string; FromPartId: string; Destination: 'UK_valley' | 'OtherPart'; Reason: string }>;
    RegimeSplitRecommendations: Array<{ Table: string; DiscriminatorCol: string; Regimes: string[]; Reason: string }>;
}

export interface InfoMapBuilderOptions {
    /** Minimum tables in a Part before dynamic Depth-2 splitting is considered (empirically locked: 45). */
    DynamicDepthMinTables?: number;
    /** Minimum internal Map Equation compression gain required to keep a Depth-2 split (default 0.12). */
    DynamicDepthMinCompressionGain?: number;
    /** Optional rescue-only empirical key overlap edges (applied ONLY to degree-0 units). */
    EmpiricalRescueEdges?: EmpiricalKeyRescueEdge[];
    /** Optional semantic cosine threshold for same-modality k-NN (default 0.50). */
    SameModalityCosineFloor?: number;
    /** Optional semantic cosine threshold for cross-modality doc-to-table anchoring (default 0.24). */
    CrossModalityCosineFloor?: number;
}

function log2Safe(x: number): number {
    return x > 1e-12 ? Math.log2(x) : 0;
}

/**
 * Computes the exact two-level InfoMap Map Equation codelength `L(M)` in Shannon bits
 * for an undirected weighted graph partitioned into `communityByNode`.
 */
export function ComputeMapEquationBits(
    nodeIds: readonly string[],
    adjacency: ReadonlyMap<string, ReadonlyMap<string, number>>,
    communityByNode: ReadonlyMap<string, string>,
): number {
    let totalVolume = 0;
    const nodeStrength = new Map<string, number>();
    for (const u of nodeIds) {
        const nbrs = adjacency.get(u);
        let deg = 0;
        if (nbrs) for (const w of nbrs.values()) deg += w;
        nodeStrength.set(u, deg);
        totalVolume += deg;
    }
    if (totalVolume <= 1e-12) return 0;

    // Stationary random-walk visit probabilities p_alpha = k_alpha / (2m)
    const commStayVol = new Map<string, number>();
    const commExitVol = new Map<string, number>();
    const commNodes = new Map<string, string[]>();

    for (const u of nodeIds) {
        const c = communityByNode.get(u) ?? u;
        const arr = commNodes.get(c) ?? [];
        arr.push(u);
        commNodes.set(c, arr);
        const deg = nodeStrength.get(u) ?? 0;
        commStayVol.set(c, (commStayVol.get(c) ?? 0) + deg);
        const nbrs = adjacency.get(u);
        if (nbrs) {
            for (const [v, w] of nbrs.entries()) {
                if ((communityByNode.get(v) ?? v) !== c) {
                    commExitVol.set(c, (commExitVol.get(c) ?? 0) + w);
                }
            }
        }
    }

    let qSum = 0;
    for (const qv of commExitVol.values()) qSum += qv / totalVolume;

    let hQ = 0;
    if (qSum > 1e-12) {
        for (const qv of commExitVol.values()) {
            const qi = qv / totalVolume;
            if (qi > 1e-12) {
                const p = qi / qSum;
                hQ -= p * log2Safe(p);
            }
        }
    }

    let sumPiHi = 0;
    for (const [c, members] of commNodes.entries()) {
        const qi = (commExitVol.get(c) ?? 0) / totalVolume;
        const piStay = (commStayVol.get(c) ?? 0) / totalVolume;
        const pCircle = qi + piStay;
        if (pCircle <= 1e-12) continue;

        let hInner = 0;
        if (qi > 1e-12) {
            const pe = qi / pCircle;
            hInner -= pe * log2Safe(pe);
        }
        for (const u of members) {
            const pu = (nodeStrength.get(u) ?? 0) / totalVolume;
            if (pu > 1e-12) {
                const p = pu / pCircle;
                hInner -= p * log2Safe(p);
            }
        }
        sumPiHi += pCircle * hInner;
    }

    return qSum * hQ + sumPiHi;
}

/**
 * Deterministic greedy Map Equation optimizer (`min L(M)`) over an undirected weighted graph.
 * Guaranteed monotonically non-increasing codelength and zero random seed drift.
 */
export function OptimizeMapEquationPartition(
    nodeIds: readonly string[],
    edges: readonly QuotientGraphEdge[],
    maxPasses = 12,
): { Communities: Map<string, string>; BaseBits: number; FinalBits: number } {
    const adj = new Map<string, Map<string, number>>();
    for (const id of nodeIds) adj.set(id, new Map());
    for (const e of edges) {
        if (!adj.has(e.From) || !adj.has(e.To) || e.From === e.To || e.Weight <= 0) continue;
        adj.get(e.From)!.set(e.To, (adj.get(e.From)!.get(e.To) ?? 0) + e.Weight);
        adj.get(e.To)!.set(e.From, (adj.get(e.To)!.get(e.From) ?? 0) + e.Weight);
    }

    // One-community baseline L_0 (and guard zero-edge graphs so disconnected components NEVER collapse!)
    const singleton = new Map<string, string>(nodeIds.map((id) => [id, id]));
    let totalEdgeWeight = 0;
    for (const nbrs of adj.values()) for (const w of nbrs.values()) totalEdgeWeight += w;
    if (totalEdgeWeight <= 1e-12) {
        return { Communities: singleton, BaseBits: 0, FinalBits: 0 };
    }

    const allOne = new Map<string, string>(nodeIds.map((id) => [id, 'c0']));
    const baseBits = ComputeMapEquationBits(nodeIds, adj, allOne);

    // Initialize every node in its own singleton community
    const comm = new Map<string, string>(nodeIds.map((id) => [id, id]));
    let currentBits = ComputeMapEquationBits(nodeIds, adj, comm);

    for (let pass = 0; pass < maxPasses; pass++) {
        let moved = false;
        for (const u of nodeIds) {
            const nbrs = adj.get(u);
            if (!nbrs || nbrs.size === 0) continue;
            const origComm = comm.get(u)!;
            const candidateComms = new Set<string>([origComm]);
            for (const v of nbrs.keys()) candidateComms.add(comm.get(v)!);

            let bestComm = origComm;
            let bestBits = currentBits;
            for (const cand of candidateComms) {
                if (cand === origComm) continue;
                comm.set(u, cand);
                const trialBits = ComputeMapEquationBits(nodeIds, adj, comm);
                if (trialBits < bestBits - 1e-6) {
                    bestBits = trialBits;
                    bestComm = cand;
                }
            }
            comm.set(u, bestComm);
            if (bestComm !== origComm) {
                currentBits = bestBits;
                moved = true;
            }
        }
        if (!moved) break;
    }

    // Ensure final partition never scores worse than the 1-community baseline
    if (currentBits >= baseBits - 1e-6) {
        return { Communities: allOne, BaseBits: baseBits, FinalBits: baseBits };
    }
    return { Communities: comm, BaseBits: baseBits, FinalBits: currentBits };
}

function centerEmbeddingsByModality(units: readonly QuotientUnitInput[]): Map<string, number[]> {
    const groups = new Map<string, QuotientUnitInput[]>();
    for (const u of units) {
        if (!u.Embedding || u.Embedding.length === 0) continue;
        const key = u.Modality === 'table' ? 'table' : 'text';
        const arr = groups.get(key) ?? [];
        arr.push(u);
        groups.set(key, arr);
    }

    const centered = new Map<string, number[]>();
    for (const arr of groups.values()) {
        const dim = arr[0].Embedding!.length;
        const mean = new Float64Array(dim);
        for (const u of arr) {
            for (let d = 0; d < dim; d++) mean[d] += u.Embedding![d];
        }
        for (let d = 0; d < dim; d++) mean[d] /= arr.length;

        for (const u of arr) {
            const vec = new Array<number>(dim);
            let normSq = 0;
            for (let d = 0; d < dim; d++) {
                const v = u.Embedding![d] - mean[d];
                vec[d] = v;
                normSq += v * v;
            }
            const norm = Math.sqrt(normSq) || 1;
            for (let d = 0; d < dim; d++) vec[d] /= norm;
            centered.set(u.Id, vec);
        }
    }
    return centered;
}

function dotNormalized(a: readonly number[], b: readonly number[]): number {
    const len = Math.min(a.length, b.length);
    let s = 0;
    for (let i = 0; i < len; i++) s += a[i] * b[i];
    return s;
}

function buildPartLabel(unitIds: readonly string[], unitById: ReadonlyMap<string, QuotientUnitInput>): string {
    const tables = unitIds
        .map((id) => unitById.get(id))
        .filter((u): u is QuotientUnitInput => Boolean(u))
        .sort((a, b) => (b.RowCount ?? 0) - (a.RowCount ?? 0));
    const names = tables.slice(0, 3).map((u) => {
        const short = u.Title.includes('.') ? u.Title.split('.').slice(1).join('.') : u.Title;
        return short.slice(0, 28);
    });
    return names.join(' · ') || 'Part';
}

/**
 * Builds the converged Stage-1 `Q0-F` Quotient Graph using InfoMap (`min L(M)`),
 * Shannon Self-Information IDF affinities, modality-centered embeddings, rescue-only
 * orphan anchoring, and adaptive dynamic depth.
 */
export function BuildInfoMapQuotientGraph(
    units: readonly QuotientUnitInput[],
    options: InfoMapBuilderOptions = {},
): QuotientGraphV2 {
    const minDepth2Tables = options.DynamicDepthMinTables ?? 45;
    const minDepth2Gain = options.DynamicDepthMinCompressionGain ?? 0.12;
    const sameCosFloor = options.SameModalityCosineFloor ?? 0.50;
    const crossCosFloor = options.CrossModalityCosineFloor ?? 0.24;

    const unitById = new Map<string, QuotientUnitInput>(units.map((u) => [u.Id, u]));
    const nodeIds = units.map((u) => u.Id);
    const edgeMap = new Map<string, QuotientGraphEdge>();

    const addEdge = (from: string, to: string, weight: number, kind: QuotientGraphEdge['Kind'], detail?: string) => {
        if (from === to || !unitById.has(from) || !unitById.has(to) || weight <= 0) return;
        const [a, b] = from < to ? [from, to] : [to, from];
        const key = `${a}|${b}|${kind}`;
        const prev = edgeMap.get(key);
        if (!prev || weight > prev.Weight) {
            edgeMap.set(key, { From: a, To: b, Weight: Number(weight.toFixed(4)), Kind: kind, Detail: detail });
        }
    };

    // 1. Declared Foreign Keys & Explicit Document References
    for (const u of units) {
        for (const tgt of u.DeclaredFkTargets ?? []) {
            addEdge(u.Id, tgt, 1.0, 'declared-fk');
        }
        for (const ref of u.ExplicitRefTargets ?? []) {
            addEdge(u.Id, ref, 0.85, 'doc-ref');
        }
    }

    // 2. Shannon Self-Information IDF key-stem affinities (`I(f) = log2(N / df(f))`)
    const df = new Map<string, number>();
    const tableUnits = units.filter((u) => u.Modality === 'table');
    for (const t of tableUnits) {
        for (const stem of new Set(t.KeyStems.map((s) => s.toLowerCase()))) {
            if (stem.length < 3) continue;
            df.set(stem, (df.get(stem) ?? 0) + 1);
        }
    }
    const nTables = Math.max(1, tableUnits.length);
    const idfNormSq = new Map<string, number>();
    const idfVec = new Map<string, Map<string, number>>();
    for (const t of tableUnits) {
        const vec = new Map<string, number>();
        let nsq = 0;
        for (const stem of new Set(t.KeyStems.map((s) => s.toLowerCase()))) {
            const count = df.get(stem) ?? 0;
            if (count < 2 || count > Math.max(2, nTables * 0.45)) continue;
            const info = Math.log2(nTables / count);
            if (info <= 0.5) continue;
            vec.set(stem, info);
            nsq += info * info;
        }
        idfVec.set(t.Id, vec);
        idfNormSq.set(t.Id, nsq);
    }

    for (let i = 0; i < tableUnits.length; i++) {
        const a = tableUnits[i];
        const va = idfVec.get(a.Id)!;
        const na = Math.sqrt(idfNormSq.get(a.Id) ?? 0);
        if (na <= 0) continue;
        const scored: Array<{ id: string; sim: number }> = [];
        for (let j = 0; j < tableUnits.length; j++) {
            if (i === j) continue;
            const b = tableUnits[j];
            const vb = idfVec.get(b.Id)!;
            const nb = Math.sqrt(idfNormSq.get(b.Id) ?? 0);
            if (nb <= 0) continue;
            let dot = 0;
            for (const [stem, wa] of va.entries()) {
                const wb = vb.get(stem);
                if (wb) dot += wa * wb;
            }
            const sim = dot / (na * nb);
            if (sim >= 0.32) scored.push({ id: b.Id, sim });
        }
        scored.sort((x, y) => y.sim - x.sim);
        for (const top of scored.slice(0, 4)) {
            addEdge(a.Id, top.id, top.sim * 0.72, 'idf-key');
        }
    }

    // 3. Modality-Centered Semantic Embeddings (top-k same-modality + cross-modal doc-to-table)
    const centered = centerEmbeddingsByModality(units);
    for (const u of units) {
        const vu = centered.get(u.Id);
        if (!vu) continue;
        const sameCands: Array<{ id: string; sim: number }> = [];
        const crossCands: Array<{ id: string; sim: number }> = [];
        for (const v of units) {
            if (v.Id === u.Id) continue;
            const vv = centered.get(v.Id);
            if (!vv) continue;
            const sim = dotNormalized(vu, vv);
            const sameMod = (u.Modality === 'table') === (v.Modality === 'table');
            if (sameMod && sim >= sameCosFloor) {
                sameCands.push({ id: v.Id, sim });
            } else if (!sameMod && u.Modality !== 'table' && sim >= crossCosFloor) {
                crossCands.push({ id: v.Id, sim });
            }
        }
        sameCands.sort((a, b) => b.sim - a.sim);
        for (const top of sameCands.slice(0, 3)) {
            addEdge(u.Id, top.id, top.sim * 0.58, 'semantic-same');
        }
        crossCands.sort((a, b) => b.sim - a.sim);
        for (const top of crossCands.slice(0, 2)) {
            addEdge(u.Id, top.id, top.sim * 0.65, 'semantic-cross');
        }
    }

    // 4. Rescue-Only Empirical Key & Cross-Modal Anchoring (strictly degree-0 orphans — prevents hairballing!)
    const connected = new Set<string>();
    for (const e of edgeMap.values()) {
        connected.add(e.From);
        connected.add(e.To);
    }
    for (const re of options.EmpiricalRescueEdges ?? []) {
        if (!connected.has(re.FromUnitId) || !connected.has(re.ToUnitId)) {
            addEdge(re.FromUnitId, re.ToUnitId, Math.min(0.85, Math.max(0.25, re.OverlapScore)), 'empirical-rescue', re.Detail);
            connected.add(re.FromUnitId);
            connected.add(re.ToUnitId);
        }
    }
    // Cross-modal fallback rescue for degree-0 docs if embeddings are present
    for (const u of units) {
        if (connected.has(u.Id) || u.Modality === 'table') continue;
        const vu = centered.get(u.Id);
        if (!vu) continue;
        let bestId = '';
        let bestSim = 0.12;
        for (const t of tableUnits) {
            const vt = centered.get(t.Id);
            if (!vt) continue;
            const sim = dotNormalized(vu, vt);
            if (sim > bestSim) {
                bestSim = sim;
                bestId = t.Id;
            }
        }
        if (bestId) {
            addEdge(u.Id, bestId, bestSim * 0.6, 'semantic-cross', 'rescue-doc-anchor');
            connected.add(u.Id);
        }
    }

    const edges = Array.from(edgeMap.values());
    const edgeCounts: Record<string, number> = {};
    for (const e of edges) edgeCounts[e.Kind] = (edgeCounts[e.Kind] ?? 0) + 1;

    // 5. Level-1 InfoMap Optimization + 1 Macro Rollup Pass
    const lvl1 = OptimizeMapEquationPartition(nodeIds, edges);

    // Group into raw communities, then perform 1 macro-rollup pass over community-to-community edges
    const commMembers1 = new Map<string, string[]>();
    for (const id of nodeIds) {
        const c = lvl1.Communities.get(id) ?? id;
        const arr = commMembers1.get(c) ?? [];
        arr.push(id);
        commMembers1.set(c, arr);
    }
    const macroNodeIds = Array.from(commMembers1.keys());
    const macroEdgesMap = new Map<string, QuotientGraphEdge>();
    for (const e of edges) {
        const ca = lvl1.Communities.get(e.From) ?? e.From;
        const cb = lvl1.Communities.get(e.To) ?? e.To;
        if (ca === cb) continue;
        const [a, b] = ca < cb ? [ca, cb] : [cb, ca];
        const key = `${a}|${b}`;
        const prev = macroEdgesMap.get(key);
        if (prev) prev.Weight += e.Weight;
        else macroEdgesMap.set(key, { From: a, To: b, Weight: e.Weight, Kind: e.Kind });
    }
    const lvl2 = OptimizeMapEquationPartition(macroNodeIds, Array.from(macroEdgesMap.values()));

    const finalByNode = new Map<string, string>();
    for (const id of nodeIds) {
        const c1 = lvl1.Communities.get(id) ?? id;
        const c2 = lvl2.Communities.get(c1) ?? c1;
        finalByNode.set(id, c2);
    }

    // Recompute exact Map Equation bits at final macro assignment
    const adjFinal = new Map<string, Map<string, number>>();
    for (const id of nodeIds) adjFinal.set(id, new Map());
    for (const e of edges) {
        adjFinal.get(e.From)!.set(e.To, (adjFinal.get(e.From)!.get(e.To) ?? 0) + e.Weight);
        adjFinal.get(e.To)!.set(e.From, (adjFinal.get(e.To)!.get(e.From) ?? 0) + e.Weight);
    }
    const finalBits = ComputeMapEquationBits(nodeIds, adjFinal, finalByNode);
    const compressionPct = lvl1.BaseBits > 1e-6 ? Number((((lvl1.BaseBits - finalBits) / lvl1.BaseBits) * 100).toFixed(1)) : 0;

    // Group units into Macro Parts sorted by size desc
    const grouped = new Map<string, string[]>();
    for (const id of nodeIds) {
        const cid = finalByNode.get(id) ?? id;
        const arr = grouped.get(cid) ?? [];
        arr.push(id);
        grouped.set(cid, arr);
    }

    // Compute PartSpan (number of distinct macro communities a unit touches) for Genericity score
    const partSpanByUnit = new Map<string, number>();
    for (const id of nodeIds) {
        const touched = new Set<string>([finalByNode.get(id) ?? id]);
        for (const nbr of adjFinal.get(id)?.keys() ?? []) {
            touched.add(finalByNode.get(nbr) ?? nbr);
        }
        partSpanByUnit.set(id, touched.size);
    }

    const sortedGroups = Array.from(grouped.values()).sort((a, b) => b.length - a.length);
    const parts: QuotientMacroPart[] = [];
    const partIdByRawUnit = new Map<string, string>();
    const unattachedUnitIds: string[] = [];
    let maxDepth = 1;
    let partSeq = 0;

    for (const members of sortedGroups) {
        const isIsolated = members.length === 1 && (adjFinal.get(members[0])?.size ?? 0) === 0;
        if (isIsolated) {
            unattachedUnitIds.push(members[0]);
            continue;
        }
        partSeq++;
        const partId = `q0.p${partSeq}`;
        for (const id of members) partIdByRawUnit.set(id, partId);

        const memberSet = new Set(members);
        const tableCount = members.filter((id) => unitById.get(id)?.Modality === 'table').length;

        // Adaptive Dynamic Depth: split into Depth-2 sub-parts ONLY when Part exceeds capacity AND achieves >= minDepth2Gain
        const children: QuotientSubPart[] = [];
        if (tableCount >= minDepth2Tables) {
            const subEdges = edges.filter((e) => memberSet.has(e.From) && memberSet.has(e.To));
            const subOpt = OptimizeMapEquationPartition(members, subEdges);
            const subGain = subOpt.BaseBits > 1e-6 ? (subOpt.BaseBits - subOpt.FinalBits) / subOpt.BaseBits : 0;
            if (subGain >= minDepth2Gain) {
                const subGrouped = new Map<string, string[]>();
                for (const id of members) {
                    const sc = subOpt.Communities.get(id) ?? id;
                    const arr = subGrouped.get(sc) ?? [];
                    arr.push(id);
                    subGrouped.set(sc, arr);
                }
                const validSubs = Array.from(subGrouped.values())
                    .filter((arr) => arr.length >= 2)
                    .sort((a, b) => b.length - a.length);
                if (validSubs.length >= 2) {
                    maxDepth = 2;
                    validSubs.forEach((subMembers, idx) => {
                        children.push({
                            Id: `${partId}.s${idx + 1}`,
                            Label: buildPartLabel(subMembers, unitById),
                            Depth: 2,
                            UnitIds: subMembers,
                            InternalCompressionPct: Number((subGain * 100).toFixed(1)),
                        });
                    });
                }
            }
        }

        const partUnits: QuotientUnitNode[] = members.map((id) => {
            const u = unitById.get(id)!;
            const span = partSpanByUnit.get(id) ?? 1;
            const docBonus = u.Modality === 'table' ? 0 : 0.35;
            const spanScore = Math.min(0.65, 0.25 + (span - 1) * 0.18);
            return {
                Id: u.Id,
                Title: u.Title,
                Modality: u.Modality,
                Source: u.Source,
                ...(u.RowCount !== undefined ? { RowCount: u.RowCount } : {}),
                PartSpan: span,
                Genericity: Number(Math.min(0.99, spanScore + docBonus).toFixed(2)),
            };
        });

        parts.push({
            Id: partId,
            Label: buildPartLabel(members, unitById),
            Depth: 1,
            IsIsolated: false,
            UnitIds: members,
            Units: partUnits,
            Children: children,
        });
    }

    // Build cross-part Bridge catalog
    const bridgeMap = new Map<string, QuotientBridgeSummary>();
    for (const e of edges) {
        const pa = partIdByRawUnit.get(e.From);
        const pb = partIdByRawUnit.get(e.To);
        if (!pa || !pb || pa === pb) continue;
        const [a, b] = pa < pb ? [pa, pb] : [pb, pa];
        const key = `${a}<->${b}`;
        const prev = bridgeMap.get(key) ?? {
            FromPartId: a,
            ToPartId: b,
            EdgeCount: 0,
            TotalWeight: 0,
            SampleEdges: [],
        };
        prev.EdgeCount++;
        prev.TotalWeight = Number((prev.TotalWeight + e.Weight).toFixed(3));
        if (prev.SampleEdges.length < 5) {
            prev.SampleEdges.push({ From: e.From, To: e.To, Kind: e.Kind, Weight: e.Weight });
        }
        bridgeMap.set(key, prev);
    }

    const bridges = Array.from(bridgeMap.values()).sort((a, b) => b.TotalWeight - a.TotalWeight);

    return {
        TotalUnits: units.length,
        TotalEdges: edges.length,
        EdgeCounts: edgeCounts,
        BaseCodelengthBits: Number(lvl1.BaseBits.toFixed(3)),
        FinalCodelengthBits: Number(finalBits.toFixed(3)),
        CompressionPct: compressionPct,
        MaxDepth: maxDepth,
        UnattachedUnitIds: unattachedUnitIds,
        Parts: parts,
        Bridges: bridges,
        Edges: edges,
    };
}

/**
 * Applies verified empirical evidence (`Q_0 -> Q_1` Reshape Delta) monotonically onto a compiled
 * Quotient Graph: evicts misplaced units and re-attaches them to empirically proven target Parts.
 */
export function ApplyQuotientReshapeDelta(
    graph: QuotientGraphV2,
    delta: QuotientReshapeDelta,
): { ReshapedGraph: QuotientGraphV2; AppliedEvictions: number; AppliedReattachments: number } {
    const cloned: QuotientGraphV2 = structuredClone(graph);
    const unitLookup = new Map<string, QuotientUnitNode>();
    for (const p of cloned.Parts) {
        for (const u of p.Units) {
            unitLookup.set(u.Id.toLowerCase(), u);
            unitLookup.set(u.Title.toLowerCase(), u);
        }
    }

    let appliedEvictions = 0;
    for (const ev of delta.EvictedUnits ?? []) {
        const part = cloned.Parts.find((p) => p.Id === ev.FromPartId);
        if (!part) continue;
        const targetNorm = ev.Unit.replace(/^tbl:/i, '').toLowerCase();
        const before = part.Units.length;
        part.Units = part.Units.filter(
            (u) => u.Id.toLowerCase() !== ev.Unit.toLowerCase() && u.Title.toLowerCase() !== targetNorm,
        );
        part.UnitIds = part.Units.map((u) => u.Id);
        if (part.Units.length < before) appliedEvictions++;
    }

    let appliedReattachments = 0;
    for (const re of delta.ReattachedUnits ?? []) {
        const targetPart = cloned.Parts.find((p) => p.Id === re.TargetPartId);
        if (!targetPart) continue;
        const norm = re.Unit.replace(/^tbl:/i, '').toLowerCase();
        const existingNode = unitLookup.get(re.Unit.toLowerCase()) ?? unitLookup.get(norm);
        const alreadyIn = targetPart.Units.some(
            (u) => u.Id.toLowerCase() === re.Unit.toLowerCase() || u.Title.toLowerCase() === norm,
        );
        if (existingNode && !alreadyIn) {
            targetPart.Units.push(structuredClone(existingNode));
            targetPart.UnitIds.push(existingNode.Id);
            appliedReattachments++;
        }
    }

    return { ReshapedGraph: cloned, AppliedEvictions: appliedEvictions, AppliedReattachments: appliedReattachments };
}
