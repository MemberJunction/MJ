import { describe, it, expect, vi, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import { SerializeAppLinkToken, SerializeRecordLinkToken } from '@memberjunction/global';
import { MjInlineLinkPickerComponent } from './inline-link-picker.component';

function fakeProvider(): IMetadataProvider {
    const readable = { GetUserPermisions: () => ({ CanRead: true }), IncludeInAPI: true, IsFieldReadableByUser: () => true };
    const accounts = {
        ...readable, Name: 'Accounts', DisplayNameOrName: 'Accounts', Icon: 'fa-building',
        PrimaryKeys: [{ Name: 'AccountID' }], NameField: { Name: 'Name' },
    };
    const hidden = { ...readable, IncludeInAPI: false, Name: 'Hidden', DisplayNameOrName: 'Hidden', Icon: null, PrimaryKeys: [{ Name: 'ID' }], NameField: null };
    const keyless = { ...readable, Name: 'Keyless', DisplayNameOrName: 'Keyless', Icon: null, PrimaryKeys: [], NameField: null };
    const secret = { GetUserPermisions: () => ({ CanRead: false }), IncludeInAPI: true, Name: 'Secrets', DisplayNameOrName: 'Secrets', Icon: null, PrimaryKeys: [{ Name: 'ID' }], NameField: null };
    return {
        CurrentUser: { ID: 'u1' },
        Entities: [accounts, secret, hidden, keyless],
        EntityByName: (name: string) => (name === 'Accounts' ? accounts : undefined),
        Applications: [
            { ID: 'app-1', Name: 'Inbox', Path: 'inbox', Icon: 'fa-solid fa-inbox', Description: 'Mail' },
            { ID: 'app-2', Name: 'CRM', Path: 'crm', Icon: null, Description: null },
        ],
    } as unknown as IMetadataProvider;
}

async function render() {
    TestBed.configureTestingModule({ imports: [MjInlineLinkPickerComponent] });
    const fixture = TestBed.createComponent(MjInlineLinkPickerComponent);
    fixture.componentRef.setInput('Provider', fakeProvider());
    fixture.componentRef.setInput('Anchor', { Top: 10, Left: 20 });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const input = root.querySelector('input.mj-ilink-picker__search') as HTMLInputElement;
    const key = (k: string) => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
        fixture.detectChanges();
    };
    const labels = () => Array.from(root.querySelectorAll('.mj-ilink-picker__label')).map(l => l.textContent);
    return { fixture, root, input, key, labels };
}

describe('MjInlineLinkPickerComponent (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('portals itself to <body> and asks to reposition (never dismisses) when the page scrolls / resizes', async () => {
        const { fixture, root } = await render();
        expect(root.parentElement).toBe(document.body);
        let moved = 0;
        let cancelled = 0;
        fixture.componentInstance.ViewportChanged.subscribe(() => moved++);
        fixture.componentInstance.Cancelled.subscribe(() => cancelled++);
        root.querySelector('.mj-ilink-picker__list')!.dispatchEvent(new Event('scroll'));
        expect(moved).toBe(0); // scrolling its own list is fine
        document.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('resize')); // e.g. a mobile soft keyboard opening
        expect(moved).toBe(2);
        expect(cancelled).toBe(0);
        fixture.destroy();
        expect(root.isConnected).toBe(false);
    });

    it('ignores IME-composition keydowns (Enter confirms a candidate, not a pick)', async () => {
        const { fixture, input } = await render();
        const picked: string[] = [];
        fixture.componentInstance.Picked.subscribe(t => picked.push(t));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
        expect(picked).toEqual([]);
    });

    it('Esc works even when focus is on the list (not the search box)', async () => {
        const { fixture, root } = await render();
        let cancelled = 0;
        fixture.componentInstance.Cancelled.subscribe(() => cancelled++);
        const list = root.querySelector('.mj-ilink-picker__list') as HTMLElement;
        list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        expect(cancelled).toBe(1);
    });

    it('lets the search box and list scrollbar keep native mousedown; other chrome keeps focus in search', async () => {
        const { root, input } = await render();
        const down = (el: Element) => {
            const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
            el.dispatchEvent(ev);
            return ev.defaultPrevented;
        };
        expect(down(input)).toBe(false);
        expect(down(root.querySelector('.mj-ilink-picker__list')!)).toBe(false);
        expect(down(root.querySelector('.mj-ilink-picker__tab')!)).toBe(true);
    });

    it('lists only readable entities first and positions at the anchor', async () => {
        const { root, labels } = await render();
        expect(labels()).toEqual(['Accounts']);
        const popover = root.querySelector('.mj-ilink-picker') as HTMLElement;
        expect(popover.style.top).toBe('10px');
        expect(popover.style.left).toBe('20px');
        expect(root.querySelector('.mj-ilink-picker__item--active')).not.toBeNull();
    });

    it('drills into an entity then searches records and emits the canonical record token', async () => {
        vi.useFakeTimers();
        const runView = vi.fn().mockResolvedValue({ Success: true, Results: [{ AccountID: 'a1', Name: 'Acme' }, { AccountID: 'a2', Name: 'Globex' }] });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView } as unknown as RunView);
        const { fixture, key, labels } = await render();
        const picked: string[] = [];
        fixture.componentInstance.Picked.subscribe(t => picked.push(t));

        key('Enter'); // drill into Accounts
        await vi.advanceTimersByTimeAsync(250);
        fixture.detectChanges();
        expect(runView).toHaveBeenCalledWith(expect.objectContaining({ EntityName: 'Accounts', ResultType: 'simple', Fields: ['AccountID', 'Name'] }), { ID: 'u1' });
        expect(labels()).toEqual(['Acme', 'Globex']);

        key('ArrowDown');
        key('Enter');
        expect(picked).toEqual([SerializeRecordLinkToken('Accounts', 'Globex', { AccountID: 'a2' })]);
    });

    it('Backspace on an empty record query steps back to the entity list', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }) } as unknown as RunView);
        const { fixture, root, key } = await render();
        key('Enter');
        expect(fixture.componentInstance.SelectedEntity?.EntityName).toBe('Accounts');
        key('Backspace');
        expect(fixture.componentInstance.SelectedEntity).toBeNull();
        expect(root.querySelector('.mj-ilink-picker__crumb')).toBeNull();
    });

    it('Tab switches to Apps; ↑ wraps; Enter emits the canonical app token', async () => {
        const { fixture, key, labels } = await render();
        const picked: string[] = [];
        fixture.componentInstance.Picked.subscribe(t => picked.push(t));
        key('Tab');
        expect(labels()).toEqual(['CRM', 'Inbox']);
        key('ArrowUp'); // wraps to the last row
        key('Enter');
        expect(picked).toEqual([SerializeAppLinkToken({ AppNameOrID: 'Inbox', Label: 'Inbox' })]);
    });

    it('filters as the user types and shows an empty state', async () => {
        const { fixture, input, labels, root } = await render();
        fixture.componentInstance.SetMode('apps');
        input.value = 'inb';
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        expect(labels()).toEqual(['Inbox']);
        input.value = 'zzz';
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        expect(root.querySelector('.mj-ilink-picker__empty')?.textContent).toContain('No matches');
    });

    it('Escape emits Cancelled', async () => {
        const { fixture, key } = await render();
        const cancelled = vi.fn();
        fixture.componentInstance.Cancelled.subscribe(cancelled);
        key('Escape');
        expect(cancelled).toHaveBeenCalledTimes(1);
    });
});
