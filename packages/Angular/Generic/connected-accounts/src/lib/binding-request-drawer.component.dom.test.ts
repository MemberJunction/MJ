import { describe, expect, it, vi } from 'vitest';
import type { BindingRequestCardModel } from '@memberjunction/connected-accounts-core';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { BindingRequestDrawerComponent } from './binding-request-drawer.component';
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

describe('BindingRequestDrawerComponent', () => {
    it('renders drawer-header card and Access & Bindings drawer when Visible is true', () => {
        const fixture = RenderComponentFixture(BindingRequestDrawerComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            inputs: {
                Visible: true,
                Account: SAMPLE_MODEL.ExistingAccount,
                Agents: [SAMPLE_MODEL.Principal],
                Applications: [],
                Bindings: [],
                RequestModel: SAMPLE_MODEL,
                RequireTrustedClick: false,
            },
        });
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-presentation="drawer-header"]')).toBeTruthy();
        expect(el.querySelector('.mj-ca-drawer-root')).toBeTruthy();
    });

    it('hides drawer content when Visible is false', () => {
        const fixture = RenderComponentFixture(BindingRequestDrawerComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            inputs: {
                Visible: false,
                Account: SAMPLE_MODEL.ExistingAccount,
                Agents: [SAMPLE_MODEL.Principal],
                Applications: [],
                Bindings: [],
                RequestModel: SAMPLE_MODEL,
                RequireTrustedClick: false,
            },
        });
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-presentation="drawer-header"]')).toBeNull();
    });

    it('exposes VisibleChange, Closed, AfterBindingApproved, and ContinueRequested outputs', async () => {
        const fixture = RenderComponentFixture(BindingRequestDrawerComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            inputs: {
                Visible: true,
                Account: SAMPLE_MODEL.ExistingAccount,
                Agents: [SAMPLE_MODEL.Principal],
                Applications: [],
                Bindings: [],
                RequestModel: SAMPLE_MODEL,
                RequireTrustedClick: false,
            },
        });
        const closedSpy = vi.fn();
        const visibleSpy = vi.fn();
        const afterSpy = vi.fn();
        const continueSpy = vi.fn();
        fixture.componentInstance.Closed.subscribe(closedSpy);
        fixture.componentInstance.VisibleChange.subscribe(visibleSpy);
        fixture.componentInstance.AfterBindingApproved.subscribe(afterSpy);
        fixture.componentInstance.ContinueRequested.subscribe(continueSpy);

        const el = fixture.nativeElement as HTMLElement;
        el.querySelector<HTMLButtonElement>('[data-mj-ca-action="close-drawer"]')?.click();
        await new Promise((r) => setTimeout(r, 0));
        expect(closedSpy).toHaveBeenCalledTimes(1);
        expect(visibleSpy).toHaveBeenCalledWith(false);
        expect(afterSpy).not.toHaveBeenCalled();
        expect(continueSpy).not.toHaveBeenCalled();
    });
});
