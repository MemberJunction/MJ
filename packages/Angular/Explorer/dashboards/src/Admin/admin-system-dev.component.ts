import { Component, OnInit, inject } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { HealthObservatoryService } from '../HealthObservatory/services/health-observatory.service';
import { AdminSection, BaseAdminContainerComponent } from './base-admin-container.component';

/**
 * Admin -> System & Dev. Unified workspace combining Health & Telemetry,
 * Governance & Schema (Execution Limits, Metadata Overrides, Database Designer),
 * and Developer Tools (GraphQL Console, Event Monitor, Settings Explorer, Runtime Inspector).
 */
@RegisterClass(BaseResourceComponent, 'AdminSystemDev')
@Component({
    standalone: false,
    selector: 'mj-admin-system-dev',
    templateUrl: './admin-container.component.html',
    styleUrls: ['./admin-container.component.css']
})
export class AdminSystemDevComponent extends BaseAdminContainerComponent implements OnInit {
    public readonly ContainerTitle = 'System & Dev';
    public readonly ContainerIcon = 'fa-solid fa-heart-pulse';
    public readonly ContainerSubtitle = 'Health probes, telemetry, governance limits, metadata overrides, and developer tools';
    public override readonly RequiredAuthorizationName = 'Admin: System & Dev';

    private readonly healthService = inject(HealthObservatoryService);

    public override async ngOnInit(): Promise<void> {
        if (this.IsAuthorized) {
            void this.loadProbeBadge();
        }
        await super.ngOnInit();
    }

    private async loadProbeBadge(): Promise<void> {
        try {
            const report = await this.healthService.RunHealthCheck('passive', '');
            const sec = this.Sections.find((s) => s.id === 'observatory');
            if (sec && report?.signals) {
                sec.badge = `${report.summaryCounts.green}/${report.signals.length}`;
                this.cdr.markForCheck();
            }
        } catch {
            // Badge is non-critical; ignore transient errors.
        }
    }

    public readonly Sections: AdminSection[] = [
        {
            id: 'observatory',
            aliases: ['probes', 'health'],
            group: 'Health & Telemetry',
            label: 'Health & Probes',
            icon: 'fa-solid fa-stethoscope',
            description: 'Live probes & CRUD verifier',
            source: {
                kind: 'resource',
                driverClass: 'HealthObservatoryResource',
                config: { embeddedInAdmin: true, initialTab: 'probes' }
            }
        },
        {
            id: 'telemetry',
            group: 'Health & Telemetry',
            label: 'Runtime Telemetry & OTEL',
            icon: 'fa-solid fa-chart-line',
            description: '24h ring buffer & OTLP spine',
            source: {
                kind: 'resource',
                driverClass: 'HealthObservatoryResource',
                config: { embeddedInAdmin: true, initialTab: 'telemetry' }
            }
        },
        {
            id: 'telemetry-sharing',
            aliases: ['share'],
            group: 'Health & Telemetry',
            label: 'Share Layer & Privacy',
            icon: 'fa-solid fa-share-nodes',
            description: 'Opt-in consent & JSON preview',
            source: { kind: 'resource', driverClass: 'TelemetrySharingResource' }
        },
        {
            id: 'sql-logging',
            group: 'Health & Telemetry',
            label: 'SQL Logging',
            icon: 'fa-solid fa-file-code',
            description: 'Captured SQL execution logs',
            source: { kind: 'dashboard', dashboardName: 'SQL Logging' }
        },
        {
            id: 'execution-limits',
            aliases: ['limits'],
            group: 'Governance & Schema',
            label: 'Execution Limits',
            icon: 'fa-solid fa-gauge-high',
            description: '5-tier execution limits, budgets, and paused run controls',
            source: { kind: 'resource', driverClass: 'AdminLimitsResource' }
        },
        {
            id: 'record-processes',
            aliases: ['work-queue-processes', 'process-queue'],
            group: 'Governance & Schema',
            label: 'Record Processes',
            icon: 'fa-solid fa-bars-progress',
            description: 'Durable work-queue runs, evenly-spread schedule histograms, cost caps, and pause/resume/cancel controls',
            source: { kind: 'resource', driverClass: 'RecordProcessesQueueResource' }
        },
        {
            id: 'agent-egress-governance',
            aliases: ['egress', 'egress-governance', 'agent-egress'],
            group: 'Governance & Schema',
            label: 'Agent Egress & Safety',
            icon: 'fa-solid fa-shield-virus',
            description: 'Hierarchical agent computer egress policy, upload quotas, dead-drop collusion guard & auditor',
            source: { kind: 'resource', driverClass: 'AdminEgressGovernanceResource' }
        },
        {
            id: 'metadata-overrides',
            aliases: ['overrides'],
            group: 'Governance & Schema',
            label: 'Metadata Overrides',
            icon: 'fa-solid fa-layer-group',
            description: 'Layered Open App and install-wide metadata override triage',
            source: { kind: 'resource', driverClass: 'AdminMetadataOverridesResource' }
        },
        {
            id: 'database-designer',
            group: 'Governance & Schema',
            label: 'Database Designer',
            icon: 'fa-solid fa-wand-magic-sparkles',
            description: 'Create and evolve database entities and fields',
            source: { kind: 'resource', driverClass: 'DatabaseDesignerDashboard' }
        },
        {
            id: 'graphql',
            group: 'Developer Tools',
            label: 'GraphQL Console',
            icon: 'fa-solid fa-code',
            description: 'Run queries against the API',
            source: { kind: 'resource', driverClass: 'GraphQLConsoleInspector' }
        },
        {
            id: 'events',
            group: 'Developer Tools',
            label: 'Event Monitor',
            icon: 'fa-solid fa-bolt',
            description: 'Live tail of MJ events',
            source: { kind: 'resource', driverClass: 'EventMonitorInspector' }
        },
        {
            id: 'settings',
            group: 'Developer Tools',
            label: 'Settings Explorer',
            icon: 'fa-solid fa-sliders',
            description: 'User and instance settings',
            source: { kind: 'resource', driverClass: 'SettingsExplorerInspector' }
        },
        {
            id: 'runtime-inspector',
            group: 'Developer Tools',
            label: 'Runtime Inspector',
            icon: 'fa-solid fa-microchip',
            description: 'Diagnostics, classes, state & layout',
            children: [
                {
                    id: 'diagnostics',
                    label: 'Diagnostics',
                    icon: 'fa-solid fa-stethoscope',
                    description: '',
                    source: { kind: 'resource', driverClass: 'SystemDiagnosticsResource' }
                },
                {
                    id: 'classes',
                    label: 'Class Registry',
                    icon: 'fa-solid fa-cubes',
                    description: '',
                    source: { kind: 'resource', driverClass: 'ClassRegistryInspector' }
                },
                {
                    id: 'lazy',
                    label: 'Lazy Loading',
                    icon: 'fa-solid fa-puzzle-piece',
                    description: '',
                    source: { kind: 'resource', driverClass: 'LazyModuleStatusInspector' }
                },
                {
                    id: 'app-state',
                    label: 'App State',
                    icon: 'fa-solid fa-magnifying-glass-chart',
                    description: '',
                    source: { kind: 'resource', driverClass: 'AppStateInspector' }
                },
                {
                    id: 'layout',
                    label: 'Layout',
                    icon: 'fa-solid fa-table-columns',
                    description: '',
                    source: { kind: 'resource', driverClass: 'LayoutInspector' }
                }
            ]
        }
    ];
}

/** Retains `AdminSystemDevComponent` against bundler tree-shaking. */
export function LoadAdminSystemDev(): void {
    void AdminSystemDevComponent;
}
