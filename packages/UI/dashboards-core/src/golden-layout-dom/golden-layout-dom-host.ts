/**
 * @fileoverview Pure-JS (zero Angular) Golden Layout 2.x DOM adapter.
 * Exported exclusively from `@memberjunction/dashboards-core/golden-layout-dom` so the main
 * `@memberjunction/dashboards-core` entrypoint remains 100% DOM-free for React Native / Hermes / Node.
 */

import { Subject, BehaviorSubject } from 'rxjs';
import {
    LayoutConfig,
    ResolvedLayoutConfig,
    JsonValue,
    ComponentItemConfig,
    VirtualLayout,
} from 'golden-layout';
import type { ComponentContainer, EventEmitter, Stack, Tab } from 'golden-layout';
import type { DashboardPanel, GoldenLayoutConfigLike, LayoutChangedEvent } from '../dashboard-types.js';
import {
    BuildStackPartActions,
    LabelStackPartActions,
    STACK_PART_ACTIONS_CLASS,
    type StackAction,
    type StackActionEvent,
} from './stack-part-actions.js';

interface GLVirtualLayout {
    rootItem: GLLayoutItem | null;
    on(event: 'itemCreated', callback: (event: EventEmitter.BubblingEvent) => void): void;
    on(event: 'tabCreated', callback: (tab: Tab) => void): void;
    on(event: string, callback: (item?: unknown) => void): void;
    destroy(): void;
    loadLayout(config: LayoutConfig): void;
    saveLayout(): ResolvedLayoutConfig;
    addItemAtLocation(config: ComponentItemConfig, location: Array<{ typeId: number }>): void;
    addComponent(componentType: string, componentState: Record<string, unknown>, title: string): void;
    setSize(width: number, height: number): void;
}

interface GLLayoutItem {
    type: string;
    contentItems?: GLLayoutItem[];
    container?: ComponentContainer;
    addItem(config: ComponentItemConfig): void;
}

/** Location specifier for adding panels in Golden Layout. */
export interface LayoutLocation {
    targetPanelId?: string; // case-violation-ok-legacy-back-compat: matches existing GoldenLayoutWrapperService API
    position?: 'left' | 'right' | 'top' | 'bottom' | 'tab'; // case-violation-ok-legacy-back-compat: matches existing GoldenLayoutWrapperService API
}

/** Panel component factory function invoked lazily when a Golden Layout panel is first shown. */
export type PanelComponentFactory = (panel: DashboardPanel, container: HTMLElement) => void;

/** The height of a stack header (part tabs and part buttons), in pixels. */
export const DASHBOARD_STACK_HEADER_HEIGHT = 44; // Matches viewer CSS stack header height

/** Room Golden Layout keeps beside a stack's tabs, in pixels. */
export const DASHBOARD_TAB_CONTROL_OFFSET = 78; // Matches viewer CSS tab controls width

/**
 * Pure-JS Golden Layout 2.x VirtualLayout host controller (zero Angular).
 */
export class GoldenLayoutDomHost {
    private initialized = false;
    private layout: GLVirtualLayout | null = null;
    private containerElement: HTMLElement | null = null;
    private componentFactory: PanelComponentFactory | null = null;
    private containerMap = new Map<string, ComponentContainer>();
    private isEditing = false;
    private loadedPanels = new Set<string>();

    public OnLayoutChanged = new Subject<LayoutChangedEvent>();
    public OnPanelClosed = new Subject<string>();
    public OnPanelMaximized = new Subject<{ panelId: string; maximized: boolean }>();
    public OnPanelSelected = new Subject<string>();
    public OnStackAction = new Subject<StackActionEvent>();
    public Panels$ = new BehaviorSubject<string[]>([]);

    public get IsEditing(): boolean {
        return this.isEditing;
    }

    public Initialize(
        container: HTMLElement,
        savedLayout: ResolvedLayoutConfig | LayoutConfig | GoldenLayoutConfigLike | null,
        componentFactory: PanelComponentFactory,
        isEditing = false,
    ): void {
        this.componentFactory = componentFactory;
        this.containerElement = container;
        this.isEditing = isEditing;

        this.layout = new VirtualLayout(
            container,
            this.bindComponentEventListener.bind(this) as VirtualLayout.BindComponentEventHandler,
            this.unbindComponentEventListener.bind(this) as VirtualLayout.UnbindComponentEventHandler,
        ) as unknown as GLVirtualLayout;

        (this.layout as unknown as { resizeWithContainerAutomatically: boolean }).resizeWithContainerAutomatically = true;

        this.layout.on('stateChanged', () => {
            this.emitLayoutChanged('resize');
        });
        this.layout.on('itemCreated', (event: EventEmitter.BubblingEvent) => this.onItemCreated(event));
        this.layout.on('tabCreated', (tab: Tab) => this.onTabCreated(tab));

        const glConfig = this.buildLayoutConfig(savedLayout as ResolvedLayoutConfig | LayoutConfig | null);
        this.layout.loadLayout(glConfig);

        const size = this.containerLayoutSize(container);
        this.layout.setSize(size.width, size.height);

        this.initialized = true;
        this.updatePanelsList();
    }

    public UpdateSize(): void {
        if (this.layout && this.containerElement) {
            const size = this.containerLayoutSize(this.containerElement);
            if (size.width > 0 && size.height > 0) {
                this.layout.setSize(size.width, size.height);
            }
        }
    }

    public IsInitialized(): boolean {
        return this.initialized;
    }

    public Destroy(): void {
        if (this.layout) {
            this.layout.destroy();
            this.layout = null;
        }
        this.containerMap.clear();
        this.loadedPanels.clear();
        this.initialized = false;
        this.componentFactory = null;
        this.containerElement = null;
    }

    public AddPanel(panel: DashboardPanel, _location?: LayoutLocation): void {
        if (!this.layout) return;

        const existingStack = this.findFirstStack();
        if (existingStack) {
            const componentConfig: ComponentItemConfig = {
                type: 'component',
                componentType: 'dashboard-panel',
                componentState: panel as unknown as JsonValue,
                title: panel.title,
                isClosable: true,
            };
            existingStack.addItem(componentConfig);
        } else {
            this.layout.addComponent(
                'dashboard-panel',
                panel as unknown as Record<string, unknown>,
                panel.title,
            );
        }
        this.emitLayoutChanged('resize');
    }

    public RemovePanel(panelId: string): void {
        const container = this.containerMap.get(panelId);
        if (container) {
            container.close();
        }
    }

    public SplitHorizontal(panelId: string, newPanel: DashboardPanel): void {
        this.AddPanel(newPanel, { targetPanelId: panelId, position: 'right' });
    }

    public SplitVertical(panelId: string, newPanel: DashboardPanel): void {
        this.AddPanel(newPanel, { targetPanelId: panelId, position: 'bottom' });
    }

    public AddToStack(panelId: string, newPanel: DashboardPanel): void {
        this.AddPanel(newPanel, { targetPanelId: panelId, position: 'tab' });
    }

    public MaximizePanel(panelId: string): void {
        this.OnPanelMaximized.next({ panelId, maximized: true });
    }

    public RestorePanel(panelId: string): void {
        this.OnPanelMaximized.next({ panelId, maximized: false });
    }

    public FocusPanel(panelId: string): void {
        const container = this.containerMap.get(panelId);
        if (container) {
            container.focus();
        }
    }

    public GetLayoutConfig(): ResolvedLayoutConfig | null {
        if (!this.layout) return null;
        try {
            return this.layout.saveLayout();
        } catch (error) {
            console.error('[GoldenLayoutDomHost] Failed to save layout:', error);
            return null;
        }
    }

    public GetPanelContainer(panelId: string): HTMLElement | null {
        const container = this.containerMap.get(panelId);
        return container?.element || null;
    }

    public GetPanelIds(): string[] {
        return Array.from(this.containerMap.keys());
    }

    public SetEditingMode(isEditing: boolean): void {
        this.isEditing = isEditing;
    }

    private buildLayoutConfig(savedLayout: ResolvedLayoutConfig | LayoutConfig | null): LayoutConfig {
        const baseSettings: LayoutConfig = {
            settings: {
                reorderEnabled: this.isEditing,
                tabControlOffset: DASHBOARD_TAB_CONTROL_OFFSET,
            },
            dimensions: {
                headerHeight: DASHBOARD_STACK_HEADER_HEIGHT,
            },
            header: {
                show: 'top',
                popout: false,
                maximise: false,
                close: this.isEditing ? 'tab' : false,
            },
            root: undefined,
        };

        if (savedLayout && savedLayout.root) {
            try {
                if (!this.isValidLayoutConfig(savedLayout)) {
                    console.warn('[GoldenLayoutDomHost] Invalid saved layout structure, using default');
                    return baseSettings;
                }

                const convertedConfig: LayoutConfig = LayoutConfig.isResolved(savedLayout)
                    ? LayoutConfig.fromResolved(savedLayout)
                    : savedLayout;

                return {
                    ...convertedConfig,
                    settings: { ...convertedConfig.settings, ...baseSettings.settings },
                    dimensions: { ...convertedConfig.dimensions, ...baseSettings.dimensions },
                    header: { ...convertedConfig.header, ...baseSettings.header },
                };
            } catch (err) {
                console.error('[GoldenLayoutDomHost] Error converting saved layout, using default:', err);
            }
        }

        return baseSettings;
    }

    private isValidLayoutConfig(config: ResolvedLayoutConfig | LayoutConfig): boolean {
        if (!config || !config.root || !config.root.type) return false;
        return this.validateLayoutItem(config.root);
    }

    private validateLayoutItem(item: unknown): boolean {
        if (!item || typeof item !== 'object') return false;
        const layoutItem = item as Record<string, unknown>;
        if (!layoutItem['type']) return false;
        const content = layoutItem['content'] as unknown[] | undefined;
        if (content && Array.isArray(content)) {
            for (const child of content) {
                if (!this.validateLayoutItem(child)) return false;
            }
        }
        return true;
    }

    private containerLayoutSize(container: HTMLElement): { width: number; height: number } {
        return { width: container.offsetWidth, height: container.offsetHeight };
    }

    private bindComponentEventListener(
        container: ComponentContainer,
        _itemConfig: { componentState: Record<string, unknown> },
    ): { component: HTMLElement; virtual: boolean } {
        const panel = container.state as unknown as DashboardPanel;

        const wrapper = document.createElement('div');
        wrapper.className = 'dashboard-panel-content';
        wrapper.style.width = '100%';
        wrapper.style.height = '100%';
        wrapper.style.overflow = 'auto';

        if (!panel?.id) {
            wrapper.innerHTML = '<div class="panel-error">No panel ID provided</div>';
        } else {
            wrapper.dataset['panelId'] = panel.id;
            this.containerMap.set(panel.id, container);
            container.setTitle(panel.title);

            const iconClass = panel.icon || 'fa-solid fa-cube';
            this.addIconToTab(container, iconClass);

            wrapper.innerHTML = `
                <div class="panel-loading" style="display: flex; align-items: center; justify-content: center; height: 100%; color: var(--mj-text-secondary);">
                    <i class="fa-solid fa-spinner fa-spin" style="margin-right: 8px;"></i>
                    Loading...
                </div>
            `;

            container.on('beforeComponentRelease', () => {
                this.containerMap.delete(panel.id);
                this.loadedPanels.delete(panel.id);
                this.OnPanelClosed.next(panel.id);
                this.updatePanelsList();
            });

            container.on('show', () => {
                if (!this.loadedPanels.has(panel.id)) {
                    wrapper.innerHTML = '';
                    if (this.componentFactory) {
                        this.componentFactory(panel, wrapper);
                    }
                    this.loadedPanels.add(panel.id);
                }
                this.OnPanelSelected.next(panel.id);
            });

            this.updatePanelsList();
        }

        container.element.appendChild(wrapper);
        return { component: wrapper, virtual: false };
    }

    private unbindComponentEventListener(_container: ComponentContainer): void {
        // Cleanup handled in beforeComponentRelease
    }

    private onItemCreated(event: EventEmitter.BubblingEvent): void {
        const item = event.target;
        if (!isStack(item)) return;
        this.addTabListAria(item);
        if (this.isEditing) {
            this.addStackActions(item);
        }
    }

    private addTabListAria(stack: Stack): void {
        const header = stack.header;
        if (header.tabsContainerElement.getAttribute('role') === 'tablist') return;
        header.tabsContainerElement.setAttribute('role', 'tablist');
        header.element.querySelector('.lm_tabdropdown_list')?.setAttribute('role', 'tablist');
        const markSelected = (): void => {
            for (const tab of header.tabs) {
                tab.element.setAttribute('aria-selected', String(tab.isActive));
            }
        };
        stack.on('activeContentItemChanged', markSelected);
        markSelected();
    }

    private addStackActions(stack: Stack): void {
        const controls = stack.header.controlsContainerElement;
        if (controls.querySelector(`.${STACK_PART_ACTIONS_CLASS}`)) return;
        const group = BuildStackPartActions(action => this.emitStackAction(stack, action));
        controls.appendChild(group);
        const relabel = (): void => LabelStackPartActions(group, stack.getActiveComponentItem()?.title ?? '');
        stack.on('activeContentItemChanged', relabel);
        relabel();
    }

    private emitStackAction(stack: Stack, action: StackAction): void {
        const container = stack.getActiveComponentItem()?.container;
        const panelId = container ? this.panelIdOf(container) : null;
        if (panelId) {
            this.OnStackAction.next({ Action: action, PanelId: panelId });
        }
    }

    private panelIdOf(container: ComponentContainer): string | null {
        for (const [panelId, bound] of this.containerMap) {
            if (bound === container) return panelId;
        }
        return null;
    }

    private onTabCreated(tab: Tab): void {
        tab.reorderEnabled = this.isEditing;
        const element = tab.element;
        element.setAttribute('role', 'tab');
        element.tabIndex = 0;
        element.addEventListener('keydown', (event: KeyboardEvent) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                element.click();
            }
        });
    }

    private findFirstStack(): GLLayoutItem | null {
        if (!this.layout || !this.layout.rootItem) return null;
        const findStack = (item: GLLayoutItem): GLLayoutItem | null => {
            if (item.type === 'stack') return item;
            if (item.contentItems) {
                for (const child of item.contentItems) {
                    const found = findStack(child);
                    if (found) return found;
                }
            }
            return null;
        };
        return findStack(this.layout.rootItem);
    }

    private updatePanelsList(): void {
        this.Panels$.next(Array.from(this.containerMap.keys()));
    }

    private emitLayoutChanged(changeType: LayoutChangedEvent['changeType']): void {
        const layoutConfig = this.GetLayoutConfig();
        if (layoutConfig) {
            this.OnLayoutChanged.next({
                layout: layoutConfig as unknown as GoldenLayoutConfigLike,
                changeType,
            });
        }
    }

    private addIconToTab(container: ComponentContainer, iconClass: string): void {
        let normalizedIconClass = iconClass.trim();
        if (!normalizedIconClass.includes('fa-') && !normalizedIconClass.includes('fa ')) {
            normalizedIconClass = `fa-solid fa-${normalizedIconClass}`;
        } else if (!normalizedIconClass.startsWith('fa-') && !normalizedIconClass.startsWith('fa ')) {
            if (!normalizedIconClass.match(/^fa[srldb]?\s/) && !normalizedIconClass.match(/^fa-(solid|regular|light|duotone|brands)\s/)) {
                normalizedIconClass = `fa-solid ${normalizedIconClass}`;
            }
        }

        const tryAddIcon = (): boolean => {
            const tab = container.tab;
            if (!tab) return false;

            const tabElement = tab.element as HTMLElement;
            if (!tabElement) return false;

            if (tabElement.querySelector('.panel-icon')) return true;

            const iconEl = document.createElement('i');
            iconEl.className = `${normalizedIconClass} panel-icon`;
            tabElement.insertBefore(iconEl, tabElement.firstChild);
            return true;
        };

        if (tryAddIcon()) return;
        setTimeout(() => {
            if (tryAddIcon()) return;
            setTimeout(() => {
                tryAddIcon();
            }, 100);
        }, 50);
    }
}

function isStack(item: EventEmitter): item is Stack {
    return 'isStack' in item && item.isStack === true;
}
