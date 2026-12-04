import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { DEFAULT_ICON_ACCENT } from '@memberjunction/core-entities';
import type { AgentIconView } from './agent-icon-view';

/** Shows an agent icon: its logo, its Font Awesome icon on a color, or the MJ icon. */
@Component({
    selector: 'mj-messaging-bot-icon',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    @switch (View.Kind) {
      @case ('Image') {
        <img class="mbi" [src]="ImageSrc" alt="" [style.width.px]="Size" [style.height.px]="Size" />
      }
      @case ('FontAwesome') {
        <span class="mbi mbi-glyph" [style.background]="Background" [style.width.px]="Size" [style.height.px]="Size" aria-hidden="true">
          <i [class]="GlyphClass" [style.font-size.px]="Size * 0.5"></i>
        </span>
      }
      @default {
        @if (MJIconSrc) {
          <img class="mbi" [src]="MJIconSrc" alt="" [style.width.px]="Size" [style.height.px]="Size" />
        } @else {
          <span class="mbi mbi-glyph" [style.background]="Background" [style.width.px]="Size" [style.height.px]="Size"
            [style.font-size.px]="Size * 0.32" aria-hidden="true">MJ</span>
        }
      }
    }
    `,
    styles: [`
      :host { display: inline-flex; flex-shrink: 0; }
      .mbi { display: block; border-radius: var(--mj-radius-md); object-fit: contain; }
      .mbi-glyph {
        display: flex; align-items: center; justify-content: center;
        color: var(--mj-text-inverse); font-weight: var(--mj-font-bold); line-height: 1;
      }
    `],
})
export class MessagingBotIconComponent {
    /** The icon to show. */
    @Input() View: AgentIconView = { Kind: 'MJ', Background: DEFAULT_ICON_ACCENT };
    /** Width and height in pixels. */
    @Input() Size = 40;
    /** Image of the MJ icon. Without it, the MJ kind shows the text "MJ". */
    @Input() MJIconSrc: string | null = null;

    public get ImageSrc(): string | null {
        return this.View.Kind === 'Image' ? this.View.Src : null;
    }

    public get GlyphClass(): string | null {
        return this.View.Kind === 'FontAwesome' ? this.View.IconClass : null;
    }

    public get Background(): string | null {
        return this.View.Kind === 'Image' ? null : this.View.Background;
    }
}
