import { ChangeDetectorRef, Component, EventEmitter, HostListener, Input, OnChanges, OnInit, Output, SimpleChanges, inject } from '@angular/core';
import { MJAPIScopeEntity } from '@memberjunction/core-entities';
import { GraphQLDataProvider, GraphQLEncryptionClient } from '@memberjunction/graphql-dataprovider';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { APIKeysEngineBase, parseAPIScopeUIConfig } from '@memberjunction/api-keys-base';

/** Scope selection item */
interface ScopeItem {
    scope: MJAPIScopeEntity;
    selected: boolean;
}

/** Grouped scopes by category */
interface ScopeCategory {
    name: string;
    icon: string;
    color: string;
    scopes: ScopeItem[];
    expanded: boolean;
    allSelected: boolean;
}

/** Result of key creation */
export interface APIKeyCreateResult {
    success: boolean;
    apiKeyId?: string;
    rawKey?: string;
    error?: string;
}
/**
 * Dialog for creating new API keys
 * Shows the raw key only once - it cannot be recovered after closing
 */
@Component({
  standalone: false,
    selector: 'mj-api-key-create-dialog',
    templateUrl: './api-key-create-dialog.component.html',
    styleUrls: ['./api-key-create-dialog.component.css']
})
export class APIKeyCreateDialogComponent extends BaseAngularComponent implements OnInit, OnChanges {
    @Input() Visible = false;
    @Output() VisibleChange = new EventEmitter<boolean>();
    @Output() Created = new EventEmitter<APIKeyCreateResult>();
    @Output() NavigateToScopes = new EventEmitter<void>();
    @Output() Closed = new EventEmitter<void>();

    // Form fields
    public Label = '';
    public Description = '';
    public ExpiresAt: Date | null = null;
    public NeverExpires = true;
    public ResourcePattern = '';
    public AvailableEntities: string[] = [];

    public get IsOwner(): boolean {
        return this.ProviderToUse?.CurrentUser?.Type?.trim().toLowerCase() === 'owner';
    }

    // Expiration presets
    public ExpirationPresets = [
        { label: '30 days', days: 30 },
        { label: '90 days', days: 90 },
        { label: '1 year', days: 365 },
        { label: 'Custom', days: -1 }
    ];
    public SelectedPreset: { label: string; days: number } | null = null;

    // Scopes
    public ScopeCategories: ScopeCategory[] = [];
    public IsLoadingScopes = true;

    // State
    public IsCreating = false;
    public Step: 'configure' | 'scopes' | 'success' = 'configure';
    public RawApiKey = '';
    public KeyCopied = false;
    public Error = '';

    // Default UI config for categories without explicit configuration
    private readonly defaultUIConfig = {
        icon: 'fa-solid fa-ellipsis',
        color: 'var(--mj-text-muted)'
    };

    /** Explorer has no zone-driven change detection: every state change after an await asks for a render. */
    private readonly cdr = inject(ChangeDetectorRef);

    ngOnInit(): void {
        this.refreshAvailableEntities();
        void this.loadScopes();
    }

    /** Re-reads the scopes each time the dialog opens, so scopes added since page load are offered. */
    ngOnChanges(changes: SimpleChanges): void {
        if (changes['Visible'] && this.Visible && !changes['Visible'].isFirstChange()) {
            this.refreshAvailableEntities();
            void this.loadScopes();
        }
    }

    private refreshAvailableEntities(): void {
        const currentUser = this.ProviderToUse?.CurrentUser;
        this.AvailableEntities = (this.ProviderToUse?.Entities ?? [])
            .filter((e) => this.IsOwner || (Boolean(currentUser) && e.GetUserPermisions(currentUser)?.CanRead === true))
            .map((e) => e.Name)
            .filter((name): name is string => Boolean(name))
            .sort((a, b) => a.localeCompare(b));
    }

    /**
     * Handle escape key to close dialog
     */
    @HostListener('document:keydown.escape')
    public onEscapeKey(): void {
        if (this.Visible && !this.IsCreating) {
            this.close();
        }
    }

    /**
     * Load available scopes from cached data.
     * Uses UIConfig from root scopes for category icons/colors.
     */
    private async loadScopes(): Promise<void> {
        this.IsLoadingScopes = true;
        try {
            // The engine loads in the background after sign-in in the browser; wait for it before reading its cache.
            await APIKeysEngineBase.Instance.EnsureLoaded(undefined, this.ProviderToUse);
            const base = APIKeysEngineBase.Instance;
            const nonOwnerAllowedScopes = new Set(['entity:read', 'view:run']);

            // Build a map of category -> root scope UIConfig from all root scopes
            // Root scopes (ParentID is null) define the UI appearance for their category
            const categoryUIConfigs = new Map<string, { icon: string; color: string }>();
            for (const scope of base.Scopes) {
                if (!scope.ParentID) {
                    // This is a root scope - use its UIConfig for the category
                    const uiConfig = parseAPIScopeUIConfig(scope);
                    categoryUIConfigs.set(scope.Category, {
                        icon: uiConfig.icon || this.defaultUIConfig.icon,
                        color: uiConfig.color || this.defaultUIConfig.color
                    });
                }
            }

            // Non-Owners may only delegate narrow leaf scopes (entity:read, view:run), never root/wildcard scopes
            const scopes = this.IsOwner
                ? base.Scopes
                : base.Scopes.filter(sc => Boolean(sc.ParentID) && nonOwnerAllowedScopes.has(sc.FullPath?.trim().toLowerCase() ?? ''));

            // Group scopes by category (empty categories are automatically excluded)
            const categoryMap = new Map<string, ScopeItem[]>();
            for (const scope of scopes) {
                const category = scope.Category || 'Other';
                if (!categoryMap.has(category)) {
                    categoryMap.set(category, []);
                }
                categoryMap.get(category)!.push({
                    scope,
                    selected: false
                });
            }

            // Build categories with UI config from root scopes
            this.ScopeCategories = Array.from(categoryMap.entries())
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([name, scopeItems]) => {
                    const config = categoryUIConfigs.get(name) || this.defaultUIConfig;
                    return {
                        name,
                        icon: config.icon,
                        color: config.color,
                        scopes: scopeItems.sort((a, b) => a.scope.Name.localeCompare(b.scope.Name)),
                        expanded: false,
                        allSelected: false
                    };
                });
        } catch (error) {
            console.error('Error loading scopes:', error);
        } finally {
            this.IsLoadingScopes = false;
            this.cdr.markForCheck();
        }
    }

    /**
     * Handle expiration preset selection
     */
    public OnPresetSelect(preset: { label: string; days: number }): void {
        this.SelectedPreset = preset;
        this.NeverExpires = false;

        if (preset.days > 0) {
            const date = new Date();
            date.setDate(date.getDate() + preset.days);
            this.ExpiresAt = date;
        } else {
            this.ExpiresAt = null;
        }
    }

    /** @deprecated Use {@link OnPresetSelect}. */
    public onPresetSelect(preset: { label: string; days: number }): void {
      return this.OnPresetSelect(preset);
    }

    /**
     * Handle never expires toggle
     */
    public OnNeverExpiresChange(): void {
        if (this.NeverExpires) {
            this.ExpiresAt = null;
            this.SelectedPreset = null;
        }
    }

    /** @deprecated Use {@link OnNeverExpiresChange}. */
    public onNeverExpiresChange(): void {
      return this.OnNeverExpiresChange();
    }

    /**
     * Toggle category expansion
     */
    public ToggleCategory(category: ScopeCategory): void {
        category.expanded = !category.expanded;
    }

    /** @deprecated Use {@link ToggleCategory}. */
    public toggleCategory(category: ScopeCategory): void {
      return this.ToggleCategory(category);
    }

    /**
     * Toggle all scopes in a category
     */
    public ToggleCategoryAll(category: ScopeCategory): void {
        category.allSelected = !category.allSelected;
        for (const item of category.scopes) {
            item.selected = category.allSelected;
        }
    }

    /** @deprecated Use {@link ToggleCategoryAll}. */
    public toggleCategoryAll(category: ScopeCategory): void {
      return this.ToggleCategoryAll(category);
    }

    /**
     * Update category allSelected state
     */
    public UpdateCategoryState(category: ScopeCategory): void {
        category.allSelected = category.scopes.every(s => s.selected);
    }

    /** @deprecated Use {@link UpdateCategoryState}. */
    public updateCategoryState(category: ScopeCategory): void {
      return this.UpdateCategoryState(category);
    }

    /**
     * Get selected scope count
     */
    public GetSelectedScopeCount(): number {
        return this.ScopeCategories.reduce((sum, cat) =>
            sum + cat.scopes.filter(s => s.selected).length, 0);
    }

    /** @deprecated Use {@link GetSelectedScopeCount}. */
    public getSelectedScopeCount(): number {
      return this.GetSelectedScopeCount();
    }

    /**
     * Proceed to scopes step
     */
    public GoToScopes(): void {
        if (!this.Label.trim()) {
            this.Error = 'Please enter a label for the API key';
            return;
        }
        this.Error = '';
        this.Step = 'scopes';
    }

    /** @deprecated Use {@link GoToScopes}. */
    public goToScopes(): void {
      return this.GoToScopes();
    }

    /**
     * Go back to configure step
     */
    public GoBack(): void {
        this.Step = 'configure';
    }

    /** @deprecated Use {@link GoBack}. */
    public goBack(): void {
      return this.GoBack();
    }

    /**
     * Create the API key using server-side cryptographic hashing
     */
    public async CreateKey(): Promise<void> {
        this.IsCreating = true;
        this.Error = '';

        try {
            // Get selected scope IDs
            const selectedScopeIds = this.ScopeCategories
                .flatMap(cat => cat.scopes)
                .filter(s => s.selected)
                .map(s => s.scope.ID);

            // Get the GraphQL provider and create the encryption client
            const provider = this.ProviderToUse as GraphQLDataProvider;
            const encryptionClient = new GraphQLEncryptionClient(provider);

            const resourcePattern = this.ResourcePattern.trim();
            if (!this.IsOwner && (selectedScopeIds.length === 0 || !resourcePattern || /[*?,]/.test(resourcePattern) || !this.AvailableEntities.includes(resourcePattern))) {
                this.Error = 'Please select at least one allowed scope and a readable exact entity name.';
                return;
            }

            // Call the server to create the API key with proper crypto hashing
            const result = await encryptionClient.CreateAPIKey({
                Label: this.Label.trim(),
                Description: this.Description.trim() || undefined,
                ExpiresAt: this.NeverExpires ? undefined : (this.ExpiresAt || undefined),
                ScopeIDs: selectedScopeIds.length > 0 ? selectedScopeIds : undefined,
                ResourcePattern: resourcePattern || undefined
            });

            if (result.Success && result.RawKey) {
                this.RawApiKey = result.RawKey;
                this.Step = 'success';

                this.Created.emit({
                    success: true,
                    rawKey: result.RawKey
                });
            } else {
                this.Error = result.Error || 'Failed to create API key. Please try again.';
            }
        } catch (error) {
            console.error('Error creating API key:', error);
            this.Error = 'An error occurred while creating the API key.';
        } finally {
            this.IsCreating = false;
            this.cdr.markForCheck();
        }
    }

    /** @deprecated Use {@link CreateKey}. */
    public async createKey(): Promise<void> {
      return this.CreateKey();
    }

    /**
     * Copy the API key to clipboard
     */
    public async CopyKey(): Promise<void> {
        try {
            await navigator.clipboard.writeText(this.RawApiKey);
            this.KeyCopied = true;
            this.cdr.markForCheck();
            setTimeout(() => {
                this.KeyCopied = false;
                this.cdr.markForCheck();
            }, 3000);
        } catch (error) {
            console.error('Failed to copy key:', error);
        }
    }

    /** @deprecated Use {@link CopyKey}. */
    public async copyKey(): Promise<void> {
      return this.CopyKey();
    }

    /**
     * Close the dialog and ask the host to navigate to the Scopes tab
     * so scopes can be created before generating a key.
     */
    public OpenScopesTab(): void {
        this.close();
        this.NavigateToScopes.emit();
    }

    /**
     * Close the dialog
     */
    public close(): void {
        this.reset();
        this.Visible = false;
        this.VisibleChange.emit(false);
        this.Closed.emit();
    }

    /**
     * Reset form state
     */
    private reset(): void {
        this.Label = '';
        this.Description = '';
        this.ExpiresAt = null;
        this.NeverExpires = true;
        this.ResourcePattern = '';
        this.SelectedPreset = null;
        this.Step = 'configure';
        this.RawApiKey = '';
        this.KeyCopied = false;
        this.Error = '';

        // Reset scope selections
        for (const category of this.ScopeCategories) {
            category.expanded = false;
            category.allSelected = false;
            for (const scope of category.scopes) {
                scope.selected = false;
            }
        }
    }

    /**
     * Get minimum date for expiration (tomorrow)
     */
    public GetMinDate(): Date {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        return tomorrow;
    }

    /** @deprecated Use {@link GetMinDate}. */
    public getMinDate(): Date {
      return this.GetMinDate();
    }
}
