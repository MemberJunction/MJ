import { Component } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { AdminSection, BaseAdminContainerComponent } from './base-admin-container.component';

/**
 * Admin -> Identity & Access. Grouped into Directory & Apps, Access Control
 * (Security Center, Authorizations, Permissions), and Secrets & APIs (Credentials hub, API Keys).
 */
@RegisterClass(BaseResourceComponent, 'AdminIdentityAccess')
@Component({
    standalone: false,
    selector: 'mj-admin-identity-access',
    templateUrl: './admin-container.component.html',
    styleUrls: ['./admin-container.component.css']
})
export class AdminIdentityAccessComponent extends BaseAdminContainerComponent {
    public readonly ContainerTitle = 'Identity & Access';
    public readonly ContainerIcon = 'fa-solid fa-shield-halved';
    public readonly ContainerSubtitle = 'Users, roles, authorizations, security center, credentials, and API keys';
    public override readonly RequiredAuthorizationName = 'Admin: Identity & Access';

    public readonly Sections: AdminSection[] = [
        {
            id: 'users',
            group: 'Directory & Apps',
            label: 'Users',
            icon: 'fa-solid fa-users',
            description: 'Manage user accounts',
            source: { kind: 'dashboard', dashboardName: 'User Management' }
        },
        {
            id: 'roles',
            group: 'Directory & Apps',
            label: 'Roles',
            icon: 'fa-solid fa-user-shield',
            description: 'Define roles and assignments',
            source: { kind: 'dashboard', dashboardName: 'Role Management' }
        },
        {
            id: 'apps',
            group: 'Directory & Apps',
            label: 'Apps',
            icon: 'fa-solid fa-th-large',
            description: 'Application configuration',
            source: { kind: 'dashboard', dashboardName: 'Application Management' }
        },
        {
            id: 'app-roles',
            group: 'Directory & Apps',
            label: 'App Roles',
            icon: 'fa-solid fa-people-roof',
            description: 'Role assignments per application',
            source: { kind: 'resource', driverClass: 'ApplicationRolesResource' }
        },
        {
            id: 'security',
            aliases: ['permissions'],
            group: 'Access Control',
            label: 'Security Center',
            icon: 'fa-solid fa-lock',
            description: 'Entity, field, and role-based access control',
            source: { kind: 'dashboard', dashboardName: 'Security Center' }
        },
        {
            id: 'authorizations',
            group: 'Access Control',
            label: 'Authorizations',
            icon: 'fa-solid fa-key',
            description: 'Named MJ: Authorizations hierarchy and role grants',
            source: { kind: 'resource', driverClass: 'AdminAuthorizationsResource' }
        },
        {
            id: 'user-access',
            group: 'Access Control',
            label: 'User Access',
            icon: 'fa-solid fa-user-check',
            description: 'Unified per-user permission grants across domains',
            source: { kind: 'resource', driverClass: 'PermissionsUserAccessResource' }
        },
        {
            id: 'resource-access',
            group: 'Access Control',
            label: 'Resource Access',
            icon: 'fa-solid fa-cube',
            description: 'Resource permission matrix across roles and users',
            source: { kind: 'resource', driverClass: 'PermissionsResourceAccessResource' }
        },
        {
            id: 'permission-audit',
            group: 'Access Control',
            label: 'Permission Audit',
            icon: 'fa-solid fa-clock-rotate-left',
            description: 'Audit trail of permission changes',
            source: { kind: 'resource', driverClass: 'PermissionsAuditLogResource' }
        },
        {
            id: 'credentials',
            group: 'Secrets & APIs',
            label: 'Credentials',
            icon: 'fa-solid fa-vault',
            description: 'Vault, types, categories & audit',
            children: [
                {
                    id: 'credentials-overview',
                    aliases: ['credentials'],
                    label: 'Overview',
                    icon: 'fa-solid fa-chart-pie',
                    description: '',
                    source: { kind: 'resource', driverClass: 'CredentialsOverviewResource' }
                },
                {
                    id: 'credentials-list',
                    label: 'Stored Credentials',
                    icon: 'fa-solid fa-key',
                    description: '',
                    source: { kind: 'resource', driverClass: 'CredentialsListResource' }
                },
                {
                    id: 'credentials-types',
                    label: 'Types',
                    icon: 'fa-solid fa-shapes',
                    description: '',
                    source: { kind: 'resource', driverClass: 'CredentialsTypesResource' }
                },
                {
                    id: 'credentials-categories',
                    label: 'Categories',
                    icon: 'fa-solid fa-folder-tree',
                    description: '',
                    source: { kind: 'resource', driverClass: 'CredentialsCategoriesResource' }
                },
                {
                    id: 'credentials-audit',
                    label: 'Audit Log',
                    icon: 'fa-solid fa-clipboard-list',
                    description: '',
                    source: { kind: 'resource', driverClass: 'CredentialsAuditResource' }
                }
            ]
        },
        {
            id: 'api-keys-group',
            group: 'Secrets & APIs',
            label: 'API Keys',
            icon: 'fa-solid fa-code-branch',
            description: 'Keys, apps, scopes & usage',
            children: [
                {
                    id: 'api-keys',
                    label: 'Keys',
                    icon: 'fa-solid fa-key',
                    description: '',
                    source: {
                        kind: 'resource',
                        driverClass: 'APIKeysResource',
                        config: { embeddedInAdmin: true, initialTab: 'keys' }
                    }
                },
                {
                    id: 'api-keys-applications',
                    label: 'Applications',
                    icon: 'fa-solid fa-cube',
                    description: '',
                    source: {
                        kind: 'resource',
                        driverClass: 'APIKeysResource',
                        config: { embeddedInAdmin: true, initialTab: 'applications' }
                    }
                },
                {
                    id: 'api-keys-scopes',
                    label: 'Scopes',
                    icon: 'fa-solid fa-shield-halved',
                    description: '',
                    source: {
                        kind: 'resource',
                        driverClass: 'APIKeysResource',
                        config: { embeddedInAdmin: true, initialTab: 'scopes' }
                    }
                },
                {
                    id: 'api-keys-usage',
                    label: 'Usage Analytics',
                    icon: 'fa-solid fa-chart-line',
                    description: '',
                    source: {
                        kind: 'resource',
                        driverClass: 'APIKeysResource',
                        config: { embeddedInAdmin: true, initialTab: 'usage' }
                    }
                }
            ]
        }
    ];
}
