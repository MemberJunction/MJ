/**
 * @module @memberjunction/messaging-adapters
 * @description Finds reports among artifacts. A report is an artifact that MJ Explorer runs as a
 * live React component (the Report and Component artifact types).
 */

import { LogError, UserInfo } from '@memberjunction/core';
import { SafeJSONParse } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { ArtifactRow, ArtifactVersionRow, FirstText, LoadLatestArtifact, ResolveViewerDriverClass } from './artifact-source.js';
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

/**
 * Loads an artifact as a report, read with the user's permissions.
 *
 * @returns The report, or `null` when the artifact is not a report, has no component spec, or
 * cannot be read.
 */
export async function LoadReportArtifact(artifactId: string, contextUser: UserInfo): Promise<ReportArtifact | null> {
    try {
        const latest = await LoadLatestArtifact(artifactId, contextUser);
        if (!latest || (await ResolveViewerDriverClass(latest.Artifact.TypeID, contextUser)) !== REPORT_VIEWER_DRIVER_CLASS) {
            return null;
        }
        const spec = ParseComponentSpec(latest.Version.Content);
        if (!spec) {
            return null;
        }
        return { Summary: buildSummary(spec, latest.Artifact, latest.Version), Spec: spec, Mockup: readMockup(spec.functionalRequirements) };
    } catch (error) {
        LogError(`Could not read artifact ${artifactId} as a report`, undefined, error);
        return null;
    }
}

/** Reads the component spec from version content, or `null` when it holds none. */
export function ParseComponentSpec(content: string | null): ComponentSpec | null {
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

function buildSummary(spec: ComponentSpec, artifact: ArtifactRow, version: ArtifactVersionRow): ReportSummary {
    const title = FirstText(spec.title, version.Name, artifact.Name, spec.name) ?? 'Report';
    const description = FirstText(spec.description, version.Description, artifact.Description);
    return {
        Title: title,
        Description: description && description.length > MAX_DESCRIPTION_CHARS
            ? `${description.slice(0, MAX_DESCRIPTION_CHARS - 1).trimEnd()}…`
            : description,
    };
}
