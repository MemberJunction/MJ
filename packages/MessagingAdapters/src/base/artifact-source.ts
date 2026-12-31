/**
 * @module @memberjunction/messaging-adapters
 * @description Reads an artifact and its latest version, and finds the MJ Explorer viewer for its type.
 */

import { IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, MJArtifactEntity, MJArtifactTypeEntity, MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet } from '@memberjunction/global';

/** The artifact fields a chat reply uses. */
export type ArtifactRow = Pick<MJArtifactEntity, 'ID' | 'Name' | 'Description' | 'TypeID'>;

/** The artifact version fields a chat reply uses. */
export type ArtifactVersionRow = Pick<MJArtifactVersionEntity,
    'ID' | 'VersionNumber' | 'Name' | 'Description' | 'Content' | 'Configuration' | 'ContentMode' | 'FileID' | 'FileName' | 'MimeType' | 'ContentSizeBytes'>;

/** An artifact and its latest version. */
export interface LatestArtifact {
    Artifact: ArtifactRow;
    Version: ArtifactVersionRow;
}

/**
 * Reads the artifact and its latest version in one round trip, with the user's permissions.
 *
 * @returns The artifact and version, or `null` when either cannot be read.
 */
export async function LoadLatestArtifact(artifactId: string, contextUser: UserInfo): Promise<LatestArtifact | null> {
    const id = EscapeSQLString(artifactId);
    const [artifactResult, versionResult] = await new RunView().RunViews<ArtifactRow | ArtifactVersionRow>([
        {
            EntityName: 'MJ: Artifacts',
            ExtraFilter: `ID='${id}'`,
            Fields: ['ID', 'Name', 'Description', 'TypeID'],
            ResultType: 'simple',
            MaxRows: 1,
        },
        {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${id}'`,
            OrderBy: 'VersionNumber DESC',
            Fields: ['ID', 'VersionNumber', 'Name', 'Description', 'Content', 'Configuration', 'ContentMode', 'FileID', 'FileName', 'MimeType', 'ContentSizeBytes'],
            ResultType: 'simple',
            MaxRows: 1,
        },
    ], contextUser);
    const artifact = artifactResult?.Success ? artifactResult.Results[0] as ArtifactRow | undefined : undefined;
    const version = versionResult?.Success ? versionResult.Results[0] as ArtifactVersionRow | undefined : undefined;
    return artifact && version ? { Artifact: artifact, Version: version } : null;
}

const PROTECTED_LEAF_DRIVERS: Readonly<Record<string, string>> = Object.freeze({
    diagram: 'DiagramArtifactViewerPlugin',
    workflow: 'WorkflowArtifactViewerPlugin',
});

/** Title-only messaging summary for protected leaves such as Diagram and Workflow (§2.2). */
export interface TitleOnlyArtifactMessage {
    ArtifactID: string;
    VersionID: string;
    VersionNumber: number;
    Title: string;
    ArtifactTypeName: string;
    DriverClass: string | null;
    TitleOnly: true;
}

function getArtifactMetadataEngine(provider?: IMetadataProvider): ArtifactMetadataEngine {
    if (provider) {
        return ArtifactMetadataEngine.GetProviderInstance(provider, ArtifactMetadataEngine) as ArtifactMetadataEngine;
    }
    return ArtifactMetadataEngine.Instance;
}

/**
 * The viewer class MJ Explorer uses for an artifact type: checks the leaf first and enforces
 * protected leaf precedence (Diagram / Workflow never fall back to a generic parent viewer),
 * then walks the nearest parent type with cycle protection (§2.2, Pass 2B Patch 11).
 *
 * @returns The viewer class, or `null` when no type in the chain has one.
 */
export async function ResolveViewerDriverClass(
    typeId: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<string | null> {
    const engine = getArtifactMetadataEngine(provider);
    await engine.Config(false, contextUser, provider);
    const leaf: MJArtifactTypeEntity | undefined = engine.FindArtifactTypeByID(typeId);
    if (!leaf) {
        return null;
    }

    const leafNameNorm = (leaf.Name ?? '').trim().toLowerCase();
    const leafDriver = leaf.DriverClass?.trim() || null;
    if (leafNameNorm in PROTECTED_LEAF_DRIVERS) {
        const expected = PROTECTED_LEAF_DRIVERS[leafNameNorm];
        // Never feed a Workflow leaf into a generic JSON or Diagram editable viewer (§2.2).
        if (leafNameNorm === 'workflow' && (leafDriver === 'DiagramArtifactViewerPlugin' || leafDriver === 'JsonArtifactViewerPlugin')) {
            return expected;
        }
        return leafDriver ?? expected;
    }

    let type: MJArtifactTypeEntity | undefined = leaf;
    const visited = new UUIDSet();
    while (type && !type.DriverClass && type.ParentID) {
        if (visited.Has(type.ID)) {
            return null;
        }
        visited.Add(type.ID);
        const parent = engine.FindArtifactTypeByID(type.ParentID);
        if (!parent || visited.Has(parent.ID)) {
            return null;
        }
        type = parent;
    }
    return type?.DriverClass?.trim() || null;
}

/**
 * Returns `true` when the artifact type must use title-only messaging in Slack/Teams replies
 * (omitting raw JSON, card bindings, and execution text per §2.2).
 */
export async function IsTitleOnlyMessagingArtifact(
    typeId: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<boolean> {
    const engine = getArtifactMetadataEngine(provider);
    await engine.Config(false, contextUser, provider);
    const policy = engine.ResolveArtifactCapabilityPolicy(typeId);
    return policy.MessagingMode === 'title-only';
}

/**
 * Builds a safe title-only messaging summary for Diagram and Workflow artifacts without
 * including raw content, card queries, prompts, or execution details (§2.2).
 */
export async function BuildTitleOnlyArtifactMessage(
    latest: LatestArtifact,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<TitleOnlyArtifactMessage | null> {
    const engine = getArtifactMetadataEngine(provider);
    await engine.Config(false, contextUser, provider);
    const leaf = engine.FindArtifactTypeByID(latest.Artifact.TypeID);
    const policy = engine.ResolveArtifactCapabilityPolicy(latest.Artifact.TypeID);
    if (policy.MessagingMode !== 'title-only') {
        return null;
    }
    const driverClass = await ResolveViewerDriverClass(latest.Artifact.TypeID, contextUser, provider);
    return {
        ArtifactID: latest.Artifact.ID,
        VersionID: latest.Version.ID,
        VersionNumber: latest.Version.VersionNumber,
        Title: FirstText(latest.Version.Name, latest.Artifact.Name) ?? 'Untitled Diagram',
        ArtifactTypeName: leaf?.Name ?? 'Diagram',
        DriverClass: driverClass,
        TitleOnly: true,
    };
}

/** The first value that is a string with text, trimmed, or `null` when there is none. */
export function FirstText(...values: unknown[]): string | null {
    for (const value of values) {
        const trimmed = typeof value === 'string' ? value.trim() : '';
        if (trimmed) {
            return trimmed;
        }
    }
    return null;
}
