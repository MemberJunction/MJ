import { describe, expect, it, vi } from 'vitest';
import type { BindingRequestCardModel } from '@memberjunction/connected-accounts-core';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { BindingRequestDialogComponent } from './binding-request-dialog.component';
import { ConnectedAccountsWidgetsModule } from './connected-accounts-widgets.module';

const SAMPLE_MODEL: BindingRequestCardModel = {
    Principal: { Id: 'agent-pepper', Kind: 'agent', Name: 'Pepper', Subtitle: 'Chief of Staff' },
    Provider: {
        AccountTypeId: 'type-m365',
        ProviderCode: 'microsoft365',
        ProviderName: 'Microsoft 365',
        IsEnabledForOrg: true,
        AvailableScopes: [{ Scope: 'Mail.Read', Label: 'Read Mail' }],
    },
    ExistingAccount: {
        AccountId: 'acct-1',
        ProviderName: 'Microsoft 365',
        ProviderCode: 'microsoft365',
        IdentitySummary: 'alex.morgan@northstar.example',
        Status: 'Connected',
        AvailableScopes: [{ Scope: 'Mail.Read', Label: 'Read Mail' }],
        GrantedScopes: ['Mail.Read'],
    },
    ExistingBinding: null,
    RequestedScopes: ['Mail.Read'],
    Reason: 'Read inbox messages.',
};

describe('BindingRequestDialogComponent', () => {
    it('renders dialog body when Visible is true', () => {
        const fixture = RenderComponentFixture(BindingRequestDialogComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            inputs: {
                Visible: true,
                Model: SAMPLE_MODEL,
                RequireTrustedClick: false,
            },
        });
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-presentation="dialog-body"]')).toBeTruthy();
        expect(el.textContent).toContain('Pepper');
    });

    it('does not render dialog body when Visible is false', () => {
        const fixture = RenderComponentFixture(BindingRequestDialogComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            inputs: {
                Visible: false,
                Model: SAMPLE_MODEL,
                RequireTrustedClick: false,
            },
        });
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-presentation="dialog-body"]')).toBeNull();
    });

    it('emits Closed and VisibleChange on Cancel and forwards card outputs', () => {
        const fixture = RenderComponentFixture(BindingRequestDialogComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            inputs: {
                Visible: true,
                Model: SAMPLE_MODEL,
                RequireTrustedClick: false,
            },
        });
        const el = fixture.nativeElement as HTMLElement;
        const closedSpy = vi.fn();
        const visibleSpy = vi.fn();
        const manageSpy = vi.fn();
        const beforeSpy = vi.fn();
        const afterSpy = vi.fn();
        const continueSpy = vi.fn();
        const orgEnableSpy = vi.fn();
        fixture.componentInstance.Closed.subscribe(closedSpy);
        fixture.componentInstance.VisibleChange.subscribe(visibleSpy);
        fixture.componentInstance.ManageDrawerRequested.subscribe(manageSpy);
        fixture.componentInstance.BeforeBindingApproved.subscribe(beforeSpy);
        fixture.componentInstance.AfterBindingApproved.subscribe(afterSpy);
        fixture.componentInstance.ContinueRequested.subscribe(continueSpy);
        fixture.componentInstance.OrgEnableRequested.subscribe(orgEnableSpy);

        el.querySelector<HTMLButtonElement>('[data-mj-brc-action="manage-all"]')?.click();
        expect(manageSpy).toHaveBeenCalledTimes(1);

        el.querySelector<HTMLButtonElement>('[data-mj-brc-action="cancel"]')?.click();
        expect(closedSpy).toHaveBeenCalledTimes(1);
        expect(visibleSpy).toHaveBeenCalledWith(false);
        expect(beforeSpy).not.toHaveBeenCalled();
        expect(afterSpy).not.toHaveBeenCalled();
        expect(continueSpy).not.toHaveBeenCalled();
        expect(orgEnableSpy).not.toHaveBeenCalled();
    });
});
