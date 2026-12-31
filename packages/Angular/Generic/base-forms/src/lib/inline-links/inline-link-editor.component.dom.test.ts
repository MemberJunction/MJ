import { describe, it, expect, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { IMetadataProvider } from '@memberjunction/core';
import { SerializeAppLinkToken, SerializeRecordLinkToken } from '@memberjunction/global';
import { MjInlineLinkEditorComponent } from './inline-link-editor.component';
import { CHIP_TOKEN_ATTR, GetSourceSelection, PlaceCaretAtSourceOffset, SerializeEditorNodes } from './inline-link-editor-dom';
import type { RecordChipClickedEventArgs } from './inline-link-model';

function fakeProvider(): IMetadataProvider {
    const accounts = { Name: 'Accounts', DisplayNameOrName: 'Accounts', Icon: 'fa-solid fa-building', PrimaryKeys: [{ Name: 'ID' }] };
    return {
        EntityByName: (name: string) => (name === 'Accounts' ? accounts : undefined),
        Entities: [],
        Applications: [{ ID: 'app-1', Name: 'Inbox', Path: 'inbox', Icon: 'fa-solid fa-inbox' }],
    } as unknown as IMetadataProvider;
}

const REC = SerializeRecordLinkToken('Accounts', 'Acme', { ID: 'a1' });
const APP = SerializeAppLinkToken({ AppNameOrID: 'Inbox', Label: 'Open Inbox' })!;

function render(value: string) {
    TestBed.configureTestingModule({ imports: [MjInlineLinkEditorComponent] });
    const fixture = TestBed.createComponent(MjInlineLinkEditorComponent);
    fixture.componentRef.setInput('Provider', fakeProvider());
    fixture.componentRef.setInput('Value', value);
    fixture.componentRef.setInput('TestId', 'form-field-Notes');
    fixture.componentRef.setInput('AriaLabel', 'Notes');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const surface = root.querySelector('.mj-ilink-editor__surface') as HTMLDivElement;
    document.body.appendChild(root); // selection APIs need the surface in the document
    const emitted: string[] = [];
    fixture.componentInstance.ValueChange.subscribe(v => emitted.push(v));
    const keydown = (key: string, init: KeyboardEventInit = {}) => {
        const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
        surface.dispatchEvent(ev);
        fixture.detectChanges();
        return ev;
    };
    return { fixture, root, surface, emitted, keydown, cmp: fixture.componentInstance };
}

describe('MjInlineLinkEditorComponent (DOM)', () => {
    it('hydrates stored text into text nodes + atomic chips carrying exact raw tokens', () => {
        const value = `Hi ${REC} and ${APP}\nbye`;
        const { surface } = render(value);
        const chips = surface.querySelectorAll<HTMLElement>(`[${CHIP_TOKEN_ATTR}]`);
        expect(chips).toHaveLength(2);
        expect(chips[0].getAttribute('contenteditable')).toBe('false');
        expect(chips[0].getAttribute(CHIP_TOKEN_ATTR)).toBe(REC);
        expect(chips[0].querySelector('.mj-ilink-chip__label')?.textContent).toBe('Acme');
        expect(surface.getAttribute('role')).toBe('textbox');
        expect(surface.getAttribute('aria-multiline')).toBe('true');
        expect(surface.getAttribute('data-testid')).toBe('form-field-Notes');
        expect(SerializeEditorNodes(surface)).toBe(value); // byte-for-byte round trip
    });

    it('serializes typed text around chips and emits the exact stored value', () => {
        const { surface, emitted } = render(`A ${REC}`);
        (surface.firstChild as Text).data = 'AB ';
        surface.appendChild(document.createTextNode(' tail'));
        surface.dispatchEvent(new Event('input'));
        expect(emitted).toEqual([`AB ${REC} tail`]);
    });

    it('Backspace right after a chip removes the whole token atomically', () => {
        const { surface, emitted, keydown } = render(`x ${REC} y`);
        PlaceCaretAtSourceOffset(surface, 2 + REC.length);
        const ev = keydown('Backspace');
        expect(ev.defaultPrevented).toBe(true);
        expect(emitted).toEqual(['x  y']);
        expect(GetSourceSelection(surface)).toEqual({ Start: 2, End: 2 });
    });

    it('Delete right before a chip removes the whole token; plain chars fall through to the browser', () => {
        const { surface, emitted, keydown } = render(`x ${REC} y`);
        PlaceCaretAtSourceOffset(surface, 2);
        expect(keydown('Delete').defaultPrevented).toBe(true);
        expect(emitted).toEqual(['x  y']);
        PlaceCaretAtSourceOffset(surface, 1);
        expect(keydown('Backspace').defaultPrevented).toBe(false);
    });

    it('the chip × removes exactly that chip (even with duplicate tokens)', () => {
        const { surface, emitted } = render(`${REC} mid ${REC}`);
        const removes = surface.querySelectorAll<HTMLElement>('.mj-ilink-chip__remove');
        removes[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(emitted).toEqual([`${REC} mid `]);
    });

    it('Ctrl/Cmd+click opens a chip; plain click does not', () => {
        const { surface, cmp } = render(`${REC}`);
        const opened: RecordChipClickedEventArgs[] = [];
        cmp.RecordChipClicked.subscribe(e => opened.push(e));
        const chip = surface.querySelector('.mj-ilink-chip') as HTMLElement;
        chip.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        chip.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        chip.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true, shiftKey: true }));
        expect(opened.map(e => e.OpenInNewTab)).toEqual([false, true]);
        expect(opened[0].PrimaryKey.KeyValuePairs).toEqual([{ FieldName: 'ID', Value: 'a1' }]);
    });

    it('Enter inserts a newline into the stored text', () => {
        const { surface, emitted, keydown } = render('ab');
        PlaceCaretAtSourceOffset(surface, 1);
        keydown('Enter');
        expect(emitted).toEqual(['a\nb']);
    });

    it('paste hydrates pasted tokens into chips and replaces the selection', () => {
        const { surface, emitted, cmp } = render('hello world');
        PlaceCaretAtSourceOffset(surface, 6);
        const preventDefault = vi.fn();
        cmp.OnPaste({ clipboardData: { getData: () => `${APP}\r\n` }, preventDefault } as unknown as ClipboardEvent);
        expect(preventDefault).toHaveBeenCalled();
        expect(emitted).toEqual([`hello ${APP}\nworld`]);
        expect(surface.querySelectorAll('.mj-ilink-chip')).toHaveLength(1);
    });

    it('copy / cut place the raw tokens on the clipboard (chips survive pasting anywhere)', () => {
        const value = `a ${REC} b`;
        const { surface, emitted, cmp } = render(value);
        const range = document.createRange();
        range.setStart(surface, 0);
        range.setEnd(surface, surface.childNodes.length);
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
        const data: Record<string, string> = {};
        const clip = { clipboardData: { setData: (t: string, v: string) => { data[t] = v; } }, preventDefault: vi.fn() } as unknown as ClipboardEvent;
        cmp.OnCopy(clip, false);
        expect(data['text/plain']).toBe(value);
        cmp.OnCopy(clip, true);
        expect(emitted).toEqual(['']);
    });

    it('@ at a word start opens the picker; Esc keeps a literal @', () => {
        const { surface, emitted, keydown, cmp } = render('hi ');
        PlaceCaretAtSourceOffset(surface, 3);
        expect(keydown('@').defaultPrevented).toBe(true);
        expect(cmp.PickerOpen).toBe(true);
        cmp.OnPickerCancelled();
        expect(cmp.PickerOpen).toBe(false);
        expect(emitted).toEqual(['hi @']);
    });

    it('@ inside a word (e.g. an email) does not open the picker', () => {
        const { surface, keydown, cmp } = render('bob');
        PlaceCaretAtSourceOffset(surface, 3);
        expect(keydown('@').defaultPrevented).toBe(false);
        expect(cmp.PickerOpen).toBe(false);
    });

    it('a picked token is inserted at the remembered caret with a trailing space', () => {
        const { surface, emitted, cmp, fixture } = render('see now');
        PlaceCaretAtSourceOffset(surface, 4);
        cmp.RememberCaret();
        (fixture.nativeElement.querySelector('.mj-ilink-editor__link-btn') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(cmp.PickerOpen).toBe(true);
        cmp.OnPicked(REC);
        expect(emitted).toEqual([`see ${REC} now`]);
        expect(GetSourceSelection(surface)).toEqual({ Start: 4 + REC.length + 1, End: 4 + REC.length + 1 });
    });

    it('external Value changes re-render; own emissions do not', () => {
        const { surface, fixture } = render('one');
        fixture.componentRef.setInput('Value', `two ${REC}`);
        fixture.detectChanges();
        expect(surface.querySelectorAll('.mj-ilink-chip')).toHaveLength(1);
    });

    it('trailing newline keeps a placeholder <br> that serializes to nothing', () => {
        const { surface } = render('line\n');
        expect(surface.lastChild?.nodeName).toBe('BR');
        expect(SerializeEditorNodes(surface)).toBe('line\n');
    });

    it('Disabled hides the toolbar and makes the surface read-only (no remove buttons)', () => {
        TestBed.configureTestingModule({ imports: [MjInlineLinkEditorComponent] });
        const fixture = TestBed.createComponent(MjInlineLinkEditorComponent);
        fixture.componentRef.setInput('Provider', fakeProvider());
        fixture.componentRef.setInput('Disabled', true);
        fixture.componentRef.setInput('Value', REC);
        fixture.detectChanges();
        const root = fixture.nativeElement as HTMLElement;
        expect(root.querySelector('.mj-ilink-editor__surface')?.getAttribute('contenteditable')).toBe('false');
        expect(root.querySelector('.mj-ilink-editor__link-btn')).toBeNull();
        expect(root.querySelector('.mj-ilink-chip__remove')).toBeNull();
    });
});
