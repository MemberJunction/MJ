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
    CanonicalDiagramJsonStringify,
    DIAGRAM_CONTENT_ROOT_NAMES,
    ValidateDiagramCrdt,
    ValidateDiagramMutationAgainstLocks,
} from '@memberjunction/artifacts-core';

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
const MAX_PARENT_LINEAGE_DEPTH = 64; // Bounds recursive parent/origin walks over deleted/GC'd Yjs structs
export const COLLAB_PROTOCOL_VERSION = 2; // Protocol revision 2 introduces leaf RoomKind and structured Diagram/Workflow capabilities

const ARTIFACT_TYPE_NAME_TO_ROOM_KIND: ReadonlyMap<string, ArtifactRoomKind> = new Map<string, ArtifactRoomKind>([
    ['diagram', 'diagram'],
    ['workflow', 'workflow'],
    ['presentation', 'deck'], ['presentation deck', 'deck'], ['slide deck', 'deck'],
    ['slidedeck', 'deck'], ['slide presentation', 'deck'], ['slides', 'deck'], ['slide-deck', 'deck'], ['deck', 'deck'],
    ['excel spreadsheet', 'workbook'], ['spreadsheet', 'workbook'], ['workbook', 'workbook'], ['sheet', 'workbook'], ['sheets', 'workbook'],
    ['markdown', 'text'], ['markdown document', 'text'], ['word document', 'text'], ['text', 'text'],
    ['document', 'text'], ['doc', 'text'], ['docs', 'text'], ['code', 'text'], ['json', 'text'],
    ['csv', 'text'], ['html', 'text'], ['svg', 'text'], ['svg image', 'text'], ['whiteboard', 'text'], ['data', 'text'],
    ['data snapshot', 'text'], ['search result set', 'text'], ['marketing content', 'text'],
    ['research content', 'text'], ['plain text', 'text'], ['plaintext', 'text'], ['generic text', 'text'],
    ['report', 'text'], ['component', 'text'],
    ['python', 'text'], ['css', 'text'], ['xml', 'text'], ['c#', 'text'], ['java', 'text'],
    ['sql', 'text'], ['typescript', 'text'], ['javascript', 'text'],
    ['ml experiment results', 'text'], ['video production', 'text'],
    ['media', 'text'], ['image production', 'text'], ['audio production', 'text'], ['chart', 'text'],
]);

const TEXT_BACKED_APPLICATION_MIMES: ReadonlySet<string> = new Set<string>([
    'application/json', 'application/xml', 'application/sql', 'application/javascript',
    'application/typescript', 'application/ecmascript', 'application/yaml', 'application/x-yaml',
    'application/toml', 'application/graphql', 'application/x-python', 'application/x-sh',
]);

const BINARY_APPLICATION_MIMES: ReadonlySet<string> = new Set<string>([
    'application/octet-stream', 'application/pdf', 'application/zip', 'application/gzip',
    'application/x-tar', 'application/x-bzip2', 'application/x-7z-compressed',
    'application/x-rar-compressed', 'application/wasm',
]);

export type ArtifactTypeMetadataLike = Pick<MJArtifactTypeEntity, 'ID' | 'Name' | 'ParentID'> &
    Partial<Pick<MJArtifactTypeEntity, 'ContentType' | 'ContentCategory' | 'IsEnabled'>>;

export interface BuildRoomCapabilitiesOptions {
    WorkflowVisualsWritable?: boolean;
    ClientProtocolVersion?: number | null;
    HasWorkflowVisuals?: boolean;
}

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
    ArtifactTypes?: readonly ArtifactTypeMetadataLike[];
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

function isNonEmptyVisualContainer(value: unknown, key?: string): boolean {
    if (!value) return false;
    if (value instanceof Y.Map) {
        if (key === 'VisualSettings') {
            for (const k of value.keys()) {
                if (k !== 'SchemaVersion') return true;
            }
            return false;
        }
        return value.size > 0;
    }
    if (typeof value === 'object' && !Array.isArray(value)) {
        const keys = Object.keys(value as Record<string, unknown>);
        if (key === 'VisualSettings') {
            return keys.some((k) => k !== 'SchemaVersion');
        }
        return keys.length > 0;
    }
    return false;
}

export function HasWorkflowVisualRoots(contentOrDoc: string | Y.Doc | null | undefined): boolean {
    if (!contentOrDoc) return false;
    if (contentOrDoc instanceof Y.Doc) {
        const wfRoot = contentOrDoc.share.get(WORKFLOW_DRAFT_MAP);
        if (!wfRoot || !IsSharedRootPopulated(wfRoot)) return false;
        const wfMap = contentOrDoc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP);
        for (const key of WORKFLOW_VISUAL_ROOT_KEYS) {
            if (isNonEmptyVisualContainer(wfMap.get(key), key)) return true;
        }
        const readContent = ReadWorkflowDraftMap(wfMap);
        return readContent ? HasWorkflowVisualRoots(readContent) : false;
    }
    const trimmed = contentOrDoc.trim();
    if (!trimmed.startsWith('{')) return false;
    try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        for (const key of WORKFLOW_VISUAL_ROOT_KEYS) {
            if (isNonEmptyVisualContainer(parsed[key], key)) return true;
        }
        const agent = parsed['Agent'];
        if (agent && typeof agent === 'object' && !Array.isArray(agent)) {
            const typeCfg = (agent as Record<string, unknown>)['TypeConfiguration'];
            if (typeof typeCfg === 'string' && typeCfg.trim().startsWith('{')) {
                const parsedCfg = JSON.parse(typeCfg) as Record<string, unknown>;
                if (parsedCfg && typeof parsedCfg === 'object' && isNonEmptyVisualContainer(parsedCfg['diagram'])) {
                    return true;
                }
            }
        }
    } catch {
        return false;
    }
    return false;
}

export function BuildRoomCapabilities(
    roomKind: ArtifactRoomKind,
    options?: BuildRoomCapabilitiesOptions
): CollaborationRoomCapabilities {
    let workflowVisualsWritable = false;
    if (roomKind === 'workflow') {
        if (typeof options?.WorkflowVisualsWritable === 'boolean') {
            workflowVisualsWritable = options.WorkflowVisualsWritable;
        } else if (options?.HasWorkflowVisuals === true) {
            const clientVer = options.ClientProtocolVersion;
            workflowVisualsWritable =
                typeof clientVer === 'number' &&
                Number.isFinite(clientVer) &&
                clientVer >= COLLAB_PROTOCOL_VERSION;
        } else {
            workflowVisualsWritable = true;
        }
    }
    return {
        RoomKind: roomKind,
        ProtocolVersion: COLLAB_PROTOCOL_VERSION,
        StructuredRoots: roomKind !== 'text',
        ServerOwnedReview: roomKind === 'diagram' || roomKind === 'workflow',
        WorkflowVisualsWritable: workflowVisualsWritable,
    };
}

/** Maps an exact trusted artifact type leaf name (or legacy alias) to its {@link ArtifactRoomKind}; fails closed (`null`). */
export function MapArtifactTypeNameToRoomKind(typeName: string | null | undefined): ArtifactRoomKind | null {
    if (typeof typeName !== 'string') return null;
    const normalized = typeName.trim().toLowerCase();
    return normalized ? (ARTIFACT_TYPE_NAME_TO_ROOM_KIND.get(normalized) ?? null) : null;
}

function safeReadTypeField(
    item: ArtifactTypeMetadataLike,
    field: 'ID' | 'Name' | 'ParentID' | 'ContentType' | 'ContentCategory'
): string | null | undefined {
    const desc = Object.getOwnPropertyDescriptor(item, field);
    if (desc && 'value' in desc) return desc.value as string | null | undefined;
    try {
        return item[field] as string | null | undefined;
    } catch {
        return null;
    }
}

function indexTypesById(types: readonly ArtifactTypeMetadataLike[]): Map<string, ArtifactTypeMetadataLike> {
    const byId = new Map<string, ArtifactTypeMetadataLike>();
    for (const item of types) {
        const idVal = item ? safeReadTypeField(item, 'ID') : null;
        if (idVal) byId.set(NormalizeUUID(idVal), item);
    }
    return byId;
}

function findTypeByName(types: readonly ArtifactTypeMetadataLike[], targetName: string): ArtifactTypeMetadataLike | undefined {
    const normalized = targetName.trim().toLowerCase();
    if (!normalized) return undefined;
    for (const item of types) {
        const name = item ? safeReadTypeField(item, 'Name') : null;
        if (typeof name === 'string' && name.trim().toLowerCase() === normalized) return item;
    }
    return undefined;
}

function validateTypeHierarchyNoCycle(
    leaf: ArtifactTypeMetadataLike,
    byId: ReadonlyMap<string, ArtifactTypeMetadataLike>
): string | null {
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

function findProtectedStructuredAncestorName(
    leaf: ArtifactTypeMetadataLike,
    byId: ReadonlyMap<string, ArtifactTypeMetadataLike>
): string | null {
    let parentId = safeReadTypeField(leaf, 'ParentID');
    let depth = 0;
    while (parentId && ++depth <= MAX_TYPE_HIERARCHY_DEPTH) {
        const parent = byId.get(NormalizeUUID(parentId));
        if (!parent) return null;
        const parentName = safeReadTypeField(parent, 'Name') ?? '';
        const parentKind = MapArtifactTypeNameToRoomKind(parentName);
        if (parentKind && parentKind !== 'text') return parentName;
        parentId = safeReadTypeField(parent, 'ParentID');
    }
    return null;
}

function isTextBackedMimeType(rawContentType: string | null | undefined): boolean {
    if (typeof rawContentType !== 'string') return false;
    const mime = rawContentType.split(';')[0]!.trim().toLowerCase();
    if (!mime) return false;
    if (BINARY_APPLICATION_MIMES.has(mime)) return false;
    if (mime.startsWith('audio/') || mime.startsWith('video/') || mime.startsWith('font/')) return false;
    if (mime.startsWith('image/')) return mime === 'image/svg+xml';
    if (mime.startsWith('text/')) return true;
    if (TEXT_BACKED_APPLICATION_MIMES.has(mime)) return true;
    if (mime.startsWith('application/') && (mime.endsWith('+json') || mime.endsWith('+xml'))) return true;
    if (mime.startsWith('application/vnd.mj.') && !/\+(zip|pdf|bin|octet-stream)$/i.test(mime)) return true;
    return false;
}

function resolveRoomKindFromTrustedType(
    found: ArtifactTypeMetadataLike,
    byId: ReadonlyMap<string, ArtifactTypeMetadataLike>
): ResolveArtifactRoomKindResult {
    const cycleErr = validateTypeHierarchyNoCycle(found, byId);
    if (cycleErr) return { Ok: false, Reason: cycleErr };
    const leafName = safeReadTypeField(found, 'Name') ?? '';
    const explicitKind = MapArtifactTypeNameToRoomKind(leafName);
    if (explicitKind) return { Ok: true, RoomKind: explicitKind, LeafTypeName: leafName };

    const protectedAncestor = findProtectedStructuredAncestorName(found, byId);
    if (protectedAncestor) {
        return {
            Ok: false,
            Reason: `Artifact type '${leafName}' is an unregistered descendant of protected structured type '${protectedAncestor}'.`,
        };
    }
    const category = safeReadTypeField(found, 'ContentCategory')?.trim().toLowerCase();
    if (category === 'file') {
        return { Ok: false, Reason: `File-backed artifact type '${leafName}' is not supported for text collaboration rooms.` };
    }
    const contentType = safeReadTypeField(found, 'ContentType');
    const trimmedContentType = typeof contentType === 'string' ? contentType.trim() : '';
    if (trimmedContentType) {
        if (isTextBackedMimeType(trimmedContentType)) {
            return { Ok: true, RoomKind: 'text', LeafTypeName: leafName };
        }
        return { Ok: false, Reason: `Artifact type '${leafName}' has non-text content type '${trimmedContentType}'.` };
    }
    if (category === 'text') {
        return { Ok: true, RoomKind: 'text', LeafTypeName: leafName };
    }
    return { Ok: false, Reason: `Artifact type '${leafName}' is not mapped to an authorized collaboration room kind.` };
}

/** Resolves {@link ArtifactRoomKind} strictly from trusted leaf metadata with single scoped reload on miss (§2.4.1). */
export async function ResolveArtifactRoomKind(params: ResolveArtifactRoomKindParams): Promise<ResolveArtifactRoomKindResult> {
    const trimmedTypeId = (params.TypeID ?? '').trim();
    const trimmedTypeName = (params.TypeName ?? '').trim();
    if (trimmedTypeId) {
        let types: readonly ArtifactTypeMetadataLike[] = params.ArtifactTypes ?? ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
        let byId = indexTypesById(types);
        let found = byId.get(NormalizeUUID(trimmedTypeId));
        if (!found && !params.ArtifactTypes && params.ReloadOnMiss !== false && params.Provider && params.ContextUser) {
            try {
                await ArtifactMetadataEngine.Instance.Config(true, params.ContextUser, params.Provider);
            } catch {
                // Reload failure falls through to fail-closed refusal below.
            }
            types = ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
            byId = indexTypesById(types);
            found = byId.get(NormalizeUUID(trimmedTypeId));
        }
        if (!found) return { Ok: false, Reason: `Missing trusted artifact type metadata for TypeID '${trimmedTypeId}'.` };
        return resolveRoomKindFromTrustedType(found, byId);
    }
    if (trimmedTypeName) {
        const roomKind = MapArtifactTypeNameToRoomKind(trimmedTypeName);
        if (roomKind) return { Ok: true, RoomKind: roomKind, LeafTypeName: trimmedTypeName };
        let types: readonly ArtifactTypeMetadataLike[] = params.ArtifactTypes ?? ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
        let found = findTypeByName(types, trimmedTypeName);
        if (!found && !params.ArtifactTypes && params.ReloadOnMiss !== false && params.Provider && params.ContextUser) {
            try {
                await ArtifactMetadataEngine.Instance.Config(true, params.ContextUser, params.Provider);
            } catch {
                // Reload failure falls through to fail-closed refusal below.
            }
            types = ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
            found = findTypeByName(types, trimmedTypeName);
        }
        if (found) return resolveRoomKindFromTrustedType(found, indexTypesById(types));
        return { Ok: false, Reason: `Artifact type '${trimmedTypeName}' is not mapped to an authorized collaboration room kind.` };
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

function rangeOverlapsDeleteSet(ds: DecodedDeleteSet, client: number, startClock: number, endClock: number): boolean {
    const entries = ds.clients.get(client);
    return Boolean(entries?.some((item) => item.clock < endClock && item.clock + item.len > startClock));
}

function findStructInDocStore(doc: Y.Doc, clientId: number, clock: number): Y.AbstractStruct | null {
    const structs = doc.store.clients.get(clientId);
    if (!structs || structs.length === 0) return null;
    let lo = 0;
    let hi = structs.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const s = structs[mid]!;
        if (clock < s.id.clock) hi = mid - 1;
        else if (clock >= s.id.clock + s.length) lo = mid + 1;
        else return s;
    }
    return null;
}

function findItemInDocStore(doc: Y.Doc, clientId: number, clock: number): Y.Item | null {
    const s = findStructInDocStore(doc, clientId, clock);
    return s instanceof Y.Item ? s : null;
}

function indexDecodedItemsByClient(structs: readonly Y.AbstractStruct[]): Map<number, Y.Item[]> {
    const byClient = new Map<number, Y.Item[]>();
    for (const s of structs) {
        if (!(s instanceof Y.Item)) continue;
        let list = byClient.get(s.id.client);
        if (!list) {
            list = [];
            byClient.set(s.id.client, list);
        }
        list.push(s);
    }
    for (const list of byClient.values()) {
        list.sort((a, b) => a.id.clock - b.id.clock);
    }
    return byClient;
}

function findDecodedItemCoveringId(
    byClient: ReadonlyMap<number, readonly Y.Item[]>,
    id: Y.ID
): Y.Item | null {
    const list = byClient.get(id.client);
    if (!list || list.length === 0) return null;
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const s = list[mid]!;
        if (id.clock < s.id.clock) hi = mid - 1;
        else if (id.clock >= s.id.clock + s.length) lo = mid + 1;
        else return s;
    }
    return null;
}

type DeletedStructLineageResult =
    | { Kind: 'root'; RootName: string }
    | { Kind: 'collected-in-before' }
    | { Kind: 'unknown' };

/**
 * Traces a newly integrated struct that landed as `Y.GC` in `probeDoc` (which has `gc: false`)
 * back to `beforeDoc` so legitimate concurrent edits against a parent/sibling already deleted or
 * garbage-collected in the room are resolved cleanly, while forged unknown parents, raw fabricated
 * `Y.GC` parents, live non-container targets, and protected/foreign roots are still caught (F-2).
 */
function resolveDeletedOrCollectedStructLineage(
    current: Y.Item,
    decodedItemsByClient: ReadonlyMap<number, readonly Y.Item[]>,
    beforeDoc: Y.Doc,
    visited: Set<string>
): DeletedStructLineageResult {
    const visitKey = `${current.id.client}:${current.id.clock}`;
    if (visited.has(visitKey) || visited.size >= MAX_PARENT_LINEAGE_DEPTH) {
        return { Kind: 'unknown' };
    }
    visited.add(visitKey);

    if (typeof current.parent === 'string') {
        return { Kind: 'root', RootName: current.parent };
    }

    const inspectRef = (refId: Y.ID): DeletedStructLineageResult => {
        const beforeStruct = findStructInDocStore(beforeDoc, refId.client, refId.clock);
        if (beforeStruct instanceof Y.GC) {
            return { Kind: 'collected-in-before' };
        }
        if (beforeStruct instanceof Y.Item) {
            if (!beforeStruct.deleted) {
                return { Kind: 'unknown' };
            }
            const beforeRoot = resolveRootNameForType(beforeDoc, beforeStruct.parent);
            return beforeRoot ? { Kind: 'root', RootName: beforeRoot } : { Kind: 'unknown' };
        }
        // Absent (or Y.Skip) in beforeDoc: may reference an earlier Y.Item in the same packet (e.g. grandchild map).
        // Deliberately ignores raw Y.GC structs fabricated inside the incoming update.
        const inPacket = findDecodedItemCoveringId(decodedItemsByClient, refId);
        if (!inPacket) {
            return { Kind: 'unknown' };
        }
        return resolveDeletedOrCollectedStructLineage(inPacket, decodedItemsByClient, beforeDoc, visited);
    };

    if (current.parent instanceof Y.ID) {
        return inspectRef(current.parent);
    }

    // No explicit parent on the decoded Item: Yjs resolves parent from `origin` / `rightOrigin`.
    const originId = current.origin;
    const rightOriginId = current.rightOrigin;
    if (!originId && !rightOriginId) {
        return { Kind: 'unknown' };
    }

    const originRes = originId ? inspectRef(originId) : null;
    const rightRes = rightOriginId ? inspectRef(rightOriginId) : null;
    if (originRes?.Kind === 'unknown' || rightRes?.Kind === 'unknown') {
        return { Kind: 'unknown' };
    }
    if (originRes?.Kind === 'root' && rightRes?.Kind === 'root') {
        return originRes.RootName === rightRes.RootName ? originRes : { Kind: 'unknown' };
    }
    if (originRes?.Kind === 'root') return originRes;
    if (rightRes?.Kind === 'root') return rightRes;
    if (originRes?.Kind === 'collected-in-before' || rightRes?.Kind === 'collected-in-before') {
        return { Kind: 'collected-in-before' };
    }
    return { Kind: 'unknown' };
}

function findFirstStructIndexAtOrAfter(structs: readonly Y.AbstractStruct[], startClock: number): number {
    let lo = 0;
    let hi = structs.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const s = structs[mid]!;
        if (s.id.clock + s.length <= startClock) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/**
 * Resolves roots affected ONLY by deletions that are NEW relative to `beforeDoc` (F-1).
 * Echoed tombstones in a reconnecting client's `SyncStep2` whose items are already `deleted`
 * or `Y.GC` in `beforeDoc` are skipped; partially deleted ranges are split so live protected
 * items and same-packet insert+delete items are still rejected.
 */
function findNewDeletedRangeRoots(
    beforeDoc: Y.Doc,
    probeDoc: Y.Doc,
    clientId: number,
    startClock: number,
    len: number
): { Roots: Set<string>; HasUnknownParent: boolean } {
    const roots = new Set<string>();
    let hasUnknownParent = false;
    const endClock = startClock + len;
    if (len <= 0) return { Roots: roots, HasUnknownParent: false };

    const uncovered: Array<{ start: number; end: number }> = [];
    const beforeStructs = beforeDoc.store.clients.get(clientId) ?? [];
    let cursor = startClock;
    for (let i = findFirstStructIndexAtOrAfter(beforeStructs, startClock); i < beforeStructs.length; i++) {
        const s = beforeStructs[i]!;
        if (s.id.clock >= endClock) break;
        const segStart = Math.max(cursor, s.id.clock);
        const segEnd = Math.min(endClock, s.id.clock + s.length);
        if (segStart > cursor) uncovered.push({ start: cursor, end: segStart });

        if (s instanceof Y.GC) {
            // Already deleted and garbage-collected in beforeDoc -> echoed tombstone
        } else if (s instanceof Y.Item) {
            if (!s.deleted) {
                let rootName = resolveRootNameForType(beforeDoc, s.parent);
                if (!rootName) {
                    const probeItem = findItemInDocStore(probeDoc, clientId, segStart);
                    if (probeItem) rootName = resolveRootNameForType(probeDoc, probeItem.parent);
                }
                if (rootName) roots.add(rootName);
                else hasUnknownParent = true;
            }
        } else {
            // Y.Skip (absent in beforeDoc) -> inspect probeDoc for newly inserted items
            uncovered.push({ start: segStart, end: segEnd });
        }
        cursor = Math.max(cursor, segEnd);
    }
    if (cursor < endClock) uncovered.push({ start: cursor, end: endClock });

    if (uncovered.length > 0) {
        const probeStructs = probeDoc.store.clients.get(clientId) ?? [];
        for (const range of uncovered) {
            for (let i = findFirstStructIndexAtOrAfter(probeStructs, range.start); i < probeStructs.length; i++) {
                const s = probeStructs[i]!;
                if (s.id.clock >= range.end) break;
                if (!(s instanceof Y.Item)) continue;
                const rootName = resolveRootNameForType(probeDoc, s.parent);
                if (rootName) roots.add(rootName);
                else hasUnknownParent = true;
            }
        }
    }
    return { Roots: roots, HasUnknownParent: hasUnknownParent };
}

/** Audits every struct and new delete-set entry in an incoming Yjs update against `beforeDoc` and `probeDoc` (§2.4.1). */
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
    let decodedItemsByClient: Map<number, Y.Item[]> | null = null;

    for (const struct of decodedUpdate.structs) {
        if (!(struct instanceof Y.Item)) continue;
        const svClock = serverStateVector.get(struct.id.client) ?? 0;
        const structEnd = struct.id.clock + struct.length;
        if (structEnd <= svClock) continue;
        const newStartClock = Math.max(struct.id.clock, svClock);
        const rawParent = struct.parent as object | string | null;
        let rootName = typeof rawParent === 'string' ? rawParent : null;
        if (!rootName) {
            const probeItem = findItemInDocStore(probeDoc, struct.id.client, newStartClock);
            if (probeItem) rootName = resolveRootNameForType(probeDoc, probeItem.parent);
        }
        if (rootName) {
            insertedRoots.add(rootName);
            if (rangeOverlapsDeleteSet(decodedUpdate.ds, struct.id.client, newStartClock, structEnd)) {
                deletedItemsInPacketRoots.add(rootName);
            }
        } else {
            const probeStruct = findStructInDocStore(probeDoc, struct.id.client, newStartClock);
            if (probeStruct instanceof Y.GC) {
                decodedItemsByClient ??= indexDecodedItemsByClient(decodedUpdate.structs);
                const lineage = resolveDeletedOrCollectedStructLineage(
                    struct,
                    decodedItemsByClient,
                    beforeDoc,
                    new Set<string>()
                );
                if (lineage.Kind === 'root') {
                    insertedRoots.add(lineage.RootName);
                    if (rangeOverlapsDeleteSet(decodedUpdate.ds, struct.id.client, newStartClock, structEnd)) {
                        deletedItemsInPacketRoots.add(lineage.RootName);
                    }
                } else if (lineage.Kind === 'collected-in-before') {
                    // Concurrent edit targeting an element whose container was already deleted and
                    // garbage-collected in beforeDoc integrates as an inert Y.GC no-op (F-2).
                } else {
                    hasUnknownParent = true;
                }
            } else {
                hasUnknownParent = true;
            }
        }
    }
    for (const [clientId, ranges] of decodedUpdate.ds.clients.entries()) {
        for (const range of ranges) {
            const rangeAudit = findNewDeletedRangeRoots(beforeDoc, probeDoc, clientId, range.clock, range.len);
            if (rangeAudit.HasUnknownParent) hasUnknownParent = true;
            for (const rootName of rangeAudit.Roots) {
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
    if (shared instanceof Y.Map) return CanonicalDiagramJsonStringify(shared.toJSON());
    if (shared instanceof Y.Text) return CanonicalDiagramJsonStringify(shared.toString());
    if (shared instanceof Y.Array) return CanonicalDiagramJsonStringify(shared.toArray());
    return CanonicalDiagramJsonStringify(doc.getMap(rootName).toJSON());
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

    const probeDoc = new Y.Doc({ gc: false });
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
                    return { Allowed: false, Reason: rawParent.startsWith('media') ? `Write rejected: foreign root '${rawParent}' is not permitted in non-Media '${roomKind}' rooms.` : `Write rejected: foreign root '${rawParent}' is not permitted in '${roomKind}' rooms.` };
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
                return { Allowed: false, Reason: root.startsWith('media') ? `Write rejected: foreign root '${root}' is not permitted in non-Media '${roomKind}' rooms.` : `Write rejected: foreign root '${root}' is not permitted in '${roomKind}' rooms.` };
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
