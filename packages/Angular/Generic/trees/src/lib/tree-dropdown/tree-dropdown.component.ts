/**
 * Tree Dropdown Component for @memberjunction/ng-trees
 *
 * A searchable dropdown with tree selection. Features:
 * - Smart positioning (auto-flips above/below based on available space)
 * - Portal rendering to avoid clipping
 * - Type-ahead search with highlighting
 * - Keyboard navigation
 * - Single and multi-select modes
 */

import {
    Component,
    Input,
    Output,
    EventEmitter,
    ChangeDetectorRef,
    OnInit,
    OnDestroy,
    ViewChild,
    ElementRef,  // Still needed for ViewChild type references
    Renderer2,
    AfterViewInit
} from '@angular/core';
import {
    TreeNode,
    TreeBranchConfig,
    TreeLeafConfig,
    TreeSelectionMode,
    TreeSelectableTypes,
    TreeStyleConfig,
    TreeSearchConfig,
    TreeDropdownConfig
} from '../models/tree-types';
import {
    BeforeNodeSelectEventArgs,
    AfterNodeSelectEventArgs,
    BeforeSearchEventArgs,
    AfterSearchEventArgs,
    BeforeDropdownOpenEventArgs,
    AfterDropdownOpenEventArgs,
    BeforeDropdownCloseEventArgs,
    AfterDropdownCloseEventArgs,
    BeforeDataLoadEventArgs,
    AfterDataLoadEventArgs
} from '../events/tree-events';
import { TreeComponent } from '../tree/tree.component';
import { Subject } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import { CompositeKey } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * Dropdown position calculation result
 */
interface DropdownPosition {
    top: number;
    left: number;
    width: number;
    maxHeight: number;
    renderAbove: boolean;
}

@Component({
  standalone: false,
    selector: 'mj-tree-dropdown',
    templateUrl: './tree-dropdown.component.html',
    styleUrls: ['./tree-dropdown.component.css']
})
export class TreeDropdownComponent extends BaseAngularComponent implements OnInit, OnDestroy, AfterViewInit {
    /**
     * Default minimum width (px) for the open dropdown panel when the consumer
     * hasn't set `DropdownConfig.MinWidth`. Keeps node labels readable even when
     * the trigger is narrow (e.g. a compact form field). The panel still grows to
     * the trigger width when that is larger.
     */
    private static readonly DEFAULT_PANEL_MIN_WIDTH = 280;

    // ========================================
    // Tree Configuration (passed to inner tree)
    // ========================================

    /** Branch (category) entity configuration - REQUIRED */
    @Input() BranchConfig!: TreeBranchConfig;

    /** Optional leaf entity configuration */
    @Input() LeafConfig?: TreeLeafConfig;

    /** Selection mode: 'single' or 'multiple' */
    @Input() SelectionMode: TreeSelectionMode = 'single';

    /** What types can be selected: 'branch', 'leaf', or 'both' */
    @Input() SelectableTypes: TreeSelectableTypes = 'both';

    /** Initial expansion for the inner tree when it first loads (see TreeComponent.DefaultExpansion). */
    @Input() DefaultExpansion: 'first-level' | 'all' | 'none' = 'first-level';

    // ========================================
    // Value Inputs
    // ========================================

    /** Current selected value (CompositeKey for single, CompositeKeys for multiple) */
    private _value: CompositeKey | CompositeKey[] | null = null;

    /**
     * The selected value as a CompositeKey (single select) or array of CompositeKeys (multi-select).
     * CompositeKey supports both simple single-field primary keys and composite primary keys.
     *
     * @example Single select with simple ID:
     * ```typescript
     * dropdown.Value = CompositeKey.FromID('some-guid');
     * ```
     *
     * @example Single select with composite key:
     * ```typescript
     * dropdown.Value = new CompositeKey([
     *   { FieldName: 'Field1', Value: 'value1' },
     *   { FieldName: 'Field2', Value: 'value2' }
     * ]);
     * ```
     *
     * @example Multi-select:
     * ```typescript
     * dropdown.Value = [
     *   CompositeKey.FromID('guid1'),
     *   CompositeKey.FromID('guid2')
     * ];
     * ```
     */
    @Input()
    set Value(val: CompositeKey | CompositeKey[] | null) {
        if (!CompositeKey.EqualsEx(val, this._value)) {
            this._value = val;
            // If tree is loaded, sync selection immediately
            if (this.IsLoaded && this.TreeComponent) {
                this.syncValueToSelection();
            } else {
                // Tree not loaded yet - fetch display text directly via Metadata
                this.fetchDisplayTextForValue(val);
            }
        }
    }
    get Value(): CompositeKey | CompositeKey[] | null {
        return this._value;
    }
 
    /** Cached display text for showing in trigger before tree loads */
    private _pendingDisplayText: string | null = null;

    // ========================================
    // Dropdown-specific Inputs
    // ========================================

    /** Placeholder text when nothing selected */
    @Input() Placeholder: string = 'Select...';

    /** Enable search filtering */
    @Input() EnableSearch: boolean = true;

    /** Search configuration */
    @Input() SearchConfig: TreeSearchConfig = {};

    /** Dropdown configuration */
    @Input() DropdownConfig: TreeDropdownConfig = {};

    /** Style configuration */
    @Input() StyleConfig: TreeStyleConfig = {};

    /** Show clear button */
    @Input() Clearable: boolean = true;

    /** Disabled state */
    @Input() Disabled: boolean = false;

    /** Show node icons in display */
    @Input() ShowIconInDisplay: boolean = true;

    /** Auto-load data on init */
    @Input() AutoLoad: boolean = true;

    /** Show loading in trigger */
    @Input() ShowLoadingInTrigger: boolean = true;

    // ========================================
    // Event Outputs
    // ========================================

    /** Emitted when value changes */
    @Output() ValueChange = new EventEmitter<CompositeKey | CompositeKey[] | null>();

    /** Emitted with full node(s) when selection changes */
    @Output() SelectionChange = new EventEmitter<TreeNode | TreeNode[] | null>();

    // Bubble up tree events
    @Output() BeforeNodeSelect = new EventEmitter<BeforeNodeSelectEventArgs>();
    @Output() AfterNodeSelect = new EventEmitter<AfterNodeSelectEventArgs>();
    @Output() BeforeSearch = new EventEmitter<BeforeSearchEventArgs>();
    @Output() AfterSearch = new EventEmitter<AfterSearchEventArgs>();
    @Output() BeforeDropdownOpen = new EventEmitter<BeforeDropdownOpenEventArgs>();
    @Output() AfterDropdownOpen = new EventEmitter<AfterDropdownOpenEventArgs>();
    @Output() BeforeDropdownClose = new EventEmitter<BeforeDropdownCloseEventArgs>();
    @Output() AfterDropdownClose = new EventEmitter<AfterDropdownCloseEventArgs>();
    @Output() BeforeDataLoad = new EventEmitter<BeforeDataLoadEventArgs>();
    @Output() AfterDataLoad = new EventEmitter<AfterDataLoadEventArgs>();

    // ========================================
    // ViewChild References
    // ========================================

    @ViewChild('triggerElement') TriggerElement!: ElementRef<HTMLElement>;

    /** @deprecated Use {@link TriggerElement}. */
    get triggerElement(): ElementRef<HTMLElement> {
      return this.TriggerElement;
    }
    /** @deprecated Use {@link TriggerElement}. */
    set triggerElement(value: ElementRef<HTMLElement>) {
      this.TriggerElement = value;
    }
    @ViewChild('searchInput') SearchInput!: ElementRef<HTMLInputElement>;

    /** @deprecated Use {@link SearchInput}. */
    get searchInput(): ElementRef<HTMLInputElement> {
      return this.SearchInput;
    }
    /** @deprecated Use {@link SearchInput}. */
    set searchInput(value: ElementRef<HTMLInputElement>) {
      this.SearchInput = value;
    }
    @ViewChild('dropdownPanel') DropdownPanel!: ElementRef<HTMLElement>;

    /** @deprecated Use {@link DropdownPanel}. */
    get dropdownPanel(): ElementRef<HTMLElement> {
      return this.DropdownPanel;
    }
    /** @deprecated Use {@link DropdownPanel}. */
    set dropdownPanel(value: ElementRef<HTMLElement>) {
      this.DropdownPanel = value;
    }
    @ViewChild('treeComponent') TreeComponent!: TreeComponent;

    /** @deprecated Use {@link TreeComponent}. */
    get treeComponent(): TreeComponent {
      return this.TreeComponent;
    }
    /** @deprecated Use {@link TreeComponent}. */
    set treeComponent(value: TreeComponent) {
      this.TreeComponent = value;
    }

    // ========================================
    // State
    // ========================================

    /** Is dropdown open */
    public IsOpen: boolean = false;

    /** Dropdown position */
    public Position: DropdownPosition | null = null;

    /** Search text */
    public SearchText: string = '';

    /** Selected nodes (for display) */
    public SelectedNodes: TreeNode[] = [];

    /** Is tree loading */
    public IsLoading: boolean = false;

    /** Has data loaded */
    public IsLoaded: boolean = false;

    /** Dropdown portal element */
    private dropdownPortal: HTMLElement | null = null;

    /** Search debounce subject */
    private searchSubject = new Subject<string>();

    /** Destroy subject */
    private destroy$ = new Subject<void>();

    /** Click outside listener */
    private clickOutsideListener: (() => void) | null = null;

    /** Scroll listener */
    private scrollListener: (() => void) | null = null;

    /** Resize listener */
    private resizeListener: (() => void) | null = null;

    /** Pending load promise resolvers */
    private _loadResolvers: Array<() => void> = [];

    // ========================================
    // Constructor
    // ========================================

    constructor(
        private readonly cdr: ChangeDetectorRef,
        private readonly renderer: Renderer2
    ) { super(); }

    // ========================================
    // Lifecycle
    // ========================================

    ngOnInit(): void {
        // Setup search debounce
        const debounceMs = this.SearchConfig.DebounceMs ?? 200;
        this.searchSubject.pipe(
            debounceTime(debounceMs),
            takeUntil(this.destroy$)
        ).subscribe(text => {
            this.performSearch(text);
        });
    }

    ngAfterViewInit(): void {
        // Create portal element
        this.createDropdownPortal();
    }

    // Note: Value changes are handled by the getter/setter pattern
    // No ngOnChanges needed for that property

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
        this.removeDropdownPortal();
        this.removeEventListeners();
    }

    // ========================================
    // Public Methods
    // ========================================

    /**
     * Returns a promise that resolves when the tree data has finished loading.
     * If data is already loaded, the promise resolves immediately.
     *
     * Use this method when you need to perform operations that depend on the tree
     * being fully loaded, such as programmatically selecting nodes or accessing
     * the tree structure.
     *
     * Note: For setting initial values, you typically don't need this method -
     * just set the `Value` input and the component will automatically display
     * the correct text by looking up the record name via Metadata.
     *
     * @returns A promise that resolves when the tree data is loaded
     * @example
     * ```typescript
     * // Wait for tree to load before accessing tree structure
     * await treeDropdown.WaitForDataLoad();
     * const nodes = treeDropdown.treeComponent.Nodes;
     * ```
     */
    public WaitForDataLoad(): Promise<void> {
        if (this.IsLoaded) {
            return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
            this._loadResolvers.push(resolve);
        });
    }

    /**
     * Open the dropdown
     */
    public Open(): void {
        if (this.Disabled || this.IsOpen) {
            return;
        }

        // Fire before event
        const beforeEvent = new BeforeDropdownOpenEventArgs(this);
        this.BeforeDropdownOpen.emit(beforeEvent);

        if (beforeEvent.Cancel) {
            return;
        }

        this.IsOpen = true;
        this.calculatePosition();
        this.attachEventListeners();

        // Trigger change detection so the @if (IsOpen) block renders the dropdown panel
        this.cdr.detectChanges();

        // Focus search input after rendering
        this.focusSearchInput();

        // Fire after event
        const afterEvent = new AfterDropdownOpenEventArgs(
            this,
            this.Position?.renderAbove ? 'above' : 'below'
        );
        this.AfterDropdownOpen.emit(afterEvent);
    }

    /**
     * Close the dropdown
     */
    public Close(reason: 'selection' | 'escape' | 'outsideClick' | 'programmatic' = 'programmatic'): void {
        if (!this.IsOpen) {
            return;
        }

        // Fire before event
        const beforeEvent = new BeforeDropdownCloseEventArgs(this, reason);
        this.BeforeDropdownClose.emit(beforeEvent);

        if (beforeEvent.Cancel) {
            return;
        }

        this.IsOpen = false;
        this.SearchText = '';
        this.clearSearch();
        this.removeEventListeners();

        // Fire after event
        const afterEvent = new AfterDropdownCloseEventArgs(this, reason);
        this.AfterDropdownClose.emit(afterEvent);

        this.cdr.detectChanges();
    }

    /**
     * Toggle dropdown
     */
    public Toggle(): void {
        if (this.IsOpen) {
            this.Close('programmatic');
        } else {
            this.Open();
        }
    }

    /**
     * Clear selection
     */
    public Clear(event?: MouseEvent): void {
        if (event) {
            event.stopPropagation();
        }

        this.SelectedNodes = [];
        this._value = null;
        this._pendingDisplayText = null;

        if (this.TreeComponent) {
            this.TreeComponent.ClearSelection();
        }

        this.ValueChange.emit(this._value);
        this.SelectionChange.emit(null);
        this.cdr.detectChanges();
    }

    /**
     * Refresh tree data
     */
    public async Refresh(): Promise<void> {
        if (this.TreeComponent) {
            await this.TreeComponent.Refresh();
        }
    }

    // ========================================
    // Template Event Handlers
    // ========================================

    /**
     * Handle trigger click
     */
    public OnTriggerClick(): void {
        
        if (!this.Disabled) {
            this.Toggle();
        }
    }

    /** @deprecated Use {@link OnTriggerClick}. */
    public onTriggerClick(): void {
      return this.OnTriggerClick();
    }

    /**
     * Handle trigger keydown
     */
    public OnTriggerKeyDown(event: KeyboardEvent): void {
        if (this.Disabled) {
            return;
        }

        switch (event.key) {
            case 'Enter':
            case ' ':
            case 'ArrowDown':
                event.preventDefault();
                this.Open();
                break;
            case 'Escape':
                if (this.IsOpen && this.DropdownConfig.CloseOnEscape !== false) {
                    this.closeOnEscape(event);
                }
                break;
        }
    }

    /** @deprecated Use {@link OnTriggerKeyDown}. */
    public onTriggerKeyDown(event: KeyboardEvent): void {
      return this.OnTriggerKeyDown(event);
    }

    /**
     * Handle search input
     */
    public OnSearchInput(event: Event): void {
        const value = (event.target as HTMLInputElement).value;
        this.SearchText = value;
        this.searchSubject.next(value);
    }

    /** @deprecated Use {@link OnSearchInput}. */
    public onSearchInput(event: Event): void {
      return this.OnSearchInput(event);
    }

    /**
     * Handle search keydown — provides full keyboard navigation while search input retains focus.
     * The tree's own keyboard handler doesn't fire because the search input has DOM focus,
     * so all navigation is handled here by manipulating the tree's FocusedNode visual state.
     */
    public OnSearchKeyDown(event: KeyboardEvent): void {
        switch (event.key) {
            case 'Escape':
                if (this.IsOpen && this.DropdownConfig.CloseOnEscape !== false) {
                    this.closeOnEscape(event);
                }
                break;
            case 'ArrowDown':
                event.preventDefault();
                this.navigateTree('down');
                break;
            case 'ArrowUp':
                event.preventDefault();
                this.navigateTree('up');
                break;
            case 'ArrowRight':
                event.preventDefault();
                this.expandOrDescendFocusedNode();
                break;
            case 'ArrowLeft':
                event.preventDefault();
                this.collapseOrAscendFocusedNode();
                break;
            case 'Enter':
                event.preventDefault();
                this.selectFocusedNode();
                break;
            case 'Home':
                event.preventDefault();
                this.navigateTree('first');
                break;
            case 'End':
                event.preventDefault();
                this.navigateTree('last');
                break;
        }
    }

    /** @deprecated Use {@link OnSearchKeyDown}. */
    public onSearchKeyDown(event: KeyboardEvent): void {
      return this.OnSearchKeyDown(event);
    }

    /**
     * Handle keydown inside the open dropdown panel (e.g., search clear button or inner tree).
     * Stops Escape before it bubbles to a host dialog or document listener.
     */
    public OnPanelKeyDown(event: KeyboardEvent): void {
        if (event.key === 'Escape' && this.IsOpen && this.DropdownConfig.CloseOnEscape !== false) {
            this.closeOnEscape(event);
        }
    }

    /**
     * Handle clear search
     */
    public OnClearSearch(): void {
        this.SearchText = '';
        this.clearSearch();
        if (this.SearchInput) {
            this.SearchInput.nativeElement.focus();
        }
    }

    /** @deprecated Use {@link OnClearSearch}. */
    public onClearSearch(): void {
      return this.OnClearSearch();
    }

    /**
     * Handle tree selection change
     */
    public OnTreeSelectionChange(nodes: TreeNode[]): void {
        
        this.SelectedNodes = nodes;

        // Clear pending display text since we now have real nodes
        this._pendingDisplayText = null;

        // Update value - convert node IDs to CompositeKeys
        if (this.SelectionMode === 'single') {
            this._value = nodes.length > 0 ? this.nodeToKey(nodes[0]) : null;
            this.ValueChange.emit(this._value);
            this.SelectionChange.emit(nodes.length > 0 ? nodes[0] : null);

            // Close on selection in single mode (unless disabled)
            // Only close if user actually selected something (not on empty selection from sync)
            
            if (this.DropdownConfig.CloseOnSelect !== false && nodes.length > 0) {
                
                this.Close('selection');
            }
        } else {
            this._value = nodes.map(n => this.nodeToKey(n));
            this.ValueChange.emit(this._value);
            this.SelectionChange.emit(nodes.length > 0 ? nodes : null);
        }

        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnTreeSelectionChange}. */
    public onTreeSelectionChange(nodes: TreeNode[]): void {
      return this.OnTreeSelectionChange(nodes);
    }

    /**
     * Build the CompositeKey for a selected node. A node's `ID` is the value of its config's `IDField`
     * (leaf or branch), so the key is named after that field rather than a hardcoded `ID`. When no
     * `IDField` is configured, the field is the entity's primary key — the tree identifies a node by
     * exactly one string, so a single-column key is the only shape this control can represent.
     */
    private nodeToKey(node: TreeNode): CompositeKey {
        const config = node.Type === 'leaf' && this.LeafConfig ? this.LeafConfig : this.BranchConfig;
        const idField = config?.IDField ?? this.resolvePrimaryKeyFieldName(config?.EntityName);
        return CompositeKey.FromKeyValuePair(idField, node.ID);
    }

    /** The single primary-key column of the configured entity, used when a config has no explicit `IDField`. */
    private resolvePrimaryKeyFieldName(entityName: string | undefined): string {
        const entityInfo = entityName ? this.ProviderToUse.EntityByName(entityName) : null;
        if (!entityInfo) {
            throw new Error(`TreeDropdown: cannot resolve the ID field — entity '${entityName ?? ''}' was not found in metadata and no IDField is configured.`);
        }
        if (entityInfo.PrimaryKeys.length !== 1) {
            throw new Error(`TreeDropdown: entity '${entityName}' has a composite primary key; set IDField on the tree config to name the node identity column.`);
        }
        return entityInfo.FirstPrimaryKey.Name; // first-pk-ok: guarded by PrimaryKeys.length === 1 above — a tree node carries exactly one ID string
    }

    /**
     * Handle tree data load events
     */
    public OnTreeBeforeDataLoad(event: BeforeDataLoadEventArgs): void {
        
        this.IsLoading = true;
        this.BeforeDataLoad.emit(event);
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnTreeBeforeDataLoad}. */
    public onTreeBeforeDataLoad(event: BeforeDataLoadEventArgs): void {
      return this.OnTreeBeforeDataLoad(event);
    }

    public OnTreeAfterDataLoad(event: AfterDataLoadEventArgs): void {
        
        
        this.IsLoading = false;
        this.IsLoaded = true;

        // Resolve all pending WaitForDataLoad() promises
        const resolvers = this._loadResolvers;
        this._loadResolvers = [];
        for (const resolve of resolvers) {
            resolve();
        }

        // Sync selection after load - defer to next microtask to ensure ViewChild is resolved
        Promise.resolve().then(() => {
            
            if (this.TreeComponent) {
                
                
            }
            this.syncValueToSelection();
            this.cdr.detectChanges();
        });

        this.AfterDataLoad.emit(event);
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnTreeAfterDataLoad}. */
    public onTreeAfterDataLoad(event: AfterDataLoadEventArgs): void {
      return this.OnTreeAfterDataLoad(event);
    }

    /**
     * Bubble tree events
     */
    public OnTreeBeforeNodeSelect(event: BeforeNodeSelectEventArgs): void {
        this.BeforeNodeSelect.emit(event);
    }

    /** @deprecated Use {@link OnTreeBeforeNodeSelect}. */
    public onTreeBeforeNodeSelect(event: BeforeNodeSelectEventArgs): void {
      return this.OnTreeBeforeNodeSelect(event);
    }

    public OnTreeAfterNodeSelect(event: AfterNodeSelectEventArgs): void {
        this.AfterNodeSelect.emit(event);
    }

    /** @deprecated Use {@link OnTreeAfterNodeSelect}. */
    public onTreeAfterNodeSelect(event: AfterNodeSelectEventArgs): void {
      return this.OnTreeAfterNodeSelect(event);
    }

    // ========================================
    // Keyboard Navigation Helpers
    // ========================================

    /**
     * Focus the search input after the dropdown opens.
     * Deferred to the next macrotask so that:
     *  1. Angular has fully resolved @ViewChild queries for the @if block
     *  2. The browser's click event (on the trigger) has completed and won't steal focus back
     * Falls back to direct DOM querySelector if the ViewChild isn't resolved.
     */
    private focusSearchInput(): void {
        if (!this.EnableSearch) return;

        const tryFocus = (retriesLeft: number): void => {
            if (!this.IsOpen) return;
            // Try ViewChild first
            if (this.SearchInput?.nativeElement) {
                this.SearchInput.nativeElement.focus();
                return;
            }
            // Fallback: query DOM directly (ViewChild may not resolve for @if blocks)
            const panel = this.DropdownPanel?.nativeElement;
            if (panel) {
                const input = panel.querySelector('.tree-dropdown-search__input') as HTMLInputElement;
                if (input) {
                    input.focus();
                    return;
                }
            }
            // Retry on next frame
            if (retriesLeft > 0) {
                requestAnimationFrame(() => tryFocus(retriesLeft - 1));
            }
        };

        // Defer to next macrotask so the click event on the trigger completes first
        // and Angular finishes resolving ViewChild queries for the new @if block
        setTimeout(() => tryFocus(5), 0);
    }

    /**
     * Navigate tree focus up/down/first/last while search input retains DOM focus
     */
    private navigateTree(direction: 'up' | 'down' | 'first' | 'last'): void {
        if (!this.TreeComponent?.Nodes?.length) return;

        const visibleNodes = this.getVisibleNodesInOrder(this.TreeComponent.Nodes);
        if (visibleNodes.length === 0) return;

        const currentIndex = this.TreeComponent.FocusedNode
            ? visibleNodes.indexOf(this.TreeComponent.FocusedNode)
            : -1;

        let targetNode: TreeNode | null = null;

        switch (direction) {
            case 'down':
                targetNode = currentIndex === -1
                    ? visibleNodes[0]
                    : currentIndex < visibleNodes.length - 1
                        ? visibleNodes[currentIndex + 1]
                        : null;
                break;
            case 'up':
                targetNode = currentIndex === -1
                    ? visibleNodes[visibleNodes.length - 1]
                    : currentIndex > 0
                        ? visibleNodes[currentIndex - 1]
                        : null;
                break;
            case 'first':
                targetNode = visibleNodes[0];
                break;
            case 'last':
                targetNode = visibleNodes[visibleNodes.length - 1];
                break;
        }

        if (targetNode) {
            this.TreeComponent.FocusedNode = targetNode;
            this.cdr.detectChanges();
            this.scrollFocusedNodeIntoView();
        }
    }

    /**
     * Select the currently focused tree node (Enter key)
     */
    private selectFocusedNode(): void {
        const focusedNode = this.TreeComponent?.FocusedNode;
        if (!focusedNode) return;

        // Check if the node type is selectable per config
        const isSelectable = this.SelectableTypes === 'both'
            || (this.SelectableTypes === 'leaf' && focusedNode.Type === 'leaf')
            || (this.SelectableTypes === 'branch' && focusedNode.Type === 'branch');

        if (isSelectable) {
            this.TreeComponent.SelectNodes([focusedNode.ID], true);
        } else if (focusedNode.Type === 'branch') {
            // Non-selectable branch: toggle expand/collapse
            this.toggleBranchExpansion(focusedNode);
        }
    }

    /**
     * ArrowRight: expand focused branch or descend to first child
     */
    private expandOrDescendFocusedNode(): void {
        const node = this.TreeComponent?.FocusedNode;
        if (!node || node.Type !== 'branch') return;

        if (!node.Expanded && node.Children?.length) {
            this.TreeComponent.ExpandToNode(node.Children[0].ID);
            this.cdr.detectChanges();
        } else if (node.Expanded && node.Children?.length) {
            // Already expanded: move focus to first visible child
            const firstVisible = node.Children.find(c => c.Visible);
            if (firstVisible) {
                this.TreeComponent.FocusedNode = firstVisible;
                this.cdr.detectChanges();
                this.scrollFocusedNodeIntoView();
            }
        }
    }

    /**
     * ArrowLeft: collapse focused branch or ascend to parent
     */
    private collapseOrAscendFocusedNode(): void {
        const node = this.TreeComponent?.FocusedNode;
        if (!node) return;

        if (node.Type === 'branch' && node.Expanded) {
            // Collapse the branch
            this.toggleBranchExpansion(node);
        } else if (node.ParentID) {
            // Move to parent
            const allNodes = this.getVisibleNodesInOrder(this.TreeComponent.Nodes);
            const parent = allNodes.find(n => UUIDsEqual(n.ID, node.ParentID));
            if (parent) {
                this.TreeComponent.FocusedNode = parent;
                this.cdr.detectChanges();
                this.scrollFocusedNodeIntoView();
            }
        }
    }

    /**
     * Toggle expand/collapse of a branch node
     */
    private toggleBranchExpansion(node: TreeNode): void {
        if (node.Expanded) {
            node.Expanded = false;
        } else {
            this.TreeComponent.ExpandToNode(node.ID);
        }
        this.cdr.detectChanges();
    }

    /**
     * Scroll the currently focused tree node into view within the dropdown panel
     */
    private scrollFocusedNodeIntoView(): void {
        requestAnimationFrame(() => {
            const panel = this.DropdownPanel?.nativeElement;
            if (!panel) return;
            const focused = panel.querySelector('.tree-node-focused, .tree-node--focused, [data-focused="true"]');
            if (focused) {
                focused.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
        });
    }

    // ========================================
    // Private Methods
    // ========================================

    /**
     * Create dropdown portal element (attached to body)
     */
    private createDropdownPortal(): void {
        this.dropdownPortal = this.renderer.createElement('div');
        this.renderer.addClass(this.dropdownPortal, 'mj-tree-dropdown-portal');
        this.renderer.setStyle(this.dropdownPortal, 'position', 'fixed');
        this.renderer.setStyle(this.dropdownPortal, 'z-index', '10000');
        this.renderer.setStyle(this.dropdownPortal, 'display', 'none');
        this.renderer.appendChild(document.body, this.dropdownPortal);
    }

    /**
     * Remove dropdown portal
     */
    private removeDropdownPortal(): void {
        if (this.dropdownPortal && this.dropdownPortal.parentNode) {
            this.dropdownPortal.parentNode.removeChild(this.dropdownPortal);
            this.dropdownPortal = null;
        }
    }

    /**
     * Calculate dropdown position
     */
    private calculatePosition(): void {
        if (!this.TriggerElement) {
            return;
        }

        const triggerRect = this.TriggerElement.nativeElement.getBoundingClientRect();
        const viewportHeight = window.innerHeight;
        const viewportWidth = window.innerWidth;

        // Parse max height from config
        const maxHeightConfig = this.DropdownConfig.MaxHeight || '300px';
        const maxHeightPx = parseInt(maxHeightConfig, 10) || 300;

        // Calculate available space
        const spaceBelow = viewportHeight - triggerRect.bottom - 8; // 8px margin
        const spaceAbove = triggerRect.top - 8;

        // Determine if we should render above or below
        let renderAbove = false;
        let maxHeight = maxHeightPx;

        if (this.DropdownConfig.Position === 'above') {
            renderAbove = true;
            maxHeight = Math.min(maxHeightPx, spaceAbove);
        } else if (this.DropdownConfig.Position === 'below') {
            renderAbove = false;
            maxHeight = Math.min(maxHeightPx, spaceBelow);
        } else {
            // Auto position
            if (spaceBelow < maxHeightPx && spaceAbove > spaceBelow) {
                renderAbove = true;
                maxHeight = Math.min(maxHeightPx, spaceAbove);
            } else {
                renderAbove = false;
                maxHeight = Math.min(maxHeightPx, spaceBelow);
            }
        }

        // Calculate width. When no explicit MinWidth is configured, fall back to a
        // readable default (not the trigger width) so the panel doesn't collapse to
        // a narrow column when the trigger is small — node labels need room. The
        // panel never gets narrower than the trigger, and `left` below is computed
        // from this width so a wider panel still avoids overflowing the viewport.
        const minWidth = this.DropdownConfig.MinWidth
            ? parseInt(this.DropdownConfig.MinWidth, 10)
            : TreeDropdownComponent.DEFAULT_PANEL_MIN_WIDTH;
        const width = Math.max(minWidth, triggerRect.width);

        // Ensure dropdown doesn't go off screen horizontally
        let left = triggerRect.left;
        if (left + width > viewportWidth - 8) {
            left = viewportWidth - width - 8;
        }
        if (left < 8) {
            left = 8;
        }

        // Calculate top position
        let top: number;
        if (renderAbove) {
            top = triggerRect.top - maxHeight - 4;
        } else {
            top = triggerRect.bottom + 4;
        }

        this.Position = {
            top,
            left,
            width,
            maxHeight,
            renderAbove
        };
    }

    /**
     * Attach event listeners for click outside, scroll, resize
     */
    private attachEventListeners(): void {
        
        // Click outside - defer with a small timeout to:
        // 1. Allow the opening click event to complete
        // 2. Ensure the dropdown panel DOM element is fully rendered
        // 3. Allow Angular change detection to complete
        if (this.DropdownConfig.CloseOnOutsideClick !== false) {
            
            setTimeout(() => {
                
                // Only attach if still open (could have been closed in the meantime)
                if (!this.IsOpen) {
                    
                    return;
                }
                
                this.clickOutsideListener = this.renderer.listen('document', 'click', (event: MouseEvent) => {
                    const target = event.target as HTMLElement;
                    
                    
                    // Double check we're still open
                    if (!this.IsOpen) {
                        
                        return;
                    }
                    const isInsideTrigger = this.TriggerElement?.nativeElement?.contains(target);
                    // Check if click is inside the dropdown panel (rendered inline, not in portal)
                    const isInsideDropdown = this.DropdownPanel?.nativeElement?.contains(target);
                    
                    

                    if (!isInsideTrigger && !isInsideDropdown) {
                        
                        this.Close('outsideClick');
                    } else {
                        
                    }
                });
            }, 100); // 100ms delay to ensure DOM is stable
        } else {
            
        }

        // Escape key — listen on window in capture phase so Escape is consumed before
        // earlier document-level dialog/window/popover listeners close the surrounding host.
        if (this.DropdownConfig.CloseOnEscape !== false) {
            window.addEventListener('keydown', this.handleEscapeKey, true);
        }

        // Scroll - reposition dropdown
        this.scrollListener = this.renderer.listen('window', 'scroll', () => {
            if (this.IsOpen) {
                this.calculatePosition();
                this.updateDropdownPortalPosition();
            }
        });

        // Resize - reposition dropdown
        this.resizeListener = this.renderer.listen('window', 'resize', () => {
            if (this.IsOpen) {
                this.calculatePosition();
                this.updateDropdownPortalPosition();
            }
        });
    }

    /**
     * Remove event listeners
     */
    private removeEventListeners(): void {
        if (this.clickOutsideListener) {
            this.clickOutsideListener();
            this.clickOutsideListener = null;
        }

        window.removeEventListener('keydown', this.handleEscapeKey, true);

        if (this.scrollListener) {
            this.scrollListener();
            this.scrollListener = null;
        }

        if (this.resizeListener) {
            this.resizeListener();
            this.resizeListener = null;
        }
    }

    /**
     * Handle escape key in capture phase so the open dropdown closes before any earlier
     * document-level dialog or popover listener sees the event.
     */
    private handleEscapeKey = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' && this.IsOpen && this.DropdownConfig.CloseOnEscape !== false) {
            this.closeOnEscape(event);
        }
    };

    /**
     * Escape while the dropdown is open closes only the dropdown (#5415), stops the key
     * from reaching surrounding hosts, and returns focus to the trigger.
     */
    private closeOnEscape(event: KeyboardEvent): void {
        event.preventDefault();
        event.stopPropagation();
        this.Close('escape');
        if (!this.IsOpen) {
            this.TriggerElement?.nativeElement?.focus();
        }
    }

    /**
     * Update dropdown portal position
     */
    private updateDropdownPortalPosition(): void {
        if (!this.dropdownPortal || !this.Position) {
            return;
        }

        this.renderer.setStyle(this.dropdownPortal, 'top', `${this.Position.top}px`);
        this.renderer.setStyle(this.dropdownPortal, 'left', `${this.Position.left}px`);
        this.renderer.setStyle(this.dropdownPortal, 'width', `${this.Position.width}px`);
    }

    /**
     * Perform search on tree
     */
    private performSearch(text: string): void {
        // Fire before event
        const beforeEvent = new BeforeSearchEventArgs(this, text);
        this.BeforeSearch.emit(beforeEvent);

        if (beforeEvent.Cancel) {
            return;
        }

        const searchText = beforeEvent.ModifiedSearchText ?? text;

        // Guard: tree component may not be ready or may have no nodes loaded
        if (!this.TreeComponent || !this.IsLoaded) {
            return;
        }

        const matchedNodes = this.TreeComponent.FilterNodes(
            searchText,
            {
                caseSensitive: this.SearchConfig.CaseSensitive,
                searchBranches: this.SearchConfig.SearchBranches ?? true,
                searchLeaves: this.SearchConfig.SearchLeaves ?? true,
                searchDescription: this.SearchConfig.SearchDescription
            }
        );

        // Auto-expand to show matches — guard against empty results. One batched call with no
        // change detection of its own: the detectChanges() below is the only pass for this search.
        if (matchedNodes.length > 0 && this.SearchConfig.AutoExpandMatches !== false && searchText.trim()) {
            this.TreeComponent.ExpandToNodes(matchedNodes.map(node => node.ID), false);
        }

        // Fire after event
        const afterEvent = new AfterSearchEventArgs(this, searchText, matchedNodes ?? []);
        this.AfterSearch.emit(afterEvent);

        this.cdr.detectChanges();
    }

    /**
     * Clear search filter
     */
    private clearSearch(): void {
        if (this.TreeComponent?.Nodes?.length) {
            this.TreeComponent.FilterNodes('', {});
            this.cdr.detectChanges();
        }
    }

    /**
     * Get all visible nodes in tree order (for keyboard navigation)
     */
    private getVisibleNodesInOrder(nodes: TreeNode[]): TreeNode[] {
        if (!nodes || nodes.length === 0) return [];
        const result: TreeNode[] = [];
        this.collectVisibleNodesRecursive(nodes, result);
        return result;
    }

    private collectVisibleNodesRecursive(nodes: TreeNode[], result: TreeNode[]): void {
        if (!nodes) return;
        for (const node of nodes) {
            if (node.Visible) {
                result.push(node);
                if (node.Expanded && node.Type === 'branch' && node.Children?.length) {
                    this.collectVisibleNodesRecursive(node.Children, result);
                }
            }
        }
    }

    /**
     * Sync value to tree selection
     */
    private syncValueToSelection(): void {
        if (!this.TreeComponent || !this.IsLoaded) {
            return;
        }

        // Convert CompositeKey(s) to string IDs for tree selection
        const ids = this.GetSelectedIDsArray();

        // Pass emitChange=false to avoid emitting SelectionChange during sync
        // This prevents unnecessary events and parent component confusion
        this.TreeComponent.SelectNodes(ids, false);

        // Use try-catch as defensive measure since tree component may not be fully ready
        try {
            this.SelectedNodes = this.TreeComponent.GetSelectedNodes() || [];
        } catch {
            this.SelectedNodes = [];
        }

        // Clear pending display text since we now have real nodes
        this._pendingDisplayText = null;

        this.cdr.detectChanges();
    }

    /**
     * Fetch display text for value before tree loads using Metadata.GetEntityRecordName
     */
    private async fetchDisplayTextForValue(val: CompositeKey | CompositeKey[] | null): Promise<void> {
        // Determine which entity to look up: prefer LeafConfig, fall back to BranchConfig
        // (branch-only dropdowns have no LeafConfig)
        const entityName = this.LeafConfig?.EntityName ?? this.BranchConfig?.EntityName;
        if (!val || !entityName) {
            this._pendingDisplayText = null;
            this.cdr.detectChanges();
            return;
        }

        try {
            const md = this.ProviderToUse;

            if (Array.isArray(val)) {
                // Multiple selection
                if (val.length === 0) {
                    this._pendingDisplayText = null;
                } else if (val.length === 1) {
                    this._pendingDisplayText = await md.GetEntityRecordName(entityName, val[0]);
                } else {
                    this._pendingDisplayText = `${val.length} items selected`;
                }
            } else {
                // Single selection
                this._pendingDisplayText = await md.GetEntityRecordName(entityName, val);
            }
        } catch (error) {
            console.warn('[TreeDropdown] Failed to fetch display text:', error);
            this._pendingDisplayText = null;
        }

        this.cdr.detectChanges();
    }

    // ========================================
    // Template Helpers
    // ========================================

    /**
     * Get display text for selected value(s)
     */
    public GetDisplayText(): string {
        // If we have selected nodes from the tree, use those
        if (this.SelectedNodes.length > 0) {
            if (this.SelectionMode === 'single') {
                return this.SelectedNodes[0].Label;
            }

            // Multiple selection
            if (this.SelectedNodes.length === 1) {
                return this.SelectedNodes[0].Label;
            }

            return `${this.SelectedNodes.length} items selected`;
        }

        // If tree not loaded but we have pending display text from Metadata lookup
        if (this._pendingDisplayText) {
            return this._pendingDisplayText;
        }

        return '';
    }

    /** @deprecated Use {@link GetDisplayText}. */
    public getDisplayText(): string {
      return this.GetDisplayText();
    }

    /**
     * Get display icon for single selection
     */
    public GetDisplayIcon(): string | null {
        if (!this.ShowIconInDisplay || this.SelectedNodes.length !== 1) {
            return null;
        }
        return this.SelectedNodes[0].Icon;
    }

    /** @deprecated Use {@link GetDisplayIcon}. */
    public getDisplayIcon(): string | null {
      return this.GetDisplayIcon();
    }

    /**
     * Get display color for single selection
     */
    public GetDisplayColor(): string | null {
        if (this.SelectedNodes.length !== 1) {
            return null;
        }
        return this.SelectedNodes[0].Color || null;
    }

    /** @deprecated Use {@link GetDisplayColor}. */
    public getDisplayColor(): string | null {
      return this.GetDisplayColor();
    }

    /**
     * Check if has selection
     */
    public HasSelection(): boolean {
        return this.SelectedNodes.length > 0 || this._pendingDisplayText != null;
    }

    /** @deprecated Use {@link HasSelection}. */
    public hasSelection(): boolean {
      return this.HasSelection();
    }

    /**
     * Get dropdown panel styles
     */
    public GetDropdownStyles(): Record<string, string> {
        if (!this.Position) {
            return {};
        }

        return {
            top: `${this.Position.top}px`,
            left: `${this.Position.left}px`,
            width: `${this.Position.width}px`,
            maxHeight: `${this.Position.maxHeight}px`
        };
    }

    /** @deprecated Use {@link GetDropdownStyles}. */
    public getDropdownStyles(): Record<string, string> {
      return this.GetDropdownStyles();
    }

    /**
     * Get trigger classes
     */
    public GetTriggerClasses(): Record<string, boolean> {
        return {
            'tree-dropdown-trigger': true,
            'tree-dropdown-trigger--open': this.IsOpen,
            'tree-dropdown-trigger--disabled': this.Disabled,
            'tree-dropdown-trigger--has-value': this.HasSelection(),
            'tree-dropdown-trigger--loading': this.IsLoading && this.ShowLoadingInTrigger
        };
    }

    /** @deprecated Use {@link GetTriggerClasses}. */
    public getTriggerClasses(): Record<string, boolean> {
      return this.GetTriggerClasses();
    }

    /**
     * Get selected IDs as a string array for passing to tree component.
     * Extracts the first key value from each CompositeKey (typically the ID field).
     */
    public GetSelectedIDsArray(): string[] {
        if (!this._value) {
            return [];
        }

        const keys = Array.isArray(this._value) ? this._value : [this._value];
        return keys.map(key => {
            // Get the first value from the composite key (usually the ID)
            const firstValue = key.GetValueByIndex(0);
            return firstValue != null ? String(firstValue) : '';
        }).filter(id => id !== '');
    }

    /** @deprecated Use {@link GetSelectedIDsArray}. */
    public getSelectedIDsArray(): string[] {
      return this.GetSelectedIDsArray();
    }
}
