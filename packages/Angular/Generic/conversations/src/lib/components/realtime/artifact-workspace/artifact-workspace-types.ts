/**
 * Shared types and collaborative-artifact partitioning helpers for the
 * `ArtifactWorkspace` realtime channel in `@memberjunction/ng-conversations`.
 */

export const ARTIFACT_WORKSPACE_CHANNEL_KEY = 'ArtifactWorkspace';
export const ARTIFACT_WORKSPACE_CLIENT_PLUGIN_CLASS = 'RealtimeArtifactWorkspaceChannel';
export const ARTIFACT_WORKSPACE_SERVER_PLUGIN_CLASS = 'ArtifactWorkspaceChannelServer';

export const COLLABORATIVE_ARTIFACT_TYPES: ReadonlySet<string> = new Set([
  'markdown document',
  'excel spreadsheet',
  'presentation',
  'whiteboard diagram',
  'whiteboard',
  'diagram',
  'workflow',
  'media',
  'image production',
  'video production',
  'audio production',
]);

export const COLLABORATIVE_ARTIFACT_DRIVERS: ReadonlySet<string> = new Set([
  'markdownartifactviewerplugin',
  'spreadsheetartifactviewerplugin',
  'slidedeckartifactviewerplugin',
  'whiteboardartifactviewerplugin',
  'diagramartifactviewerplugin',
  'workflowartifactviewerplugin',
  'mediastudioviewerplugin',
  'videoproductionviewerplugin',
]);

/**
 * Returns true if an artifact descriptor identifies a collaborative document,
 * spreadsheet, slide deck, or whiteboard (partitioned away from `InteractiveComponent`).
 */
export function IsCollaborativeArtifactDescriptor(
  artifactTypeName?: string,
  driverClass?: string,
): boolean {
  const normalizedType = artifactTypeName?.trim().toLowerCase();
  if (normalizedType && COLLABORATIVE_ARTIFACT_TYPES.has(normalizedType)) {
    return true;
  }
  const normalizedDriver = driverClass?.trim().toLowerCase();
  if (normalizedDriver && COLLABORATIVE_ARTIFACT_DRIVERS.has(normalizedDriver)) {
    return true;
  }
  return false;
}

/**
 * Returns true if the descriptor explicitly identifies a Component artifact.
 */
export function IsComponentArtifactDescriptor(
  artifactTypeName?: string,
  driverClass?: string,
): boolean {
  const normalizedType = artifactTypeName?.trim().toLowerCase();
  const normalizedDriver = driverClass?.trim().toLowerCase();
  return normalizedType === 'component' || normalizedDriver === 'componentartifactviewerplugin';
}

export type ArtifactSelectionDomain =
  | 'document'
  | 'spreadsheet'
  | 'slides'
  | 'whiteboard'
  | 'diagram'
  | 'workflow'
  | 'media';

export type DiagramSelectionElementKind = 'node' | 'edge' | 'group' | 'annotation' | 'canvas';

export interface ArtifactSelectionAnchor {
  domain: ArtifactSelectionDomain;
  heading?: string;
  blockId?: string;
  quote?: string;
  sheet?: string;
  range?: string;
  slideNumber?: number;
  slideId?: string;
  elementId?: string;
  pageId?: string;
  elementKind?: DiagramSelectionElementKind;
  point?: { x: number; y: number };
  mediaKind?: 'image' | 'video' | 'audio';
  beatId?: string;
  lineId?: string;
  startOffsetTicks?: number;
  endOffsetTicks?: number;
  variantId?: string;
  renditionId?: string;
  regionX?: number;
  regionY?: number;
  regionWidth?: number;
  regionHeight?: number;
}

export interface ArtifactSelectionDelta {
  instanceId: string;
  artifactId: string;
  artifactTypeName?: string;
  anchor: ArtifactSelectionAnchor;
}

export type ArtifactWorkspaceViewMode = 'edit' | 'suggest' | 'diff' | 'present';

export interface ArtifactViewerNavigationAnchor {
  AnchorType?: 'DocBlock' | 'SheetRange' | 'SlideRegion' | 'TimelineRange' | 'ImageRegion';
  Sheet?: string;
  Range?: string;
  SlideNumber?: number;
  SlideID?: string;
  ElementID?: string;
  PageID?: string;
  ElementKind?: DiagramSelectionElementKind;
  Point?: { X: number; Y: number };
  Heading?: string;
  BlockID?: string;
  BeatID?: string;
  LineID?: string;
  StartOffsetTicks?: number;
  EndOffsetTicks?: number;
  VariantID?: string;
  RenditionID?: string;
  RegionX?: number;
  RegionY?: number;
  RegionWidth?: number;
  RegionHeight?: number;
  HighlightMs?: number;
}

export interface ArtifactNavigateToAnchorPayload extends ArtifactViewerNavigationAnchor {
  InstanceID: string;
  ArtifactID: string;
}

export interface ArtifactWorkspaceOpenPayload {
  ArtifactID: string;
  ArtifactVersionID?: string;
  VersionNumber?: number;
  Name: string;
  ArtifactTypeName?: string;
  DriverClass?: string;
  CanEdit?: boolean;
}

export interface ArtifactWorkspaceRecord {
  readonly InstanceID: string;
  ArtifactID: string;
  ArtifactVersionID?: string;
  VersionNumber?: number;
  Name: string;
  ArtifactTypeName?: string;
  DriverClass?: string;
  CanEdit?: boolean;
  Selection?: ArtifactSelectionAnchor | null;
  ViewMode?: ArtifactWorkspaceViewMode;
  LastUpdatedAt: number;
}

export interface ArtifactWorkspaceConfig {
  AutoOpenDelegatedArtifacts: boolean;
  SwapToNewerVersions: boolean;
  MaxInstances: number;
}

export const DEFAULT_ARTIFACT_WORKSPACE_CONFIG: Readonly<ArtifactWorkspaceConfig> = Object.freeze({
  AutoOpenDelegatedArtifacts: true,
  SwapToNewerVersions: true,
  MaxInstances: 6,
});
