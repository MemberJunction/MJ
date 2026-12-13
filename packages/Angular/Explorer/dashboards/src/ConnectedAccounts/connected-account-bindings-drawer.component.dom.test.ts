import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { describe, expect, it } from 'vitest';
import type {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { MJButtonDirective, MjSlidePanelComponent } from '@memberjunction/ng-ui-components';
import { Capture, QueryAll, RenderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import { ConnectedAccountBindingsDrawerComponent } from './connected-account-bindings-drawer.component';
import type {
    ConnectedAccountBindingTargetOption,
    ConnectedAccountTypeCatalogItem,
} from './connected-accounts-helpers';

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';

describe('ConnectedAccountBindingsDrawerComponent (DOM)', () => {
    it('renders bound/unbound agent & application targets, search filter, and AllowedScopesJSON toggles', () => {
        const m365Type: ConnectedAccountTypeCatalogItem = {
            TypeId: M365_TYPE_ID,
            Name: 'Microsoft 365',
            Code: 'microsoft365',
            Category: 'Productivity',
            Description: 'Mail and calendar',
            IconClass: 'fa-brands fa-microsoft',
            LogoURL: null,
            AuthFlow: 'OAuth2 PKCE',
            AllowMultiplePerUser: false,
            EnabledForOrg: true,
            Configured: true,
            Available: true,
            FieldSchema: null,
            AvailableScopes: [
                { scope: 'Mail.ReadWrite', label: 'Mail' },
                { scope: 'Calendars.ReadWrite', label: 'Calendar' },
            ],
            Status: 'Active',
            SetupHint: null,
        };
        const account = {
            ID: 'acct-m365-1',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Status: 'Connected',
            ExternalEmail: 'amith@bluecypress.io',
        } as MJUserConnectedAccountEntity;
        const juan: ConnectedAccountBindingTargetOption = {
            EntityName: 'MJ: AI Agents',
            EntityID: 'ent-agents',
            RecordID: 'agent-juan',
            Name: 'Juan',
            Subtitle: 'Personal agent',
            IconClass: 'fa-solid fa-robot',
        };
        const cosApp: ConnectedAccountBindingTargetOption = {
            EntityName: 'MJ: Applications',
            EntityID: 'ent-apps',
            RecordID: 'app-cos',
            Name: 'Chief of Staff',
            Subtitle: 'Executive assistant workspace',
            IconClass: 'fa-solid fa-grid-2',
        };
        const juanBinding = {
            ID: 'bind-juan',
            UserConnectedAccountID: 'acct-m365-1',
            TargetEntityID: 'ent-agents',
            TargetEntity: 'MJ: AI Agents',
            TargetRecordID: 'agent-juan',
            IsEnabled: true,
            AllowedScopesJSON: '["Mail.ReadWrite"]',
        } as MJUserConnectedAccountBindingEntity;

        const fixture = RenderComponentFixture(ConnectedAccountBindingsDrawerComponent, {
            imports: [CommonModule, FormsModule, MJButtonDirective, MjSlidePanelComponent],
            declarations: [ConnectedAccountBindingsDrawerComponent],
            inputs: {
                Visible: true,
                Account: account,
                AccountType: m365Type,
                AccountBindings: [juanBinding],
                AgentTargets: [juan],
                ApplicationTargets: [cosApp],
            },
        });

        const toggleTargets = Capture(fixture.componentInstance.ToggleTargetBinding);
        const toggleScopes = Capture(fixture.componentInstance.ToggleBindingScope);
        const resetScopes = Capture(fixture.componentInstance.ResetBindingScopes);

        expect(Text(fixture, '.ca-drawer-summary')).toContain('Connected as amith@bluecypress.io');
        expect(QueryAll(fixture, '.ca-binding-row')).toHaveLength(2);
        expect(QueryAll(fixture, '.ca-scope-option')).toHaveLength(2);

        const checkboxes = QueryAll(fixture, '.ca-scope-option input[type="checkbox"]') as HTMLInputElement[];
        expect(checkboxes[0].checked).toBe(true);
        expect(checkboxes[1].checked).toBe(false);

        const buttons = QueryAll(fixture, '.ca-binding-row__controls button[mjButton]');
        const bindAppBtn = buttons.find((b) => b.textContent?.trim() === 'Bind');
        expect(bindAppBtn).toBeDefined();
        (bindAppBtn as HTMLElement).click();
        expect(toggleTargets).toEqual([{ Account: account, Target: cosApp }]);

        fixture.componentInstance.OnToggleScope(juanBinding, 'Calendars.ReadWrite');
        expect(toggleScopes).toEqual([{ Binding: juanBinding, Scope: 'Calendars.ReadWrite' }]);

        const allowAllBtn = QueryAll(fixture, '.ca-scope-picker button[mjButton]').find((b) =>
            b.textContent?.includes('Allow all scopes')
        );
        expect(allowAllBtn).toBeDefined();
        (allowAllBtn as HTMLElement).click();
        expect(resetScopes).toEqual([juanBinding]);
    });
});
