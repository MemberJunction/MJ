import {
    ApplicationRef,
    ComponentRef,
    EnvironmentInjector,
    Injectable,
    OnDestroy,
    Type,
    createComponent,
    inject
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { CompositeKey, IMetadataProvider, Metadata } from '@memberjunction/core';
import { RecordPreviewHoverIntentMachine } from '@memberjunction/record-preview-core';
import { Subscription } from 'rxjs';
import { FormNavigationEvent } from '../types/navigation-events';
import {
    BeforeRecordPreviewSaveEventArgs,
    MjRecordPreviewPopoverComponent,
    RecordPreviewAnchorRect,
    RecordPreviewUpdatedEvent,
    ResolveRecordPreviewPopoverType
} from './record-preview-popover.component';

/**
 * Request payload to open the shared body-mounted `<mj-record-preview-popover>` overlay.
 */
export interface RecordPreviewOpenRequest {
    /** Unique identifier of the requesting directive/component instance. */
    SourceID: string;
    /** Target entity name. */
    EntityName: string;
    /** Target record primary key. */
    PrimaryKey: CompositeKey;
    /** Optional raw record ID string. */
    RecordID?: string | null;
    /** Optional pre-resolved display name for the target record. */
    DisplayName?: string | null;
    /** DOM element anchoring the popover; its live `getBoundingClientRect()` is read when opening. */
    AnchorElement?: HTMLElement | null;
    /** Explicit viewport anchor rectangle (used when `AnchorElement` is not provided). */
    AnchorRect?: RecordPreviewAnchorRect | null;
    /** Optional metadata provider override. */
    Provider?: IMetadataProvider | null;
    /** Hover intent delay in milliseconds before opening (defaults to `260`). */
    HoverDelayMs?: number;
    /** Callback invoked when the user clicks the record title or New Tab inside the popover. */
    OnNavigate?: (event: FormNavigationEvent) => void;
    /** Optional cancellable callback invoked before inline Quick Edit saves changes inside the popover. */
    OnBeforeRecordSave?: (event: BeforeRecordPreviewSaveEventArgs) => void;
    /** Callback invoked when the user saves inline Quick Edit changes inside the popover. */
    OnRecordUpdated?: (event: RecordPreviewUpdatedEvent) => void;
}

interface PendingSave {
    Before: BeforeRecordPreviewSaveEventArgs;
    Request: RecordPreviewOpenRequest;
}

/**
 * Root-scoped singleton service that manages a single body-mounted `<mj-record-preview-popover>`
 * overlay across the entire application.
 *
 * ### Runtime Pluggability via `MJGlobal.Instance.ClassFactory`
 * Before mounting or reusing the overlay component for a target entity, `MjRecordPreviewPopoverService`
 * calls {@link ResolveRecordPreviewPopoverType} to look up any registered subclass of
 * {@link MjRecordPreviewPopoverComponent} in `MJGlobal.Instance.ClassFactory`:
 * - Entity-specific subclass: `@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ_BizApps_Common: People')`
 * - Schema/wildcard subclass: `@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ_BizApps_Common:*')`
 * - Global replacement subclass: `@RegisterClass(MjRecordPreviewPopoverComponent)`
 *
 * When a different subclass is registered for the hovered entity, the service transparently swaps
 * the mounted component instance while reusing the same instance when the resolved class is unchanged.
 */
@Injectable({ providedIn: 'root' })
export class MjRecordPreviewPopoverService implements OnDestroy {
    private static _fallbackNavigationHandler: ((event: FormNavigationEvent) => void) | null = null;

    /**
     * Optional application-level fallback handler for `FormNavigationEvent`s emitted by
     * `[mjRecordLink]` or `<mj-record-preview-popover>` when used outside a form container
     * without an explicit `(Navigate)` listener.
     */
    public static get FallbackNavigationHandler(): ((event: FormNavigationEvent) => void) | null {
        return MjRecordPreviewPopoverService._fallbackNavigationHandler;
    }
    public static set FallbackNavigationHandler(handler: ((event: FormNavigationEvent) => void) | null) {
        MjRecordPreviewPopoverService._fallbackNavigationHandler = handler;
    }

    private readonly appRef = inject(ApplicationRef);
    private readonly envInjector = inject(EnvironmentInjector);
    private readonly doc = inject(DOCUMENT);

    private popoverRef: ComponentRef<MjRecordPreviewPopoverComponent> | null = null;
    private currentPopoverType: Type<MjRecordPreviewPopoverComponent> | null = null;
    private popoverSubs: Subscription[] = [];
    private activeRequest: RecordPreviewOpenRequest | null = null;
    private readonly pendingSaveRequests = new Map<string, PendingSave[]>();
    private readonly intent = new RecordPreviewHoverIntentMachine<RecordPreviewOpenRequest>({
        OnOpen: request => this.openNow(request),
        OnClose: () => this.hidePopover(),
        IsLocked: () => Boolean(this.popoverRef?.instance.IsEditing || this.popoverRef?.instance.IsSavingEdit)
    });
    private docMouseDownListener: ((event: MouseEvent) => void) | null = null;

    /** ID of the source directive/component currently showing or waiting to show the popover. */
    public get ActiveSourceID(): string | null {
        return this.intent.ActiveSourceID;
    }

    /** True when the singleton popover is currently visible. */
    public get IsVisible(): boolean {
        return Boolean(this.popoverRef?.instance?.Visible);
    }

    /** Returns the currently mounted popover component class (or null if not yet mounted). */
    public get ActiveComponentType(): Type<MjRecordPreviewPopoverComponent> | null {
        return this.currentPopoverType;
    }

    /**
     * Resolves the runtime component type for the given entity via `MJGlobal.Instance.ClassFactory`.
     */
    public ResolvePopoverComponentType(
        entityName?: string | null,
        provider?: IMetadataProvider | null
    ): Type<MjRecordPreviewPopoverComponent> {
        const md = provider ?? Metadata.Provider;
        const entityInfo = entityName && md ? md.EntityByName(entityName) : undefined;
        return ResolveRecordPreviewPopoverType(entityName, entityInfo?.SchemaName);
    }

    /**
     * Schedules opening the record preview popover after the hover-intent delay (default `260ms`).
     */
    public RequestOpen(request: RecordPreviewOpenRequest): void {
        this.intent.RequestOpen(request);
    }

    /**
     * Schedules closing the record preview popover after a short grace period (default `180ms`)
     * so the pointer can travel from the link into the popover card.
     */
    public RequestClose(sourceId?: string, delayMs?: number): void {
        this.intent.RequestClose(sourceId, delayMs);
    }

    /**
     * Immediately hides the record preview popover and cancels any pending hover timers.
     */
    public CloseImmediately(sourceId?: string): void {
        this.intent.CloseImmediately(sourceId);
    }

    private hidePopover(): void {
        this.activeRequest = null;
        if (this.popoverRef) {
            this.popoverRef.instance.Visible = false;
            this.popoverRef.changeDetectorRef.detectChanges();
        }
    }

    public ngOnDestroy(): void {
        this.intent.Destroy();
        this.removeDocumentListener();
        this.destroyPopoverRef();
    }

    private destroyPopoverRef(): void {
        this.pendingSaveRequests.clear();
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
        this.currentPopoverType = null;
    }

    private openNow(request: RecordPreviewOpenRequest): void {
        const anchorRect = this.resolveAnchorRect(request);
        if (!anchorRect) {
            this.CloseImmediately();
            return;
        }

        const ref = this.ensurePopoverComponent(request.EntityName, request.Provider);
        this.activeRequest = request;

        const inst = ref.instance;
        // Apply the complete target before loading so reused overlays never fetch a mixed key.
        inst.Visible = false;
        inst.Provider = request.Provider ?? null;
        inst.EntityName = request.EntityName;
        inst.RecordID = request.RecordID ?? null;
        inst.PrimaryKey = request.PrimaryKey;
        inst.DisplayName = request.DisplayName ?? null;
        inst.AnchorRect = anchorRect;
        inst.Visible = true;
        ref.changeDetectorRef.detectChanges();
    }

    private resolveAnchorRect(request: RecordPreviewOpenRequest): RecordPreviewAnchorRect | null {
        if (request.AnchorElement && typeof request.AnchorElement.getBoundingClientRect === 'function') {
            if (!request.AnchorElement.isConnected) {
                return request.AnchorRect ?? null;
            }
            return request.AnchorElement.getBoundingClientRect();
        }
        return request.AnchorRect ?? null;
    }

    private ensurePopoverComponent(
        entityName?: string | null,
        provider?: IMetadataProvider | null
    ): ComponentRef<MjRecordPreviewPopoverComponent> {
        const resolvedType = this.ResolvePopoverComponentType(entityName, provider);
        if (this.popoverRef && this.currentPopoverType === resolvedType) {
            return this.popoverRef;
        }

        if (this.popoverRef) {
            this.destroyPopoverRef();
        }

        const ref = createComponent(resolvedType, {
            environmentInjector: this.envInjector
        });
        this.currentPopoverType = resolvedType;
        this.appRef.attachView(ref.hostView);
        const domElem: HTMLElement = ref.location.nativeElement;
        if (domElem && this.doc?.body) {
            this.doc.body.appendChild(domElem);
        }

        this.popoverSubs.push(
            ref.instance.CloseRequested.subscribe(() => this.CloseImmediately()),
            ref.instance.MouseEnterCard.subscribe(() => {
                this.intent.CancelClose();
            }),
            ref.instance.MouseLeaveCard.subscribe(() => {
                this.RequestClose();
            }),
            ref.instance.Navigate.subscribe((navEvent: FormNavigationEvent) => {
                const req = this.activeRequest;
                this.CloseImmediately();
                if (req?.OnNavigate) {
                    req.OnNavigate(navEvent);
                } else if (MjRecordPreviewPopoverService._fallbackNavigationHandler) {
                    MjRecordPreviewPopoverService._fallbackNavigationHandler(navEvent);
                }
            }),
            ref.instance.BeforeQuickEditSave.subscribe((beforeEvent: BeforeRecordPreviewSaveEventArgs) => {
                const req = this.activeRequest;
                req?.OnBeforeRecordSave?.(beforeEvent);
                if (req && !beforeEvent.Cancel) {
                    const key = this.targetKey(beforeEvent);
                    const pending = this.pendingSaveRequests.get(key) ?? [];
                    pending.push({ Before: beforeEvent, Request: req });
                    this.pendingSaveRequests.set(key, pending);
                }
            }),
            ref.instance.QuickEditSaveSettled.subscribe(beforeEvent => this.removePendingSave(beforeEvent)),
            ref.instance.RecordUpdated.subscribe((updatedEvent: RecordPreviewUpdatedEvent) => {
                this.takeSaveRequest(updatedEvent)?.OnRecordUpdated?.(updatedEvent);
            })
        );

        this.installDocumentListener();
        this.popoverRef = ref;
        return ref;
    }

    private targetKey(target: Pick<RecordPreviewOpenRequest, 'EntityName' | 'PrimaryKey'>): string {
        return `${target.EntityName.toLowerCase()}::${target.PrimaryKey.ToConcatenatedString().toLowerCase()}`;
    }

    private removePendingSave(before: BeforeRecordPreviewSaveEventArgs): RecordPreviewOpenRequest | undefined {
        const key = this.targetKey(before);
        const pending = this.pendingSaveRequests.get(key);
        if (!pending) return;
        const index = pending.findIndex(save => save.Before === before);
        if (index < 0) return;
        const [save] = pending.splice(index, 1);
        if (!pending.length) this.pendingSaveRequests.delete(key);
        return save.Request;
    }

    private takeSaveRequest(event: RecordPreviewUpdatedEvent): RecordPreviewOpenRequest | null {
        const key = this.targetKey(event);
        const pending = this.pendingSaveRequests.get(key);
        if (pending?.length) {
            // Custom save implementations may emit only the target key. Use request order in that case.
            const save = pending.find(attempt => attempt.Before.Result === event) ?? pending[0];
            return this.removePendingSave(save.Before) ?? null;
        }
        return this.activeRequest && this.targetKey(this.activeRequest) === key ? this.activeRequest : null;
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
            const hostEl: HTMLElement = this.popoverRef.location.nativeElement;
            if (target && hostEl && hostEl.contains(target)) {
                return;
            }
            if (target && this.activeRequest?.AnchorElement && this.activeRequest.AnchorElement.contains(target)) {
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
}
