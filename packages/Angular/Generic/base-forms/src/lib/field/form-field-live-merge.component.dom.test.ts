import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, EventEmitter, Input, Output, Pipe, PipeTransform } from '@angular/core';
import { CommonModule } from '@angular/common';
import { BaseEntity, EntityInfo } from '@memberjunction/core';
import { renderComponentFixture, query, text, hasClass } from '@memberjunction/ng-test-utils';
import { MjFormFieldComponent } from './form-field.component';
import { FormFieldEditCoordinator, type FormFieldEdit } from '../form-field-edit.coordinator';
import { FormRecordRefreshCoordinator, type FormFieldConflict } from '../form-record-refresh.coordinator';

@Component({ standalone: true, selector: 'mj-markdown', template: '<span>{{ data }}</span>' })
class StubMarkdownComponent {
    @Input() data = '';
}

@Component({ standalone: true, selector: 'mj-code-editor', template: '<span>{{ value }}</span>' })
class StubCodeEditorComponent {
    @Input() value = '';
    @Input() language = '';
    @Input() readonly = false;
    @Output() change = new EventEmitter<string>();
}

@Pipe({ standalone: true, name: 'mjSafeRichHtml' })
class StubSafeRichHtmlPipe implements PipeTransform {
    transform(value: string): string {
        return value;
    }
}

@Component({ standalone: true, selector: 'mj-field-override-badge', template: '' })
class StubFieldOverrideBadgeComponent {
    @Input() FieldName = '';
    @Input() Record: BaseEntity | null = null;
}

class TestAccountEntity extends BaseEntity {}

function makeAccountEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: 'E0000001-0000-0000-0000-000000000099',
        Name: 'Accounts',
        Status: 'Active',
        BaseTable: 'Account',
        BaseView: 'vwAccounts',
        Fields: [
            { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false },
            { ID: 'F2', Name: 'Name', DisplayName: 'Account Name', Type: 'nvarchar', Length: 200, AllowsNull: false, AllowUpdateAPI: true },
            { ID: 'F3', Name: 'Industry', DisplayName: 'Industry', Type: 'nvarchar', Length: 100, AllowsNull: true, AllowUpdateAPI: true },
            { ID: 'F4', Name: 'AnnualRevenue', DisplayName: 'Annual Revenue', Type: 'decimal', AllowsNull: true, AllowUpdateAPI: true }
        ]
    });
}

function makeAccount(values: Record<string, unknown> = {}): BaseEntity {
    const entity = new TestAccountEntity(makeAccountEntityInfo());
    entity.SetMany(
        {
            ID: '11111111-2222-3333-4444-555555555555',
            Name: 'Acme Corp',
            Industry: 'Manufacturing',
            AnnualRevenue: 500000,
            ...values
        },
        true,
        true
    );
    return entity;
}

describe('MjFormFieldComponent — Original-Value Popover, Live Auto-Merge & Conflict Resolution', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('shows the quiet history icon on a dirty field in EditMode and restores the original value when Restore is clicked', () => {
        const record = makeAccount();
        const editCoordinator = new FormFieldEditCoordinator();
        const refreshCoordinator = new FormRecordRefreshCoordinator();

        const fixture = renderComponentFixture(MjFormFieldComponent, {
            declarations: [MjFormFieldComponent],
            imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
            providers: [
                { provide: FormFieldEditCoordinator, useValue: editCoordinator },
                { provide: FormRecordRefreshCoordinator, useValue: refreshCoordinator }
            ],
            inputs: {
                Record: record,
                FieldName: 'Name',
                Type: 'textbox',
                EditMode: true
            }
        });

        const comp = fixture.componentInstance;
        expect(comp.IsFieldDirty).toBe(false);
        expect(query(fixture, '.mj-forms-field__history-trigger')).toBeNull();

        // Modify the field locally
        comp.Value = 'Acme Global Holdings';
        fixture.detectChanges();

        expect(comp.IsFieldDirty).toBe(true);
        expect(comp.FormattedOriginalValue).toBe('Acme Corp');

        const trigger = query(fixture, '.mj-forms-field__history-trigger') as HTMLButtonElement;
        expect(trigger).not.toBeNull();

        // Click trigger to open popover
        trigger.click();
        fixture.detectChanges();

        const popover = query(fixture, '.mj-forms-field__history-popover');
        expect(popover).not.toBeNull();
        expect(text(fixture, '.mj-forms-field__history-popover-header')).toBe('Original value');
        expect(text(fixture, '.mj-forms-field__history-popover-value')).toBe('Acme Corp');

        // Click Restore
        const edits: FormFieldEdit[] = [];
        editCoordinator.Edited$.subscribe(e => edits.push(e));
        const restoreBtn = query(fixture, '.mj-forms-field__restore-btn') as HTMLButtonElement;
        restoreBtn.click();
        fixture.detectChanges();

        expect(record.Get('Name')).toBe('Acme Corp');
        expect(comp.IsFieldDirty).toBe(false);
        expect(comp.ShowOriginalValuePopover).toBe(false);
        expect(edits).toEqual([{ FieldName: 'Name' }]);
    });

    it('renders the auto-merged badge ("Updated live" + "Previously: ...") when a clean field is auto-merged during EditMode', () => {
        const record = makeAccount();
        const refreshCoordinator = new FormRecordRefreshCoordinator();

        const fixture = renderComponentFixture(MjFormFieldComponent, {
            declarations: [MjFormFieldComponent],
            imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
            providers: [{ provide: FormRecordRefreshCoordinator, useValue: refreshCoordinator }],
            inputs: {
                Record: record,
                FieldName: 'Industry',
                Type: 'textbox',
                EditMode: true
            }
        });

        // Simulate clean auto-merge on Industry
        const field = record.Fields.find(f => f.Name === 'Industry')!;
        field.Value = 'Aerospace';
        field.ResetOldValue();

        refreshCoordinator.NotifyRemoteUpdate(
            record,
            new Set(['industry']),
            new Map([['industry', 'Manufacturing']])
        );
        fixture.detectChanges();

        const badge = query(fixture, '.mj-forms-field__auto-merged-badge');
        expect(badge).not.toBeNull();
        expect(badge?.textContent).toContain('Updated live');
        expect(badge?.textContent).toContain('Previously: Manufacturing');
        expect(fixture.componentInstance.IsRemotelyUpdated).toBe(true);
    });

    it('renders inline conflict resolution card and supports "Keep mine" (AcceptLocalConflictValue)', () => {
        const record = makeAccount();
        const refreshCoordinator = new FormRecordRefreshCoordinator();

        const fixture = renderComponentFixture(MjFormFieldComponent, {
            declarations: [MjFormFieldComponent],
            imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
            providers: [{ provide: FormRecordRefreshCoordinator, useValue: refreshCoordinator }],
            inputs: {
                Record: record,
                FieldName: 'Name',
                Type: 'textbox',
                EditMode: true
            }
        });

        // User edits Name locally to "Acme Local Edit"
        record.Set('Name', 'Acme Local Edit');

        const conflict: FormFieldConflict = {
            fieldName: 'Name',
            previousServerValue: 'Acme Corp',
            incomingServerValue: 'Acme Server Update',
            localEditedValue: 'Acme Local Edit'
        };

        refreshCoordinator.NotifyRemoteUpdate(
            record,
            new Set(['name']),
            undefined,
            new Map([['name', conflict]])
        );
        fixture.detectChanges();

        expect(hasClass(fixture, '.mj-forms-field', 'mj-forms-field--conflict')).toBe(true);
        const card = query(fixture, '.mj-forms-field__conflict-card');
        expect(card).not.toBeNull();
        expect(card?.textContent).toContain('Updated in another session while you were editing');
        expect(card?.textContent).toContain('Acme Local Edit');
        expect(card?.textContent).toContain('Acme Server Update');

        // Click "Keep mine"
        const keepBtn = query(fixture, '.mj-forms-field__conflict-btn--keep') as HTMLButtonElement;
        keepBtn.click();
        fixture.detectChanges();

        expect(fixture.componentInstance.ActiveConflict).toBeNull();
        expect(refreshCoordinator.ActiveConflicts.size).toBe(0);
        expect(record.Get('Name')).toBe('Acme Local Edit');
        const nameField = record.Fields.find(f => f.Name === 'Name')!;
        expect(nameField.OldValue).toBe('Acme Server Update');
        expect(nameField.Dirty).toBe(true);
    });

    it('supports "Use new value" (AcceptRemoteConflictValue) to adopt incoming server value and clear dirty state', () => {
        const record = makeAccount();
        const editCoordinator = new FormFieldEditCoordinator();
        const refreshCoordinator = new FormRecordRefreshCoordinator();

        const fixture = renderComponentFixture(MjFormFieldComponent, {
            declarations: [MjFormFieldComponent],
            imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
            providers: [
                { provide: FormFieldEditCoordinator, useValue: editCoordinator },
                { provide: FormRecordRefreshCoordinator, useValue: refreshCoordinator }
            ],
            inputs: {
                Record: record,
                FieldName: 'Name',
                Type: 'textbox',
                EditMode: true
            }
        });

        record.Set('Name', 'Acme Local Edit');

        const conflict: FormFieldConflict = {
            fieldName: 'Name',
            previousServerValue: 'Acme Corp',
            incomingServerValue: 'Acme Server Update',
            localEditedValue: 'Acme Local Edit'
        };

        refreshCoordinator.NotifyRemoteUpdate(
            record,
            new Set(['name']),
            undefined,
            new Map([['name', conflict]])
        );
        fixture.detectChanges();

        const edits: FormFieldEdit[] = [];
        editCoordinator.Edited$.subscribe(e => edits.push(e));
        const useRemoteBtn = query(fixture, '.mj-forms-field__conflict-btn--use-remote') as HTMLButtonElement;
        useRemoteBtn.click();
        fixture.detectChanges();

        expect(fixture.componentInstance.ActiveConflict).toBeNull();
        expect(refreshCoordinator.ActiveConflicts.size).toBe(0);
        expect(record.Get('Name')).toBe('Acme Server Update');
        const nameField = record.Fields.find(f => f.Name === 'Name')!;
        expect(nameField.OldValue).toBe('Acme Server Update');
        expect(nameField.Dirty).toBe(false);
        expect(edits).toEqual([{ FieldName: 'Name' }]);
    });

    it('does NOT render the history rewind trigger or dirty class on an unsaved (new) record even when the field is modified', () => {
        const unsavedRecord = new TestAccountEntity(makeAccountEntityInfo());
        unsavedRecord.NewRecord();
        expect(unsavedRecord.IsSaved).toBe(false);

        const fixture = renderComponentFixture(MjFormFieldComponent, {
            declarations: [MjFormFieldComponent],
            imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
            inputs: {
                Record: unsavedRecord,
                FieldName: 'Name',
                Type: 'textbox',
                EditMode: true
            }
        });

        const comp = fixture.componentInstance;
        // First write on a never-set field establishes OldValue; a subsequent edit marks field.Dirty = true
        // while the record is still unsaved (exactly what happens as a user types into a new record form).
        comp.Value = 'B';
        comp.Value = 'Brand New Account';
        fixture.detectChanges();

        expect(comp.IsFieldDirty).toBe(true);
        expect(comp.IsDirty).toBe(false);
        expect(hasClass(fixture, '.mj-forms-field', 'mj-forms-field--dirty')).toBe(false);
        expect(query(fixture, '.mj-forms-field__history-trigger')).toBeNull();

        // Programmatic hover/toggle must not open an original-value popover for an unsaved record
        comp.OnOriginalValueMouseEnter();
        comp.ToggleOriginalValuePopover();
        fixture.detectChanges();
        expect(comp.ShowOriginalValuePopover).toBe(false);
        expect(query(fixture, '.mj-forms-field__history-popover')).toBeNull();
    });

    it('groups the rewind trigger inside .mj-forms-field-label-actions inline alongside the label', () => {
        const record = makeAccount();
        const fixture = renderComponentFixture(MjFormFieldComponent, {
            declarations: [MjFormFieldComponent],
            imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
            inputs: {
                Record: record,
                FieldName: 'Name',
                Type: 'textbox',
                EditMode: true
            }
        });

        fixture.componentInstance.Value = 'Renamed Account';
        fixture.detectChanges();

        const labelRow = query(fixture, '.mj-forms-field-label-row');
        const actions = labelRow?.querySelector('.mj-forms-field-label-actions');
        const trigger = actions?.querySelector('.mj-forms-field__history-trigger');
        expect(labelRow).not.toBeNull();
        expect(actions).not.toBeNull();
        expect(trigger).not.toBeNull();
    });

    it('positions the original-value popover with fixed viewport coordinates, flips above near bottom, clamps horizontally, and closes on scroll/Escape', () => {
        const originalInnerWidth = window.innerWidth;
        const originalInnerHeight = window.innerHeight;
        Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true });

        try {
            const record = makeAccount();
            const fixture = renderComponentFixture(MjFormFieldComponent, {
                declarations: [MjFormFieldComponent],
                imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
                inputs: {
                    Record: record,
                    FieldName: 'Name',
                    Type: 'textbox',
                    EditMode: true
                }
            });

            const comp = fixture.componentInstance;
            comp.Value = 'Acme Updated';
            fixture.detectChanges();

            const trigger = query(fixture, '.mj-forms-field__history-trigger') as HTMLButtonElement;
            expect(trigger).not.toBeNull();

            // 1. Trigger in upper area, near right edge -> opens below and clamps horizontally inside 800px viewport
            vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
                top: 120,
                bottom: 140,
                left: 720,
                right: 740,
                width: 20,
                height: 20,
                x: 720,
                y: 120,
                toJSON: () => ({})
            });

            trigger.click();
            fixture.detectChanges();

            let popover = query(fixture, '.mj-forms-field__history-popover') as HTMLElement;
            expect(popover).not.toBeNull();
            expect(comp.OriginalValuePopoverAbove).toBe(false);
            expect(popover.style.position).toBe('fixed');
            expect(popover.style.zIndex).toBe('10000');
            expect(popover.style.top).toBe('146px'); // bottom (140) + gap (6)
            expect(popover.style.left).toBe('492px'); // clamped: 800 - 300 - 8

            // Closing via Escape key
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            fixture.detectChanges();
            expect(comp.ShowOriginalValuePopover).toBe(false);
            expect(query(fixture, '.mj-forms-field__history-popover')).toBeNull();

            // 2. Trigger near viewport bottom -> flips above using bottom offset
            vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
                top: 540,
                bottom: 560,
                left: 100,
                right: 120,
                width: 20,
                height: 20,
                x: 100,
                y: 540,
                toJSON: () => ({})
            });

            trigger.click();
            fixture.detectChanges();

            popover = query(fixture, '.mj-forms-field__history-popover') as HTMLElement;
            expect(popover).not.toBeNull();
            expect(comp.OriginalValuePopoverAbove).toBe(true);
            expect(popover.classList.contains('mj-forms-field__history-popover--above')).toBe(true);
            expect(popover.style.position).toBe('fixed');
            expect(popover.style.top).toBe('auto');
            expect(popover.style.bottom).toBe('66px'); // 600 - 540 + 6
            expect(popover.style.left).toBe('100px');

            // Closing on ancestor scroll
            document.dispatchEvent(new Event('scroll', { bubbles: true }));
            fixture.detectChanges();
            expect(comp.ShowOriginalValuePopover).toBe(false);
            expect(query(fixture, '.mj-forms-field__history-popover')).toBeNull();
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
            Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true });
        }
    });

    it('keeps the fixed original-value popover open across the trigger-to-popover hover gap and closes after mouseleave delay', () => {
        vi.useFakeTimers();
        try {
            const record = makeAccount();
            const fixture = renderComponentFixture(MjFormFieldComponent, {
                declarations: [MjFormFieldComponent],
                imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
                inputs: {
                    Record: record,
                    FieldName: 'Name',
                    Type: 'textbox',
                    EditMode: true
                }
            });

            const comp = fixture.componentInstance;
            comp.Value = 'Acme Hover Test';
            fixture.detectChanges();

            const trigger = query(fixture, '.mj-forms-field__history-trigger') as HTMLButtonElement;
            trigger.dispatchEvent(new MouseEvent('mouseenter'));
            fixture.detectChanges();
            expect(comp.ShowOriginalValuePopover).toBe(true);

            // Pointer leaves trigger toward popover
            trigger.dispatchEvent(new MouseEvent('mouseleave'));
            vi.advanceTimersByTime(60);
            fixture.detectChanges();
            expect(comp.ShowOriginalValuePopover).toBe(true);

            // Pointer enters popover before the 120ms close delay expires -> stays open
            const popover = query(fixture, '.mj-forms-field__history-popover') as HTMLElement;
            popover.dispatchEvent(new MouseEvent('mouseenter'));
            vi.advanceTimersByTime(200);
            fixture.detectChanges();
            expect(comp.ShowOriginalValuePopover).toBe(true);

            // Pointer leaves popover -> closes after delay
            popover.dispatchEvent(new MouseEvent('mouseleave'));
            vi.advanceTimersByTime(150);
            fixture.detectChanges();
            expect(comp.ShowOriginalValuePopover).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('consumes Escape with preventDefault and stopPropagation so parent document Escape listeners do not close the host dialog', () => {
        const record = makeAccount();
        const fixture = renderComponentFixture(MjFormFieldComponent, {
            declarations: [MjFormFieldComponent],
            imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
            inputs: {
                Record: record,
                FieldName: 'Name',
                Type: 'textbox',
                EditMode: true
            }
        });

        const comp = fixture.componentInstance;
        comp.Value = 'Acme Escape Test';
        fixture.detectChanges();

        const parentDialogEscapeSpy = vi.fn();
        document.addEventListener('keydown', parentDialogEscapeSpy);
        try {
            const trigger = query(fixture, '.mj-forms-field__history-trigger') as HTMLButtonElement;
            trigger.click();
            fixture.detectChanges();
            expect(comp.ShowOriginalValuePopover).toBe(true);

            const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            const stopSpy = vi.spyOn(escEvent, 'stopPropagation');
            const preventSpy = vi.spyOn(escEvent, 'preventDefault');

            document.dispatchEvent(escEvent);
            fixture.detectChanges();

            expect(comp.ShowOriginalValuePopover).toBe(false);
            expect(preventSpy).toHaveBeenCalledTimes(1);
            expect(stopSpy).toHaveBeenCalledTimes(1);
            expect(parentDialogEscapeSpy).not.toHaveBeenCalled();

            // Once popover is closed, a second Escape passes through to the parent dialog normally
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            expect(parentDialogEscapeSpy).toHaveBeenCalledTimes(1);
        } finally {
            document.removeEventListener('keydown', parentDialogEscapeSpy);
        }
    });

    it('portals .mj-forms-field__history-popover to document.body while open, ignores internal clicks/scrolls, and cleans up on close and destroy', async () => {
        const record = makeAccount();
        const fixture = renderComponentFixture(MjFormFieldComponent, {
            declarations: [MjFormFieldComponent],
            imports: [CommonModule, StubMarkdownComponent, StubCodeEditorComponent, StubSafeRichHtmlPipe, StubFieldOverrideBadgeComponent],
            inputs: {
                Record: record,
                FieldName: 'Name',
                Type: 'textbox',
                EditMode: true
            }
        });

        const comp = fixture.componentInstance;
        comp.Value = 'Acme Portal Test';
        fixture.detectChanges();

        const trigger = query(fixture, '.mj-forms-field__history-trigger') as HTMLButtonElement;
        trigger.click();
        fixture.detectChanges();

        // Allow portal microtask to relocate the popover into document.body
        await Promise.resolve();

        const portaled = document.body.querySelector(':scope > .mj-forms-field__history-popover') as HTMLElement | null;
        expect(portaled).not.toBeNull();
        expect(portaled?.parentElement).toBe(document.body);

        // Clicking or scrolling inside the portaled popover must NOT dismiss it
        const valueBox = portaled!.querySelector('.mj-forms-field__history-popover-value') as HTMLElement;
        valueBox.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        valueBox.dispatchEvent(new Event('scroll', { bubbles: false }));
        fixture.detectChanges();
        expect(comp.ShowOriginalValuePopover).toBe(true);
        expect(document.body.querySelector(':scope > .mj-forms-field__history-popover')).not.toBeNull();

        // Closing removes the portaled popover from document.body cleanly
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        fixture.detectChanges();
        expect(comp.ShowOriginalValuePopover).toBe(false);
        expect(document.body.querySelector(':scope > .mj-forms-field__history-popover')).toBeNull();

        // Re-open, portal again, then destroy component while open -> must leave no orphan in document.body
        trigger.click();
        fixture.detectChanges();
        await Promise.resolve();
        expect(document.body.querySelector(':scope > .mj-forms-field__history-popover')).not.toBeNull();

        fixture.destroy();
        expect(document.body.querySelector(':scope > .mj-forms-field__history-popover')).toBeNull();
    });
});
