import {
  ChangeDetectionStrategy,
  Component,
  ComponentRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
  ViewContainerRef,
} from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type { ProjectContentItem } from '@memberjunction/core-entities';
import { Subscription } from 'rxjs';
import { BaseProjectItemCard, ResolveCustomProjectItemCard } from './base-project-item-card';

/**
 * Renders a single linked/FK item inside a Cross-App Project Hub.
 *
 * Automatically resolves an optional downstream plugin card registered via
 * `@RegisterClass(BaseProjectItemCard, '<EntityName>')`; when none is registered,
 * renders the default MemberJunction Inbox-styled item card.
 */
@Component({
  standalone: false,
  selector: 'mj-project-item-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-container #customHost></ng-container>
    @if (!HasCustomCard && Item) {
      <article
        class="mj-pih-card"
        [class.mj-pih-card--pinned]="Item.IsPinned"
        tabindex="0"
        role="button"
        [attr.aria-label]="'Open ' + Item.DisplayTitle"
        (click)="OnOpenClick()"
        (keydown.enter)="OnOpenClick()"
        (keydown.space)="$event.preventDefault(); OnOpenClick()">
        <div class="mj-pih-top">
          <div class="mj-pih-icon" aria-hidden="true">
            <i [class]="Item.EntityIcon || 'fa-solid fa-cube'"></i>
          </div>
          <div class="mj-pih-title-wrap">
            <span class="mj-pih-title" [title]="Item.DisplayTitle">{{ Item.DisplayTitle }}</span>
          </div>
          <div class="mj-pih-actions" (click)="$event.stopPropagation()">
            @if (CanEdit && Item.LinkSource === 'record-link' && Item.LinkID) {
              <button
                type="button"
                class="mj-pih-icon-btn"
                [class.mj-pih-icon-btn--active]="Item.IsPinned"
                [title]="Item.IsPinned ? 'Unpin from overview' : 'Pin to overview'"
                [attr.aria-label]="Item.IsPinned ? 'Unpin from overview' : 'Pin to overview'"
                (click)="OnPinClick()">
                <i class="fa-solid fa-thumbtack" aria-hidden="true"></i>
              </button>
              <button
                type="button"
                class="mj-pih-icon-btn"
                title="Unlink from project"
                aria-label="Unlink from project"
                (click)="OnUnlinkClick()">
                <i class="fa-solid fa-link-slash" aria-hidden="true"></i>
              </button>
            }
            <button
              type="button"
              class="mj-pih-icon-btn"
              title="Open record"
              aria-label="Open record"
              (click)="OnOpenClick()">
              <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
            </button>
          </div>
        </div>
        <div class="mj-pih-meta">
          <span class="mj-pih-entity">{{ Item.EntityDisplayName || Item.EntityName }}</span>
          @if (Item.LinkTypeName) {
            <span class="mj-pih-dot" aria-hidden="true">·</span>
            <span class="mj-pih-linktype">
              @if (Item.LinkTypeIcon) {
                <i [class]="Item.LinkTypeIcon" aria-hidden="true"></i>
              }
              {{ Item.LinkTypeName }}
            </span>
          }
          @if (Item.LinkSource === 'direct-fk') {
            <span class="mj-pih-dot" aria-hidden="true">·</span>
            <span class="mj-pih-direct">Direct</span>
          }
          @if (Item.ApplicationName && Item.CoreSection === 'other') {
            <span class="mj-pih-dot" aria-hidden="true">·</span>
            <span class="mj-pih-app">{{ Item.ApplicationName }}</span>
          }
        </div>
        @if (Item.Notes) {
          <p class="mj-pih-notes">{{ Item.Notes }}</p>
        }
      </article>
    }
  `,
  styles: [`
    .mj-pih-card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 13px 15px;
      border-radius: var(--mj-radius-md, 10px);
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-subtle);
      cursor: pointer;
      transition: background 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
    }
    .mj-pih-card:hover,
    .mj-pih-card:focus-visible {
      background: var(--mj-bg-surface-hover);
      border-color: var(--mj-border-strong);
      box-shadow: var(--mj-shadow-sm);
      outline: none;
    }
    .mj-pih-card--pinned {
      border-left: 3px solid var(--mj-brand-primary);
    }
    .mj-pih-top {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .mj-pih-icon {
      width: 30px;
      height: 30px;
      border-radius: var(--mj-radius-sm, 8px);
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-brand-primary);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      flex-shrink: 0;
    }
    .mj-pih-title-wrap {
      flex: 1;
      min-width: 0;
    }
    .mj-pih-title {
      display: block;
      font-size: 13.5px;
      font-weight: 600;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mj-pih-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px;
      font-size: 12px;
      color: var(--mj-text-muted);
    }
    .mj-pih-linktype {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
      font-size: 11px;
      font-weight: 500;
    }
    .mj-pih-direct {
      font-size: 11px;
      color: var(--mj-status-info-text);
    }
    .mj-pih-notes {
      margin: 0;
      font-size: 12.25px;
      color: var(--mj-text-secondary);
      line-height: 1.45;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .mj-pih-actions {
      display: flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }
    .mj-pih-icon-btn {
      width: 26px;
      height: 26px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: none;
      border-radius: var(--mj-radius-sm, 6px);
      background: transparent;
      color: var(--mj-text-muted);
      font-size: 12px;
      cursor: pointer;
      transition: background 120ms ease, color 120ms ease;
    }
    .mj-pih-icon-btn:hover {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-primary);
    }
    .mj-pih-icon-btn--active {
      color: var(--mj-brand-primary);
    }

    @media (max-width: 640px) {
      .mj-pih-card {
        padding: 12px;
      }
      .mj-pih-icon-btn {
        min-width: 34px;
        min-height: 34px;
      }
    }
  `],
})
export class ProjectItemCardHostComponent implements OnChanges, OnDestroy {
  @ViewChild('customHost', { read: ViewContainerRef, static: true })
  private customHost!: ViewContainerRef;

  @Input() public Item!: ProjectContentItem;
  @Input() public CanEdit = false;
  @Input() public Provider?: IMetadataProvider | null;

  @Output() public OpenRequested = new EventEmitter<ProjectContentItem>();
  @Output() public UnlinkRequested = new EventEmitter<ProjectContentItem>();
  @Output() public PinToggled = new EventEmitter<ProjectContentItem>();

  public HasCustomCard = false;

  private componentRef: ComponentRef<BaseProjectItemCard> | null = null;
  private subs: Subscription[] = [];

  public ngOnChanges(_changes: SimpleChanges): void {
    this.syncRenderer();
  }

  public ngOnDestroy(): void {
    this.destroyCustomCard();
  }

  public OnOpenClick(): void {
    if (this.Item) {
      this.OpenRequested.emit(this.Item);
    }
  }

  public OnUnlinkClick(): void {
    if (this.Item) {
      this.UnlinkRequested.emit(this.Item);
    }
  }

  public OnPinClick(): void {
    if (this.Item) {
      this.PinToggled.emit(this.Item);
    }
  }

  private syncRenderer(): void {
    this.destroyCustomCard();
    if (!this.Item || !this.customHost) {
      this.HasCustomCard = false;
      return;
    }
    const customCtor = ResolveCustomProjectItemCard(this.Item.EntityName);
    if (!customCtor) {
      this.HasCustomCard = false;
      return;
    }
    this.HasCustomCard = true;
    const ref = this.customHost.createComponent(customCtor);
    ref.instance.Item = this.Item;
    ref.instance.CanEdit = this.CanEdit;
    ref.instance.Provider = this.Provider;
    this.subs.push(
      ref.instance.OpenRequested.subscribe((item) => this.OpenRequested.emit(item)),
      ref.instance.UnlinkRequested.subscribe((item) => this.UnlinkRequested.emit(item)),
      ref.instance.PinToggled.subscribe((item) => this.PinToggled.emit(item)),
    );
    ref.changeDetectorRef.markForCheck();
    this.componentRef = ref;
  }

  private destroyCustomCard(): void {
    for (const sub of this.subs) {
      sub.unsubscribe();
    }
    this.subs = [];
    if (this.componentRef) {
      this.componentRef.destroy();
      this.componentRef = null;
    }
    this.customHost?.clear();
  }
}
