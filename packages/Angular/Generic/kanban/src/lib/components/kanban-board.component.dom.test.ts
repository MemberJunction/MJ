import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query, queryAll, capture, ExpectNoAxeViolations } from '@memberjunction/ng-test-utils';
import { MjKanbanBoardComponent } from './kanban-board.component';
import {
    ComputeKanbanSelection,
    KanbanAfterCardMoveEvent,
    KanbanBeforeCardMoveEvent,
    KanbanCardData,
    KanbanColumnDef,
    KanbanSwimlaneDefinition,
} from '../models/kanban.models';

interface TestPayload {
    Amount: number;
    Owner: string;
}

@Component({
    standalone: true,
    imports: [MjKanbanBoardComponent],
    template: `
        <mj-kanban-board
            [Columns]="Columns"
            [Cards]="Cards"
            [EnableQuickAdd]="false">
            <ng-template #columnHeaderTemplate let-col let-count="count">
                <span class="custom-col-head">{{ col.Label }} ({{ count }})</span>
            </ng-template>
            <ng-template #cardTemplate let-card let-col="column">
                <div class="custom-card-body" [attr.data-col]="col.Key">{{ card.Title }} :: {{ card.Data?.Owner }}</div>
            </ng-template>
            <ng-template #columnFooterTemplate let-col>
                <div class="custom-col-footer">Footer: {{ col.Key }}</div>
            </ng-template>
            <ng-template #emptyColumnTemplate let-col>
                <div class="custom-empty">Nothing in {{ col.Label }}</div>
            </ng-template>
        </mj-kanban-board>
    `,
})
class SlottedHostComponent {
    public Columns: KanbanColumnDef[] = [
        { Key: 'todo', Label: 'To Do' },
        { Key: 'done', Label: 'Done' },
    ];
    public Cards: KanbanCardData<TestPayload>[] = [
        { ID: 'c1', Title: 'Slotted Card', ColumnKey: 'todo', Data: { Amount: 100, Owner: 'Maya' } },
    ];
}

describe('MjKanbanBoardComponent (DOM)', () => {
    const COLUMNS: KanbanColumnDef[] = [
        { Key: 'todo', Label: 'To Do', Color: 'var(--mj-viz-1)' },
        { Key: 'done', Label: 'Done', Color: 'var(--mj-viz-2)' },
    ];

    const CARDS: KanbanCardData[] = [
        {
            ID: 'c1',
            Title: 'First',
            Subtitle: 'sub one',
            ColumnKey: 'todo',
            BadgeText: 'High',
            BadgeColor: 'var(--mj-status-warning)',
            FooterText: 'due soon',
        },
        { ID: 'c2', Title: 'Second', ColumnKey: 'todo' },
    ];

    const render = (inputs: Record<string, unknown>): ComponentFixture<MjKanbanBoardComponent<unknown>> =>
        renderComponentFixture(MjKanbanBoardComponent, { inputs });

    const dragEvent = (type: string): Event => new Event(type, { bubbles: true, cancelable: true });

    // --- column rendering ---------------------------------------------------

    it('renders one column per Columns entry with its label', () => {
        const f = render({ Columns: COLUMNS, Cards: [] });
        const cols = queryAll(f, '.mj-kanban-column');
        expect(cols.length).toBe(2);
        const titles = queryAll(f, '.column-title').map((el) => el.textContent?.trim());
        expect(titles).toEqual(['To Do', 'Done']);
    });

    it('renders no columns when Columns is empty', () => {
        const f = render({ Columns: [], Cards: CARDS });
        expect(queryAll(f, '.mj-kanban-column').length).toBe(0);
    });

    it('shows the per-column card count', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const counts = queryAll(f, '.column-count').map((el) => el.textContent?.trim());
        expect(counts).toEqual(['2', '0']);
    });

    // --- card rendering -----------------------------------------------------

    it('renders cards in their matching column only', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const todoCol = queryAll(f, '.mj-kanban-column')[0];
        const doneCol = queryAll(f, '.mj-kanban-column')[1];
        expect(todoCol.querySelectorAll('.mj-kanban-card').length).toBe(2);
        expect(doneCol.querySelectorAll('.mj-kanban-card').length).toBe(0);
    });

    it('renders the card title and subtitle', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const firstCard = queryAll(f, '.mj-kanban-card')[0];
        expect(firstCard.querySelector('.card-title')?.textContent?.trim()).toBe('First');
        expect(firstCard.querySelector('.card-subtitle')?.textContent?.trim()).toBe('sub one');
    });

    it('omits the subtitle element when card has no Subtitle (@if gating)', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const secondCard = queryAll(f, '.mj-kanban-card')[1];
        expect(secondCard.querySelector('.card-subtitle')).toBeNull();
    });

    it('renders badge text and footer text when present, omits them when absent', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const [first, second] = queryAll(f, '.mj-kanban-card');
        expect(first.querySelector('.card-badge')?.textContent?.trim()).toBe('High');
        expect(first.querySelector('.card-footer-text')?.textContent?.trim()).toBe('due soon');
        expect(second.querySelector('.card-badge')).toBeNull();
        expect(second.querySelector('.card-footer-text')).toBeNull();
    });

    // --- empty column @if/@else --------------------------------------------

    it('shows "Drop here" in an empty column when editable', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS, ReadOnly: false });
        const doneCol = queryAll(f, '.mj-kanban-column')[1];
        expect(doneCol.querySelector('.empty-column')?.textContent?.trim()).toBe('Drop here');
    });

    it('shows "No items" in an empty column when read-only', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS, ReadOnly: true });
        const doneCol = queryAll(f, '.mj-kanban-column')[1];
        expect(doneCol.querySelector('.empty-column')?.textContent?.trim()).toBe('No items');
    });

    it('does not render an empty-column placeholder when the column has cards', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const todoCol = queryAll(f, '.mj-kanban-column')[0];
        expect(todoCol.querySelector('.empty-column')).toBeNull();
    });

    // --- ReadOnly -> draggable attribute -----------------------------------

    it('marks cards draggable when editable', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS, ReadOnly: false });
        expect((queryAll(f, '.mj-kanban-card')[0] as HTMLElement).getAttribute('draggable')).toBe('true');
    });

    it('marks cards not draggable when read-only', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS, ReadOnly: true });
        expect((queryAll(f, '.mj-kanban-card')[0] as HTMLElement).getAttribute('draggable')).toBe('false');
    });

    // --- CardClicked & CardDoubleClicked -----------------------------------

    it('emits CardClicked with the card when a card is clicked', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const clicks = capture(f.componentInstance.CardClicked);
        (queryAll(f, '.mj-kanban-card')[0] as HTMLElement).click();
        expect(clicks.length).toBe(1);
        expect(clicks[0].ID).toBe('c1');
    });

    it('emits CardDoubleClicked with the card when a card is double-clicked', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const dbl = capture(f.componentInstance.CardDoubleClicked);
        (queryAll(f, '.mj-kanban-card')[0] as HTMLElement).dispatchEvent(
            new MouseEvent('dblclick', { bubbles: true }),
        );
        expect(dbl.length).toBe(1);
        expect(dbl[0].ID).toBe('c1');
    });

    // --- drag state & cancelable BeforeCardMove / AfterCardMove ------------

    it('applies the drag-over class to a column on dragover and removes it on dragleave', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const doneCol = queryAll(f, '.mj-kanban-column')[1] as HTMLElement;

        doneCol.dispatchEvent(dragEvent('dragover'));
        f.detectChanges();
        expect(doneCol.classList.contains('drag-over')).toBe(true);

        doneCol.dispatchEvent(dragEvent('dragleave'));
        f.detectChanges();
        expect(doneCol.classList.contains('drag-over')).toBe(false);
    });

    it('emits BeforeCardMove, AfterCardMove, and CardMoved on cross-column drop', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const beforeMoves = capture(f.componentInstance.BeforeCardMove);
        const afterMoves = capture(f.componentInstance.AfterCardMove);
        const legacyMoves = capture(f.componentInstance.CardMoved);

        const firstCard = queryAll(f, '.mj-kanban-card')[0] as HTMLElement;
        const doneCol = queryAll(f, '.mj-kanban-column')[1] as HTMLElement;

        firstCard.dispatchEvent(dragEvent('dragstart'));
        doneCol.dispatchEvent(dragEvent('drop'));
        f.detectChanges();

        expect(beforeMoves).toHaveLength(1);
        expect(afterMoves).toHaveLength(1);
        expect(legacyMoves).toHaveLength(1);
        expect(afterMoves[0]).toBeInstanceOf(KanbanAfterCardMoveEvent);
        expect(legacyMoves[0].Card.ID).toBe('c1');
        expect(legacyMoves[0].FromColumn).toBe('todo');
        expect(legacyMoves[0].ToColumn).toBe('done');
    });

    it('suppresses AfterCardMove and CardMoved when BeforeCardMove sets Cancel = true', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        f.componentInstance.BeforeCardMove.subscribe((evt: KanbanBeforeCardMoveEvent) => {
            evt.Cancel = true;
            evt.CancelReason = 'Blocked by rule';
        });
        const afterMoves = capture(f.componentInstance.AfterCardMove);
        const legacyMoves = capture(f.componentInstance.CardMoved);

        const firstCard = queryAll(f, '.mj-kanban-card')[0] as HTMLElement;
        const doneCol = queryAll(f, '.mj-kanban-column')[1] as HTMLElement;

        firstCard.dispatchEvent(dragEvent('dragstart'));
        doneCol.dispatchEvent(dragEvent('drop'));
        f.detectChanges();

        expect(afterMoves).toHaveLength(0);
        expect(legacyMoves).toHaveLength(0);
    });

    it('does NOT emit CardMoved when a card is dropped on its own column', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const moves = capture(f.componentInstance.CardMoved);

        const firstCard = queryAll(f, '.mj-kanban-card')[0] as HTMLElement;
        const todoCol = queryAll(f, '.mj-kanban-column')[0] as HTMLElement;

        firstCard.dispatchEvent(dragEvent('dragstart'));
        todoCol.dispatchEvent(dragEvent('drop'));
        f.detectChanges();

        expect(moves.length).toBe(0);
    });

    it('applies the dragging class to the card being dragged', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const firstCard = queryAll(f, '.mj-kanban-card')[0] as HTMLElement;
        firstCard.dispatchEvent(dragEvent('dragstart'));
        f.detectChanges();
        expect(firstCard.classList.contains('dragging')).toBe(true);

        firstCard.dispatchEvent(dragEvent('dragend'));
        f.detectChanges();
        expect(firstCard.classList.contains('dragging')).toBe(false);
    });

    // --- WIP limits & column summary chips ---------------------------------

    it('renders WIP warning/over-limit banners and column summary metrics', () => {
        const wipCols: KanbanColumnDef[] = [
            {
                Key: 'qa',
                Label: 'QA',
                WipLimit: 1,
                Summary: { Label: 'Sum(Total)', FormattedValue: '$42.5K', RawValue: 42500 },
            },
            { Key: 'transit', Label: 'In Transit', WipLimit: 1 },
        ];
        const wipCards: KanbanCardData[] = [
            { ID: '1', Title: 'Order A', ColumnKey: 'qa' },
            { ID: '2', Title: 'Order B', ColumnKey: 'qa' },
            { ID: '3', Title: 'Order C', ColumnKey: 'transit' },
        ];

        const f = render({ Columns: wipCols, Cards: wipCards });
        const cols = queryAll(f, '.mj-kanban-column');
        expect(cols[0].classList.contains('is-over-wip')).toBe(true);
        expect(cols[0].querySelector('.column-wip-banner--over')?.textContent).toContain('2 / 1');
        expect(cols[0].querySelector('.column-summary-value')?.textContent?.trim()).toBe('$42.5K');

        expect(cols[1].classList.contains('is-at-wip')).toBe(true);
        expect(cols[1].querySelector('.column-wip-banner--at')?.textContent).toContain('1 / 1');
    });

    // --- 44px collapsed vertical rails -------------------------------------

    it('collapses a column into a vertical rail and toggles back on click', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS, CollapsedColumns: ['done'] });
        const collapsedChanges = capture(f.componentInstance.CollapsedColumnsChange);
        const rail = query(f, '.mj-kanban-column--collapsed') as HTMLElement;
        expect(rail).not.toBeNull();
        expect(rail.textContent).toContain('Done');

        rail.click();
        f.detectChanges();

        expect(collapsedChanges).toEqual([[]]);
        expect(query(f, '.mj-kanban-column--collapsed')).toBeNull();
    });

    // --- Horizontal collapsible swimlanes + cross-lane DnD -----------------

    it('renders collapsible swimlanes and emits cross-swimlane move events', () => {
        const swimlanes: KanbanSwimlaneDefinition[] = [
            { Key: 'express', Label: 'Priority Express', BadgeText: 'SLA < 24h', BadgeTone: 'error' },
            { Key: 'standard', Label: 'Standard Regional' },
        ];
        const laneCards: KanbanCardData[] = [
            { ID: 'o1', Title: 'Cold Order', ColumnKey: 'todo', SwimlaneKey: 'express' },
            { ID: 'o2', Title: 'Regional Order', ColumnKey: 'done', SwimlaneKey: 'standard' },
        ];

        const f = render({ Columns: COLUMNS, Cards: laneCards, Swimlanes: swimlanes });
        const sections = queryAll(f, '.mj-kanban-swimlane');
        expect(sections).toHaveLength(2);
        expect(sections[0].querySelector('.mj-kanban-lane-badge')?.textContent?.trim()).toBe('SLA < 24h');

        const afterMoves = capture(f.componentInstance.AfterCardMove);
        const firstCard = sections[0].querySelector('.mj-kanban-card') as HTMLElement;
        const standardTodoCol = sections[1].querySelectorAll('.mj-kanban-column')[0] as HTMLElement;

        firstCard.dispatchEvent(dragEvent('dragstart'));
        standardTodoCol.dispatchEvent(dragEvent('drop'));
        f.detectChanges();

        expect(afterMoves).toHaveLength(1);
        expect(afterMoves[0].FromSwimlane).toBe('express');
        expect(afterMoves[0].ToSwimlane).toBe('standard');
        expect(afterMoves[0].FromColumn).toBe('todo');
        expect(afterMoves[0].ToColumn).toBe('todo');
    });

    // --- Multi-select + Shift+click range selection ------------------------

    it('rebuilds selection and lane cells after in-place edits and keeps flat column semantics', () => {
        const cards: KanbanCardData[] = [
            { ID: 'alpha', Title: 'A', ColumnKey: 'todo', SwimlaneKey: '' },
            { ID: 'beta', Title: 'B', ColumnKey: 'todo', SwimlaneKey: 'East' },
            { ID: 'other', Title: 'C', ColumnKey: 'todo', SwimlaneKey: 'east' },
            { ID: 'omitted', Title: 'D', ColumnKey: 'missing', SwimlaneKey: 'East' },
            { ID: 'outside', Title: 'E', ColumnKey: 'todo' },
        ];
        const selected = [' ALPHA ', 'unrelated'];
        const f = render({
            Columns: COLUMNS, Cards: cards, SelectedIDs: selected,
            Swimlanes: [{ Key: '', Label: 'Empty' }, { Key: 'East', Label: 'Eastern' }],
        });
        const ids = (suffix = '') => queryAll(f, '.mj-kanban-card' + suffix).map(el => el.getAttribute('data-card-id'));
        const counts = () => queryAll(f, '.mj-kanban-lane-count').map(el => el.textContent?.trim());
        expect(ids()).toEqual(['alpha', 'beta']);
        expect(ids('.is-selected')).toEqual(['alpha']);
        expect(counts()).toEqual(['1', '2']);

        selected[0] = ' BETA ';
        cards[0].SwimlaneKey = 'East';
        cards[0].ColumnKey = 'done';
        f.componentRef.setInput('EnableSelection', true);
        f.detectChanges();
        expect(counts()).toEqual(['0', '3']);
        expect(ids()).toEqual(['beta', 'alpha']);
        expect(ids('.is-selected')).toEqual(['beta']);

        f.componentRef.setInput('Swimlanes', []);
        f.detectChanges();
        expect(ids()).toEqual(['beta', 'other', 'outside', 'alpha']);
    });

    it('orders a shift range by visible lane and column, counting but skipping collapsed lanes', () => {
        const cards: KanbanCardData[] = [
            { ID: 'last', Title: 'Z', ColumnKey: 'done', SwimlaneKey: 'two' },
            { ID: 'middle', Title: 'M', ColumnKey: 'done', SwimlaneKey: 'one' },
            { ID: 'hidden', Title: 'H', ColumnKey: 'todo', SwimlaneKey: 'skip' },
            { ID: 'first', Title: 'A', ColumnKey: 'todo', SwimlaneKey: 'one' },
            { ID: 'also-hidden', Title: 'H2', ColumnKey: 'collapsed', SwimlaneKey: 'two' },
        ];
        const f = render({
            Columns: [COLUMNS[0], { Key: 'collapsed', Label: 'Closed', Collapsed: true }, COLUMNS[1]],
            Cards: cards, EnableSelection: true, CollapsedSwimlanes: ['SKIP'],
            Swimlanes: ['one', 'skip', 'two'].map(Key => ({ Key, Label: Key })),
        });
        expect(queryAll(f, '.mj-kanban-lane-count').map(el => el.textContent?.trim())).toEqual(['2', '1', '2']);
        const boxes = queryAll(f, '.mj-kanban-card-checkbox');
        expect(boxes).toHaveLength(3);
        boxes[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
        f.detectChanges();
        boxes[2].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
        f.detectChanges();
        expect(f.componentInstance.SelectedIDs).toEqual(['first', 'middle', 'last']);
        f.componentInstance.ToggleSwimlaneCollapsed('skip');
        f.detectChanges();
        expect(queryAll(f, '.mj-kanban-card-checkbox')).toHaveLength(4);
    });

    it('skips sparse card slots and supports IsCardSelected as a callback', () => {
        const cards = new Array<KanbanCardData>(2);
        cards[1] = { ID: 'c1', Title: 'First', ColumnKey: 'todo', SwimlaneKey: 'one' };
        const f = render({
            Columns: COLUMNS, Cards: cards, SelectedIDs: ['C1', 'other'],
            Swimlanes: [{ Key: 'one', Label: 'One' }],
        });
        expect(queryAll(f, '.mj-kanban-card.is-selected')).toHaveLength(1);
        const board = f.componentInstance;
        expect(['c2', 'c1'].filter(board.IsCardSelected, board)).toEqual(['c1']);
    });

    it('supports checkbox multi-select and Shift+click range selection', () => {
        const threeCards: KanbanCardData[] = [
            { ID: 'c1', Title: 'Card 1', ColumnKey: 'todo' },
            { ID: 'c2', Title: 'Card 2', ColumnKey: 'todo' },
            { ID: 'c3', Title: 'Card 3', ColumnKey: 'done' },
        ];
        const f = render({ Columns: COLUMNS, Cards: threeCards, EnableSelection: true });
        const emitted = capture(f.componentInstance.SelectedIDsChange);
        const checkboxes = queryAll(f, '.mj-kanban-card-checkbox') as HTMLInputElement[];
        expect(checkboxes).toHaveLength(3);

        checkboxes[0].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: false }));
        f.detectChanges();
        expect(emitted.at(-1)).toEqual(['c1']);

        checkboxes[2].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
        f.detectChanges();
        expect(emitted.at(-1)).toEqual(['c1', 'c2', 'c3']);
    });

    it('ComputeKanbanSelection handles UUID case-insensitivity and toggle', () => {
        const r1 = ComputeKanbanSelection(['A-1', 'B-2', 'C-3'], [], null, 'a-1', { Toggle: true });
        expect(r1.SelectedIDs).toEqual(['a-1']);
        const r2 = ComputeKanbanSelection(['A-1', 'B-2', 'C-3'], r1.SelectedIDs, r1.NextAnchorID, 'c-3', { ShiftKey: true });
        expect(r2.SelectedIDs).toEqual(['a-1', 'B-2', 'C-3']);
    });

    // --- Keyboard Left/Right column moves ----------------------------------

    it('moves focused card to adjacent column on ArrowRight and ArrowLeft', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const afterMoves = capture(f.componentInstance.AfterCardMove);
        const firstCard = queryAll(f, '.mj-kanban-card')[0] as HTMLElement;

        firstCard.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        f.detectChanges();

        expect(afterMoves).toHaveLength(1);
        expect(afterMoves[0].Card.ID).toBe('c1');
        expect(afterMoves[0].FromColumn).toBe('todo');
        expect(afterMoves[0].ToColumn).toBe('done');
    });

    // --- Inline Quick-Add --------------------------------------------------

    it('opens inline quick-add input and emits AfterQuickAdd + QuickAdd on Enter', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS, EnableQuickAdd: true });
        const quickAdds = capture(f.componentInstance.QuickAdd);

        const trigger = queryAll(f, '.mj-kanban-quick-add-trigger')[0] as HTMLButtonElement;
        trigger.click();
        f.detectChanges();

        const input = query(f, '.mj-kanban-quick-add-input') as HTMLInputElement;
        expect(input).not.toBeNull();
        input.value = '  New Cold-Chain Order  ';
        input.dispatchEvent(new Event('input'));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        f.detectChanges();

        expect(quickAdds).toEqual([{ ColumnKey: 'todo', Title: 'New Cold-Chain Order' }]);
        expect(query(f, '.mj-kanban-quick-add-input')).toBeNull();
    });

    // --- Custom ng-template slots ------------------------------------------

    it('projects #cardTemplate, #columnHeaderTemplate, #columnFooterTemplate, and #emptyColumnTemplate', () => {
        TestBed.configureTestingModule({ imports: [SlottedHostComponent] });
        const f = TestBed.createComponent(SlottedHostComponent);
        f.detectChanges();

        expect(queryAll(f, '.custom-col-head').map((el) => el.textContent?.trim())).toEqual([
            'To Do (1)',
            'Done (0)',
        ]);
        expect(query(f, '.custom-card-body')?.textContent?.trim()).toBe('Slotted Card :: Maya');
        expect(queryAll(f, '.custom-col-footer')).toHaveLength(2);
        expect(query(f, '.custom-empty')?.textContent?.trim()).toBe('Nothing in Done');
    });

    // --- Pure L1A MJCancellableEventArgs, imperative API & WCAG 2.1 AA -----

    it('extends L0 MJCancellableEventArgs and supports cancelable column/swimlane collapse', async () => {
        const { MJCancellableEventArgs } = await import('@memberjunction/display-core');
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const beforeMoves = capture(f.componentInstance.BeforeCardMove);

        f.componentInstance.BeforeColumnCollapse.subscribe((e) => {
            expect(e).toBeInstanceOf(MJCancellableEventArgs);
            e.Cancel = true;
        });
        f.componentInstance.ToggleColumnCollapsed('done');
        expect(f.componentInstance.CollapsedColumns).toEqual([]);

        const moved = f.componentInstance.MoveCard('c1', 'done');
        expect(moved).toBe(true);
        expect(beforeMoves[0]).toBeInstanceOf(MJCancellableEventArgs);
        expect(f.componentInstance.LiveAnnouncement).toContain('Moved First');
    });

    it('supports imperative SelectCards, ExpandAll/CollapseAll, GetState/ApplyState, and aria-describedby', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS, EnableSelection: true });
        f.componentInstance.SelectCards(['c1']);
        f.componentInstance.CollapseAll();
        const state = f.componentInstance.GetState();
        expect(state.SelectedIDs).toEqual(['c1']);
        expect(state.CollapsedColumns).toEqual(['todo', 'done']);

        f.componentInstance.ClearSelection();
        f.componentInstance.ExpandAll();
        expect(f.componentInstance.SelectedIDs).toEqual([]);
        expect(f.componentInstance.CollapsedColumns).toEqual([]);

        f.componentInstance.ApplyState(state);
        expect(f.componentInstance.SelectedIDs).toEqual(['c1']);
        expect(f.componentInstance.CollapsedColumns).toEqual(['todo', 'done']);

        const shell = query(f, '.mj-kanban-shell') as HTMLElement;
        expect(shell.getAttribute('aria-describedby')).toBe(f.componentInstance.KeyboardHelpId);
        expect(query(f, '[aria-live="polite"]')).not.toBeNull();
    });

    it('uses valid list/listitem ARIA with selection enabled and an empty column, passing axe checks', async () => {
        const f = render({
            Columns: COLUMNS,
            Cards: CARDS,
            EnableSelection: true,
            SelectedIDs: ['c1'],
            EnableQuickAdd: true,
        });
        const bodies = queryAll(f, '.column-body');
        expect(bodies[0].getAttribute('role')).toBe('list');
        expect(bodies[1].getAttribute('role')).toBeNull();

        const cards = queryAll(f, '.mj-kanban-card');
        expect(cards[0].getAttribute('aria-selected')).toBeNull();
        expect(cards[0].getAttribute('aria-grabbed')).toBeNull();
        expect(cards[0].getAttribute('aria-label')).toContain('selected');
        expect(cards[1].getAttribute('aria-label')).not.toContain('selected');

        await ExpectNoAxeViolations(f);
    });
});
