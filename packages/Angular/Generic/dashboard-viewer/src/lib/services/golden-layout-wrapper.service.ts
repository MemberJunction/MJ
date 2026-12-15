import { Injectable } from '@angular/core';
import { Subject, BehaviorSubject } from 'rxjs';
import {
    LayoutConfig,
    ResolvedLayoutConfig,
    JsonValue,
    ComponentItemConfig,
    VirtualLayout
} from 'golden-layout';
import type { ComponentContainer, EventEmitter, Stack, Tab } from 'golden-layout';
import {
    DashboardPanel,
    LayoutChangedEvent
} from '../models/dashboard-types';
import { BuildStackPartActions, LabelStackPartActions, STACK_PART_ACTIONS_CLASS } from './stack-part-actions';

// Golden Layout interfaces for VirtualLayout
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

/**
 * Location specifier for adding panels
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LayoutLocation {
    /** Target panel ID (add next to this panel) */
    targetPanelId?: string;
    /** Position relative to target */
    position?: 'left' | 'right' | 'top' | 'bottom' | 'tab';
}

/**
 * Panel component factory function type.
 * Receives the full DashboardPanel from GL's componentState (single source of truth).
 */
export type PanelComponentFactory = (panel: DashboardPanel, container: HTMLElement) => void;

/** What a part button in a stack header asks for. */
export type StackAction = 'edit' | 'remove';

/** A click on a stack header's part button: the action, and the panel in the stack's active tab. */
export interface StackActionEvent {
    Action: StackAction;
    PanelId: string;
}

/** The height of a stack header (part tabs and part buttons), in pixels. The viewer CSS uses the same value. */
export const DASHBOARD_STACK_HEADER_HEIGHT = 44;

/** Room Golden Layout keeps beside a stack's tabs, in pixels: the tab track's inset, borders and padding, the tab dropdown button with its gaps, and the controls' inset. The viewer CSS uses the same values. */
export const DASHBOARD_TAB_CONTROL_OFFSET = 78;

/**
 * Service that wraps Golden Layout for Angular integration.
 * Uses Golden Layout 2.6.0 VirtualLayout API.
 *
 * DESIGN: This service works with GL's native ResolvedLayoutConfig format.
 * Full DashboardPanel objects are stored in componentState - no conversion needed.
 */
@Injectable()
export class GoldenLayoutWrapperService {
    private _initialized = false;
    private _layout: GLVirtualLayout | null = null;
    private _containerElement: HTMLElement | null = null;
    private _componentFactory: PanelComponentFactory | null = null;
    private _containerMap = new Map<string, ComponentContainer>();
    private _isEditing = false;
    /** Tracks which panels have been lazily loaded (content created) */
    private _loadedPanels = new Set<string>();

    /** Emitted when layout configuration changes */
    public OnLayoutChanged = new Subject<LayoutChangedEvent>();

    /** @deprecated Use {@link OnLayoutChanged}. */
    public get onLayoutChanged() {
        return this.OnLayoutChanged;
    }
    /** @deprecated Use {@link OnLayoutChanged}. */
    public set onLayoutChanged(value) {
        this.OnLayoutChanged = value;
    }

    /** Emitted when a panel is closed */
    public OnPanelClosed = new Subject<string>();

    /** @deprecated Use {@link OnPanelClosed}. */
    public get onPanelClosed() {
        return this.OnPanelClosed;
    }
    /** @deprecated Use {@link OnPanelClosed}. */
    public set onPanelClosed(value) {
        this.OnPanelClosed = value;
    }

    /** Emitted when a panel is maximized/restored */
    public OnPanelMaximized = new Subject<{ panelId: string; maximized: boolean }>();

    /** @deprecated Use {@link OnPanelMaximized}. */
    public get onPanelMaximized() {
        return this.OnPanelMaximized;
    }
    /** @deprecated Use {@link OnPanelMaximized}. */
    public set onPanelMaximized(value) {
        this.OnPanelMaximized = value;
    }

    /** Emitted when a panel is selected (in a stack) */
    public OnPanelSelected = new Subject<string>();

    /** @deprecated Use {@link OnPanelSelected}. */
    public get onPanelSelected() {
        return this.OnPanelSelected;
    }
    /** @deprecated Use {@link OnPanelSelected}. */
    public set onPanelSelected(value) {
        this.OnPanelSelected = value;
    }

    /** Emitted when the user clicks Edit part or Remove in a stack header. Edit mode only. */
    public OnStackAction = new Subject<StackActionEvent>();

    /** Current panels in layout */
    public Panels$ = new BehaviorSubject<string[]>([]);

    /** @deprecated Use {@link Panels$}. */
    public get panels$() {
        return this.Panels$;
    }
    /** @deprecated Use {@link Panels$}. */
    public set panels$(value) {
        this.Panels$ = value;
    }

    /** Whether layout editing (drag/drop/resize/close) is enabled */
    public get IsEditing(): boolean {
        return this._isEditing;
    }

    /** @deprecated Use {@link IsEditing}. */
    public get isEditing(): boolean {
        return this.IsEditing;
    }

    /**
     * Initialize Golden Layout in the specified container.
     * @param container The HTML element to render Golden Layout in
     * @param savedLayout Previously saved layout (ResolvedLayoutConfig from saveLayout(), or an unresolved LayoutConfig) or null for empty
     * @param componentFactory Factory function to create panel content
     * @param isEditing Whether editing (drag/drop/resize/close) is enabled
     */
    public Initialize(
        container: HTMLElement,
        savedLayout: ResolvedLayoutConfig | LayoutConfig | null,
        componentFactory: PanelComponentFactory,
        isEditing = false
    ): void {
        this._componentFactory = componentFactory;
        this._containerElement = container;
        this._isEditing = isEditing;

        // Create VirtualLayout instance with bind/unbind callbacks
        // Cast through unknown: GLVirtualLayout is a subset interface used throughout this service;
        // the structural mismatch with golden-layout's VirtualLayout is intentional.
        this._layout = new VirtualLayout(
            container,
            this.bindComponentEventListener.bind(this) as VirtualLayout.BindComponentEventHandler,
            this.unbindComponentEventListener.bind(this) as VirtualLayout.UnbindComponentEventHandler
        ) as unknown as GLVirtualLayout;

        // Enable automatic resize when container size changes
        (this._layout as unknown as { resizeWithContainerAutomatically: boolean }).resizeWithContainerAutomatically = true;

        // Subscribe to events
        this._layout.on('stateChanged', () => {
            this.emitLayoutChanged('resize');
        });

        // Wire each stack and tab as Golden Layout creates it; loadLayout creates the first ones
        this._layout.on('itemCreated', (event: EventEmitter.BubblingEvent) => this.onItemCreated(event));
        this._layout.on('tabCreated', (tab: Tab) => this.onTabCreated(tab));

        // Build the LayoutConfig to load
        const glConfig = this.buildLayoutConfig(savedLayout);

        // Load the layout configuration
        this._layout.loadLayout(glConfig);

        // Set the size of Golden Layout to match the container
        const size = this.containerLayoutSize(container);
        this._layout.setSize(size.width, size.height);

        this._initialized = true;
        this.updatePanelsList();
    }

    /** @deprecated Use {@link Initialize}. */
    public initialize(
        container: HTMLElement,
        savedLayout: ResolvedLayoutConfig | LayoutConfig | null,
        componentFactory: PanelComponentFactory,
        isEditing = false
    ): void {
        return this.Initialize(container, savedLayout, componentFactory, isEditing);
    }

    /**
     * Build LayoutConfig from a saved ResolvedLayoutConfig or unresolved LayoutConfig.
     * Converts resolved configs via GL's LayoutConfig.fromResolved(), uses unresolved
     * LayoutConfigs directly, and applies current edit mode settings.
     */
    private buildLayoutConfig(savedLayout: ResolvedLayoutConfig | LayoutConfig | null): LayoutConfig {
        // Base settings: tabs can be dragged only in edit mode, stack headers have room for the part buttons,
        // and Golden Layout counts the spacing the viewer CSS adds beside the tabs
        const baseSettings: LayoutConfig = {
            settings: {
                reorderEnabled: this._isEditing,
                tabControlOffset: DASHBOARD_TAB_CONTROL_OFFSET
            },
            dimensions: {
                headerHeight: DASHBOARD_STACK_HEADER_HEIGHT
            },
            header: {
                show: 'top',
                popout: false,
                maximise: false,
                // Truthy in edit mode: GL cancels a drag of the only tab of a stack whose header cannot close.
                // The viewer CSS hides the stack close button.
                close: this._isEditing ? 'tab' : false
            },
            root: undefined
        };

        // If we have a saved layout, convert it if resolved or use it directly if already a LayoutConfig
        if (savedLayout && savedLayout.root) {
            try {
                // Validate the saved layout has required structure
                if (!this.isValidLayoutConfig(savedLayout)) {
                    console.warn('[GoldenLayoutWrapper] Invalid saved layout structure, using default');
                    return baseSettings;
                }

                // Only call LayoutConfig.fromResolved() when savedLayout is a ResolvedLayoutConfig
                // (resolved === true). Calling fromResolved() on an unresolved LayoutConfig where
                // sizes are strings (e.g. '52%') or omitted crashes in GL's formatSize().
                const convertedConfig: LayoutConfig = LayoutConfig.isResolved(savedLayout)
                    ? LayoutConfig.fromResolved(savedLayout)
                    : savedLayout;

                // Merge our base settings with the converted config
                return {
                    ...convertedConfig,
                    settings: {
                        ...convertedConfig.settings,
                        ...baseSettings.settings
                    },
                    dimensions: {
                        ...convertedConfig.dimensions,
                        ...baseSettings.dimensions
                    },
                    header: {
                        ...convertedConfig.header,
                        ...baseSettings.header
                    }
                };
            } catch (err) {
                console.error('[GoldenLayoutWrapper] Error converting saved layout, using default:', err);
                // Fall through to return base settings
            }
        }

        return baseSettings;
    }

    /**
     * Validate that a saved layout config has the required structure for GL loading/conversion.
     * GL's fromResolved() and loadLayout() can crash if certain properties are undefined.
     */
    private isValidLayoutConfig(config: ResolvedLayoutConfig | LayoutConfig): boolean {
        if (!config || !config.root) {
            return false;
        }

        // Check that root has a type
        if (!config.root.type) {
            return false;
        }

        // Recursively validate content items have required properties
        return this.validateLayoutItem(config.root);
    }

    /**
     * Recursively validate a layout item and its children.
     */
    private validateLayoutItem(item: unknown): boolean {
        if (!item || typeof item !== 'object') {
            return false;
        }

        const layoutItem = item as Record<string, unknown>;

        // Must have a type
        if (!layoutItem['type']) {
            return false;
        }

        // If it has content, validate each child
        const content = layoutItem['content'] as unknown[] | undefined;
        if (content && Array.isArray(content)) {
            for (const child of content) {
                if (!this.validateLayoutItem(child)) {
                    return false;
                }
            }
        }

        return true;
    }

    /**
     * Update layout size to match container.
     */
    public UpdateSize(): void {
        if (this._layout && this._containerElement) {
            const size = this.containerLayoutSize(this._containerElement);
            if (size.width > 0 && size.height > 0) {
                this._layout.setSize(size.width, size.height);
            }
        }
    }

    /**
     * The container's layout size (offsetWidth / offsetHeight). Golden Layout lays out in this size
     * and reads it itself when it resizes with the container. It differs from the on-screen size
     * (getBoundingClientRect) when a host scales the viewer, for example with a CSS transform.
     */
    private containerLayoutSize(container: HTMLElement): { width: number; height: number } {
        return { width: container.offsetWidth, height: container.offsetHeight };
    }

    /** @deprecated Use {@link UpdateSize}. */
    public updateSize(): void {
        return this.UpdateSize();
    }

    /**
     * Bind component event listener (called by Golden Layout VirtualLayout).
     * The componentState contains the full DashboardPanel object.
     */
    private bindComponentEventListener(
        container: ComponentContainer,
        _itemConfig: { componentState: Record<string, unknown> }
    ): { component: HTMLElement; virtual: boolean } {
        // componentState IS the DashboardPanel
        const panel = container.state as unknown as DashboardPanel;

        // Create a wrapper element for our panel content
        const wrapper = document.createElement('div');
        wrapper.className = 'dashboard-panel-content';
        wrapper.style.width = '100%';
        wrapper.style.height = '100%';
        wrapper.style.overflow = 'auto';

        if (!panel?.id) {
            wrapper.innerHTML = '<div class="panel-error">No panel ID provided</div>';
        } else {
            // A host finds and measures a panel's content by this attribute
            wrapper.dataset['panelId'] = panel.id;

            // Store reference to container
            this._containerMap.set(panel.id, container);

            // Set the tab title (plain text - GL escapes HTML)
            container.setTitle(panel.title);

            // Add icon to the tab element via DOM manipulation
            // This must happen after GL has created the tab element
            // Always add an icon - use panel's icon or a default fallback (cube = generic widget)
            // IMPORTANT: We append to tabElement, NOT modify .lm_title, to preserve GL's drag/drop
            const iconClass = panel.icon || 'fa-solid fa-cube';
            this.addIconToTab(container, iconClass);

            // LAZY LOADING: Show loading placeholder initially
            // Actual content is created when panel is first shown (visible)
            wrapper.innerHTML = `
                <div class="panel-loading" style="display: flex; align-items: center; justify-content: center; height: 100%; color: var(--mj-text-secondary);">
                    <i class="fa-solid fa-spinner fa-spin" style="margin-right: 8px;"></i>
                    Loading...
                </div>
            `;

            // Listen for close events
            container.on('beforeComponentRelease', () => {
                this._containerMap.delete(panel.id);
                this._loadedPanels.delete(panel.id);
                this.OnPanelClosed.next(panel.id);
                this.updatePanelsList();
            });

            // Listen for show/focus events - LAZY LOAD on first show
            container.on('show', () => {
                // Check if this is first time panel is shown
                if (!this._loadedPanels.has(panel.id)) {
                    // First show - create actual content
                    wrapper.innerHTML = ''; // Clear loading placeholder
                    if (this._componentFactory) {
                        this._componentFactory(panel, wrapper);
                    }
                    this._loadedPanels.add(panel.id);
                }
                this.OnPanelSelected.next(panel.id);
            });

            this.updatePanelsList();
        }

        // Append the wrapper to container.element (.lm_content)
        container.element.appendChild(wrapper);

        // Return the bindable component object
        return {
            component: wrapper,
            virtual: false
        };
    }

    /**
     * Unbind component event listener (called by Golden Layout VirtualLayout)
     */
    private unbindComponentEventListener(_container: ComponentContainer): void {
        // Cleanup handled in beforeComponentRelease
    }

    /**
     * Wires each stack Golden Layout creates: on load, on add, and when a dragged tab makes a new stack.
     * Every stack gets tab list ARIA; in edit mode it also gets the part buttons.
     */
    private onItemCreated(event: EventEmitter.BubblingEvent): void {
        const item = event.target;
        if (!isStack(item)) return;
        this.addTabListAria(item);
        if (this._isEditing) {
            this.addStackActions(item);
        }
    }

    /**
     * Marks the stack header's tab list as a tablist, and the tab dropdown list too (Golden Layout moves the
     * tabs that do not fit there). Keeps aria-selected on each tab in step with the stack's active tab.
     */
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

    /** Adds Edit part and Remove to the stack header. They act on the stack's active tab at click time. */
    private addStackActions(stack: Stack): void {
        const controls = stack.header.controlsContainerElement;
        if (controls.querySelector(`.${STACK_PART_ACTIONS_CLASS}`)) return;
        const group = BuildStackPartActions(action => this.emitStackAction(stack, action));
        controls.appendChild(group);
        const relabel = (): void => LabelStackPartActions(group, stack.getActiveComponentItem()?.title ?? '');
        stack.on('activeContentItemChanged', relabel);
        relabel();
    }

    /** Emits the action for the panel in the stack's active tab. Does nothing when the active tab has no panel. */
    private emitStackAction(stack: Stack, action: StackAction): void {
        const container = stack.getActiveComponentItem()?.container;
        const panelId = container ? this.panelIdOf(container) : null;
        if (panelId) {
            this.OnStackAction.next({ Action: action, PanelId: panelId });
        }
    }

    /** The ID of the panel bound to a component container, or null. */
    private panelIdOf(container: ComponentContainer): string | null {
        for (const [panelId, bound] of this._containerMap) {
            if (bound === container) return panelId;
        }
        return null;
    }

    /**
     * Allows tab dragging only in edit mode (a saved part's own reorderEnabled would allow it in view mode),
     * and makes the tab reachable from the keyboard.
     */
    private onTabCreated(tab: Tab): void {
        tab.reorderEnabled = this._isEditing;
        const element = tab.element;
        element.setAttribute('role', 'tab');
        element.tabIndex = 0;
        element.addEventListener('keydown', (event: KeyboardEvent) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                element.click(); // GL's own click handler activates the tab
            }
        });
    }

    /**
     * Check if Golden Layout is initialized
     */
    public IsInitialized(): boolean {
        return this._initialized;
    }

    /** @deprecated Use {@link IsInitialized}. */
    public isInitialized(): boolean {
        return this.IsInitialized();
    }

    /**
     * Destroy Golden Layout and clean up
     */
    public Destroy(): void {
        if (this._layout) {
            this._layout.destroy();
            this._layout = null;
        }

        this._containerMap.clear();
        this._loadedPanels.clear();
        this._initialized = false;
        this._componentFactory = null;
        this._containerElement = null;
    }

    /** @deprecated Use {@link Destroy}. */
    public destroy(): void {
        return this.Destroy();
    }

    /**
     * Add a panel to the layout.
     * The full DashboardPanel is stored in componentState.
     */
    public AddPanel(panel: DashboardPanel, _location?: LayoutLocation): void {
        if (!this._layout) {
            return;
        }

        // Try to add to existing stack first, otherwise create new
        const existingStack = this.findFirstStack();
        if (existingStack) {
            const componentConfig: ComponentItemConfig = {
                type: 'component',
                componentType: 'dashboard-panel',
                componentState: panel as unknown as JsonValue,
                title: panel.title,
                isClosable: true
            };
            existingStack.addItem(componentConfig);
        } else {
            // Use addComponent which will create a stack
            this._layout.addComponent(
                'dashboard-panel',
                panel as unknown as Record<string, unknown>,
                panel.title
            );
        }

        this.emitLayoutChanged('resize');
    }

    /** @deprecated Use {@link AddPanel}. */
    public addPanel(panel: DashboardPanel, _location?: LayoutLocation): void {
        return this.AddPanel(panel, _location);
    }

    /**
     * Find first stack in layout
     */
    private findFirstStack(): GLLayoutItem | null {
        if (!this._layout || !this._layout.rootItem) return null;

        const findStack = (item: GLLayoutItem): GLLayoutItem | null => {
            if (item.type === 'stack') {
                return item;
            }
            if (item.contentItems) {
                for (const child of item.contentItems) {
                    const found = findStack(child);
                    if (found) return found;
                }
            }
            return null;
        };

        return findStack(this._layout.rootItem);
    }

    /**
     * Remove a panel from the layout
     */
    public RemovePanel(panelId: string): void {
        const container = this._containerMap.get(panelId);
        if (container) {
            container.close();
        }
    }

    /** @deprecated Use {@link RemovePanel}. */
    public removePanel(panelId: string): void {
        return this.RemovePanel(panelId);
    }

    /**
     * Split a panel horizontally (add panel to the right)
     */
    public SplitHorizontal(panelId: string, newPanel: DashboardPanel): void {
        this.AddPanel(newPanel, { targetPanelId: panelId, position: 'right' });
    }

    /** @deprecated Use {@link SplitHorizontal}. */
    public splitHorizontal(panelId: string, newPanel: DashboardPanel): void {
        return this.SplitHorizontal(panelId, newPanel);
    }

    /**
     * Split a panel vertically (add panel below)
     */
    public SplitVertical(panelId: string, newPanel: DashboardPanel): void {
        this.AddPanel(newPanel, { targetPanelId: panelId, position: 'bottom' });
    }

    /** @deprecated Use {@link SplitVertical}. */
    public splitVertical(panelId: string, newPanel: DashboardPanel): void {
        return this.SplitVertical(panelId, newPanel);
    }

    /**
     * Add a panel as a tab to an existing stack
     */
    public AddToStack(panelId: string, newPanel: DashboardPanel): void {
        this.AddPanel(newPanel, { targetPanelId: panelId, position: 'tab' });
    }

    /** @deprecated Use {@link AddToStack}. */
    public addToStack(panelId: string, newPanel: DashboardPanel): void {
        return this.AddToStack(panelId, newPanel);
    }

    /**
     * Maximize a panel
     */
    public MaximizePanel(panelId: string): void {
        this.OnPanelMaximized.next({ panelId, maximized: true });
    }

    /** @deprecated Use {@link MaximizePanel}. */
    public maximizePanel(panelId: string): void {
        return this.MaximizePanel(panelId);
    }

    /**
     * Restore a maximized panel
     */
    public RestorePanel(panelId: string): void {
        this.OnPanelMaximized.next({ panelId, maximized: false });
    }

    /** @deprecated Use {@link RestorePanel}. */
    public restorePanel(panelId: string): void {
        return this.RestorePanel(panelId);
    }

    /**
     * Focus a panel by ID
     */
    public FocusPanel(panelId: string): void {
        const container = this._containerMap.get(panelId);
        if (container) {
            container.focus();
        }
    }

    /** @deprecated Use {@link FocusPanel}. */
    public focusPanel(panelId: string): void {
        return this.FocusPanel(panelId);
    }

    /**
     * Get the current layout configuration.
     * Returns GL's native ResolvedLayoutConfig - no conversion.
     */
    public GetLayoutConfig(): ResolvedLayoutConfig | null {
        if (!this._layout) return null;

        try {
            return this._layout.saveLayout();
        } catch (error) {
            console.error('[GLWrapper] Failed to save layout:', error);
            return null;
        }
    }

    /** @deprecated Use {@link GetLayoutConfig}. */
    public getLayoutConfig(): ResolvedLayoutConfig | null {
        return this.GetLayoutConfig();
    }

    /**
     * Get the container element for a panel
     */
    public GetPanelContainer(panelId: string): HTMLElement | null {
        const container = this._containerMap.get(panelId);
        return container?.element || null;
    }

    /** @deprecated Use {@link GetPanelContainer}. */
    public getPanelContainer(panelId: string): HTMLElement | null {
        return this.GetPanelContainer(panelId);
    }

    /**
     * Get all panel IDs in the current layout
     */
    public GetPanelIds(): string[] {
        return Array.from(this._containerMap.keys());
    }

    /** @deprecated Use {@link GetPanelIds}. */
    public getPanelIds(): string[] {
        return this.GetPanelIds();
    }

    /**
     * Set editing mode.
     * Note: Golden Layout 2 doesn't support changing settings after initialization.
     * The layout must be reinitialized to apply new settings.
     */
    public SetEditingMode(isEditing: boolean): void {
        this._isEditing = isEditing;
    }

    /** @deprecated Use {@link SetEditingMode}. */
    public setEditingMode(isEditing: boolean): void {
        return this.SetEditingMode(isEditing);
    }

    private updatePanelsList(): void {
        this.Panels$.next(Array.from(this._containerMap.keys()));
    }

    private emitLayoutChanged(changeType: LayoutChangedEvent['changeType']): void {
        const layoutConfig = this.GetLayoutConfig();
        if (layoutConfig) {
            this.OnLayoutChanged.next({
                layout: layoutConfig,
                changeType
            });
        }
    }

    /**
     * Add an icon to a tab element via DOM manipulation.
     * IMPORTANT: We append to tabElement, NOT modify .lm_title, to preserve GL's drag/drop.
     * This follows the same pattern as the shell's GoldenLayoutManager.
     */
    private addIconToTab(container: ComponentContainer, iconClass: string): void {
        // Normalize the icon class - ensure it has the Font Awesome prefix
        let normalizedIconClass = iconClass.trim();
        if (!normalizedIconClass.includes('fa-') && !normalizedIconClass.includes('fa ')) {
            // If no FA prefix, assume it's a Font Awesome icon name and add fa-solid prefix
            normalizedIconClass = `fa-solid fa-${normalizedIconClass}`;
        } else if (!normalizedIconClass.startsWith('fa-') && !normalizedIconClass.startsWith('fa ')) {
            // Has fa- in it but not at the start - likely just the icon name like "globe"
            // Check if it's missing the style prefix (fa-solid, fa-regular, etc.)
            if (!normalizedIconClass.match(/^fa[srldb]?\s/) && !normalizedIconClass.match(/^fa-(solid|regular|light|duotone|brands)\s/)) {
                normalizedIconClass = `fa-solid ${normalizedIconClass}`;
            }
        }

        // Try immediately, then retry with delay if tab not ready
        const tryAddIcon = (): boolean => {
            const tab = container.tab;
            if (!tab) return false;

            const tabElement = tab.element as HTMLElement;
            if (!tabElement) return false;

            // Check if icon already added to tab element
            if (tabElement.querySelector('.panel-icon')) return true;

            // Create icon element and insert at the beginning of tabElement
            // This preserves GL's .lm_title structure for drag/drop
            // The viewer CSS keeps the icon in the tab's flow, before the title
            const iconEl = document.createElement('i');
            iconEl.className = `${normalizedIconClass} panel-icon`;

            // Insert icon as first child of tab element
            tabElement.insertBefore(iconEl, tabElement.firstChild);
            return true;
        };

        // Try immediately
        if (tryAddIcon()) return;

        // Tab may not be created yet - try again after a delay
        setTimeout(() => {
            if (tryAddIcon()) return;

            // Still not ready - try one more time with longer delay
            setTimeout(() => {
                tryAddIcon();
            }, 100);
        }, 50);
    }
}

/** True when the Golden Layout item is a stack. */
function isStack(item: EventEmitter): item is Stack {
    return 'isStack' in item && item.isStack === true;
}
