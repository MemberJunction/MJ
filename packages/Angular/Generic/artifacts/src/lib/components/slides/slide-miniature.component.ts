import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, Input, NgModule, NgZone,
  OnDestroy, OnInit, inject,
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import {
  BuildSlideRenderPlan, BuildSlideSceneStyles, GetSlideLogicalPage, RenderSlideSceneHtml,
  type SlideDeckSpec, type SlideRenderPlan, type SlideSpec,
} from '@memberjunction/artifacts-core';
import { CreateThumbnailVisibilityObserver, ObserveStage } from '@memberjunction/artifacts-core/dom';

export function EnsureSlideSceneStyles(doc: Document): void {
  if (doc.getElementById('mj-slide-scene-styles')) return;
  const style = doc.createElement('style');
  style.id = 'mj-slide-scene-styles';
  style.textContent = BuildSlideSceneStyles();
  doc.head.append(style);
}

interface VisibilityGroup {
  Observer: IntersectionObserver;
  Slots: Map<Element, (visible: boolean) => void>;
}

const rails = new WeakMap<HTMLElement, VisibilityGroup>();

function observeSlot(slot: HTMLElement, update: (visible: boolean) => void): () => void {
  const rail = slot.closest<HTMLElement>('[data-slide-rail]');
  if (!rail || !slot.ownerDocument.defaultView?.IntersectionObserver) {
    update(true);
    return () => {};
  }
  let group = rails.get(rail);
  if (!group) {
    const slots = new Map<Element, (visible: boolean) => void>();
    const observer = CreateThumbnailVisibilityObserver(rail, (el, visible) => slots.get(el)?.(visible));
    group = { Observer: observer, Slots: slots };
    rails.set(rail, group);
  }
  group.Slots.set(slot, update);
  group.Observer.observe(slot);
  return () => {
    group.Observer.unobserve(slot);
    group.Slots.delete(slot);
    if (!group.Slots.size) {
      group.Observer.disconnect();
      rails.delete(rail);
    }
  };
}

@Component({
  selector: 'mj-slide-miniature',
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-slide-miniature-frame" inert aria-hidden="true" [style.aspect-ratio]="Ratio">
      <div class="clip"><div class="mount" [innerHTML]="Scene"></div></div>
    </div>
  `,
  styles: [`
    :host { display: block; width: 100%; min-width: 0; }
    .mj-slide-miniature-frame {
      contain: strict; overflow: hidden; pointer-events: none; user-select: none;
      display: grid; place-items: center; width: 100%; border-radius: inherit;
    }
    .clip { position: relative; overflow: hidden; }
    .mount { transform-origin: top left; }
  `],
})
export class SlideMiniatureComponent implements OnInit, OnDestroy {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly sanitizer = inject(DomSanitizer);
  private readonly zone = inject(NgZone);
  private readonly cdr = inject(ChangeDetectorRef);
  private stopVisibility?: () => void;
  private stopScale?: () => void;
  private visible = false;
  private active = false;
  private initialized = false;
  private scope = '';
  private deck!: SlideDeckSpec;
  private width = 0;
  private cached?: { Slide: SlideSpec; Deck: SlideDeckSpec; Revision: number; Mode: string; Html: SafeHtml };

  @Input({ required: true }) public Slide!: SlideSpec;
  @Input({ required: true }) public set Deck(value: SlideDeckSpec) {
    this.deck = value;
    const page = GetSlideLogicalPage(value.AspectRatio);
    this.Ratio = `${page.Width} / ${page.Height}`;
    if (this.width !== page.Width) {
      this.width = page.Width;
      this.cached = undefined;
      this.updateScale(true);
    }
  }
  @Input() public set Active(active: boolean) {
    this.active = active;
    this.updateScale();
  }
  @Input() public set Scope(value: string) {
    if (this.scope !== value) this.cached = undefined;
    this.scope = value;
  }
  @Input() public Revision = 0;
  @Input() public Mode: 'thumbnail' | 'preview' = 'thumbnail';
  @Input() public PlanForSlide?: (slide: SlideSpec, deck: SlideDeckSpec, mode: 'thumbnail' | 'preview') => SlideRenderPlan;
  public Ratio = '';

  // One revision per tracked slide slot. Immutable deck changes cover theme, master, order
  // and slide edits. Projected results advance Revision without hashing transient FrozenAt values.
  public get Scene(): SafeHtml | null {
    if (!this.visible && !this.active) return null;
    const cached = this.cached;
    if (cached && cached.Slide === this.Slide && cached.Deck === this.deck &&
        cached.Revision === this.Revision && cached.Mode === this.Mode) return cached.Html;
    const plan = this.PlanForSlide?.(this.Slide, this.deck, this.Mode) ??
      BuildSlideRenderPlan(this.Slide, this.deck, { Mode: this.Mode, IncludeHiddenSlides: true });
    // The L0 serializer escapes text and validates URLs, colors and fonts. Angular's
    // general HTML sanitizer would strip the generated SVG and logical positions.
    const html = this.sanitizer.bypassSecurityTrustHtml(RenderSlideSceneHtml(plan, { Mode: this.Mode }));
    this.cached = { Slide: this.Slide, Deck: this.deck, Revision: this.Revision, Mode: this.Mode, Html: html };
    return html;
  }

  public ngOnInit(): void {
    EnsureSlideSceneStyles(this.element.ownerDocument);
    this.stopVisibility = this.zone.runOutsideAngular(() => observeSlot(this.element, visible => {
      if (this.visible === visible) return;
      this.visible = visible;
      this.updateScale();
      this.cdr.markForCheck();
    }));
    this.initialized = true;
    this.updateScale();
  }

  private updateScale(reset = false): void {
    if (!this.initialized) return;
    if (!this.active && !this.visible) {
      this.stopScale?.();
      this.stopScale = undefined;
      this.cached = undefined;
    } else if (reset || !this.stopScale) {
      this.bindScale();
    }
  }

  private bindScale(): void {
    this.stopScale?.();
    this.stopScale = undefined;
    const frame = this.element.querySelector<HTMLElement>('.mj-slide-miniature-frame');
    const clip = frame?.querySelector<HTMLElement>('.clip');
    const mount = clip?.querySelector<HTMLElement>('.mount');
    if (!frame || !clip || !mount || !frame.ownerDocument.defaultView?.ResizeObserver) return;
    this.stopScale = this.zone.runOutsideAngular(() =>
      ObserveStage(frame, clip, mount, GetSlideLogicalPage(this.deck.AspectRatio)));
  }

  public ngOnDestroy(): void {
    this.initialized = false;
    this.cached = undefined;
    this.stopVisibility?.();
    this.stopScale?.();
  }
}

@NgModule({ declarations: [SlideMiniatureComponent], exports: [SlideMiniatureComponent] })
export class SlideMiniatureModule {}
