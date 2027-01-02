/**
 * @fileoverview Mobile Library data service backed by real MJ entities:
 * - `MJ: Projects` + `MJ: Project Record Links` (hierarchical projects, subprojects & linked items)
 * - `MJ: Artifacts` + `MJ: Conversation Artifacts` (via `LoadRecentArtifacts`)
 * - `MJ: Collections` + `MJ: Collection Artifacts` (grouped artifact collections)
 * - `MJ: Files` (uploaded workspace files)
 *
 * Uses batched `RunView`/`RunViews`, respects entity `CanRead` permissions and
 * `BuildProjectVisibilityFilter`, and never fabricates fallback/mock rows.
 */

import { Metadata, RunView, type EntityInfo, type UserInfo } from '@memberjunction/core';
import { BuildProjectVisibilityFilter } from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { LoadRecentArtifacts, type RecentArtifactRow } from '@/data/services/artifacts';

/** Maximum projects loaded into the mobile Library tree in one query. */
const MAX_LIBRARY_PROJECTS = 200; // Keeps mobile project list responsive without unbounded full-table hydration

/** Maximum project record links fetched per batch when computing counts or opening a project. */
const MAX_PROJECT_LINKS = 500; // Bounds project-link payload size on mobile networks

/** Maximum collections loaded in the mobile Library collections section. */
const MAX_LIBRARY_COLLECTIONS = 150; // Keeps mobile collections list fast while covering active user workspaces

/** Maximum uploaded files loaded in the mobile Library files section. */
const MAX_LIBRARY_FILES = 100; // Bounds mobile file browser list payload size

/** Chunk size for SQL `IN (...)` filters when resolving collection/project links. */
const IN_FILTER_CHUNK_SIZE = 150; // Keeps IN(...) clauses well within SQL Server & PostgreSQL limits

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

/** One record linked to a Project via `MJ: Project Record Links`. */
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
    readonly NavigationKind: 'artifact' | 'user-view' | 'conversation' | 'record';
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

/** Combined snapshot loaded by {@link LoadMobileLibrarySnapshot}. */
export interface MobileLibrarySnapshot {
    readonly Projects: readonly MobileLibraryProject[];
    readonly Artifacts: readonly RecentArtifactRow[];
    readonly Collections: readonly MobileLibraryCollection[];
    readonly Files: readonly MobileLibraryFileItem[];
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

function chunkIds(ids: readonly string[], size: number = IN_FILTER_CHUNK_SIZE): string[][] {
    const out: string[][] = [];
    for (let i = 0; i < ids.length; i += size) {
        out.push(ids.slice(i, i + size));
    }
    return out;
}

function resolveLinkNavigationKind(entityName: string): MobileLibraryProjectLink['NavigationKind'] {
    const lower = entityName.trim().toLowerCase();
    if (lower === 'mj: artifacts' || lower === 'mj: conversation artifacts') return 'artifact';
    if (lower === 'mj: user views') return 'user-view';
    if (lower === 'mj: conversations') return 'conversation';
    return 'record';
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

interface RawCollectionRow {
    readonly ID: string;
    readonly ParentID?: string | null;
    readonly Name?: string | null;
    readonly Description?: string | null;
    readonly Color?: string | null;
    readonly Icon?: string | null;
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

/**
 * Loads all visible non-archived `MJ: Projects` plus batched subproject and linked-item counts.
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
    const visibilityFilter = BuildProjectVisibilityFilter(currentUser?.ID);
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
    if (!projectsRes.Success || !projectsRes.Results?.length) {
        return [];
    }

    const rawProjects = projectsRes.Results;
    const childCounts = new UUIDMap<number>();
    for (const p of rawProjects) {
        if (p.ParentID) {
            childCounts.Set(p.ParentID, (childCounts.Get(p.ParentID) ?? 0) + 1);
        }
    }

    const linkCounts = new UUIDMap<number>();
    const linkedRecordKeysByProject = new UUIDMap<UUIDSet>();
    const projectIds = rawProjects.map((p) => p.ID).filter(Boolean);
    const linksEntity = md.EntityByName('MJ: Project Record Links');
    if (canReadEntity(linksEntity, currentUser)) {
        for (const chunk of chunkIds(projectIds)) {
            const inClause = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const linksRes = await rv.RunView<{ ProjectID: string; RecordID?: string | null }>(
                {
                    EntityName: 'MJ: Project Record Links',
                    ExtraFilter: `ProjectID IN (${inClause})`,
                    Fields: ['ProjectID', 'RecordID'],
                    MaxRows: MAX_PROJECT_LINKS,
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (linksRes.Success && linksRes.Results) {
                for (const row of linksRes.Results) {
                    if (!row.ProjectID) continue;
                    linkCounts.Set(row.ProjectID, (linkCounts.Get(row.ProjectID) ?? 0) + 1);
                    if (row.RecordID) {
                        let seen = linkedRecordKeysByProject.Get(row.ProjectID);
                        if (!seen) {
                            seen = new UUIDSet();
                            linkedRecordKeysByProject.Set(row.ProjectID, seen);
                        }
                        seen.Add(row.RecordID);
                    }
                }
            }
        }
    }
    const conversationsEntity = md.EntityByName('MJ: Conversations');
    if (canReadEntity(conversationsEntity, currentUser)) {
        for (const chunk of chunkIds(projectIds)) {
            const inClause = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const convRes = await rv.RunView<{ ID?: string | null; ProjectID: string | null }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ProjectID IN (${inClause})`,
                    Fields: ['ID', 'ProjectID'],
                    MaxRows: MAX_PROJECT_LINKS,
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (convRes.Success && convRes.Results) {
                for (const row of convRes.Results) {
                    if (!row.ProjectID) continue;
                    if (row.ID && linkedRecordKeysByProject.Get(row.ProjectID)?.Has(row.ID)) {
                        continue;
                    }
                    linkCounts.Set(row.ProjectID, (linkCounts.Get(row.ProjectID) ?? 0) + 1);
                }
            }
        }
    }

    return rawProjects.map((p) => ({
        ID: p.ID,
        ParentID: p.ParentID ?? null,
        Name: p.Name?.trim() || 'Untitled Project',
        Description: p.Description?.trim() || null,
        Color: p.Color?.trim() || null,
        Icon: p.Icon?.trim() || null,
        IsPersonal: Boolean(p.OwnerUserID),
        SubprojectCount: childCounts.Get(p.ID) ?? 0,
        LinkedItemCount: linkCounts.Get(p.ID) ?? 0,
        UpdatedAt: parseOptionalDate(p.__mj_UpdatedAt),
    }));
}

/**
 * Loads linked records (`MJ: Project Record Links`) for a selected Project, enriched with
 * entity metadata so tapping any item navigates to its native mobile viewer.
 */
export async function LoadProjectLinks(
    projectId: string,
    options: { ContextUser?: UserInfo } = {},
): Promise<MobileLibraryProjectLink[]> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    const linksEntity = md.EntityByName('MJ: Project Record Links');
    if (!canReadEntity(linksEntity, currentUser)) {
        return [];
    }

    const rv = new RunView();
    const res = await rv.RunView<{
        ID: string;
        ProjectID: string;
        EntityID: string;
        RecordID: string;
        DisplayLabel?: string | null;
        IsPinned?: boolean | null;
        Notes?: string | null;
    }>(
        {
            EntityName: 'MJ: Project Record Links',
            ExtraFilter: `ProjectID='${EscapeSQLString(projectId)}'`,
            Fields: ['ID', 'ProjectID', 'EntityID', 'RecordID', 'DisplayLabel', 'IsPinned', 'Notes'],
            OrderBy: 'IsPinned DESC, SortOrder ASC, __mj_CreatedAt DESC',
            MaxRows: MAX_PROJECT_LINKS,
            ResultType: 'simple',
        },
        currentUser,
    );
    const links: MobileLibraryProjectLink[] = [];
    const entitiesById = IndexByUUID(md.Entities, (e) => e.ID);
    const seenConversationIds = new UUIDSet();
    if (res.Success && res.Results?.length) {
        for (const row of res.Results) {
            if (!row.EntityID || !row.RecordID) continue;
            const entity = entitiesById.Get(row.EntityID);
            if (!entity || !canReadEntity(entity, currentUser)) continue;
            const displayName = entity.DisplayNameOrName || entity.DisplayName || entity.Name;
            const kind = resolveLinkNavigationKind(entity.Name);
            if (kind === 'conversation') {
                seenConversationIds.Add(row.RecordID);
            }
            links.push({
                ID: row.ID,
                ProjectID: row.ProjectID,
                EntityID: entity.ID,
                EntityName: entity.Name,
                EntityDisplayName: displayName,
                RecordID: row.RecordID,
                DisplayLabel: row.DisplayLabel?.trim() || `${displayName} Record`,
                IsPinned: row.IsPinned === true,
                Notes: row.Notes?.trim() || null,
                NavigationKind: kind,
            });
        }
    }

    // Also surface conversations assigned directly to this project via `MJ: Conversations.ProjectID`.
    const conversationsEntity = md.EntityByName('MJ: Conversations');
    if (canReadEntity(conversationsEntity, currentUser) && conversationsEntity) {
        const convRes = await rv.RunView<{ ID: string; Name?: string | null; Description?: string | null }>(
            {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `ProjectID='${EscapeSQLString(projectId)}'`,
                Fields: ['ID', 'Name', 'Description'],
                OrderBy: '__mj_UpdatedAt DESC',
                MaxRows: 100,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (convRes.Success && convRes.Results?.length) {
            for (const c of convRes.Results) {
                if (!c.ID || seenConversationIds.Has(c.ID)) continue;
                seenConversationIds.Add(c.ID);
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
    }
    return links;
}

/**
 * Loads `MJ: Collections` (with artifact counts) and uploaded `MJ: Files` in batched queries.
 */
export async function LoadLibraryCollectionsAndFiles(
    options: { ContextUser?: UserInfo } = {},
): Promise<{ Collections: MobileLibraryCollection[]; Files: MobileLibraryFileItem[] }> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    const rv = new RunView();

    const canReadCollections = canReadEntity(md.EntityByName('MJ: Collections'), currentUser);
    const canReadFiles = canReadEntity(md.EntityByName('MJ: Files'), currentUser);

    let rawCollections: RawCollectionRow[] = [];
    let rawFiles: RawFileRow[] = [];

    if (canReadCollections) {
        const userId = currentUser?.ID?.trim();
        const extraFilter = userId
            ? `(OwnerID='${EscapeSQLString(userId)}' OR OwnerID IS NULL)`
            : 'OwnerID IS NULL';
        const colRes = await rv.RunView<RawCollectionRow>(
            {
                EntityName: 'MJ: Collections',
                ExtraFilter: extraFilter,
                Fields: ['ID', 'ParentID', 'Name', 'Description', 'Color', 'Icon', '__mj_UpdatedAt'],
                OrderBy: 'Sequence ASC, Name ASC',
                MaxRows: MAX_LIBRARY_COLLECTIONS,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (colRes.Success && colRes.Results) {
            rawCollections = colRes.Results;
        }
    }

    if (canReadFiles) {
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
        if (fileRes.Success && fileRes.Results) {
            rawFiles = fileRes.Results;
        }
    }

    const artifactCounts = new UUIDMap<number>();
    if (rawCollections.length > 0 && canReadEntity(md.EntityByName('MJ: Collection Artifacts'), currentUser)) {
        const collectionIds = rawCollections.map((c) => c.ID).filter(Boolean);
        for (const chunk of chunkIds(collectionIds)) {
            const inClause = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const linkRes = await rv.RunView<{ CollectionID: string }>(
                {
                    EntityName: 'MJ: Collection Artifacts',
                    ExtraFilter: `CollectionID IN (${inClause})`,
                    Fields: ['CollectionID'],
                    MaxRows: MAX_PROJECT_LINKS,
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (linkRes.Success && linkRes.Results) {
                for (const row of linkRes.Results) {
                    if (!row.CollectionID) continue;
                    artifactCounts.Set(row.CollectionID, (artifactCounts.Get(row.CollectionID) ?? 0) + 1);
                }
            }
        }
    }

    const collections: MobileLibraryCollection[] = rawCollections.map((c) => ({
        ID: c.ID,
        ParentID: c.ParentID ?? null,
        Name: c.Name?.trim() || 'Untitled Collection',
        Description: c.Description?.trim() || null,
        Color: c.Color?.trim() || null,
        Icon: c.Icon?.trim() || null,
        ArtifactCount: artifactCounts.Get(c.ID) ?? 0,
        UpdatedAt: parseOptionalDate(c.__mj_UpdatedAt),
    }));

    const files: MobileLibraryFileItem[] = rawFiles.map((f) => ({
        ID: f.ID,
        Name: f.Name?.trim() || 'Untitled File',
        Description: f.Description?.trim() || null,
        ContentType: f.ContentType?.trim() || null,
        Category: f.Category?.trim() || null,
        Provider: f.Provider?.trim() || null,
        Status: f.Status?.trim() || 'Uploaded',
        UpdatedAt: parseOptionalDate(f.__mj_UpdatedAt),
    }));

    return { Collections: collections, Files: files };
}

/**
 * Loads the artifacts inside a specific `MJ: Collections` folder (`MJ: Collection Artifacts` → `MJ: Artifacts`).
 */
export async function LoadCollectionArtifacts(
    collectionId: string,
    options: { ContextUser?: UserInfo } = {},
): Promise<RecentArtifactRow[]> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = options.ContextUser ?? md.CurrentUser;
    if (
        !canReadEntity(md.EntityByName('MJ: Collection Artifacts'), currentUser) ||
        !canReadEntity(md.EntityByName('MJ: Artifact Versions'), currentUser) ||
        !canReadEntity(md.EntityByName('MJ: Artifacts'), currentUser)
    ) {
        return [];
    }

    const rv = new RunView();
    const linkRes = await rv.RunView<{ ArtifactVersionID: string }>(
        {
            EntityName: 'MJ: Collection Artifacts',
            ExtraFilter: `CollectionID='${EscapeSQLString(collectionId)}'`,
            Fields: ['ArtifactVersionID'],
            MaxRows: MAX_PROJECT_LINKS,
            ResultType: 'simple',
        },
        currentUser,
    );
    if (!linkRes.Success || !linkRes.Results?.length) {
        return [];
    }

    const versionIds = [...new UUIDSet(linkRes.Results.map((r) => r.ArtifactVersionID).filter(Boolean))];
    if (versionIds.length === 0) return [];

    const artifactIds = new UUIDSet();
    for (const chunk of chunkIds(versionIds)) {
        const inClause = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const verRes = await rv.RunView<{ ArtifactID: string }>(
            {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ID IN (${inClause})`,
                Fields: ['ArtifactID'],
                MaxRows: versionIds.length,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (verRes.Success && verRes.Results) {
            for (const v of verRes.Results) {
                if (v.ArtifactID) artifactIds.Add(v.ArtifactID);
            }
        }
    }

    const ids = [...artifactIds];
    if (ids.length === 0) return [];

    const rows: RecentArtifactRow[] = [];
    for (const chunk of chunkIds(ids)) {
        const inClause = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const artRes = await rv.RunView<{
            ID: string;
            Name?: string | null;
            Description?: string | null;
            Type?: string | null;
            __mj_UpdatedAt?: Date | string | null;
        }>(
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID IN (${inClause}) AND (Visibility IS NULL OR Visibility='Always')`,
                Fields: ['ID', 'Name', 'Description', 'Type', '__mj_UpdatedAt'],
                OrderBy: '__mj_UpdatedAt DESC',
                MaxRows: ids.length,
                ResultType: 'simple',
            },
            currentUser,
        );
        if (artRes.Success && artRes.Results) {
            for (const a of artRes.Results) {
                rows.push({
                    ID: a.ID,
                    Name: a.Name?.trim() || 'Untitled Artifact',
                    Description: a.Description?.trim() || null,
                    ArtifactType: a.Type?.trim() || null,
                    Source: 'artifact',
                    __mj_UpdatedAt: a.__mj_UpdatedAt ?? null,
                });
            }
        }
    }

    return rows;
}

/**
 * Loads the full Mobile Library snapshot (Projects, Docs/Artifacts, Collections & Files) in parallel.
 */
export async function LoadMobileLibrarySnapshot(
    options: { ContextUser?: UserInfo } = {},
): Promise<MobileLibrarySnapshot> {
    const [projects, artifacts, collectionsAndFiles] = await Promise.all([
        LoadLibraryProjects(options).catch(() => [] as MobileLibraryProject[]),
        LoadRecentArtifacts(undefined, options.ContextUser).catch(() => [] as RecentArtifactRow[]),
        LoadLibraryCollectionsAndFiles(options).catch(() => ({
            Collections: [] as MobileLibraryCollection[],
            Files: [] as MobileLibraryFileItem[],
        })),
    ]);

    return {
        Projects: projects,
        Artifacts: artifacts,
        Collections: collectionsAndFiles.Collections,
        Files: collectionsAndFiles.Files,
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
