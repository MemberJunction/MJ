import {
    AfterViewInit,
    ChangeDetectionStrategy,
    Component,
    ElementRef,
    EventEmitter,
    inject,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    ViewEncapsulation,
} from '@angular/core';
import {
    DEFAULT_BINDINGS_DEBOUNCE_MS,
    type BatchCommitResult,
    type BindingChangeOperation,
    type BindingRequestCardModel,
    type BindingTargetDescriptor,
    type ConnectedAccountDescriptor,
    type TargetBindingState,
} from '@memberjunction/connected-accounts-core';
import { MJAccessBindingsDrawerController } from '@memberjunction/connected-accounts-core/dom';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type {
    AfterBindingApprovedEventArgs,
    BindingContinueRequestedEventArgs,
} from './binding-request-card.component';
import { ConnectedAccountsClientService } from './connected-accounts-client.service';

/**
 * L2 Angular Slide-In Drawer wrapper composing `<mj-binding-request-card>` (`Presentation="drawer-header"`)
 * with `@memberjunction/connected-accounts-core/dom` {@link MJAccessBindingsDrawerController}.
 */
@Component({
    standalone: false,
    selector: 'mj-binding-request-drawer',
    template: `
        @if (Visible && RequestModel) {
            <div class="mj-brc-drawer-slot">
                <mj-binding-request-card
                    [Provider]="Provider"
                    [Model]="RequestModel"
                    [Presentation]="'drawer-header'"
                    [ShowManageLink]="false"
                    [ShowCancelButton]="false"
                    [RequireTrustedClick]="RequireTrustedClick"
                    (AfterBindingApproved)="AfterBindingApproved.emit($event)"
                    (ContinueRequested)="ContinueRequested.emit($event)"
                ></mj-binding-request-card>
            </div>
        }
        <div #drawerHost></div>
    `,
    styleUrls: ['../../node_modules/@memberjunction/connected-accounts-core/styles/styles.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
})
export class BindingRequestDrawerComponent
    extends BaseAngularComponent
    implements AfterViewInit, OnDestroy
{
    private readonly client = inject(ConnectedAccountsClientService);

    private visible = false;
    private accountId: string | null = null;
    private account: ConnectedAccountDescriptor | null = null;
    private agents: readonly BindingTargetDescriptor[] = [];
    private applications: readonly BindingTargetDescriptor[] = [];
    private bindings: readonly TargetBindingState[] = [];
    private requestModel: BindingRequestCardModel | null = null;
    private contained = false;
    private debounceMs = DEFAULT_BINDINGS_DEBOUNCE_MS;

    @Input() RequireTrustedClick = true;

    @ViewChild('drawerHost', { static: true })
    private drawerHostRef?: ElementRef<HTMLDivElement>;

    private controller: MJAccessBindingsDrawerController | null = null;
    private viewReady = false;
    private destroyed = false;

    @Input()
    public get Visible(): boolean {
        return this.visible;
    }
    public set Visible(value: boolean) {
        if (this.visible === value) {
            return;
        }
        this.visible = value;
        if (value && this.accountId && !this.account) {
            this.loadByAccountId(this.accountId);
        }
        this.syncController();
    }

    @Input()
    public get AccountId(): string | null {
        return this.accountId;
    }
    public set AccountId(value: string | null) {
        if (this.accountId === value) {
            return;
        }
        this.accountId = value;
        if (value && this.visible) {
            this.loadByAccountId(value);
        }
    }

    @Input()
    public get Account(): ConnectedAccountDescriptor | null {
        return this.account;
    }
    public set Account(value: ConnectedAccountDescriptor | null) {
        this.account = value;
        this.syncController();
    }

    @Input()
    public get Agents(): readonly BindingTargetDescriptor[] {
        return this.agents;
    }
    public set Agents(value: readonly BindingTargetDescriptor[]) {
        this.agents = value;
        this.syncController();
    }

    @Input()
    public get Applications(): readonly BindingTargetDescriptor[] {
        return this.applications;
    }
    public set Applications(value: readonly BindingTargetDescriptor[]) {
        this.applications = value;
        this.syncController();
    }

    @Input()
    public get Bindings(): readonly TargetBindingState[] {
        return this.bindings;
    }
    public set Bindings(value: readonly TargetBindingState[]) {
        this.bindings = value;
        this.syncController();
    }

    @Input()
    public get RequestModel(): BindingRequestCardModel | null {
        return this.requestModel;
    }
    public set RequestModel(value: BindingRequestCardModel | null) {
        this.requestModel = value;
        this.syncController();
    }

    @Input()
    public get Contained(): boolean {
        return this.contained;
    }
    public set Contained(value: boolean) {
        this.contained = value;
        this.syncController();
    }

    @Input()
    public get DebounceMs(): number {
        return this.debounceMs;
    }
    public set DebounceMs(value: number) {
        this.debounceMs = value;
        this.syncController();
    }

    @Output() VisibleChange = new EventEmitter<boolean>();
    @Output() Closed = new EventEmitter<void>();
    @Output() AfterBindingApproved = new EventEmitter<AfterBindingApprovedEventArgs>();
    @Output() ContinueRequested = new EventEmitter<BindingContinueRequestedEventArgs>();

    public ngAfterViewInit(): void {
        this.viewReady = true;
        this.syncController();
    }

    public ngOnDestroy(): void {
        this.destroyed = true;
        this.controller?.Destroy();
        this.controller = null;
    }

    private loadByAccountId(accountId: string): void {
        void this.client
            .LoadDrawerData(this.ProviderToUse, accountId)
            .then((data) => {
                if (this.destroyed || this.accountId !== accountId) {
                    return;
                }
                this.account = data.Account;
                this.agents = data.Agents;
                this.applications = data.Applications;
                this.bindings = data.Bindings;
                this.syncController();
            })
            .catch(() => {
                // Keep existing state on load error
            });
    }

    private syncController(): void {
        if (!this.viewReady || !this.drawerHostRef) {
            return;
        }
        const currentUserId = this.ProviderToUse?.CurrentUser?.ID ?? null;
        if (!this.controller) {
            this.controller = new MJAccessBindingsDrawerController(this.drawerHostRef.nativeElement, {
                Visible: this.visible,
                Account: this.account,
                Agents: this.agents,
                Applications: this.applications,
                Bindings: this.bindings,
                CurrentUserId: currentUserId,
                DebounceMs: this.debounceMs,
                Contained: this.contained,
                OnCommitBatch: (ops) => this.handleCommitBatch(ops),
                OnClosed: () => {
                    this.visible = false;
                    this.VisibleChange.emit(false);
                    this.Closed.emit();
                },
            });
            return;
        }
        this.controller.Update({
            Visible: this.visible,
            Account: this.account,
            Agents: this.agents,
            Applications: this.applications,
            Bindings: this.bindings,
            CurrentUserId: currentUserId,
            DebounceMs: this.debounceMs,
            Contained: this.contained,
        });
    }

    private async handleCommitBatch(
        operations: readonly BindingChangeOperation[]
    ): Promise<BatchCommitResult> {
        return this.client.CommitBindingBatch(this.ProviderToUse, operations);
    }
}
