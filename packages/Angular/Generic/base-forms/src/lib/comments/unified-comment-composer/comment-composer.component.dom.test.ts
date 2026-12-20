import { describe, it, expect, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { CommentComposerComponent } from './comment-composer.component';
import { CommentComposerSubmitEvent, CommentMentionItem } from './comment-mention-tokens';

describe('CommentComposerComponent (DOM)', () => {
    const extraMentions: CommentMentionItem[] = [
        {
            Type: 'agent',
            ID: 'A0000000-0000-0000-0000-000000000001',
            Name: 'Sage',
            Subtitle: 'AI Collaborator'
        },
        {
            Type: 'user',
            ID: 'U0000000-0000-0000-0000-000000000001',
            Name: 'Sarah Chen',
            Subtitle: 'sarah@example.com'
        }
    ];

    function createFixture(inputs: Partial<{
        Compact: boolean;
        ShowAgentMode: boolean;
        ShowCancel: boolean;
        SubmitLabel: string;
        HintText: string;
        Disabled: boolean;
        ExtraMentionItems: ReadonlyArray<CommentMentionItem>;
    }> = {}) {
        TestBed.configureTestingModule({
            imports: [CommentComposerComponent]
        });
        const fixture = TestBed.createComponent(CommentComposerComponent);
        if (inputs.Compact !== undefined) fixture.componentRef.setInput('Compact', inputs.Compact);
        if (inputs.ShowAgentMode !== undefined) fixture.componentRef.setInput('ShowAgentMode', inputs.ShowAgentMode);
        if (inputs.ShowCancel !== undefined) fixture.componentRef.setInput('ShowCancel', inputs.ShowCancel);
        if (inputs.SubmitLabel !== undefined) fixture.componentRef.setInput('SubmitLabel', inputs.SubmitLabel);
        if (inputs.HintText !== undefined) fixture.componentRef.setInput('HintText', inputs.HintText);
        if (inputs.Disabled !== undefined) fixture.componentRef.setInput('Disabled', inputs.Disabled);
        if (inputs.ExtraMentionItems !== undefined) {
            fixture.componentRef.setInput('ExtraMentionItems', inputs.ExtraMentionItems);
        }
        fixture.detectChanges();
        return fixture;
    }

    it('renders compact 1-row textarea, mode pills, and disables submit when empty', () => {
        const fixture = createFixture({
            Compact: true,
            ShowAgentMode: true,
            SubmitLabel: 'Reply',
            HintText: 'Enter to send'
        });
        const root = fixture.nativeElement as HTMLElement;

        const textarea = root.querySelector('textarea') as HTMLTextAreaElement;
        expect(textarea).not.toBeNull();
        expect(textarea.rows).toBe(1);

        const submitBtn = root.querySelector('.mj-comment-composer__submit-btn') as HTMLButtonElement;
        expect(submitBtn.disabled).toBe(true);
        expect(submitBtn.textContent?.trim()).toBe('Reply');

        expect(root.querySelectorAll('.mj-comment-composer__mode-pill')).toHaveLength(3);
        expect(root.querySelector('.mj-comment-composer__hint')).toBeNull();
    });

    it('opens @mention dropdown for agents and users, inserts mention chip, and emits structured submit payload', () => {
        const fixture = createFixture({
            ShowAgentMode: true,
            ExtraMentionItems: extraMentions
        });
        const root = fixture.nativeElement as HTMLElement;
        const textarea = root.querySelector('textarea') as HTMLTextAreaElement;
        const emitted: CommentComposerSubmitEvent[] = [];
        fixture.componentInstance.Submitted.subscribe((evt) => emitted.push(evt));

        textarea.value = 'Hey @Sa';
        textarea.selectionStart = textarea.value.length;
        textarea.selectionEnd = textarea.value.length;
        textarea.dispatchEvent(new Event('input'));
        fixture.detectChanges();

        const options = root.querySelectorAll('button[role="option"]');
        expect(options.length).toBeGreaterThanOrEqual(2);
        expect(root.textContent).toContain('AI Agents');
        expect(root.textContent).toContain('People');

        // Select Sage via mousedown (preserves textarea focus)
        const sageOption = options[0] as HTMLButtonElement;
        sageOption.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        fixture.detectChanges();

        const chips = root.querySelectorAll('.mj-comment-composer__chip');
        expect(chips).toHaveLength(1);
        expect(chips[0].classList.contains('mj-comment-composer__chip--agent')).toBe(true);
        expect(chips[0].textContent).toContain('@Sage');

        // Switch mode pill to Edit
        const modePills = root.querySelectorAll<HTMLButtonElement>('.mj-comment-composer__mode-pill');
        modePills[1].click();
        fixture.detectChanges();

        // Submit comment
        const submitBtn = root.querySelector('.mj-comment-composer__submit-btn') as HTMLButtonElement;
        expect(submitBtn.disabled).toBe(false);
        submitBtn.click();
        fixture.detectChanges();

        expect(emitted).toHaveLength(1);
        expect(emitted[0].AgentMentions.map((m) => m.Name)).toEqual(['Sage']);
        expect(emitted[0].UserMentions).toEqual([]);
        expect(emitted[0].WireText).toContain('"type":"agent"');
        expect(emitted[0].AgentMode).toBe('edit');
    });

    it('emits Cancelled when Cancel button is clicked', () => {
        const fixture = createFixture({ ShowCancel: true });
        const root = fixture.nativeElement as HTMLElement;
        const onCancel = vi.fn();
        fixture.componentInstance.Cancelled.subscribe(onCancel);

        const cancelBtn = root.querySelector('.mj-comment-composer__cancel-btn') as HTMLButtonElement;
        expect(cancelBtn).not.toBeNull();
        cancelBtn.click();

        expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('normalizes canonical wire mention tokens passed to DraftText so raw JSON never renders in the textarea', () => {
        const fixture = createFixture();
        const root = fixture.nativeElement as HTMLElement;
        const wireText =
            '@{"type":"agent","id":"agent-1","name":"Sage"} tighten this paragraph';

        fixture.componentInstance.DraftText = wireText;
        fixture.detectChanges();

        const textarea = root.querySelector('textarea') as HTMLTextAreaElement;
        expect(textarea.value).toBe('@Sage tighten this paragraph');
        expect(textarea.value).not.toContain('@{"type":');
        expect(fixture.componentInstance.ActiveDraftMentions.map((m) => m.Name)).toEqual(['Sage']);

        const emitted: CommentComposerSubmitEvent[] = [];
        fixture.componentInstance.Submitted.subscribe((e) => emitted.push(e));
        fixture.componentInstance.OnSubmit();
        expect(emitted).toHaveLength(1);
        expect(emitted[0].WireText).toContain('"type":"agent"');
        expect(emitted[0].PlainText).toBe('@Sage tighten this paragraph');
    });
});
