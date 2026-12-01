import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CleanupBRs } from '../lib/engine/clean/brs';
import { CleanTree } from '../lib/engine/clean/clean-tree';
import { CleanForPaste } from '../lib/engine/clean/pipeline';
import { SanitizeToFragment } from '../lib/engine/clean/sanitize';
import { ClipboardDataLike, ClipboardEventLike, HandlePaste } from '../lib/engine/clipboard/clipboard';
import { HtmlEditorEngine } from '../lib/engine/editor';
import { FindLinks, SanitizeLinkAttributes } from '../lib/engine/format/links';
import { AddFormat, HasFormat, RemoveAllFormatting } from '../lib/engine/format/inline';
import { GetHTML, SetHTML } from '../lib/engine/html';
import { HandleBackspace } from '../lib/engine/keyboard/backspace';
import { HandleDelete } from '../lib/engine/keyboard/delete';
import { HandleEnter } from '../lib/engine/keyboard/enter';
import { FixContainer } from '../lib/engine/node/block';
import { GetNodeCategory, ResetNodeCategoryCache } from '../lib/engine/node/category';
import { MergeWithBlock } from '../lib/engine/node/merge-split';
import { DeserializeSelection, SerializeSelection } from '../lib/engine/path';
import { GetBlocksInRange } from '../lib/engine/range/block-range';
import { IsNodeContainedInRange } from '../lib/engine/range/containment';
import { DeleteContentsOfRange } from '../lib/engine/range/contents';
import { createRoot, loadWithSelection } from './support/editor-harness';

class FakeClipboardData implements ClipboardDataLike {
    public readonly types: string[];
    public files?: ArrayLike<File>;
    private readonly values: Record<string, string>;

    constructor(values: Record<string, string> = {}, files?: File[]) {
        this.values = values;
        this.types = Object.keys(values);
        if (files) {
            this.files = files;
        }
    }

    public getData(format: string): string {
        return this.values[format] ?? '';
    }

    public setData(format: string, data: string): void {
        this.values[format] = data;
    }
}

function pasteEvent(data: ClipboardDataLike): ClipboardEventLike {
    const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEventLike;
    Object.defineProperty(event, 'clipboardData', { value: data });
    return event;
}

describe('engine review regressions', () => {
    beforeEach(() => {
        ResetNodeCategoryCache();
        document.body.innerHTML = '';
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('B1: link XSS protection', () => {
        it('rejects javascript: and data: URLs in MakeLink', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            const range = loadWithSelection(root, '<div>[click me]</div>');
            engine.SetSelection(range);

            engine.MakeLink('javascript:alert(1)');
            expect(root.querySelector('a')).toBeNull();

            engine.MakeLink('data:text/html,<script>1</script>');
            expect(root.querySelector('a')).toBeNull();
            engine.Destroy();
        });

        it('strips on* event attributes passed to MakeLink', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            const range = loadWithSelection(root, '<div>[click me]</div>');
            engine.SetSelection(range);

            engine.MakeLink('https://example.com', {
                onclick: 'alert(1)',
                ONMOUSEOVER: 'alert(2)',
                target: '_blank',
                rel: 'noopener',
            });

            const link = root.querySelector('a');
            expect(link?.getAttribute('href')).toBe('https://example.com');
            expect(link?.getAttribute('target')).toBe('_blank');
            expect(link?.getAttribute('rel')).toBe('noopener');
            expect(link?.getAttribute('onclick')).toBeNull();
            expect(link?.getAttribute('onmouseover')).toBeNull();
            engine.Destroy();
        });
    });

    describe('B2: select-all + delete never escapes an attached root', () => {
        it('does not delete sibling DOM outside the editor when selection ends on <hr>, <img>, or <table>', () => {
            for (const docHtml of [
                '<div>line</div><hr>',
                '<div>line</div><img src="x.png">',
                '<div>line</div><table><tbody><tr><td>cell</td></tr></tbody></table>',
            ]) {
                document.body.innerHTML = '';
                const page = document.createElement('div');
                const before = document.createElement('section');
                before.textContent = 'outside-before';
                const root = document.createElement('div');
                root.setAttribute('contenteditable', 'true');
                const after = document.createElement('section');
                after.textContent = 'outside-after';
                page.append(before, root, after);
                document.body.appendChild(page);

                root.innerHTML = docHtml;
                ResetNodeCategoryCache();

                // Chromium Ctrl+A shape: root-indexed range covering every child of root.
                const range = document.createRange();
                range.setStart(root, 0);
                range.setEnd(root, root.childNodes.length);

                expect(() => DeleteContentsOfRange(range, root)).not.toThrow();
                expect(page.contains(before)).toBe(true);
                expect(page.contains(after)).toBe(true);
                expect(root.innerHTML).toBe('<div><br></div>');
            }
        });
    });

    describe('B3: empty container toggle + undo recovery', () => {
        it('does not throw or wipe the root when toggling quote/list inside an empty container', () => {
            for (const [html, cmd] of [
                ['<blockquote></blockquote>', 'blockquote'],
                ['<ul></ul>', 'bulletList'],
                ['<ol></ol>', 'orderedList'],
            ] as const) {
                const root = createRoot();
                const engine = new HtmlEditorEngine(root);
                engine.SetHTML(html);
                const container = root.firstElementChild as Element;
                const range = document.createRange();
                range.setStart(container, 0);
                range.collapse(true);
                engine.SetSelection(range);

                expect(() => engine.ExecuteCommand(cmd)).not.toThrow();
                expect(root.firstElementChild).not.toBeNull();
                expect(engine.CanUndo).toBe(true);
                engine.Destroy();
            }
        });

        it('keeps pre-command undo snapshot intact and emits undoStateChange if a runCommand throws mid-mutation', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            engine.SetHTML('<div>original</div>');
            const range = loadWithSelection(root, '<div>orig|inal</div>');
            engine.SetSelection(range);
            const undoStates: Array<{ CanUndo: boolean; CanRedo: boolean }> = [];
            engine.On('undoStateChange', (state) => undoStates.push(state));

            // Simulate a command that mutates the DOM inside `runCommand` and throws before DocumentChanged().
            vi.spyOn(engine, 'ModifyBlocks').mockImplementationOnce(() => {
                (root.firstElementChild as Element).textContent = 'corrupted';
                throw new Error('boom');
            });

            expect(() => engine.IncreaseQuoteLevel()).toThrow('boom');
            expect(root.textContent).toBe('corrupted');
            expect(engine.CanUndo).toBe(true);
            expect(undoStates.at(-1)?.CanUndo).toBe(true);

            engine.Undo();
            expect(engine.GetHTML()).toBe('<div>original</div>');
            engine.Destroy();
        });
    });

    describe('B4: table cells, captions, and <hr>', () => {
        it('inserts a <br> on Enter inside <td>, <th>, and <caption> instead of splitting into invalid table markup', () => {
            for (const [html, selector] of [
                ['<table><tbody><tr><td>hello|world</td></tr></tbody></table>', 'td'],
                ['<table><thead><tr><th>head|ing</th></tr></thead></table>', 'th'],
                ['<table><caption>cap|tion</caption><tbody><tr><td>x</td></tr></tbody></table>', 'caption'],
            ] as const) {
                const root = createRoot();
                const engine = new HtmlEditorEngine(root);
                const range = loadWithSelection(root, html);
                engine.SetSelection(range);

                HandleEnter(engine, range, false);

                expect(root.querySelectorAll('tr > div, table > div')).toHaveLength(0);
                expect(root.querySelectorAll(selector)).toHaveLength(1);
                expect(root.querySelector(selector)?.querySelector('br')).not.toBeNull();
                engine.Destroy();
            }
        });

        it('does not split <td>, <th>, <caption>, <pre>, or <blockquote> on <br> during paste normalization', () => {
            for (const html of [
                '<table><tbody><tr><td>line1<br>line2</td></tr></tbody></table>',
                '<table><tbody><tr><th>h1<br>h2</th></tr></tbody></table>',
                '<table><caption>c1<br>c2</caption><tbody><tr><td>x</td></tr></tbody></table>',
                '<pre>a<br>b</pre>',
                '<blockquote>q1<br>q2</blockquote>',
            ]) {
                const host = document.createElement('div');
                host.innerHTML = html;
                ResetNodeCategoryCache();
                CleanupBRs(host, 'normalize');
                expect(host.innerHTML).toBe(html);
            }
        });

        it('removes <hr> on Backspace from the following line instead of merging text into <hr>', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            const range = loadWithSelection(root, '<div>above</div><hr><div>|keep me</div>');
            engine.SetSelection(range);

            HandleBackspace(engine, range);

            expect(root.querySelector('hr')).toBeNull();
            expect(engine.GetHTML()).toBe('<div>above</div><div>keep me</div>');
            engine.Destroy();
        });

        it('coverage: Forward Delete from the preceding line removes <hr> cleanly', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            const range = loadWithSelection(root, '<div>above|</div><hr><div>below</div>');
            engine.SetSelection(range);

            HandleDelete(engine, range);

            expect(root.querySelector('hr')).toBeNull();
            expect(engine.GetHTML()).toBe('<div>above</div><div>below</div>');
            engine.Destroy();
        });
    });

    describe('should-fix engine & fidelity items', () => {
        it('fixContainer preserves indentation whitespace, root a<br>b, and loose inline content inside <svg>', () => {
            const pretty = document.createElement('div');
            pretty.innerHTML = '<div>a</div>\n  <div>b</div>';
            ResetNodeCategoryCache();
            FixContainer(pretty);
            expect(pretty.querySelectorAll('div')).toHaveLength(2);
            expect(pretty.innerHTML).toBe('<div>a</div>\n  <div>b</div>');

            const brRoot = document.createElement('div');
            brRoot.innerHTML = 'a<br>b';
            ResetNodeCategoryCache();
            FixContainer(brRoot);
            expect(brRoot.innerHTML).toBe('<div>a<br>b</div>');

            // Loose inline content alongside `<path>` inside `<svg>` must NOT be wrapped in `<div>`.
            const svgHost = document.createElement('div');
            svgHost.innerHTML = '<svg viewBox="0 0 10 10">label<path d="M0 0"></path></svg><div>after</div>';
            ResetNodeCategoryCache();
            FixContainer(svgHost);
            expect(svgHost.querySelector('svg div')).toBeNull();
            expect(svgHost.querySelector('svg path')).not.toBeNull();
        });

        it('lastBlockAtOrBefore descends into trailing containers on select-all', () => {
            const root = createRoot();
            root.innerHTML = '<p>a</p><ul><li>one</li><li>two</li></ul>';
            ResetNodeCategoryCache();
            const range = document.createRange();
            range.selectNodeContents(root);

            const blocks = GetBlocksInRange(range, root);
            expect(blocks.map((b) => b.textContent)).toEqual(['a', 'one', 'two']);
        });

        it('does not treat touching nodes outside a selection as partially contained', () => {
            const root = createRoot();
            root.innerHTML = '<div>before<img src="x.png">after</div>';
            ResetNodeCategoryCache();
            const div = root.firstElementChild as Element;
            const [beforeText, img, afterText] = Array.from(div.childNodes);
            const range = document.createRange();
            range.selectNode(img);

            expect(IsNodeContainedInRange(range, img, true)).toBe(true);
            expect(IsNodeContainedInRange(range, beforeText, true)).toBe(false);
            expect(IsNodeContainedInRange(range, afterText, true)).toBe(false);

            AddFormat(root, range, { Tag: 'B' });
            expect(root.innerHTML).toBe('<div>before<b><img src="x.png"></b>after</div>');
            expect(HasFormat(root, range, { Tag: 'B' })).toBe(true);
        });

        it('keeps paragraphs containing <o:p>, <svg>, or <video> classified as blocks', () => {
            const p1 = document.createElement('p');
            p1.innerHTML = 'Hello<o:p></o:p>';
            ResetNodeCategoryCache();
            expect(GetNodeCategory(p1)).toBe('block');

            const p2 = document.createElement('p');
            p2.innerHTML = 'Icon <svg><path d="M0 0"></path></svg> text';
            ResetNodeCategoryCache();
            expect(GetNodeCategory(p2)).toBe('block');

            const p3 = document.createElement('p');
            p3.innerHTML = 'Watch <video src="v.mp4"></video>';
            ResetNodeCategoryCache();
            expect(GetNodeCategory(p3)).toBe('block');
        });

        it('does not unlink a titled link when Backspace is pressed at the end of its text', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            const range = loadWithSelection(
                root,
                '<div><a href="https://docs.google.com/document/d/abc">document|</a></div>',
            );
            engine.SetSelection(range);

            const consumed = HandleBackspace(engine, range);
            expect(consumed).toBe(false);
            expect(root.querySelector('a')?.getAttribute('href')).toBe('https://docs.google.com/document/d/abc');
            engine.Destroy();
        });

        it('routes Office clipboard pastes with file:/// img HTML and an image File to pasteImage', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            loadWithSelection(root, '<div>|</div>');
            const pasted: string[] = [];
            engine.On('pasteImage', (e) => pasted.push(e.File.name));

            const file = new File(['bytes'], 'office.png', { type: 'image/png' });
            const data = new FakeClipboardData(
                { 'text/html': '<html><body><!--StartFragment--><img src="file:///C:/Users/me/img.png"><!--EndFragment--></body></html>' },
                [file],
            );
            HandlePaste(engine, pasteEvent(data), false);

            expect(pasted).toEqual(['office.png']);
            engine.Destroy();
        });

        it('detects NeedsTrailingLine for quotes wrapped in a container <div>', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            engine.SetHTML('<div>Reply</div><div class="gmail_quote"><blockquote><div>Quoted</div></blockquote></div>');
            expect(engine.NeedsTrailingLine()).toBe(true);
            engine.AppendTrailingLine();
            expect(engine.NeedsTrailingLine()).toBe(false);
            engine.Destroy();
        });

        it('toggles lists on Ctrl+Shift+7/8 even when event.key is the shifted symbol (&/*)', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            const range = loadWithSelection(root, '<div>item|</div>');
            engine.SetSelection(range);

            root.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: '&',
                    code: 'Digit7',
                    ctrlKey: true,
                    shiftKey: true,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            expect(root.querySelector('ol')).not.toBeNull();

            // Pressing the shortcut again toggles the list off.
            root.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: '&',
                    code: 'Digit7',
                    ctrlKey: true,
                    shiftKey: true,
                    bubbles: true,
                    cancelable: true,
                }),
            );
            expect(root.querySelector('ol')).toBeNull();
            expect(root.textContent).toBe('item');
            engine.Destroy();
        });

        it('expires an unbound Ctrl+Shift+V so a later paste is still HTML', () => {
            vi.useFakeTimers();
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            const range = loadWithSelection(root, '<div>|</div>');
            engine.SetSelection(range);

            root.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'V', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }),
            );
            vi.advanceTimersByTime(450);

            root.dispatchEvent(pasteEvent(new FakeClipboardData({ 'text/html': '<b>bold</b>', 'text/plain': 'bold' })));
            expect(root.innerHTML).toBe('<div><b>bold</b></div>');
            engine.Destroy();
        });

        it('keeps balanced trailing parentheses in Wikipedia-style autolinks', () => {
            const matches = FindLinks('See https://en.wikipedia.org/wiki/Foo_(bar).');
            expect(matches).toHaveLength(1);
            expect(matches[0].Href).toBe('https://en.wikipedia.org/wiki/Foo_(bar)');

            const wrapped = FindLinks('(https://en.wikipedia.org/wiki/Foo_(bar))');
            expect(wrapped).toHaveLength(1);
            expect(wrapped[0].Href).toBe('https://en.wikipedia.org/wiki/Foo_(bar)');
        });

        it('preserves caret position across innerHTML re-parse when live DOM has split text nodes', () => {
            const root = createRoot();
            const div = document.createElement('div');
            const t1 = document.createTextNode('hello');
            const t2 = document.createTextNode('world');
            div.append(t1, t2);
            root.appendChild(div);

            const range = document.createRange();
            range.setStart(t2, 3);
            range.collapse(true);

            const serialized = SerializeSelection(range, root);
            expect(serialized).not.toBeNull();

            // Simulate undo restore: innerHTML re-parse coalesces `t1` + `t2` into one text node.
            const restoredRoot = createRoot();
            restoredRoot.innerHTML = root.innerHTML;
            const restored = DeserializeSelection(serialized!, restoredRoot);
            expect(restored).not.toBeNull();
            expect(restored!.startContainer.textContent).toBe('helloworld');
            expect(restored!.startOffset).toBe(8);
        });

        it('Backspace joins lines when the upper block ends in a trailing <br>, while cross-block delete keeps Shift+Enter <br>', () => {
            // Plain Backspace at start of second block joins onto the first block without keeping a filler `<br>`.
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            const range = loadWithSelection(root, '<div>text<br></div><div>|next</div>');
            engine.SetSelection(range);
            HandleBackspace(engine, range);
            expect(engine.GetHTML()).toBe('<div>textnext</div>');
            engine.Destroy();

            // Cross-block deletion spanning after a Shift+Enter `<br>` preserves the user's line break.
            const crossRoot = createRoot();
            const crossRange = loadWithSelection(crossRoot, '<div>hello<br>[cut</div><div>also]world</div>');
            DeleteContentsOfRange(crossRange, crossRoot);
            expect(crossRoot.innerHTML).toBe('<div>hello<br>world</div>');

            // With a cursor-holder filler behind Shift+Enter (`<br><br>`), PreserveTrailingBreak drops only the filler.
            const doubleRoot = createRoot();
            doubleRoot.innerHTML = '<div>hello<br><br></div><div>world</div>';
            ResetNodeCategoryCache();
            const [f2, s2] = Array.from(doubleRoot.children);
            MergeWithBlock(f2, s2, document.createRange(), doubleRoot, { PreserveTrailingBreak: true });
            expect(doubleRoot.innerHTML).toBe('<div>hello<br>world</div>');
        });

        it('C1 & E3: preserves empty non-text elements (<col>, <svg>/<path>, <video>, <audio>, <canvas>) across paste, Enter, and RemoveAllFormatting', () => {
            // Paste table with <colgroup><col>
            const pastedTable = CleanForPaste(
                '<table><colgroup><col style="width:100px"></colgroup><tbody><tr><td>a</td></tr></tbody></table>',
                { Config: { SanitizeProfile: 'email' } },
            );
            expect(pastedTable.querySelector('colgroup > col')).not.toBeNull();

            // CleanTree keeps <video src>, <audio src>, <canvas>, and <source>
            const mediaHost = document.createElement('div');
            mediaHost.innerHTML = '<p><video src="v.mp4"></video><audio src="a.mp3"></audio><canvas></canvas><video><source src="s.mp4"></video><span></span></p>';
            ResetNodeCategoryCache();
            CleanTree(mediaHost);
            expect(mediaHost.querySelectorAll('video')).toHaveLength(2);
            expect(mediaHost.querySelector('audio')).not.toBeNull();
            expect(mediaHost.querySelector('canvas')).not.toBeNull();
            expect(mediaHost.querySelector('source')).not.toBeNull();
            expect(mediaHost.querySelector('span')).toBeNull();

            // Enter inside a paragraph holding an inline <svg><path> keeps both <svg> and <path>
            const enterRoot = createRoot();
            const enterEngine = new HtmlEditorEngine(enterRoot);
            const enterRange = loadWithSelection(
                enterRoot,
                '<p>Icon <svg viewBox="0 0 10 10"><path d="M0 0"></path></svg> before|after</p>',
            );
            enterEngine.SetSelection(enterRange);
            HandleEnter(enterEngine, enterRange, false);
            expect(enterRoot.querySelector('svg')).not.toBeNull();
            expect(enterRoot.querySelector('svg path')).not.toBeNull();
            enterEngine.Destroy();

            // RemoveAllFormatting strips <b> while leaving inline <svg> and <video> intact
            const fmtRoot = createRoot();
            const fmtRange = loadWithSelection(
                fmtRoot,
                '<p>[<b>bold</b> <svg viewBox="0 0 10 10"><path d="M0 0"></path></svg> <video src="v.mp4"></video>]</p>',
            );
            RemoveAllFormatting(fmtRoot, fmtRange);
            expect(fmtRoot.querySelector('b')).toBeNull();
            expect(fmtRoot.querySelector('svg path')).not.toBeNull();
            expect(fmtRoot.querySelector('video')).not.toBeNull();

            // <center>, <details>, and <summary> classify as blocks/containers
            const details = document.createElement('details');
            details.innerHTML = '<summary>More</summary><p>body</p>';
            const center = document.createElement('center');
            center.textContent = 'hi';
            ResetNodeCategoryCache();
            expect(GetNodeCategory(details)).toBe('container');
            expect(GetNodeCategory(details.querySelector('summary') as Element)).toBe('block');
            expect(GetNodeCategory(center)).toBe('block');
        });

        it('C2: ignores keyboard and clipboard mutation events when contenteditable="false"', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            const range = loadWithSelection(root, '<div>keep |this</div>');
            engine.SetSelection(range);
            root.setAttribute('contenteditable', 'false');
            root.setAttribute('tabindex', '0');

            let inputEvents = 0;
            engine.On('input', () => {
                inputEvents += 1;
            });

            for (const init of [
                { key: 'Enter' },
                { key: 'Backspace' },
                { key: 'Delete' },
                { key: 'b', ctrlKey: true },
                { key: 'z', ctrlKey: true },
            ]) {
                root.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
            }
            root.dispatchEvent(pasteEvent(new FakeClipboardData({ 'text/plain': 'injected' })));

            expect(engine.GetHTML()).toBe('<div>keep this</div>');
            expect(inputEvents).toBe(0);
            engine.Destroy();
        });

        it('SanitizeLinkAttributes allow-lists safe attributes and trims names', () => {
            const safe = SanitizeLinkAttributes({
                ' target ': '_blank',
                REL: 'noopener',
                'data-id': '42',
                'aria-label': 'Docs',
                'bad attr': 'x',
                onclick: 'alert(1)',
                href: 'javascript:alert(1)',
                style: 'color:red',
            });
            expect(safe).toEqual({
                target: '_blank',
                rel: 'noopener',
                'data-id': '42',
                'aria-label': 'Docs',
            });
        });

        it('leading root whitespace survives load without stranding the caret outside a block', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            engine.SetHTML('\n  <div>hello</div>');
            const sel = engine.GetSelection();
            expect(root.querySelector('div')?.textContent).toBe('hello');
            expect(root.querySelector('div')?.contains(sel.startContainer)).toBe(true);
            engine.Destroy();
        });

        it('I1: document starting with <hr> does not place initial caret inside <hr> and Bold+typing lands in a block', () => {
            const root = createRoot();
            const engine = new HtmlEditorEngine(root);
            engine.SetHTML('<hr><div>a</div>');
            const sel = engine.GetSelection();
            expect(sel.startContainer.nodeName).not.toBe('HR');
            expect(root.querySelector('div')?.contains(sel.startContainer)).toBe(true);

            engine.ExecuteCommand('bold');
            const afterBold = engine.GetSelection();
            expect(afterBold.startContainer.nodeType).toBe(Node.TEXT_NODE);
            (afterBold.startContainer as Text).insertData(afterBold.startOffset, 'X');
            expect(root.querySelector('div > b')?.textContent).toContain('X');
            expect(root.querySelector('hr')?.childNodes).toHaveLength(0);

            // A document consisting solely of `<hr>` places the caret in front of `<hr>` in `root`, never inside `<hr>`.
            engine.SetHTML('<hr>');
            const hrOnlySel = engine.GetSelection();
            expect(hrOnlySel.startContainer).toBe(root);
            expect(hrOnlySel.startOffset).toBe(0);
            engine.Destroy();
        });

        it('preserves target="_blank" on the load path under both strict and email profiles', () => {
            for (const Profile of ['strict', 'email'] as const) {
                const frag = SanitizeToFragment('<a href="https://example.com" target="_blank">link</a>', {
                    Profile,
                    Source: 'load',
                });
                const link = frag.querySelector('a');
                expect(link?.getAttribute('target')).toBe('_blank');
            }
        });

        it('does not leave empty <b></b> tags in getHTML after ZWS ballast is stripped', () => {
            const root = createRoot();
            SetHTML(root, '<div>ab</div>', { Config: {} });
            const b = document.createElement('b');
            b.appendChild(document.createTextNode('\u200B'));
            root.firstElementChild?.appendChild(b);
            expect(GetHTML(root)).toBe('<div>ab</div>');
        });
    });
});
