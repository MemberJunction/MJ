import {
    AfterViewInit,
    ChangeDetectionStrategy,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    ViewEncapsulation,
} from '@angular/core';
import { type IMetadataProvider, Metadata } from '@memberjunction/core';
import {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import {
    DEFAULT_BINDINGS_DEBOUNCE_MS,
    type BatchCommitResult,
    type BindingChangeOperation,
} from '@memberjunction/connected-accounts-core';
import {
    MJAccessBindingsDrawerController,
    type MJAccessBindingsDrawerState,
} from '@memberjunction/connected-accounts-core/dom';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    CommitConnectedAccountBindingBatch,
    MergeCommittedBindingsIntoList,
} from './connected-accounts-api';
import {
    type ConnectedAccountBindingTargetOption,
    type ConnectedAccountTypeCatalogItem,
    MapAccountBindingsToTargetStates,
    MapAccountToDescriptor,
    MapTargetOptionToDescriptor,
} from './connected-accounts-helpers';

/** Slide-out panel width in pixels for Access & Bindings configuration. */
export const BINDINGS_DRAWER_WIDTH_PX = 540; // Matches 540px L1 Access & Bindings drawer width

/** Grouped target section descriptor retained for backward compatibility with public exports. */
export interface BindingsDrawerTargetSection {
    Title: string;
    IconClass: string;
    Targets: ConnectedAccountBindingTargetOption[];
}

/**
 * Thin L4A Angular containment wrapper over `@memberjunction/connected-accounts-core/dom`
 * {@link MJAccessBindingsDrawerController}.
 *
 * Shares 100% of 3-tier Agent grouping, scope projection, and 2.0s debounced batch saving
 * with React (`@memberjunction/connected-accounts-react` `<MJAccessBindingsDrawer />`)
 * with zero duplicated markup, CSS, or state logic.
 */
@Component({
    standalone: false,
    selector: 'mj-connected-account-bindings-drawer',
    templateUrl: './connected-account-bindings-drawer.component.html',
    styleUrls: ['../../node_modules/@memberjunction/connected-accounts-core/styles/styles.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
})
export class ConnectedAccountBindingsDrawerComponent implements AfterViewInit, OnDestroy {
    private static readonly SUCCESS_TOAST_DURATION_MS = 3500; // Auto-hide duration for Explorer shell success toasts
    private static readonly ERROR_TOAST_DURATION_MS = 6000; // Auto-hide duration for Explorer shell error toasts

    private visible = false;
    private account: MJUserConnectedAccountEntity | null = null;
    private accountType: ConnectedAccountTypeCatalogItem | null = null;
    /** Local live binding list reconciled synchronously on each batch commit so rapid sequential batches never see stale rows. */
    private liveBindings: MJUserConnectedAccountBindingEntity[] = [];
    private agentTargets: readonly ConnectedAccountBindingTargetOption[] = [];
    private applicationTargets: readonly ConnectedAccountBindingTargetOption[] = [];
    private provider: IMetadataProvider | null = null;
    private currentUserId: string | null = null;
    private debounceMs = DEFAULT_BINDINGS_DEBOUNCE_MS;
    private customCommitBatch:
        | ((operations: readonly BindingChangeOperation[]) => Promise<BatchCommitResult | void>)
        | null = null;

    @ViewChild('drawerHost', { static: true })
    private drawerHostRef?: ElementRef<HTMLDivElement>;

    private controller: MJAccessBindingsDrawerController | null = null;
    private viewReady = false;

    @Input()
    public get Visible(): boolean {
        return this.visible;
    }
    public set Visible(value: boolean) {
        if (this.visible === value) {
            return;
        }
        this.visible = value;
        this.syncController();
    }

    @Input()
    public get Account(): MJUserConnectedAccountEntity | null {
        return this.account;
    }
    public set Account(value: MJUserConnectedAccountEntity | null) {
        this.account = value;
        this.syncController();
    }

    @Input()
    public get AccountType(): ConnectedAccountTypeCatalogItem | null {
        return this.accountType;
    }
    public set AccountType(value: ConnectedAccountTypeCatalogItem | null) {
        this.accountType = value;
        this.syncController();
    }

    @Input()
    public get AccountBindings(): readonly MJUserConnectedAccountBindingEntity[] {
        return this.liveBindings;
    }
    public set AccountBindings(value: readonly MJUserConnectedAccountBindingEntity[]) {
        this.liveBindings = [...value];
        this.syncController();
    }

    @Input()
    public get AgentTargets(): readonly ConnectedAccountBindingTargetOption[] {
        return this.agentTargets;
    }
    public set AgentTargets(value: readonly ConnectedAccountBindingTargetOption[]) {
        this.agentTargets = value;
        this.syncController();
    }

    @Input()
    public get ApplicationTargets(): readonly ConnectedAccountBindingTargetOption[] {
        return this.applicationTargets;
    }
    public set ApplicationTargets(value: readonly ConnectedAccountBindingTargetOption[]) {
        this.applicationTargets = value;
        this.syncController();
    }

    @Input()
    public get Provider(): IMetadataProvider | null {
        return this.provider;
    }
    public set Provider(value: IMetadataProvider | null) {
        this.provider = value;
        this.syncController();
    }

    @Input()
    public get CurrentUserId(): string | null {
        return this.currentUserId;
    }
    public set CurrentUserId(value: string | null) {
        this.currentUserId = value;
        this.syncController();
    }

    @Input()
    public get DebounceMs(): number {
        return this.debounceMs;
    }
    public set DebounceMs(value: number) {
        this.debounceMs = value;
        if (this.viewReady && this.controller) {
            this.controller.Update({ DebounceMs: value });
        }
    }

    /** Optional commit override for standalone hosts or deterministic unit tests. */
    @Input()
    public get OnCommitBatch():
        | ((operations: readonly BindingChangeOperation[]) => Promise<BatchCommitResult | void>)
        | null {
        return this.customCommitBatch;
    }
    public set OnCommitBatch(
        value:
            | ((operations: readonly BindingChangeOperation[]) => Promise<BatchCommitResult | void>)
            | null
    ) {
        this.customCommitBatch = value;
    }

    @Output() public Closed = new EventEmitter<void>();
    @Output() public BindingsCommitted = new EventEmitter<readonly BindingChangeOperation[]>();

    public ngAfterViewInit(): void {
        this.viewReady = true;
        this.mountController();
    }

    public ngOnDestroy(): void {
        const ctrl = this.controller;
        this.controller = null;
        if (!ctrl) {
            return;
        }
        if (ctrl.GetState().Batcher.PendingOperationCount > 0) {
            void ctrl.FlushNow().finally(() => ctrl.Destroy());
        } else {
            ctrl.Destroy();
        }
    }

    /** Immediately commits any pending edits in one batch. */
    public async FlushNow(): Promise<boolean> {
        return this.controller ? this.controller.FlushNow() : true;
    }

    /** Reverts unsaved draft edits back to the last committed snapshot. */
    public UndoPending(): void {
        this.controller?.UndoPending();
    }

    /** Exposes the L1 controller state snapshot for host/test inspection. */
    public GetControllerState(): MJAccessBindingsDrawerState | null {
        return this.controller?.GetState() ?? null;
    }

    private mountController(): void {
        const host = this.drawerHostRef?.nativeElement;
        if (!host) {
            return;
        }
        this.controller = new MJAccessBindingsDrawerController(host, {
            ...this.buildControllerInputs(),
            DebounceMs: this.debounceMs,
            OnCommitBatch: (ops) => this.handleCommitBatch(ops),
            OnClosed: () => this.Closed.emit(),
            OnOrphanedCommitError: (info) => {
                MJNotificationService.Instance.CreateSimpleNotification(
                    info.ErrorMessage || 'Failed to save previous binding changes.',
                    'error',
                    ConnectedAccountBindingsDrawerComponent.ERROR_TOAST_DURATION_MS
                );
            },
        });
    }

    private syncController(): void {
        if (!this.viewReady || !this.controller) {
            return;
        }
        this.controller.Update(this.buildControllerInputs());
    }

    private buildControllerInputs() {
        const md = this.resolveProvider();
        const accountDescriptor = this.account
            ? MapAccountToDescriptor(this.account, this.accountType)
            : null;
        const bindings = this.account
            ? MapAccountBindingsToTargetStates(
                  this.account.ID,
                  this.liveBindings,
                  this.agentTargets,
                  this.applicationTargets
              )
            : [];
        return {
            Visible: this.visible,
            Account: accountDescriptor,
            Agents: this.agentTargets.map(MapTargetOptionToDescriptor),
            Applications: this.applicationTargets.map(MapTargetOptionToDescriptor),
            Bindings: bindings,
            CurrentUserId: this.currentUserId ?? md.CurrentUser?.ID ?? null,
            DebounceMs: this.debounceMs,
        };
    }

    private async handleCommitBatch(
        operations: readonly BindingChangeOperation[]
    ): Promise<BatchCommitResult> {
        const providerName = this.accountType?.Name || this.account?.Type || 'Account';
        const changeCount = operations.reduce((sum, op) => sum + op.DeltaCount, 0);

        if (this.customCommitBatch) {
            const rawResult = await this.customCommitBatch(operations);
            const result: BatchCommitResult = rawResult ?? { Success: true };
            this.notifyAndEmitCommit(result, operations, changeCount, providerName);
            return result;
        }

        const commitResult = await CommitConnectedAccountBindingBatch(
            this.resolveProvider(),
            this.liveBindings,
            operations
        );
        // Immediately reconcile local entity cache so subsequent batches never read stale rows.
        this.liveBindings = MergeCommittedBindingsIntoList(this.liveBindings, commitResult);
        this.notifyAndEmitCommit(commitResult, operations, changeCount, providerName);
        return commitResult;
    }

    private notifyAndEmitCommit(
        result: BatchCommitResult,
        operations: readonly BindingChangeOperation[],
        changeCount: number,
        providerName: string
    ): void {
        if (result.Success) {
            const noun = changeCount === 1 ? 'binding change' : 'binding changes';
            MJNotificationService.Instance.CreateSimpleNotification(
                `Saved ${changeCount} ${noun} for ${providerName}.`,
                'success',
                ConnectedAccountBindingsDrawerComponent.SUCCESS_TOAST_DURATION_MS
            );
            this.BindingsCommitted.emit(operations);
            return;
        }
        MJNotificationService.Instance.CreateSimpleNotification(
            result.ErrorMessage || `Failed to save binding changes for ${providerName}.`,
            'error',
            ConnectedAccountBindingsDrawerComponent.ERROR_TOAST_DURATION_MS
        );
        if (result.CommittedOperationKeys && result.CommittedOperationKeys.length > 0) {
            this.BindingsCommitted.emit(operations);
        }
    }

    private resolveProvider(): IMetadataProvider {
        return this.provider ?? Metadata.Provider; // global-provider-ok: fallback when embedded without explicit Provider input
    }
}
