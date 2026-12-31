import { describe, it, expect, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { IMetadataProvider } from '@memberjunction/core';
import { ParseInAppLinkTokens, SerializeAppLinkToken, SerializeMentionToken, SerializeRecordLinkToken, type InAppLinkToken } from '@memberjunction/global';
import { MjInlineLinkChipComponent } from './inline-link-chip.component';
import { MjRecordPreviewPopoverService } from '../preview-popover/record-preview-popover.service';
import type { AppChipClickedEventArgs, RecordChipClickedEventArgs } from '@memberjunction/entity-forms-core';

/** Minimal metadata fake: one entity whose PK is NOT named `ID`, one application. */
function fakeProvider(): IMetadataProvider {
    const accounts = { Name: 'Accounts', DisplayNameOrName: 'Accounts', Icon: 'fa-solid fa-building', PrimaryKeys: [{ Name: 'AccountID' }] };
    return {
        EntityByName: (name: string) => (name === 'Accounts' ? accounts : undefined),
        Applications: [{ ID: 'app-1', Name: 'Inbox', Path: 'inbox', Icon: 'fa-solid fa-inbox' }],
    } as unknown as IMetadataProvider;
}

function tokenOf(text: string): InAppLinkToken {
    return ParseInAppLinkTokens(text).Tokens[0];
}

function render(token: InAppLinkToken, extra?: { Removable?: boolean; preview?: Partial<MjRecordPreviewPopoverService> }) {
    TestBed.configureTestingModule({
        imports: [MjInlineLinkChipComponent],
        providers: extra?.preview ? [{ provide: MjRecordPreviewPopoverService, useValue: extra.preview }] : [],
    });
    const fixture = TestBed.createComponent(MjInlineLinkChipComponent);
    fixture.componentRef.setInput('Provider', fakeProvider());
    fixture.componentRef.setInput('Token', token);
    if (extra?.Removable) fixture.componentRef.setInput('Removable', true);
    fixture.detectChanges();
    const chip = (fixture.nativeElement as HTMLElement).querySelector('.mj-ilink-chip') as HTMLElement;
    return { fixture, chip };
}

describe('MjInlineLinkChipComponent (DOM)', () => {
    it('renders a record chip with the entity icon, label and link role', () => {
        const { chip } = render(tokenOf(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' })));
        expect(chip.classList.contains('mj-ilink-chip--record')).toBe(true);
        expect(chip.classList.contains('mj-ilink-chip--navigable')).toBe(true);
        expect(chip.getAttribute('role')).toBe('link');
        expect(chip.getAttribute('tabindex')).toBe('0');
        expect(chip.querySelector('.mj-ilink-chip__label')?.textContent).toBe('Acme');
        expect(chip.querySelector('i')?.className).toContain('fa-building');
        expect(chip.getAttribute('title')).toBe('Open Acme (Accounts)');
    });

    it('emits RecordChipClicked with the entity\'s real PK field (wiki [[Entity|id]] → AccountID)', () => {
        const { fixture, chip } = render(tokenOf('[[Accounts|a9|Globex]]'));
        const events: RecordChipClickedEventArgs[] = [];
        fixture.componentInstance.RecordChipClicked.subscribe(e => events.push(e));
        chip.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(events).toHaveLength(1);
        expect(events[0].EntityName).toBe('Accounts');
        expect(events[0].PrimaryKey.KeyValuePairs).toEqual([{ FieldName: 'AccountID', Value: 'a9' }]);
        expect(events[0].OpenInNewTab).toBe(false);
    });

    it('Ctrl/Cmd-click and Enter activate; modifier requests a new tab', () => {
        const { fixture, chip } = render(tokenOf(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' })));
        const events: RecordChipClickedEventArgs[] = [];
        fixture.componentInstance.RecordChipClicked.subscribe(e => events.push(e));
        chip.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
        chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(events.map(e => e.OpenInNewTab)).toEqual([true, false]);
    });

    it('Interactive=false renders the chip inert (no role / tabindex, never emits)', () => {
        const { fixture, chip } = render(tokenOf(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' })));
        fixture.componentRef.setInput('Interactive', false);
        fixture.detectChanges();
        const events: RecordChipClickedEventArgs[] = [];
        fixture.componentInstance.RecordChipClicked.subscribe(e => events.push(e));
        chip.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(events).toEqual([]);
        expect(chip.getAttribute('role')).toBeNull();
        expect(chip.getAttribute('tabindex')).toBeNull();
        expect(chip.classList.contains('mj-ilink-chip--navigable')).toBe(false);
    });

    it('emits AppChipClicked for app chips with nav item and params', () => {
        const app = SerializeAppLinkToken({ AppNameOrID: 'Inbox', NavItemName: 'Calendar', QueryParams: { view: 'week' }, Label: 'Open Calendar' })!;
        const { fixture, chip } = render(tokenOf(app));
        const events: AppChipClickedEventArgs[] = [];
        fixture.componentInstance.AppChipClicked.subscribe(e => events.push(e));
        chip.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        expect(chip.classList.contains('mj-ilink-chip--app')).toBe(true);
        expect(chip.querySelector('i')?.className).toContain('fa-inbox');
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ AppNameOrID: 'Inbox', NavItemName: 'Calendar', QueryParams: { view: 'week' } });
    });

    it('renders unknown-entity record chips as unavailable and never emits', () => {
        const { fixture, chip } = render(tokenOf(SerializeRecordLinkToken('Nope', 'Ghost', { ID: '1' })));
        const spy = vi.fn();
        fixture.componentInstance.RecordChipClicked.subscribe(spy);
        chip.click();
        expect(chip.classList.contains('mj-ilink-chip--unavailable')).toBe(true);
        expect(chip.getAttribute('role')).toBeNull();
        expect(spy).not.toHaveBeenCalled();
    });

    it('renders mention chips (agent) non-navigably with the @ prefix', () => {
        const { chip } = render(tokenOf(SerializeMentionToken('agent', 'g1', 'Sage')));
        expect(chip.classList.contains('mj-ilink-chip--agent')).toBe(true);
        expect(chip.textContent?.trim()).toBe('@Sage');
        expect(chip.getAttribute('role')).toBeNull();
    });

    it('Enter / Space on the focused × never activates the chip', () => {
        const { fixture, chip } = render(tokenOf(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' })), { Removable: true });
        const events: RecordChipClickedEventArgs[] = [];
        fixture.componentInstance.RecordChipClicked.subscribe(e => events.push(e));
        const remove = chip.querySelector('.mj-ilink-chip__remove') as HTMLButtonElement;
        const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        remove.dispatchEvent(ev);
        expect(events).toEqual([]);
        expect(ev.defaultPrevented).toBe(false); // the button's native Enter → click still fires
    });

    it('text-binds hostile labels (no HTML injection)', () => {
        const { chip } = render(tokenOf(SerializeRecordLinkToken('Accounts', '<img src=x onerror=alert(1)>', { AccountID: 'a1' })));
        expect(chip.querySelector('img')).toBeNull();
        expect(chip.querySelector('.mj-ilink-chip__label')?.textContent).toBe('<img src=x onerror=alert(1)>');
    });

    it('× emits RemoveRequested without activating the chip', () => {
        const token = tokenOf(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' }));
        const { fixture, chip } = render(token, { Removable: true });
        const removed: InAppLinkToken[] = [];
        const opened = vi.fn();
        fixture.componentInstance.RemoveRequested.subscribe(t => removed.push(t));
        fixture.componentInstance.RecordChipClicked.subscribe(opened);
        (chip.querySelector('.mj-ilink-chip__remove') as HTMLButtonElement).click();
        expect(removed).toEqual([token]);
        expect(opened).not.toHaveBeenCalled();
    });

    it('requests the shared record hover preview on mouseenter and closes it on mouseleave', () => {
        const preview = { RequestOpen: vi.fn(), RequestClose: vi.fn() };
        const { chip } = render(tokenOf(SerializeRecordLinkToken('Accounts', 'Acme', { AccountID: 'a1' })), { preview });
        chip.dispatchEvent(new MouseEvent('mouseenter'));
        expect(preview.RequestOpen).toHaveBeenCalledTimes(1);
        const request = preview.RequestOpen.mock.calls[0][0];
        expect(request.EntityName).toBe('Accounts');
        expect(request.PrimaryKey.KeyValuePairs).toEqual([{ FieldName: 'AccountID', Value: 'a1' }]);
        expect(request.AnchorElement).toBe(chip);
        chip.dispatchEvent(new MouseEvent('mouseleave'));
        expect(preview.RequestClose).toHaveBeenCalled();
    });
});
