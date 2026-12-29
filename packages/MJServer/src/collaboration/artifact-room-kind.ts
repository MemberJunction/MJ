import * as Y from 'yjs';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ArtifactMetadataEngine,
    MAX_IMPORT_SHEETS,
    MAX_IMPORT_WORKBOOK_CELLS,
    SlideDeckEngine,
    ValidateArtifactContentMutationAgainstLocks,
    type MJArtifactTypeEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    ParseWorkflowDraftContent,
    ReadWorkflowDraftMap,
    WORKFLOW_DRAFT_MAP,
    type WorkflowMapValue,
} from '@memberjunction/ai-core-plus';
import {
    DIAGRAM_CONTENT_ROOT_NAMES,
    ValidateDiagramCrdt,
    ValidateDiagramMutationAgainstLocks,
} from './diagram-room-state.js';

/** Exhaustive leaf collaboration room kinds replacing legacy `IsWorkflow` boolean (§2.4.1). */
export type ArtifactRoomKind = 'text' | 'deck' | 'workbook' | 'workflow' | 'diagram';

export const COLLAB_META_ROOT = 'meta';
export const COLLAB_COMMENTS_ROOT = 'comments';
export const COLLAB_SUGGESTIONS_ROOT = 'suggestions';

/** Allowed content roots per leaf {@link ArtifactRoomKind} (§2.4.1). */
export const ROOM_KIND_ALLOWED_CONTENT_ROOTS: Readonly<Record<ArtifactRoomKind, ReadonlySet<string>>> = {
    text: new Set<string>(['content']),
    deck: new Set<string>(['deckMeta', 'slidesById', 'slideOrder']),
    workbook: new Set<string>(['workbookMeta', 'worksheetsById', 'sheetOrder', 'sheetCellsByCoord']),
    workflow: new Set<string>([WORKFLOW_DRAFT_MAP]),
    diagram: new Set<string>(DIAGRAM_CONTENT_ROOT_NAMES),
};

/** Optional workflow lifted visual container keys inside `Y.Map('workflowDraft')` (§2.4.3). */
export const WORKFLOW_VISUAL_ROOT_KEYS: ReadonlySet<string> = new Set<string>([
    'VisualNodesByID', 'VisualEdgesByID', 'VisualGroupsByID', 'VisualAnnotationsByID', 'VisualSettings',
]);

const ALL_KNOWN_CONTENT_ROOTS: ReadonlySet<string> = new Set<string>([
    'content', 'deckMeta', 'slidesById', 'slideOrder',
    'workbookMeta', 'worksheetsById', 'sheetOrder', 'sheetCellsByCoord',
    WORKFLOW_DRAFT_MAP, ...DIAGRAM_CONTENT_ROOT_NAMES,
]);

const MAX_TYPE_HIERARCHY_DEPTH = 16; // Bounds artifact type inheritance walks and catches cycles cleanly
export const COLLAB_PROTOCOL_VERSION = 2; // Protocol revision 2 introduces leaf RoomKind and structured Diagram/Workflow capabilities

const ARTIFACT_TYPE_NAME_TO_ROOM_KIND: ReadonlyMap<string, ArtifactRoomKind> = new Map<string, ArtifactRoomKind>([
    ['diagram', 'diagram'],
    ['workflow', 'workflow'],
    ['presentation', 'deck'], ['presentation deck', 'deck'], ['slide deck', 'deck'],
    ['slidedeck', 'deck'], ['slide presentation', 'deck'], ['slides', 'deck'], ['slide-deck', 'deck'], ['deck', 'deck'],
    ['excel spreadsheet', 'workbook'], ['spreadsheet', 'workbook'], ['workbook', 'workbook'], ['sheet', 'workbook'], ['sheets', 'workbook'],
    ['markdown', 'text'], ['markdown document', 'text'], ['word document', 'text'], ['text', 'text'],
    ['document', 'text'], ['doc', 'text'], ['docs', 'text'], ['code', 'text'], ['json', 'text'],
    ['csv', 'text'], ['html', 'text'], ['svg', 'text'], ['whiteboard', 'text'], ['data', 'text'],
    ['data snapshot', 'text'], ['search result set', 'text'], ['marketing content', 'text'],
    ['research content', 'text'], ['plain text', 'text'], ['plaintext', 'text'], ['report', 'text'], ['component', 'text'],
]);

export interface CollaborationRoomCapabilities {
    RoomKind: ArtifactRoomKind;
    ProtocolVersion: number;
    StructuredRoots: boolean;
    ServerOwnedReview: boolean;
    WorkflowVisualsWritable: boolean;
}

export interface ResolveArtifactRoomKindParams {
    TypeID?: string | null;
    TypeName?: string | null;
    Provider?: IMetadataProvider | null;
    ContextUser?: UserInfo | null;
    ArtifactTypes?: readonly Pick<MJArtifactTypeEntity, 'ID' | 'Name' | 'ParentID'>[];
    ReloadOnMiss?: boolean;
}

export interface ResolveArtifactRoomKindResult {
    Ok: boolean;
    RoomKind?: ArtifactRoomKind;
    LeafTypeName?: string;
    Reason?: string;
}

export interface DecodedUpdateRootAudit {
    InsertedRoots: Set<string>;
    DeletedRoots: Set<string>;
    DeletedItemsInPacketRoots: Set<string>;
    HasUnknownParent: boolean;
}

export interface ValidateIncomingRoomUpdateParams {
    RoomKind: ArtifactRoomKind;
    RoomDoc: Y.Doc;
    HasActiveLocks: boolean;
    CurrentContent: string;
    IncomingUpdateBytes: Uint8Array;
    ActorUserID?: string | null;
    IsOwner: boolean;
    ExtractContent: (doc: Y.Doc) => string;
    AllowLegacyContentMirror?: boolean;
}

export function BuildRoomCapabilities(
    roomKind: ArtifactRoomKind,
    options?: { WorkflowVisualsWritable?: boolean }
): CollaborationRoomCapabilities {
    return {
        RoomKind: roomKind,
        ProtocolVersion: COLLAB_PROTOCOL_VERSION,
        StructuredRoots: roomKind !== 'text',
        ServerOwnedReview: roomKind === 'diagram' || roomKind === 'workflow',
        WorkflowVisualsWritable: roomKind === 'workflow' && options?.WorkflowVisualsWritable !== false,
    };
}

/** Maps an exact trusted artifact type leaf name (or legacy alias) to its {@link ArtifactRoomKind}; fails closed (`null`). */
export function MapArtifactTypeNameToRoomKind(typeName: string | null | undefined): ArtifactRoomKind | null {
    if (typeof typeName !== 'string') return null;
    const normalized = typeName.trim().toLowerCase();
    return normalized ? (ARTIFACT_TYPE_NAME_TO_ROOM_KIND.get(normalized) ?? null) : null;
}

type TypeStub = Pick<MJArtifactTypeEntity, 'ID' | 'Name' | 'ParentID'>;

function safeReadTypeField(item: TypeStub, field: 'ID' | 'Name' | 'ParentID'): string | null | undefined {
    const desc = Object.getOwnPropertyDescriptor(item, field);
    if (desc && 'value' in desc) return desc.value as string | null | undefined;
    try {
        return item[field];
    } catch {
        return null;
    }
}

function indexTypesById(types: readonly TypeStub[]): Map<string, TypeStub> {
    const byId = new Map<string, TypeStub>();
    for (const item of types) {
        const idVal = item ? safeReadTypeField(item, 'ID') : null;
        if (idVal) byId.set(NormalizeUUID(idVal), item);
    }
    return byId;
}

function validateTypeHierarchyNoCycle(leaf: TypeStub, byId: ReadonlyMap<string, TypeStub>): string | null {
    const leafName = safeReadTypeField(leaf, 'Name') ?? safeReadTypeField(leaf, 'ID') ?? 'unknown';
    const visited = new Set<string>([NormalizeUUID(safeReadTypeField(leaf, 'ID') ?? '')]);
    let parentId = safeReadTypeField(leaf, 'ParentID');
    let depth = 0;
    while (parentId) {
        if (++depth > MAX_TYPE_HIERARCHY_DEPTH) return `Artifact type '${leafName}' exceeds maximum parent chain depth.`;
        const normParent = NormalizeUUID(parentId);
        if (visited.has(normParent)) return `Artifact type '${leafName}' has a cyclic parent hierarchy.`;
        visited.add(normParent);
        const parent = byId.get(normParent);
        if (!parent) return `Artifact type '${leafName}' references missing parent type '${parentId}'.`;
        parentId = safeReadTypeField(parent, 'ParentID');
    }
    return null;
}

/** Resolves {@link ArtifactRoomKind} strictly from trusted leaf metadata with single scoped reload on miss (§2.4.1). */
export async function ResolveArtifactRoomKind(params: ResolveArtifactRoomKindParams): Promise<ResolveArtifactRoomKindResult> {
    const trimmedTypeId = (params.TypeID ?? '').trim();
    const trimmedTypeName = (params.TypeName ?? '').trim();
    if (trimmedTypeId) {
        let byId = indexTypesById(params.ArtifactTypes ?? ArtifactMetadataEngine.Instance.ArtifactTypes ?? []);
        let found = byId.get(NormalizeUUID(trimmedTypeId));
        if (!found && !params.ArtifactTypes && params.ReloadOnMiss !== false && params.Provider && params.ContextUser) {
            try {
                await ArtifactMetadataEngine.Instance.Config(true, params.ContextUser, params.Provider);
            } catch {
                // Reload failure falls through to fail-closed refusal below.
            }
            byId = indexTypesById(ArtifactMetadataEngine.Instance.ArtifactTypes ?? []);
            found = byId.get(NormalizeUUID(trimmedTypeId));
        }
        if (!found) return { Ok: false, Reason: `Missing trusted artifact type metadata for TypeID '${trimmedTypeId}'.` };
        const cycleErr = validateTypeHierarchyNoCycle(found, byId);
        if (cycleErr) return { Ok: false, Reason: cycleErr };
        const leafName = safeReadTypeField(found, 'Name') ?? '';
        const roomKind = MapArtifactTypeNameToRoomKind(leafName);
        return roomKind
            ? { Ok: true, RoomKind: roomKind, LeafTypeName: leafName }
            : { Ok: false, Reason: `Artifact type '${leafName}' is not mapped to an authorized collaboration room kind.` };
    }
    if (trimmedTypeName) {
        const roomKind = MapArtifactTypeNameToRoomKind(trimmedTypeName);
        return roomKind
            ? { Ok: true, RoomKind: roomKind, LeafTypeName: trimmedTypeName }
            : { Ok: false, Reason: `Artifact type '${trimmedTypeName}' is not mapped to an authorized collaboration room kind.` };
    }
    return { Ok: false, Reason: 'Artifact type metadata is missing; refusing to infer collaboration room kind.' };
}

/** Distinguishes empty host getter handles from genuinely populated shared Yjs roots (§2.4.1). */
export function IsSharedRootPopulated(shared: Y.AbstractType<unknown> | undefined): boolean {
    if (!shared) return false;
    if (shared instanceof Y.Text || shared instanceof Y.Array) return shared.length > 0;
    if (shared instanceof Y.Map) return shared.size > 0;
    for (const item of shared._map.values()) if (!item.deleted) return true;
    for (let cursor = shared._start; cursor; cursor = cursor.right) if (!cursor.deleted) return true;
    return false;
}

export function GetPopulatedDocRoots(doc: Y.Doc): Set<string> {
    const populated = new Set<string>();
    for (const [name, shared] of doc.share.entries()) if (IsSharedRootPopulated(shared)) populated.add(name);
    return populated;
}

export function IsProtectedServerRootForClient(roomKind: ArtifactRoomKind, rootName: string): boolean {
    if (rootName === COLLAB_META_ROOT || rootName === COLLAB_COMMENTS_ROOT) return true;
    return rootName === COLLAB_SUGGESTIONS_ROOT && (roomKind === 'diagram' || roomKind === 'workflow');
}

export function IsClientWritableRootForKind(roomKind: ArtifactRoomKind, rootName: string, allowLegacyMirror = false): boolean {
    if (IsProtectedServerRootForClient(roomKind, rootName)) return false;
    if (rootName === COLLAB_SUGGESTIONS_ROOT) return roomKind === 'text' || roomKind === 'deck' || roomKind === 'workbook';
    if (ROOM_KIND_ALLOWED_CONTENT_ROOTS[roomKind].has(rootName)) return true;
    return allowLegacyMirror && rootName === 'content' && (roomKind === 'deck' || roomKind === 'workbook');
}

function resolveRootNameForType(doc: Y.Doc, target: object | string | null): string | null {
    if (typeof target === 'string') return target;
    if (!target || typeof target !== 'object') return null;
    let current: Y.AbstractType<unknown> | null = target instanceof Y.AbstractType ? target : null;
    for (let guard = 0; current && current._item && guard < 64; guard++) {
        const parent = current._item.parent;
        if (typeof parent === 'string') return parent;
        current = parent instanceof Y.AbstractType ? parent : null;
    }
    if (current) {
        for (const [rootName, shared] of doc.share.entries()) if (shared === current) return rootName;
    }
    return null;
}

type DecodedDeleteSet = ReturnType<typeof Y.decodeUpdate>['ds'];

function isIdInDeleteSet(ds: DecodedDeleteSet, client: number, clock: number): boolean {
    const entries = ds.clients.get(client);
    return Boolean(entries?.some((item) => clock >= item.clock && clock < item.clock + item.len));
}

function findItemInDocStore(doc: Y.Doc, clientId: number, clock: number): Y.Item | null {
    const structs = doc.store.clients.get(clientId);
    if (!structs || structs.length === 0) return null;
    let lo = 0;
    let hi = structs.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const s = structs[mid]!;
        if (clock < s.id.clock) hi = mid - 1;
        else if (clock >= s.id.clock + s.length) lo = mid + 1;
        else return s instanceof Y.Item ? s : null;
    }
    return null;
}

function findDeletedRangeRoots(beforeDoc: Y.Doc, probeDoc: Y.Doc, clientId: number, startClock: number, len: number): Set<string> {
    const roots = new Set<string>();
    const endClock = startClock + len;
    const scanDoc = (targetDoc: Y.Doc): void => {
        for (const s of targetDoc.store.clients.get(clientId) ?? []) {
            if (!(s instanceof Y.Item)) continue;
            if (s.id.clock + s.length <= startClock) continue;
            if (s.id.clock >= endClock) break;
            const rootName = resolveRootNameForType(targetDoc, s.parent);
            if (rootName) roots.add(rootName);
        }
    };
    scanDoc(beforeDoc);
    if (roots.size === 0) scanDoc(probeDoc);
    return roots;
}

/** Audits every struct and delete-set entry in an incoming Yjs update against `beforeDoc` and `probeDoc` (§2.4.1). */
export function AuditDecodedUpdateRoots(
    decodedUpdate: ReturnType<typeof Y.decodeUpdate>,
    beforeDoc: Y.Doc,
    probeDoc: Y.Doc,
    serverStateVector: Map<number, number>
): DecodedUpdateRootAudit {
    const insertedRoots = new Set<string>();
    const deletedRoots = new Set<string>();
    const deletedItemsInPacketRoots = new Set<string>();
    let hasUnknownParent = false;

    for (const struct of decodedUpdate.structs) {
        if (!(struct instanceof Y.Item)) continue;
        if (struct.id.clock + struct.length <= (serverStateVector.get(struct.id.client) ?? 0)) continue;
        const rawParent = struct.parent as object | string | null;
        let rootName = typeof rawParent === 'string' ? rawParent : null;
        if (!rootName) {
            const probeItem = findItemInDocStore(probeDoc, struct.id.client, struct.id.clock);
            if (probeItem) rootName = resolveRootNameForType(probeDoc, probeItem.parent);
        }
        if (rootName) {
            insertedRoots.add(rootName);
            if (isIdInDeleteSet(decodedUpdate.ds, struct.id.client, struct.id.clock)) deletedItemsInPacketRoots.add(rootName);
        } else {
            hasUnknownParent = true;
        }
    }
    for (const [clientId, ranges] of decodedUpdate.ds.clients.entries()) {
        for (const range of ranges) {
            for (const rootName of findDeletedRangeRoots(beforeDoc, probeDoc, clientId, range.clock, range.len)) {
                deletedRoots.add(rootName);
            }
        }
    }
    return { InsertedRoots: insertedRoots, DeletedRoots: deletedRoots, DeletedItemsInPacketRoots: deletedItemsInPacketRoots, HasUnknownParent: hasUnknownParent };
}

function validateWorkflowDraftYDoc(doc: Y.Doc, content: string): { Valid: boolean; Reason?: string } {
    const wfRoot = doc.share.get(WORKFLOW_DRAFT_MAP);
    if (!wfRoot || !IsSharedRootPopulated(wfRoot)) return { Valid: false, Reason: 'Write rejected: Workflow draft root cannot be empty.' };
    const wfMap = doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP);
    const agentEntry = wfMap.get('Agent');
    const typeCfg = agentEntry instanceof Y.Map
        ? agentEntry.get('TypeConfiguration')
        : agentEntry && typeof agentEntry === 'object' && !Array.isArray(agentEntry)
          ? (agentEntry as Record<string, unknown>)['TypeConfiguration']
          : undefined;
    if (typeCfg instanceof Y.AbstractType || (typeCfg !== undefined && typeCfg !== null && typeof typeCfg !== 'string')) {
        return { Valid: false, Reason: 'Write rejected: Agent.TypeConfiguration must remain a string or null, never a Y.Map.' };
    }
    const readContent = ReadWorkflowDraftMap(wfMap);
    if (readContent === null || ParseWorkflowDraftContent(readContent) === null || ParseWorkflowDraftContent(content) === null) {
        return { Valid: false, Reason: 'Write rejected: invalid Workflow draft.' };
    }
    return { Valid: true };
}

/** Validates the complete post-update state of a Yjs room against its trusted leaf {@link ArtifactRoomKind} (§2.4.1). */
export function ValidateRoomDocStateForKind(
    rawRoomKind: ArtifactRoomKind | undefined,
    doc: Y.Doc,
    serializedContent: string,
    options?: { AllowLegacyContentMirror?: boolean }
): { Valid: boolean; Reason?: string } {
    const roomKind: ArtifactRoomKind = rawRoomKind ?? 'text';
    const allowedContent = ROOM_KIND_ALLOWED_CONTENT_ROOTS[roomKind];
    const allowLegacyMirror = options?.AllowLegacyContentMirror === true;

    for (const rootName of GetPopulatedDocRoots(doc)) {
        if (rootName === COLLAB_META_ROOT || rootName === COLLAB_SUGGESTIONS_ROOT || rootName === COLLAB_COMMENTS_ROOT) continue;
        if (allowedContent.has(rootName)) continue;
        if (allowLegacyMirror && rootName === 'content' && (roomKind === 'deck' || roomKind === 'workbook')) continue;
        return {
            Valid: false,
            Reason: ALL_KNOWN_CONTENT_ROOTS.has(rootName)
                ? `Write rejected: mixed schema root '${rootName}' is forbidden in '${roomKind}' rooms.`
                : `Write rejected: unknown Yjs root '${rootName}' is forbidden in '${roomKind}' rooms.`,
        };
    }

    if (roomKind === 'workflow') return validateWorkflowDraftYDoc(doc, serializedContent);
    if (roomKind === 'diagram') {
        const check = ValidateDiagramCrdt(doc);
        return check.Valid ? { Valid: true } : { Valid: false, Reason: `Write rejected: invalid Diagram CRDT state (${check.Errors[0] ?? 'validation failed'}).` };
    }
    if (roomKind === 'workbook') {
        if (doc.getMap('worksheetsById').size > MAX_IMPORT_SHEETS) return { Valid: false, Reason: `Spreadsheet rejected: workbook exceeds maximum sheet limit (${MAX_IMPORT_SHEETS}).` };
        if (doc.getMap('sheetCellsByCoord').size > MAX_IMPORT_WORKBOOK_CELLS) return { Valid: false, Reason: `Spreadsheet rejected: workbook exceeds maximum cell limit (${MAX_IMPORT_WORKBOOK_CELLS}).` };
    }
    if (roomKind === 'deck' && SlideDeckEngine.Instance.HasStructuredDeck(doc)) {
        try {
            SlideDeckEngine.Instance.SerializeCollaborativeDeck(doc);
        } catch (err) {
            return { Valid: false, Reason: `Write rejected: invalid Slide Deck CRDT state (${err instanceof Error ? err.message : String(err)}).` };
        }
    }
    return { Valid: true };
}

function snapshotProtectedRootJson(doc: Y.Doc, rootName: string): string {
    const shared = doc.share.get(rootName);
    if (!shared || !IsSharedRootPopulated(shared)) return '{}';
    if (shared instanceof Y.Map) return JSON.stringify(shared.toJSON());
    if (shared instanceof Y.Text) return JSON.stringify(shared.toString());
    if (shared instanceof Y.Array) return JSON.stringify(shared.toArray());
    return JSON.stringify(doc.getMap(rootName).toJSON());
}

function checkTextAdditiveFastPath(
    decodedUpdate: ReturnType<typeof Y.decodeUpdate>,
    serverStateVector: Map<number, number>
): boolean {
    const expectedNext = new Map<number, number>(serverStateVector);
    for (const struct of decodedUpdate.structs) {
        if (!(struct instanceof Y.Item) || (struct.parent as object | string | null) !== 'content') return false;
        if (struct.content instanceof Y.ContentString && /[<>{}]|mj-lock|--/i.test(struct.content.str)) return false;
        const expected = expectedNext.get(struct.id.client) ?? 0;
        if (struct.id.clock > expected) return false;
        if (struct.id.clock + struct.length > expected) expectedNext.set(struct.id.client, struct.id.clock + struct.length);
    }
    return true;
}

/**
 * Validates an untrusted client Yjs update using the unlocked additive text-only fast path
 * (`RoomKind === 'text'` exclusively) or a cloned-probe validation for all other paths (§2.4.1).
 */
export function ValidateIncomingRoomUpdate(params: ValidateIncomingRoomUpdateParams): { Allowed: boolean; Reason?: string } {
    const roomKind: ArtifactRoomKind = params.RoomKind ?? 'text';
    if (params.IncomingUpdateBytes.byteLength === 0) return { Allowed: true };

    const beforeMeta = snapshotProtectedRootJson(params.RoomDoc, COLLAB_META_ROOT);
    const beforeComments = snapshotProtectedRootJson(params.RoomDoc, COLLAB_COMMENTS_ROOT);
    const beforeSuggestions =
        roomKind === 'diagram' || roomKind === 'workflow' ? snapshotProtectedRootJson(params.RoomDoc, COLLAB_SUGGESTIONS_ROOT) : null;

    const probeDoc = new Y.Doc();
    try {
        const decodedUpdate = Y.decodeUpdate(params.IncomingUpdateBytes);
        const serverSv = Y.decodeStateVector(Y.encodeStateVector(params.RoomDoc));

        for (const struct of decodedUpdate.structs) {
            if (!(struct instanceof Y.Item) || struct.id.clock + struct.length <= (serverSv.get(struct.id.client) ?? 0)) continue;
            const rawParent = struct.parent as object | string | null;
            if (typeof rawParent === 'string') {
                if (IsProtectedServerRootForClient(roomKind, rawParent)) {
                    return {
                        Allowed: false,
                        Reason:
                            rawParent === COLLAB_META_ROOT
                                ? "Forbidden: clients cannot mutate server collaboration metadata ('meta')."
                                : `Forbidden: clients cannot mutate server-owned '${rawParent}' root.`,
                    };
                }
                if (!IsClientWritableRootForKind(roomKind, rawParent, params.AllowLegacyContentMirror === true)) {
                    return { Allowed: false, Reason: `Write rejected: foreign root '${rawParent}' is not permitted in '${roomKind}' rooms.` };
                }
            }
        }

        // Unlocked additive fast path is STRICTLY exclusive to `RoomKind === 'text'` (§2.4.1).
        if (
            roomKind === 'text' &&
            decodedUpdate.ds.clients.size === 0 &&
            !params.HasActiveLocks &&
            !params.CurrentContent.trimStart().startsWith('{') &&
            checkTextAdditiveFastPath(decodedUpdate, serverSv)
        ) {
            return { Allowed: true };
        }

        Y.applyUpdate(probeDoc, Y.encodeStateAsUpdate(params.RoomDoc));
        const probeStore = probeDoc.store as { pendingStructs: { missing: Map<number, number>; update: Uint8Array } | null; pendingDs: Uint8Array | null };
        const beforePendingLen = probeStore.pendingStructs?.update?.byteLength ?? 0;
        const beforePendingDsLen = probeStore.pendingDs?.byteLength ?? 0;
        const beforeMissing = new Map<number, number>(probeStore.pendingStructs?.missing ?? []);

        Y.applyUpdate(probeDoc, params.IncomingUpdateBytes);

        const afterPendingLen = probeStore.pendingStructs?.update?.byteLength ?? 0;
        const afterPendingDsLen = probeStore.pendingDs?.byteLength ?? 0;
        const introducedMissing = Array.from(probeStore.pendingStructs?.missing?.entries() ?? []).some(
            ([cid, clk]) => beforeMissing.get(cid) !== clk
        );
        if (afterPendingLen > beforePendingLen || afterPendingDsLen > beforePendingDsLen || introducedMissing) {
            return { Allowed: false, Reason: 'Write rejected: incomplete out-of-order Yjs update cannot be validated.' };
        }

        const rootAudit = AuditDecodedUpdateRoots(decodedUpdate, params.RoomDoc, probeDoc, serverSv);
        if (rootAudit.HasUnknownParent) {
            return { Allowed: false, Reason: 'Write rejected: incoming update contains struct with unresolved parent root.' };
        }
        for (const root of [...rootAudit.InsertedRoots, ...rootAudit.DeletedRoots, ...rootAudit.DeletedItemsInPacketRoots]) {
            if (IsProtectedServerRootForClient(roomKind, root)) {
                return {
                    Allowed: false,
                    Reason:
                        root === COLLAB_META_ROOT
                            ? "Forbidden: clients cannot mutate or delete server collaboration metadata ('meta')."
                            : `Forbidden: clients cannot mutate or delete server-owned '${root}' root.`,
                };
            }
            if (!IsClientWritableRootForKind(roomKind, root, params.AllowLegacyContentMirror === true)) {
                return { Allowed: false, Reason: `Write rejected: foreign root '${root}' is not permitted in '${roomKind}' rooms.` };
            }
        }

        if (snapshotProtectedRootJson(probeDoc, COLLAB_META_ROOT) !== beforeMeta) {
            return { Allowed: false, Reason: 'Forbidden: clients cannot mutate server collaboration metadata.' };
        }
        if (snapshotProtectedRootJson(probeDoc, COLLAB_COMMENTS_ROOT) !== beforeComments) {
            return { Allowed: false, Reason: 'Forbidden: clients cannot mutate server comment invalidation signals.' };
        }
        if (beforeSuggestions !== null && snapshotProtectedRootJson(probeDoc, COLLAB_SUGGESTIONS_ROOT) !== beforeSuggestions) {
            return { Allowed: false, Reason: `Forbidden: clients cannot directly mutate server-owned suggestions in '${roomKind}' rooms.` };
        }

        if (roomKind === 'workbook') {
            if (probeDoc.getMap('worksheetsById').size > MAX_IMPORT_SHEETS) return { Allowed: false, Reason: `Spreadsheet rejected: workbook exceeds maximum sheet limit (${MAX_IMPORT_SHEETS}).` };
            if (probeDoc.getMap('sheetCellsByCoord').size > MAX_IMPORT_WORKBOOK_CELLS) return { Allowed: false, Reason: `Spreadsheet rejected: workbook exceeds maximum cell limit (${MAX_IMPORT_WORKBOOK_CELLS}).` };
        }

        const nextContent = params.ExtractContent(probeDoc);
        const stateCheck = ValidateRoomDocStateForKind(roomKind, probeDoc, nextContent, { AllowLegacyContentMirror: params.AllowLegacyContentMirror });
        if (!stateCheck.Valid) return { Allowed: false, Reason: stateCheck.Reason ?? `Write rejected: invalid '${roomKind}' room state.` };

        return roomKind === 'diagram'
            ? ValidateDiagramMutationAgainstLocks(params.CurrentContent, nextContent, params.ActorUserID, params.IsOwner)
            : ValidateArtifactContentMutationAgainstLocks(params.CurrentContent, nextContent, params.ActorUserID, params.IsOwner);
    } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        return {
            Allowed: false,
            Reason: msg.startsWith('Write rejected:') || msg.startsWith('Spreadsheet rejected:')
                ? msg
                : 'Write rejected: unable to verify room schema and lock permissions.',
        };
    } finally {
        probeDoc.destroy();
    }
}

export function AreRoomArtifactIdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    return UUIDsEqual(a, b);
}
