/**
 * Unit tests for report-artifact.ts — finding a report (an artifact Explorer runs as a live
 * component) and reading its spec.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, UserInfo } from '@memberjunction/core';
import { LoadReportArtifact } from '../base/report-artifact.js';

const state = vi.hoisted(() => ({
    types: [] as Array<{ ID: string; ParentID: string | null; DriverClass: string | null }>,
    artifact: null as Record<string, unknown> | null,
    version: null as Record<string, unknown> | null,
    runViewsCalls: [] as Array<{ params: Array<Record<string, unknown>>; user: unknown }>,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, RunView: vi.fn(), LogError: vi.fn(), LogStatus: vi.fn() };
});

vi.mock('@memberjunction/core-entities', () => ({
    ArtifactMetadataEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            FindArtifactTypeByID: (id: string) => state.types.find((t) => t.ID === id),
        },
    },
}));

const sender = { ID: 'user-alice', Email: 'alice@example.com' } as UserInfo;

const reportSpec = {
    name: 'SalesByRegion',
    title: 'Sales by Region',
    description: 'Revenue per region this quarter.',
    type: 'report',
    location: 'embedded',
    code: 'function SalesByRegion() { return null; }',
};

beforeEach(() => {
    state.types = [
        { ID: 'type-report', ParentID: null, DriverClass: 'ComponentArtifactViewerPlugin' },
        { ID: 'type-skip-report', ParentID: 'type-report', DriverClass: null },
        { ID: 'type-pdf', ParentID: null, DriverClass: 'PdfArtifactViewerPlugin' },
    ];
    state.artifact = { ID: 'art-1', Name: 'Artifact name', Description: 'Artifact description', TypeID: 'type-report' };
    state.version = { ID: 'ver-2', VersionNumber: 2, Name: null, Description: null, Content: JSON.stringify(reportSpec) };
    state.runViewsCalls = [];
    vi.mocked(RunView).mockImplementation(() => ({
        RunViews: vi.fn(async (params: Array<Record<string, unknown>>, user: unknown) => {
            state.runViewsCalls.push({ params, user });
            return [
                { Success: true, Results: state.artifact ? [state.artifact] : [] },
                { Success: true, Results: state.version ? [state.version] : [] },
            ];
        }),
    }) as unknown as RunView);
});

describe('LoadReportArtifact', () => {
    it('returns the title, description and spec of a report, read as the sender', async () => {
        const report = await LoadReportArtifact('art-1', sender);

        expect(report?.Summary).toEqual({ Title: 'Sales by Region', Description: 'Revenue per region this quarter.' });
        expect(report?.Spec.code).toBe(reportSpec.code);
        expect(state.runViewsCalls[0].user).toBe(sender);
    });

    it('finds the report viewer on a parent artifact type', async () => {
        state.artifact = { ...state.artifact, TypeID: 'type-skip-report' };

        const report = await LoadReportArtifact('art-1', sender);

        expect(report?.Summary.Title).toBe('Sales by Region');
    });

    it('returns null for an artifact that Explorer does not run as a live component', async () => {
        state.artifact = { ...state.artifact, TypeID: 'type-pdf' };

        expect(await LoadReportArtifact('art-1', sender)).toBeNull();
    });

    it('reads the HTML mockup from the requirements, up to the next section', async () => {
        const requirements = '# Sales by Region\n\nA summary.\n\n## Mockup\n\n<div>Mockup</div>\n\n## FUNC: Functional Requirements\n\nText.';
        state.version = { ...state.version, Content: JSON.stringify({ ...reportSpec, code: undefined, functionalRequirements: requirements }) };

        const report = await LoadReportArtifact('art-1', sender);

        expect(report?.Mockup).toBe('<div>Mockup</div>');
    });

    it('returns null when the latest version holds no component spec', async () => {
        state.version = { ...state.version, Content: 'not json' };

        expect(await LoadReportArtifact('art-1', sender)).toBeNull();
    });
});
