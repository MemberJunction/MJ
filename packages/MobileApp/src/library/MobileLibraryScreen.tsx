/**
 * @fileoverview Mobile Library surface (`Projects` | `Docs & Artifacts` | `Collections & Files`).
 *
 * Mounted inside the hosted MJ `Library` application (`LibraryResource` & `FileBrowserResource`),
 * powered by real MJ entities (`MJ: Projects`, `MJ: Project Record Links`, `MJ: Artifacts`,
 * `MJ: Collections`, `MJ: Files`), semantic theme tokens (Light/Dark), and in-place drill-down
 * into Projects, Collections, Docs/Artifacts (via {@link MobileArtifactViewerModal}), Saved Views,
 * Conversations, and Entity Records.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ActivityIndicator,
    FlatList,
    Pressable,
    RefreshControl,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
    type ListRenderItemInfo,
} from 'react-native';
import { router } from 'expo-router';
import { UUIDsEqual } from '@memberjunction/global';
import {
    MobileArtifactViewerModal,
    type ActiveArtifactSheetRequest,
} from '@/artifacts/MobileArtifactViewer';
import {
    ExtractHumanReadablePreview,
    ResolveArtifactVisualMeta,
} from '@/artifacts/parsers/artifact-preview';
import { Icons } from '@/components/Icon';
import type { RecentArtifactRow } from '@/data/services/artifacts';
import {
    FilterLibraryArtifacts,
    FilterLibraryProjects,
    LoadCollectionArtifacts,
    LoadMobileLibrarySnapshot,
    LoadProjectLinks,
    type MobileLibraryCollection,
    type MobileLibraryCollectionArtifactItem,
    type MobileLibraryFileItem,
    type MobileLibraryProject,
    type MobileLibraryProjectLink,
    type MobileLibrarySnapshot,
} from '@/data/services/library';
import { useMJ } from '@/providers/mj-provider';
import {
    COMPACT_HEADER_HEIGHT_PX,
    ComputeHorizontalSafePadding,
    UseHideBottomTabBar,
    UseMobileViewport,
} from '@/navigation/chrome-layout';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

/** Active top-level tab inside Mobile Library. */
export type MobileLibraryTab = 'projects' | 'artifacts' | 'collections';

/** Props for {@link MobileLibraryScreen}. */
export interface MobileLibraryScreenProps {
    readonly InitialTab?: MobileLibraryTab;
}

const LIBRARY_TABS: ReadonlyArray<{ readonly Key: MobileLibraryTab; readonly Label: string }> = [
    { Key: 'projects', Label: 'Projects' },
    { Key: 'artifacts', Label: 'Docs' },
    { Key: 'collections', Label: 'Files' },
];

/** Props for the pure presentational {@link MobileLibraryBody} (exported for unit tests). */
export interface MobileLibraryBodyProps {
    readonly Snapshot: MobileLibrarySnapshot | null;
    readonly Loading: boolean;
    readonly ErrorMessage: string | null;
    readonly ActiveTab: MobileLibraryTab;
    readonly SearchQuery: string;
    readonly ArtifactTypeFilter: string | null;
    readonly SelectedProject: MobileLibraryProject | null;
    readonly SelectedProjectLinks: readonly MobileLibraryProjectLink[];
    readonly LoadingProjectLinks: boolean;
    readonly ProjectLinksError?: string | null;
    readonly SelectedCollection: MobileLibraryCollection | null;
    readonly SelectedCollectionArtifacts: readonly MobileLibraryCollectionArtifactItem[];
    readonly LoadingCollectionArtifacts: boolean;
    readonly CollectionArtifactsError?: string | null;
    readonly OnSelectTab: (tab: MobileLibraryTab) => void;
    readonly OnSearchChange: (q: string) => void;
    readonly OnSelectArtifactType: (typeName: string | null) => void;
    readonly OnOpenProject: (project: MobileLibraryProject) => void;
    readonly OnCloseProject: () => void;
    readonly OnRetryProjectLinks?: () => void;
    readonly OnOpenCollection: (collection: MobileLibraryCollection) => void;
    readonly OnCloseCollection: () => void;
    readonly OnRetryCollectionArtifacts?: () => void;
    readonly OnOpenArtifact: (artifact: RecentArtifactRow | MobileLibraryCollectionArtifactItem) => void;
    readonly OnOpenProjectLink: (link: MobileLibraryProjectLink) => void;
    readonly OnOpenFile: (file: MobileLibraryFileItem) => void;
    readonly OnRefresh: () => void;
}

type ProjectDetailRow =
    | { readonly Kind: 'section-header'; readonly Key: string; readonly Label: string }
    | { readonly Kind: 'subproject'; readonly Key: string; readonly Project: MobileLibraryProject }
    | { readonly Kind: 'link'; readonly Key: string; readonly Link: MobileLibraryProjectLink }
    | { readonly Kind: 'status'; readonly Key: string; readonly Status: 'loading' | 'error' | 'empty' };

type LibraryMainRow =
    | { readonly Kind: 'loading'; readonly Key: string }
    | { readonly Kind: 'global-error'; readonly Key: string; readonly Message: string }
    | { readonly Kind: 'section-header'; readonly Key: string; readonly Label: string }
    | {
          readonly Kind: 'section-error';
          readonly Key: string;
          readonly TestId: string;
          readonly RetryTestId: string;
          readonly Title: string;
          readonly Message: string;
      }
    | {
          readonly Kind: 'empty';
          readonly Key: string;
          readonly Icon: 'folder' | 'book' | 'layers' | 'file';
          readonly Title: string;
          readonly Subtitle: string;
      }
    | { readonly Kind: 'project'; readonly Key: string; readonly Project: MobileLibraryProject }
    | { readonly Kind: 'artifact'; readonly Key: string; readonly Artifact: RecentArtifactRow }
    | { readonly Kind: 'collection'; readonly Key: string; readonly Collection: MobileLibraryCollection }
    | { readonly Kind: 'file'; readonly Key: string; readonly File: MobileLibraryFileItem };

function linkIconForKind(
    kind: MobileLibraryProjectLink['NavigationKind'],
    Colors: MobileColorPalette,
) {
    switch (kind) {
        case 'artifact':
        case 'artifact-version':
            return <Icons.BookOpen size={16} color={Colors.brand} strokeWidth={2.1} />;
        case 'user-view':
            return <Icons.Grid size={16} color={Colors.agentResearch} strokeWidth={2.1} />;
        case 'query':
            return <Icons.Sliders size={16} color={Colors.agentForecaster} strokeWidth={2.1} />;
        case 'dashboard':
            return <Icons.Sparkle size={16} color={Colors.agentAnalyst} strokeWidth={2.1} />;
        case 'conversation':
            return <Icons.MessageSquare size={16} color={Colors.agentAnalyst} strokeWidth={2.1} />;
        case 'inbox-thread':
            return <Icons.Inbox size={16} color={Colors.agentEmailDrafter} strokeWidth={2.1} />;
        case 'collection':
            return <Icons.Layers size={16} color={Colors.brand} strokeWidth={2.1} />;
        case 'record':
        default:
            return <Icons.Database size={16} color={Colors.ink2} strokeWidth={2.1} />;
    }
}

function renderArtifactTypeIcon(typeName: string | null | undefined, Colors: MobileColorPalette) {
    const meta = ResolveArtifactVisualMeta(typeName);
    const Glyph = Icons[meta.Icon];
    const tint = Colors[meta.TintKey];
    return (
        <View style={[artifactBadgeStyle, { backgroundColor: tint }]}>
            <Glyph size={16} color={Colors.inverse} strokeWidth={2.1} />
        </View>
    );
}

const artifactBadgeStyle = {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    flexShrink: 0,
};

/**
 * Pure presentational body for the Mobile Library surface.
 */
export function MobileLibraryBody({
    Snapshot,
    Loading,
    ErrorMessage,
    ActiveTab,
    SearchQuery,
    ArtifactTypeFilter,
    SelectedProject,
    SelectedProjectLinks,
    LoadingProjectLinks,
    ProjectLinksError = null,
    SelectedCollection,
    SelectedCollectionArtifacts,
    LoadingCollectionArtifacts,
    CollectionArtifactsError = null,
    OnSelectTab,
    OnSearchChange,
    OnSelectArtifactType,
    OnOpenProject,
    OnCloseProject,
    OnRetryProjectLinks,
    OnOpenCollection,
    OnCloseCollection,
    OnRetryCollectionArtifacts,
    OnOpenArtifact,
    OnOpenProjectLink,
    OnOpenFile,
    OnRefresh,
}: MobileLibraryBodyProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const viewport = UseMobileViewport();
    const horizPad = ComputeHorizontalSafePadding(viewport.Insets, Spacing.lg);
    const horizMargin = { marginLeft: horizPad.paddingLeft, marginRight: horizPad.paddingRight };
    const breadcrumbHorizPad = ComputeHorizontalSafePadding(viewport.Insets, Spacing.md);
    const listBottomPad = Math.max(viewport.Insets.bottom + 16, 36);
    UseHideBottomTabBar(Boolean(SelectedProject || SelectedCollection), 'library-detail');

    const projects = Snapshot?.Projects ?? [];
    const artifacts = Snapshot?.Artifacts ?? [];
    const collections = Snapshot?.Collections ?? [];
    const files = Snapshot?.Files ?? [];
    const sectionErrors = Snapshot?.Errors;

    const visibleProjects = useMemo(
        () => FilterLibraryProjects(projects, SearchQuery, null),
        [projects, SearchQuery],
    );
    const selectedSubprojects = useMemo(
        () => (SelectedProject ? FilterLibraryProjects(projects, '', SelectedProject.ID) : []),
        [projects, SelectedProject],
    );
    const artifactTypes = useMemo(() => {
        const seen = new Set<string>();
        for (const a of artifacts) {
            const label = a.ArtifactType?.trim();
            if (label) seen.add(label);
        }
        return Array.from(seen).sort((a, b) => a.localeCompare(b));
    }, [artifacts]);
    const visibleArtifacts = useMemo(
        () => FilterLibraryArtifacts(artifacts, SearchQuery, ArtifactTypeFilter),
        [artifacts, SearchQuery, ArtifactTypeFilter],
    );
    const visibleCollections = useMemo(() => {
        const q = SearchQuery.trim().toLowerCase();
        if (!q) return collections;
        return collections.filter(
            (c) => c.Name.toLowerCase().includes(q) || (c.Description ?? '').toLowerCase().includes(q),
        );
    }, [collections, SearchQuery]);
    const visibleFiles = useMemo(() => {
        const q = SearchQuery.trim().toLowerCase();
        if (!q) return files;
        return files.filter(
            (f) =>
                f.Name.toLowerCase().includes(q) ||
                (f.Description ?? '').toLowerCase().includes(q) ||
                (f.Category ?? '').toLowerCase().includes(q),
        );
    }, [files, SearchQuery]);

    const projectDetailRows = useMemo<ProjectDetailRow[]>(() => {
        if (!SelectedProject) return [];
        const rows: ProjectDetailRow[] = [];
        if (selectedSubprojects.length > 0) {
            rows.push({ Kind: 'section-header', Key: 'hdr-subprojects', Label: 'SUBPROJECTS' });
            for (const sub of selectedSubprojects) {
                rows.push({ Kind: 'subproject', Key: `sub-${sub.ID}`, Project: sub });
            }
        }
        rows.push({ Kind: 'section-header', Key: 'hdr-links', Label: 'LINKED ITEMS' });
        if (LoadingProjectLinks) {
            rows.push({ Kind: 'status', Key: 'status-loading', Status: 'loading' });
        } else if (ProjectLinksError) {
            rows.push({ Kind: 'status', Key: 'status-error', Status: 'error' });
        } else if (SelectedProjectLinks.length === 0) {
            rows.push({ Kind: 'status', Key: 'status-empty', Status: 'empty' });
        } else {
            for (const link of SelectedProjectLinks) {
                rows.push({ Kind: 'link', Key: `link-${link.ID}`, Link: link });
            }
        }
        return rows;
    }, [SelectedProject, selectedSubprojects, LoadingProjectLinks, ProjectLinksError, SelectedProjectLinks]);

    const mainListRows = useMemo<LibraryMainRow[]>(() => {
        if (Loading && Snapshot === null) {
            return [{ Kind: 'loading', Key: 'main-loading' }];
        }
        if (ErrorMessage) {
            return [{ Kind: 'global-error', Key: 'main-error', Message: ErrorMessage }];
        }
        if (ActiveTab === 'projects') {
            if (sectionErrors?.Projects && projects.length === 0) {
                return [
                    {
                        Kind: 'section-error',
                        Key: 'err-projects',
                        TestId: 'library-projects-error',
                        RetryTestId: 'library-projects-retry',
                        Title: 'Unable to load projects',
                        Message: sectionErrors.Projects,
                    },
                ];
            }
            if (visibleProjects.length === 0) {
                return [
                    {
                        Kind: 'empty',
                        Key: 'empty-projects',
                        Icon: 'folder',
                        Title: projects.length === 0 ? 'No projects yet' : 'No matching projects',
                        Subtitle:
                            projects.length === 0
                                ? 'Projects and shared folders you have access to will appear here.'
                                : 'Try clearing your search filter.',
                    },
                ];
            }
            return visibleProjects.map((proj) => ({
                Kind: 'project' as const,
                Key: `proj-${proj.ID}`,
                Project: proj,
            }));
        }
        if (ActiveTab === 'artifacts') {
            if (sectionErrors?.Artifacts && artifacts.length === 0) {
                return [
                    {
                        Kind: 'section-error',
                        Key: 'err-artifacts',
                        TestId: 'library-artifacts-error',
                        RetryTestId: 'library-artifacts-retry',
                        Title: 'Unable to load documents',
                        Message: sectionErrors.Artifacts,
                    },
                ];
            }
            if (visibleArtifacts.length === 0) {
                return [
                    {
                        Kind: 'empty',
                        Key: 'empty-artifacts',
                        Icon: 'book',
                        Title:
                            artifacts.length === 0
                                ? 'No documents or artifacts yet'
                                : 'No matching artifacts',
                        Subtitle:
                            artifacts.length === 0
                                ? 'Documents, reports, charts, and data artifacts appear here.'
                                : 'Try adjusting your search or type filter.',
                    },
                ];
            }
            return visibleArtifacts.map((art) => ({
                Kind: 'artifact' as const,
                Key: `art-${art.ID}`,
                Artifact: art,
            }));
        }

        const rows: LibraryMainRow[] = [
            { Kind: 'section-header', Key: 'hdr-collections', Label: 'COLLECTIONS' },
        ];
        if (sectionErrors?.Collections && collections.length === 0) {
            rows.push({
                Kind: 'section-error',
                Key: 'err-collections',
                TestId: 'library-collections-error',
                RetryTestId: 'library-collections-retry',
                Title: 'Unable to load collections',
                Message: sectionErrors.Collections,
            });
        } else if (visibleCollections.length === 0) {
            rows.push({
                Kind: 'empty',
                Key: 'empty-collections',
                Icon: 'layers',
                Title: 'No collections',
                Subtitle: 'Curated artifact collections appear here.',
            });
        } else {
            for (const col of visibleCollections) {
                rows.push({ Kind: 'collection', Key: `col-${col.ID}`, Collection: col });
            }
        }
        rows.push({ Kind: 'section-header', Key: 'hdr-files', Label: 'FILES' });
        if (sectionErrors?.Files && files.length === 0) {
            rows.push({
                Kind: 'section-error',
                Key: 'err-files',
                TestId: 'library-files-error',
                RetryTestId: 'library-files-retry',
                Title: 'Unable to load files',
                Message: sectionErrors.Files,
            });
        } else if (visibleFiles.length === 0) {
            rows.push({
                Kind: 'empty',
                Key: 'empty-files',
                Icon: 'file',
                Title: 'No uploaded files',
                Subtitle: 'Workspace files uploaded to MJ Storage appear here.',
            });
        } else {
            for (const file of visibleFiles) {
                rows.push({ Kind: 'file', Key: `file-${file.ID}`, File: file });
            }
        }
        return rows;
    }, [
        Loading,
        Snapshot,
        ErrorMessage,
        ActiveTab,
        sectionErrors,
        projects.length,
        visibleProjects,
        artifacts.length,
        visibleArtifacts,
        collections.length,
        visibleCollections,
        files.length,
        visibleFiles,
    ]);

    const renderProjectDetailItem = useCallback(
        ({ item }: ListRenderItemInfo<ProjectDetailRow>) => {
            if (item.Kind === 'section-header') {
                return <Text style={styles.sectionLabel}>{item.Label}</Text>;
            }
            if (item.Kind === 'subproject') {
                const sub = item.Project;
                const cleanSubDesc = ExtractHumanReadablePreview(sub.Description);
                return (
                    <Pressable
                        testID={`library-subproject-${sub.ID}`}
                        accessibilityRole="button"
                        onPress={() => OnOpenProject(sub)}
                        style={({ pressed }) => [styles.card, pressed && styles.pressed]}
                    >
                        <View
                            style={[
                                styles.rowTile,
                                { backgroundColor: sub.Color || Colors.brandSoft },
                            ]}
                        >
                            <Icons.Folder
                                size={16}
                                color={sub.Color ? Colors.inverse : Colors.brand}
                            />
                        </View>
                        <View style={styles.cardBody}>
                            <Text style={styles.cardTitle} numberOfLines={1}>
                                {sub.Name}
                            </Text>
                            {cleanSubDesc ? (
                                <Text style={styles.cardSub} numberOfLines={1}>
                                    {cleanSubDesc}
                                </Text>
                            ) : null}
                        </View>
                        <Icons.ChevronRight size={16} color={Colors.ink3} />
                    </Pressable>
                );
            }
            if (item.Kind === 'status') {
                if (item.Status === 'loading') {
                    return (
                        <View style={styles.centerBox}>
                            <ActivityIndicator color={Colors.brand} />
                            <Text style={styles.muted}>Loading project items…</Text>
                        </View>
                    );
                }
                if (item.Status === 'error') {
                    return (
                        <View
                            style={styles.errorCard}
                            testID="library-project-links-error"
                            accessibilityRole="alert"
                        >
                            <Text style={styles.errorTitle}>Unable to load project items</Text>
                            <Text style={styles.errorText}>{ProjectLinksError}</Text>
                            {OnRetryProjectLinks ? (
                                <Pressable
                                    testID="library-project-links-retry"
                                    accessibilityRole="button"
                                    onPress={OnRetryProjectLinks}
                                    style={styles.retryBtn}
                                >
                                    <Text style={styles.retryBtnText}>Retry</Text>
                                </Pressable>
                            ) : null}
                        </View>
                    );
                }
                return (
                    <View style={styles.emptyCard}>
                        <Text style={styles.emptyTitle}>No linked items yet</Text>
                        <Text style={styles.muted}>
                            Docs, saved views, conversations, and records linked to this project appear here.
                        </Text>
                    </View>
                );
            }
            const link = item.Link;
            return (
                <Pressable
                    testID={`library-project-link-${link.ID}`}
                    accessibilityRole="button"
                    onPress={() => OnOpenProjectLink(link)}
                    style={({ pressed }) => [styles.card, pressed && styles.pressed]}
                >
                    <View style={styles.rowIconSoft}>
                        {linkIconForKind(link.NavigationKind, Colors)}
                    </View>
                    <View style={styles.cardBody}>
                        <Text style={styles.cardTitle} numberOfLines={1}>
                            {link.DisplayLabel}
                        </Text>
                        <View style={styles.pillRow}>
                            <View style={styles.pill}>
                                <Text style={styles.pillText}>{link.EntityDisplayName}</Text>
                            </View>
                            {link.IsPinned ? (
                                <View style={styles.pinnedPill}>
                                    <Text style={styles.pinnedPillText}>Pinned</Text>
                                </View>
                            ) : null}
                        </View>
                        {link.Notes ? (
                            <Text style={styles.cardSub} numberOfLines={2}>
                                {ExtractHumanReadablePreview(link.Notes, undefined, link.EntityDisplayName)}
                            </Text>
                        ) : null}
                    </View>
                    <Icons.ChevronRight size={16} color={Colors.ink3} />
                </Pressable>
            );
        },
        [styles, Colors, OnOpenProject, ProjectLinksError, OnRetryProjectLinks, OnOpenProjectLink],
    );

    const renderCollectionArtifactItem = useCallback(
        ({ item: art }: ListRenderItemInfo<MobileLibraryCollectionArtifactItem>) => {
            const cleanSub = ExtractHumanReadablePreview(art.Description, undefined, art.ArtifactType ?? '');
            return (
                <Pressable
                    testID={`library-collection-artifact-${art.ArtifactVersionID}`}
                    accessibilityRole="button"
                    onPress={() => OnOpenArtifact(art)}
                    style={({ pressed }) => [styles.card, pressed && styles.pressed]}
                >
                    {renderArtifactTypeIcon(art.ArtifactType, Colors)}
                    <View style={styles.cardBody}>
                        <Text style={styles.cardTitle} numberOfLines={1}>
                            {art.Name}
                        </Text>
                        {cleanSub ? (
                            <Text style={styles.cardSub} numberOfLines={2}>
                                {cleanSub}
                            </Text>
                        ) : null}
                        {art.ArtifactType || art.VersionNumber !== null ? (
                            <View style={styles.pillRow}>
                                {art.VersionNumber !== null ? (
                                    <View style={styles.pillBrand}>
                                        <Text style={styles.pillBrandText}>v{art.VersionNumber}</Text>
                                    </View>
                                ) : null}
                                {art.ArtifactType ? (
                                    <View style={styles.pill}>
                                        <Text style={styles.pillText}>{art.ArtifactType}</Text>
                                    </View>
                                ) : null}
                            </View>
                        ) : null}
                    </View>
                    <Icons.ChevronRight size={16} color={Colors.ink3} />
                </Pressable>
            );
        },
        [styles, Colors, OnOpenArtifact],
    );

    const renderMainItem = useCallback(
        ({ item }: ListRenderItemInfo<LibraryMainRow>) => {
            switch (item.Kind) {
                case 'loading':
                    return (
                        <View style={styles.centerBox}>
                            <ActivityIndicator color={Colors.brand} />
                            <Text style={styles.muted}>Loading Library…</Text>
                        </View>
                    );
                case 'global-error':
                    return (
                        <View
                            style={styles.errorCard}
                            testID="library-error-state"
                            accessibilityRole="alert"
                        >
                            <Text style={styles.errorTitle}>Unable to load Library</Text>
                            <Text style={styles.errorText}>{item.Message}</Text>
                            <Pressable
                                testID="library-retry-btn"
                                accessibilityRole="button"
                                onPress={OnRefresh}
                                style={styles.retryBtn}
                            >
                                <Text style={styles.retryBtnText}>Retry</Text>
                            </Pressable>
                        </View>
                    );
                case 'section-header':
                    return <Text style={styles.sectionLabel}>{item.Label}</Text>;
                case 'section-error':
                    return (
                        <View
                            style={styles.errorCard}
                            testID={item.TestId}
                            accessibilityRole="alert"
                        >
                            <Text style={styles.errorTitle}>{item.Title}</Text>
                            <Text style={styles.errorText}>{item.Message}</Text>
                            <Pressable
                                testID={item.RetryTestId}
                                accessibilityRole="button"
                                onPress={OnRefresh}
                                style={styles.retryBtn}
                            >
                                <Text style={styles.retryBtnText}>Retry</Text>
                            </Pressable>
                        </View>
                    );
                case 'empty':
                    return (
                        <View style={styles.emptyCard}>
                            {item.Icon === 'folder' ? (
                                <Icons.Folder size={24} color={Colors.ink3} />
                            ) : item.Icon === 'book' ? (
                                <Icons.BookOpen size={24} color={Colors.ink3} />
                            ) : item.Icon === 'layers' ? (
                                <Icons.Layers size={22} color={Colors.ink3} />
                            ) : (
                                <Icons.FileText size={22} color={Colors.ink3} />
                            )}
                            <Text style={styles.emptyTitle}>{item.Title}</Text>
                            <Text style={styles.muted}>{item.Subtitle}</Text>
                        </View>
                    );
                case 'project': {
                    const proj = item.Project;
                    const cleanProjDesc = ExtractHumanReadablePreview(proj.Description);
                    return (
                        <Pressable
                            testID={`library-project-${proj.ID}`}
                            accessibilityRole="button"
                            accessibilityLabel={`Open project ${proj.Name}`}
                            onPress={() => OnOpenProject(proj)}
                            style={({ pressed }) => [styles.card, pressed && styles.pressed]}
                        >
                            <View
                                style={[
                                    styles.rowTile,
                                    { backgroundColor: proj.Color || Colors.brandSoft },
                                ]}
                            >
                                <Icons.Folder
                                    size={17}
                                    color={proj.Color ? Colors.inverse : Colors.brand}
                                />
                            </View>
                            <View style={styles.cardBody}>
                                <Text style={styles.cardTitle} numberOfLines={1}>
                                    {proj.Name}
                                </Text>
                                {cleanProjDesc ? (
                                    <Text style={styles.cardSub} numberOfLines={2}>
                                        {cleanProjDesc}
                                    </Text>
                                ) : null}
                                <View style={styles.pillRow}>
                                    <View style={styles.pill}>
                                        <Text style={styles.pillText}>
                                            {proj.IsPersonal ? 'Personal' : 'Shared'}
                                        </Text>
                                    </View>
                                    {proj.SubprojectCount > 0 ? (
                                        <View style={styles.pill}>
                                            <Text style={styles.pillText}>
                                                {proj.SubprojectCount} subproject
                                                {proj.SubprojectCount === 1 ? '' : 's'}
                                            </Text>
                                        </View>
                                    ) : null}
                                    {proj.LinkedItemCount > 0 ? (
                                        <View style={styles.pillBrand}>
                                            <Text style={styles.pillBrandText}>
                                                {proj.LinkedItemCount} item
                                                {proj.LinkedItemCount === 1 ? '' : 's'}
                                            </Text>
                                        </View>
                                    ) : null}
                                </View>
                            </View>
                            <Icons.ChevronRight size={16} color={Colors.ink3} />
                        </Pressable>
                    );
                }
                case 'artifact': {
                    const art = item.Artifact;
                    const cleanDesc = ExtractHumanReadablePreview(
                        art.Description,
                        undefined,
                        art.ArtifactType ?? '',
                    );
                    return (
                        <Pressable
                            testID={`library-artifact-${art.ID}`}
                            accessibilityRole="button"
                            accessibilityLabel={`Open artifact ${art.Name}`}
                            onPress={() => OnOpenArtifact(art)}
                            style={({ pressed }) => [styles.card, pressed && styles.pressed]}
                        >
                            {renderArtifactTypeIcon(art.ArtifactType, Colors)}
                            <View style={styles.cardBody}>
                                <Text style={styles.cardTitle} numberOfLines={1}>
                                    {art.Name || 'Untitled Artifact'}
                                </Text>
                                {cleanDesc ? (
                                    <Text style={styles.cardSub} numberOfLines={2}>
                                        {cleanDesc}
                                    </Text>
                                ) : null}
                                {art.ArtifactType ? (
                                    <View style={styles.pillRow}>
                                        <View style={styles.pillBrand}>
                                            <Text style={styles.pillBrandText}>
                                                {art.ArtifactType}
                                            </Text>
                                        </View>
                                    </View>
                                ) : null}
                            </View>
                            <Icons.ChevronRight size={16} color={Colors.ink3} />
                        </Pressable>
                    );
                }
                case 'collection': {
                    const col = item.Collection;
                    const cleanColDesc = ExtractHumanReadablePreview(col.Description);
                    return (
                        <Pressable
                            testID={`library-collection-${col.ID}`}
                            accessibilityRole="button"
                            accessibilityLabel={`Open collection ${col.Name}`}
                            onPress={() => OnOpenCollection(col)}
                            style={({ pressed }) => [styles.card, pressed && styles.pressed]}
                        >
                            <View
                                style={[
                                    styles.rowTile,
                                    { backgroundColor: col.Color || Colors.brandSoft },
                                ]}
                            >
                                <Icons.Layers
                                    size={16}
                                    color={col.Color ? Colors.inverse : Colors.brand}
                                />
                            </View>
                            <View style={styles.cardBody}>
                                <Text style={styles.cardTitle} numberOfLines={1}>
                                    {col.Name}
                                </Text>
                                {cleanColDesc ? (
                                    <Text style={styles.cardSub} numberOfLines={1}>
                                        {cleanColDesc}
                                    </Text>
                                ) : null}
                                <View style={styles.pillRow}>
                                    <View style={styles.pill}>
                                        <Text style={styles.pillText}>
                                            {col.ArtifactCount} item
                                            {col.ArtifactCount === 1 ? '' : 's'}
                                        </Text>
                                    </View>
                                </View>
                            </View>
                            <Icons.ChevronRight size={16} color={Colors.ink3} />
                        </Pressable>
                    );
                }
                case 'file': {
                    const file = item.File;
                    return (
                        <Pressable
                            testID={`library-file-${file.ID}`}
                            accessibilityRole="button"
                            accessibilityLabel={`Open file ${file.Name}`}
                            onPress={() => OnOpenFile(file)}
                            style={({ pressed }) => [styles.card, pressed && styles.pressed]}
                        >
                            <View style={styles.rowIconSoft}>
                                <Icons.FileText size={16} color={Colors.ink2} />
                            </View>
                            <View style={styles.cardBody}>
                                <Text style={styles.cardTitle} numberOfLines={1}>
                                    {file.Name}
                                </Text>
                                <View style={styles.pillRow}>
                                    {file.ContentType ? (
                                        <View style={styles.pill}>
                                            <Text style={styles.pillText} numberOfLines={1}>
                                                {file.ContentType}
                                            </Text>
                                        </View>
                                    ) : null}
                                    {file.Category ? (
                                        <View style={styles.pillBrand}>
                                            <Text style={styles.pillBrandText} numberOfLines={1}>
                                                {file.Category}
                                            </Text>
                                        </View>
                                    ) : null}
                                </View>
                            </View>
                            <Icons.ChevronRight size={16} color={Colors.ink3} />
                        </Pressable>
                    );
                }
            }
        },
        [styles, Colors, OnRefresh, OnOpenProject, OnOpenArtifact, OnOpenCollection, OnOpenFile],
    );

    // Project Drill-Down View
    if (SelectedProject) {
        const projectHeader = (
            <View style={styles.detailHeaderCard}>
                <View style={styles.detailHeaderTop}>
                    <View
                        style={[
                            styles.projectTile,
                            { backgroundColor: SelectedProject.Color || Colors.brand },
                        ]}
                    >
                        <Icons.Folder size={18} color={Colors.inverse} />
                    </View>
                    <View style={styles.detailHeaderText}>
                        <Text style={styles.detailTitle} testID="library-project-detail-title">
                            {SelectedProject.Name}
                        </Text>
                        <Text style={styles.detailMeta}>
                            {SelectedProject.IsPersonal ? 'Personal project' : 'Shared project'} ·{' '}
                            {selectedSubprojects.length} subproject
                            {selectedSubprojects.length === 1 ? '' : 's'} · {SelectedProjectLinks.length}{' '}
                            linked item{SelectedProjectLinks.length === 1 ? '' : 's'}
                        </Text>
                    </View>
                </View>
                {(() => {
                    const cleanSelectedProjDesc = ExtractHumanReadablePreview(SelectedProject.Description);
                    return cleanSelectedProjDesc ? (
                        <Text style={styles.detailDescription}>{cleanSelectedProjDesc}</Text>
                    ) : null;
                })()}
            </View>
        );

        return (
            <View style={styles.root} testID="library-project-detail">
                <View
                    style={[
                        styles.breadcrumbBar,
                        viewport.IsLandscape && styles.breadcrumbBarLandscape,
                        breadcrumbHorizPad,
                    ]}
                >
                    <Pressable
                        testID="library-project-back"
                        accessibilityRole="button"
                        accessibilityLabel="Back to Projects"
                        onPress={OnCloseProject}
                        style={styles.backBtn}
                    >
                        <Icons.ChevronLeft size={18} color={Colors.brand} />
                        <Text style={styles.backLabel}>Projects</Text>
                    </Pressable>
                </View>

                <FlatList
                    testID="library-project-detail-list"
                    data={projectDetailRows}
                    keyExtractor={(item) => item.Key}
                    renderItem={renderProjectDetailItem}
                    ListHeaderComponent={projectHeader}
                    contentContainerStyle={[styles.list, horizPad, { paddingBottom: listBottomPad }]}
                    showsVerticalScrollIndicator={false}
                />
            </View>
        );
    }

    // Collection Drill-Down View
    if (SelectedCollection) {
        const collectionHeader = (
            <View style={styles.detailHeaderCard}>
                <View style={styles.detailHeaderTop}>
                    <View
                        style={[
                            styles.projectTile,
                            { backgroundColor: SelectedCollection.Color || Colors.brand },
                        ]}
                    >
                        <Icons.Layers size={18} color={Colors.inverse} />
                    </View>
                    <View style={styles.detailHeaderText}>
                        <Text style={styles.detailTitle} testID="library-collection-detail-title">
                            {SelectedCollection.Name}
                        </Text>
                        <Text style={styles.detailMeta}>
                            {SelectedCollectionArtifacts.length} document
                            {SelectedCollectionArtifacts.length === 1 ? '' : 's'}
                        </Text>
                    </View>
                </View>
                {(() => {
                    const cleanSelectedColDesc = ExtractHumanReadablePreview(SelectedCollection.Description);
                    return cleanSelectedColDesc ? (
                        <Text style={styles.detailDescription}>{cleanSelectedColDesc}</Text>
                    ) : null;
                })()}
            </View>
        );

        const collectionEmpty = LoadingCollectionArtifacts ? (
            <View style={styles.centerBox}>
                <ActivityIndicator color={Colors.brand} />
                <Text style={styles.muted}>Loading collection items…</Text>
            </View>
        ) : CollectionArtifactsError ? (
            <View
                style={styles.errorCard}
                testID="library-collection-artifacts-error"
                accessibilityRole="alert"
            >
                <Text style={styles.errorTitle}>Unable to load collection items</Text>
                <Text style={styles.errorText}>{CollectionArtifactsError}</Text>
                {OnRetryCollectionArtifacts ? (
                    <Pressable
                        testID="library-collection-artifacts-retry"
                        accessibilityRole="button"
                        onPress={OnRetryCollectionArtifacts}
                        style={styles.retryBtn}
                    >
                        <Text style={styles.retryBtnText}>Retry</Text>
                    </Pressable>
                ) : null}
            </View>
        ) : (
            <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>This collection is empty</Text>
                <Text style={styles.muted}>
                    Artifacts saved into this collection appear here.
                </Text>
            </View>
        );

        return (
            <View style={styles.root} testID="library-collection-detail">
                <View
                    style={[
                        styles.breadcrumbBar,
                        viewport.IsLandscape && styles.breadcrumbBarLandscape,
                        breadcrumbHorizPad,
                    ]}
                >
                    <Pressable
                        testID="library-collection-back"
                        accessibilityRole="button"
                        accessibilityLabel="Back to Collections"
                        onPress={OnCloseCollection}
                        style={styles.backBtn}
                    >
                        <Icons.ChevronLeft size={18} color={Colors.brand} />
                        <Text style={styles.backLabel}>Collections</Text>
                    </Pressable>
                </View>

                <FlatList
                    testID="library-collection-detail-list"
                    data={
                        LoadingCollectionArtifacts || CollectionArtifactsError
                            ? []
                            : SelectedCollectionArtifacts
                    }
                    keyExtractor={(art) => art.ArtifactVersionID}
                    renderItem={renderCollectionArtifactItem}
                    ListHeaderComponent={collectionHeader}
                    ListEmptyComponent={collectionEmpty}
                    contentContainerStyle={[styles.list, horizPad, { paddingBottom: listBottomPad }]}
                    showsVerticalScrollIndicator={false}
                />
            </View>
        );
    }

    const tabCount = (key: MobileLibraryTab): number => {
        if (key === 'projects') return projects.length;
        if (key === 'artifacts') return artifacts.length;
        return collections.length + files.length;
    };

    const segmentedNode = (
        <View
            style={[
                styles.segmentedWrap,
                viewport.IsLandscape ? styles.segmentedWrapLandscape : horizMargin,
            ]}
            accessibilityRole="tablist"
        >
            {LIBRARY_TABS.map((tab) => {
                const active = ActiveTab === tab.Key;
                const count = tabCount(tab.Key);
                return (
                    <Pressable
                        key={tab.Key}
                        testID={`library-tab-${tab.Key}`}
                        accessibilityRole="tab"
                        accessibilityState={{ selected: active }}
                        onPress={() => OnSelectTab(tab.Key)}
                        style={[styles.segmentedBtn, active && styles.segmentedBtnActive]}
                    >
                        <Text style={[styles.segmentedLabel, active && styles.segmentedLabelActive]} numberOfLines={1}>
                            {tab.Label}
                        </Text>
                        {count > 0 ? (
                            <View style={[styles.segmentedBadge, active && styles.segmentedBadgeActive]}>
                                <Text style={[styles.segmentedBadgeText, active && styles.segmentedBadgeTextActive]}>
                                    {count}
                                </Text>
                            </View>
                        ) : null}
                    </Pressable>
                );
            })}
        </View>
    );

    const searchNode = (
        <View style={[styles.searchBox, viewport.IsLandscape ? styles.searchBoxLandscape : horizMargin]}>
            <Icons.Search size={15} color={Colors.ink3} />
            <TextInput
                testID="library-search-input"
                value={SearchQuery}
                onChangeText={OnSearchChange}
                placeholder={
                    ActiveTab === 'projects'
                        ? 'Search projects…'
                        : ActiveTab === 'artifacts'
                          ? 'Search docs, charts & artifacts…'
                          : 'Search collections & files…'
                }
                placeholderTextColor={Colors.ink3}
                style={styles.searchInput}
                autoCapitalize="none"
            />
            {SearchQuery.length > 0 ? (
                <Pressable
                    testID="library-search-clear"
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Clear search"
                    onPress={() => OnSearchChange('')}
                >
                    <Icons.X size={14} color={Colors.ink3} />
                </Pressable>
            ) : null}
        </View>
    );

    return (
        <View style={styles.root} testID="mobile-library-screen">
            {viewport.IsLandscape ? (
                <View style={[styles.landscapeControlsRow, horizPad]} testID="library-landscape-controls">
                    {segmentedNode}
                    {searchNode}
                </View>
            ) : (
                <>
                    {segmentedNode}
                    {searchNode}
                </>
            )}

            {/* Artifact type filter rail on Docs & Artifacts tab */}
            {ActiveTab === 'artifacts' && artifactTypes.length > 1 ? (
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.typeRail}
                    contentContainerStyle={[styles.typeContent, horizPad]}
                >
                    <Pressable
                        testID="library-artifact-type-all"
                        style={[styles.typeChip, ArtifactTypeFilter === null && styles.typeChipActive]}
                        onPress={() => OnSelectArtifactType(null)}
                    >
                        <Text
                            style={[
                                styles.typeChipText,
                                ArtifactTypeFilter === null && styles.typeChipTextActive,
                            ]}
                        >
                            All Types
                        </Text>
                    </Pressable>
                    {artifactTypes.map((typeName) => {
                        const active =
                            ArtifactTypeFilter !== null &&
                            ArtifactTypeFilter.toLowerCase() === typeName.toLowerCase();
                        return (
                            <Pressable
                                key={typeName}
                                testID={`library-artifact-type-${typeName}`}
                                style={[styles.typeChip, active && styles.typeChipActive]}
                                onPress={() => OnSelectArtifactType(active ? null : typeName)}
                            >
                                <Text
                                    style={[
                                        styles.typeChipText,
                                        active && styles.typeChipTextActive,
                                    ]}
                                >
                                    {typeName}
                                </Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
            ) : null}

            {/* Main virtualized content list */}
            <FlatList
                testID="library-main-list"
                data={mainListRows}
                keyExtractor={(item) => item.Key}
                renderItem={renderMainItem}
                contentContainerStyle={[styles.list, horizPad, { paddingBottom: listBottomPad }]}
                showsVerticalScrollIndicator={false}
                refreshControl={
                    <RefreshControl refreshing={Loading} onRefresh={OnRefresh} tintColor={Colors.brand} />
                }
            />
        </View>
    );
}

/**
 * Stateful Mobile Library workspace screen backed by {@link LoadMobileLibrarySnapshot}.
 */
export function MobileLibraryScreen({ InitialTab = 'projects' }: MobileLibraryScreenProps) {
    const { status } = useMJ();
    const [snapshot, setSnapshot] = useState<MobileLibrarySnapshot | null>(null);
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<MobileLibraryTab>(InitialTab);
    const [searchQuery, setSearchQuery] = useState<string>('');
    const [artifactTypeFilter, setArtifactTypeFilter] = useState<string | null>(null);

    const [projectStack, setProjectStack] = useState<MobileLibraryProject[]>([]);
    const [projectLinks, setProjectLinks] = useState<MobileLibraryProjectLink[]>([]);
    const [loadingProjectLinks, setLoadingProjectLinks] = useState<boolean>(false);
    const [projectLinksError, setProjectLinksError] = useState<string | null>(null);

    const [selectedCollection, setSelectedCollection] = useState<MobileLibraryCollection | null>(null);
    const [collectionArtifacts, setCollectionArtifacts] = useState<MobileLibraryCollectionArtifactItem[]>([]);
    const [loadingCollectionArtifacts, setLoadingCollectionArtifacts] = useState<boolean>(false);
    const [collectionArtifactsError, setCollectionArtifactsError] = useState<string | null>(null);

    const [activeArtifact, setActiveArtifact] = useState<ActiveArtifactSheetRequest | null>(null);
    const requestEpochRef = useRef(0);
    const detailEpochRef = useRef(0);
    const projectStackRef = useRef<MobileLibraryProject[]>(projectStack);
    projectStackRef.current = projectStack;

    useEffect(() => {
        return () => {
            requestEpochRef.current += 1;
            detailEpochRef.current += 1;
        };
    }, []);

    const refresh = useCallback(async () => {
        if (status !== 'ready') {
            setLoading(false);
            return;
        }
        const epoch = ++requestEpochRef.current;
        setLoading(true);
        setError(null);
        try {
            const loaded = await LoadMobileLibrarySnapshot();
            if (requestEpochRef.current !== epoch) return;
            setSnapshot(loaded);
            // If user starts on Projects and has 0 projects but has artifacts, stay on their chosen tab cleanly.
        } catch (err) {
            if (requestEpochRef.current !== epoch) return;
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            if (requestEpochRef.current === epoch) {
                setLoading(false);
            }
        }
    }, [status]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const selectedProject = projectStack.length > 0 ? projectStack[projectStack.length - 1] : null;

    const loadProjectLinksForId = useCallback((projectId: string) => {
        const epoch = ++detailEpochRef.current;
        setLoadingProjectLinks(true);
        setProjectLinksError(null);
        setProjectLinks([]);
        void LoadProjectLinks(projectId)
            .then((links) => {
                if (detailEpochRef.current === epoch) setProjectLinks(links);
            })
            .catch((err) => {
                if (detailEpochRef.current === epoch) {
                    setProjectLinks([]);
                    setProjectLinksError(err instanceof Error ? err.message : String(err));
                }
            })
            .finally(() => {
                if (detailEpochRef.current === epoch) setLoadingProjectLinks(false);
            });
    }, []);

    const handleOpenProject = useCallback(
        (project: MobileLibraryProject) => {
            setProjectStack((prev) => {
                const existingIdx = prev.findIndex((p) => UUIDsEqual(p.ID, project.ID));
                return existingIdx >= 0 ? prev.slice(0, existingIdx + 1) : [...prev, project];
            });
            loadProjectLinksForId(project.ID);
        },
        [loadProjectLinksForId],
    );

    const handleCloseProject = useCallback(() => {
        const next = projectStackRef.current.slice(0, -1);
        const parent = next.length > 0 ? next[next.length - 1] : null;
        setProjectStack(next);
        if (parent) {
            loadProjectLinksForId(parent.ID);
        } else {
            detailEpochRef.current += 1;
            setLoadingProjectLinks(false);
            setProjectLinksError(null);
            setProjectLinks([]);
        }
    }, [loadProjectLinksForId]);

    const loadCollectionArtifactsForId = useCallback((collectionId: string) => {
        const epoch = ++detailEpochRef.current;
        setLoadingCollectionArtifacts(true);
        setCollectionArtifactsError(null);
        setCollectionArtifacts([]);
        void LoadCollectionArtifacts(collectionId)
            .then((rows) => {
                if (detailEpochRef.current === epoch) setCollectionArtifacts(rows);
            })
            .catch((err) => {
                if (detailEpochRef.current === epoch) {
                    setCollectionArtifacts([]);
                    setCollectionArtifactsError(err instanceof Error ? err.message : String(err));
                }
            })
            .finally(() => {
                if (detailEpochRef.current === epoch) setLoadingCollectionArtifacts(false);
            });
    }, []);

    const handleOpenCollection = useCallback(
        (collection: MobileLibraryCollection) => {
            setSelectedCollection(collection);
            loadCollectionArtifactsForId(collection.ID);
        },
        [loadCollectionArtifactsForId],
    );

    const handleOpenArtifact = useCallback(
        (artifact: RecentArtifactRow | MobileLibraryCollectionArtifactItem) => {
            const versionId =
                'ArtifactVersionID' in artifact && artifact.ArtifactVersionID
                    ? artifact.ArtifactVersionID
                    : null;
            setActiveArtifact({
                ArtifactID: artifact.ID,
                ...(versionId ? { ArtifactVersionID: versionId } : {}),
                Source: artifact.Source ?? 'artifact',
            });
        },
        [],
    );

    const handleOpenProjectLink = useCallback(
        (link: MobileLibraryProjectLink) => {
            if (link.NavigationKind === 'artifact') {
                setActiveArtifact({
                    ArtifactID: link.RecordID,
                    Source: link.EntityName.toLowerCase().includes('conversation')
                        ? 'conversation-artifact'
                        : 'artifact',
                });
                return;
            }
            if (link.NavigationKind === 'artifact-version') {
                setActiveArtifact({
                    ArtifactID: link.ResolvedArtifactID || link.RecordID,
                    ArtifactVersionID: link.RecordID,
                    Source: link.EntityName.toLowerCase().includes('conversation')
                        ? 'conversation-artifact'
                        : 'artifact',
                });
                return;
            }
            if (link.NavigationKind === 'user-view') {
                router.push({ pathname: '/explorer/view/[id]', params: { id: link.RecordID } });
                return;
            }
            if (link.NavigationKind === 'query') {
                router.push({ pathname: '/explorer/query/[id]', params: { id: link.RecordID } });
                return;
            }
            if (link.NavigationKind === 'dashboard') {
                router.push({ pathname: '/explorer/dashboard/[id]', params: { id: link.RecordID } });
                return;
            }
            if (link.NavigationKind === 'conversation') {
                router.push({ pathname: '/chat/[id]', params: { id: link.RecordID } });
                return;
            }
            if (link.NavigationKind === 'inbox-thread') {
                if (link.EntityName.trim().toLowerCase() === 'mj: user notifications') {
                    router.push({ pathname: '/inbox', params: { notificationId: link.RecordID } });
                } else {
                    router.push({ pathname: '/inbox', params: { threadKey: link.RecordID, openDetail: '1' } });
                }
                return;
            }
            if (link.NavigationKind === 'collection') {
                const matched = (snapshot?.Collections ?? []).find((c) => UUIDsEqual(c.ID, link.RecordID));
                if (matched) {
                    setProjectStack([]);
                    handleOpenCollection(matched);
                    return;
                }
            }
            router.push({
                pathname: '/explorer/record/[id]',
                params: { id: link.RecordID, entity: link.EntityName },
            });
        },
        [snapshot?.Collections, handleOpenCollection],
    );

    const handleOpenFile = useCallback((file: MobileLibraryFileItem) => {
        router.push({
            pathname: '/explorer/record/[id]',
            params: { id: file.ID, entity: 'MJ: Files' },
        });
    }, []);

    return (
        <>
            <MobileLibraryBody
                Snapshot={snapshot}
                Loading={loading}
                ErrorMessage={error}
                ActiveTab={activeTab}
                SearchQuery={searchQuery}
                ArtifactTypeFilter={artifactTypeFilter}
                SelectedProject={selectedProject}
                SelectedProjectLinks={projectLinks}
                LoadingProjectLinks={loadingProjectLinks}
                ProjectLinksError={projectLinksError}
                SelectedCollection={selectedCollection}
                SelectedCollectionArtifacts={collectionArtifacts}
                LoadingCollectionArtifacts={loadingCollectionArtifacts}
                CollectionArtifactsError={collectionArtifactsError}
                OnSelectTab={(tab) => {
                    detailEpochRef.current += 1;
                    setActiveTab(tab);
                    setProjectStack([]);
                    setProjectLinks([]);
                    setProjectLinksError(null);
                    setLoadingProjectLinks(false);
                    setSelectedCollection(null);
                    setCollectionArtifacts([]);
                    setCollectionArtifactsError(null);
                    setLoadingCollectionArtifacts(false);
                }}
                OnSearchChange={setSearchQuery}
                OnSelectArtifactType={setArtifactTypeFilter}
                OnOpenProject={handleOpenProject}
                OnCloseProject={handleCloseProject}
                OnRetryProjectLinks={
                    selectedProject ? () => loadProjectLinksForId(selectedProject.ID) : undefined
                }
                OnOpenCollection={handleOpenCollection}
                OnCloseCollection={() => {
                    detailEpochRef.current += 1;
                    setSelectedCollection(null);
                    setCollectionArtifacts([]);
                    setCollectionArtifactsError(null);
                    setLoadingCollectionArtifacts(false);
                }}
                OnRetryCollectionArtifacts={
                    selectedCollection
                        ? () => loadCollectionArtifactsForId(selectedCollection.ID)
                        : undefined
                }
                OnOpenArtifact={handleOpenArtifact}
                OnOpenProjectLink={handleOpenProjectLink}
                OnOpenFile={handleOpenFile}
                OnRefresh={() => void refresh()}
            />
            <MobileArtifactViewerModal
                Request={activeArtifact}
                OnClose={() => setActiveArtifact(null)}
            />
        </>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        root: { flex: 1, backgroundColor: Colors.bg },
        landscapeControlsRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: Spacing.sm,
            paddingTop: Spacing.xs,
            paddingBottom: Spacing.xs,
        },
        segmentedWrap: {
            flexDirection: 'row',
            marginTop: Spacing.xs,
            marginBottom: Spacing.xs,
            padding: 3,
            borderRadius: Radius.lg,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            gap: 4,
        },
        segmentedWrapLandscape: {
            flex: 1,
            marginTop: 0,
            marginBottom: 0,
        },
        segmentedBtn: {
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
            minHeight: 34,
            paddingVertical: 6,
            paddingHorizontal: 8,
            borderRadius: Radius.md,
        },
        segmentedBtnActive: {
            backgroundColor: Colors.surface,
            ...Shadow.card,
        },
        segmentedLabel: { fontSize: 13, fontWeight: Type.medium, color: Colors.ink3 },
        segmentedLabelActive: { fontWeight: Type.semibold, color: Colors.ink },
        segmentedBadge: {
            minWidth: 20,
            paddingHorizontal: 6,
            paddingVertical: 1,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            alignItems: 'center',
        },
        segmentedBadgeActive: { backgroundColor: Colors.brandSoft },
        segmentedBadgeText: { fontSize: 11, fontWeight: Type.bold, color: Colors.ink2 },
        segmentedBadgeTextActive: { color: Colors.brand },

        searchBox: {
            marginTop: Spacing.xs,
            marginBottom: Spacing.xs,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            height: 40,
            borderRadius: Radius.lg,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 9,
            paddingHorizontal: 12,
        },
        searchBoxLandscape: {
            flex: 1,
            marginTop: 0,
            marginBottom: 0,
            height: 38,
        },
        searchInput: { flex: 1, fontSize: 13.5, color: Colors.ink, padding: 0 },

        typeRail: { flexGrow: 0, flexShrink: 0, minHeight: 40 },
        typeContent: {
            paddingHorizontal: Spacing.lg,
            paddingVertical: 6,
            gap: 7,
            alignItems: 'center',
            flexDirection: 'row',
        },
        typeChip: {
            minHeight: 28,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            justifyContent: 'center',
            flexShrink: 0,
        },
        typeChipActive: { backgroundColor: Colors.brandSoft, borderColor: Colors.brand },
        typeChipText: { fontSize: 12, fontWeight: Type.medium, color: Colors.ink2 },
        typeChipTextActive: { color: Colors.brand, fontWeight: Type.semibold },

        list: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.xs, paddingBottom: 36, gap: 10 },
        section: { gap: 8 },
        sectionLabel: {
            fontSize: 11,
            fontWeight: Type.bold,
            letterSpacing: 0.8,
            color: Colors.ink3,
            marginTop: 4,
            marginLeft: 2,
        },
        centerBox: { paddingVertical: 40, alignItems: 'center', gap: 10 },
        emptyCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 24,
            alignItems: 'center',
            gap: 8,
        },
        emptyTitle: { fontSize: 15, fontWeight: Type.semibold, color: Colors.ink },
        muted: { fontSize: 13, color: Colors.ink3, textAlign: 'center', lineHeight: 19 },
        errorCard: {
            backgroundColor: Colors.dangerSoft,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.danger,
            padding: 20,
            alignItems: 'center',
            gap: 8,
        },
        errorTitle: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.danger, textAlign: 'center' },
        errorText: { fontSize: 13, color: Colors.danger, textAlign: 'center', lineHeight: 19 },
        retryBtn: {
            marginTop: 4,
            paddingHorizontal: 16,
            paddingVertical: 8,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        retryBtnText: { fontSize: 13, fontWeight: Type.semibold, color: Colors.brand },

        card: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 13,
            ...Shadow.card,
        },
        pressed: { opacity: 0.82 },
        rowTile: {
            width: 38,
            height: 38,
            borderRadius: 10,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        rowIconSoft: {
            width: 38,
            height: 38,
            borderRadius: 10,
            backgroundColor: Colors.brandSoft,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        cardBody: { flex: 1, gap: 3, minWidth: 0 },
        cardTitle: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.ink },
        cardSub: { fontSize: 12.5, color: Colors.ink3, lineHeight: 17 },
        pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 3 },
        pill: {
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
        },
        pillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink2 },
        pillBrand: {
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        pillBrandText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.brand },
        pinnedPill: {
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.warnSoft,
        },
        pinnedPillText: { fontSize: 11, fontWeight: Type.semibold, color: Colors.warn },

        breadcrumbBar: {
            paddingVertical: 8,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
            backgroundColor: Colors.bg,
        },
        breadcrumbBarLandscape: {
            height: COMPACT_HEADER_HEIGHT_PX,
            paddingVertical: 0,
            justifyContent: 'center',
        },
        backBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            alignSelf: 'flex-start',
            paddingVertical: 4,
            paddingHorizontal: 4,
        },
        backLabel: { fontSize: 14.5, fontWeight: Type.semibold, color: Colors.brand },
        detailHeaderCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            gap: 10,
            ...Shadow.card,
        },
        detailHeaderTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
        projectTile: {
            width: 42,
            height: 42,
            borderRadius: 12,
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
        },
        detailHeaderText: { flex: 1, minWidth: 0 },
        detailTitle: { fontSize: 17, fontWeight: Type.bold, color: Colors.ink },
        detailMeta: { fontSize: 12, color: Colors.ink3, marginTop: 2 },
        detailDescription: { fontSize: 13.5, color: Colors.ink2, lineHeight: 19 },
    });
