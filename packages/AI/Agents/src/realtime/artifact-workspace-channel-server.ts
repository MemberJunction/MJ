/**
 * @fileoverview Server-side channel plugin for the **Artifact Workspace** channel (`ArtifactWorkspace`).
 *
 * Paired with the browser's `RealtimeArtifactWorkspaceChannel` (`@memberjunction/ng-conversations`)
 * via the `MJ: AI Agent Channels` metadata row `Name: 'ArtifactWorkspace'`
 * (`ServerPluginClass: 'ArtifactWorkspaceChannelServer'`, `ClientPluginClass: 'RealtimeArtifactWorkspaceChannel'`).
 *
 * Uses `ClientOnlyChannelServer` because live editing, outline inspection, and persistence are driven
 * by `GovernedArtifactService` + `MJArtifactCollaborationServer` (`/collaboration/yjs`) and the signed-in
 * user's Angular artifact viewers (`SpreadsheetArtifactViewerPlugin`, `MarkdownArtifactViewerPlugin`,
 * `SlideDeckArtifactViewerPlugin`, `MediaStudioViewerPlugin`, `VideoProductionViewerPlugin`).
 * Recognizes collaborative Docs, Sheets, Slides, Whiteboard, Workflow, and the full Media family
 * (`Media`, `Image Production`, `Video Production`, `Audio Production`) for live realtime collaboration.
 *
 * @module @memberjunction/ai-agents
 */

import { BaseRealtimeChannelServer } from '@memberjunction/ai';
import { IsMediaArtifactTypeName, MEDIA_ARTIFACT_TYPE_NAMES } from '@memberjunction/artifacts-core';
import { RegisterClass } from '@memberjunction/global';
import { ClientOnlyChannelServer, LoadClientOnlyChannelServer } from './client-only-channel-server';

/** Stable channel name matching the `MJ: AI Agent Channels` metadata seed. */
export const ARTIFACT_WORKSPACE_CHANNEL_NAME = 'ArtifactWorkspace';

/** Collaborative Media artifact types supported inside live realtime `ArtifactWorkspace` tabs. */
export const ARTIFACT_WORKSPACE_MEDIA_TYPE_NAMES: readonly string[] = MEDIA_ARTIFACT_TYPE_NAMES;

/** Viewer plugin driver classes serving Media artifacts inside `ArtifactWorkspace`. */
export const ARTIFACT_WORKSPACE_MEDIA_DRIVER_CLASSES = [
    'MediaStudioViewerPlugin',
    'VideoProductionViewerPlugin',
] as const;

/** Complete list of collaborative artifact type names recognized by `ArtifactWorkspace`. */
export const ARTIFACT_WORKSPACE_SUPPORTED_TYPE_NAMES: readonly string[] = [
    'Markdown Document',
    'Excel Spreadsheet',
    'Presentation',
    'Whiteboard',
    'Workflow',
    ...MEDIA_ARTIFACT_TYPE_NAMES,
];

/** Canonical domain classification for artifacts hosted in a realtime `ArtifactWorkspace` session. */
export type ArtifactWorkspaceDomain =
    | 'document'
    | 'spreadsheet'
    | 'slides'
    | 'whiteboard'
    | 'workflow'
    | 'media';

/**
 * Resolves the collaborative workspace domain for an artifact type name, returning `'media'`
 * for `Media`, `Image Production`, `Video Production`, and `Audio Production`.
 */
export function ResolveArtifactWorkspaceDomain(
    typeName: string | null | undefined,
): ArtifactWorkspaceDomain | null {
    if (typeof typeName !== 'string' || !typeName.trim()) {
        return null;
    }
    if (IsMediaArtifactTypeName(typeName)) {
        return 'media';
    }
    const lower = typeName.trim().toLowerCase();
    if (lower === 'markdown document' || lower === 'document' || lower === 'markdown') {
        return 'document';
    }
    if (lower === 'excel spreadsheet' || lower === 'spreadsheet') {
        return 'spreadsheet';
    }
    if (lower === 'presentation' || lower === 'slides' || lower === 'slide deck') {
        return 'slides';
    }
    if (lower === 'whiteboard' || lower === 'whiteboard diagram') {
        return 'whiteboard';
    }
    if (lower === 'workflow') {
        return 'workflow';
    }
    return null;
}

/**
 * Returns `true` when `typeName` is a collaborative workspace artifact type supported by
 * `ArtifactWorkspace`, including `Media`, `Image Production`, `Video Production`, and `Audio Production`.
 */
export function IsArtifactWorkspaceSupportedType(typeName: string | null | undefined): boolean {
    return ResolveArtifactWorkspaceDomain(typeName) !== null;
}

/**
 * Resolves the default Angular viewer plugin `DriverClass` for a workspace artifact type when
 * `ArtifactMetadataEngine` has not already supplied one.
 */
export function ResolveArtifactWorkspaceDefaultDriverClass(
    typeName: string | null | undefined,
): string | null {
    if (typeof typeName !== 'string' || !typeName.trim()) {
        return null;
    }
    const lower = typeName.trim().toLowerCase();
    if (lower === 'video production') {
        return 'VideoProductionViewerPlugin';
    }
    if (IsMediaArtifactTypeName(typeName)) {
        return 'MediaStudioViewerPlugin';
    }
    switch (ResolveArtifactWorkspaceDomain(typeName)) {
        case 'document':
            return 'MarkdownArtifactViewerPlugin';
        case 'spreadsheet':
            return 'SpreadsheetArtifactViewerPlugin';
        case 'slides':
            return 'SlideDeckArtifactViewerPlugin';
        case 'whiteboard':
            return 'WhiteboardArtifactViewerPlugin';
        case 'workflow':
            return 'WorkflowArtifactViewerPlugin';
        default:
            return null;
    }
}

@RegisterClass(BaseRealtimeChannelServer, 'ArtifactWorkspaceChannelServer')
export class ArtifactWorkspaceChannelServer extends ClientOnlyChannelServer {
    public override get ChannelName(): string {
        return ARTIFACT_WORKSPACE_CHANNEL_NAME;
    }

    /** Lists all collaborative artifact types recognized by the realtime ArtifactWorkspace channel. */
    public GetSupportedArtifactTypeNames(): readonly string[] {
        return ARTIFACT_WORKSPACE_SUPPORTED_TYPE_NAMES;
    }

    /** Returns `true` when `typeName` is recognized for live realtime ArtifactWorkspace collaboration. */
    public IsSupportedArtifactType(typeName: string | null | undefined): boolean {
        return IsArtifactWorkspaceSupportedType(typeName);
    }

    /** Returns `true` when `typeName` belongs to the `Media` family (`Media`, `Image/Video/Audio Production`). */
    public IsMediaArtifactType(typeName: string | null | undefined): boolean {
        return IsMediaArtifactTypeName(typeName);
    }

    /** Resolves the workspace collaboration domain for `typeName` (`'media'` for Media types). */
    public ResolveWorkspaceDomain(typeName: string | null | undefined): ArtifactWorkspaceDomain | null {
        return ResolveArtifactWorkspaceDomain(typeName);
    }
}

/**
 * Tree-shaking prevention for {@link ArtifactWorkspaceChannelServer}'s `@RegisterClass` registration.
 */
export function LoadArtifactWorkspaceChannelServer(): void {
    LoadClientOnlyChannelServer();
}
