import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { AdminHubTab, BaseAdminTabHubComponent } from './base-admin-tab-hub.component';

/**
 * Tabbed Credentials hub inside Admin -> Identity & Access.
 * Consolidates all five Credentials views under one left-rail entry while
 * preserving deep-link aliases (`credentials-list`, `credentials-types`, etc.).
 */
@RegisterClass(BaseResourceComponent, 'AdminCredentialsHubResource')
@Component({
    standalone: false,
    selector: 'mj-admin-credentials-hub',
    templateUrl: './admin-tab-hub.component.html',
    styleUrls: ['./admin-tab-hub.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminCredentialsHubComponent extends BaseAdminTabHubComponent {
    public readonly HubAriaLabel = 'Credentials';

    public readonly Tabs: AdminHubTab[] = [
        {
            key: 'overview',
            aliases: ['credentials'],
            label: 'Overview',
            icon: 'fa-solid fa-chart-pie',
            subtitle: 'Credential health, expirations, and coverage',
            driverClass: 'CredentialsOverviewResource',
        },
        {
            key: 'list',
            aliases: ['credentials-list'],
            label: 'Credentials',
            icon: 'fa-solid fa-vault',
            subtitle: 'Manage stored credentials and service tokens',
            driverClass: 'CredentialsListResource',
        },
        {
            key: 'types',
            aliases: ['credentials-types'],
            label: 'Types',
            icon: 'fa-solid fa-shapes',
            subtitle: 'Credential schemas and validation rules',
            driverClass: 'CredentialsTypesResource',
        },
        {
            key: 'categories',
            aliases: ['credentials-categories'],
            label: 'Categories',
            icon: 'fa-solid fa-folder-tree',
            subtitle: 'Group credentials into organizational folders',
            driverClass: 'CredentialsCategoriesResource',
        },
        {
            key: 'audit',
            aliases: ['credentials-audit'],
            label: 'Audit Log',
            icon: 'fa-solid fa-clipboard-list',
            subtitle: 'Credential usage and rotation audit log',
            driverClass: 'CredentialsAuditResource',
        },
    ];

    public override async GetResourceDisplayName(): Promise<string> { return 'Credentials'; }
    public override async GetResourceIconClass(): Promise<string> { return 'fa-solid fa-vault'; }
}

/** Retains `AdminCredentialsHubComponent` against bundler tree-shaking. */
export function LoadAdminCredentialsHubResource(): void {
    void AdminCredentialsHubComponent;
}
