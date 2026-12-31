// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { ParseInAppLinkTokens, SerializeRecordLinkToken, type InAppLinkToken } from '@memberjunction/global';
import {
    CHIP_TOKEN_ATTR,
    IsCanonicalEditorContent,
    IsOpenInNewTabGesture,
    PLACEHOLDER_BREAK_ATTR,
    PlaceCaretAtSourceOffset,
    RenderEditorContent,
    SerializeEditorNodes,
    SourceOffsetOfPoint,
    type EditorChipView,
} from './index.js';

const REC = SerializeRecordLinkToken('Accounts', 'Acme', { ID: 'a1' });
const view = (t: InAppLinkToken): EditorChipView => ({ KindClass: `mj-ilink-chip--${t.Kind}`, IconClass: 'fa-solid fa-file', Label: t.DisplayLabel, Title: t.DisplayLabel, Navigable: true });

function surface(value: string, linksEnabled = true): HTMLDivElement {
    const root = document.createElement('div');
    document.body.appendChild(root);
    RenderEditorContent(root, value, view, true, () => linksEnabled);
    return root;
}

describe('inline-link editor DOM controller (L1)', () => {
    it('round-trips text + chips byte-for-byte with no innerHTML', () => {
        const value = `Hi ${REC}\nbye <b>x</b>`;
        const root = surface(value);
        expect(root.querySelectorAll(`[${CHIP_TOKEN_ATTR}]`)).toHaveLength(1);
        expect(root.querySelector('b')).toBeNull(); // markup stays text
        expect(SerializeEditorNodes(root)).toBe(value);
        expect(IsCanonicalEditorContent(root)).toBe(true);
    });

    it('tags the trailing placeholder <br>; it never serializes, and a stale one is non-canonical', () => {
        const root = surface('line\n');
        expect((root.lastChild as Element).hasAttribute(PLACEHOLDER_BREAK_ATTR)).toBe(true);
        expect(SerializeEditorNodes(root)).toBe('line\n');
        (root.firstChild as Text).data = 'line\nx';
        expect(SerializeEditorNodes(root)).toBe('line\nx');
        expect(IsCanonicalEditorContent(root)).toBe(false);
    });

    it('text ending in \\n without its placeholder is non-canonical (empty last line would collapse)', () => {
        const root = surface('hello\nworld');
        (root.firstChild as Text).data = 'hello\n'; // native Backspace emptied the last line
        expect(IsCanonicalEditorContent(root)).toBe(false);
    });

    it('a point past the trailing placeholder maps to the end (not +1)', () => {
        const root = surface('line\n');
        expect(SourceOffsetOfPoint(root, root, root.childNodes.length)).toBe(5);
    });

    it('an out-of-range caret lands before the trailing placeholder', () => {
        const root = surface('line\n');
        const range = PlaceCaretAtSourceOffset(root, 99);
        expect(range.startContainer === root ? range.startOffset : -1).toBeLessThan(root.childNodes.length);
    });

    it('serializes browser block lines, keeping blank <div><br></div> lines', () => {
        const host = document.createElement('div');
        const line = (child: Node) => { const d = document.createElement('div'); d.appendChild(child); return d; };
        host.append(document.createTextNode('hi'), line(document.createElement('br')), line(document.createTextNode('bye')));
        expect(SerializeEditorNodes(host)).toBe('hi\n\nbye');
        expect(IsCanonicalEditorContent(host)).toBe(false);
    });

    it('a block\'s own trailing <br> is its line terminator (no spurious blank line)', () => {
        const host = document.createElement('div');
        const a = document.createElement('div');
        a.append(document.createTextNode('hello'), document.createElement('br'));
        const b = document.createElement('div');
        b.textContent = 'bye';
        host.append(a, b);
        expect(SerializeEditorNodes(host)).toBe('hello\nbye');
    });

    it('a token typed as plain text, or a chip whose token no longer parses, is non-canonical', () => {
        const typed = surface('see ');
        (typed.firstChild as Text).data = `see ${REC}`;
        expect(IsCanonicalEditorContent(typed)).toBe(false);
        const wrapped = surface(REC);
        wrapped.insertBefore(document.createTextNode('`'), wrapped.firstChild);
        wrapped.appendChild(document.createTextNode('`'));
        expect(IsCanonicalEditorContent(wrapped)).toBe(false);
    });

    it('an untagged trailing <br> directly under the root <div> after text is a real newline', () => {
        const root = surface('hello');
        root.appendChild(document.createElement('br'));
        expect(SerializeEditorNodes(root)).toBe('hello\n');
    });

    it('a chip at the wrong offset (same raw token elsewhere in the text) is non-canonical', () => {
        const root = surface(REC);
        root.insertBefore(document.createTextNode('`'), root.firstChild);
        root.appendChild(document.createTextNode('` ' + REC));
        expect(IsCanonicalEditorContent(root)).toBe(false);
    });

    it('unknown (dragged / cloned) chips are non-canonical', () => {
        const root = surface(`a ${REC}`);
        const known = new Set(Array.from(root.querySelectorAll<HTMLElement>(`[${CHIP_TOKEN_ATTR}]`)));
        root.appendChild(root.querySelector(`[${CHIP_TOKEN_ATTR}]`)!.cloneNode(true));
        expect(IsCanonicalEditorContent(root, el => known.has(el))).toBe(false);
    });

    it('disabled links render without the navigable affordance', () => {
        const chip = surface(REC, false).querySelector('.mj-ilink-chip') as HTMLElement;
        expect(chip.classList.contains('mj-ilink-chip--navigable')).toBe(false);
        expect(chip.getAttribute('title')).not.toContain('click to open');
    });

    it('a point at the start of the line after a block counts the block\'s line break', () => {
        const root = document.createElement('div');
        const block = document.createElement('div');
        block.textContent = 'hello';
        const world = document.createTextNode('world');
        root.append(block, world);
        expect(SerializeEditorNodes(root)).toBe('hello\nworld');
        expect(SourceOffsetOfPoint(root, world, 0)).toBe(6);
        expect(SourceOffsetOfPoint(root, world, 1)).toBe(7);
        expect(SourceOffsetOfPoint(root, block.firstChild as Text, 5)).toBe(5);
        expect(SourceOffsetOfPoint(root, root, 2)).toBe(11);

        const root2 = document.createElement('div');
        const blank = document.createElement('div');
        blank.append(document.createElement('br'));
        const b = document.createTextNode('b');
        root2.append(document.createTextNode('a'), blank, b);
        expect(SerializeEditorNodes(root2)).toBe('a\n\nb');
        expect(SourceOffsetOfPoint(root2, b, 0)).toBe(3);
        expect(SourceOffsetOfPoint(root2, b, 1)).toBe(4);
    });

    it('a chip after a block maps to the next line (before) and its end (after)', () => {
        const root = surface(REC);
        const chip = root.firstChild as HTMLElement;
        const block = document.createElement('div');
        block.textContent = 'hello';
        root.replaceChildren(block, chip);
        expect(SerializeEditorNodes(root)).toBe(`hello\n${REC}`);
        expect(SourceOffsetOfPoint(root, chip, 0, 'before')).toBe(6);
        expect(SourceOffsetOfPoint(root, chip, 0, 'after')).toBe(6 + REC.length);
    });

    it('a point after a final block with nothing following clamps to the end', () => {
        const root = document.createElement('div');
        const block = document.createElement('div');
        block.textContent = 'hello';
        root.append(block);
        expect(SourceOffsetOfPoint(root, root, 1)).toBe(5);
    });

    it('a point after a block\'s trailing <br> stays on that line', () => {
        const html = (markup: string): HTMLDivElement => {
            const root = document.createElement('div');
            root.innerHTML = markup; // static test fixture
            return root;
        };
        const r1 = html('<div>hello<br></div><div>world</div>');
        expect(SerializeEditorNodes(r1)).toBe('hello\nworld');
        expect(SourceOffsetOfPoint(r1, r1.firstChild as Node, 2)).toBe(5);
        const r2 = html('<div><br></div><div>world</div>');
        expect(SourceOffsetOfPoint(r2, r2.firstChild as Node, 1)).toBe(0);
        const r3 = html('<div>a</div><div><br></div><div>b</div>');
        expect(SerializeEditorNodes(r3)).toBe('a\n\nb');
        expect(SourceOffsetOfPoint(r3, r3.childNodes[1], 1)).toBe(2);
    });

    it('a <br> ending an inline wrapper is a real line break', () => {
        const root = document.createElement('div');
        root.innerHTML = 'a<span><br></span>b'; // static test fixture
        expect(SerializeEditorNodes(root)).toBe('a\nb');
        const root2 = document.createElement('div');
        root2.innerHTML = '<span>hello\n<br></span>world';
        expect(SerializeEditorNodes(root2)).toBe('hello\n\nworld');
    });

    it('detects new-tab gestures', () => {
        expect(IsOpenInNewTabGesture(new MouseEvent('click', { ctrlKey: true }))).toBe(true);
        expect(IsOpenInNewTabGesture(new MouseEvent('auxclick', { button: 1 }))).toBe(true);
        expect(IsOpenInNewTabGesture(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(false);
        expect(ParseInAppLinkTokens(REC).Tokens).toHaveLength(1);
    });
});
