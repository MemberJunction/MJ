/**
 * @module @memberjunction/messaging-adapters
 * @description Finds reports among artifacts. A report is an artifact that MJ Explorer runs as a
 * live React component (the Report and Component artifact types).
 */

import { LogError, RunView, UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, MJArtifactEntity, MJArtifactTypeEntity, MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse, UUIDSet } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { ReportSummary } from './types.js';

/** The artifact viewer class MJ Explorer uses to run an artifact as a live component. */
export const REPORT_VIEWER_DRIVER_CLASS = 'ComponentArtifactViewerPlugin';

/** Keeps the description in a chat reply to a few lines. */
const MAX_DESCRIPTION_CHARS = 300;

/** A report artifact: its summary for the reply and the component spec that draws it. */
export interface ReportArtifact {
    /** Title and description for the reply. */
    Summary: ReportSummary;
    /** The component spec from the artifact's latest version. */
    Spec: ComponentSpec;
    /**
     * The HTML under the `## Mockup` heading of the spec's functional requirements, or `null`.
     * Agents write the mockup before the component code, with sample data.
     */
    Mockup: string | null;
}

/** The `## Mockup` heading line in functional requirements. */
const MOCKUP_HEADING = /^##[ \t]+Mockup[ \t]*$/im;

/** The next level-1 or level-2 heading, where the mockup section ends. */
const NEXT_SECTION_HEADING = /^#{1,2}[ \t]/m;

type ArtifactRow = Pick<MJArtifactEntity, 'ID' | 'Name' | 'Description' | 'TypeID'>;
type VersionRow = Pick<MJArtifactVersionEntity, 'ID' | 'VersionNumber' | 'Name' | 'Description' | 'Content'>;

/**
 * Loads an artifact as a report, read with the user's permissions.
 *
 * @returns The report, or `null` when the artifact is not a report, has no component spec, or
 * cannot be read.
 */
export async function LoadReportArtifact(artifactId: string, contextUser: UserInfo): Promise<ReportArtifact | null> {
    try {
        const rows = await loadArtifactRows(artifactId, contextUser);
        if (!rows || !(await isReportType(rows.artifact.TypeID, contextUser))) {
            return null;
        }
        const spec = parseSpec(rows.version.Content);
        if (!spec) {
            return null;
        }
        return { Summary: buildSummary(spec, rows.artifact, rows.version), Spec: spec, Mockup: readMockup(spec.functionalRequirements) };
    } catch (error) {
        LogError(`Could not read artifact ${artifactId} as a report`, undefined, error);
        return null;
    }
}

/** Reads the artifact and its latest version in one round trip. */
async function loadArtifactRows(
    artifactId: string,
    contextUser: UserInfo
): Promise<{ artifact: ArtifactRow; version: VersionRow } | null> {
    const id = EscapeSQLString(artifactId);
    const [artifactResult, versionResult] = await new RunView().RunViews<ArtifactRow | VersionRow>([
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
            Fields: ['ID', 'VersionNumber', 'Name', 'Description', 'Content'],
            ResultType: 'simple',
            MaxRows: 1,
        },
    ], contextUser);
    const artifact = artifactResult?.Success ? artifactResult.Results[0] as ArtifactRow | undefined : undefined;
    const version = versionResult?.Success ? versionResult.Results[0] as VersionRow | undefined : undefined;
    return artifact && version ? { artifact, version } : null;
}

/** True when Explorer shows this artifact type, or the nearest parent type with a viewer, as a live component. */
async function isReportType(typeId: string, contextUser: UserInfo): Promise<boolean> {
    const engine = ArtifactMetadataEngine.Instance;
    await engine.Config(false, contextUser);
    let type: MJArtifactTypeEntity | undefined = engine.FindArtifactTypeByID(typeId);
    const visited = new UUIDSet();
    while (type && !type.DriverClass && type.ParentID && !visited.Has(type.ID)) {
        visited.Add(type.ID);
        type = engine.FindArtifactTypeByID(type.ParentID);
    }
    return type?.DriverClass === REPORT_VIEWER_DRIVER_CLASS;
}

/** Reads the component spec from version content, or `null` when it holds none. */
function parseSpec(content: string | null): ComponentSpec | null {
    if (!content) {
        return null;
    }
    const spec = SafeJSONParse<ComponentSpec>(content);
    return spec && typeof spec === 'object' && typeof spec.name === 'string' ? spec : null;
}

/** Returns the text of the `## Mockup` section, up to the next section, or `null` when there is none. */
function readMockup(requirements: string | null | undefined): string | null {
    if (typeof requirements !== 'string') {
        return null;
    }
    const heading = MOCKUP_HEADING.exec(requirements);
    if (!heading) {
        return null;
    }
    const rest = requirements.slice(heading.index + heading[0].length);
    const next = NEXT_SECTION_HEADING.exec(rest);
    const section = (next ? rest.slice(0, next.index) : rest).trim();
    return section || null;
}

function buildSummary(spec: ComponentSpec, artifact: ArtifactRow, version: VersionRow): ReportSummary {
    const title = firstText(spec.title, version.Name, artifact.Name, spec.name) ?? 'Report';
    const description = firstText(spec.description, version.Description, artifact.Description);
    return {
        Title: title,
        Description: description && description.length > MAX_DESCRIPTION_CHARS
            ? `${description.slice(0, MAX_DESCRIPTION_CHARS - 1).trimEnd()}…`
            : description,
    };
}

function firstText(...values: Array<string | null | undefined>): string | null {
    for (const value of values) {
        const trimmed = typeof value === 'string' ? value.trim() : '';
        if (trimmed) {
            return trimmed;
        }
    }
    return null;
}
