import { describe, it, expect } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { IMetadataProvider } from '@memberjunction/core';
import { SerializeAppLinkToken, SerializeMentionToken, SerializeRecordLinkToken } from '@memberjunction/global';
import { MjInlineLinkTextComponent } from './inline-link-text.component';
import type { AppChipClickedEventArgs, RecordChipClickedEventArgs } from '@memberjunction/entity-forms-core';

function fakeProvider(): IMetadataProvider {
    const accounts = { Name: 'Accounts', DisplayNameOrName: 'Accounts', Icon: 'fa-solid fa-building', PrimaryKeys: [{ Name: 'ID' }] };
    return {
        EntityByName: (name: string) => (name === 'Accounts' ? accounts : undefined),
        Applications: [{ ID: 'app-1', Name: 'Inbox', Path: 'inbox', Icon: 'fa-solid fa-inbox' }],
    } as unknown as IMetadataProvider;
}

function render(text: string, kinds?: string[]) {
    TestBed.configureTestingModule({ imports: [MjInlineLinkTextComponent] });
    const fixture = TestBed.createComponent(MjInlineLinkTextComponent);
    fixture.componentRef.setInput('Provider', fakeProvider());
    if (kinds) fixture.componentRef.setInput('Kinds', kinds);
    fixture.componentRef.setInput('Text', text);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
}

const REC = SerializeRecordLinkToken('Accounts', 'Acme', { ID: 'a1' });
const APP = SerializeAppLinkToken({ AppNameOrID: 'Inbox', Label: 'Open Inbox' })!;

describe('MjInlineLinkTextComponent (DOM)', () => {
    it('renders text runs and chips in order, preserving newlines', () => {
        const { root } = render(`Line one ${REC}\nLine two ${APP} done`);
        const chips = root.querySelectorAll('.mj-ilink-chip');
        expect(chips).toHaveLength(2);
        expect(root.querySelector('.mj-ilink-text')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Line one Acme Line two Open Inbox done');
        const runs = Array.from(root.querySelectorAll('.mj-ilink-text__run')).map(r => r.textContent);
        expect(runs).toEqual(['Line one ', '\nLine two ', ' done']);
    });

    it('renders literal text when there are no tokens', () => {
        const { root } = render('just text, an email a@b.com and [[not a token]]');
        expect(root.querySelectorAll('.mj-ilink-chip')).toHaveLength(0);
        expect(root.textContent).toContain('just text, an email a@b.com and [[not a token]]');
    });

    it('bubbles RecordChipClicked and AppChipClicked from its chips', () => {
        const { fixture, root } = render(`${REC} ${APP}`);
        const recs: RecordChipClickedEventArgs[] = [];
        const apps: AppChipClickedEventArgs[] = [];
        fixture.componentInstance.RecordChipClicked.subscribe(e => recs.push(e));
        fixture.componentInstance.AppChipClicked.subscribe(e => apps.push(e));
        const chips = root.querySelectorAll<HTMLElement>('.mj-ilink-chip');
        chips[0].click();
        chips[1].click();
        expect(recs[0].PrimaryKey.KeyValuePairs).toEqual([{ FieldName: 'ID', Value: 'a1' }]);
        expect(apps[0].AppNameOrID).toBe('Inbox');
    });

    it('respects the Kinds filter (others remain literal)', () => {
        const agent = SerializeMentionToken('agent', 'g1', 'Sage');
        const { root } = render(`${REC} ${agent}`, ['record']);
        expect(root.querySelectorAll('.mj-ilink-chip')).toHaveLength(1);
        expect(root.textContent).toContain(agent);
    });

    it('re-renders when Text changes', () => {
        const { fixture, root } = render('plain');
        fixture.componentRef.setInput('Text', `now ${REC}`);
        fixture.detectChanges();
        expect(root.querySelectorAll('.mj-ilink-chip')).toHaveLength(1);
    });
});
