import { describe, it, expect, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { CommentMentionTextComponent } from './comment-mention-text.component';
import { CommentMentionItem, FormatCommentMentionWireToken } from './comment-mention-tokens';

describe('CommentMentionTextComponent (DOM)', () => {
    const agentMention: CommentMentionItem = {
        Type: 'agent',
        ID: 'A0000000-0000-0000-0000-000000000001',
        Name: 'Sage'
    };
    const userMention: CommentMentionItem = {
        Type: 'user',
        ID: 'U0000000-0000-0000-0000-000000000001',
        Name: 'Sarah Chen'
    };

    function createFixture(text: string) {
        TestBed.configureTestingModule({
            imports: [CommentMentionTextComponent]
        });
        const fixture = TestBed.createComponent(CommentMentionTextComponent);
        fixture.componentRef.setInput('Text', text);
        fixture.detectChanges();
        return fixture;
    }

    it('renders plain text alongside styled @Agent and @User clickable pills', () => {
        const wire = `Ask ${FormatCommentMentionWireToken(agentMention)} and cc ${FormatCommentMentionWireToken(userMention)}.`;
        const fixture = createFixture(wire);
        const root = fixture.nativeElement as HTMLElement;

        const pills = root.querySelectorAll('button.mj-comment-mention-pill');
        expect(pills).toHaveLength(2);
        expect(pills[0].classList.contains('mj-comment-mention-pill--agent')).toBe(true);
        expect(pills[0].textContent?.trim()).toBe('@Sage');
        expect(pills[1].classList.contains('mj-comment-mention-pill--user')).toBe(true);
        expect(pills[1].textContent?.trim()).toBe('@Sarah Chen');

        const plainSpans = Array.from(root.querySelectorAll('.mj-comment-mention-text__plain')).map(
            (el) => el.textContent
        );
        expect(plainSpans.join('')).toContain('Ask ');
        expect(plainSpans.join('')).toContain(' and cc ');
    });

    it('emits MentionClicked and stops event propagation when a pill is clicked', () => {
        const wire = `Check ${FormatCommentMentionWireToken(userMention)}`;
        const fixture = createFixture(wire);
        const emitted: CommentMentionItem[] = [];
        fixture.componentInstance.MentionClicked.subscribe((item) => emitted.push(item));

        const parentClick = vi.fn();
        (fixture.nativeElement as HTMLElement).addEventListener('click', parentClick);

        const pill = (fixture.nativeElement as HTMLElement).querySelector('button.mj-comment-mention-pill') as HTMLButtonElement;
        pill.click();

        expect(emitted).toEqual([userMention]);
        expect(parentClick).not.toHaveBeenCalled();
    });

    it('renders non-clickable pill span when mention has no ID', () => {
        const noIdMention: CommentMentionItem = {
            Type: 'agent',
            ID: '',
            Name: 'Clio'
        };
        const fixture = createFixture(`Ping ${FormatCommentMentionWireToken(noIdMention)}`);
        const root = fixture.nativeElement as HTMLElement;

        expect(root.querySelectorAll('button.mj-comment-mention-pill')).toHaveLength(0);
        const spanPill = root.querySelector('span.mj-comment-mention-pill--agent');
        expect(spanPill).not.toBeNull();
        expect(spanPill?.textContent?.trim()).toBe('@Clio');
    });
});
