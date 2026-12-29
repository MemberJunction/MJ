import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    CommentMentionItem,
    CommentMessageSegment,
    ParseCommentMentionTokens
} from './comment-mention-tokens';

/**
 * Reusable L2 renderer for comment message text containing canonical
 * `@{"type":"user"|"agent","id":"...","name":"..."}` mention tokens.
 *
 * Renders interactive `@Agent` and `@User` pills using semantic `--mj-*` tokens.
 */
@Component({
    standalone: true,
    selector: 'mj-comment-mention-text',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <span class="mj-comment-mention-text">
            @for (seg of Segments; track $index) {
                @if (seg.Kind === 'mention') {
                    @if (seg.Mention.ID) {
                        <button
                            type="button"
                            class="mj-comment-mention-pill mj-comment-mention-pill--clickable"
                            [class.mj-comment-mention-pill--agent]="seg.Mention.Type === 'agent'"
                            [class.mj-comment-mention-pill--user]="seg.Mention.Type === 'user'"
                            [title]="'Open ' + seg.Mention.Name + ' (' + (seg.Mention.Type === 'agent' ? 'AI Agent' : 'Person') + ')'"
                            (click)="OnMentionClick(seg.Mention, $event)">
                            <i [class]="seg.Mention.Type === 'agent' ? 'fa-solid fa-wand-magic-sparkles' : 'fa-solid fa-user'" aria-hidden="true"></i>
                            <span>&#64;{{ seg.Mention.Name }}</span>
                        </button>
                    } @else {
                        <span
                            class="mj-comment-mention-pill"
                            [class.mj-comment-mention-pill--agent]="seg.Mention.Type === 'agent'"
                            [class.mj-comment-mention-pill--user]="seg.Mention.Type === 'user'">
                            <i [class]="seg.Mention.Type === 'agent' ? 'fa-solid fa-wand-magic-sparkles' : 'fa-solid fa-user'" aria-hidden="true"></i>
                            <span>&#64;{{ seg.Mention.Name }}</span>
                        </span>
                    }
                } @else {
                    <span class="mj-comment-mention-text__plain">{{ seg.Text }}</span>
                }
            }
        </span>
    `,
    styles: [`
        :host {
            display: inline;
        }
        .mj-comment-mention-text {
            white-space: pre-wrap;
            word-break: break-word;
            color: var(--mj-text-primary);
        }
        .mj-comment-mention-text__plain {
            white-space: pre-wrap;
        }
        .mj-comment-mention-pill {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 1px 7px;
            margin: 0 1px;
            border-radius: var(--mj-radius-full, 9999px);
            font-family: inherit;
            font-size: 12px;
            font-weight: 600;
            line-height: 1.35;
            vertical-align: baseline;
            transition: background-color 140ms ease, border-color 140ms ease;
        }
        .mj-comment-mention-pill i {
            font-size: 10px;
            opacity: 0.9;
        }
        .mj-comment-mention-pill--agent {
            border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 34%, var(--mj-border-subtle));
            background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
        }
        .mj-comment-mention-pill--user {
            border: 1px solid color-mix(in srgb, var(--mj-text-link) 28%, var(--mj-border-subtle));
            background: color-mix(in srgb, var(--mj-text-link) 10%, var(--mj-bg-surface));
            color: var(--mj-text-link);
        }
        .mj-comment-mention-pill--clickable {
            cursor: pointer;
        }
        .mj-comment-mention-pill--agent.mj-comment-mention-pill--clickable:hover {
            background: color-mix(in srgb, var(--mj-brand-primary) 20%, var(--mj-bg-surface-hover));
            border-color: var(--mj-brand-primary);
        }
        .mj-comment-mention-pill--user.mj-comment-mention-pill--clickable:hover {
            background: color-mix(in srgb, var(--mj-text-link) 18%, var(--mj-bg-surface-hover));
            border-color: var(--mj-text-link);
        }
        .mj-comment-mention-pill--clickable:focus-visible {
            outline: 2px solid var(--mj-border-focus);
            outline-offset: 1px;
        }
    `]
})
export class CommentMentionTextComponent extends BaseAngularComponent {
    private _text = '';
    private _segments: CommentMessageSegment[] = [];

    @Input()
    public set Text(value: string) {
        const next = value ?? '';
        if (next === this._text) {
            return;
        }
        this._text = next;
        this._segments = ParseCommentMentionTokens(next);
    }
    public get Text(): string {
        return this._text;
    }

    @Output() public MentionClicked = new EventEmitter<CommentMentionItem>();

    public get Segments(): readonly CommentMessageSegment[] {
        return this._segments;
    }

    public OnMentionClick(mention: CommentMentionItem, event: MouseEvent): void {
        event.stopPropagation();
        this.MentionClicked.emit(mention);
    }
}
