import { describe, it, expect, vi } from 'vitest';
import { Component, ViewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, type DisplayRecord, type IDatasetSchema } from '@memberjunction/display-core';
import { MJCardGalleryController } from '@memberjunction/display-core/dom';
import { MJCardGalleryComponent } from './card-gallery.component';
import {
  BeforeCardActionEventArgs,
  BeforeCardOpenEventArgs,
  BeforeCardSelectEventArgs,
} from './card-gallery.events';

const SCHEMA: IDatasetSchema = {
  Name: 'Contacts',
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Role', DisplayName: 'Role', DataType: 'string', SemanticRole: 'subtitle' },
    { Name: 'Team', DisplayName: 'Team', DataType: 'string', SemanticRole: 'status' },
  ],
};

const RECORDS: DisplayRecord[] = [
  { ID: 'c1', Name: 'Ada Lovelace', Role: 'Architect', Team: 'Platform' },
  { ID: 'c2', Name: 'Grace Hopper', Role: 'Fellow', Team: 'Platform' },
  { ID: 'c3', Name: 'Alan Turing', Role: 'Researcher', Team: 'AI' },
];

@Component({
  standalone: true,
  imports: [MJCardGalleryComponent],
  template: `
    <ng-template #bodyTpl let-rec let-key="Key">
      <div data-testid="custom-card-body">{{ key }}: {{ rec['Role'] }}</div>
    </ng-template>
    <mj-card-gallery
      [Schema]="Schema"
      [Records]="Records"
      [CardBodyTemplate]="bodyTpl" />
  `,
})
class CustomCardHostComponent {
  public Schema = SCHEMA;
  public Records = RECORDS;
  @ViewChild(MJCardGalleryComponent, { static: true }) Gallery!: MJCardGalleryComponent;
}

describe('MJCardGalleryComponent (L1A Thin Containment over MJCardGalleryController)', () => {
  it('mounts MJCardGalleryController, groups cards, applies layouts, and renders WCAG listbox/option roles', () => {
    const fixture = TestBed.createComponent(MJCardGalleryComponent);
    const comp = fixture.componentInstance;
    comp.Schema = SCHEMA;
    comp.Records = RECORDS;
    comp.GroupByField = 'Team';
    comp.Layout = 'masonry';
    fixture.detectChanges();

    expect(comp.Controller).toBeInstanceOf(MJCardGalleryController);
    const groups = fixture.nativeElement.querySelectorAll('.mj-card-group-title');
    expect(groups).toHaveLength(2);
    const listbox = fixture.nativeElement.querySelector('[role="listbox"]');
    expect(listbox).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll('[role="option"]')).toHaveLength(3);

    const ctrl = comp.Controller!;
    fixture.destroy();
    expect(ctrl.IsDestroyed).toBe(true);
  });

  it('supports keyboard roving tabindex, selection, open, card actions, and Before* cancellation', () => {
    const fixture = TestBed.createComponent(MJCardGalleryComponent);
    const comp = fixture.componentInstance;
    comp.Schema = SCHEMA;
    comp.Records = RECORDS;
    comp.SelectionMode = 'multiple';
    fixture.detectChanges();

    const cards = Array.from(fixture.nativeElement.querySelectorAll('[role="option"]')) as HTMLElement[];
    expect(cards).toHaveLength(3);
    expect(cards[0]!.getAttribute('tabindex')).toBe('0');
    expect(cards[1]!.getAttribute('tabindex')).toBe('-1');

    const afterOpen = vi.fn();
    comp.AfterCardOpen.subscribe(afterOpen);
    cards[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(afterOpen).toHaveBeenCalledTimes(1);

    const cancelSelect = comp.BeforeCardSelect.subscribe((args: BeforeCardSelectEventArgs) => {
      expect(args).toBeInstanceOf(MJCancellableEventArgs);
      args.Cancel = true;
    });
    expect(comp.SelectCard('c2', true)).toBe(false);
    expect(comp.SelectedKeys).not.toContain('c2');
    cancelSelect.unsubscribe();

    expect(comp.SelectCard('c1', false)).toBe(true);
    expect(comp.SelectCard('c2', true)).toBe(true);
    expect(comp.SelectedKeys).toEqual(['c1', 'c2']);

    const cancelOpen = comp.BeforeCardOpen.subscribe((args: BeforeCardOpenEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.OpenCard('c1')).toBe(false);
    cancelOpen.unsubscribe();

    const afterAction = vi.fn();
    comp.AfterCardAction.subscribe(afterAction);
    const cancelAction = comp.BeforeCardAction.subscribe((args: BeforeCardActionEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.TriggerCardAction('c1', 'edit')).toBe(false);
    expect(afterAction).not.toHaveBeenCalled();
    cancelAction.unsubscribe();
    expect(comp.TriggerCardAction('c1', 'edit')).toBe(true);
    expect(afterAction).toHaveBeenCalledTimes(1);
  });

  it('renders custom CardBodyTemplate slot content via EmbeddedViewRef', () => {
    const fixture = TestBed.createComponent(CustomCardHostComponent);
    fixture.detectChanges();
    const bodies = fixture.nativeElement.querySelectorAll('[data-testid="custom-card-body"]');
    expect(bodies).toHaveLength(3);
    expect(bodies[0].textContent).toContain('c1: Architect');
    fixture.destroy();
  });

  it('uses optional GetRowKey callback with original Records index across search filtering and grouping', () => {
    const fixture = TestBed.createComponent(MJCardGalleryComponent);
    const comp = fixture.componentInstance;
    const keylessRows: DisplayRecord[] = [
      { Name: 'First Row', Role: 'Ops', Team: 'B' },
      { Name: 'Second Row', Role: 'Eng', Team: 'A' },
      { Name: 'Third Row', Role: 'Design', Team: 'A' },
    ];
    comp.Schema = SCHEMA;
    comp.Records = keylessRows;
    comp.GroupByField = 'Team';
    comp.GetRowKey = (rec, index) => `custom-${index}-${String(rec['Name'])}`;
    fixture.detectChanges();

    expect(comp.FlatItems.map((i) => i.Key)).toEqual([
      'custom-1-Second Row',
      'custom-2-Third Row',
      'custom-0-First Row',
    ]);

    comp.SearchText = 'Third';
    fixture.detectChanges();
    expect(comp.FlatItems.map((i) => i.Key)).toEqual(['custom-2-Third Row']);
    expect(comp.SelectCard('custom-2-Third Row')).toBe(true);
    expect(comp.SelectedKeys).toEqual(['custom-2-Third Row']);
  });

  it('keeps default rowKeyField and card-N fallback when GetRowKey is omitted', () => {
    const fixture = TestBed.createComponent(MJCardGalleryComponent);
    const comp = fixture.componentInstance;
    comp.Schema = SCHEMA;
    comp.Records = [{ Name: 'No ID Row', Role: 'QA', Team: 'Core' }];
    fixture.detectChanges();

    expect(comp.FlatItems.map((i) => i.Key)).toEqual(['card-0']);
  });
});
