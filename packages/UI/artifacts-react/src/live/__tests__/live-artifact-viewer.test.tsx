import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { IMetadataProvider, IRunViewProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { MJLiveArtifactViewer } from '../MJLiveArtifactViewer.js';

function createStubProvider(): IMetadataProvider {
    const runSingleView = async <T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifacts') {
            return {
                Success: true,
                Results: [
                    {
                        ID: 'art-icf-1',
                        Name: 'ICF Live Research Report',
                        Description: 'Live artifact from stub MJAPI',
                        TypeID: 'type-doc',
                        Type: 'Document',
                        __mj_UpdatedAt: '2026-04-01T12:00:00.000Z',
                    },
                ] as unknown as T[],
                UserViewRunID: '',
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
            return {
                Success: true,
                Results: [
                    {
                        ID: 'ver-2',
                        ArtifactID: 'art-icf-1',
                        VersionNumber: 2,
                        Name: 'Final Draft',
                        Description: 'Added executive metrics',
                        Content: '# ICF Live Report\n\nUpdated KPI metrics for Q4.',
                        Configuration: null,
                        __mj_CreatedAt: '2026-04-01T12:00:00.000Z',
                    },
                    {
                        ID: 'ver-1',
                        ArtifactID: 'art-icf-1',
                        VersionNumber: 1,
                        Name: 'Initial Draft',
                        Description: 'Baseline outline',
                        Content: '# ICF Live Report\n\nBaseline KPI outline.',
                        Configuration: null,
                        __mj_CreatedAt: '2026-03-31T12:00:00.000Z',
                    },
                ] as unknown as T[],
                UserViewRunID: '',
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        }
        return {
            Success: true,
            Results: [] as T[],
            UserViewRunID: '',
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
    };

    const provider: Partial<IMetadataProvider & IRunViewProvider> = {
        Entities: [],
        CurrentUser: { ID: 'user-1', Name: 'Test User', Email: 'test@example.com' } as IMetadataProvider['CurrentUser'],
        RunView: runSingleView,
        RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
            Promise.all(paramsList.map((p) => runSingleView(p))),
    };
    return provider as IMetadataProvider;
}

describe('@memberjunction/artifacts-react/live (L3R MJLiveArtifactViewer)', () => {
    afterEach(() => {
        cleanup();
    });

    it('loads a live MJ Artifact with version history and renders MJDocViewer in React', async () => {
        const provider = createStubProvider();
        render(
            <MJLiveArtifactViewer
                Provider={provider}
                ArtifactID="art-icf-1"
                TestId="live-icf-viewer"
            />,
        );

        await waitFor(() => {
            expect(screen.getByTestId('live-icf-viewer').textContent).toContain('ICF Live Research Report');
            expect(screen.getByTestId('live-icf-viewer').textContent).toContain('Updated KPI metrics for Q4.');
        });
    });
});
