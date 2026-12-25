import { StrictMode } from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { EntityInfo, IMetadataProvider, IRunViewProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { MJLiveArtifactViewer } from '../MJLiveArtifactViewer.js';

const ARTIFACT_DOC_ID = '11111111-1111-4111-8111-111111111111';
const ARTIFACT_HTML_ID = '22222222-2222-4222-8222-222222222222';
const TYPE_DOC_ID = 'aaaa1111-1111-4111-8111-111111111111';
const TYPE_HTML_ID = 'aaaa2222-2222-4222-8222-222222222222';
const VER_DOC_2_ID = 'bbbb2222-2222-4222-8222-222222222222';
const VER_DOC_1_ID = 'bbbb1111-1111-4111-8111-111111111111';
const VER_HTML_1_ID = 'cccc1111-1111-4111-8111-111111111111';

function createAccountsEntity(): EntityInfo {
    const fields = [
        {
            Name: 'ID',
            DisplayName: 'ID',
            DisplayNameOrName: 'ID',
            Type: 'uniqueidentifier',
            SQLFullType: 'uniqueidentifier',
            IsPrimaryKey: true,
            IsBinaryFieldType: false,
            EntityFieldValues: [],
        },
        {
            Name: 'Name',
            DisplayName: 'Account Name',
            DisplayNameOrName: 'Account Name',
            Type: 'nvarchar',
            SQLFullType: 'nvarchar(200)',
            IsPrimaryKey: false,
            IsBinaryFieldType: false,
            EntityFieldValues: [],
        },
    ];
    return {
        ID: 'dddd1111-1111-4111-8111-111111111111',
        Name: 'Accounts',
        DisplayNameOrName: 'Accounts',
        Fields: fields,
        PrimaryKeys: [fields[0]],
        NameField: fields[1],
        FieldLevelSecurityApplies: false,
        GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        GetDeniedReadFields: () => [],
        GetDeniedUpdateFields: () => [],
    } as unknown as EntityInfo;
}

function createStubProvider(): IMetadataProvider {
    const accountsEntity = createAccountsEntity();
    const docMarkdown = [
        '# ICF Live Report',
        '',
        'Updated KPI metrics for Q4.',
        '',
        ':::mj-block {"BlockID":"live-accts","Kind":"EntityView","Title":"Live Accounts","EntityName":"Accounts","Mode":"Live"}',
        ':::',
        '',
        ':::mj-block {"BlockID":"frozen-empty","Kind":"EntityView","Title":"Frozen Empty","Mode":"Frozen","FrozenSnapshot":{"Rows":[]}}',
        ':::',
    ].join('\n');

    const runSingleView = async <T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> => {
        if (params.EntityName === 'MJ: Artifact Types') {
            return {
                Success: true,
                Results: [
                    { ID: TYPE_DOC_ID, Name: 'Document', DriverClass: 'MarkdownArtifactViewerPlugin' },
                    { ID: TYPE_HTML_ID, Name: 'HTML', DriverClass: 'HtmlArtifactViewerPlugin' },
                ] as unknown as T[],
                UserViewRunID: '',
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        }
        if (params.EntityName === 'MJ: Artifacts') {
            const isHtml = params.ExtraFilter?.includes(ARTIFACT_HTML_ID);
            return {
                Success: true,
                Results: [
                    isHtml
                        ? {
                            ID: ARTIFACT_HTML_ID,
                            Name: 'Interactive HTML Report',
                            Description: 'Sandboxed HTML preview',
                            TypeID: TYPE_HTML_ID,
                            __mj_UpdatedAt: '2026-04-02T12:00:00.000Z',
                        }
                        : {
                            ID: ARTIFACT_DOC_ID,
                            Name: 'ICF Live Research Report',
                            Description: 'Live artifact from stub MJAPI',
                            TypeID: TYPE_DOC_ID,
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
            if (params.ExtraFilter?.includes(VER_DOC_2_ID)) {
                return {
                    Success: true,
                    Results: [{ ID: VER_DOC_2_ID, Content: docMarkdown, Configuration: null }] as unknown as T[],
                    UserViewRunID: '',
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            if (params.ExtraFilter?.includes(VER_HTML_1_ID)) {
                return {
                    Success: true,
                    Results: [{ ID: VER_HTML_1_ID, Content: '<h1>HTML Preview</h1><script>alert(1)</script>', Configuration: null }] as unknown as T[],
                    UserViewRunID: '',
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            if (params.ExtraFilter?.includes(ARTIFACT_HTML_ID)) {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: VER_HTML_1_ID,
                            ArtifactID: ARTIFACT_HTML_ID,
                            VersionNumber: 1,
                            Name: 'v1',
                            Configuration: null,
                            __mj_CreatedAt: '2026-04-02T12:00:00.000Z',
                        },
                    ] as unknown as T[],
                    UserViewRunID: '',
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                };
            }
            return {
                Success: true,
                Results: [
                    {
                        ID: VER_DOC_2_ID,
                        ArtifactID: ARTIFACT_DOC_ID,
                        VersionNumber: 2,
                        Name: 'Final Draft',
                        Configuration: null,
                        __mj_CreatedAt: '2026-04-01T12:00:00.000Z',
                    },
                    {
                        ID: VER_DOC_1_ID,
                        ArtifactID: ARTIFACT_DOC_ID,
                        VersionNumber: 1,
                        Name: 'Initial Draft',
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
        if (params.EntityName === 'Accounts') {
            return {
                Success: true,
                Results: [{ ID: 'a1', Name: 'Blue Cypress' }] as unknown as T[],
                UserViewRunID: '',
                RowCount: 1,
                TotalRowCount: 1,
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
        Entities: [accountsEntity],
        EntityByName: (name: string) => (name === 'Accounts' ? accountsEntity : undefined),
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

    it('loads under React StrictMode, hydrates live :::mj-block portals, renders frozen snapshots, and switches ArtifactID (C1, H1, M2, M26)', async () => {
        const provider = createStubProvider();
        const { rerender, container } = render(
            <StrictMode>
                <MJLiveArtifactViewer
                    Provider={provider}
                    ArtifactID={ARTIFACT_DOC_ID}
                    TestId="live-icf-viewer"
                />
            </StrictMode>,
        );

        // C1: Renders cleanly under StrictMode (does not hang on destroyed session)
        // H1: Live :::mj-block portal transitions from placeholder to hydrated DataGrid row ("Blue Cypress")
        // M26: Frozen empty snapshot shows "Frozen snapshot (0 rows)" instead of hanging on "Hydrating..."
        await waitFor(() => {
            const text = screen.getByTestId('live-icf-viewer').textContent ?? '';
            expect(text).toContain('ICF Live Research Report');
            expect(text).toContain('Updated KPI metrics for Q4.');
            expect(text).toContain('Blue Cypress');
            expect(text).toContain('Frozen snapshot (0 rows)');
        });

        // C1 + M2: Switching ArtifactID to an HTML artifact loads cleanly and renders a sandboxed iframe (never contenteditable)
        rerender(
            <StrictMode>
                <MJLiveArtifactViewer
                    Provider={provider}
                    ArtifactID={ARTIFACT_HTML_ID}
                    TestId="live-icf-viewer"
                />
            </StrictMode>,
        );

        await waitFor(() => {
            expect(screen.getByTestId('live-icf-viewer').textContent).toContain('Interactive HTML Report');
            const iframe = container.querySelector<HTMLIFrameElement>('iframe.mj-live-html-sandbox');
            expect(iframe).not.toBeNull();
            expect(iframe?.getAttribute('sandbox')).toBe('');
            expect(iframe?.getAttribute('srcdoc')).toContain('HTML Preview');
            expect(iframe?.getAttribute('srcdoc')).not.toContain('<script>');
        });
    });
});
