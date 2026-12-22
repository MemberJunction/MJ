import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { KanbanViewConfig, KanbanViewPropSheetComponent } from './kanban-view-prop-sheet.component';

function makeKanbanEntity(): EntityInfo {
    return new EntityInfo({
        ID: 'E-KNB-01',
        Name: 'Tasks',
        DisplayName: 'Tasks',
        Fields: [
            { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
            { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
            {
                ID: 'F3',
                Name: 'Status',
                Type: 'nvarchar',
                Length: 40,
                AllowsNull: false,
                ValueListType: 'List',
                EntityFieldValues: [
                    { Value: 'Open', Sequence: 1 },
                    { Value: 'In Progress', Sequence: 2 },
                    { Value: 'Done', Sequence: 3 },
                ],
                Sequence: 2,
            },
            {
                ID: 'F4',
                Name: 'Priority',
                Type: 'nvarchar',
                Length: 20,
                AllowsNull: true,
                ValueListType: 'List',
                EntityFieldValues: [
                    { Value: 'High', Sequence: 1 },
                    { Value: 'Low', Sequence: 2 },
                ],
                Sequence: 3,
            },
            { ID: 'F5', Name: 'TotalAmount', Type: 'money', AllowsNull: true, Sequence: 4 },
            { ID: 'F6', Name: 'DueDate', Type: 'datetime', AllowsNull: true, Sequence: 5 },
            { ID: 'F7', Name: 'OwnerName', Type: 'nvarchar', Length: 100, AllowsNull: true, Sequence: 6 },
            { ID: 'F8', Name: 'PercentComplete', Type: 'int', AllowsNull: true, Sequence: 7 },
        ],
    });
}

describe('KanbanViewPropSheetComponent (DOM)', () => {
    it('renders grouping, swimlane, summary, and display field selects and emits configChange', () => {
        const fixture = renderComponentFixture(KanbanViewPropSheetComponent, {
            imports: [EntityViewerModule],
            setup: (c) => {
                c.entity = makeKanbanEntity();
                c.config = { groupByField: 'Status', titleField: 'Title' };
            },
        });
        expect(query(fixture, '[data-testid="kanban-group-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-swimlane-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-summary-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-summary-op-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-summary-format-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-title-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-subtitle-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-badge-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-priority-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-avatar-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-duedate-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-progress-field-select"]')).not.toBeNull();
        expect(query(fixture, '[data-testid="kanban-quick-add-checkbox"]')).not.toBeNull();

        const emitted = capture(fixture.componentInstance.configChange);
        fixture.componentInstance.Patch({ sortDirection: 'desc' });
        fixture.detectChanges();

        expect(emitted).toEqual([{ groupByField: 'Status', titleField: 'Title', sortDirection: 'desc' }]);
    });

    it('renders WIP limit inputs for group-by columns and emits updated wipLimits', () => {
        const fixture = renderComponentFixture(KanbanViewPropSheetComponent, {
            imports: [EntityViewerModule],
            setup: (c) => {
                c.entity = makeKanbanEntity();
                c.config = { groupByField: 'Status', titleField: 'Title' };
            },
        });

        const wipInput = query(fixture, '[data-testid="kanban-wip-input-In Progress"]') as HTMLInputElement;
        expect(wipInput).not.toBeNull();

        const emitted = capture(fixture.componentInstance.configChange);
        wipInput.value = '3';
        wipInput.dispatchEvent(new Event('change'));
        fixture.detectChanges();

        expect((emitted[0] as KanbanViewConfig).wipLimits).toEqual({ 'In Progress': 3 });
    });

    it('populates numeric and date options from entity field types', () => {
        const fixture = renderComponentFixture(KanbanViewPropSheetComponent, {
            imports: [EntityViewerModule],
            setup: (c) => {
                c.entity = makeKanbanEntity();
                c.config = { groupByField: 'Status' };
            },
        });

        const numericVals = fixture.componentInstance.NumericFieldOptions.map((o) => o.Value);
        expect(numericVals).toContain('TotalAmount');
        expect(numericVals).toContain('PercentComplete');
        expect(numericVals).not.toContain('Title');

        const dateVals = fixture.componentInstance.DateFieldOptions.map((o) => o.Value);
        expect(dateVals).toContain('DueDate');
    });

    it.each<'field-security' | 'record-name-template'>(['field-security', 'record-name-template'])(
        'leaves a %s-withheld column out of the card display fields',
        (kind) => {
            const entity = makeKanbanEntity();
            if (kind === 'field-security') {
                entity.EnableFieldLevelSecurity = true;
                vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['ownername']));
            } else {
                Object.defineProperty(entity, 'HasRecordNameWithheldFieldsSurface', { get: () => true, configurable: true });
                vi.spyOn(entity, 'GetRecordNameWithheldFields').mockReturnValue(new Set(['ownername']));
            }
            const user = new UserInfo(undefined, { ID: 'user-knb-1', Name: 'Board Reader' });
            const provider: Partial<IMetadataProvider> = { CurrentUser: user };
            const fixture = renderComponentFixture(KanbanViewPropSheetComponent, {
                imports: [EntityViewerModule],
                setup: (c) => {
                    c.Provider = provider as IMetadataProvider;
                    c.entity = entity;
                    c.config = { groupByField: 'Status' };
                },
            });

            const displayNames = fixture.componentInstance.DisplayFields.map((f) => f.Name);
            expect(displayNames).toContain('Title');
            expect(displayNames).not.toContain('OwnerName');
        },
    );
});
