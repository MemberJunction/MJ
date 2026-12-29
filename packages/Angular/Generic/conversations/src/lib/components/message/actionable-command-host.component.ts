import {
    AfterViewInit,
    ChangeDetectionStrategy,
    Component,
    ComponentRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    ViewContainerRef,
} from '@angular/core';
import type { ActionableCommand } from '@memberjunction/ai-core-plus';
import {
    BaseAngularComponent,
    ResolveActionableCommandRenderer,
} from '@memberjunction/ng-base-types';
import type { Subscription } from 'rxjs';

/** Event forwarded from a dynamically mounted actionable command card plugin when the user triggers continuation. */
export interface ActionableCommandContinueEvent {
    Command: ActionableCommand;
    Prompt: string;
}

/** Event forwarded from a dynamically mounted actionable command card plugin requesting an expanded management drawer. */
export interface ActionableCommandManageDrawerEvent {
    Command: ActionableCommand;
    AccountId: string | null;
    Model: unknown;
}

/**
 * Dynamic plugin host mounting any inline card registered via
 * `@RegisterClass(BaseActionableCommandRenderer, command.type)` inside a conversation message.
 *
 * Keeps `@memberjunction/ng-conversations` 100% open to OpenApps, BizApps, and future MJ
 * packages: new command card types register themselves with `@RegisterClass` and render inline
 * automatically with zero edits to `ng-conversations` or `MJExplorer`.
 */
@Component({
    standalone: false,
    selector: 'mj-actionable-command-host',
    template: `<ng-template #pluginHost></ng-template>`,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActionableCommandHostComponent
    extends BaseAngularComponent
    implements AfterViewInit, OnDestroy
{
    private command: ActionableCommand | null = null;
    private conversationId: string | null = null;
    private conversationDetailId: string | null = null;
    private disabled = false;
    private readOnly = false;
    private viewReady = false;
    private mountedRef: ComponentRef<unknown> | null = null;
    private subscriptions: Subscription[] = [];

    @ViewChild('pluginHost', { read: ViewContainerRef, static: true })
    private pluginHost?: ViewContainerRef;

    @Input()
    public get Command(): ActionableCommand | null {
        return this.command;
    }
    public set Command(value: ActionableCommand | null) {
        if (this.command === value) {
            return;
        }
        this.command = value;
        if (this.viewReady) {
            this.mountRenderer();
        }
    }

    @Input()
    public get ConversationId(): string | null {
        return this.conversationId;
    }
    public set ConversationId(value: string | null) {
        this.conversationId = value;
        this.syncMountedInputs();
    }

    @Input()
    public get ConversationDetailId(): string | null {
        return this.conversationDetailId;
    }
    public set ConversationDetailId(value: string | null) {
        this.conversationDetailId = value;
        this.syncMountedInputs();
    }

    @Input()
    public get Disabled(): boolean {
        return this.disabled;
    }
    public set Disabled(value: boolean) {
        this.disabled = value;
        this.syncMountedInputs();
    }

    @Input()
    public get ReadOnly(): boolean {
        return this.readOnly;
    }
    public set ReadOnly(value: boolean) {
        if (this.readOnly === value) {
            return;
        }
        this.readOnly = value;
        if (this.viewReady) {
            this.mountRenderer();
        }
    }

    @Output() ContinueRequested = new EventEmitter<ActionableCommandContinueEvent>();
    @Output() ManageDrawerRequested = new EventEmitter<ActionableCommandManageDrawerEvent>();

    public ngAfterViewInit(): void {
        this.viewReady = true;
        this.mountRenderer();
    }

    public ngOnDestroy(): void {
        this.teardownMounted();
    }

    private teardownMounted(): void {
        for (const sub of this.subscriptions) {
            sub.unsubscribe();
        }
        this.subscriptions = [];
        this.mountedRef?.destroy();
        this.mountedRef = null;
        this.pluginHost?.clear();
    }

    private mountRenderer(): void {
        this.teardownMounted();
        if (!this.pluginHost || !this.command) {
            return;
        }
        const renderer = ResolveActionableCommandRenderer(this.command.type);
        if (!renderer) {
            return;
        }
        const context = {
            Command: this.command,
            Provider: this.Provider,
            ConversationId: this.conversationId,
            ConversationDetailId: this.conversationDetailId,
            Disabled: this.disabled,
            ReadOnly: this.readOnly,
        };
        if (typeof renderer.CanRender === 'function' && !renderer.CanRender(context)) {
            return;
        }
        const descriptor = renderer.ResolveComponent(context);
        if (!descriptor?.ComponentType) {
            return;
        }

        const ref = this.pluginHost.createComponent(descriptor.ComponentType);
        this.mountedRef = ref;
        const instance = ref.instance as Record<string, unknown>;

        this.applyInputs(instance, descriptor.Inputs);

        // Subscribe to well-known plugin card outputs if present
        const continueOut = instance['ContinueRequested'];
        if (continueOut && typeof (continueOut as EventEmitter<unknown>).subscribe === 'function') {
            const sub = (continueOut as EventEmitter<{ Prompt?: string }>).subscribe((ev) => {
                if (this.command && ev?.Prompt) {
                    this.ContinueRequested.emit({ Command: this.command, Prompt: ev.Prompt });
                }
            });
            this.subscriptions.push(sub);
        }

        const manageOut = instance['ManageDrawerRequested'];
        if (manageOut && typeof (manageOut as EventEmitter<unknown>).subscribe === 'function') {
            const sub = (
                manageOut as EventEmitter<{ AccountId?: string | null; Model?: unknown }>
            ).subscribe((ev) => {
                if (this.command) {
                    this.ManageDrawerRequested.emit({
                        Command: this.command,
                        AccountId: ev?.AccountId ?? null,
                        Model: ev?.Model ?? null,
                    });
                }
            });
            this.subscriptions.push(sub);
        }

        ref.changeDetectorRef.detectChanges();
    }

    private applyInputs(
        instance: Record<string, unknown>,
        extraInputs?: Record<string, unknown>
    ): void {
        instance['Provider'] = this.Provider;
        instance['ConversationId'] = this.conversationId;
        instance['ConversationDetailId'] = this.conversationDetailId;
        instance['Disabled'] = this.disabled;
        if (this.command) {
            instance['Command'] = this.command;
        }

        if (extraInputs) {
            for (const [key, value] of Object.entries(extraInputs)) {
                instance[key] = value;
            }
        }
    }

    private syncMountedInputs(): void {
        if (!this.mountedRef) {
            return;
        }
        const instance = this.mountedRef.instance as Record<string, unknown>;
        instance['Provider'] = this.Provider;
        instance['ConversationId'] = this.conversationId;
        instance['ConversationDetailId'] = this.conversationDetailId;
        instance['Disabled'] = this.disabled;
        this.mountedRef.changeDetectorRef.markForCheck();
    }
}
