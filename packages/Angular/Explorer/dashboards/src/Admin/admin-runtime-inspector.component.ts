import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { AdminHubTab, BaseAdminTabHubComponent } from './base-admin-tab-hub.component';

/**
 * Tabbed Runtime Inspector inside Admin -> System & Dev.
 * Consolidates System Diagnostics, Class Registry, Lazy Loading, App State,
 * and Layout inspectors under a single left-rail entry.
 */
@RegisterClass(BaseResourceComponent, 'AdminRuntimeInspectorResource')
@Component({
    standalone: false,
    selector: 'mj-admin-runtime-inspector',
    templateUrl: './admin-tab-hub.component.html',
    styleUrls: ['./admin-tab-hub.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminRuntimeInspectorComponent extends BaseAdminTabHubComponent {
    public readonly HubAriaLabel = 'Runtime Inspector';

    public readonly Tabs: AdminHubTab[] = [
        {
            key: 'diagnostics',
            aliases: ['diagnostics'],
            label: 'Diagnostics',
            icon: 'fa-solid fa-stethoscope',
            subtitle: 'Runtime health, engine registry, and connectivity',
            driverClass: 'SystemDiagnosticsResource',
        },
        {
            key: 'classes',
            aliases: ['classes'],
            label: 'Class Registry',
            icon: 'fa-solid fa-cubes',
            subtitle: 'All @RegisterClass plugin registrations',
            driverClass: 'ClassRegistryInspector',
        },
        {
            key: 'lazy',
            aliases: ['lazy'],
            label: 'Lazy Loading',
            icon: 'fa-solid fa-puzzle-piece',
            subtitle: 'Code-split chunk loading status',
            driverClass: 'LazyModuleStatusInspector',
        },
        {
            key: 'app-state',
            aliases: ['app-state'],
            label: 'App State',
            icon: 'fa-solid fa-magnifying-glass-chart',
            subtitle: 'Snapshot of user, provider, and workspace state',
            driverClass: 'AppStateInspector',
        },
        {
            key: 'layout',
            aliases: ['layout'],
            label: 'Layout',
            icon: 'fa-solid fa-table-columns',
            subtitle: 'Workspace and Golden Layout configuration',
            driverClass: 'LayoutInspector',
        },
    ];

    public override async GetResourceDisplayName(): Promise<string> { return 'Runtime Inspector'; }
    public override async GetResourceIconClass(): Promise<string> { return 'fa-solid fa-microchip'; }
}

/** Retains `AdminRuntimeInspectorComponent` against bundler tree-shaking. */
export function LoadAdminRuntimeInspectorResource(): void {
    void AdminRuntimeInspectorComponent;
}
