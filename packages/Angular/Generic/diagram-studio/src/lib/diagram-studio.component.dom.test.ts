import { describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
    BuildBindingKey,
    BuildErdDiagramDocumentFromCapture,
    ComputeErdFieldSignatureHash,
    type ErdFieldDescriptor,
} from '@memberjunction/diagram-core';
import { DiagramStudioComponent } from './diagram-studio.component';

const PERSON_ID = '22222222-2222-4222-8222-222222222222';
const PROFILE_ID = '33333333-3333-4333-8333-333333333333';

function createSampleErd() {
    const fields: ErdFieldDescriptor[] = [
        { FieldID: 'p-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
        { FieldID: 'p-name', Name: 'Name', Type: 'nvarchar(100)', Ordinal: 2, Nullable: false, PrimaryKey: false },
    ];
    return BuildErdDiagramDocumentFromCapture({
        DocumentID: 'ng-erd-1',
        Title: 'ICF Core Domain ERD',
        CapturedAt: '2026-12-29T12:00:00.000Z',
        SourceOrigin: 'EntityAdmin',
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

describe('DiagramStudioComponent (L2A Angular)', () => {
    it('renders ERD picker, honors BeforeAddSchemaEntities veto, and emits AfterAddSchemaEntities when accepted', () => {
        TestBed.configureTestingModule({ imports: [DiagramStudioComponent] });
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;

        comp.Document = createSampleErd();
        comp.Schemas = [
            {
                SchemaName: '__mj_BizAppsCommon',
                Entities: [
                    { EntityID: PERSON_ID, EntityName: 'Common: People', SchemaName: '__mj_BizAppsCommon' },
                    { EntityID: PROFILE_ID, EntityName: 'Member Profiles', SchemaName: '__mj_BizAppsCommon' },
                ],
            },
        ];
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).toContain('Already on page');
        expect(comp.IsEntityOnPage(PERSON_ID)).toBe(true);
        expect(comp.IsEntityOnPage(PROFILE_ID)).toBe(false);

        // Veto path: AfterAddSchemaEntities must NOT fire
        const afterSpy = vi.fn();
        comp.AfterAddSchemaEntities.subscribe(afterSpy);
        const vetoSub = comp.BeforeAddSchemaEntities.subscribe((e) => {
            e.Cancel = true;
        });
        comp.TogglePickerEntity(PROFILE_ID);
        comp.ConfirmAddSelectedEntities();
        expect(afterSpy).not.toHaveBeenCalled();

        // Accepted path: AfterAddSchemaEntities fires once
        vetoSub.unsubscribe();
        comp.ConfirmAddSelectedEntities();
        expect(afterSpy).toHaveBeenCalledTimes(1);
        expect(afterSpy.mock.calls[0]?.[0]?.EntityIDs).toEqual([PROFILE_ID]);
        fixture.destroy();
    });

    it('renders non-blocking Schema Drift banner and emits ApplyErdSchemaRefresh operation', () => {
        TestBed.configureTestingModule({ imports: [DiagramStudioComponent] });
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        const doc = createSampleErd();
        const nextFields: ErdFieldDescriptor[] = [
            { FieldID: 'p-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
            { FieldID: 'p-name', Name: 'Name', Type: 'nvarchar(100)', Ordinal: 2, Nullable: false, PrimaryKey: false },
            { FieldID: 'p-reg', Name: 'PreferredRegion', Type: 'nvarchar(60)', Ordinal: 3, Nullable: true, PrimaryKey: false },
        ];
        comp.Document = doc;
        comp.SchemaDrift = {
            PageID: 'page_erd_1',
            Columns: [{ EntityID: PERSON_ID, Delta: { Kind: 'added', After: nextFields[2]! } }],
            ForeignKeys: [],
            UnavailableEntityIDs: [],
        };
        comp.LiveMetadataSnapshot = {
            ComparableEntityIDs: [PERSON_ID],
            Entities: [
                {
                    EntityID: PERSON_ID,
                    EntityName: 'Common: People',
                    SchemaName: '__mj_BizAppsCommon',
                    CapturedAt: '2026-12-29T13:00:00.000Z',
                    FieldSignatureHash: ComputeErdFieldSignatureHash(nextFields),
                    Fields: nextFields,
                },
            ],
            ForeignKeys: [],
        };
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).toContain('1 new column in Common: People');

        const opSpy = vi.fn();
        comp.OperationsRequested.subscribe(opSpy);
        comp.TriggerSchemaRefresh();
        expect(opSpy).toHaveBeenCalledTimes(1);
        expect(opSpy.mock.calls[0]?.[0]?.Operation?.Kind).toBe('ApplyErdSchemaRefresh');
        fixture.destroy();
    });

    it('renders Live Record Preview drawer with FLS restricted masks', () => {
        TestBed.configureTestingModule({ imports: [DiagramStudioComponent] });
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createSampleErd();
        comp.InspectedRecord = {
            EntityName: 'Common: People',
            RecordID: PERSON_ID,
            BindingKey: BuildBindingKey('Common: People', PERSON_ID),
            Title: 'Claire Dubois',
            Subtitle: 'Executive Director, ICF',
            Cells: {
                Location: { Kind: 'value', Text: 'Geneva HQ' },
                CompensationBand: { Kind: 'restricted' },
            },
            Pinned: true,
            ZoneName: 'Alpine Standards Leadership',
            ManualLinks: ['Executive Sponsor'],
        };
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).toContain('Claire Dubois');
        expect(fixture.nativeElement.textContent).toContain('[Restricted by FLS]');
        fixture.destroy();
    });
});
