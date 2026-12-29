import * as Y from 'yjs';
import {
    CanonicalDiagramKey,
    CloneDiagramValue,
    ComputeDiagramRevision,
    DiagramIdSet,
    DiagramIdsEqual,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    type DiagramAnchor,
    type DiagramAnnotation,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramLayer,
    type DiagramNode,
    type DiagramPage,
    type DiagramPoint,
    type DiagramSemanticModel,
} from '@memberjunction/diagram-core';
import {
    ApplyDiagramOperationsToCrdt,
    CanonicalDiagramJsonStringify,
    DIAGRAM_META_MUTABLE_KEYS,
    ExtractDiagramMetaRecord,
    MaterializeDiagram,
    NormalizeArtifactSuggestionStatus,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ValidateDiagramCrdtOperationShape,
    type DiagramCrdtOperation,
} from '@memberjunction/artifacts-core';
import type { DiagramStudioSuggestionOverlay } from '@memberjunction/ng-diagram-studio';

/** Maximum character length of `MJ: Conversations.AnchorKey` (`NVARCHAR(255)`, §2.6). */
export const MAX_DIAGRAM_ANCHOR_KEY_LENGTH = 255; // Matches MJ: Conversations DocBlock AnchorKey width (§2.6).

const SHA256_K: readonly number[] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

/** Pure synchronous FIPS 180-4 SHA-256 hex digest matching Node `crypto.createHash('sha256')`. */
export function Sha256HexUtf8(value: string): string {
    const bytes = new TextEncoder().encode(value);
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

    for (let off = 0; off < paddedLen; off += 64) {
        for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
        for (let i = 16; i < 64; i++) {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let i = 0; i < 64; i++) {
            const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i]) >>> 0;
            const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
            h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

export interface DiagramDocBlockAnchorInput {
    Domain: 'diagram' | 'workflow';
    PageID: string;
    ElementKind: 'node' | 'edge' | 'group' | 'annotation' | 'canvas';
    ElementID?: string;
    Point?: DiagramPoint;
}

export interface EncodedDiagramDocBlockAnchor {
    AnchorType: 'DocBlock';
    AnchorKey: string;
    AnchorMetadata: string;
    UsedDigest: boolean;
    CanonicalTuple: string;
    Digest: string;
}

export interface DecodedDiagramDocBlockAnchor {
    Domain: 'diagram' | 'workflow';
    PageID: string;
    ElementKind: 'node' | 'edge' | 'group' | 'annotation' | 'canvas';
    ElementID?: string;
    Point?: DiagramPoint;
}

function readLengthPrefixed(input: string, offset: number): { value: string; nextOffset: number } | null {
    const colon = input.indexOf(':', offset);
    if (colon <= offset) return null;
    const rawLen = input.slice(offset, colon);
    if (!/^\d+$/.test(rawLen)) return null;
    const len = Number(rawLen);
    const start = colon + 1;
    const end = start + len;
    return Number.isSafeInteger(len) && end <= input.length ? { value: input.slice(start, end), nextOffset: end } : null;
}

/** Encodes a length-prefixed DocBlock anchor matching server `EncodeDiagramDocBlockAnchor` byte-for-byte (§2.6). */
export function EncodeDiagramAnchor(params: DiagramDocBlockAnchorInput): EncodedDiagramDocBlockAnchor {
    const pageId = CanonicalDiagramKey(params.PageID || 'page-1');
    const isCanvas = params.ElementKind === 'canvas';
    const point: DiagramPoint | undefined = isCanvas
        ? {
              X: Number.isFinite(params.Point?.X) ? Math.round(params.Point!.X * 100) / 100 : 0,
              Y: Number.isFinite(params.Point?.Y) ? Math.round(params.Point!.Y * 100) / 100 : 0,
          }
        : undefined;
    const target = isCanvas ? `${point!.X},${point!.Y}` : CanonicalDiagramKey(params.ElementID || 'root');
    const parts = [params.Domain, pageId, params.ElementKind, target];
    const tuple = parts.map((p) => `${p.length}:${p}`).join('|');
    const digest = Sha256HexUtf8(tuple);
    const usedDigest = tuple.length > MAX_DIAGRAM_ANCHOR_KEY_LENGTH;
    const anchorMetadata = JSON.stringify({
        Domain: params.Domain,
        PageID: pageId,
        Kind: params.ElementKind,
        ...(isCanvas ? { Point: point } : { ElementID: target }),
        CanonicalTuple: tuple,
        Digest: digest,
    });
    return {
        AnchorType: 'DocBlock',
        AnchorKey: usedDigest ? `dig:sha256:${digest}` : tuple,
        AnchorMetadata: anchorMetadata,
        UsedDigest: usedDigest,
        CanonicalTuple: tuple,
        Digest: digest,
    };
}

/** Decodes and verifies a length-prefixed or SHA-256 digest-backed DocBlock anchor (§2.6, F-15). */
export function DecodeAndVerifyDiagramAnchor(
    anchorKey: string | null | undefined,
    rawAnchorMetadata?: string | null,
): DecodedDiagramDocBlockAnchor | null {
    const trimmedKey = (anchorKey ?? '').trim();
    if (!trimmedKey) return null;
    let parsedMeta: Record<string, unknown> | null = null;
    if (rawAnchorMetadata?.trim()) {
        try {
            const c = JSON.parse(rawAnchorMetadata) as unknown;
            if (c && typeof c === 'object' && !Array.isArray(c)) parsedMeta = c as Record<string, unknown>;
        } catch {
            return null;
        }
    }

    let tuple = trimmedKey;
    if (trimmedKey.startsWith('dig:sha256:')) {
        const expected = trimmedKey.slice('dig:sha256:'.length);
        const metaTuple = typeof parsedMeta?.['CanonicalTuple'] === 'string' ? parsedMeta['CanonicalTuple'] : '';
        if (!metaTuple || Sha256HexUtf8(metaTuple) !== expected) return null;
        if (typeof parsedMeta?.['Digest'] === 'string' && parsedMeta['Digest'] !== expected) return null;
        tuple = metaTuple;
    } else if (typeof parsedMeta?.['CanonicalTuple'] === 'string' && parsedMeta['CanonicalTuple'] !== trimmedKey) {
        return null;
    }

    const parts: string[] = [];
    let offset = 0;
    for (let i = 0; i < 4; i++) {
        if (i > 0) {
            if (tuple[offset] !== '|') return null;
            offset++;
        }
        const read = readLengthPrefixed(tuple, offset);
        if (!read) return null;
        parts.push(read.value);
        offset = read.nextOffset;
    }
    if (offset !== tuple.length) return null;
    const [domain, pageId, kind, target] = parts as [string, string, string, string];
    if ((domain !== 'diagram' && domain !== 'workflow') || !pageId) return null;
    if (kind === 'canvas') {
        const [sx, sy, extra] = target.split(',');
        const x = Number(sx), y = Number(sy);
        if (extra !== undefined || !Number.isFinite(x) || !Number.isFinite(y)) return null;
        return { Domain: domain, PageID: pageId, ElementKind: 'canvas', Point: { X: x, Y: y } };
    }
    if ((kind !== 'node' && kind !== 'edge' && kind !== 'group' && kind !== 'annotation') || !target) return null;
    return { Domain: domain, PageID: pageId, ElementKind: kind, ElementID: target };
}

export interface StoredDiagramSuggestionAnchor {
    Domain?: string;
    PageID?: string;
    Kind?: 'node' | 'edge' | 'group' | 'annotation' | 'canvas';
    ElementID?: string;
    Point?: DiagramPoint;
    Quote?: string;
}

export interface StoredDiagramSuggestionRecord {
    SuggestionID: string;
    Domain?: string;
    ArtifactID?: string;
    Anchor?: Record<string, unknown>;
    OriginalSlice?: string;
    ProposedReplacement?: string;
    Rationale?: string;
    AuthorName?: string;
    AuthorUserID?: string;
    CreatedAt?: string;
    Status?: string;
    ExpectedRevisionHash?: string;
    ExpectedTargetHash?: string;
    Operations?: readonly DiagramCrdtOperation[];
    DiagramOperations?: readonly DiagramCrdtOperation[];
    ProposedOperations?: readonly DiagramCrdtOperation[];
}

function extractAnchor(raw: unknown): StoredDiagramSuggestionAnchor | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const str = (a: string, b: string): string | undefined => {
        const v = r[a] ?? r[b];
        return typeof v === 'string' && v.trim() ? v.trim() : undefined;
    };
    const rawKind = str('Kind', 'kind');
    const kind =
        rawKind === 'node' || rawKind === 'edge' || rawKind === 'group' || rawKind === 'annotation' || rawKind === 'canvas'
            ? rawKind
            : undefined;
    const anchor: StoredDiagramSuggestionAnchor = {
        ...(str('Domain', 'domain') ? { Domain: str('Domain', 'domain') } : {}),
        ...(str('PageID', 'pageId') ? { PageID: str('PageID', 'pageId') } : {}),
        ...(kind ? { Kind: kind } : {}),
        ...(str('ElementID', 'elementId') ? { ElementID: str('ElementID', 'elementId') } : {}),
        ...(str('Quote', 'quote') ? { Quote: str('Quote', 'quote') } : {}),
    };
    return Object.keys(anchor).length > 0 ? anchor : null;
}

export function ExtractDiagramCrdtOpsFromSuggestion(record: StoredDiagramSuggestionRecord): DiagramCrdtOperation[] | null {
    const direct = record.DiagramOperations ?? record.ProposedOperations ?? record.Operations;
    if (Array.isArray(direct) && direct.length > 0 && direct.every((o) => ValidateDiagramCrdtOperationShape(o).Valid)) {
        return [...direct];
    }
    const raw = typeof record.ProposedReplacement === 'string' ? record.ProposedReplacement.trim() : '';
    if (!raw.startsWith('[') && !raw.startsWith('{')) return null;
    try {
        const parsed = JSON.parse(raw) as unknown;
        const list = Array.isArray(parsed) ? parsed : [parsed];
        if (list.length > 0 && list.every((o) => ValidateDiagramCrdtOperationShape(o).Valid)) {
            return list as DiagramCrdtOperation[];
        }
    } catch {
        // Not a CRDT operation list
    }
    return null;
}

function canonicalizeDoc(doc: DiagramDocument): DiagramDocument {
    return MaterializeDiagram({
        Meta: ExtractDiagramMetaRecord(doc),
        Pages: doc.Pages ?? [],
        Layers: doc.Layers ?? [],
        Nodes: doc.Nodes,
        Edges: doc.Edges,
        Groups: doc.Groups,
        Annotations: doc.Annotations ?? [],
    }).Document;
}

/** Computes server-parity SHA-256 target hash for Diagram suggestions (matches `ComputeSuggestionTargetHash`, F-2). */
export function ComputeDiagramSuggestionTargetHash(doc: DiagramDocument, record: StoredDiagramSuggestionRecord): string {
    const canon = canonicalizeDoc(doc);
    const anchor = extractAnchor(record.Anchor);
    const ops = ExtractDiagramCrdtOpsFromSuggestion(record);
    if (ops && ops.length > 0) {
        const targets: Record<string, unknown> = {};
        const addEl = (k: 'page' | 'layer' | 'node' | 'edge' | 'group' | 'annotation', id: string): void => {
            const key = `${k}:${CanonicalDiagramKey(id)}`;
            if (key in targets) return;
            const list =
                k === 'page' ? (canon.Pages ?? []) : k === 'layer' ? (canon.Layers ?? []) : k === 'node' ? canon.Nodes :
                k === 'edge' ? canon.Edges : k === 'group' ? canon.Groups : (canon.Annotations ?? []);
            targets[key] = list.find((item) => DiagramIdsEqual(item.ID, id)) ?? null;
        };
        const addAnns = (scopeKey: string, pred: (a: DiagramAnchor) => boolean): void => {
            const ids: string[] = [];
            for (const ann of canon.Annotations ?? []) {
                if (ann.Anchor && pred(ann.Anchor)) {
                    addEl('annotation', ann.ID);
                    ids.push(CanonicalDiagramKey(ann.ID));
                }
            }
            targets[scopeKey] = ids.sort();
        };
        for (const op of ops) {
            switch (op.Kind) {
                case 'set-meta': {
                    const metaRec = ExtractDiagramMetaRecord(canon);
                    const snap: Record<string, unknown> = { ID: canon.ID };
                    for (const f of DIAGRAM_META_MUTABLE_KEYS) snap[f] = metaRec[f] ?? null;
                    targets['meta'] = snap;
                    break;
                }
                case 'upsert-page': addEl('page', op.Page.ID); break;
                case 'delete-page': addEl('page', op.PageID); break;
                case 'upsert-layer': addEl('layer', op.Layer.ID); break;
                case 'delete-layer': addEl('layer', op.LayerID); break;
                case 'upsert-node': addEl('node', op.Node.ID); break;
                case 'delete-node': {
                    addEl('node', op.NodeID);
                    const edgeIds: string[] = [];
                    if (op.CascadeEdges !== false) {
                        for (const e of canon.Edges) {
                            if (DiagramIdsEqual(e.SourceNodeID, op.NodeID) || DiagramIdsEqual(e.TargetNodeID, op.NodeID)) {
                                addEl('edge', e.ID);
                                edgeIds.push(CanonicalDiagramKey(e.ID));
                            }
                        }
                        targets[`delete-node-edges:${CanonicalDiagramKey(op.NodeID)}`] = edgeIds.sort();
                    }
                    const edgeSet = new DiagramIdSet(edgeIds);
                    addAnns(`delete-node-annotations:${CanonicalDiagramKey(op.NodeID)}`, (a) =>
                        (a.Kind === 'node' && DiagramIdsEqual(a.ElementID, op.NodeID)) || (a.Kind === 'edge' && edgeSet.Has(a.ElementID)));
                    break;
                }
                case 'upsert-edge': addEl('edge', op.Edge.ID); addEl('node', op.Edge.SourceNodeID); addEl('node', op.Edge.TargetNodeID); break;
                case 'delete-edge': addEl('edge', op.EdgeID); addAnns(`delete-edge-annotations:${CanonicalDiagramKey(op.EdgeID)}`, (a) => a.Kind === 'edge' && DiagramIdsEqual(a.ElementID, op.EdgeID)); break;
                case 'upsert-group': addEl('group', op.Group.ID); break;
                case 'delete-group': {
                    addEl('group', op.GroupID);
                    if (op.DeleteMembers) {
                        const members = canon.Nodes.filter((n) => DiagramIdsEqual(n.GroupID, op.GroupID));
                        const mSet = new DiagramIdSet(members.map((n) => n.ID));
                        const incEdges = canon.Edges.filter((e) => mSet.Has(e.SourceNodeID) || mSet.Has(e.TargetNodeID));
                        const eSet = new DiagramIdSet(incEdges.map((e) => e.ID));
                        const children = canon.Groups.filter((g) => DiagramIdsEqual(g.ParentGroupID, op.GroupID));
                        for (const m of members) addEl('node', m.ID);
                        for (const e of incEdges) addEl('edge', e.ID);
                        for (const g of children) addEl('group', g.ID);
                        targets[`delete-group-members:${CanonicalDiagramKey(op.GroupID)}`] = {
                            MemberNodeIDs: members.map((n) => CanonicalDiagramKey(n.ID)).sort(),
                            IncidentEdgeIDs: incEdges.map((e) => CanonicalDiagramKey(e.ID)).sort(),
                            ChildGroupIDs: children.map((g) => CanonicalDiagramKey(g.ID)).sort(),
                        };
                        addAnns(`delete-group-annotations:${CanonicalDiagramKey(op.GroupID)}`, (a) =>
                            (a.Kind === 'group' && DiagramIdsEqual(a.ElementID, op.GroupID)) || (a.Kind === 'node' && mSet.Has(a.ElementID)) || (a.Kind === 'edge' && eSet.Has(a.ElementID)));
                    } else {
                        addAnns(`delete-group-annotations:${CanonicalDiagramKey(op.GroupID)}`, (a) => a.Kind === 'group' && DiagramIdsEqual(a.ElementID, op.GroupID));
                    }
                    break;
                }
                case 'upsert-annotation': addEl('annotation', op.Annotation.ID); break;
                case 'delete-annotation': addEl('annotation', op.AnnotationID); addAnns(`delete-annotation-annotations:${CanonicalDiagramKey(op.AnnotationID)}`, (a) => a.Kind === 'annotation' && DiagramIdsEqual(a.ElementID, op.AnnotationID)); break;
            }
        }
        if (anchor?.ElementID && anchor.Kind && anchor.Kind !== 'canvas' && anchor.ElementID !== 'root') addEl(anchor.Kind, anchor.ElementID);
        return Sha256HexUtf8(CanonicalDiagramJsonStringify({ Scope: 'diagram-ops', Targets: targets }));
    }
    const rawRep = typeof record.ProposedReplacement === 'string' ? record.ProposedReplacement.trim() : '';
    if (rawRep.startsWith('{')) {
        try {
            const p = JSON.parse(rawRep) as Record<string, unknown>;
            if (Array.isArray(p['Nodes']) && Array.isArray(p['Edges'])) return Sha256HexUtf8(ExportDiagramToJson(canon, false));
        } catch { /* non-full json */ }
    }
    if (anchor?.Kind && anchor.Kind !== 'canvas' && anchor.ElementID && anchor.ElementID !== 'root') {
        const list = anchor.Kind === 'node' ? canon.Nodes : anchor.Kind === 'edge' ? canon.Edges : anchor.Kind === 'group' ? canon.Groups : (canon.Annotations ?? []);
        return Sha256HexUtf8(CanonicalDiagramJsonStringify({
            Scope: 'diagram-element',
            Kind: anchor.Kind,
            PageID: CanonicalDiagramKey(anchor.PageID ?? ''),
            ElementID: CanonicalDiagramKey(anchor.ElementID),
            Target: list.find((item) => DiagramIdsEqual(item.ID, anchor.ElementID)) ?? null,
        }));
    }
    return Sha256HexUtf8(ExportDiagramToJson(canon, false));
}

export function IsDiagramSuggestionStale(doc: DiagramDocument, record: StoredDiagramSuggestionRecord): boolean {
    const expected = (record.ExpectedRevisionHash ?? record.ExpectedTargetHash ?? '').trim();
    if (!expected) return false;
    const targetHash = ComputeDiagramSuggestionTargetHash(doc, record);
    if (expected === targetHash) return false;
    if (expected === ComputeDiagramRevision(doc)) return false;
    return expected !== Sha256HexUtf8(ExportDiagramToJson(canonicalizeDoc(doc), false));
}

/** Derives the next validated `DiagramDocument` for a stored suggestion record (F-2). */
export function DeriveDiagramSuggestionCandidate(doc: DiagramDocument, record: StoredDiagramSuggestionRecord): DiagramDocument | null {
    const ops = ExtractDiagramCrdtOpsFromSuggestion(record);
    if (ops && ops.length > 0) {
        const tmp = new Y.Doc();
        try {
            if (!PopulateDiagramCrdt(tmp, doc)) return null;
            const res = ApplyDiagramOperationsToCrdt(tmp, ops, 'preview');
            if (!res.Applied) return null;
            return ReadDiagramFromCrdt(tmp)?.Document ?? null;
        } finally {
            tmp.destroy();
        }
    }
    const rawRep = typeof record.ProposedReplacement === 'string' ? record.ProposedReplacement.trim() : '';
    if (!rawRep) return null;
    try {
        const full = ImportDiagramFromJson(rawRep);
        if (full && Array.isArray(full.Nodes)) return full;
    } catch { /* fall through to element update */ }
    const anchor = extractAnchor(record.Anchor);
    if (anchor?.Kind && anchor.Kind !== 'canvas' && anchor.ElementID) {
        const cloned = CloneDiagramValue(doc);
        const list: Array<Record<string, unknown>> =
            anchor.Kind === 'node' ? (cloned.Nodes as unknown as Array<Record<string, unknown>>) :
            anchor.Kind === 'edge' ? (cloned.Edges as unknown as Array<Record<string, unknown>>) :
            anchor.Kind === 'group' ? (cloned.Groups as unknown as Array<Record<string, unknown>>) :
            ((cloned.Annotations ?? []) as unknown as Array<Record<string, unknown>>);
        const target = list.find((item) => DiagramIdsEqual(String(item['ID'] ?? ''), anchor.ElementID));
        if (!target) return null;
        if (rawRep.startsWith('{')) {
            const patch = JSON.parse(rawRep) as Record<string, unknown>;
            for (const [k, v] of Object.entries(patch)) if (k !== 'ID' && k !== '__proto__' && k !== 'constructor') target[k] = v;
        } else if (anchor.Kind === 'annotation') {
            target['Text'] = rawRep;
        } else {
            target['Label'] = rawRep;
        }
        return ImportDiagramFromJson(ExportDiagramToJson(cloned, false));
    }
    return null;
}

/** Diffs two Diagram documents into minimal typed `DiagramCrdtOperation[]` for Suggest-mode proposals (F-4). */
export function BuildDiagramCrdtOpsFromDiff(before: DiagramDocument, after: DiagramDocument): DiagramCrdtOperation[] {
    const ops: DiagramCrdtOperation[] = [];
    const beforeMeta = ExtractDiagramMetaRecord(before);
    const afterMeta = ExtractDiagramMetaRecord(after);
    type MetaKey = (typeof DIAGRAM_META_MUTABLE_KEYS)[number];
    const metaChanges: Partial<Pick<DiagramDocument, MetaKey>> = {};
    for (const k of DIAGRAM_META_MUTABLE_KEYS) {
        if (CanonicalDiagramJsonStringify(beforeMeta[k] ?? null) !== CanonicalDiagramJsonStringify(afterMeta[k] ?? null)) {
            (metaChanges as Record<MetaKey, DiagramDocument[MetaKey] | undefined>)[k] = after[k];
        }
    }
    if (Object.keys(metaChanges).length > 0) ops.push({ Kind: 'set-meta', Changes: metaChanges });

    const diffArr = <T extends { ID: string }>(
        prev: readonly T[] | undefined,
        next: readonly T[] | undefined,
        onUpsert: (item: T) => void,
        onDelete: (id: string) => void,
    ): void => {
        const prevMap = new Map((prev ?? []).map((x) => [CanonicalDiagramKey(x.ID), x]));
        const nextMap = new Map((next ?? []).map((x) => [CanonicalDiagramKey(x.ID), x]));
        for (const [k, item] of nextMap) {
            const old = prevMap.get(k);
            if (!old || CanonicalDiagramJsonStringify(old) !== CanonicalDiagramJsonStringify(item)) onUpsert(item);
        }
        for (const [k, item] of prevMap) {
            if (!nextMap.has(k)) onDelete(item.ID);
        }
    };
    diffArr(before.Pages, after.Pages, (Page) => ops.push({ Kind: 'upsert-page', Page }), (PageID) => ops.push({ Kind: 'delete-page', PageID }));
    diffArr(before.Layers, after.Layers, (Layer) => ops.push({ Kind: 'upsert-layer', Layer }), (LayerID) => ops.push({ Kind: 'delete-layer', LayerID }));
    diffArr(before.Groups, after.Groups, (Group) => ops.push({ Kind: 'upsert-group', Group }), (GroupID) => ops.push({ Kind: 'delete-group', GroupID }));
    diffArr(before.Nodes, after.Nodes, (Node) => ops.push({ Kind: 'upsert-node', Node }), (NodeID) => ops.push({ Kind: 'delete-node', NodeID, CascadeEdges: true }));
    diffArr(before.Edges, after.Edges, (Edge) => ops.push({ Kind: 'upsert-edge', Edge }), (EdgeID) => ops.push({ Kind: 'delete-edge', EdgeID }));
    diffArr(before.Annotations, after.Annotations, (Annotation) => ops.push({ Kind: 'upsert-annotation', Annotation }), (AnnotationID) => ops.push({ Kind: 'delete-annotation', AnnotationID }));
    return ops;
}

/** Converts a raw stored Diagram suggestion into a Studio overlay DTO with live staleness check. */
export function ToStudioSuggestionOverlay(doc: DiagramDocument, record: StoredDiagramSuggestionRecord): DiagramStudioSuggestionOverlay {
    const anchor = extractAnchor(record.Anchor);
    const ops = ExtractDiagramCrdtOpsFromSuggestion(record);
    const status = NormalizeArtifactSuggestionStatus(record.Status);
    let kind: DiagramStudioSuggestionOverlay['Kind'] = 'modify';
    let elementId = anchor?.ElementID;
    let pageId = anchor?.PageID;
    if (ops && ops.length > 0) {
        const first = ops[0];
        if (first.Kind.startsWith('delete-')) {
            kind = 'delete';
            elementId ??= first.Kind === 'delete-node' ? first.NodeID : first.Kind === 'delete-edge' ? first.EdgeID : first.Kind === 'delete-group' ? first.GroupID : first.Kind === 'delete-annotation' ? first.AnnotationID : undefined;
        } else if (first.Kind === 'upsert-node') {
            const prev = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, first.Node.ID));
            kind = !prev ? 'add' : prev.Position.X !== first.Node.Position.X || prev.Position.Y !== first.Node.Position.Y ? 'move' : 'modify';
            elementId ??= first.Node.ID;
            pageId ??= first.Node.PageID;
        } else if (first.Kind === 'upsert-edge') {
            kind = doc.Edges.some((e) => DiagramIdsEqual(e.ID, first.Edge.ID)) ? 'reroute' : 'add';
            elementId ??= first.Edge.ID;
            pageId ??= first.Edge.PageID;
        } else if (first.Kind === 'upsert-group' || first.Kind === 'upsert-annotation') {
            const id = first.Kind === 'upsert-group' ? first.Group.ID : first.Annotation.ID;
            const exists = first.Kind === 'upsert-group' ? doc.Groups.some((g) => DiagramIdsEqual(g.ID, id)) : (doc.Annotations ?? []).some((a) => DiagramIdsEqual(a.ID, id));
            kind = exists ? 'modify' : 'add';
            elementId ??= id;
        }
    }
    const targetNode = elementId ? doc.Nodes.find((n) => DiagramIdsEqual(n.ID, elementId)) : undefined;
    return {
        SuggestionID: record.SuggestionID,
        Kind: kind,
        ...(pageId ? { PageID: pageId } : {}),
        ...(elementId ? { ElementID: elementId } : {}),
        Label: record.Rationale?.trim() || (elementId ? `Suggested ${kind} on ${targetNode?.Label ?? elementId}` : `Suggested ${kind}`),
        ...(record.OriginalSlice ? { OriginalSummary: record.OriginalSlice.slice(0, 140) } : {}),
        ...(record.ProposedReplacement && !record.ProposedReplacement.trim().startsWith('[') && !record.ProposedReplacement.trim().startsWith('{')
            ? { ProposedSummary: record.ProposedReplacement.slice(0, 140) }
            : {}),
        ...(record.Rationale ? { Rationale: record.Rationale } : {}),
        AuthorName: record.AuthorName?.trim() || 'Collaborator',
        Status: status,
        IsStale: status === 'Pending' ? IsDiagramSuggestionStale(doc, record) : false,
        ...(targetNode ? { Bounds: { X: targetNode.Position.X, Y: targetNode.Position.Y, Width: targetNode.Size.Width, Height: targetNode.Size.Height } } : {}),
    };
}

/**
 * Collision-free page append: remaps all imported Page, Layer, Group, Node, Port, Edge,
 * Annotation, and SemanticModel IDs plus every cross-reference, assigns non-conflicting Page
 * orders, and validates the merged document before returning (F-5).
 */
export function AppendImportedDiagramPages(baseDoc: DiagramDocument, importedDoc: DiagramDocument): DiagramDocument {
    const usedKeys = new Set<string>();
    const register = (id: string | undefined): void => { if (id) usedKeys.add(CanonicalDiagramKey(id)); };
    for (const p of baseDoc.Pages ?? []) register(p.ID);
    for (const l of baseDoc.Layers ?? []) register(l.ID);
    for (const g of baseDoc.Groups) register(g.ID);
    for (const n of baseDoc.Nodes) { register(n.ID); for (const pt of n.Ports ?? []) register(pt.ID); }
    for (const e of baseDoc.Edges) register(e.ID);
    for (const a of baseDoc.Annotations ?? []) register(a.ID);

    const alloc = (oldId: string): string => {
        if (!usedKeys.has(CanonicalDiagramKey(oldId))) { usedKeys.add(CanonicalDiagramKey(oldId)); return oldId; }
        let suffix = 2;
        while (usedKeys.has(CanonicalDiagramKey(`${oldId}-${suffix}`))) suffix++;
        const next = `${oldId}-${suffix}`;
        usedKeys.add(CanonicalDiagramKey(next));
        return next;
    };
    const remapMap = (items: ReadonlyArray<{ ID: string }> | undefined): Map<string, string> => {
        const m = new Map<string, string>();
        for (const item of items ?? []) m.set(CanonicalDiagramKey(item.ID), alloc(item.ID));
        return m;
    };
    const lookup = (map: Map<string, string>, id: string | null | undefined): string | undefined =>
        id ? (map.get(CanonicalDiagramKey(id)) ?? id) : undefined;

    const pageMap = remapMap(importedDoc.Pages);
    const layerMap = remapMap(importedDoc.Layers);
    const groupMap = remapMap(importedDoc.Groups);
    const nodeMap = remapMap(importedDoc.Nodes);
    const portMap = new Map<string, string>();
    for (const n of importedDoc.Nodes) for (const pt of n.Ports ?? []) portMap.set(`${CanonicalDiagramKey(n.ID)}::${CanonicalDiagramKey(pt.ID)}`, alloc(pt.ID));
    const edgeMap = remapMap(importedDoc.Edges);
    const annMap = remapMap(importedDoc.Annotations);

    const maxOrder = (baseDoc.Pages ?? []).reduce((m, p) => Math.max(m, p.Order), -1);
    const pages: DiagramPage[] = (importedDoc.Pages ?? []).map((p, idx) => ({ ...CloneDiagramValue(p), ID: lookup(pageMap, p.ID)!, Order: maxOrder + 1 + idx }));
    const layers: DiagramLayer[] = (importedDoc.Layers ?? []).map((l) => ({ ...CloneDiagramValue(l), ID: lookup(layerMap, l.ID)!, PageID: lookup(pageMap, l.PageID)! }));
    const groups: DiagramGroup[] = importedDoc.Groups.map((g) => ({
        ...CloneDiagramValue(g),
        ID: lookup(groupMap, g.ID)!,
        ...(g.PageID ? { PageID: lookup(pageMap, g.PageID) } : {}),
        ...(g.LayerID ? { LayerID: lookup(layerMap, g.LayerID) } : {}),
        ...(g.ParentGroupID ? { ParentGroupID: lookup(groupMap, g.ParentGroupID) } : {}),
    }));
    const nodes: DiagramNode[] = importedDoc.Nodes.map((n) => ({
        ...CloneDiagramValue(n),
        ID: lookup(nodeMap, n.ID)!,
        ...(n.PageID ? { PageID: lookup(pageMap, n.PageID) } : {}),
        ...(n.LayerID ? { LayerID: lookup(layerMap, n.LayerID) } : {}),
        ...(n.GroupID ? { GroupID: lookup(groupMap, n.GroupID) } : {}),
        ...(n.TargetPageID ? { TargetPageID: lookup(pageMap, n.TargetPageID) } : {}),
        Ports: (n.Ports ?? []).map((pt) => ({ ...pt, ID: portMap.get(`${CanonicalDiagramKey(n.ID)}::${CanonicalDiagramKey(pt.ID)}`) ?? pt.ID })),
    }));
    const edges: DiagramEdge[] = importedDoc.Edges.map((e) => ({
        ...CloneDiagramValue(e),
        ID: lookup(edgeMap, e.ID)!,
        ...(e.PageID ? { PageID: lookup(pageMap, e.PageID) } : {}),
        ...(e.LayerID ? { LayerID: lookup(layerMap, e.LayerID) } : {}),
        SourceNodeID: lookup(nodeMap, e.SourceNodeID)!,
        TargetNodeID: lookup(nodeMap, e.TargetNodeID)!,
        ...(e.SourcePortID ? { SourcePortID: portMap.get(`${CanonicalDiagramKey(e.SourceNodeID)}::${CanonicalDiagramKey(e.SourcePortID)}`) ?? e.SourcePortID } : {}),
        ...(e.TargetPortID ? { TargetPortID: portMap.get(`${CanonicalDiagramKey(e.TargetNodeID)}::${CanonicalDiagramKey(e.TargetPortID)}`) ?? e.TargetPortID } : {}),
    }));
    const annotations: DiagramAnnotation[] = (importedDoc.Annotations ?? []).map((a) => {
        const cloned = CloneDiagramValue(a);
        let anchor = cloned.Anchor;
        if (anchor) {
            const mappedPage = lookup(pageMap, anchor.PageID) ?? anchor.PageID;
            if (anchor.Kind === 'canvas') anchor = { ...anchor, PageID: mappedPage };
            else {
                const targetMap = anchor.Kind === 'node' ? nodeMap : anchor.Kind === 'edge' ? edgeMap : anchor.Kind === 'group' ? groupMap : annMap;
                anchor = { ...anchor, PageID: mappedPage, ElementID: lookup(targetMap, anchor.ElementID)! };
            }
        }
        return { ...cloned, ID: lookup(annMap, a.ID)!, PageID: lookup(pageMap, a.PageID)!, LayerID: lookup(layerMap, a.LayerID)!, ...(anchor ? { Anchor: anchor } : {}) };
    });

    const semanticModel = mergeRemappedSemanticModel(baseDoc.SemanticModel, importedDoc.SemanticModel, { pageMap, groupMap, nodeMap, edgeMap, annMap });
    const candidate: DiagramDocument = {
        ...CloneDiagramValue(baseDoc),
        Pages: [...(baseDoc.Pages ?? []), ...pages],
        Layers: [...(baseDoc.Layers ?? []), ...layers],
        Groups: [...baseDoc.Groups, ...groups],
        Nodes: [...baseDoc.Nodes, ...nodes],
        Edges: [...baseDoc.Edges, ...edges],
        Annotations: [...(baseDoc.Annotations ?? []), ...annotations],
        ...(semanticModel ? { SemanticModel: semanticModel } : {}),
    };
    return ImportDiagramFromJson(ExportDiagramToJson(candidate, false));
}

function mergeRemappedSemanticModel(
    base: DiagramSemanticModel | undefined,
    incoming: DiagramSemanticModel | undefined,
    maps: { pageMap: Map<string, string>; groupMap: Map<string, string>; nodeMap: Map<string, string>; edgeMap: Map<string, string>; annMap: Map<string, string> },
): DiagramSemanticModel | undefined {
    if (!incoming) return base ? CloneDiagramValue(base) : undefined;
    const mapKey = (m: Map<string, string>, id: string): string => m.get(CanonicalDiagramKey(id)) ?? id;
    const remapRecord = <V>(rec: Record<string, V>, m: Map<string, string>): Record<string, V> => {
        const out: Record<string, V> = {};
        for (const [k, v] of Object.entries(rec)) out[mapKey(m, k)] = CloneDiagramValue(v);
        return out;
    };
    let remapped: DiagramSemanticModel;
    if (incoming.Kind === 'flowchart') {
        const dirs: Record<string, 'TB' | 'TD' | 'LR'> = {};
        for (const [k, v] of Object.entries(incoming.Directions)) dirs[maps.pageMap.get(CanonicalDiagramKey(k)) ?? maps.groupMap.get(CanonicalDiagramKey(k)) ?? k] = v;
        remapped = { Kind: 'flowchart', Directions: dirs };
    } else if (incoming.Kind === 'sequence') {
        remapped = {
            Kind: 'sequence',
            Participants: incoming.Participants.map((id) => mapKey(maps.nodeMap, id)),
            Events: incoming.Events.map((ev) => ev.Kind === 'call' || ev.Kind === 'return' ? { ...ev, EdgeID: mapKey(maps.edgeMap, ev.EdgeID) } : ev.Kind === 'note' ? { ...ev, AnnotationID: mapKey(maps.annMap, ev.AnnotationID) } : { ...ev }),
        };
    } else if (incoming.Kind === 'er') {
        remapped = { Kind: 'er', Entities: remapRecord(incoming.Entities, maps.nodeMap) };
    } else if (incoming.Kind === 'class') {
        remapped = { Kind: 'class', Classes: remapRecord(incoming.Classes, maps.nodeMap), Relationships: remapRecord(incoming.Relationships, maps.edgeMap) };
    } else {
        const states: Record<string, { Kind: 'state' | 'start' | 'end' | 'choice' | 'composite'; ParentID?: string }> = {};
        for (const [k, v] of Object.entries(incoming.States)) {
            const newId = maps.nodeMap.get(CanonicalDiagramKey(k)) ?? maps.groupMap.get(CanonicalDiagramKey(k)) ?? k;
            states[newId] = { ...v, ...(v.ParentID ? { ParentID: maps.groupMap.get(CanonicalDiagramKey(v.ParentID)) ?? maps.nodeMap.get(CanonicalDiagramKey(v.ParentID)) ?? v.ParentID } : {}) };
        }
        remapped = { Kind: 'state', States: states, Transitions: incoming.Transitions.map((id) => mapKey(maps.edgeMap, id)) };
    }
    if (!base) return remapped;
    if (base.Kind !== remapped.Kind) return CloneDiagramValue(base);
    if (base.Kind === 'flowchart' && remapped.Kind === 'flowchart') return { Kind: 'flowchart', Directions: { ...base.Directions, ...remapped.Directions } };
    if (base.Kind === 'sequence' && remapped.Kind === 'sequence') return { Kind: 'sequence', Participants: [...base.Participants, ...remapped.Participants], Events: [...base.Events, ...remapped.Events] };
    if (base.Kind === 'er' && remapped.Kind === 'er') return { Kind: 'er', Entities: { ...base.Entities, ...remapped.Entities } };
    if (base.Kind === 'class' && remapped.Kind === 'class') return { Kind: 'class', Classes: { ...base.Classes, ...remapped.Classes }, Relationships: { ...base.Relationships, ...remapped.Relationships } };
    if (base.Kind === 'state' && remapped.Kind === 'state') return { Kind: 'state', States: { ...base.States, ...remapped.States }, Transitions: [...base.Transitions, ...remapped.Transitions] };
    return CloneDiagramValue(base);
}
