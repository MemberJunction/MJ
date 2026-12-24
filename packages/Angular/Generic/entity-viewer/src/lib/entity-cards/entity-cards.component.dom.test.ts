import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import { MJCardGalleryComponent } from '@memberjunction/ng-card-gallery';
import { renderComponentFixture, query, queryAll, capture } from '@memberjunction/ng-test-utils';
import { EntityCardsComponent } from './entity-cards.component';
import type { CardTemplate } from '../types';
import { BuildPkString } from '@memberjunction/viewing-core';

/**
 * DOM coverage for thinned <mj-entity-cards> delegating to pure L1A <mj-card-gallery>.
 * Verifies: card rendering from template titleFields & displayFields, selection highlighting,
 * click -> recordSelected, dblclick -> recordOpened, quick-action CopyLinkRequested,
 * and entity-named empty state.
 */

const ENTITY = {
  ID: 'E-ACCOUNTS',
  Name: 'Accounts',
  DisplayNamePlural: 'Accounts',
  PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }],
  FirstPrimaryKey: { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
  Fields: [
    { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
    { Name: 'Name', Type: 'nvarchar', IsNameField: true, DefaultInView: true, Sequence: 2 },
    { Name: 'Status', Type: 'nvarchar', DefaultInView: true, Sequence: 3 },
  ],
} as unknown as EntityInfo;

const TEMPLATE: CardTemplate = {
  titleFields: ['Name'],
  subtitleField: null,
  descriptionField: null,
  displayFields: [{ name: 'Status', type: 'text', label: 'Status' }],
  thumbnailFields: [],
  badgeField: null,
};

const RECORDS = [
  { ID: '1', Name: 'Acme', Status: 'Active' },
  { ID: '2', Name: 'Globex', Status: 'Inactive' },
];

const render = (inputs: Record<string, unknown> = {}) =>
  renderComponentFixture(EntityCardsComponent, {
    imports: [MJCardGalleryComponent],
    declarations: [EntityCardsComponent],
    inputs: { entity: ENTITY, records: RECORDS, cardTemplate: TEMPLATE, ...inputs },
  });

type Fx = ReturnType<typeof render>;
const cardEls = (f: Fx) => queryAll(f, '[data-testid="cg-card"]') as HTMLElement[];

describe('EntityCardsComponent (DOM — thin wrapper over <mj-card-gallery>)', () => {
  it('mounts <mj-card-gallery> and renders one card per provided record', () => {
    const f = render();
    expect(query(f, 'mj-card-gallery')).not.toBeNull();
    expect(cardEls(f).length).toBe(2);
  });

  it('renders each card title from the template titleFields', () => {
    const f = render();
    const titles = queryAll(f, '.mj-card-title').map((el) => el.textContent?.trim());
    expect(titles).toEqual(['Acme', 'Globex']);
  });

  it('renders the configured display field values', () => {
    const f = render();
    const textContent = f.nativeElement.textContent ?? '';
    expect(textContent).toContain('Active');
    expect(textContent).toContain('Inactive');
  });

  it('marks only the card matching selectedRecordId as selected', () => {
    const key2 = BuildPkString(RECORDS[1], ENTITY);
    const cards = cardEls(render({ selectedRecordId: key2 }));
    expect(cards[0].getAttribute('data-selected')).toBe('false');
    expect(cards[1].getAttribute('data-selected')).toBe('true');
  });

  it('emits recordSelected with the clicked record and CompositeKey when a card is clicked', () => {
    const f = render();
    const out = capture(f.componentInstance.recordSelected);
    cardEls(f)[0].click();
    expect(out.length).toBe(1);
    expect(out[0].record).toBe(RECORDS[0]);
    expect(out[0].entity).toBe(ENTITY);
  });

  it('emits recordOpened when a card is double-clicked', () => {
    const f = render();
    const opened = capture(f.componentInstance.recordOpened);
    cardEls(f)[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(opened.length).toBe(1);
    expect(opened[0].record).toBe(RECORDS[1]);
  });

  it('emits CopyLinkRequested when a copy-link action fires', () => {
    const f = render();
    const copied = capture(f.componentInstance.CopyLinkRequested);
    const key1 = BuildPkString(RECORDS[0], ENTITY);
    const actionArg: Parameters<EntityCardsComponent['OnGalleryCardAction']>[0] = {
      Source: null,
      CardKey: key1,
      Record: RECORDS[0],
      ActionName: 'copy-link',
      Cancel: false,
      CancelReason: undefined,
    };
    f.componentInstance.OnGalleryCardAction(actionArg);
    expect(copied).toEqual([{ Record: RECORDS[0], PkString: key1 }]);
  });

  it('renders the empty message naming the entity when there are no records', () => {
    const f = render({ records: [] });
    expect(cardEls(f).length).toBe(0);
    expect(f.nativeElement.textContent).toContain('No Accounts to display');
  });

  it('falls back to the generic empty message when no entity is set', () => {
    const f = render({ records: [], entity: null });
    expect(f.nativeElement.textContent).toContain('No records to display');
  });
});
