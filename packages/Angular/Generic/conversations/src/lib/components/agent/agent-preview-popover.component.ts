import { CommonModule, DOCUMENT } from '@angular/common';
import {
  AfterViewChecked,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import type { UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  ComputePopoverPosition,
  type RecordPreviewAnchorRect,
} from '@memberjunction/record-preview-core';
import { AgentPreviewDataService } from './agent-preview-data.service';
import type {
  AgentPreviewActionEvent,
  AgentPreviewSummary,
} from './agent-preview-popover.model';

const AGENT_PREVIEW_POPOVER_WIDTH_PX = 356; // Gives footer actions ("Configure Bindings" + "Agent Settings") breathing room without right-edge clipping
const AGENT_PREVIEW_VIEWPORT_MARGIN_PX = 12; // Matches ComputePopoverPosition viewport edge margin

/**
 * Reusable hover/focus preview card (`<mj-agent-preview-popover>`) for any `@Agent`
 * mention chip or agent avatar/header in Chat.
 *
 * Shows agent identity, status badge, concise 2-line description, live per-user
 * connected-account bindings with scope counts, and quick action buttons for
 * Configure Bindings and Agent Settings.
 */
@Component({
  standalone: true,
  selector: 'mj-agent-preview-popover',
  imports: [CommonModule, MJButtonDirective],
  templateUrl: './agent-preview-popover.component.html',
  styleUrls: ['./agent-preview-popover.component.css'],
  host: {
    'data-mj-ui-layer': 'L3A',
    'data-mj-ui-name': 'mj-agent-preview-popover',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgentPreviewPopoverComponent
  extends BaseAngularComponent
  implements AfterViewChecked, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly dataService = inject(AgentPreviewDataService);
  private readonly doc = inject(DOCUMENT);

  @ViewChild('cardEl') private cardEl?: ElementRef<HTMLDivElement>;

  private _visible = false;
  private _agentId: string | null = null;
  private _agentName: string | null = null;
  private _anchorRect: RecordPreviewAnchorRect | null = null;
  private _currentUser: UserInfo | null = null;
  private _summaryOverride: AgentPreviewSummary | null = null;
  private loadSeq = 0;
  private destroyed = false;
  private lastMeasuredHeight = 240; // Initial height estimate before card DOM is measured
  private keydownListener: ((event: KeyboardEvent) => void) | null = null;
  private resizeListener: (() => void) | null = null;

  public IsLoading = false;
  public LoadError: string | null = null;
  public Summary: AgentPreviewSummary | null = null;
  public AvatarImageFailed = false;
  public PopoverStyle: Record<string, string> = {};

  @Input()
  public get Visible(): boolean {
    return this._visible;
  }
  public set Visible(value: boolean) {
    if (this._visible === value) {
      return;
    }
    this._visible = value;
    if (value) {
      this.installGlobalListeners();
      this.updatePosition();
      void this.loadSummary();
    } else {
      this.loadSeq += 1;
      this.IsLoading = false;
      this.removeGlobalListeners();
      this.cdr.markForCheck();
    }
  }

  @Input()
  public get AgentID(): string | null {
    return this._agentId;
  }
  public set AgentID(value: string | null) {
    if (this._agentId === value) {
      return;
    }
    this._agentId = value;
    this.AvatarImageFailed = false;
    if (this._visible) {
      void this.loadSummary();
    }
  }

  @Input()
  public get AgentName(): string | null {
    return this._agentName;
  }
  public set AgentName(value: string | null) {
    if (this._agentName === value) {
      return;
    }
    this._agentName = value;
    this.cdr.markForCheck();
  }

  @Input()
  public get AnchorRect(): RecordPreviewAnchorRect | null {
    return this._anchorRect;
  }
  public set AnchorRect(value: RecordPreviewAnchorRect | null) {
    this._anchorRect = value;
    this.updatePosition();
    this.cdr.markForCheck();
  }

  @Input()
  public get CurrentUser(): UserInfo | null {
    return this._currentUser;
  }
  public set CurrentUser(value: UserInfo | null) {
    this._currentUser = value;
  }

  /** Optional pre-resolved summary for standalone embeds or deterministic unit tests. */
  @Input()
  public get SummaryOverride(): AgentPreviewSummary | null {
    return this._summaryOverride;
  }
  public set SummaryOverride(value: AgentPreviewSummary | null) {
    this._summaryOverride = value;
    if (value) {
      this.Summary = value;
      this.IsLoading = false;
      this.LoadError = null;
      this.cdr.markForCheck();
    }
  }

  @Output() public ConfigureAgentBindings = new EventEmitter<AgentPreviewActionEvent>();
  @Output() public OpenAgentRecord = new EventEmitter<AgentPreviewActionEvent>();
  @Output() public CloseRequested = new EventEmitter<void>();
  @Output() public MouseEnterCard = new EventEmitter<void>();
  @Output() public MouseLeaveCard = new EventEmitter<void>();
  @Output() public FocusEnterCard = new EventEmitter<void>();
  @Output() public FocusLeaveCard = new EventEmitter<void>();

  public get DisplayName(): string {
    return this.Summary?.Name || this._agentName?.trim() || 'AI Agent';
  }

  public get EffectiveLogoURL(): string | null {
    if (this.AvatarImageFailed) {
      return null;
    }
    return this.Summary?.LogoURL ?? null;
  }

  public get StatusBadgeClass(): string {
    const status = (this.Summary?.Status ?? '').toLowerCase();
    if (status === 'active') {
      return 'agent-preview-status--active';
    }
    if (status === 'disabled' || status === 'inactive') {
      return 'agent-preview-status--inactive';
    }
    return 'agent-preview-status--pending';
  }

  public ngAfterViewChecked(): void {
    if (!this._visible || !this._anchorRect) {
      return;
    }
    const el = this.cardEl?.nativeElement;
    if (!el || !el.scrollHeight) {
      return;
    }
    const measured = el.scrollHeight + el.offsetHeight - el.clientHeight;
    if (measured > 0 && Math.abs(measured - this.lastMeasuredHeight) > 4) {
      this.lastMeasuredHeight = measured;
      this.updatePosition();
      this.cdr.markForCheck();
    }
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.loadSeq += 1;
    this.removeGlobalListeners();
  }

  public OnCardMouseEnter(): void {
    this.MouseEnterCard.emit();
  }

  public OnCardMouseLeave(): void {
    this.MouseLeaveCard.emit();
  }

  public OnCardFocusIn(): void {
    this.FocusEnterCard.emit();
  }

  public OnCardFocusOut(event: FocusEvent): void {
    const nextTarget = event.relatedTarget as Node | null;
    const card = this.cardEl?.nativeElement;
    if (nextTarget && card && card.contains(nextTarget)) {
      return;
    }
    this.FocusLeaveCard.emit();
  }

  public OnConfigureBindingsClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const agentId = this.Summary?.AgentID ?? this._agentId;
    if (!agentId) {
      return;
    }
    this.ConfigureAgentBindings.emit({
      AgentID: agentId,
      AgentName: this.DisplayName,
    });
  }

  public OnOpenAgentClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const agentId = this.Summary?.AgentID ?? this._agentId;
    if (!agentId) {
      return;
    }
    this.OpenAgentRecord.emit({
      AgentID: agentId,
      AgentName: this.DisplayName,
    });
  }

  public OnAvatarImageError(): void {
    this.AvatarImageFailed = true;
    this.cdr.markForCheck();
  }

  public ContainsNode(node: Node | null): boolean {
    if (!node) {
      return false;
    }
    return Boolean(this.cardEl?.nativeElement?.contains(node));
  }

  private async loadSummary(): Promise<void> {
    if (this._summaryOverride) {
      this.Summary = this._summaryOverride;
      this.IsLoading = false;
      this.LoadError = null;
      this.cdr.markForCheck();
      return;
    }

    const agentId = this._agentId?.trim();
    if (!agentId) {
      this.Summary = null;
      this.IsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    const seq = ++this.loadSeq;
    this.LoadError = null;
    this.Summary = this.dataService.GetOptimisticSummary({
      AgentID: agentId,
      FallbackName: this._agentName,
      CurrentUser: this._currentUser,
      Provider: this.Provider,
    });
    this.IsLoading = true;
    this.cdr.markForCheck();

    try {
      const loaded = await this.dataService.LoadAgentPreview({
        AgentID: agentId,
        FallbackName: this._agentName,
        CurrentUser: this._currentUser,
        Provider: this.Provider,
      });
      if (this.destroyed || seq !== this.loadSeq) {
        return;
      }
      this.Summary = loaded;
    } catch (error) {
      if (this.destroyed || seq !== this.loadSeq) {
        return;
      }
      this.LoadError = error instanceof Error ? error.message : 'Unable to load agent bindings.';
    } finally {
      if (!this.destroyed && seq === this.loadSeq) {
        this.IsLoading = false;
        this.updatePosition();
        this.cdr.markForCheck();
      }
    }
  }

  private updatePosition(): void {
    const win = this.doc?.defaultView;
    if (!this._anchorRect || !win) {
      return;
    }
    const { Style } = ComputePopoverPosition(
      this._anchorRect,
      win.innerWidth,
      win.innerHeight,
      this.lastMeasuredHeight
    );
    const margin = Math.min(AGENT_PREVIEW_VIEWPORT_MARGIN_PX, win.innerWidth / 4, win.innerHeight / 4);
    const width = Math.min(AGENT_PREVIEW_POPOVER_WIDTH_PX, win.innerWidth - margin * 2);
    const left = Math.max(margin, Math.min(this._anchorRect.left, win.innerWidth - width - margin));
    this.PopoverStyle = {
      ...Style,
      left: `${left}px`,
      width: `${width}px`,
    };
  }

  private installGlobalListeners(): void {
    if (!this.keydownListener && this.doc) {
      this.keydownListener = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || !this._visible || event.defaultPrevented) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        this.CloseRequested.emit();
      };
      this.doc.addEventListener('keydown', this.keydownListener, true);
    }
    const win = this.doc?.defaultView;
    if (!this.resizeListener && win) {
      this.resizeListener = () => {
        this.updatePosition();
        this.cdr.markForCheck();
      };
      win.addEventListener('resize', this.resizeListener);
    }
  }

  private removeGlobalListeners(): void {
    if (this.keydownListener && this.doc) {
      this.doc.removeEventListener('keydown', this.keydownListener, true);
      this.keydownListener = null;
    }
    const win = this.doc?.defaultView;
    if (this.resizeListener && win) {
      win.removeEventListener('resize', this.resizeListener);
      this.resizeListener = null;
    }
  }
}
