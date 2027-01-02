import { describe, expect, it, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import type { BindingRequestCardModel } from '@memberjunction/connected-accounts-core';
import {
    HasActionableCommandRenderer,
    ResolveActionableCommandRenderer,
} from '@memberjunction/ng-base-types';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    BindingRequestCardComponent,
    BindingRequestDialogComponent,
    BindingRequestDrawerComponent,
    ConnectedAccountsClientService,
    ConnectedAccountsWidgetsModule,
    LoadBindingRequestCommandRenderer,
} from '../public-api';

LoadBindingRequestCommandRenderer();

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

describe('@memberjunction/ng-connected-accounts (L2 Widgets)', () => {
    it('registers BindingRequestCommandRenderer via @RegisterClass(BaseActionableCommandRenderer, "request:binding")', () => {
        expect(HasActionableCommandRenderer('request:binding')).toBe(true);
        const renderer = ResolveActionableCommandRenderer('request:binding');
        expect(renderer).toBeTruthy();
        const desc = renderer?.ResolveComponent({
            Command: { type: 'request:binding', label: 'Allow Pepper' },
            ReadOnly: false,
        });
        expect(desc?.ComponentType).toBe(BindingRequestCardComponent);
        expect(
            renderer?.ResolveComponent({
                Command: { type: 'request:binding', label: 'Allow Pepper' },
                ReadOnly: true,
            })
        ).toBeNull();
    });

    it('renders <mj-binding-request-card> inline and emits ManageDrawerRequested', () => {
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

        const manageSpy = vi.fn();
        fixture.componentInstance.ManageDrawerRequested.subscribe(manageSpy);
        el.querySelector<HTMLButtonElement>('[data-mj-brc-action="manage-all"]')?.click();
        expect(manageSpy).toHaveBeenCalledTimes(1);
    });

    it('renders <mj-binding-request-dialog> when Visible=true and closes on Cancel', () => {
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

        const closedSpy = vi.fn();
        fixture.componentInstance.Closed.subscribe(closedSpy);
        el.querySelector<HTMLButtonElement>('[data-mj-brc-action="cancel"]')?.click();
        expect(closedSpy).toHaveBeenCalledTimes(1);
    });

    it('renders <mj-binding-request-drawer> composing drawer-header card and Access & Bindings drawer', () => {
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

    it('evaluates org-admin status on ConnectedAccountsClientService from provider CurrentUser', () => {
        const svc = new ConnectedAccountsClientService();
        expect(
            svc.IsCurrentUserOrgAdmin({
                CurrentUser: new UserInfo(undefined, { Type: 'Owner          ', UserRoles: [] }),
            } as unknown as Parameters<ConnectedAccountsClientService['IsCurrentUserOrgAdmin']>[0])
        ).toBe(true);
        expect(
            svc.IsCurrentUserOrgAdmin({
                CurrentUser: new UserInfo(undefined, { Type: 'User           ', UserRoles: [{ Role: 'Standard' }] }),
            } as unknown as Parameters<ConnectedAccountsClientService['IsCurrentUserOrgAdmin']>[0])
        ).toBe(false);
    });
});
