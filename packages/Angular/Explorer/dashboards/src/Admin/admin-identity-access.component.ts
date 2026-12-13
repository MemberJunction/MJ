import { Component } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { AdminSection, BaseAdminContainerComponent } from './base-admin-container.component';

/**
 * Admin → Identity & Access. Users, roles, app-role assignments,
 * entity permissions, and API keys.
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
    public readonly ContainerSubtitle = 'Users, roles, permissions, and API keys';

    public readonly Sections: AdminSection[] = [
        {
            id: 'users',
            label: 'Users',
            icon: 'fa-solid fa-users',
            description: 'Manage user accounts',
            source: { kind: 'dashboard', dashboardName: 'User Management' }
        },
        {
            id: 'roles',
            label: 'Roles',
            icon: 'fa-solid fa-user-shield',
            description: 'Define roles and assignments',
            source: { kind: 'dashboard', dashboardName: 'Role Management' }
        },
        {
            id: 'apps',
            label: 'Apps',
            icon: 'fa-solid fa-th-large',
            description: 'Application configuration',
            source: { kind: 'dashboard', dashboardName: 'Application Management' }
        },
        {
            id: 'app-roles',
            label: 'App Roles',
            icon: 'fa-solid fa-people-roof',
            description: 'Role assignments per application',
            source: { kind: 'resource', driverClass: 'ApplicationRolesResource' }
        },
        {
            id: 'security',
            // The section was 'permissions' before the Security Center replaced it.
            aliases: ['permissions'],
            label: 'Security Center',
            icon: 'fa-solid fa-lock',
            description: 'Entity, field, and role-based access control',
            source: { kind: 'dashboard', dashboardName: 'Security Center' }
        },
        {
            id: 'user-access',
            label: 'User Access',
            icon: 'fa-solid fa-user-check',
            description: 'Unified per-user permission grants across domains',
            source: { kind: 'resource', driverClass: 'PermissionsUserAccessResource' }
        },
        {
            id: 'resource-access',
            label: 'Resource Access',
            icon: 'fa-solid fa-cube',
            description: 'Resource permission matrix across roles and users',
            source: { kind: 'resource', driverClass: 'PermissionsResourceAccessResource' }
        },
        {
            id: 'permission-audit',
            label: 'Permission Audit',
            icon: 'fa-solid fa-clock-rotate-left',
            description: 'Audit trail of permission changes',
            source: { kind: 'resource', driverClass: 'PermissionsAuditLogResource' }
        },
        {
            id: 'credentials',
            label: 'Credentials Overview',
            icon: 'fa-solid fa-chart-pie',
            description: 'Credential health, expirations, and coverage',
            source: { kind: 'resource', driverClass: 'CredentialsOverviewResource' }
        },
        {
            id: 'credentials-list',
            label: 'Credentials',
            icon: 'fa-solid fa-vault',
            description: 'Manage stored credentials and service tokens',
            source: { kind: 'resource', driverClass: 'CredentialsListResource' }
        },
        {
            id: 'credentials-types',
            label: 'Credential Types',
            icon: 'fa-solid fa-shapes',
            description: 'Credential schemas and validation rules',
            source: { kind: 'resource', driverClass: 'CredentialsTypesResource' }
        },
        {
            id: 'credentials-categories',
            label: 'Credential Categories',
            icon: 'fa-solid fa-folder-tree',
            description: 'Group credentials into organizational folders',
            source: { kind: 'resource', driverClass: 'CredentialsCategoriesResource' }
        },
        {
            id: 'credentials-audit',
            label: 'Credential Audit',
            icon: 'fa-solid fa-clipboard-list',
            description: 'Credential usage and rotation audit log',
            source: { kind: 'resource', driverClass: 'CredentialsAuditResource' }
        },
        {
            id: 'api-keys',
            label: 'API Keys',
            icon: 'fa-solid fa-key',
            description: 'API authentication and scopes',
            source: { kind: 'resource', driverClass: 'APIKeysResource' }
        }
    ];
}
