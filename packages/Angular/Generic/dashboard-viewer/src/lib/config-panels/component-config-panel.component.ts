import { Component, ChangeDetectorRef, OnInit } from '@angular/core';
import { RunView } from '@memberjunction/core';
import type { MJComponentEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { IsJsonObject, type JsonObject } from '@memberjunction/interactive-component-types';
import { BaseConfigPanel } from './base-config-panel';
import { PanelConfig } from '../models/dashboard-types';
import {
    COMPILED_WIDGET_CLASS_KEY,
    COMPONENT_NAME_KEY,
    COMPONENT_NAMESPACE_KEY,
    COMPONENT_VERSION_KEY,
    DRIVER_CLASS_KEY,
} from '../models/dashboard-part-interfaces';
import { DiscoverCompiledWidgets } from '../models/widget-discovery';
import { BaseDashboardPart } from '../parts/base-dashboard-part';

/** One registered component version (Runtime ComponentSpec or Compiled Angular Part), as the picker lists it. */
export interface ComponentPickerItem {
    Name: string;
    Namespace: string | null;
    Version: string;
    Title: string | null;
    ExecutionMode?: MJComponentEntity['ExecutionMode'] | null;
    DriverClass?: string | null;
    Application?: string | null;
}

/** The most components the picker lists for one search. */
const MAX_LISTED = 200; // Caps picker DOM rows to keep filtering responsive on large registries

/**
 * Configuration panel for Interactive Component AND Compiled Angular Part dashboard parts:
 * pick a registered component (`MJ: Components` Runtime spec or Compiled Angular `DriverClass`),
 * and optionally pin a version for runtime specs (otherwise the part shows the highest version).
 * Loads only the light columns, never the large Specification.
 */
@RegisterClass(BaseConfigPanel, 'ComponentPanelConfigDialog')
@Component({
    standalone: false,
    selector: 'mj-component-config-panel',
    templateUrl: './component-config-panel.component.html',
    styleUrls: ['./config-panel.component.css']
})
export class ComponentConfigPanelComponent extends BaseConfigPanel implements OnInit {
    public Title = '';
    public ComponentName = '';
    public ComponentNamespace: string | null = null;
    /** A pinned version, or '' for the highest (Runtime specs only). */
    public ComponentVersion = '';
    /** Registered `BaseDashboardPart` ClassFactory key when a Compiled Angular Part is selected. */
    public CompiledWidgetClassName = '';
    public SearchText = '';
    public Components: ComponentPickerItem[] = [];
    public IsLoadingList = false;
    public ComponentError = '';

    private loaded = false;
    private preservedProps: JsonObject | null = null;

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public ngOnInit(): void {
        void this.loadComponents();
    }

    /** True when the active selection targets a Compiled Angular Part via `DriverClass`. */
    public get IsCompiledSelection(): boolean {
        return Boolean(this.CompiledWidgetClassName.trim());
    }

    /** The distinct components matching the search, one entry per compiled driver or runtime namespace/name. */
    public get Matches(): ComponentPickerItem[] {
        const text = this.SearchText.trim().toLowerCase();
        const seen = new Set<string>();
        return this.Components.filter(c => {
            const key = this.pickerItemKey(c);
            if (seen.has(key)) return false;
            seen.add(key);
            return !text || [
                c.Name,
                c.Title ?? '',
                c.Namespace ?? '',
                c.DriverClass ?? '',
                c.Application ?? '',
                c.ExecutionMode ?? '',
            ].some(v => v.toLowerCase().includes(text));
        }).slice(0, MAX_LISTED);
    }

    /** The versions of the chosen runtime component, highest first. */
    public get Versions(): string[] {
        if (this.IsCompiledSelection) return [];
        return this.Components
            .filter(c => !this.isCompiledItem(c) && c.Name === this.ComponentName && (c.Namespace ?? null) === this.ComponentNamespace)
            .map(c => c.Version)
            .filter(Boolean);
    }

    /** Stable tracking key for `@for` over picker items. */
    public ItemTrackKey(item: ComponentPickerItem): string {
        return this.pickerItemKey(item);
    }

    /** Concise secondary metadata line displayed beneath the component title in the picker. */
    public ItemMetaLabel(item: ComponentPickerItem): string {
        if (this.isCompiledItem(item)) {
            const appPrefix = item.Application?.trim() ? `${item.Application.trim()} · ` : '';
            return `${appPrefix}${item.DriverClass?.trim() || item.Name} (Compiled)`;
        }
        const appPrefix = item.Application?.trim() ? `${item.Application.trim()} · ` : '';
        return `${appPrefix}${item.Namespace ? `${item.Namespace}/` : ''}${item.Name}`;
    }

    public initFromConfig(config: PanelConfig | null): void {
        const own = config?.type === 'Component' ? config : null;
        const rawCompiled = readConfigString(own, COMPILED_WIDGET_CLASS_KEY) ?? readConfigString(own, DRIVER_CLASS_KEY) ?? '';
        this.CompiledWidgetClassName = rawCompiled;
        this.ComponentName = rawCompiled ? '' : (readConfigString(own, COMPONENT_NAME_KEY) ?? '');
        this.ComponentNamespace = rawCompiled ? null : (readConfigString(own, COMPONENT_NAMESPACE_KEY) ?? null);
        this.ComponentVersion = rawCompiled ? '' : (readConfigString(own, COMPONENT_VERSION_KEY) ?? '');
        const rawProps = own?.['props'];
        this.preservedProps = typeof rawProps === 'object' && rawProps !== null && IsJsonObject(rawProps)
            ? { ...rawProps }
            : null;
        this.Title = this.panel?.title || '';
        this.ComponentError = '';
        void this.loadComponents();
    }

    public buildConfig(): PanelConfig {
        const propsFragment = this.preservedProps ? { props: { ...this.preservedProps } } : {};
        if (this.IsCompiledSelection) {
            const driverClass = this.CompiledWidgetClassName.trim();
            return {
                type: 'Component',
                [COMPILED_WIDGET_CLASS_KEY]: driverClass,
                [DRIVER_CLASS_KEY]: driverClass,
                ...propsFragment,
            };
        }
        return {
            type: 'Component',
            [COMPONENT_NAME_KEY]: this.ComponentName || undefined,
            [COMPONENT_NAMESPACE_KEY]: this.ComponentNamespace || undefined,
            [COMPONENT_VERSION_KEY]: this.ComponentVersion || undefined,
            ...propsFragment,
        };
    }

    public override validate(): { valid: boolean; errors: string[] } {
        const hasSelection = Boolean(this.ComponentName || this.CompiledWidgetClassName.trim());
        this.ComponentError = hasSelection ? '' : 'Please select a component';
        return { valid: !this.ComponentError, errors: this.ComponentError ? [this.ComponentError] : [] };
    }

    public getDefaultTitle(): string {
        if (this.IsCompiledSelection) {
            const driver = this.CompiledWidgetClassName.trim().toLowerCase();
            const chosen = this.Components.find(c =>
                this.isCompiledItem(c) && (c.DriverClass?.trim().toLowerCase() === driver || c.Name.trim().toLowerCase() === driver),
            );
            return chosen?.Title || chosen?.Name || this.panel?.title || this.CompiledWidgetClassName.trim() || 'Component';
        }
        const chosen = this.Components.find(c =>
            !this.isCompiledItem(c) && c.Name === this.ComponentName && (c.Namespace ?? null) === this.ComponentNamespace,
        );
        return chosen?.Title || this.ComponentName || 'Component';
    }

    public getTitle(): string {
        return this.Title || this.getDefaultTitle();
    }

    /** True when the item is the chosen component (compiled driver or runtime spec). */
    public IsChosen(item: ComponentPickerItem): boolean {
        if (this.IsCompiledSelection) {
            if (!this.isCompiledItem(item)) return false;
            const target = this.CompiledWidgetClassName.trim().toLowerCase();
            const itemDriver = (item.DriverClass?.trim() || item.Name).toLowerCase();
            return itemDriver === target;
        }
        return !this.isCompiledItem(item)
            && item.Name === this.ComponentName
            && (item.Namespace ?? null) === this.ComponentNamespace;
    }

    /** Chooses a component (compiled Angular part or runtime spec); runtime version resets to highest. */
    public Choose(item: ComponentPickerItem): void {
        if (this.isCompiledItem(item)) {
            this.CompiledWidgetClassName = item.DriverClass?.trim() || item.Name;
            this.ComponentName = '';
            this.ComponentNamespace = null;
            this.ComponentVersion = '';
        } else {
            this.CompiledWidgetClassName = '';
            this.ComponentName = item.Name;
            this.ComponentNamespace = item.Namespace ?? null;
            this.ComponentVersion = '';
        }
        this.ComponentError = '';
        this.emitConfigChanged();
    }

    public OnVersionChange(): void {
        this.emitConfigChanged();
    }

    private isCompiledItem(item: ComponentPickerItem): boolean {
        return item.ExecutionMode === 'Compiled' || Boolean(item.DriverClass?.trim());
    }

    private pickerItemKey(item: ComponentPickerItem): string {
        if (this.isCompiledItem(item)) {
            return `compiled:${(item.DriverClass?.trim() || item.Name || '').toLowerCase()}`;
        }
        return `runtime:${(item.Namespace ?? '').toLowerCase()}/${(item.Name ?? '').toLowerCase()}`;
    }

    /** Loads the light list of components (both Compiled & Runtime) once, merging local ClassFactory compiled widgets as fallback. */
    private async loadComponents(): Promise<void> {
        if (this.loaded) return;
        this.loaded = true;
        this.IsLoadingList = true;
        const p = this.ProviderToUse;
        const result = await RunView.FromMetadataProvider(p).RunView<ComponentPickerItem>({
            EntityName: 'MJ: Components',
            Fields: ['ID', 'Name', 'Namespace', 'Version', 'Title', 'ExecutionMode', 'DriverClass', 'Application'],
            OrderBy: 'Namespace, Name, VersionSequence DESC',
            ResultType: 'simple',
        }, p.CurrentUser);

        const dbItems: ComponentPickerItem[] = result.Success && Array.isArray(result.Results)
            ? result.Results.map(row => ({
                ...row,
                ExecutionMode: row.ExecutionMode ?? (row.DriverClass?.trim() ? 'Compiled' : 'Runtime'),
            }))
            : [];
        const fallbackCompiled: ComponentPickerItem[] = DiscoverCompiledWidgets(BaseDashboardPart).map(w => ({
            Name: w.Name,
            Namespace: w.Namespace ?? null,
            Version: w.Version ?? '',
            Title: w.Title,
            ExecutionMode: 'Compiled',
            DriverClass: w.CompiledWidgetClassName ?? w.WidgetId,
            Application: w.ApplicationName ?? null,
        }));

        const seen = new Set<string>(dbItems.map(item => this.pickerItemKey(item)));
        const merged = [...dbItems];
        for (const item of fallbackCompiled) {
            const key = this.pickerItemKey(item);
            if (!seen.has(key)) {
                seen.add(key);
                merged.push(item);
            }
        }

        this.Components = merged;
        if (!result.Success && merged.length === 0) {
            this.ComponentError = result.ErrorMessage || 'Components could not be loaded';
        }
        this.IsLoadingList = false;
        this.cdr.detectChanges();
    }
}

function readConfigString(config: PanelConfig | null, key: string): string | null {
    const value = config?.[key];
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}
