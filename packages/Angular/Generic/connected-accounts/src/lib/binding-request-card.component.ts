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
import type { RequestBindingCommand } from '@memberjunction/ai-core-plus';
import type {
    BindingRequestCardModel,
    BindingRequestPhase,
    BindingRequestPresentation,
} from '@memberjunction/connected-accounts-core';
import {
    MJBindingRequestCardController,
    type BindingRequestActionOutcome,
    type BindingRequestPrimaryActionArgs,
    type MJBindingRequestCardState,
} from '@memberjunction/connected-accounts-core/dom';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { ConnectedAccountsClientService } from './connected-accounts-client.service';

/** Cancelable `Before*` event arguments emitted before approving/connecting a binding request. */
export interface BeforeBindingApprovedEventArgs {
    Action: BindingRequestPrimaryActionArgs;
    Cancel: boolean;
}

/** Event arguments emitted after a binding request succeeds. */
export interface AfterBindingApprovedEventArgs {
    Action: BindingRequestPrimaryActionArgs;
    ConnectedAccountId: string | null;
    BindingId: string | null;
}

/** Event arguments emitted when the user clicks "Continue with <Agent>". */
export interface BindingContinueRequestedEventArgs {
    Prompt: string;
    Phase: BindingRequestPhase;
    SelectedScopes: readonly string[];
}

/**
 * L2 Angular Generic Widget: `<mj-binding-request-card>`.
 *
 * Mounts `@memberjunction/connected-accounts-core/dom` {@link MJBindingRequestCardController}
 * and loads the L1 semantic-token stylesheet cleanly via `styleUrls` + `ViewEncapsulation.None`
 * (zero edits required in host apps such as `MJExplorer`).
 */
@Component({
    standalone: false,
    selector: 'mj-binding-request-card',
    template: `<div #cardHost></div>`,
    styleUrls: ['../../node_modules/@memberjunction/connected-accounts-core/styles/styles.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
})
export class BindingRequestCardComponent
    extends BaseAngularComponent
    implements AfterViewInit, OnDestroy
{
    private readonly client = inject(ConnectedAccountsClientService);

    private model: BindingRequestCardModel | null = null;
    private command: RequestBindingCommand | null = null;
    private presentation: BindingRequestPresentation = 'inline';
    private showManageLink: boolean | undefined = undefined;
    private showCancelButton: boolean | undefined = undefined;
    private cancelLabel = 'Cancel';
    private disabled = false;
    private requireTrustedClick = true;

    @Input() ConversationId: string | null = null;
    @Input() ConversationDetailId: string | null = null;

    @ViewChild('cardHost', { static: true })
    private cardHostRef?: ElementRef<HTMLDivElement>;

    private controller: MJBindingRequestCardController | null = null;
    private viewReady = false;
    private destroyed = false;

    @Input()
    public get Model(): BindingRequestCardModel | null {
        return this.model;
    }
    public set Model(value: BindingRequestCardModel | null) {
        this.model = value;
        this.syncController();
    }

    @Input()
    public get Command(): RequestBindingCommand | null {
        return this.command;
    }
    public set Command(value: RequestBindingCommand | null) {
        if (this.command === value) {
            return;
        }
        this.command = value;
        if (value) {
            this.hydrateFromCommand(value);
        }
    }

    @Input()
    public get Presentation(): BindingRequestPresentation {
        return this.presentation;
    }
    public set Presentation(value: BindingRequestPresentation) {
        if (this.presentation === value) {
            return;
        }
        this.presentation = value;
        this.syncController();
    }

    @Input()
    public get ShowManageLink(): boolean | undefined {
        return this.showManageLink;
    }
    public set ShowManageLink(value: boolean | undefined) {
        this.showManageLink = value;
        this.syncController();
    }

    @Input()
    public get ShowCancelButton(): boolean | undefined {
        return this.showCancelButton;
    }
    public set ShowCancelButton(value: boolean | undefined) {
        this.showCancelButton = value;
        this.syncController();
    }

    @Input()
    public get CancelLabel(): string {
        return this.cancelLabel;
    }
    public set CancelLabel(value: string) {
        this.cancelLabel = value;
        this.syncController();
    }

    @Input()
    public get Disabled(): boolean {
        return this.disabled;
    }
    public set Disabled(value: boolean) {
        this.disabled = value;
        this.syncController();
    }

    @Input()
    public get RequireTrustedClick(): boolean {
        return this.requireTrustedClick;
    }
    public set RequireTrustedClick(value: boolean) {
        this.requireTrustedClick = value;
        this.syncController();
    }

    @Output() BeforeBindingApproved = new EventEmitter<BeforeBindingApprovedEventArgs>();
    @Output() AfterBindingApproved = new EventEmitter<AfterBindingApprovedEventArgs>();
    @Output() ContinueRequested = new EventEmitter<BindingContinueRequestedEventArgs>();
    @Output() ManageDrawerRequested = new EventEmitter<{ AccountId: string | null; Model: BindingRequestCardModel | null }>();
    @Output() OrgEnableRequested = new EventEmitter<{ ProviderCode: string; AccountTypeId?: string | null }>();
    @Output() CancelRequested = new EventEmitter<void>();

    public ngAfterViewInit(): void {
        this.viewReady = true;
        this.syncController();
    }

    public ngOnDestroy(): void {
        this.destroyed = true;
        this.controller?.Destroy();
        this.controller = null;
    }

    /** Returns the current resolved L1 card state snapshot. */
    public GetState(): MJBindingRequestCardState | null {
        return this.controller?.GetState() ?? null;
    }

    private hydrateFromCommand(command: RequestBindingCommand): void {
        // Render an immediate placeholder model while live hydration runs via ProviderToUse
        const principalKind = command.principalType === 'application' ? 'application' : 'agent';
        const principalName = command.principalName || (principalKind === 'agent' ? 'AI Agent' : 'Application');
        if (!this.model) {
            this.model = {
                Principal: {
                    Id: command.principalId || 'current-agent',
                    Kind: principalKind,
                    Name: principalName,
                    Subtitle: principalKind === 'agent' ? 'AI Agent' : 'Application',
                },
                Provider: {
                    ProviderCode: command.provider,
                    ProviderName: command.provider,
                    IsEnabledForOrg: command.detectedStateHint !== 'org_disabled',
                    AvailableScopes: (command.requiredScopes ?? []).map((s) => ({ Scope: s, Label: s })),
                },
                ExistingAccount: null,
                ExistingBinding: null,
                RequestedScopes: [...(command.requiredScopes ?? [])],
                Reason: command.reason ?? null,
                CurrentUserIsOrgAdmin: this.client.IsCurrentUserOrgAdmin(this.ProviderToUse),
                CrossPrincipalWarning: command.isCrossPrincipalRequest
                    ? { RequestingAgentName: command.requestingAgentName || 'Another Agent' }
                    : null,
                ContinueLabel: command.onSuccessPrompt ? `Continue with ${principalName}` : null,
                FallbackTitle: command.label,
            };
            this.syncController();
        }

        void this.client
            .LoadBindingRequestHydration(this.ProviderToUse, command)
            .then((hydrated) => {
                if (this.destroyed || this.command !== command) {
                    return;
                }
                this.model = hydrated;
                this.syncController();
            })
            .catch(() => {
                // Keep placeholder model if hydration fails in offline/unit test environments
            });
    }

    private syncController(): void {
        if (!this.viewReady || !this.cardHostRef || !this.model) {
            return;
        }
        if (!this.controller) {
            this.controller = new MJBindingRequestCardController(this.cardHostRef.nativeElement, {
                Model: this.model,
                Presentation: this.presentation,
                ShowManageLink: this.showManageLink,
                ShowCancelButton: this.showCancelButton,
                CancelLabel: this.cancelLabel,
                Disabled: this.disabled,
                RequireTrustedClick: this.requireTrustedClick,
                OnPrimaryAction: (args) => this.handlePrimaryAction(args),
                OnEnableForOrg: (args) => this.handleEnableForOrg(args),
                OnContinue: (args) => this.handleContinue(args),
                OnManageAll: () =>
                    this.ManageDrawerRequested.emit({
                        AccountId: this.model?.ExistingAccount?.AccountId ?? null,
                        Model: this.model,
                    }),
                OnCancel: () => this.CancelRequested.emit(),
            });
            return;
        }
        this.controller.Update({
            Model: this.model,
            Presentation: this.presentation,
            ShowManageLink: this.showManageLink,
            ShowCancelButton: this.showCancelButton,
            CancelLabel: this.cancelLabel,
            Disabled: this.disabled,
            RequireTrustedClick: this.requireTrustedClick,
        });
    }

    private async handlePrimaryAction(
        args: BindingRequestPrimaryActionArgs
    ): Promise<BindingRequestActionOutcome> {
        const before: BeforeBindingApprovedEventArgs = { Action: args, Cancel: false };
        this.BeforeBindingApproved.emit(before);
        if (before.Cancel) {
            return { Success: false, ErrorMessage: 'Cancelled by host.' };
        }

        let accountId = args.ExistingAccountId ?? null;
        if (args.NeedsOAuthConsent || !accountId) {
            const oauthRes = await this.client.RunOAuthPopupFlow(this.ProviderToUse, {
                ProviderCode: args.ProviderCode,
                AccountId: accountId,
                RequestedScopes: args.SelectedScopes,
            });
            if (!oauthRes.Success) {
                return { Success: false, ErrorMessage: oauthRes.ErrorMessage };
            }
            if (oauthRes.ConnectedAccountId) {
                accountId = oauthRes.ConnectedAccountId;
            }
        }

        let bindingId: string | null = null;
        if (accountId) {
            const saveRes = await this.client.SaveBinding(this.ProviderToUse, {
                AccountId: accountId,
                PrincipalId: args.PrincipalId,
                PrincipalKind: args.PrincipalKind,
                AllowedScopes: args.SelectedScopes,
                IsEnabled: true,
            });
            if (!saveRes.Success) {
                return { Success: false, ErrorMessage: saveRes.ErrorMessage };
            }
            bindingId = saveRes.BindingId ?? null;
        }

        this.AfterBindingApproved.emit({
            Action: args,
            ConnectedAccountId: accountId,
            BindingId: bindingId,
        });

        const updatedModel = this.buildBoundModel(accountId, bindingId, args.SelectedScopes);
        this.model = updatedModel;
        return { Success: true, UpdatedModel: updatedModel };
    }

    private async handleEnableForOrg(args: {
        ProviderCode: string;
        AccountTypeId?: string | null;
    }): Promise<BindingRequestActionOutcome> {
        this.OrgEnableRequested.emit(args);
        const res = await this.client.EnableProviderForOrg(this.ProviderToUse, args.ProviderCode);
        if (!res.Success) {
            return { Success: false, ErrorMessage: res.ErrorMessage };
        }
        if (this.model) {
            const updated: BindingRequestCardModel = {
                ...this.model,
                Provider: { ...this.model.Provider, IsEnabledForOrg: true },
            };
            this.model = updated;
            return { Success: true, UpdatedModel: updated };
        }
        return { Success: true };
    }

    private handleContinue(args: {
        Phase: BindingRequestPhase;
        SelectedScopes: readonly string[];
    }): void {
        const prompt =
            this.command?.onSuccessPrompt?.trim() ||
            `Access to ${this.model?.Provider.ProviderName ?? 'connected account'} is ready — please continue.`;
        this.ContinueRequested.emit({
            Prompt: prompt,
            Phase: args.Phase,
            SelectedScopes: args.SelectedScopes,
        });
    }

    private buildBoundModel(
        accountId: string | null,
        bindingId: string | null,
        selectedScopes: readonly string[]
    ): BindingRequestCardModel {
        const current = this.model!;
        const nextAccount = current.ExistingAccount
            ? {
                  ...current.ExistingAccount,
                  AccountId: accountId || current.ExistingAccount.AccountId,
                  Status: 'Connected',
                  GrantedScopes: Array.from(
                      new Set([...(current.ExistingAccount.GrantedScopes ?? []), ...selectedScopes])
                  ),
              }
            : {
                  AccountId: accountId || 'connected-account',
                  AccountTypeId: current.Provider.AccountTypeId ?? null,
                  ProviderName: current.Provider.ProviderName,
                  ProviderCode: current.Provider.ProviderCode,
                  IdentitySummary: current.Provider.ProviderName,
                  Status: 'Connected',
                  IconClass: current.Provider.IconClass ?? null,
                  LogoUrl: current.Provider.LogoUrl ?? null,
                  AvailableScopes: current.Provider.AvailableScopes,
                  GrantedScopes: [...selectedScopes],
              };
        return {
            ...current,
            ExistingAccount: nextAccount,
            ExistingBinding: {
                AccountId: nextAccount.AccountId,
                TargetId: current.Principal.Id,
                Kind: current.Principal.Kind,
                BindingId: bindingId,
                IsBound: true,
                IsEnabled: true,
                AllowedScopes: [...selectedScopes],
            },
        };
    }
}
