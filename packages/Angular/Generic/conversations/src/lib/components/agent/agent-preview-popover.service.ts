import { DOCUMENT } from '@angular/common';
import {
  ApplicationRef,
  ComponentRef,
  EnvironmentInjector,
  Injectable,
  OnDestroy,
  createComponent,
  inject,
} from '@angular/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  RecordPreviewHoverIntentMachine,
  type RecordPreviewAnchorRect,
} from '@memberjunction/record-preview-core';
import type { Subscription } from 'rxjs';
import { AgentPreviewPopoverComponent } from './agent-preview-popover.component';
import {
  AGENT_PREVIEW_HOVER_CLOSE_DELAY_MS,
  AGENT_PREVIEW_HOVER_OPEN_DELAY_MS,
  type AgentPreviewActionEvent,
  type AgentPreviewSummary,
} from './agent-preview-popover.model';

/** Request payload to open the shared body-mounted `<mj-agent-preview-popover>` overlay. */
export interface AgentPreviewOpenRequest {
  SourceID: string;
  AgentID: string;
  AgentName?: string | null;
  AnchorElement?: HTMLElement | null;
  AnchorRect?: RecordPreviewAnchorRect | null;
  CurrentUser?: UserInfo | null;
  Provider?: IMetadataProvider | null;
  /** Optional pre-resolved summary (used in standalone hosts or tests). */
  SummaryOverride?: AgentPreviewSummary | null;
  /** Hover-intent delay in ms before opening (defaults to `180ms`; pass `0` for keyboard focus). */
  HoverDelayMs?: number;
  OnConfigureBindings?: (event: AgentPreviewActionEvent) => void;
  OnOpenAgent?: (event: AgentPreviewActionEvent) => void;
}

/**
 * Root-scoped singleton service managing one body-mounted `<mj-agent-preview-popover>`
 * overlay across chat surfaces.
 *
 * Uses `RecordPreviewHoverIntentMachine` with a `180ms` hover-open delay and a `250ms`
 * hover-close grace window that cancels immediately when the pointer or keyboard focus
 * enters the card, preventing the hover-gap disappearing bug.
 */
@Injectable({ providedIn: 'root' })
export class AgentPreviewPopoverService implements OnDestroy {
  private readonly appRef = inject(ApplicationRef);
  private readonly envInjector = inject(EnvironmentInjector);
  private readonly doc = inject(DOCUMENT);

  private popoverRef: ComponentRef<AgentPreviewPopoverComponent> | null = null;
  private popoverSubs: Subscription[] = [];
  private activeRequest: AgentPreviewOpenRequest | null = null;
  private docMouseDownListener: ((event: MouseEvent) => void) | null = null;

  private readonly intent = new RecordPreviewHoverIntentMachine<AgentPreviewOpenRequest>({
    HoverDelayMs: AGENT_PREVIEW_HOVER_OPEN_DELAY_MS,
    CloseDelayMs: AGENT_PREVIEW_HOVER_CLOSE_DELAY_MS,
    OnOpen: (request) => this.openNow(request),
    OnClose: () => this.hidePopover(),
  });

  public get ActiveSourceID(): string | null {
    return this.intent.ActiveSourceID;
  }

  public get IsVisible(): boolean {
    return Boolean(this.popoverRef?.instance?.Visible);
  }

  /** Schedules opening the agent hover preview card after `HoverDelayMs` (default `180ms`). */
  public RequestOpen(request: AgentPreviewOpenRequest): void {
    this.intent.RequestOpen(request);
  }

  /**
   * Schedules closing the preview card after `delayMs` (default `250ms`).
   * Moving the mouse or keyboard focus into the card immediately cancels this timer.
   */
  public RequestClose(sourceId?: string, delayMs: number = AGENT_PREVIEW_HOVER_CLOSE_DELAY_MS): void {
    this.intent.RequestClose(sourceId, delayMs);
  }

  /** Cancels any pending close timer (e.g. when pointer/focus returns to trigger or enters card). */
  public CancelClose(): void {
    this.intent.CancelClose();
  }

  /** Immediately dismisses the agent preview card and cancels pending open/close timers. */
  public CloseImmediately(sourceId?: string): void {
    this.intent.CloseImmediately(sourceId);
  }

  public ngOnDestroy(): void {
    this.intent.Destroy();
    this.removeDocumentListener();
    this.destroyPopoverRef();
  }

  private openNow(request: AgentPreviewOpenRequest): void {
    const anchorRect = this.resolveAnchorRect(request);
    if (!anchorRect) {
      this.CloseImmediately();
      return;
    }

    const ref = this.ensurePopoverComponent();
    this.activeRequest = request;

    const inst = ref.instance;
    inst.Visible = false;
    inst.Provider = request.Provider ?? null;
    inst.CurrentUser = request.CurrentUser ?? null;
    inst.SummaryOverride = request.SummaryOverride ?? null;
    inst.AgentName = request.AgentName ?? null;
    inst.AgentID = request.AgentID;
    inst.AnchorRect = anchorRect;
    inst.Visible = true;
    ref.changeDetectorRef.detectChanges();
  }

  private hidePopover(): void {
    this.activeRequest = null;
    if (this.popoverRef) {
      this.popoverRef.instance.Visible = false;
      this.popoverRef.changeDetectorRef.detectChanges();
    }
  }

  private resolveAnchorRect(request: AgentPreviewOpenRequest): RecordPreviewAnchorRect | null {
    if (request.AnchorElement && typeof request.AnchorElement.getBoundingClientRect === 'function') {
      if (!request.AnchorElement.isConnected) {
        return request.AnchorRect ?? null;
      }
      return request.AnchorElement.getBoundingClientRect();
    }
    return request.AnchorRect ?? null;
  }

  private ensurePopoverComponent(): ComponentRef<AgentPreviewPopoverComponent> {
    if (this.popoverRef) {
      return this.popoverRef;
    }

    const ref = createComponent(AgentPreviewPopoverComponent, {
      environmentInjector: this.envInjector,
    });
    this.appRef.attachView(ref.hostView);
    const domElem: HTMLElement = ref.location.nativeElement;
    if (domElem && this.doc?.body) {
      this.doc.body.appendChild(domElem);
    }

    this.popoverSubs.push(
      ref.instance.CloseRequested.subscribe(() => {
        const trigger = this.activeRequest?.AnchorElement;
        const focusWasInside = Boolean(
          this.doc?.activeElement && ref.instance.ContainsNode(this.doc.activeElement)
        );
        this.CloseImmediately();
        if (focusWasInside && trigger && trigger.isConnected) {
          trigger.focus({ preventScroll: true });
        }
      }),
      ref.instance.MouseEnterCard.subscribe(() => this.intent.CancelClose()),
      ref.instance.MouseLeaveCard.subscribe(() => this.RequestClose()),
      ref.instance.FocusEnterCard.subscribe(() => this.intent.CancelClose()),
      ref.instance.FocusLeaveCard.subscribe(() => this.RequestClose()),
      ref.instance.ConfigureAgentBindings.subscribe((event: AgentPreviewActionEvent) => {
        const req = this.activeRequest;
        this.CloseImmediately();
        req?.OnConfigureBindings?.(event);
      }),
      ref.instance.OpenAgentRecord.subscribe((event: AgentPreviewActionEvent) => {
        const req = this.activeRequest;
        this.CloseImmediately();
        req?.OnOpenAgent?.(event);
      })
    );

    this.installDocumentListener();
    this.popoverRef = ref;
    return ref;
  }

  private installDocumentListener(): void {
    if (this.docMouseDownListener || !this.doc) {
      return;
    }
    this.docMouseDownListener = (event: MouseEvent) => {
      if (!this.popoverRef?.instance?.Visible) {
        return;
      }
      const target = event.target as Node | null;
      if (this.popoverRef.instance.ContainsNode(target)) {
        return;
      }
      if (target && this.activeRequest?.AnchorElement?.contains(target)) {
        return;
      }
      this.CloseImmediately();
    };
    this.doc.addEventListener('mousedown', this.docMouseDownListener, true);
  }

  private removeDocumentListener(): void {
    if (this.docMouseDownListener && this.doc) {
      this.doc.removeEventListener('mousedown', this.docMouseDownListener, true);
      this.docMouseDownListener = null;
    }
  }

  private destroyPopoverRef(): void {
    for (const sub of this.popoverSubs) {
      sub.unsubscribe();
    }
    this.popoverSubs = [];
    if (this.popoverRef) {
      if (!this.popoverRef.hostView.destroyed) {
        this.appRef.detachView(this.popoverRef.hostView);
      }
      const host: HTMLElement = this.popoverRef.location.nativeElement;
      this.popoverRef.destroy();
      host.remove();
      this.popoverRef = null;
    }
  }
}
