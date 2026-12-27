import {
    ChangeDetectionStrategy,
    Component,
    EventEmitter,
    Input,
    Output,
} from '@angular/core';
import type { RequestBindingCommand } from '@memberjunction/ai-core-plus';
import type { BindingRequestCardModel } from '@memberjunction/connected-accounts-core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type {
    AfterBindingApprovedEventArgs,
    BeforeBindingApprovedEventArgs,
    BindingContinueRequestedEventArgs,
} from './binding-request-card.component';

/**
 * L2 Angular Modal Dialog wrapper over `<mj-binding-request-card>` (`Presentation="dialog-body"`),
 * hosted inside `@memberjunction/ng-ui-components` `<mj-dialog>`.
 */
@Component({
    standalone: false,
    selector: 'mj-binding-request-dialog',
    template: `
        @if (Visible) {
            <mj-dialog
                [Visible]="Visible"
                [Title]="ResolvedTitle"
                [Width]="'560px'"
                (Close)="OnClose()"
            >
                <mj-binding-request-card
                    [Provider]="Provider"
                    [Model]="Model"
                    [Command]="Command"
                    [Presentation]="'dialog-body'"
                    [ShowCancelButton]="true"
                    [ShowManageLink]="ShowManageLink"
                    [Disabled]="Disabled"
                    [RequireTrustedClick]="RequireTrustedClick"
                    (BeforeBindingApproved)="BeforeBindingApproved.emit($event)"
                    (AfterBindingApproved)="AfterBindingApproved.emit($event)"
                    (ContinueRequested)="ContinueRequested.emit($event)"
                    (ManageDrawerRequested)="ManageDrawerRequested.emit($event)"
                    (OrgEnableRequested)="OrgEnableRequested.emit($event)"
                    (CancelRequested)="OnClose()"
                ></mj-binding-request-card>
            </mj-dialog>
        }
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BindingRequestDialogComponent extends BaseAngularComponent {
    @Input() Visible = false;
    @Input() Title: string | null = null;
    @Input() Model: BindingRequestCardModel | null = null;
    @Input() Command: RequestBindingCommand | null = null;
    @Input() ShowManageLink = true;
    @Input() Disabled = false;
    @Input() RequireTrustedClick = true;

    @Output() VisibleChange = new EventEmitter<boolean>();
    @Output() Closed = new EventEmitter<void>();
    @Output() BeforeBindingApproved = new EventEmitter<BeforeBindingApprovedEventArgs>();
    @Output() AfterBindingApproved = new EventEmitter<AfterBindingApprovedEventArgs>();
    @Output() ContinueRequested = new EventEmitter<BindingContinueRequestedEventArgs>();
    @Output() ManageDrawerRequested = new EventEmitter<{ AccountId: string | null; Model: BindingRequestCardModel | null }>();
    @Output() OrgEnableRequested = new EventEmitter<{ ProviderCode: string; AccountTypeId?: string | null }>();

    public get ResolvedTitle(): string {
        if (this.Title?.trim()) {
            return this.Title.trim();
        }
        if (this.Model) {
            return `Connect ${this.Model.Provider.ProviderName} for ${this.Model.Principal.Name}`;
        }
        return this.Command?.label || 'Connect Account & Permissions';
    }

    public OnClose(): void {
        this.Visible = false;
        this.VisibleChange.emit(false);
        this.Closed.emit();
    }
}
