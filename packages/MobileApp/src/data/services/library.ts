/**
 * @fileoverview Mobile Library data service backed by real MJ entities:
 * - `MJ: Projects` + `MJ: Project Record Links` + `MJ: Resource Permissions` (hierarchical projects,
 *   shared projects, subprojects & caller-verified linked items)
 * - `MJ: Artifacts` + `MJ: Conversation Artifacts` (via `LoadRecentArtifacts`)
 * - `MJ: Collections` + `MJ: Collection Artifacts` + `MJ: Collection Permissions` (owned & shared
 *   collections preserving exact `ArtifactVersionID` identity)
 * - `MJ: Files` (uploaded workspace files)
 *
 * Uses batched `RunView` queries, enforces entity `CanRead` and target-record visibility checks
 * (matching `ProjectHubEngine.verifyReadableTargetTitles()` semantics), propagates errors instead
 * of masquerading failures as empty data, and never fabricates fallback/mock rows.
 */

import { CompositeKey, Metadata, RunView, type EntityInfo, type UserInfo } from '@memberjunction/core';
import { BuildProjectVisibilityFilter, PROJECTS_RESOURCE_TYPE_ID } from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    GroupByUUID,
    IndexByUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import { LoadRecentArtifacts, type RecentArtifactRow } from '@/data/services/artifacts';

/** Maximum projects loaded into the mobile Library tree in one query. */
const MAX_LIBRARY_PROJECTS = 200; // Keeps mobile project list responsive without unbounded full-table hydration

/** Maximum uploaded files loaded in the mobile Library files section. */
const MAX_LIBRARY_FILES = 100; // Bounds mobile file browser list payload size

/** Chunk size for SQL `IN (...)` filters when resolving collection/project links. */
const IN_FILTER_CHUNK_SIZE = 150; // Keeps IN(...) clauses well within SQL Server & PostgreSQL limits

/** Chunk size for composite-PK `OR` filters during target-record visibility verification. */
const COMPOSITE_PK_CHUNK_SIZE = 40; // Bounds multi-column OR predicate length per RunView query

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Active project item displayed in Mobile Library. */
export interface MobileLibraryProject {
    readonly ID: string;
    readonly ParentID: string | null;
    readonly Name: string;
    readonly Description: string | null;
    readonly Color: string | null;
    readonly Icon: string | null;
    readonly IsPersonal: boolean;
    readonly SubprojectCount: number;
    readonly LinkedItemCount: number;
    readonly UpdatedAt: Date | null;
}

/** Native navigation target kind for a linked item inside a Project Hub. */
export type MobileLibraryProjectLinkKind =
    | 'artifact'
    | 'artifact-version'
    | 'user-view'
    | 'query'
    | 'dashboard'
    | 'conversation'
    | 'inbox-thread'
    | 'collection'
    | 'record';

/** One record linked to a Project via `MJ: Project Record Links` or direct `ProjectID`. */
export interface MobileLibraryProjectLink {
    readonly ID: string;
    readonly ProjectID: string;
    readonly EntityID: string;
    readonly EntityName: string;
    readonly EntityDisplayName: string;
    readonly RecordID: string;
    readonly DisplayLabel: string;
    readonly IsPinned: boolean;
    readonly Notes: string | null;
    readonly NavigationKind: MobileLibraryProjectLinkKind;
    /** Parent `MJ: Artifacts.ID` resolved when `NavigationKind === 'artifact-version'`. */
    readonly ResolvedArtifactID?: string | null;
}

/** Detailed snapshot when drilling into a Project in Mobile Library. */
export interface MobileLibraryProjectDetail {
    readonly Project: MobileLibraryProject;
    readonly Subprojects: readonly MobileLibraryProject[];
    readonly Links: readonly MobileLibraryProjectLink[];
}

/** One Collection row in Mobile Library. */
export interface MobileLibraryCollection {
    readonly ID: string;
    readonly ParentID: string | null;
    readonly Name: string;
    readonly Description: string | null;
    readonly Color: string | null;
    readonly Icon: string | null;
    readonly ArtifactCount: number;
    readonly UpdatedAt: Date | null;
}

/**
 * One version-pinned artifact entry inside a Collection (`MJ: Collection Artifacts`).
 * Preserves exact `ArtifactVersionID` so row identity and opening an item always target
 * the saved version rather than collapsing to the latest version.
 */
export interface MobileLibraryCollectionArtifactItem extends RecentArtifactRow {
    readonly ArtifactVersionID: string;
    readonly VersionNumber: number | null;
    readonly VersionName: string | null;
}

/** One uploaded File row in Mobile Library. */
export interface MobileLibraryFileItem {
    readonly ID: string;
    readonly Name: string;
    readonly Description: string | null;
    readonly ContentType: string | null;
    readonly Category: string | null;
    readonly Provider: string | null;
    readonly Status: string;
    readonly UpdatedAt: Date | null;
}

/** Per-section error messages preserved during partial snapshot failures. */
export interface MobileLibrarySectionErrors {
    readonly Projects?: string | null;
    readonly Artifacts?: string | null;
    readonly Collections?: string | null;
    readonly Files?: string | null;
}

/** Combined snapshot loaded by {@link LoadMobileLibrarySnapshot}. */
export interface MobileLibrarySnapshot {
    readonly Projects: readonly MobileLibraryProject[];
    readonly Artifacts: readonly RecentArtifactRow[];
    readonly Collections: readonly MobileLibraryCollection[];
    readonly Files: readonly MobileLibraryFileItem[];
    readonly Errors?: MobileLibrarySectionErrors;
}

interface RawProjectRow {
    readonly ID: string;
    readonly ParentID?: string | null;
    readonly Name?: string | null;
    readonly Description?: string | null;
    readonly Color?: string | null;
    readonly Icon?: string | null;
    readonly OwnerUserID?: string | null;
    readonly __mj_UpdatedAt?: Date | string | null;
}

interface RawProjectLinkRow {
    readonly ID?: string | null;
    readonly ProjectID: string;
    readonly EntityID?: string | null;
    readonly RecordID?: string | null;
    readonly DisplayLabel?: string | null;
    readonly IsPinned?: boolean | null;
    readonly Notes?: string | null;
}

interface RawCollectionRow {
    readonly ID: string;
    readonly ParentID?: string | null;
    readonly Name?: string | null;
    readonly Description?: string | null;
    readonly Color?: string | null;
    readonly Icon?: string | null;
    readonly Sequence?: number | null;
    readonly __mj_UpdatedAt?: Date | string | null;
}

interface RawFileRow {
    readonly ID: string;
    readonly Name?: string | null;
    readonly Description?: string | null;
    readonly ContentType?: string | null;
    readonly Category?: string | null;
    readonly Provider?: string | null;
    readonly Status?: string | null;
    readonly __mj_UpdatedAt?: Date | string | null;
}

interface ResourcePermissionGrantRow {
    readonly ResourceRecordID?: string | null;
    readonly StartSharingAt?: Date | string | null;
    readonly EndSharingAt?: Date | string | null;
}

interface VerifiedLinkEntry<T extends RawProjectLinkRow> {
    readonly Link: T;
    readonly Entity: EntityInfo;
    readonly ResolvedTitle: string;
    readonly NormalizedKey: string;
}

function canReadEntity(entity: EntityInfo | undefined, user: UserInfo | undefined): boolean {
    if (!entity) return false;
    if (!user || typeof entity.GetUserPermisions !== 'function') return true;
    return entity.GetUserPermisions(user).CanRead !== false;
}

function parseOptionalDate(raw: Date | string | null | undefined): Date | null {
    if (!raw) return null;
    const d = raw instanceof Date ? raw : new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
}

function chunkItems<T>(items: readonly T[], size: number = IN_FILTER_CHUNK_SIZE): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        out.push(items.slice(i, i + size));
    }
    return out;
}

function quotedIds(ids: readonly string[]): string {
    return ids.map((id) => `'${EscapeSQLString(id)}'`).join(',');
}

function errorMessageFrom(err: unknown, fallback: string): string {
    if (err instanceof Error && err.message.trim()) return err.message.trim();
    if (typeof err === 'string' && err.trim()) return err.trim();
    return fallback;
}

function extractResourceRecordGuid(raw: string | null | undefined): string | null {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return null;
    const candidate = trimmed.toUpperCase().startsWith('ID|') ? trimmed.slice(3).trim() : trimmed;
    return UUID_PATTERN.test(candidate) ? candidate : null;
}

function isGrantActiveAt(row: ResourcePermissionGrantRow, nowMs: number): boolean {
    const start = parseOptionalDate(row.StartSharingAt);
    if (start && start.getTime() > nowMs) return false;
    const end = parseOptionalDate(row.EndSharingAt);
    if (end && end.getTime() <= nowMs) return false;
    return true;
}

/** Maps an MJ entity name to the real native mobile viewer destination for Project links. */
export function ResolveProjectLinkNavigationKind(entityName: string): MobileLibraryProjectLinkKind {
    const lower = entityName.trim().toLowerCase();
    if (lower === 'mj: artifacts' || lower === 'mj: conversation artifacts') return 'artifact';
    if (lower === 'mj: artifact versions' || lower === 'mj: conversation artifact versions') return 'artifact-version';
    if (lower === 'mj: user views') return 'user-view';
    if (lower === 'mj: queries') return 'query';
    if (lower === 'mj: dashboards') return 'dashboard';
    if (lower === 'mj: conversations') return 'conversation';
    if (lower === 'mj: inbox threads' || lower === 'mj: user notifications') return 'inbox-thread';
    if (lower === 'mj: collections') return 'collection';
    return 'record';
}

function resolveLinkNavigationKind(entityName: string): MobileLibraryProjectLinkKind {
    return ResolveProjectLinkNavigationKind(entityName);
}

function buildUserRolePermissionClause(escapedUserId: string, user: UserInfo): string {
    const roleIds = (user.UserRoles ?? [])
        .map((ur) => ur.RoleID?.trim() ?? '')
        .filter((id) => id.length > 0);
    if (roleIds.length === 0) {
        return `(Type='User' AND UserID='${escapedUserId}')`;
    }
    return `((Type='User' AND UserID='${escapedUserId}') OR (Type='Role' AND RoleID IN (${quotedIds(roleIds)})))`;
}

async function loadSharedProjectIds(
    rv: RunView,
    md: Metadata,
    currentUser: UserInfo | undefined,
): Promise<string[]> {
    const userId = currentUser?.ID?.trim() ?? '';
    if (!userId || !canReadEntity(md.EntityByName('MJ: Resource Permissions'), currentUser)) {
        return [];
    }
    const escapedUserId = EscapeSQLString(userId);
    const principalClause = buildUserRolePermissionClause(escapedUserId, currentUser!);
    const res = await rv.RunView<ResourcePermissionGrantRow>(
        {
            EntityName: 'MJ: Resource Permissions',
            ExtraFilter: `ResourceTypeID='${PROJECTS_RESOURCE_TYPE_ID}' AND Status='Approved' AND ${principalClause}`,
            Fields: ['ResourceRecordID', 'StartSharingAt', 'EndSharingAt'],
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        currentUser,
    );
    if (!res.Success) {
        throw new Error(res.ErrorMessage?.trim() || 'Could not load shared project permissions.');
    }
    const nowMs = Date.now();
    const seen = new UUIDSet();
    for (const row of res.Results ?? []) {
        if (!isGrantActiveAt(row, nowMs)) continue;
        const projectId = extractResourceRecordGuid(row.ResourceRecordID);
        if (projectId) seen.Add(projectId);
    }
    return [...seen];
}

async function loadSharedCollectionIds(
    rv: RunView,
    md: Metadata,
    currentUser: UserInfo | undefined,
): Promise<string[]> {
    const userId = currentUser?.ID?.trim() ?? '';
    if (!userId || !canReadEntity(md.EntityByName('MJ: Collection Permissions'), currentUser)) {
        return [];
    }
    const res = await rv.RunView<{ CollectionID?: string | null }>(
        {
            EntityName: 'MJ: Collection Permissions',
            ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND CanRead=1`,
            Fields: ['CollectionID'],
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        currentUser,
    );
    if (!res.Success) {
        throw new Error(res.ErrorMessage?.trim() || 'Could not load shared collection permissions.');
    }
    const seen = new UUIDSet();
    for (const row of res.Results ?? []) {
        if (row.CollectionID?.trim()) seen.Add(row.CollectionID.trim());
    }
    return [...seen];
}

/**
 * Returns true when an entity field holds a GUID/UUID value (SQL Server `uniqueidentifier`
 * or PostgreSQL `uuid`). Checks `Type` first so runtime/test mutations to `field.Type` are
 * reflected immediately without stale cached flags.
 */
function isUuidFieldType(
    field: { readonly Type?: string | null; readonly IsUniqueIdentifier?: boolean } | undefined,
): boolean {
    if (!field) return false;
    if (typeof field.Type === 'string' && field.Type.trim().length > 0) {
        const lower = field.Type.trim().toLowerCase();
        return lower === 'uniqueidentifier' || lower === 'uuid';
    }
    return field.IsUniqueIdentifier === true;
}

/**
 * Normalizes a primary key component value: UUID components are trimmed and lowercased so
 * SQL Server uppercase and PostgreSQL lowercase GUIDs match, while non-UUID textual values
 * preserve their exact case and characters.
 */
function normalizePrimaryKeyComponent(
    value: unknown,
    field: { readonly Type?: string | null; readonly IsUniqueIdentifier?: boolean } | undefined,
): string {
    if (value === undefined || value === null) return '';
    const str = String(value);
    return isUuidFieldType(field) ? str.trim().toLowerCase() : str;
}

/**
 * Builds a canonical lookup/deduplication key for a {@link CompositeKey} that normalizes
 * ONLY UUID-typed key components while preserving exact case for case-sensitive textual PKs.
 */
function canonicalizeCompositeKey(entityInfo: EntityInfo, ck: CompositeKey): string {
    const pkFields = entityInfo.PrimaryKeys ?? [];
    if (ck.KeyValuePairs.length === 0) return '';
    if (pkFields.length === 1 && ck.KeyValuePairs.length === 1) {
        return normalizePrimaryKeyComponent(ck.KeyValuePairs[0]?.Value, pkFields[0]);
    }
    const pkByLowerName = new Map(pkFields.map((f) => [f.Name.toLowerCase(), f]));
    return ck.KeyValuePairs.map((kv) => {
        const field = pkByLowerName.get(kv.FieldName.toLowerCase());
        const canonicalName = field?.Name ?? kv.FieldName;
        const canonicalVal = normalizePrimaryKeyComponent(kv.Value, field);
        return `${canonicalName}|${canonicalVal}`;
    }).join('||');
}

/**
 * Batched, caller-scoped target-record visibility verification matching
 * `ProjectHubEngine.verifyReadableTargetTitles()` semantics. Queries the target entity
 * as `currentUser` and returns a map of canonical primary keys -> resolved titles ONLY
 * for records that `currentUser` is actually authorized to read.
 *
 * Propagates target `RunView` failures as errors rather than returning empty maps.
 */
async function verifyReadableTargetTitles(
    rv: RunView,
    entityInfo: EntityInfo,
    recordIds: ReadonlyArray<string>,
    currentUser: UserInfo | undefined,
): Promise<Map<string, string>> {
    const readable = new Map<string, string>();
    const pkFields = (entityInfo.PrimaryKeys ?? []).map((pk) => pk.Name);
    if (pkFields.length === 0 || recordIds.length === 0) {
        return readable;
    }

    const nameField = entityInfo.NameField?.Name;
    const selectFields = nameField && !pkFields.includes(nameField) ? [...pkFields, nameField] : pkFields;
    const filterChunks = buildTargetVerificationFilters(entityInfo, pkFields, recordIds);

    for (const extraFilter of filterChunks) {
        const res = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                Fields: selectFields,
                ExtraFilter: extraFilter,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (!res.Success) {
            throw new Error(
                res.ErrorMessage?.trim() ||
                    `Could not verify readable "${entityInfo.Name}" records.`,
            );
        }
        for (const row of res.Results ?? []) {
            const ck = CompositeKey.FromEntityRecord(entityInfo, row);
            const canonicalKey = canonicalizeCompositeKey(entityInfo, ck);
            if (!canonicalKey) continue;
            const rawTitle = nameField ? row[nameField] : undefined;
            const title =
                rawTitle != null && String(rawTitle).trim().length > 0
                    ? String(rawTitle).trim()
                    : ck.ToCompactURLSegment();
            readable.set(canonicalKey, title);
        }
    }
    return readable;
}

function buildTargetVerificationFilters(
    entityInfo: EntityInfo,
    pkFields: readonly string[],
    recordIds: ReadonlyArray<string>,
): string[] {
    if (pkFields.length === 1) {
        const pkField = entityInfo.FirstPrimaryKey; // first-pk-ok: guarded by pkFields.length === 1
        const pkName = pkField.Name;
        const isUuid = isUuidFieldType(pkField);
        const uniqueValues: string[] = [];
        const seenKeys = new Set<string>();
        for (const id of recordIds) {
            const rawVal = CompositeKey.FromURLSegment(entityInfo, id).KeyValuePairs[0]?.Value;
            if (rawVal === undefined || rawVal === null) continue;
            const rawStr = String(rawVal);
            const val = isUuid ? rawStr.trim() : rawStr;
            if (val.length === 0) continue;
            const dedupeKey = isUuid ? val.toLowerCase() : val;
            if (seenKeys.has(dedupeKey)) continue;
            seenKeys.add(dedupeKey);
            uniqueValues.push(val);
        }
        return chunkItems(uniqueValues, IN_FILTER_CHUNK_SIZE).map(
            (chunk) => `${pkName} IN (${quotedIds(chunk)})`,
        );
    }

    const clauses: string[] = [];
    const seenKeys = new Set<string>();
    for (const id of recordIds) {
        const ck = CompositeKey.FromURLSegment(entityInfo, id);
        if (!ck.HasValue) continue;
        const canonical = canonicalizeCompositeKey(entityInfo, ck);
        if (!canonical || seenKeys.has(canonical)) continue;
        seenKeys.add(canonical);
        clauses.push(`(${ck.ToWhereClause()})`);
    }
    return chunkItems(clauses, COMPOSITE_PK_CHUNK_SIZE).map((chunk) => chunk.join(' OR '));
}

async function verifyReadableLinksBatch<T extends RawProjectLinkRow>(
    rv: RunView,
    md: Metadata,
    rawLinks: ReadonlyArray<T>,
    currentUser: UserInfo | undefined,
): Promise<VerifiedLinkEntry<T>[]> {
    const entityById = IndexByUUID(md.Entities, (e) => e.ID);
    const validLinks = rawLinks.filter(
        (l): l is T & { readonly EntityID: string; readonly RecordID: string } =>
            Boolean(l.EntityID && l.RecordID),
    );
    const linksByEntity = GroupByUUID(validLinks, (l) => l.EntityID);
    const readableByEntityId = new UUIDMap<{ Entity: EntityInfo; Titles: Map<string, string> }>();

    for (const [entityId, entityLinks] of linksByEntity) {
        const entityInfo = entityById.Get(entityId);
        if (!entityInfo || !canReadEntity(entityInfo, currentUser)) continue;
        const titles = await verifyReadableTargetTitles(
            rv,
            entityInfo,
            entityLinks.map((l) => l.RecordID),
            currentUser,
        );
        readableByEntityId.Set(entityInfo.ID, { Entity: entityInfo, Titles: titles });
    }

    const verified: VerifiedLinkEntry<T>[] = [];
    for (const link of validLinks) {
        const entry = readableByEntityId.Get(link.EntityID);
        if (!entry) continue;
        const ck = CompositeKey.FromURLSegment(entry.Entity, link.RecordID);
        const normalizedKey = canonicalizeCompositeKey(entry.Entity, ck);
        const resolvedTitle = entry.Titles.get(normalizedKey);
        if (resolvedTitle === undefined) continue;
        verified.push({
            Link: link,
            Entity: entry.Entity,
            ResolvedTitle: resolvedTitle,
            NormalizedKey: normalizedKey,
        });
    }
    return verified;
}

/**
 * Loads all visible non-archived `MJ: Projects` (public, owned, and explicitly shared via
 * `MJ: Resource Permissions`) plus caller-verified subproject and linked-item counts.
 */
export async function LoadLibraryProjects(
    options: { ContextUser?: UserInfo } = {},
): Promise<MobileLibraryProject[]> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    const projectsEntity = md.EntityByName('MJ: Projects');
    if (!canReadEntity(projectsEntity, currentUser)) {
        return [];
    }

    const rv = new RunView();
    const sharedProjectIds = await loadSharedProjectIds(rv, md, currentUser);
    const visibilityFilter = BuildProjectVisibilityFilter(currentUser?.ID, sharedProjectIds);
    const projectsRes = await rv.RunView<RawProjectRow>(
        {
            EntityName: 'MJ: Projects',
            ExtraFilter: `(${visibilityFilter}) AND IsArchived=0`,
            Fields: ['ID', 'ParentID', 'Name', 'Description', 'Color', 'Icon', 'OwnerUserID', '__mj_UpdatedAt'],
            OrderBy: 'Name ASC',
            MaxRows: MAX_LIBRARY_PROJECTS,
            ResultType: 'simple',
        },
        currentUser,
    );
    if (!projectsRes.Success) {
        throw new Error(projectsRes.ErrorMessage?.trim() || 'Could not load projects.');
    }
    const rawProjects = projectsRes.Results ?? [];
    if (rawProjects.length === 0) {
        return [];
    }

    const childCounts = new UUIDMap<number>();
    for (const p of rawProjects) {
        if (p.ParentID) {
            childCounts.Set(p.ParentID, (childCounts.Get(p.ParentID) ?? 0) + 1);
        }
    }

    const projectIds = rawProjects.map((p) => p.ID).filter(Boolean);
    const linkCounts = await computeVerifiedProjectItemCounts(rv, md, projectIds, currentUser);
    const currentUserId = currentUser?.ID?.trim() ?? '';

    return rawProjects.map((p) => ({
        ID: p.ID,
        ParentID: p.ParentID ?? null,
        Name: p.Name?.trim() || 'Untitled Project',
        Description: p.Description?.trim() || null,
        Color: p.Color?.trim() || null,
        Icon: p.Icon?.trim() || null,
        IsPersonal: Boolean(p.OwnerUserID && currentUserId && UUIDsEqual(p.OwnerUserID, currentUserId)),
        SubprojectCount: childCounts.Get(p.ID) ?? 0,
        LinkedItemCount: linkCounts.Get(p.ID) ?? 0,
        UpdatedAt: parseOptionalDate(p.__mj_UpdatedAt),
    }));
}

async function computeVerifiedProjectItemCounts(
    rv: RunView,
    md: Metadata,
    projectIds: readonly string[],
    currentUser: UserInfo | undefined,
): Promise<UUIDMap<number>> {
    const linkCounts = new UUIDMap<number>();
    const verifiedConversationKeysByProject = new UUIDMap<Set<string>>();

    const linksEntity = md.EntityByName('MJ: Project Record Links');
    if (canReadEntity(linksEntity, currentUser)) {
        const allRawLinks: RawProjectLinkRow[] = [];
        for (const chunk of chunkItems(projectIds)) {
            const linksRes = await rv.RunView<RawProjectLinkRow>(
                {
                    EntityName: 'MJ: Project Record Links',
                    ExtraFilter: `ProjectID IN (${quotedIds(chunk)})`,
                    Fields: ['ID', 'ProjectID', 'EntityID', 'RecordID'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (!linksRes.Success) {
                throw new Error(linksRes.ErrorMessage?.trim() || 'Could not load project item counts.');
            }
            if (linksRes.Results?.length) {
                allRawLinks.push(...linksRes.Results);
            }
        }

        const verifiedLinks = await verifyReadableLinksBatch(rv, md, allRawLinks, currentUser);
        for (const entry of verifiedLinks) {
            const pid = entry.Link.ProjectID;
            if (!pid) continue;
            linkCounts.Set(pid, (linkCounts.Get(pid) ?? 0) + 1);
            if (resolveLinkNavigationKind(entry.Entity.Name) === 'conversation') {
                let seen = verifiedConversationKeysByProject.Get(pid);
                if (!seen) {
                    seen = new Set<string>();
                    verifiedConversationKeysByProject.Set(pid, seen);
                }
                seen.add(entry.NormalizedKey);
            }
        }
    }

    const conversationsEntity = md.EntityByName('MJ: Conversations');
    if (canReadEntity(conversationsEntity, currentUser)) {
        for (const chunk of chunkItems(projectIds)) {
            const convRes = await rv.RunView<{ ID?: string | null; ProjectID: string | null }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ProjectID IN (${quotedIds(chunk)})`,
                    Fields: ['ID', 'ProjectID'],
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (!convRes.Success) {
                throw new Error(convRes.ErrorMessage?.trim() || 'Could not load project conversation counts.');
            }
            for (const row of convRes.Results ?? []) {
                if (!row.ProjectID) continue;
                const convKey = row.ID ? row.ID.trim().toLowerCase() : '';
                if (convKey && verifiedConversationKeysByProject.Get(row.ProjectID)?.has(convKey)) {
                    continue;
                }
                linkCounts.Set(row.ProjectID, (linkCounts.Get(row.ProjectID) ?? 0) + 1);
            }
        }
    }
    return linkCounts;
}

/**
 * Loads linked records (`MJ: Project Record Links`) and directly assigned conversations
 * (`MJ: Conversations.ProjectID`) for a selected Project. Verifies caller readability of every
 * linked target record and evaluates direct conversations independently of link permissions.
 */
export async function LoadProjectLinks(
    projectId: string,
    options: { ContextUser?: UserInfo } = {},
): Promise<MobileLibraryProjectLink[]> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    const rv = new RunView();
    const links: MobileLibraryProjectLink[] = [];
    const seenConversationKeys = new Set<string>();

    const linksEntity = md.EntityByName('MJ: Project Record Links');
    if (canReadEntity(linksEntity, currentUser)) {
        const res = await rv.RunView<RawProjectLinkRow>(
            {
                EntityName: 'MJ: Project Record Links',
                ExtraFilter: `ProjectID='${EscapeSQLString(projectId)}'`,
                Fields: ['ID', 'ProjectID', 'EntityID', 'RecordID', 'DisplayLabel', 'IsPinned', 'Notes'],
                OrderBy: 'IsPinned DESC, SortOrder ASC, __mj_CreatedAt DESC',
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (!res.Success) {
            throw new Error(res.ErrorMessage?.trim() || 'Could not load project links.');
        }

        const verifiedLinks = await verifyReadableLinksBatch(rv, md, res.Results ?? [], currentUser);

        // Batch-resolve parent artifact IDs for both modern `MJ: Artifact Versions` and legacy
        // `MJ: Conversation Artifact Versions` rows (zero N+1).
        const versionLinkIds = verifiedLinks
            .filter((entry) => entry.Entity.Name.trim().toLowerCase() === 'mj: artifact versions')
            .map((entry) => entry.Link.RecordID!)
            .filter(Boolean);
        const legacyVersionLinkIds = verifiedLinks
            .filter((entry) => entry.Entity.Name.trim().toLowerCase() === 'mj: conversation artifact versions')
            .map((entry) => entry.Link.RecordID!)
            .filter(Boolean);
        const parentArtifactByVersionId = new UUIDMap<string>();
        if (versionLinkIds.length > 0 && canReadEntity(md.EntityByName('MJ: Artifact Versions'), currentUser)) {
            for (const chunk of chunkItems(versionLinkIds)) {
                const parentRes = await rv.RunView<{ ID: string; ArtifactID?: string | null }>(
                    {
                        EntityName: 'MJ: Artifact Versions',
                        ExtraFilter: `ID IN (${quotedIds(chunk)})`,
                        Fields: ['ID', 'ArtifactID'],
                        IgnoreMaxRows: true,
                        ResultType: 'simple',
                    },
                    currentUser,
                );
                if (parentRes.Success) {
                    for (const row of parentRes.Results ?? []) {
                        if (row.ID && row.ArtifactID) {
                            parentArtifactByVersionId.Set(row.ID, row.ArtifactID);
                        }
                    }
                }
            }
        }
        if (
            legacyVersionLinkIds.length > 0 &&
            canReadEntity(md.EntityByName('MJ: Conversation Artifact Versions'), currentUser)
        ) {
            for (const chunk of chunkItems(legacyVersionLinkIds)) {
                const legacyRes = await rv.RunView<{ ID: string; ConversationArtifactID?: string | null }>(
                    {
                        EntityName: 'MJ: Conversation Artifact Versions',
                        ExtraFilter: `ID IN (${quotedIds(chunk)})`,
                        Fields: ['ID', 'ConversationArtifactID'],
                        IgnoreMaxRows: true,
                        ResultType: 'simple',
                    },
                    currentUser,
                );
                if (legacyRes.Success) {
                    for (const row of legacyRes.Results ?? []) {
                        if (row.ID && row.ConversationArtifactID) {
                            parentArtifactByVersionId.Set(row.ID, row.ConversationArtifactID);
                        }
                    }
                }
            }
        }

        for (const entry of verifiedLinks) {
            const { Link, Entity, ResolvedTitle, NormalizedKey } = entry;
            const displayName = Entity.DisplayNameOrName || Entity.DisplayName || Entity.Name;
            const kind = resolveLinkNavigationKind(Entity.Name);
            if (kind === 'conversation') {
                seenConversationKeys.add(NormalizedKey);
            }
            const resolvedArtifactId =
                kind === 'artifact-version' ? (parentArtifactByVersionId.Get(Link.RecordID!) ?? null) : null;
            links.push({
                ID: Link.ID || `${Entity.ID}-${Link.RecordID}`,
                ProjectID: Link.ProjectID,
                EntityID: Entity.ID,
                EntityName: Entity.Name,
                EntityDisplayName: displayName,
                RecordID: Link.RecordID!,
                DisplayLabel: Link.DisplayLabel?.trim() || ResolvedTitle || `${displayName} Record`,
                IsPinned: Link.IsPinned === true,
                Notes: Link.Notes?.trim() || null,
                NavigationKind: kind,
                ...(resolvedArtifactId ? { ResolvedArtifactID: resolvedArtifactId } : {}),
            });
        }
    }

    // Evaluate directly assigned conversations independently of `MJ: Project Record Links` permission.
    const conversationsEntity = md.EntityByName('MJ: Conversations');
    if (canReadEntity(conversationsEntity, currentUser) && conversationsEntity) {
        const convRes = await rv.RunView<{ ID: string; Name?: string | null; Description?: string | null }>(
            {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `ProjectID='${EscapeSQLString(projectId)}'`,
                Fields: ['ID', 'Name', 'Description'],
                OrderBy: '__mj_UpdatedAt DESC',
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (!convRes.Success) {
            throw new Error(convRes.ErrorMessage?.trim() || 'Could not load project conversations.');
        }
        for (const c of convRes.Results ?? []) {
            if (!c.ID) continue;
            const normKey = c.ID.trim().toLowerCase();
            if (seenConversationKeys.has(normKey)) continue;
            seenConversationKeys.add(normKey);
            links.push({
                ID: `conv-${c.ID}`,
                ProjectID: projectId,
                EntityID: conversationsEntity.ID,
                EntityName: conversationsEntity.Name,
                EntityDisplayName: 'Conversation',
                RecordID: c.ID,
                DisplayLabel: c.Name?.trim() || 'Untitled Conversation',
                IsPinned: false,
                Notes: c.Description?.trim() || null,
                NavigationKind: 'conversation',
            });
        }
    }
    return links;
}

/**
 * Loads owned, ownerless, and explicitly shared (`MJ: Collection Permissions`) `MJ: Collections`
 * with artifact counts.
 */
export async function LoadLibraryCollections(
    options: { ContextUser?: UserInfo } = {},
): Promise<MobileLibraryCollection[]> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    if (!canReadEntity(md.EntityByName('MJ: Collections'), currentUser)) {
        return [];
    }

    const rv = new RunView();
    const userId = currentUser?.ID?.trim() ?? '';
    const sharedCollectionIds = await loadSharedCollectionIds(rv, md, currentUser);
    const rawCollections = await fetchVisibleCollectionRows(rv, userId, sharedCollectionIds, currentUser);
    if (rawCollections.length === 0) {
        return [];
    }

    const artifactCounts = await countArtifactsPerCollection(rv, md, rawCollections, currentUser);
    return rawCollections.map((c) => ({
        ID: c.ID,
        ParentID: c.ParentID ?? null,
        Name: c.Name?.trim() || 'Untitled Collection',
        Description: c.Description?.trim() || null,
        Color: c.Color?.trim() || null,
        Icon: c.Icon?.trim() || null,
        ArtifactCount: artifactCounts.Get(c.ID) ?? 0,
        UpdatedAt: parseOptionalDate(c.__mj_UpdatedAt),
    }));
}

function compareCollectionRows(a: RawCollectionRow, b: RawCollectionRow): number {
    const seqA = typeof a.Sequence === 'number' ? a.Sequence : Number.MAX_SAFE_INTEGER;
    const seqB = typeof b.Sequence === 'number' ? b.Sequence : Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    return (a.Name?.trim() || 'Untitled Collection').localeCompare(
        b.Name?.trim() || 'Untitled Collection',
    );
}

const COLLECTION_SELECT_FIELDS = [
    'ID',
    'ParentID',
    'Name',
    'Description',
    'Color',
    'Icon',
    'Sequence',
    '__mj_UpdatedAt',
];

async function fetchVisibleCollectionRows(
    rv: RunView,
    userId: string,
    sharedCollectionIds: readonly string[],
    currentUser: UserInfo | undefined,
): Promise<RawCollectionRow[]> {
    const baseFilter = userId
        ? `(OwnerID='${EscapeSQLString(userId)}' OR OwnerID IS NULL)`
        : 'OwnerID IS NULL';

    if (sharedCollectionIds.length === 0) {
        const res = await rv.RunView<RawCollectionRow>(
            {
                EntityName: 'MJ: Collections',
                ExtraFilter: baseFilter,
                Fields: COLLECTION_SELECT_FIELDS,
                OrderBy: 'Sequence ASC, Name ASC',
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (!res.Success) {
            throw new Error(res.ErrorMessage?.trim() || 'Could not load collections.');
        }
        return res.Results ?? [];
    }

    if (sharedCollectionIds.length <= IN_FILTER_CHUNK_SIZE) {
        const combinedFilter = userId
            ? `(OwnerID='${EscapeSQLString(userId)}' OR OwnerID IS NULL OR ID IN (${quotedIds(sharedCollectionIds)}))`
            : `(OwnerID IS NULL OR ID IN (${quotedIds(sharedCollectionIds)}))`;
        const res = await rv.RunView<RawCollectionRow>(
            {
                EntityName: 'MJ: Collections',
                ExtraFilter: combinedFilter,
                Fields: COLLECTION_SELECT_FIELDS,
                OrderBy: 'Sequence ASC, Name ASC',
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (!res.Success) {
            throw new Error(res.ErrorMessage?.trim() || 'Could not load collections.');
        }
        return res.Results ?? [];
    }

    // Large shared-collection list: fetch owned/ownerless plus all chunked shared IDs, merge uniquely,
    // and sort deterministically without silently truncating shared collections.
    const mergedById = new UUIDMap<RawCollectionRow>();
    const baseRes = await rv.RunView<RawCollectionRow>(
        {
            EntityName: 'MJ: Collections',
            ExtraFilter: baseFilter,
            Fields: COLLECTION_SELECT_FIELDS,
            OrderBy: 'Sequence ASC, Name ASC',
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        currentUser,
    );
    if (!baseRes.Success) {
        throw new Error(baseRes.ErrorMessage?.trim() || 'Could not load collections.');
    }
    for (const row of baseRes.Results ?? []) {
        if (row.ID) mergedById.Set(row.ID, row);
    }
    for (const chunk of chunkItems(sharedCollectionIds)) {
        const sharedRes = await rv.RunView<RawCollectionRow>(
            {
                EntityName: 'MJ: Collections',
                ExtraFilter: `ID IN (${quotedIds(chunk)})`,
                Fields: COLLECTION_SELECT_FIELDS,
                OrderBy: 'Sequence ASC, Name ASC',
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (!sharedRes.Success) {
            throw new Error(sharedRes.ErrorMessage?.trim() || 'Could not load shared collections.');
        }
        for (const row of sharedRes.Results ?? []) {
            if (row.ID && !mergedById.Has(row.ID)) mergedById.Set(row.ID, row);
        }
    }
    return [...mergedById.Values()].sort(compareCollectionRows);
}

function canReadCollectionArtifactEntities(
    md: Metadata,
    currentUser: UserInfo | undefined,
): boolean {
    return (
        canReadEntity(md.EntityByName('MJ: Collection Artifacts'), currentUser) &&
        canReadEntity(md.EntityByName('MJ: Artifact Versions'), currentUser) &&
        canReadEntity(md.EntityByName('MJ: Artifacts'), currentUser)
    );
}

interface ResolvedCollectionArtifactsLookup {
    readonly VersionById: UUIDMap<RawCollectionArtifactVersionRow>;
    readonly ArtifactById: UUIDMap<RawCollectionArtifactRow>;
}

/**
 * Shared eligibility resolver used by BOTH {@link countArtifactsPerCollection} (badge counts)
 * and {@link LoadCollectionArtifacts} (collection detail list) so counts ALWAYS match displayed items.
 */
async function resolveEligibleCollectionVersions(
    rv: RunView,
    versionIds: readonly string[],
    currentUser: UserInfo | undefined,
    includeDetailFields: boolean,
): Promise<ResolvedCollectionArtifactsLookup> {
    const versionById = new UUIDMap<RawCollectionArtifactVersionRow>();
    const artifactById = new UUIDMap<RawCollectionArtifactRow>();
    if (versionIds.length === 0) {
        return { VersionById: versionById, ArtifactById: artifactById };
    }

    const artifactIds = new UUIDSet();
    const versionFields = includeDetailFields
        ? ['ID', 'ArtifactID', 'VersionNumber', 'Name', 'Description', '__mj_UpdatedAt']
        : ['ID', 'ArtifactID'];

    for (const chunk of chunkItems(versionIds)) {
        const verRes = await rv.RunView<RawCollectionArtifactVersionRow>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ID IN (${quotedIds(chunk)})`,
                Fields: versionFields,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (!verRes.Success) {
            throw new Error(verRes.ErrorMessage?.trim() || 'Could not load collection artifact versions.');
        }
        for (const v of verRes.Results ?? []) {
            if (!v.ID || !v.ArtifactID) continue;
            versionById.Set(v.ID, v);
            artifactIds.Add(v.ArtifactID);
        }
    }

    const ids = [...artifactIds];
    if (ids.length === 0) {
        return { VersionById: versionById, ArtifactById: artifactById };
    }

    const artifactFields = includeDetailFields
        ? ['ID', 'Name', 'Description', 'Type', '__mj_UpdatedAt']
        : ['ID'];

    for (const chunk of chunkItems(ids)) {
        const artRes = await rv.RunView<RawCollectionArtifactRow>(
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID IN (${quotedIds(chunk)}) AND (Visibility IS NULL OR Visibility='Always')`,
                Fields: artifactFields,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (!artRes.Success) {
            throw new Error(artRes.ErrorMessage?.trim() || 'Could not load collection artifacts.');
        }
        for (const a of artRes.Results ?? []) {
            if (a.ID) artifactById.Set(a.ID, a);
        }
    }

    return { VersionById: versionById, ArtifactById: artifactById };
}

async function countArtifactsPerCollection(
    rv: RunView,
    md: Metadata,
    rawCollections: readonly RawCollectionRow[],
    currentUser: UserInfo | undefined,
): Promise<UUIDMap<number>> {
    const counts = new UUIDMap<number>();
    if (!canReadCollectionArtifactEntities(md, currentUser)) {
        return counts;
    }
    const collectionIds = rawCollections.map((c) => c.ID).filter(Boolean);
    const versionIdsByCollection = new UUIDMap<UUIDSet>();
    const allVersionIds = new UUIDSet();

    for (const chunk of chunkItems(collectionIds)) {
        const linkRes = await rv.RunView<{ CollectionID: string; ArtifactVersionID?: string | null }>(
            {
                EntityName: 'MJ: Collection Artifacts',
                ExtraFilter: `CollectionID IN (${quotedIds(chunk)})`,
                Fields: ['CollectionID', 'ArtifactVersionID'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (!linkRes.Success) {
            throw new Error(linkRes.ErrorMessage?.trim() || 'Could not load collection artifact counts.');
        }
        for (const row of linkRes.Results ?? []) {
            const colId = row.CollectionID?.trim() ?? '';
            const verId = row.ArtifactVersionID?.trim() ?? '';
            if (!colId || !verId) continue;
            let seen = versionIdsByCollection.Get(colId);
            if (!seen) {
                seen = new UUIDSet();
                versionIdsByCollection.Set(colId, seen);
            }
            seen.Add(verId);
            allVersionIds.Add(verId);
        }
    }

    if (allVersionIds.Size === 0) {
        return counts;
    }

    const { VersionById, ArtifactById } = await resolveEligibleCollectionVersions(
        rv,
        [...allVersionIds],
        currentUser,
        false,
    );

    for (const [colId, verIds] of versionIdsByCollection) {
        let eligibleCount = 0;
        for (const versionId of verIds) {
            const ver = VersionById.Get(versionId);
            if (!ver) continue;
            if (!ArtifactById.Has(ver.ArtifactID)) continue;
            eligibleCount += 1;
        }
        counts.Set(colId, eligibleCount);
    }
    return counts;
}

/**
 * Loads uploaded `MJ: Files` visible to the current user.
 */
export async function LoadLibraryFiles(
    options: { ContextUser?: UserInfo } = {},
): Promise<MobileLibraryFileItem[]> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    if (!canReadEntity(md.EntityByName('MJ: Files'), currentUser)) {
        return [];
    }

    const rv = new RunView();
    const fileRes = await rv.RunView<RawFileRow>(
        {
            EntityName: 'MJ: Files',
            ExtraFilter: "Status='Uploaded'",
            Fields: ['ID', 'Name', 'Description', 'ContentType', 'Category', 'Provider', 'Status', '__mj_UpdatedAt'],
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: MAX_LIBRARY_FILES,
            ResultType: 'simple',
        },
        currentUser,
    );
    if (!fileRes.Success) {
        throw new Error(fileRes.ErrorMessage?.trim() || 'Could not load files.');
    }

    return (fileRes.Results ?? []).map((f) => ({
        ID: f.ID,
        Name: f.Name?.trim() || 'Untitled File',
        Description: f.Description?.trim() || null,
        ContentType: f.ContentType?.trim() || null,
        Category: f.Category?.trim() || null,
        Provider: f.Provider?.trim() || null,
        Status: f.Status?.trim() || 'Uploaded',
        UpdatedAt: parseOptionalDate(f.__mj_UpdatedAt),
    }));
}

/**
 * Loads `MJ: Collections` (with artifact counts) and uploaded `MJ: Files` in parallel.
 */
export async function LoadLibraryCollectionsAndFiles(
    options: { ContextUser?: UserInfo } = {},
): Promise<{ Collections: MobileLibraryCollection[]; Files: MobileLibraryFileItem[] }> {
    const [collections, files] = await Promise.all([
        LoadLibraryCollections(options),
        LoadLibraryFiles(options),
    ]);
    return { Collections: collections, Files: files };
}

interface RawCollectionArtifactVersionRow {
    readonly ID: string;
    readonly ArtifactID: string;
    readonly VersionNumber?: number | null;
    readonly Name?: string | null;
    readonly Description?: string | null;
    readonly __mj_UpdatedAt?: Date | string | null;
}

interface RawCollectionArtifactRow {
    readonly ID: string;
    readonly Name?: string | null;
    readonly Description?: string | null;
    readonly Type?: string | null;
    readonly __mj_UpdatedAt?: Date | string | null;
}

/**
 * Loads the version-pinned artifacts inside a specific `MJ: Collections` folder
 * (`MJ: Collection Artifacts` -> `MJ: Artifact Versions` -> `MJ: Artifacts`),
 * preserving `ArtifactVersionID` identity so multiple saved versions of the same artifact
 * render as distinct items and open the exact saved version.
 */
export async function LoadCollectionArtifacts(
    collectionId: string,
    options: { ContextUser?: UserInfo } = {},
): Promise<MobileLibraryCollectionArtifactItem[]> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    if (!canReadCollectionArtifactEntities(md, currentUser)) {
        return [];
    }

    const rv = new RunView();
    const linkRes = await rv.RunView<{ ArtifactVersionID?: string | null }>(
        {
            EntityName: 'MJ: Collection Artifacts',
            ExtraFilter: `CollectionID='${EscapeSQLString(collectionId)}'`,
            Fields: ['ArtifactVersionID', 'Sequence'],
            OrderBy: 'Sequence ASC, __mj_CreatedAt DESC',
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        currentUser,
    );
    if (!linkRes.Success) {
        throw new Error(linkRes.ErrorMessage?.trim() || 'Could not load collection items.');
    }

    const orderedVersionIds: string[] = [];
    const seenVersionIds = new UUIDSet();
    for (const row of linkRes.Results ?? []) {
        const vid = row.ArtifactVersionID?.trim() ?? '';
        if (!vid || seenVersionIds.Has(vid)) continue;
        seenVersionIds.Add(vid);
        orderedVersionIds.push(vid);
    }
    if (orderedVersionIds.length === 0) return [];

    const { VersionById: versionById, ArtifactById: artifactById } =
        await resolveEligibleCollectionVersions(rv, orderedVersionIds, currentUser, true);

    const items: MobileLibraryCollectionArtifactItem[] = [];
    for (const versionId of orderedVersionIds) {
        const ver = versionById.Get(versionId);
        if (!ver) continue;
        const art = artifactById.Get(ver.ArtifactID);
        if (!art) continue;
        items.push({
            ID: art.ID,
            ArtifactVersionID: ver.ID,
            VersionNumber: typeof ver.VersionNumber === 'number' ? ver.VersionNumber : null,
            VersionName: ver.Name?.trim() || null,
            Name: ver.Name?.trim() || art.Name?.trim() || 'Untitled Artifact',
            Description: ver.Description?.trim() || art.Description?.trim() || null,
            ArtifactType: art.Type?.trim() || null,
            Source: 'artifact',
            __mj_UpdatedAt: ver.__mj_UpdatedAt ?? art.__mj_UpdatedAt ?? null,
        });
    }
    return items;
}

/**
 * Loads the full Mobile Library snapshot (Projects, Docs/Artifacts, Collections & Files) in parallel.
 *
 * - If EVERY section fails, throws an Error so top-level error UI renders a retryable error state.
 * - If SOME sections succeed and others fail, preserves the valid sections and attaches per-section
 *   error messages in `Snapshot.Errors` so failed sections never masquerade as empty data.
 */
export async function LoadMobileLibrarySnapshot(
    options: { ContextUser?: UserInfo } = {},
): Promise<MobileLibrarySnapshot> {
    const [projectsRes, artifactsRes, collectionsRes, filesRes] = await Promise.allSettled([
        LoadLibraryProjects(options),
        LoadRecentArtifacts(undefined, options.ContextUser),
        LoadLibraryCollections(options),
        LoadLibraryFiles(options),
    ]);

    const errors: {
        Projects?: string | null;
        Artifacts?: string | null;
        Collections?: string | null;
        Files?: string | null;
    } = {};

    const projects =
        projectsRes.status === 'fulfilled'
            ? projectsRes.value
            : ((errors.Projects = errorMessageFrom(projectsRes.reason, 'Could not load projects.')), []);
    const artifacts =
        artifactsRes.status === 'fulfilled'
            ? artifactsRes.value
            : ((errors.Artifacts = errorMessageFrom(artifactsRes.reason, 'Could not load artifacts.')), []);
    const collections =
        collectionsRes.status === 'fulfilled'
            ? collectionsRes.value
            : ((errors.Collections = errorMessageFrom(collectionsRes.reason, 'Could not load collections.')), []);
    const files =
        filesRes.status === 'fulfilled'
            ? filesRes.value
            : ((errors.Files = errorMessageFrom(filesRes.reason, 'Could not load files.')), []);

    const failureCount =
        (projectsRes.status === 'rejected' ? 1 : 0) +
        (artifactsRes.status === 'rejected' ? 1 : 0) +
        (collectionsRes.status === 'rejected' ? 1 : 0) +
        (filesRes.status === 'rejected' ? 1 : 0);

    if (failureCount === 4) {
        const firstMsg = errors.Projects || errors.Artifacts || errors.Collections || errors.Files || 'Could not load Library.';
        throw new Error(firstMsg);
    }

    return {
        Projects: projects,
        Artifacts: artifacts,
        Collections: collections,
        Files: files,
        ...(failureCount > 0 ? { Errors: errors } : {}),
    };
}

/** Pure filter helper for Projects (returns root projects or matching search results). */
export function FilterLibraryProjects(
    projects: readonly MobileLibraryProject[],
    searchQuery: string,
    parentId: string | null = null,
): MobileLibraryProject[] {
    const q = searchQuery.trim().toLowerCase();
    if (q) {
        return projects.filter(
            (p) =>
                p.Name.toLowerCase().includes(q) ||
                (p.Description ?? '').toLowerCase().includes(q),
        );
    }
    if (parentId) {
        return projects.filter((p) => p.ParentID !== null && UUIDsEqual(p.ParentID, parentId));
    }
    const idSet = new UUIDSet(projects.map((p) => p.ID));
    // Show top-level projects (no parent, or whose parent is outside the visible set).
    return projects.filter((p) => !p.ParentID || !idSet.Has(p.ParentID));
}

/** Pure filter helper for Docs & Artifacts (search + optional artifact type pill). */
export function FilterLibraryArtifacts(
    artifacts: readonly RecentArtifactRow[],
    searchQuery: string,
    typeFilter: string | null = null,
): RecentArtifactRow[] {
    const q = searchQuery.trim().toLowerCase();
    const targetType = typeFilter?.trim().toLowerCase() ?? '';
    return artifacts.filter((a) => {
        if (targetType && (a.ArtifactType ?? '').trim().toLowerCase() !== targetType) {
            return false;
        }
        if (q) {
            const haystack = `${a.Name} ${a.Description ?? ''} ${a.ArtifactType ?? ''}`.toLowerCase();
            if (!haystack.includes(q)) return false;
        }
        return true;
    });
}
