import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
    BuildBindingKey,
    BuildErdDiagramDocumentFromCapture,
    ComputeErdFieldSignatureHash,
    type DiagramDocument,
    type ErdFieldDescriptor,
} from '@memberjunction/diagram-core';
import {
    LiveRecordPreviewCard,
    MJDiagramCanvas,
    SchemaDriftBanner,
    SchemaEntityPicker,
} from '../index.js';
import { MJDiagramStudio } from '../studio/index.js';

const PERSON_ID = '22222222-2222-4222-8222-222222222222';
const PROFILE_ID = '33333333-3333-4333-8333-333333333333';

function createSampleErdDoc(): DiagramDocument {
    const fields: ErdFieldDescriptor[] = [
        { FieldID: 'p-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
        { FieldID: 'p-name', Name: 'Name', Type: 'nvarchar(100)', Ordinal: 2, Nullable: false, PrimaryKey: false },
    ];
    return BuildErdDiagramDocumentFromCapture({
        DocumentID: 'react-erd-1',
        Title: 'ICF React ERD',
        CapturedAt: '2026-12-29T12:00:00.000Z',
        Nodes: [
            {
                EntityID: PERSON_ID,
                EntityName: 'Common: People',
                SchemaName: '__mj_BizAppsCommon',
                Position: { X: 48, Y: 96 },
                Fields: fields,
            },
        ],
        ForeignKeys: [],
    });
}

describe('@memberjunction/diagram-react (L1R & L2R)', () => {
    it('L1R MJDiagramCanvas mounts MJDiagramCanvasController and disposes cleanly on unmount', () => {
        const doc = createSampleErdDoc();
        const { container, unmount } = render(<MJDiagramCanvas Document={doc} />);
        expect(container.querySelector('.mj-diagram-erd-title')?.textContent).toBe('Common: People');
        unmount();
        expect(container.innerHTML).toBe('');
    });

    it('L1R SchemaEntityPicker marks existing entities, puts primary action leftmost, and emits add intent', () => {
        const onToggle = vi.fn();
        const onConfirm = vi.fn();
        const onCancel = vi.fn();
        render(
            <SchemaEntityPicker
                Schemas={[
                    {
                        SchemaName: '__mj_BizAppsCommon',
                        Entities: [
                            { EntityID: PERSON_ID, EntityName: 'Common: People', SchemaName: '__mj_BizAppsCommon' },
                            { EntityID: PROFILE_ID, EntityName: 'Member Profiles', SchemaName: '__mj_BizAppsCommon' },
                        ],
                    },
                ]}
                ExistingEntityIDs={[PERSON_ID]}
                SelectedEntityIDs={[PROFILE_ID]}
                SearchQuery=""
                OnSearchQueryChange={vi.fn()}
                OnToggleEntity={onToggle}
                OnToggleSchema={vi.fn()}
                OnConfirmAdd={onConfirm}
                OnCancel={onCancel}
            />,
        );
        expect(screen.getByText('Already on page')).toBeTruthy();
        const buttons = screen.getAllByRole('button');
        // Primary action button ALWAYS leftmost!
        expect(buttons[0]?.textContent).toContain('Add 1 Selected');
        expect(buttons[1]?.textContent).toContain('Cancel');
        fireEvent.click(buttons[0]!);
        expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it('L1R LiveRecordPreviewCard renders FLS restricted masks without leaking values', () => {
        render(
            <LiveRecordPreviewCard
                EntityName="Common: People"
                BindingKey={BuildBindingKey('Common: People', PERSON_ID)}
                Title="Claire Dubois"
                Subtitle="Executive Director, ICF"
                Cells={{
                    Location: { Kind: 'value', Text: 'Geneva HQ' },
                    CompensationBand: { Kind: 'restricted' },
                }}
                Pinned={true}
                ZoneName="Alpine Standards Leadership"
                ManualLinks={['Executive Sponsor']}
                OnOpenRecord={vi.fn()}
            />,
        );
        expect(screen.getByText('Geneva HQ')).toBeTruthy();
        expect(screen.getByText('[Restricted by FLS]')).toBeTruthy();
    });

    it('L2R MJDiagramStudio resolves schema drift and emits explicit ApplyErdSchemaRefresh operation', async () => {
        const doc = createSampleErdDoc();
        const onOp = vi.fn();
        const updatedFields: ErdFieldDescriptor[] = [
            { FieldID: 'p-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
            { FieldID: 'p-name', Name: 'Name', Type: 'nvarchar(100)', Ordinal: 2, Nullable: false, PrimaryKey: false },
            { FieldID: 'p-region', Name: 'PreferredRegion', Type: 'nvarchar(60)', Ordinal: 3, Nullable: true, PrimaryKey: false },
        ];

        render(
            <MJDiagramStudio
                Document={doc}
                BaseRevision="rev-1"
                ErdMetadataResolver={{
                    ResolveSnapshot: async () => ({
                        ComparableEntityIDs: [PERSON_ID],
                        Entities: [
                            {
                                EntityID: PERSON_ID,
                                EntityName: 'Common: People',
                                SchemaName: '__mj_BizAppsCommon',
                                CapturedAt: '2026-12-29T13:00:00.000Z',
                                FieldSignatureHash: ComputeErdFieldSignatureHash(updatedFields),
                                Fields: updatedFields,
                            },
                        ],
                        ForeignKeys: [],
                    }),
                }}
                OnOperationRequested={onOp}
            />,
        );

        await waitFor(() => {
            expect(screen.getByText(/1 column change in Common: People/i)).toBeTruthy();
        });
        fireEvent.click(screen.getByRole('button', { name: 'Refresh Schema' }));
        expect(onOp).toHaveBeenCalledTimes(1);
        expect(onOp.mock.calls[0]?.[0]).toMatchObject({
            Kind: 'ApplyErdSchemaRefresh',
            EntityIDs: [PERSON_ID],
        });
    });

    it('L1R SchemaDriftBanner renders nothing when drift is empty', () => {
        const { container } = render(
            <SchemaDriftBanner
                Drift={{ PageID: 'page_1', Columns: [], ForeignKeys: [], UnavailableEntityIDs: [] }}
                OnRefreshSchema={vi.fn()}
            />,
        );
        expect(container.innerHTML).toBe('');
    });

    it('H3/H11/H12 regression: FK-only drift emits refresh, React Studio renders projected live members for multiple groups & standalone cards, and Add Live Data creates live bindings', async () => {
        const onOp = vi.fn();
        const ORG_ID = '11111111-1111-4111-8111-111111111111';
        const fkOnlyDrift = {
            PageID: 'page_1',
            Columns: [],
            ForeignKeys: [
                {
                    Kind: 'added' as const,
                    After: {
                        RelationshipID: 'fk_person_org',
                        Name: 'OrganizationID',
                        ChildEntityID: PERSON_ID,
                        ParentEntityID: ORG_ID,
                        Pairs: [],
                        Optional: false,
                        Unique: false,
                    },
                },
            ],
            UnavailableEntityIDs: [],
        };
        const onFkRefresh = vi.fn();
        const { unmount } = render(
            <SchemaDriftBanner
                Drift={fkOnlyDrift}
                EntityNamesById={{ [PERSON_ID]: 'People', [ORG_ID]: 'Organizations' }}
                OnRefreshSchema={onFkRefresh}
            />,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Refresh Schema' }));
        expect(onFkRefresh).toHaveBeenCalledWith([ORG_ID, PERSON_ID].sort());
        unmount();

        // H11 + H12: React Studio resolves ALL dynamic groups + standalone cards AND projects them onto canvas, plus opens + Add Live Data picker
        const liveDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'react_live_h11',
            Title: 'ICF Live Studio',
            Pages: [{ ID: 'page_1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'grp_a',
                    Kind: 'group',
                    Label: 'Exec Org',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 20, Y: 20 },
                    Size: { Width: 400, Height: 300 },
                    Binding: {
                        Kind: 'DynamicDataGroup',
                        Source: { Kind: 'RunView', EntityName: 'MJ_BizApps_Common: People' },
                        RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorPersonID' },
                        LayoutMode: 'org-tree',
                        TemplateSpec: { TitleField: 'DisplayName' },
                        RefreshMode: { Kind: 'on-open' },
                    },
                },
                {
                    ID: 'grp_b',
                    Kind: 'group',
                    Label: 'Jury Panel',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 480, Y: 20 },
                    Size: { Width: 400, Height: 300 },
                    Binding: {
                        Kind: 'DynamicDataGroup',
                        Source: { Kind: 'RunView', EntityName: 'MJ_BizApps_Common: People' },
                        RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorPersonID' },
                        LayoutMode: 'org-tree',
                        TemplateSpec: { TitleField: 'DisplayName' },
                        RefreshMode: { Kind: 'on-open' },
                    },
                },
            ],
            Nodes: [
                {
                    ID: 'node_sponsor',
                    Kind: 'card',
                    Label: 'Sponsor Placeholder',
                    PageID: 'page_1',
                    LayerID: 'layer_1',
                    Position: { X: 940, Y: 60 },
                    Size: { Width: 240, Height: 140 },
                    Ports: [],
                    Card: {
                        Kind: 'LiveEntityRecord',
                        EntityName: 'MJ_BizApps_Common: Organizations',
                        RecordID: '44444444-4444-4444-8444-444444444444',
                        TemplateSpec: { TitleField: 'Name' },
                        RefreshMode: { Kind: 'on-open' },
                    },
                },
            ],
            Edges: [],
        };

        const resolveBinding = vi.fn(async (binding) => {
            if (binding.Kind === 'LiveEntityRecord') {
                return {
                    Status: 'ok' as const,
                    FlsGuardActive: false,
                    ResolvedAt: '2026-12-29T12:00:00Z',
                    Members: [
                        {
                            Key: BuildBindingKey('MJ_BizApps_Common: Organizations', '44444444-4444-4444-8444-444444444444'),
                            Cells: { TitleField: { Kind: 'value' as const, Text: 'Fromagerie Saint-Clair Live' } },
                            Order: 0,
                            Size: { Width: 240, Height: 140 },
                        },
                    ],
                };
            }
            return {
                Status: 'ok' as const,
                FlsGuardActive: true,
                ResolvedAt: '2026-12-29T12:00:00Z',
                Members: [
                    {
                        Key: BuildBindingKey('MJ_BizApps_Common: People', '22222222-2222-4222-8222-222222222222'),
                        Cells: { TitleField: { Kind: 'value' as const, Text: 'Claire Dubois Live' } },
                        Order: 0,
                        Size: { Width: 252, Height: 158 },
                    },
                ],
            };
        });

        render(
            <MJDiagramStudio
                Document={liveDoc}
                LiveBindingResolver={{ ResolveBinding: resolveBinding }}
                OnOperationRequested={onOp}
            />,
        );

        await waitFor(() => {
            expect(resolveBinding).toHaveBeenCalledTimes(3); // BOTH dynamic groups + standalone card!
            expect(screen.getByText(/3 records/i)).toBeTruthy();
            expect(screen.getByText(/FLS Guard Active/i)).toBeTruthy();
        });

        // H12: Open + Add Live Data modal and confirm InsertDynamicDataGroup
        fireEvent.click(screen.getByRole('button', { name: '+ Add Live Data' }));
        fireEvent.click(screen.getByRole('button', { name: 'Add Live Group' }));
        expect(onOp).toHaveBeenCalledWith(expect.objectContaining({ Kind: 'InsertDynamicDataGroup' }));
    });

    it('H17/H18 regression: switching documents with reused node ID clears stale record and RefreshMode interval schedules automatic refreshes', async () => {
        vi.useFakeTimers();
        try {
            const doc1: DiagramDocument = {
                SchemaVersion: 2,
                ID: 'doc_one',
                Title: 'Doc One',
                Pages: [{ ID: 'page_1', Name: 'Main', Order: 0 }],
                Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
                Groups: [],
                Nodes: [
                    {
                        ID: 'shared_node_id',
                        Kind: 'card',
                        Label: 'Org A',
                        PageID: 'page_1',
                        LayerID: 'layer_1',
                        Position: { X: 40, Y: 40 },
                        Size: { Width: 240, Height: 140 },
                        Ports: [],
                        Card: {
                            Kind: 'LiveEntityRecord',
                            EntityName: 'MJ_BizApps_Common: Organizations',
                            RecordID: '44444444-4444-4444-8444-444444444444',
                            TemplateSpec: { TitleField: 'Name' },
                            RefreshMode: { Kind: 'interval', Seconds: 15 },
                        },
                    },
                ],
                Edges: [],
            };
            const doc2: DiagramDocument = {
                ...doc1,
                ID: 'doc_two',
                Title: 'Doc Two',
                Nodes: [
                    {
                        ...doc1.Nodes[0]!,
                        Label: 'Org B',
                        Card: {
                            Kind: 'LiveEntityRecord',
                            EntityName: 'MJ_BizApps_Common: Organizations',
                            RecordID: '55555555-5555-4555-8555-555555555555',
                            TemplateSpec: { TitleField: 'Name' },
                            RefreshMode: { Kind: 'on-open' },
                        },
                    },
                ],
            };

            let failNext = false;
            const resolver = vi.fn(async (binding) => {
                if (failNext) {
                    return { Status: 'error' as const, Members: [], FlsGuardActive: false, ResolvedAt: '2026-12-29T12:00:00Z', ErrorMessage: 'Offline' };
                }
                const recId = binding.Kind === 'LiveEntityRecord' ? binding.RecordID : '44444444-4444-4444-8444-444444444444';
                return {
                    Status: 'ok' as const,
                    FlsGuardActive: false,
                    ResolvedAt: '2026-12-29T12:00:00Z',
                    Members: [
                        {
                            Key: BuildBindingKey('MJ_BizApps_Common: Organizations', recId),
                            Cells: { TitleField: { Kind: 'value' as const, Text: 'Org A Live' } },
                            Order: 0,
                            Size: { Width: 240, Height: 140 },
                        },
                    ],
                };
            });

            const { rerender } = render(<MJDiagramStudio Document={doc1} LiveBindingResolver={{ ResolveBinding: resolver }} />);
            await Promise.resolve();
            await Promise.resolve();
            expect(resolver).toHaveBeenCalledTimes(1);

            // H18: Advancing 31s fires 2 automatic interval ticks -> total 3 calls!
            await vi.advanceTimersByTimeAsync(31000);
            expect(resolver).toHaveBeenCalledTimes(3);

            // H17: Switching to doc2 with failing resolver MUST clear stale doc1 record (0 projected records, never 44444444...)
            failNext = true;
            rerender(<MJDiagramStudio Document={doc2} LiveBindingResolver={{ ResolveBinding: resolver }} />);
            await Promise.resolve();
            await Promise.resolve();
            expect(screen.getByText(/0 records/i)).toBeTruthy();
        } finally {
            vi.useRealTimers();
        }
    });

    it('L1R & L2R honor per-document ShowGrid and expose toolbar Grid toggle', () => {
        const docOff: DiagramDocument = { ...createSampleErdDoc(), ShowGrid: false };
        const onToggleGrid = vi.fn();
        const { container, rerender } = render(
            <MJDiagramStudio Document={docOff} OnShowGridChangeRequested={onToggleGrid} />,
        );
        const stage = container.querySelector<HTMLElement>('.mj-diagram-stage')!;
        expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
        const toggleBtn = screen.getByTestId('react-studio-grid-toggle');
        expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
        fireEvent.click(toggleBtn);
        expect(onToggleGrid).toHaveBeenCalledWith(true);

        const docOn: DiagramDocument = { ...createSampleErdDoc(), ID: 'react-erd-2' };
        rerender(<MJDiagramStudio Document={docOn} OnShowGridChangeRequested={onToggleGrid} />);
        expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
        expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
        expect(toggleBtn.classList.contains('mj-btn--selected')).toBe(true);
        expect(toggleBtn.getAttribute('aria-label')).toBe('Grid');

        // M3: ReadOnly studio must toggle locally without invoking persistence callback
        onToggleGrid.mockClear();
        rerender(<MJDiagramStudio Document={docOn} ReadOnly={true} OnShowGridChangeRequested={onToggleGrid} />);
        fireEvent.click(screen.getByTestId('react-studio-grid-toggle'));
        expect(onToggleGrid).not.toHaveBeenCalled();
        expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);

        // M4: Returning to editable mode with persistence callback clears stale local override
        rerender(<MJDiagramStudio Document={docOn} ReadOnly={false} OnShowGridChangeRequested={onToggleGrid} />);
        expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
    });
});
