import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query, queryAll, capture } from '@memberjunction/ng-test-utils';
import { MjKanbanBoardComponent } from './kanban-board.component';
import {
    ComputeKanbanSelection,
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

describe('MjKanbanBoardComponent (DOM — L1A Pure Containment)', () => {
    const COLUMNS: KanbanColumnDef[] = [
        { Key: 'todo', Label: 'To Do', Color: 'var(--mj-viz-1)', WipLimit: 3 },
        { Key: 'done', Label: 'Done', Color: 'var(--mj-viz-2)' },
    ];

    const CARDS: KanbanCardData[] = [
        {
            ID: 'c1',
            Title: 'First',
            Subtitle: 'sub one',
            ColumnKey: 'todo',
            BadgeText: 'High',
            FooterText: 'due soon',
        },
        { ID: 'c2', Title: 'Second', ColumnKey: 'todo' },
    ];

    const render = (inputs: Record<string, unknown>): ComponentFixture<MjKanbanBoardComponent<unknown>> =>
        renderComponentFixture(MjKanbanBoardComponent, { inputs });

    it('mounts MJKanbanController into .mj-ng-l1-host and destroys cleanly on unmount', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const ctrl = f.componentInstance.Controller;
        expect(ctrl).not.toBeNull();
        expect(ctrl?.IsMounted).toBe(true);
        expect(query(f, '[data-mj-kanban="true"]')).not.toBeNull();

        f.destroy();
        expect(ctrl?.IsDestroyed).toBe(true);
        expect(f.componentInstance.Controller).toBeNull();
    });

    it('renders one L1 column per Columns entry with synced Labels and card counts', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const cols = queryAll(f, '.mj-kb-col');
        expect(cols.length).toBe(2);
        const titles = queryAll(f, '.mj-kb-col-title').map((el) => el.textContent?.trim());
        expect(titles).toEqual(['To Do', 'Done']);
        const counts = queryAll(f, '[data-mj-col-count="true"]').map((el) => el.textContent?.trim());
        expect(counts[0]).toContain('2');
        expect(counts[1]).toBe('0');
    });

    it('renders cards inside their matching L1 column', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const todoCol = queryAll(f, '.mj-kb-col')[0];
        const doneCol = queryAll(f, '.mj-kb-col')[1];
        expect(todoCol.querySelectorAll('[data-card-id]').length).toBe(2);
        expect(doneCol.querySelectorAll('[data-card-id]').length).toBe(0);
    });

    it('renders horizontal swimlanes when Swimlanes input is supplied', () => {
        const lanes: KanbanSwimlaneDefinition[] = [
            { Key: 'web', Label: 'Web' },
            { Key: 'api', Label: 'API' },
        ];
        const laneCards: KanbanCardData[] = [
            { ID: 'c1', Title: 'UI', ColumnKey: 'todo', SwimlaneKey: 'web' },
            { ID: 'c2', Title: 'REST', ColumnKey: 'done', SwimlaneKey: 'api' },
        ];
        const f = render({ Columns: COLUMNS, Cards: laneCards, Swimlanes: lanes });
        expect(queryAll(f, '.mj-kb-swimlane').length).toBe(2);
    });

    it('emits CardClicked on card click and CardDoubleClicked on double-click', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const clicks = capture(f.componentInstance.CardClicked);
        const dblClicks = capture(f.componentInstance.CardDoubleClicked);

        const cardEl = query(f, '[data-card-id="c1"]') as HTMLElement;
        expect(cardEl).not.toBeNull();
        cardEl.click();
        cardEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

        expect(clicks.length).toBe(1);
        expect(clicks[0].ID).toBe('c1');
        expect(dblClicks.length).toBe(1);
        expect(dblClicks[0].ID).toBe('c1');
    });

    it('supports cancelable BeforeCardMove veto and AfterCardMove + CardMoved emission', async () => {
        const { MJCancellableEventArgs } = await import('@memberjunction/display-core');
        const f = render({ Columns: COLUMNS, Cards: CARDS });
        const afterMoves = capture(f.componentInstance.AfterCardMove);
        const legacyMoves = capture(f.componentInstance.CardMoved);

        const sub = f.componentInstance.BeforeCardMove.subscribe((e) => {
            expect(e).toBeInstanceOf(MJCancellableEventArgs);
            e.Cancel = true;
            e.CancelReason = 'Blocked';
        });
        expect(f.componentInstance.MoveCard('c1', 'done')).toBe(false);
        expect(afterMoves).toHaveLength(0);
        sub.unsubscribe();

        expect(f.componentInstance.MoveCard('c1', 'done')).toBe(true);
        expect(afterMoves).toHaveLength(1);
        expect(afterMoves[0].Card.ID).toBe('c1');
        expect(afterMoves[0].FromColumn).toBe('todo');
        expect(afterMoves[0].ToColumn).toBe('done');
        expect(legacyMoves).toHaveLength(1);
        expect(f.componentInstance.LiveAnnouncement).toContain('Moved First');
    });

    it('supports cancelable BeforeColumnCollapse and column toggle via L1 controller', async () => {
        const { MJCancellableEventArgs } = await import('@memberjunction/display-core');
        const f = render({ Columns: COLUMNS, Cards: CARDS });

        const sub = f.componentInstance.BeforeColumnCollapse.subscribe((e) => {
            expect(e).toBeInstanceOf(MJCancellableEventArgs);
            e.Cancel = true;
        });
        f.componentInstance.ToggleColumnCollapsed('done');
        expect(f.componentInstance.CollapsedColumns).toEqual([]);
        sub.unsubscribe();

        f.componentInstance.ToggleColumnCollapsed('done');
        expect(f.componentInstance.CollapsedColumns).toEqual(['done']);
    });

    it('supports inline quick-add with BeforeQuickAdd / AfterQuickAdd / QuickAdd', () => {
        const f = render({ Columns: COLUMNS, Cards: CARDS, EnableQuickAdd: true });
        const quickAdds = capture(f.componentInstance.QuickAdd);
        const afterAdds = capture(f.componentInstance.AfterQuickAdd);

        const trigger = query(f, '.mj-kb-quick-add-btn') as HTMLButtonElement;
        expect(trigger).not.toBeNull();
        trigger.click();

        const input = query(f, '.mj-kb-quick-add-input') as HTMLInputElement;
        expect(input).not.toBeNull();
        input.value = '  New Cold-Chain Order  ';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

        expect(quickAdds).toEqual([{ ColumnKey: 'todo', Title: 'New Cold-Chain Order' }]);
        expect(afterAdds).toEqual([{ ColumnKey: 'todo', Title: 'New Cold-Chain Order' }]);
    });

    it('projects #cardTemplate, #columnHeaderTemplate, #columnFooterTemplate, and #emptyColumnTemplate via ViewContainerRef', () => {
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

    it('supports imperative SelectCards, ExpandAll/CollapseAll, GetState/ApplyState, and ComputeKanbanSelection', () => {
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

        const sel = ComputeKanbanSelection(['c1', 'c2'], ['c1'], 'c1', 'c2', { ShiftKey: true });
        expect(sel.SelectedIDs).toEqual(['c1', 'c2']);
    });
});
