import { describe, it, expect, vi } from 'vitest';
import { Component, TemplateRef, ViewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, type DisplayRecord, type IDatasetSchema } from '@memberjunction/display-core';
import { MJCardGalleryComponent } from './card-gallery.component';
import type { CardGalleryTemplateContext } from './card-gallery.types';
import { BeforeCardOpenEventArgs, BeforeCardSelectEventArgs } from './card-gallery.events';

const SCHEMA: IDatasetSchema = {
  Name: 'Accounts',
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status' },
    { Name: 'Region', DisplayName: 'Region', DataType: 'string', SemanticRole: 'category' },
    { Name: 'Revenue', DisplayName: 'Revenue', DataType: 'number', SemanticRole: 'currency' },
  ],
};

const RECORDS: DisplayRecord[] = [
  { ID: 'a1', Name: 'Acme Corp', Status: 'Active', Region: 'East', Revenue: 12000 },
  { ID: 'a2', Name: 'Globex', Status: 'Pending', Region: 'West', Revenue: 8000 },
  { ID: 'a3', Name: 'Initech', Status: 'Active', Region: 'East', Revenue: 4500 },
];

@Component({
  standalone: true,
  imports: [MJCardGalleryComponent],
  template: `
    <ng-template #bodyTpl let-rec let-item="Item">
      <div class="custom-card-body" data-testid="custom-card-body">Custom: {{ rec['Name'] }} ({{ item.Initials }})</div>
    </ng-template>
    <mj-card-gallery [Schema]="Schema" [Records]="Records" [CardBodyTemplate]="bodyTpl" />
  `,
})
class CustomSlotHostComponent {
  @ViewChild('bodyTpl', { static: true }) BodyTpl!: TemplateRef<CardGalleryTemplateContext>;
  public Schema = SCHEMA;
  public Records = RECORDS;
}

describe('MJCardGalleryComponent (L1A)', () => {
  it('groups cards, applies layouts, and renders WCAG listbox/option roles', () => {
    const fixture = TestBed.createComponent(MJCardGalleryComponent);
    const comp = fixture.componentInstance;
    comp.Schema = SCHEMA;
    comp.Records = RECORDS;
    comp.GroupByField = 'Region';
    comp.Layout = 'masonry';
    comp.SelectionMode = 'multiple';
    fixture.detectChanges();

    const headings = fixture.nativeElement.querySelectorAll('[data-testid="cg-group-heading"]');
    expect(headings).toHaveLength(2);
    const listboxes = fixture.nativeElement.querySelectorAll('[role="listbox"][aria-multiselectable="true"]');
    expect(listboxes).toHaveLength(2);
    const cards = fixture.nativeElement.querySelectorAll('[role="option"]');
    expect(cards).toHaveLength(3);
  });

  it('supports keyboard roving tabindex, Space selection, Enter open, and Before* cancellation', () => {
    const fixture = TestBed.createComponent(MJCardGalleryComponent);
    const comp = fixture.componentInstance;
    comp.Schema = SCHEMA;
    comp.Records = RECORDS;
    comp.SelectionMode = 'multiple';
    fixture.detectChanges();

    const cards = Array.from(fixture.nativeElement.querySelectorAll('[data-testid="cg-card"]')) as HTMLElement[];
    expect(cards[0]!.getAttribute('tabindex')).toBe('0');
    expect(cards[1]!.getAttribute('tabindex')).toBe('-1');

    cards[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(cards[1]!.getAttribute('tabindex')).toBe('0');

    cards[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    fixture.detectChanges();
    expect(comp.SelectedKeys).toEqual(['a2']);
    expect(cards[1]!.getAttribute('aria-selected')).toBe('true');

    const cancelSelect = comp.BeforeCardSelect.subscribe((args: BeforeCardSelectEventArgs) => {
      expect(args).toBeInstanceOf(MJCancellableEventArgs);
      args.Cancel = true;
    });
    expect(comp.SelectCard('a1', true)).toBe(false);
    expect(comp.SelectedKeys).toEqual(['a2']);
    cancelSelect.unsubscribe();

    const openSpy = vi.fn();
    comp.AfterCardOpen.subscribe(openSpy);
    cards[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(openSpy).toHaveBeenCalledTimes(1);

    comp.BeforeCardOpen.subscribe((args: BeforeCardOpenEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.OpenCard('a1')).toBe(false);
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it('renders custom CardBodyTemplate slot content', () => {
    const fixture = TestBed.createComponent(CustomSlotHostComponent);
    fixture.detectChanges();
    const bodies = fixture.nativeElement.querySelectorAll('[data-testid="custom-card-body"]');
    expect(bodies).toHaveLength(3);
    expect(bodies[0].textContent).toContain('Custom: Acme Corp (AC)');
  });

  it('uses optional GetRowKey callback with original Records index across search filtering and grouping', () => {
    const fixture = TestBed.createComponent(MJCardGalleryComponent);
    const comp = fixture.componentInstance;
    comp.Schema = {
      Name: 'Keyless',
      TitleField: 'Name',
      Fields: [
        { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
        { Name: 'Region', DisplayName: 'Region', DataType: 'string', SemanticRole: 'category' },
      ],
    };
    comp.Records = [
      { Name: 'Alpha', Region: 'West' },
      { Name: 'Beta', Region: 'East' },
      { Name: 'Gamma', Region: 'East' },
    ];
    comp.GroupByField = 'Region';
    comp.GetRowKey = (_rec, index) => `row-${index}`;
    fixture.detectChanges();

    // East sorts before West, but keys must reflect original Records indices
    expect(comp.FlatItems.map((i) => [i.Title, i.Key])).toEqual([
      ['Beta', 'row-1'],
      ['Gamma', 'row-2'],
      ['Alpha', 'row-0'],
    ]);

    // Filtering out Alpha keeps Gamma mapped to row-2
    comp.SearchText = 'Gamma';
    fixture.detectChanges();
    expect(comp.FlatItems.map((i) => [i.Title, i.Key])).toEqual([['Gamma', 'row-2']]);
  });

  it('keeps default rowKeyField and card-N fallback when GetRowKey is omitted', () => {
    const fixture = TestBed.createComponent(MJCardGalleryComponent);
    const comp = fixture.componentInstance;
    comp.Records = [{ Name: 'No Key 0' }, { Name: 'No Key 1' }];
    fixture.detectChanges();
    expect(comp.FlatItems.map((i) => i.Key)).toEqual(['card-0', 'card-1']);
  });
});
