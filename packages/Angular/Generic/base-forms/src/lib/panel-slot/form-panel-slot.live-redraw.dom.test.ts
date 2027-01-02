import { describe, it, expect, vi, afterEach } from 'vitest';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ComponentRef, EventEmitter, HostBinding, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import { BaseEntity, EntityInfo, RunView, type IMetadataProvider } from '@memberjunction/core';
import { MJEventType, MJGlobal, RegisterClassEx } from '@memberjunction/global';
import { createFakeProvider, renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { FormPanelSlotComponent } from './form-panel-slot.component';
import { FormFieldPanelSlotComponent } from './form-field-panel-slot.component';
import { BaseFormPanel } from './base-form-panel';
import { FormSlotCoordinator } from './form-slot-coordinator.service';
import { RefreshMountedPanelView } from './refresh-mounted-panel-view';
import { MjRecordFormContainerComponent } from '../container/record-form-container.component';
import { FormRecordRefreshCoordinator } from '../form-record-refresh.coordinator';
import type { BaseFormComponent } from '../base-form-component';
import type { FormModeSwitch } from '../types/form-types';

/**
 * Regression DOM tests for GitHub Issue #8670:
 * OnPush custom panels mounted via `<mj-form-panel-slot>` and `<mj-form-field-panel-slot>`
 * must redraw when a live update from another session (or manual refresh / time-travel
 * version preview) mutates the open `Record` in place without changing its object reference.
 */

const LIVE_REDRAW_ENTITY = 'ZZZ_LiveRedrawCompanies';
const COMPANY_RECORD_ID = 'aaaaaaaa-1111-2222-3333-444444444444';

class TestCompanyEntity extends BaseEntity {
    public get Name(): string {
        return String(this.GetFieldByName('Name')?.Value ?? '');
    }
    public get Description(): string {
        return String(this.GetFieldByName('Description')?.Value ?? '');
    }
    public get Website(): string {
        return String(this.GetFieldByName('Website')?.Value ?? '');
    }
}

function makeCompanyEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: 'E0000001-0000-0000-0000-000000008670',
        Name: LIVE_REDRAW_ENTITY,
        Status: 'Active',
        BaseTable: 'Company',
        BaseView: 'vwCompanies',
        Fields: [
            { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false },
            { ID: 'F2', Name: 'Name', DisplayName: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, AllowUpdateAPI: true },
            { ID: 'F3', Name: 'Description', DisplayName: 'Description', Type: 'nvarchar', Length: 500, AllowsNull: true, AllowUpdateAPI: true },
            { ID: 'F4', Name: 'Website', DisplayName: 'Website', Type: 'nvarchar', Length: 500, AllowsNull: true, AllowUpdateAPI: true },
            { ID: 'F5', Name: '__mj_UpdatedAt', Type: 'datetime', AllowsNull: false, AllowUpdateAPI: false },
        ],
    });
}

function makeCompanyRecord(): TestCompanyEntity {
    const entity = new TestCompanyEntity(makeCompanyEntityInfo());
    entity.SetMany(
        {
            ID: COMPANY_RECORD_ID,
            Name: 'Acme Corp',
            Description: 'Initial description',
            Website: 'https://old.example.com',
            __mj_UpdatedAt: '2026-04-01T00:00:00.000Z',
        },
        true,
        true,
    );
    return entity;
}

function mutateFieldInPlace(record: BaseEntity, fieldName: string, value: unknown): void {
    const field = record.Fields.find((f) => f.Name === fieldName);
    if (!field) {
        throw new Error(`Missing test field ${fieldName}`);
    }
    field.Value = value;
    field.ResetOldValue();
}

@Component({
    standalone: true,
    selector: 'test-onpush-child-chip',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<span class="test-onpush-child-value">{{ Value }}</span>`,
})
class OnPushChildChipComponent {
    @Input() Value = '';
}

@RegisterClassEx(BaseFormPanel, {
    key: 'zzz-live-redraw:header',
    metadata: {
        entity: LIVE_REDRAW_ENTITY,
        slot: 'before-fields',
        presentation: 'bare',
        contributionKey: 'zzz-live-redraw:header',
        sortKey: 300,
    },
})
@Component({
    standalone: true,
    selector: 'test-onpush-company-header-panel',
    imports: [OnPushChildChipComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (Company) {
            <div class="test-onpush-header">
                <h1 class="test-onpush-name">{{ Company.Name }}</h1>
                <span class="test-onpush-description">{{ Company.Description }}</span>
                <span class="test-onpush-website">{{ Company.Website }}</span>
                <span class="test-onpush-refresh-count">{{ RefreshCount }}</span>
                <test-onpush-child-chip [Value]="Company.Description"></test-onpush-child-chip>
            </div>
        }
    `,
})
class OnPushCompanyHeaderPanel extends BaseFormPanel<TestCompanyEntity> {
    public RefreshCount = 0;
    public OnRefreshHook: (() => void) | null = null;

    @HostBinding('attr.data-company-description')
    public get HostDescription(): string {
        return this.Company?.Description ?? '';
    }

    public get Company(): TestCompanyEntity | null {
        return this.Record ?? null;
    }

    public override OnRecordRefreshed(_record: TestCompanyEntity): void {
        this.RefreshCount++;
        this.OnRefreshHook?.();
    }
}

@RegisterClassEx(BaseFormPanel, {
    key: 'zzz-live-redraw:field-claim',
    metadata: {
        entity: LIVE_REDRAW_ENTITY,
        slot: 'after-fields',
        contributionKey: 'zzz-live-redraw:field-claim',
        replacesFieldNames: ['Description'],
    },
})
@Component({
    standalone: true,
    selector: 'test-onpush-field-claim-panel',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (Company) {
            <div class="test-onpush-field-claim">
                <span class="test-field-description">{{ Company.Description }}</span>
                <span class="test-field-refresh-count">{{ RefreshCount }}</span>
            </div>
        }
    `,
})
class OnPushFieldClaimPanel extends BaseFormPanel<TestCompanyEntity> {
    public RefreshCount = 0;

    public get Company(): TestCompanyEntity | null {
        return this.Record ?? null;
    }

    public override OnRecordRefreshed(_record: TestCompanyEntity): void {
        this.RefreshCount++;
    }
}

// Stubs for MjRecordFormContainerComponent children other than the real FormPanelSlotComponent.
@Component({ standalone: true, selector: 'mj-form-toolbar', template: '' })
class ToolbarStub {
    @Input() Provider: unknown;
    @Input() Record: unknown;
    @Input() EditMode = false;
    @Input() UserCanEdit = false;
    @Input() UserCanDelete = false;
    @Input() IsFavorite = false;
    @Input() FavoriteInitDone = false;
    @Input() IsDirty = false;
    @Input() DirtyFieldNames: unknown;
    @Input() ListCount = 0;
    @Input() TagCount = 0;
    @Input() LinksOpen = false;
    @Input() LinkCount = 0;
    @Input() CommentsOpen = false;
    @Input() CommentCount = 0;
    @Input() ConflictCount = 0;
    @Input() AttachmentCount = 0;
    @Input() AttachmentsAvailable = false;
    @Input() IsAttachmentsPanelOpen = false;
    @Input() VersionCount = 0;
    @Input() EntityInfo: unknown;
    @Input() Config: unknown;
    @Input() IsSaving = false;
    @Input() IsRefreshing = false;
    @Input() VisibleSectionCount = 0;
    @Input() TotalSectionCount = 0;
    @Input() ExpandedSectionCount = 0;
    @Input() SearchFilter = '';
    @Input() ShowEmptyFields = false;
    @Input() WidthMode = '';
    @Input() HasCustomSectionOrder = false;
    @Input() HideEmptySections = true;
    @Input() HideableEmptyCount = 0;
    @Input() ShowManageForm = false;
    @Input() Variants: unknown;
    @Input() CurrentVariantID: unknown;
    @Input() FormModeSwitch: FormModeSwitch | null = null;
    @Input() RegisteredItems: unknown;
    @Input() ItemOverrides: unknown;
    @Input() FormComponent: unknown;
    @Input() ChromeLayout = 'accordion';
    @Output() ManageFormRequested = new EventEmitter<void>();
    @Output() HideEmptySectionsChange = new EventEmitter<boolean>();
    @Output() ResetViewRequested = new EventEmitter<void>();
}
@Component({ standalone: true, selector: 'mj-section-manager', template: '' })
class SectionManagerStub {
    @Input() Sections: unknown;
    @Input() SectionOrder: unknown;
    @Input() MoreSectionKeys: unknown;
    @Input() LockedMoreKeys: unknown;
    @Input() Visible = false;
}
@Component({ standalone: true, selector: 'mj-panel-manager', template: '' })
class PanelManagerStub {
    @Input() Visible = false;
    @Input() Entity: unknown;
    @Input() Compiled: unknown;
    @Input() StockGrids: unknown;
    @Input() FullCustomForm = false;
    @Input() TitleByKey: unknown;
    @Input() Related: unknown;
    @Input() Provider: unknown;
    @Input() Variants: unknown;
    @Input() CurrentFormID: unknown;
    @Input() RecordKey: unknown;
}
@Component({ standalone: true, selector: 'mj-empty-state', template: '' })
class EmptyStateStub {
    @Input() Message = '';
}
@Component({ standalone: true, selector: 'mj-isa-related-panel', template: '' })
class IsaPanelStub {
    @Input() Record: unknown;
    @Input() EditMode = false;
    @Input() Collapsed = false;
}
@Component({ standalone: true, selector: 'mj-record-changes', template: '' })
class RecordChangesStub {
    @Input() record: unknown;
    @Input() AllowRestore = false;
    @Input() PreviewedChangeID: unknown = null;
}
@Component({ standalone: true, selector: 'mj-record-tags', template: '' })
class RecordTagsStub {
    @Input() Record: unknown;
    @Input() WidthPx = 0;
}
@Component({ standalone: true, selector: 'mj-record-links', template: '' })
class RecordLinksStub {
    @Input() Provider: unknown;
    @Input() Record: unknown;
    @Input() Mode = 'drawer';
    @Input() IsOpen = false;
}
@Component({ standalone: true, selector: 'mj-record-comments', template: '' })
class RecordCommentsStub {
    @Input() Provider: unknown;
    @Input() Record: unknown;
    @Input() Mode = 'drawer';
    @Input() IsOpen = false;
    @Input() Coordinator: unknown;
    @Input() WidthPx = 0;
}
@Component({ standalone: true, selector: 'mj-record-attachments', template: '' })
class RecordAttachmentsStub {
    @Input() Record: unknown;
    @Input() Visible = false;
}
@Component({ standalone: true, selector: 'mj-list-management-dialog', template: '' })
class ListMgmtStub {
    @Input() visible = false;
    @Input() config: unknown;
}
@Component({ standalone: true, selector: 'mj-form-contributions', template: '' })
class FormContributionsStub {
    @Input() Record: unknown;
    @Input() FormComponent: unknown;
    @Input() FormContext: unknown;
    @Input() BakedSectionKeys: unknown;
    @Input() ShowRelatedEntities = true;
}

const CONTAINER_STUBS = [
    ToolbarStub,
    SectionManagerStub,
    PanelManagerStub,
    EmptyStateStub,
    IsaPanelStub,
    RecordChangesStub,
    RecordTagsStub,
    RecordLinksStub,
    RecordCommentsStub,
    RecordAttachmentsStub,
    ListMgmtStub,
    FormContributionsStub,
];

@Component({
    standalone: false,
    selector: 'test-live-redraw-form-host',
    template: `
        <mj-record-form-container
            [Provider]="Provider"
            [Record]="Record"
            [EntityInfo]="Record.EntityInfo"
            [EditMode]="EditMode">
            <mj-form-panel-slot
                [Entity]="Record.EntityInfo.Name"
                Slot="before-fields"
                [Record]="Record"
                [FormComponent]="FormComponent">
            </mj-form-panel-slot>
        </mj-record-form-container>
    `,
})
class LiveRedrawFormHostComponent {
    @Input() Provider: IMetadataProvider | null = null;
    @Input() Record!: TestCompanyEntity;
    @Input() FormComponent!: BaseFormComponent;
    @Input() EditMode = false;
}

const STUB_FORM = { OwnsEntireFormBody: false } as unknown as BaseFormComponent;

describe('OnPush custom form panels live redraw (#8670)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('registers test OnPush panels (tree-shake guard)', () => {
        expect(OnPushCompanyHeaderPanel).toBeDefined();
        expect(OnPushFieldClaimPanel).toBeDefined();
    });

    it('redraws an OnPush panel in FormPanelSlotComponent when a live remote update mutates Record in place', () => {
        const record = makeCompanyRecord();
        const coordinator = new FormRecordRefreshCoordinator();

        const fixture = renderComponentFixture(FormPanelSlotComponent, {
            declarations: [FormPanelSlotComponent],
            providers: [{ provide: FormRecordRefreshCoordinator, useValue: coordinator }],
            inputs: {
                Entity: LIVE_REDRAW_ENTITY,
                Slot: 'before-fields',
                Record: record,
                FormComponent: STUB_FORM,
            },
        });
        fixture.componentRef.setInput('FormContext', {});
        fixture.detectChanges();

        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Initial description');
        expect(query(fixture, '.test-onpush-website')?.textContent?.trim()).toBe('https://old.example.com');
        expect(query(fixture, '.test-onpush-refresh-count')?.textContent?.trim()).toBe('0');

        // Live update mutates the same Record object in place without changing its reference.
        mutateFieldInPlace(record, 'Description', 'Updated from server B');
        mutateFieldInPlace(record, 'Website', 'https://new.example.com');
        coordinator.NotifyRemoteUpdate(record, new Set(['description', 'website']));

        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Updated from server B');
        expect(query(fixture, '.test-onpush-website')?.textContent?.trim()).toBe('https://new.example.com');
        expect(query(fixture, '.test-onpush-refresh-count')?.textContent?.trim()).toBe('1');
        expect(query(fixture, '.test-onpush-child-value')?.textContent?.trim()).toBe('Updated from server B');
        expect(query(fixture, 'test-onpush-company-header-panel')?.getAttribute('data-company-description')).toBe('Updated from server B');

        // Follow-up outer change detection remains clean (no NG0100).
        fixture.detectChanges();
        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Updated from server B');
    });

    it('handles a panel whose OnRecordRefreshed triggers a synchronous slot remount without throwing', () => {
        const record = makeCompanyRecord();
        const refreshCoordinator = new FormRecordRefreshCoordinator();
        const slotCoordinator = new FormSlotCoordinator();

        const fixture = renderComponentFixture(FormPanelSlotComponent, {
            declarations: [FormPanelSlotComponent],
            providers: [
                { provide: FormRecordRefreshCoordinator, useValue: refreshCoordinator },
                { provide: FormSlotCoordinator, useValue: slotCoordinator },
            ],
            inputs: {
                Entity: LIVE_REDRAW_ENTITY,
                Slot: 'before-fields',
                Record: record,
                FormComponent: STUB_FORM,
            },
        });
        fixture.componentRef.setInput('FormContext', {});
        fixture.detectChanges();

        const panel = fixture.debugElement.query(By.directive(OnPushCompanyHeaderPanel))
            .componentInstance as OnPushCompanyHeaderPanel;
        panel.OnRefreshHook = () => slotCoordinator.NotifyPanelsChanged();

        mutateFieldInPlace(record, 'Description', 'Remounted during refresh');
        expect(() => refreshCoordinator.NotifyRemoteUpdate(record, new Set(['description']))).not.toThrow();

        fixture.detectChanges();
        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Remounted during refresh');
    });

    it('redraws an OnPush panel in FormPanelSlotComponent on manual refresh and time-travel version preview', () => {
        const record = makeCompanyRecord();
        const coordinator = new FormRecordRefreshCoordinator();

        const fixture = renderComponentFixture(FormPanelSlotComponent, {
            declarations: [FormPanelSlotComponent],
            providers: [{ provide: FormRecordRefreshCoordinator, useValue: coordinator }],
            inputs: {
                Entity: LIVE_REDRAW_ENTITY,
                Slot: 'before-fields',
                Record: record,
                FormComponent: STUB_FORM,
            },
        });
        fixture.componentRef.setInput('FormContext', {});
        fixture.detectChanges();

        mutateFieldInPlace(record, 'Description', 'Manual refresh value');
        coordinator.Notify(record);
        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Manual refresh value');

        mutateFieldInPlace(record, 'Description', 'Historical preview v0');
        coordinator.SetVersionPreview({
            ChangeID: 'chg-preview-1',
            ChangedAt: new Date('2026-04-01T12:00:00Z'),
        });
        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Historical preview v0');

        mutateFieldInPlace(record, 'Description', 'Manual refresh value');
        coordinator.SetVersionPreview(null);
        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Manual refresh value');
    });

    it('redraws an OnPush panel in FormFieldPanelSlotComponent on live update and time-travel version preview', () => {
        const record = makeCompanyRecord();
        const coordinator = new FormRecordRefreshCoordinator();

        const fixture = renderComponentFixture(FormFieldPanelSlotComponent, {
            declarations: [FormFieldPanelSlotComponent],
            providers: [{ provide: FormRecordRefreshCoordinator, useValue: coordinator }],
            inputs: {
                Entity: LIVE_REDRAW_ENTITY,
                FieldNames: ['Description'],
                SectionKey: 'details',
                Position: 'start',
                Record: record,
                FormComponent: STUB_FORM,
            },
        });
        fixture.detectChanges();

        expect(query(fixture, '.test-field-description')?.textContent?.trim()).toBe('Initial description');
        expect(query(fixture, '.test-field-refresh-count')?.textContent?.trim()).toBe('0');

        mutateFieldInPlace(record, 'Description', 'Field claim live update');
        coordinator.NotifyRemoteUpdate(record, new Set(['description']));

        expect(query(fixture, '.test-field-description')?.textContent?.trim()).toBe('Field claim live update');
        expect(query(fixture, '.test-field-refresh-count')?.textContent?.trim()).toBe('1');

        mutateFieldInPlace(record, 'Description', 'Field claim historical v0');
        coordinator.SetVersionPreview({
            ChangeID: 'chg-preview-2',
            ChangedAt: new Date('2026-04-01T12:00:00Z'),
        });
        expect(query(fixture, '.test-field-description')?.textContent?.trim()).toBe('Field claim historical v0');
    });

    it('redraws a projected OnPush header panel inside MjRecordFormContainerComponent after a cross-session remote-invalidate event', async () => {
        const record = makeCompanyRecord();
        const provider = createFakeProvider();
        vi.spyOn(record, 'Refresh').mockImplementation(async () => {
            mutateFieldInPlace(record, 'Description', 'Saved via server B');
            mutateFieldInPlace(record, 'Website', 'https://server-b.example.com');
            return true;
        });

        const fixture = renderComponentFixture(LiveRedrawFormHostComponent, {
            imports: CONTAINER_STUBS,
            declarations: [LiveRedrawFormHostComponent, MjRecordFormContainerComponent, FormPanelSlotComponent],
            inputs: {
                Provider: provider,
                Record: record,
                FormComponent: STUB_FORM,
                EditMode: false,
            },
        });
        fixture.detectChanges();

        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Initial description');
        expect(query(fixture, '.test-onpush-website')?.textContent?.trim()).toBe('https://old.example.com');

        MJGlobal.Instance.RaiseEvent({
            component: {},
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            args: {
                type: 'remote-invalidate',
                entityName: LIVE_REDRAW_ENTITY,
                payload: {
                    action: 'save',
                    entityName: LIVE_REDRAW_ENTITY,
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: COMPANY_RECORD_ID }]),
                },
            },
        });
        await vi.waitFor(() => {
            expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Saved via server B');
            expect(query(fixture, '.test-onpush-website')?.textContent?.trim()).toBe('https://server-b.example.com');
        });
        fixture.destroy();
    });

    it('redraws a projected OnPush header panel inside MjRecordFormContainerComponent after PerformLiveEditModeMerge', async () => {
        const record = makeCompanyRecord();
        const provider = createFakeProvider();

        const fixture = renderComponentFixture(LiveRedrawFormHostComponent, {
            imports: CONTAINER_STUBS,
            declarations: [LiveRedrawFormHostComponent, MjRecordFormContainerComponent, FormPanelSlotComponent],
            inputs: {
                Provider: provider,
                Record: record,
                FormComponent: STUB_FORM,
                EditMode: true,
            },
        });
        fixture.detectChanges();

        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Initial description');
        expect(query(fixture, '.test-onpush-website')?.textContent?.trim()).toBe('https://old.example.com');

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [
                {
                    ID: COMPANY_RECORD_ID,
                    Name: 'Acme Corp',
                    Description: 'Auto-merged description',
                    Website: 'https://merged.example.com',
                    __mj_UpdatedAt: '2026-04-20T10:30:00.000Z',
                },
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 4,
            ErrorMessage: '',
        });

        const container = fixture.debugElement.query(By.directive(MjRecordFormContainerComponent))
            .componentInstance as MjRecordFormContainerComponent;
        await container.PerformLiveEditModeMerge(record);

        expect(query(fixture, '.test-onpush-description')?.textContent?.trim()).toBe('Auto-merged description');
        expect(query(fixture, '.test-onpush-website')?.textContent?.trim()).toBe('https://merged.example.com');
        fixture.destroy();
    });

    it('RefreshMountedPanelView handles destroyed views and minimal test-double ComponentRefs safely', () => {
        const markForCheck = vi.fn();
        const detectChanges = vi.fn();

        const destroyedRef = {
            hostView: { destroyed: true },
            injector: { get: vi.fn(() => ({ markForCheck })) },
            changeDetectorRef: { markForCheck, detectChanges },
        } as unknown as ComponentRef<BaseFormPanel>;
        RefreshMountedPanelView(destroyedRef);
        expect(markForCheck).not.toHaveBeenCalled();
        expect(detectChanges).not.toHaveBeenCalled();

        const nullInjectorCdrRef = {
            hostView: { destroyed: false },
            injector: { get: vi.fn(() => null) },
            changeDetectorRef: { markForCheck, detectChanges },
        } as unknown as ComponentRef<BaseFormPanel>;
        RefreshMountedPanelView(nullInjectorCdrRef);
        expect(markForCheck).toHaveBeenCalledTimes(1);
        expect(detectChanges).toHaveBeenCalledTimes(1);

        const ownCdrMark = vi.fn();
        const hostDetect = vi.fn();
        const ownCdrRef = {
            hostView: { destroyed: false },
            injector: { get: vi.fn((token: unknown) => (token === ChangeDetectorRef ? { markForCheck: ownCdrMark } : null)) },
            changeDetectorRef: { markForCheck: vi.fn(), detectChanges: hostDetect },
        } as unknown as ComponentRef<BaseFormPanel>;
        RefreshMountedPanelView(ownCdrRef);
        expect(ownCdrMark).toHaveBeenCalledTimes(1);
        expect(hostDetect).toHaveBeenCalledTimes(1);
    });
});
