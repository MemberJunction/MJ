import { describe, expect, it, vi } from 'vitest';
import type { BindingRequestCardModel } from '@memberjunction/connected-accounts-core';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { BindingRequestCardComponent } from './binding-request-card.component';
import { ConnectedAccountsWidgetsModule } from './connected-accounts-widgets.module';

const SAMPLE_MODEL: BindingRequestCardModel = {
    Principal: { Id: 'agent-pepper', Kind: 'agent', Name: 'Pepper', Subtitle: 'Chief of Staff' },
    Provider: {
        AccountTypeId: 'type-m365',
        ProviderCode: 'microsoft365',
        ProviderName: 'Microsoft 365',
        IsEnabledForOrg: true,
        AvailableScopes: [
            { Scope: 'Mail.Read', Label: 'Read Mail' },
            { Scope: 'Mail.Send', Label: 'Send Mail' },
        ],
    },
    ExistingAccount: {
        AccountId: 'acct-1',
        ProviderName: 'Microsoft 365',
        ProviderCode: 'microsoft365',
        IdentitySummary: 'alex.morgan@northstar.example',
        Status: 'Connected',
        AvailableScopes: [
            { Scope: 'Mail.Read', Label: 'Read Mail' },
            { Scope: 'Mail.Send', Label: 'Send Mail' },
        ],
        GrantedScopes: ['Mail.Read', 'Mail.Send'],
    },
    ExistingBinding: null,
    RequestedScopes: ['Mail.Read', 'Mail.Send'],
    Reason: 'Read inbox and send follow-up replies.',
};

describe('BindingRequestCardComponent', () => {
    it('renders principal, provider, and scope badges inline', () => {
        const fixture = RenderComponentFixture(BindingRequestCardComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            inputs: {
                Model: SAMPLE_MODEL,
                Presentation: 'inline',
                RequireTrustedClick: false,
            },
        });
        const el = fixture.nativeElement as HTMLElement;
        expect(el.textContent).toContain('Pepper');
        expect(el.textContent).toContain('Microsoft 365');
        expect(el.textContent).toContain('Send / Write');
    });

    it('emits ManageDrawerRequested when clicking Manage all access', () => {
        const fixture = RenderComponentFixture(BindingRequestCardComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            inputs: {
                Model: SAMPLE_MODEL,
                Presentation: 'inline',
                RequireTrustedClick: false,
            },
        });
        const el = fixture.nativeElement as HTMLElement;
        const manageSpy = vi.fn();
        fixture.componentInstance.ManageDrawerRequested.subscribe(manageSpy);
        el.querySelector<HTMLButtonElement>('[data-mj-brc-action="manage-all"]')?.click();
        expect(manageSpy).toHaveBeenCalledTimes(1);
    });

    it('emits CancelRequested and wires approval/org-enable/continue outputs', () => {
        const fixture = RenderComponentFixture(BindingRequestCardComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            inputs: {
                Model: SAMPLE_MODEL,
                Presentation: 'dialog-body',
                RequireTrustedClick: false,
            },
        });
        const el = fixture.nativeElement as HTMLElement;
        const cancelSpy = vi.fn();
        const beforeSpy = vi.fn();
        const afterSpy = vi.fn();
        const continueSpy = vi.fn();
        const orgEnableSpy = vi.fn();
        fixture.componentInstance.CancelRequested.subscribe(cancelSpy);
        fixture.componentInstance.BeforeBindingApproved.subscribe(beforeSpy);
        fixture.componentInstance.AfterBindingApproved.subscribe(afterSpy);
        fixture.componentInstance.ContinueRequested.subscribe(continueSpy);
        fixture.componentInstance.OrgEnableRequested.subscribe(orgEnableSpy);

        el.querySelector<HTMLButtonElement>('[data-mj-brc-action="cancel"]')?.click();
        expect(cancelSpy).toHaveBeenCalledTimes(1);
        expect(beforeSpy).not.toHaveBeenCalled();
        expect(afterSpy).not.toHaveBeenCalled();
        expect(continueSpy).not.toHaveBeenCalled();
        expect(orgEnableSpy).not.toHaveBeenCalled();
    });
});
