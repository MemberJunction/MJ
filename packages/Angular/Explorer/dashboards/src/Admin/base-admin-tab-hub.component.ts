import {
    ChangeDetectorRef,
    ComponentRef,
    Directive,
    OnDestroy,
    OnInit,
    Type,
    ViewChild,
    ViewContainerRef,
    inject,
} from '@angular/core';
import { MJGlobal } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

/** A single sub-tab hosted inside a {@link BaseAdminTabHubComponent}. */
export interface AdminHubTab {
    /** Stable tab key used for `<mj-tab-nav>` and `?tab=` deep links. */
    key: string;
    /** Optional legacy section alias ids that pre-select this tab (e.g. `credentials-audit`). */
    aliases?: string[];
    label: string;
    icon: string;
    subtitle: string;
    driverClass: string;
}

/**
 * Shared base for tabbed sub-page wrappers inside an Admin left-nav container
 * (e.g. Credentials Hub, Runtime Inspector). Renders `<mj-page-header-interior>`
 * with `<mj-tab-nav>` and keeps child resource components cached across tab switches.
 */
@Directive()
export abstract class BaseAdminTabHubComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    public abstract readonly HubAriaLabel: string;
    public abstract readonly Tabs: AdminHubTab[];

    @ViewChild('tabHost', { read: ViewContainerRef, static: true })
    protected tabHost!: ViewContainerRef;

    public ActiveTabKey = '';
    public IsLoading = false;
    public LoadError: string | null = null;

    protected readonly cdr = inject(ChangeDetectorRef);
    protected readonly cache = new Map<string, ComponentRef<unknown>>();
    protected currentTabKey: string | null = null;

    public get TabNavItems(): Array<{ key: string; icon: string; label: string }> {
        return this.Tabs.map((t) => ({ key: t.key, icon: t.icon, label: t.label }));
    }

    public get ActiveTab(): AdminHubTab | undefined {
        return this.Tabs.find((t) => t.key === this.ActiveTabKey) ?? this.Tabs[0];
    }

    public override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const cfg = this.Data?.Configuration as Record<string, unknown> | undefined;
        const initialAlias = typeof cfg?.['initialSubSection'] === 'string' ? cfg['initialSubSection'] : null;
        const queryTab = this.GetQueryParams()['tab'];
        const target = this.findTab(queryTab) ?? this.findTab(initialAlias) ?? this.Tabs[0];
        if (target) {
            await this.selectTab(target);
        }
        this.NotifyLoadComplete();
    }

    public override ngOnDestroy(): void {
        for (const ref of this.cache.values()) {
            try { ref.destroy(); } catch { /* ignore */ }
        }
        this.cache.clear();
        this.currentTabKey = null;
        super.ngOnDestroy();
    }

    protected override onTabIdRebound(tabId: string): void {
        for (const ref of this.cache.values()) {
            const inst = ref.instance as BaseResourceComponent | undefined;
            if (inst) {
                inst.ParentTabId = tabId;
            }
        }
    }

    public OnTabChange(key: string): void {
        const tab = this.findTab(key);
        if (tab && tab.key !== this.ActiveTabKey) {
            void this.selectTab(tab);
        }
    }

    protected findTab(id: string | null | undefined): AdminHubTab | undefined {
        if (!id) return undefined;
        return this.Tabs.find((t) => t.key === id) ?? this.Tabs.find((t) => t.aliases?.includes(id));
    }

    private async selectTab(tab: AdminHubTab): Promise<void> {
        if (tab.key === this.ActiveTabKey) return;
        this.ActiveTabKey = tab.key;
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();

        try {
            this.detachCurrent();
            const cached = this.cache.get(tab.key);
            if (cached) {
                this.tabHost.insert(cached.hostView);
                this.currentTabKey = tab.key;
                this.keepOnlyActiveAttached();
                return;
            }

            const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseResourceComponent, tab.driverClass);
            if (!reg) {
                this.LoadError = `Component "${tab.driverClass}" is not registered.`;
                return;
            }
            const ref = this.tabHost.createComponent(reg.SubClass as Type<BaseResourceComponent>);
            const instance = ref.instance as BaseResourceComponent;
            instance.ParentTabId = this.getTabId();
            if (this.Data) {
                instance.Data = this.Data;
            }
            this.cache.set(tab.key, ref);
            this.currentTabKey = tab.key;
            this.keepOnlyActiveAttached();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    private detachCurrent(): void {
        if (!this.currentTabKey) return;
        const cur = this.cache.get(this.currentTabKey);
        if (!cur) return;
        const idx = this.tabHost.indexOf(cur.hostView);
        if (idx >= 0) this.tabHost.detach(idx);
    }

    private keepOnlyActiveAttached(): void {
        const activeView = this.cache.get(this.ActiveTabKey)?.hostView ?? null;
        for (let i = this.tabHost.length - 1; i >= 0; i--) {
            if (this.tabHost.get(i) !== activeView) {
                this.tabHost.detach(i);
            }
        }
        if (activeView && this.tabHost.indexOf(activeView) < 0) {
            this.tabHost.insert(activeView);
        }
        this.currentTabKey = activeView ? this.ActiveTabKey : null;
    }
}
