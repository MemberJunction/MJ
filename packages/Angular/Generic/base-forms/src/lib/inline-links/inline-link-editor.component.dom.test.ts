import { describe, it, expect, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { IMetadataProvider } from '@memberjunction/core';
import { SerializeAppLinkToken, SerializeRecordLinkToken } from '@memberjunction/global';
import { MjInlineLinkEditorComponent } from './inline-link-editor.component';
import { MjRecordPreviewPopoverService } from '../preview-popover/record-preview-popover.service';
import { CHIP_TOKEN_ATTR, GetSourceSelection, IsCanonicalEditorContent, PlaceCaretAtSourceOffset, SerializeEditorNodes, SourceOffsetOfPoint } from '@memberjunction/inline-links-core';
import type { RecordChipClickedEventArgs } from '@memberjunction/entity-forms-core';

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

    it('renders zero persistent bottom toolbar/hint bar and shows the quiet corner @ trigger only on focus', () => {
        const { fixture, root, surface, cmp } = render('');
        expect(cmp.Placeholder).toBe('');
        expect(surface.getAttribute('data-placeholder')).toBeNull();
        expect(root.querySelector('.mj-ilink-editor__toolbar')).toBeNull();
        expect(root.querySelector('.mj-ilink-editor__hint')).toBeNull();
        expect(root.querySelector('.mj-ilink-editor__link-btn')).toBeNull();

        surface.dispatchEvent(new FocusEvent('focus'));
        fixture.detectChanges();
        const btn = root.querySelector('.mj-ilink-editor__link-btn') as HTMLButtonElement | null;
        expect(btn).not.toBeNull();
        expect(btn?.getAttribute('title')).toBe('Link a record or app (@)');
        expect(btn?.getAttribute('aria-label')).toBe('Link a record or app (@)');
        expect(btn?.textContent?.trim()).toBe('');
        expect(root.querySelector('.mj-ilink-editor__toolbar')).toBeNull();
        expect(root.querySelector('.mj-ilink-editor__hint')).toBeNull();

        surface.dispatchEvent(new FocusEvent('blur'));
        fixture.detectChanges();
        expect(root.querySelector('.mj-ilink-editor__link-btn')).toBeNull();
    });

    it('a picked token is inserted at the remembered caret with a trailing space', () => {
        const { surface, emitted, cmp, fixture } = render('see now');
        surface.dispatchEvent(new FocusEvent('focus'));
        fixture.detectChanges();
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

    it('a caret after the trailing placeholder <br> maps to the end of the text (not +1)', () => {
        const { surface, keydown, cmp } = render('line\n');
        expect(SourceOffsetOfPoint(surface, surface, surface.childNodes.length)).toBe(5);
        const range = document.createRange();
        range.setStart(surface, surface.childNodes.length);
        range.collapse(true);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
        keydown('@');
        expect(cmp.PickerOpen).toBe(true); // "@" on the empty last line is a word start
    });

    it('re-renders browser-injected blocks back to canonical text + chips on input', () => {
        const { surface, emitted } = render(`hi ${REC}`);
        const div = document.createElement('div');
        div.textContent = 'bye';
        surface.appendChild(div);
        surface.dispatchEvent(new Event('input'));
        expect(emitted).toEqual([`hi ${REC}\nbye`]);
        expect(IsCanonicalEditorContent(surface)).toBe(true);
        expect(SerializeEditorNodes(surface)).toBe(`hi ${REC}\nbye`);
    });

    it('toggling Disabled re-renders chips without × and ignores remove clicks', () => {
        const { fixture, surface, emitted } = render(`${REC} x`);
        const remove = surface.querySelector<HTMLElement>('.mj-ilink-chip__remove')!;
        fixture.componentRef.setInput('Disabled', true);
        fixture.detectChanges();
        expect(surface.querySelector('.mj-ilink-chip__remove')).toBeNull();
        surface.appendChild(remove); // a stale button still in the DOM must not delete anything
        remove.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(emitted).toEqual([]);
    });

    it('LinksEnabled=false makes chips inert (no Ctrl/Cmd+click activation)', () => {
        const { fixture, surface, cmp } = render(`${REC}`);
        fixture.componentRef.setInput('LinksEnabled', false);
        fixture.detectChanges();
        const opened: RecordChipClickedEventArgs[] = [];
        cmp.RecordChipClicked.subscribe(e => opened.push(e));
        surface.querySelector('.mj-ilink-chip')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        expect(opened).toEqual([]);
    });

    it('typing on the empty last line after Enter never adds a phantom newline', () => {
        const { surface, emitted, keydown } = render('hello');
        PlaceCaretAtSourceOffset(surface, 5);
        keydown('Enter');
        expect(emitted).toEqual(['hello\n']);
        (surface.firstChild as Text).data = 'hello\nw'; // browser inserts the typed char into the text node
        surface.dispatchEvent(new Event('input'));
        expect(emitted).toEqual(['hello\n', 'hello\nw']);
        expect(IsCanonicalEditorContent(surface)).toBe(true);
        expect(SerializeEditorNodes(surface)).toBe('hello\nw');
    });

    it('Backspace can delete a trailing newline (stale placeholder is dropped)', () => {
        const { surface, emitted } = render('hello\n');
        (surface.firstChild as Text).data = 'hello';
        surface.dispatchEvent(new Event('input'));
        expect(emitted).toEqual(['hello']);
        expect(surface.querySelector('br')).toBeNull();
    });

    it('text typed after the trailing placeholder serializes without a double newline', () => {
        const { surface, emitted } = render('hello\n');
        surface.appendChild(document.createTextNode('x'));
        surface.dispatchEvent(new Event('input'));
        expect(emitted).toEqual(['hello\nx']);
    });

    it('a dragged chip clone is re-rendered into a live chip (× / Ctrl+click work)', () => {
        const { surface, emitted } = render(`a ${REC}`);
        const clone = surface.querySelector('.mj-ilink-chip')!.cloneNode(true);
        surface.insertBefore(clone, surface.firstChild);
        surface.dispatchEvent(new Event('input'));
        expect(emitted).toEqual([`${REC}a ${REC}`]);
        surface.querySelectorAll<HTMLElement>('.mj-ilink-chip__remove')[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(emitted[1]).toBe(`a ${REC}`);
    });

    it('an outside click after @ restores the literal @ without stealing focus', () => {
        const { surface, emitted, keydown, cmp } = render('hi ');
        PlaceCaretAtSourceOffset(surface, 3);
        keydown('@');
        const outside = document.createElement('button');
        document.body.appendChild(outside);
        outside.focus();
        outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        expect(cmp.PickerOpen).toBe(false);
        expect(emitted).toEqual(['hi @']);
        expect(document.activeElement).toBe(outside);
        outside.remove();
    });

    it('the focus-only corner @ button toggles the picker open and closed', () => {
        const { fixture, surface, cmp } = render('x');
        surface.dispatchEvent(new FocusEvent('focus'));
        fixture.detectChanges();
        const btn = fixture.nativeElement.querySelector('.mj-ilink-editor__link-btn') as HTMLButtonElement;
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        btn.click();
        fixture.detectChanges();
        expect(cmp.PickerOpen).toBe(true);
        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        expect(cmp.PickerOpen).toBe(true); // the capture-phase outside listener ignores its own toggle
        btn.click();
        expect(cmp.PickerOpen).toBe(false);
    });

    it('never re-renders mid-IME-composition; syncs on compositionend', () => {
        const { surface, emitted, keydown } = render('hi');
        PlaceCaretAtSourceOffset(surface, 2);
        keydown('Enter');
        surface.dispatchEvent(new CompositionEvent('compositionstart'));
        (surface.firstChild as Text).data = 'hi\nか';
        const textNode = surface.firstChild;
        surface.dispatchEvent(new InputEvent('input', { isComposing: true }));
        expect(surface.firstChild).toBe(textNode); // DOM untouched while composing
        expect(emitted).toEqual(['hi\n']);
        surface.dispatchEvent(new CompositionEvent('compositionend'));
        expect(emitted).toEqual(['hi\n', 'hi\nか']);
    });

    it('emptying the last line restores the placeholder so the caret stays on that line', () => {
        const { surface, emitted } = render('hello\nworld');
        (surface.firstChild as Text).data = 'hello\n';
        surface.dispatchEvent(new Event('input'));
        expect(emitted).toEqual(['hello\n']);
        expect((surface.lastChild as Element).nodeName).toBe('BR');
        expect(IsCanonicalEditorContent(surface)).toBe(true);
    });

    it('ignores Safari\'s composition-confirming keydown (keyCode 229) and no-op canonicalization emits nothing', () => {
        const { surface, emitted, keydown } = render('hi');
        PlaceCaretAtSourceOffset(surface, 2);
        expect(keydown('Enter', { keyCode: 229 }).defaultPrevented).toBe(false);
        expect(emitted).toEqual([]);
        surface.appendChild(document.createElement('span')); // empty wrapper: non-canonical, same text
        surface.dispatchEvent(new Event('input'));
        expect(emitted).toEqual([]);
        expect(surface.querySelector('span:not(.mj-ilink-chip):not(.mj-ilink-chip__label)')).toBeNull();
    });

    it('AltGr+@ (Ctrl+Alt on Windows DE/FR layouts) opens the picker; Ctrl+@ alone does not', () => {
        const { surface, keydown, cmp } = render('hi ');
        PlaceCaretAtSourceOffset(surface, 3);
        keydown('@', { ctrlKey: true });
        expect(cmp.PickerOpen).toBe(false);
        keydown('@', { ctrlKey: true, altKey: true });
        expect(cmp.PickerOpen).toBe(true);
    });

    it('opening the picker does not emit EditorBlurred; a real blur does', () => {
        const { surface, keydown, cmp } = render('hi ');
        const blurs: number[] = [];
        cmp.EditorBlurred.subscribe(() => blurs.push(1));
        PlaceCaretAtSourceOffset(surface, 3);
        keydown('@');
        surface.dispatchEvent(new FocusEvent('blur'));
        expect(blurs).toHaveLength(0);
        cmp.OnPickerCancelled(false);
        surface.dispatchEvent(new FocusEvent('blur'));
        expect(blurs).toHaveLength(1);
    });

    it('clicking back into the text after @ restores the @ and keeps the clicked caret', async () => {
        const { surface, emitted, keydown, cmp } = render('ab cd');
        PlaceCaretAtSourceOffset(surface, 3);
        keydown('@');
        await new Promise(r => setTimeout(r, 0)); // picker takes focus (as in a real browser)
        surface.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        expect(cmp.PickerOpen).toBe(true); // not torn down mid-mousedown
        PlaceCaretAtSourceOffset(surface, 5); // where the browser put the caret
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        await new Promise(r => setTimeout(r, 0));
        expect(cmp.PickerOpen).toBe(false);
        expect(emitted).toEqual(['ab @cd']);
        expect(GetSourceSelection(surface)).toEqual({ Start: 6, End: 6 });
    });

    it('with the picker open, a click on a chip × only dismisses the picker (no stale-offset edit)', async () => {
        const { surface, emitted, keydown, cmp } = render(`x ${REC} y`);
        PlaceCaretAtSourceOffset(surface, 0);
        keydown('@');
        await new Promise(r => setTimeout(r, 0));
        const remove = surface.querySelector('.mj-ilink-chip__remove') as HTMLElement;
        remove.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        expect(cmp.PickerOpen).toBe(false);
        expect(emitted).toEqual([`@x ${REC} y`]); // the held-back @ restored at its own offset
        surface.dispatchEvent(new MouseEvent('click', { bubbles: true })); // the click that follows
        document.dispatchEvent(new MouseEvent('mouseup'));
        await new Promise(r => setTimeout(r, 0));
        expect(emitted).toEqual([`@x ${REC} y`]); // chip untouched
    });

    it('a right-click on a chip with the picker open never arms a stale click swallow', async () => {
        const { surface, emitted, keydown, cmp } = render(`x ${REC} y`);
        PlaceCaretAtSourceOffset(surface, 0);
        keydown('@');
        await new Promise(r => setTimeout(r, 0));
        const remove = surface.querySelector('.mj-ilink-chip__remove') as HTMLElement;
        remove.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 })); // context menu eats mouseup
        expect(cmp.PickerOpen).toBe(false);
        expect(emitted).toEqual([`@x ${REC} y`]);
        // The user's next real click on × must act on the chip, not be silently swallowed.
        (surface.querySelector('.mj-ilink-chip__remove') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(emitted).toEqual([`@x ${REC} y`, '@x  y']);
    });

    it('a right-click inside the text with the picker open dismisses it without waiting for mouseup', async () => {
        const { surface, emitted, keydown, cmp } = render('ab cd');
        PlaceCaretAtSourceOffset(surface, 3);
        keydown('@');
        await new Promise(r => setTimeout(r, 0));
        surface.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 }));
        await new Promise(r => setTimeout(r, 0));
        expect(cmp.PickerOpen).toBe(false);
        expect(emitted).toEqual(['ab @cd']);
    });

    it('removing a hovered record chip closes its preview immediately (no popover on a detached chip)', () => {
        const closed: Array<string | undefined> = [];
        TestBed.configureTestingModule({
            providers: [{
                provide: MjRecordPreviewPopoverService,
                useValue: {
                    RequestOpen: () => undefined,
                    RequestClose: () => undefined,
                    CloseImmediately: (id?: string) => closed.push(id),
                },
            }],
        });
        const { surface, emitted } = render(`x ${REC} y`);
        const chip = surface.querySelector('.mj-ilink-chip') as HTMLElement;
        chip.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        closed.length = 0;
        (chip.querySelector('.mj-ilink-chip__remove') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(emitted).toEqual(['x  y']);
        expect(closed.length).toBeGreaterThan(0);
    });

    it('× on a chip that follows a browser-inserted block removes exactly that chip', () => {
        const { surface, emitted } = render(`hello\n${REC}`);
        // Simulate native editing that wrapped the first line in a block (non-canonical DOM).
        const chip = surface.querySelector('.mj-ilink-chip') as HTMLElement;
        const block = document.createElement('div');
        block.textContent = 'hello';
        surface.replaceChildren(block, chip);
        (chip.querySelector('.mj-ilink-chip__remove') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(emitted).toEqual(['hello\n']);
    });

    it('an outside click while the picker holds focus reports EditorBlurred', () => {
        const { surface, keydown, cmp } = render('hi ');
        const blurs: number[] = [];
        cmp.EditorBlurred.subscribe(() => blurs.push(1));
        PlaceCaretAtSourceOffset(surface, 3);
        keydown('@');
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        expect(cmp.PickerOpen).toBe(false);
        expect(blurs).toHaveLength(1);
    });

    it('a pending inside-click dismissal is dropped when the editor is destroyed', async () => {
        const { fixture, surface, keydown, emitted } = render('ab ');
        PlaceCaretAtSourceOffset(surface, 3);
        keydown('@');
        surface.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        fixture.destroy();
        document.dispatchEvent(new MouseEvent('mouseup'));
        await new Promise(r => setTimeout(r, 0));
        expect(emitted).toEqual([]);
    });

    it('a token typed as text hydrates into a chip; backticks around a chip turn it back into text', () => {
        const { surface, emitted } = render('see ');
        (surface.firstChild as Text).data = `see ${REC}`;
        surface.dispatchEvent(new Event('input'));
        expect(emitted).toEqual([`see ${REC}`]);
        expect(surface.querySelectorAll('.mj-ilink-chip')).toHaveLength(1);
        surface.insertBefore(document.createTextNode('`'), surface.querySelector('.mj-ilink-chip'));
        surface.appendChild(document.createTextNode('`'));
        surface.dispatchEvent(new Event('input'));
        expect(surface.querySelectorAll('.mj-ilink-chip')).toHaveLength(0);
    });

    it('an external Value change closes the picker and forgets the stale caret', () => {
        const { fixture, surface, keydown, cmp, emitted } = render('hello world');
        PlaceCaretAtSourceOffset(surface, 6);
        keydown('@');
        expect(cmp.PickerOpen).toBe(true);
        fixture.componentRef.setInput('Value', 'new');
        fixture.detectChanges();
        expect(cmp.PickerOpen).toBe(false);
        cmp.OpenPicker('records');
        cmp.OnPicked(REC);
        expect(emitted[emitted.length - 1]).toBe(`new ${REC} `); // appended, not inserted at stale offset 6
    });

    it('AppLinksEnabled=false makes app chips inert while record chips stay live', () => {
        const { fixture, surface, cmp } = render(`${APP} ${REC}`);
        fixture.componentRef.setInput('AppLinksEnabled', false);
        fixture.detectChanges();
        const apps: unknown[] = [];
        const recs: unknown[] = [];
        cmp.AppChipClicked.subscribe(e => apps.push(e));
        cmp.RecordChipClicked.subscribe(e => recs.push(e));
        const [appChip, recChip] = Array.from(surface.querySelectorAll<HTMLElement>('.mj-ilink-chip'));
        expect(appChip.classList.contains('mj-ilink-chip--navigable')).toBe(false);
        appChip.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        recChip.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        expect(apps).toHaveLength(0);
        expect(recs).toHaveLength(1);
    });

    it('Disabled hides the corner @ trigger even on focus and makes the surface read-only (no remove buttons)', () => {
        TestBed.configureTestingModule({ imports: [MjInlineLinkEditorComponent] });
        const fixture = TestBed.createComponent(MjInlineLinkEditorComponent);
        fixture.componentRef.setInput('Provider', fakeProvider());
        fixture.componentRef.setInput('Disabled', true);
        fixture.componentRef.setInput('Value', REC);
        fixture.detectChanges();
        const root = fixture.nativeElement as HTMLElement;
        const surface = root.querySelector('.mj-ilink-editor__surface') as HTMLDivElement;
        surface.dispatchEvent(new FocusEvent('focus'));
        fixture.detectChanges();
        expect(surface.getAttribute('contenteditable')).toBe('false');
        expect(root.querySelector('.mj-ilink-editor__toolbar')).toBeNull();
        expect(root.querySelector('.mj-ilink-editor__link-btn')).toBeNull();
        expect(root.querySelector('.mj-ilink-chip__remove')).toBeNull();
    });
});
