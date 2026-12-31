import { Component, Input, Output, EventEmitter, OnInit, OnChanges, SimpleChanges, ChangeDetectorRef, HostListener } from '@angular/core';
import { EntityInfo, EntityFieldInfo } from '@memberjunction/core';
import { MJUserViewEntity_IGridAggregate as ViewGridAggregate } from '@memberjunction/core-entities';
import { ParseSimpleAggregateExpression } from './aggregate-expression';

type AggregateDisplayType = 'column' | 'card';

/**
 * Aggregate function types for simple mode
 */
export type AggregateFunctionType = 'SUM' | 'AVG' | 'COUNT' | 'MIN' | 'MAX' | 'COUNT_DISTINCT';

/**
 * Aggregate setup mode
 */
export type AggregateSetupMode = 'simple' | 'advanced' | 'smart';

/**
 * Default icons for aggregate functions
 */
const FUNCTION_ICONS: Record<AggregateFunctionType, string> = {
  'SUM': 'fa-solid fa-plus',
  'AVG': 'fa-solid fa-divide',
  'COUNT': 'fa-solid fa-hashtag',
  'MIN': 'fa-solid fa-arrow-down',
  'MAX': 'fa-solid fa-arrow-up',
  'COUNT_DISTINCT': 'fa-solid fa-fingerprint'
};

/**
 * Friendly labels for aggregate functions
 */
const FUNCTION_LABELS: Record<AggregateFunctionType, string> = {
  'SUM': 'Sum',
  'AVG': 'Average',
  'COUNT': 'Count',
  'MIN': 'Minimum',
  'MAX': 'Maximum',
  'COUNT_DISTINCT': 'Count Distinct'
};

/**
 * AggregateSetupDialogComponent - Dialog for creating/editing aggregate configurations
 *
 * Features:
 * - Simple mode: Pick column + aggregate function (SUM, AVG, COUNT, etc.)
 * - Advanced mode: Write custom SQL expression
 * - Smart mode: Describe in natural language (AI generates expression)
 * - Progressive disclosure - simple mode covers 80% of use cases
 * - Display type selection (card or column)
 * - Optional label and icon customization
 */
@Component({
  standalone: false,
  selector: 'mj-aggregate-setup-dialog',
  templateUrl: './aggregate-setup-dialog.component.html',
  styleUrls: ['./aggregate-setup-dialog.component.css']
})
export class AggregateSetupDialogComponent implements OnInit, OnChanges {
  /**
   * The entity being viewed - provides field information
   */
  @Input() Entity: EntityInfo | null = null;

  /** Lowercased names of the fields hidden from the user, which are not offered. */
  @Input() DeniedFields: ReadonlySet<string> = new Set<string>();

  /**
   * Existing aggregate to edit (null for new)
   */
  @Input() Aggregate: ViewGridAggregate | null = null;

  /**
   * Whether the dialog is open
   */
  @Input() IsOpen: boolean = false;

  /**
   * Whether the parent View Studio is in Advanced Mode
   */
  @Input() IsAdvancedMode: boolean = false;

  /**
   * Emitted when the dialog is closed
   */
  @Output() Close = new EventEmitter<void>();

  /**
   * Emitted when an aggregate is saved
   */
  @Output() Save = new EventEmitter<ViewGridAggregate>();

  // Setup mode
  Mode: AggregateSetupMode = 'simple';

  // Simple mode state
  SelectedColumn: string = '';
  SelectedFunction: AggregateFunctionType = 'SUM';
  IsColumnDropdownOpen: boolean = false;
  ColumnSearchText: string = '';

  // Advanced mode state
  Expression: string = '';

  // Smart mode state
  SmartPrompt: string = '';
  GeneratedExpression: string = '';
  IsGenerating: boolean = false;

  // Common configuration
  Label: string = '';
  DisplayType: AggregateDisplayType = 'card';
  Icon: string = '';
  Description: string = '';

  // Available functions
  AggregateFunctions: { value: AggregateFunctionType; label: string; icon: string }[] = [
    { value: 'SUM', label: 'Sum', icon: 'fa-solid fa-plus' },
    { value: 'AVG', label: 'Average', icon: 'fa-solid fa-divide' },
    { value: 'COUNT', label: 'Count', icon: 'fa-solid fa-hashtag' },
    { value: 'MIN', label: 'Minimum', icon: 'fa-solid fa-arrow-down' },
    { value: 'MAX', label: 'Maximum', icon: 'fa-solid fa-arrow-up' },
    { value: 'COUNT_DISTINCT', label: 'Count Distinct', icon: 'fa-solid fa-fingerprint' }
  ];

  // Common icons for selection
  CommonIcons: string[] = [
    'fa-solid fa-chart-line',
    'fa-solid fa-chart-bar',
    'fa-solid fa-dollar-sign',
    'fa-solid fa-users',
    'fa-solid fa-shopping-cart',
    'fa-solid fa-box',
    'fa-solid fa-clock',
    'fa-solid fa-calendar',
    'fa-solid fa-percent',
    'fa-solid fa-star',
    'fa-solid fa-check-circle',
    'fa-solid fa-exclamation-triangle'
  ];

  constructor(private cdr: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.initializeFromAggregate();
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Re-initialize when dialog opens or aggregate changes
    if (changes['IsOpen'] && this.IsOpen) {
      this.initializeFromAggregate();
    }
    if (changes['Aggregate'] && !changes['Aggregate'].firstChange) {
      this.initializeFromAggregate();
    }
  }

  /**
   * Initialize form state from existing aggregate (if editing)
   */
  private initializeFromAggregate(): void {
    if (!this.Aggregate) {
      this.resetForm();
      return;
    }

    const agg = this.Aggregate;

    // Set common fields
    this.Label = agg.label || '';
    this.DisplayType = agg.displayType || 'card';
    this.Icon = agg.icon || '';
    this.Description = agg.description || '';

    // Determine mode and populate fields
    if (agg.smartPrompt) {
      // Smart mode - has AI prompt
      this.Mode = 'smart';
      this.SmartPrompt = agg.smartPrompt;
      this.GeneratedExpression = agg.expression;
      this.Expression = agg.expression;
    } else if (this.isSimpleExpression(agg.expression)) {
      // Simple mode - can be represented as function(column)
      this.Mode = 'simple';
      const parsed = this.parseSimpleExpression(agg.expression);
      if (parsed) {
        this.SelectedFunction = parsed.func;
        this.SelectedColumn = parsed.column;
        this._previousColumn = parsed.column; // Track for auto-label updates
      }
    } else {
      // Advanced mode - custom expression
      this.Mode = 'advanced';
      this.Expression = agg.expression;
    }

    this.cdr.detectChanges();
  }

  /**
   * Reset form to default state
   */
  private resetForm(): void {
    this.Mode = 'simple';
    this.SelectedColumn = '';
    this._previousColumn = ''; // Reset previous column tracking
    this.IsColumnDropdownOpen = false;
    this.ColumnSearchText = '';
    const hasNumeric = this.NumericFields.length > 0;
    this.SelectedFunction = hasNumeric ? 'SUM' : 'COUNT';
    this.Expression = '';
    this.SmartPrompt = '';
    this.GeneratedExpression = '';
    this.Label = hasNumeric ? '' : 'Record Count';
    this.DisplayType = 'card';
    this.Icon = '';
    this.Description = '';
  }

  /**
   * Close dropdown or slide-in drawer on Escape key
   */
  @HostListener('document:keydown.escape')
  HandleEscape(): void {
    if (!this.IsOpen) return;
    if (this.IsColumnDropdownOpen) {
      this.IsColumnDropdownOpen = false;
      this.ColumnSearchText = '';
      this.cdr.detectChanges();
    } else {
      this.OnClose();
    }
  }

  /**
   * Close custom column dropdown when clicking outside
   */
  @HostListener('document:click', ['$event'])
  HandleDocumentClick(event: MouseEvent): void {
    if (!this.IsColumnDropdownOpen) return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest('.agg-column-custom-select')) {
      this.IsColumnDropdownOpen = false;
      this.ColumnSearchText = '';
      this.cdr.detectChanges();
    }
  }

  /**
   * Check if an expression matches simple function(column) pattern
   * Also matches COUNT(*) for row counting
   */
  private isSimpleExpression(expression: string): boolean {
    return ParseSimpleAggregateExpression(expression) !== null;
  }

  /**
   * Parse a simple expression into function and column
   * Returns empty string for column if COUNT(*)
   */
  private parseSimpleExpression(expression: string): { func: AggregateFunctionType; column: string } | null {
    const parsed = ParseSimpleAggregateExpression(expression);
    return parsed ? { func: parsed.Func, column: parsed.Column } : null;
  }

  private get readableFields(): EntityFieldInfo[] {
    return (this.Entity?.Fields ?? []).filter(f => !this.DeniedFields.has(f.Name.trim().toLowerCase()));
  }

  /**
   * Get numeric fields for SUM/AVG operations
   */
  get NumericFields(): EntityFieldInfo[] {
    if (!this.Entity) return [];
    return this.readableFields.filter(f => {
      const sqlType = f.Type.toLowerCase();
      return sqlType.includes('int') ||
             sqlType.includes('decimal') ||
             sqlType.includes('numeric') ||
             sqlType.includes('float') ||
             sqlType.includes('real') ||
             sqlType.includes('money');
    });
  }

  /**
   * Get date/datetime fields for MIN/MAX operations
   */
  get DateFields(): EntityFieldInfo[] {
    if (!this.Entity) return [];
    return this.readableFields.filter(f => {
      const sqlType = f.Type.toLowerCase();
      return sqlType.includes('date') || sqlType.includes('time');
    });
  }

  /**
   * Get string fields for MIN/MAX operations
   */
  get StringFields(): EntityFieldInfo[] {
    if (!this.Entity) return [];
    return this.readableFields.filter(f => {
      const sqlType = f.Type.toLowerCase();
      return (sqlType.includes('char') || sqlType.includes('text')) && !f.IsBinaryFieldType;
    });
  }

  /**
   * Get all fields for COUNT operations
   */
  get AllFields(): EntityFieldInfo[] {
    if (!this.Entity) return [];
    return this.readableFields.filter(f => !f.IsBinaryFieldType);
  }

  /**
   * Get fields available for current function
   */
  get AvailableFields(): EntityFieldInfo[] {
    // COUNT and COUNT_DISTINCT can use any field
    if (this.SelectedFunction === 'COUNT' || this.SelectedFunction === 'COUNT_DISTINCT') {
      return this.AllFields;
    }
    // SUM and AVG only work with numeric fields
    if (this.SelectedFunction === 'SUM' || this.SelectedFunction === 'AVG') {
      return this.NumericFields;
    }
    // MIN and MAX work with numeric and date fields only (not text/varchar)
    if (this.SelectedFunction === 'MIN' || this.SelectedFunction === 'MAX') {
      // Combine numeric and date fields (avoiding duplicates)
      const combined = [...this.NumericFields, ...this.DateFields];
      // Remove duplicates by field ID
      const seen = new Set<string>();
      return combined.filter(f => {
        if (seen.has(f.ID)) return false;
        seen.add(f.ID);
        return true;
      });
    }
    // Default to all fields
    return this.AllFields;
  }

  /**
   * Available fields filtered by search query and Standard/Advanced Mode
   */
  get FilteredAvailableFields(): EntityFieldInfo[] {
    const base = this.AvailableFields.filter(f =>
      this.IsAdvancedMode || !f.Name.startsWith('__mj_') || f.Name === this.SelectedColumn
    );
    const query = this.ColumnSearchText.trim().toLowerCase();
    if (!query) {
      return base;
    }
    return base.filter(f =>
      f.DisplayNameOrName.toLowerCase().includes(query) ||
      f.Name.toLowerCase().includes(query) ||
      (f.Description && f.Description.toLowerCase().includes(query)) ||
      (f.Type && f.Type.toLowerCase().includes(query))
    );
  }

  /**
   * Currently selected EntityFieldInfo for the column dropdown
   */
  get SelectedFieldInfo(): EntityFieldInfo | undefined {
    if (!this.SelectedColumn || !this.Entity) return undefined;
    return this.Entity.Fields.find(f => f.Name === this.SelectedColumn);
  }

  /**
   * Friendly display label for the custom column dropdown trigger
   */
  get SelectedColumnDisplayLabel(): string {
    if (!this.SelectedColumn) {
      return this.SelectedFunction === 'COUNT'
        ? 'All Records — COUNT(*)'
        : 'Select a column to calculate...';
    }
    const info = this.SelectedFieldInfo;
    return info ? info.DisplayNameOrName : this.SelectedColumn;
  }

  /**
   * Toggle custom searchable column dropdown
   */
  ToggleColumnDropdown(event?: MouseEvent): void {
    event?.stopPropagation();
    this.IsColumnDropdownOpen = !this.IsColumnDropdownOpen;
    if (!this.IsColumnDropdownOpen) {
      this.ColumnSearchText = '';
    } else {
      this.ColumnHighlightIndex = 0;
    }
    this.cdr.detectChanges();
  }

  public ColumnHighlightIndex: number = 0;

  /**
   * Select a column from the custom searchable dropdown
   */
  SelectColumnFromDropdown(fieldName: string, event?: MouseEvent): void {
    event?.stopPropagation();
    this.SelectedColumn = fieldName;
    this.IsColumnDropdownOpen = false;
    this.ColumnSearchText = '';
    this.OnColumnSelected(fieldName);
  }

  /**
   * Handle keyboard navigation (ArrowDown / ArrowUp / Enter / Escape) inside column search input
   */
  OnColumnSearchKeydown(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      this.IsColumnDropdownOpen = false;
      this.ColumnSearchText = '';
      this.cdr.detectChanges();
      return;
    }
    const options: string[] = [
      ...(this.SelectedFunction === 'COUNT' ? [''] : []),
      ...this.FilteredAvailableFields.map(f => f.Name)
    ];
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (options.length > 0) {
        this.ColumnHighlightIndex = Math.min(this.ColumnHighlightIndex + 1, options.length - 1);
        this.cdr.detectChanges();
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.length > 0) {
        this.ColumnHighlightIndex = Math.max(0, this.ColumnHighlightIndex - 1);
        this.cdr.detectChanges();
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const idx = Math.min(this.ColumnHighlightIndex, Math.max(0, options.length - 1));
      if (idx < options.length) {
        this.SelectColumnFromDropdown(options[idx]);
      }
    }
  }

  /**
   * Handle keyboard navigation on the aggregate target field trigger button
   */
  OnColumnTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!this.IsColumnDropdownOpen) {
        this.ToggleColumnDropdown();
      } else {
        this.OnColumnSearchKeydown(event);
      }
    } else if (event.key === 'Escape' && this.IsColumnDropdownOpen) {
      event.preventDefault();
      event.stopPropagation();
      this.IsColumnDropdownOpen = false;
      this.ColumnSearchText = '';
      this.cdr.detectChanges();
    }
  }

  /**
   * Handle changes from <mj-code-editor> in Advanced SQL mode
   */
  OnSqlExpressionChange(value: string): void {
    this.Expression = value;
    this.cdr.detectChanges();
  }

  /**
   * Set the setup mode
   */
  SetMode(mode: AggregateSetupMode): void {
    this.Mode = mode;

    // If switching from smart mode with generated expression, populate advanced mode
    if (mode === 'advanced' && this.GeneratedExpression) {
      this.Expression = this.GeneratedExpression;
    } else if (mode === 'advanced' && !this.Expression.trim()) {
      // Seed from simple expression if present
      const simpleExpr = this.SelectedFunction && (this.SelectedColumn || this.SelectedFunction === 'COUNT')
        ? (!this.SelectedColumn && this.SelectedFunction === 'COUNT'
            ? 'COUNT(*)'
            : this.SelectedFunction === 'COUNT_DISTINCT'
              ? `COUNT(DISTINCT ${this.SelectedColumn.includes(' ') ? '[' + this.SelectedColumn + ']' : this.SelectedColumn})`
              : `${this.SelectedFunction}(${this.SelectedColumn.includes(' ') ? '[' + this.SelectedColumn + ']' : this.SelectedColumn})`)
        : '';
      if (simpleExpr) {
        this.Expression = simpleExpr;
      }
    }

    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link SetMode}. */
  setMode(mode: AggregateSetupMode): void {
    return this.SetMode(mode);
  }

  /**
   * Handle function button click - captures old value before changing
   * Called from template when user clicks a function button
   */
  SelectFunction(newFunction: AggregateFunctionType): void {
    if (newFunction === this.SelectedFunction) return;

    const previousFunction = this.SelectedFunction;
    this.SelectedFunction = newFunction;
    this.onFunctionChange(previousFunction);
  }

  /** @deprecated Use {@link SelectFunction}. */
  selectFunction(newFunction: AggregateFunctionType): void {
    return this.SelectFunction(newFunction);
  }

  /**
   * Handle column selection from dropdown
   * Called from template with the NEW value from ngModelChange
   * We track the previous value internally
   */
  private _previousColumn: string = '';

  OnColumnSelected(newColumn: string): void {
    const previousColumn = this._previousColumn;
    this._previousColumn = newColumn;
    this.OnColumnChange(previousColumn);
  }

  /** @deprecated Use {@link OnColumnSelected}. */
  onColumnSelected(newColumn: string): void {
    return this.OnColumnSelected(newColumn);
  }

  /**
   * Handle function selection change (internal)
   */
  private onFunctionChange(previousFunction: AggregateFunctionType): void {
    // Check if label matches what we would have auto-generated for the OLD function
    const shouldUpdateLabel = this.shouldAutoUpdateLabel(previousFunction, this.SelectedColumn);

    // If current column is not valid for new function, clear it
    const validFields = this.AvailableFields;
    if (this.SelectedColumn && !validFields.find(f => f.Name === this.SelectedColumn)) {
      this.SelectedColumn = '';
    }

    // Update label if it was auto-generated (matches old pattern) or is empty
    // For COUNT, we can set auto-label even without a column (COUNT(*))
    if (shouldUpdateLabel && (this.SelectedColumn || this.SelectedFunction === 'COUNT')) {
      this.setAutoLabel();
    }

    this.cdr.detectChanges();
  }

  /**
   * Handle column selection change
   */
  OnColumnChange(previousColumn: string): void {
    // Check if label matches what we would have auto-generated for the OLD column
    const shouldUpdateLabel = this.shouldAutoUpdateLabel(this.SelectedFunction, previousColumn);

    // Update label if it was auto-generated (matches old pattern) or is empty
    if (shouldUpdateLabel) {
      this.setAutoLabel();
    }

    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnColumnChange}. */
  onColumnChange(previousColumn: string): void {
    return this.OnColumnChange(previousColumn);
  }

  /**
   * Check if the current label matches what we would have auto-generated
   * for the given function and column. If so, we should update the label
   * when either changes. This allows auto-updating while preserving manual edits.
   */
  private shouldAutoUpdateLabel(func: AggregateFunctionType, column: string): boolean {
    // Always update if label is empty
    if (!this.Label) return true;

    // Check if current label matches the auto-generated pattern for the old values
    const expectedOldLabel = this.generateAutoLabel(func, column);
    return expectedOldLabel !== null && this.Label === expectedOldLabel;
  }

  /**
   * Generate what the auto-label would be for a given function and column
   * Returns null if we can't generate a label (missing data)
   * Handles COUNT(*) case with "Record Count" label
   */
  private generateAutoLabel(func: AggregateFunctionType, column: string): string | null {
    if (!func) return null;

    // Handle COUNT(*) case - no column needed
    if (!column) {
      if (func === 'COUNT') {
        return 'Record Count';
      }
      return null; // Other functions require a column
    }

    const field = this.Entity?.Fields.find(f => f.Name === column);
    if (!field) return null;

    const funcLabel = FUNCTION_LABELS[func] || func;
    return `${funcLabel} of ${field.DisplayNameOrName}`;
  }

  /**
   * Set the auto-generated label based on current function and column
   */
  private setAutoLabel(): void {
    const label = this.generateAutoLabel(this.SelectedFunction, this.SelectedColumn);
    if (label) {
      this.Label = label;
    }
  }

  /**
   * Select an icon
   */
  SelectIcon(icon: string): void {
    this.Icon = icon;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link SelectIcon}. */
  selectIcon(icon: string): void {
    return this.SelectIcon(icon);
  }

  /**
   * Clear the icon
   */
  ClearIcon(): void {
    this.Icon = '';
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link ClearIcon}. */
  clearIcon(): void {
    return this.ClearIcon();
  }

  /**
   * Build the expression based on current mode
   */
  private buildExpression(): string {
    switch (this.Mode) {
      case 'simple':
        if (!this.SelectedFunction) return '';
        // COUNT can work without a column (uses COUNT(*))
        // COUNT_DISTINCT requires a column
        if (!this.SelectedColumn) {
          if (this.SelectedFunction === 'COUNT') {
            return 'COUNT(*)';
          }
          return ''; // Other functions require a column
        }
        // Use brackets for column names with spaces
        const columnRef = this.SelectedColumn.includes(' ')
          ? `[${this.SelectedColumn}]`
          : this.SelectedColumn;
        if (this.SelectedFunction === 'COUNT_DISTINCT') {
          return `COUNT(DISTINCT ${columnRef})`;
        }
        return `${this.SelectedFunction}(${columnRef})`;

      case 'advanced':
        return this.Expression;

      case 'smart':
        return this.GeneratedExpression || '';

      default:
        return '';
    }
  }

  /**
   * Check if the form is valid
   */
  get IsValid(): boolean {
    const hasExpression = !!this.buildExpression();
    const hasLabel = !!this.Label.trim();
    return hasExpression && hasLabel;
  }

  /**
   * Get validation message
   */
  get ValidationMessage(): string {
    if (!this.Label.trim()) {
      return 'Please enter a label for this aggregate';
    }

    switch (this.Mode) {
      case 'simple':
        // COUNT can work without a column (uses COUNT(*))
        // All other functions require a column
        if (!this.SelectedColumn && this.SelectedFunction !== 'COUNT') {
          return 'Please select a column';
        }
        break;
      case 'advanced':
        if (!this.Expression.trim()) return 'Please enter an expression';
        break;
      case 'smart':
        if (!this.GeneratedExpression) return 'Please generate an expression from your prompt';
        break;
    }

    return '';
  }

  /**
   * Save the aggregate
   */
  OnSave(): void {
    if (!this.IsValid) return;

    const aggregate: ViewGridAggregate = {
      id: this.Aggregate?.id || this.generateId(),
      expression: this.buildExpression(),
      displayType: this.DisplayType,
      label: this.Label.trim(),
      description: this.Description.trim() || undefined,
      icon: this.Icon || this.getDefaultIcon(),
      enabled: this.Aggregate?.enabled ?? true, // Preserve enabled state when editing, default to true for new
      order: this.Aggregate?.order || 0
    };

    // Only include smartPrompt if in smart mode
    if (this.Mode === 'smart' && this.SmartPrompt) {
      aggregate.smartPrompt = this.SmartPrompt;
    }

    this.Save.emit(aggregate);
    this.OnClose();
  }

  /** @deprecated Use {@link OnSave}. */
  onSave(): void {
    return this.OnSave();
  }

  /**
   * Get default icon based on function
   */
  private getDefaultIcon(): string {
    if (this.Mode === 'simple' && this.SelectedFunction) {
      return FUNCTION_ICONS[this.SelectedFunction] || 'fa-solid fa-chart-simple';
    }
    return 'fa-solid fa-chart-simple';
  }

  /**
   * Generate a unique ID for new aggregates
   */
  private generateId(): string {
    return `agg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Close the dialog
   */
  OnClose(): void {
    this.Close.emit();
  }

  /** @deprecated Use {@link OnClose}. */
  onClose(): void {
    return this.OnClose();
  }

  /**
   * Handle smart prompt generation (placeholder - actual AI call would be made by parent)
   */
  OnGenerateFromPrompt(): void {
    if (!this.SmartPrompt.trim()) return;

    this.IsGenerating = true;
    this.cdr.detectChanges();

    // This would typically call an AI service
    // For now, we'll show a placeholder message
    // The actual implementation would be handled by the parent component or a service
    setTimeout(() => {
      this.IsGenerating = false;
      // Placeholder: In real implementation, this would be replaced with AI-generated expression
      this.GeneratedExpression = '/* AI-generated expression will appear here */';
      this.cdr.detectChanges();
    }, 500);
  }

  /** @deprecated Use {@link OnGenerateFromPrompt}. */
  onGenerateFromPrompt(): void {
    return this.OnGenerateFromPrompt();
  }

  /**
   * Clear the generated expression and allow editing prompt
   */
  ClearGeneratedExpression(): void {
    this.GeneratedExpression = '';
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link ClearGeneratedExpression}. */
  clearGeneratedExpression(): void {
    return this.ClearGeneratedExpression();
  }

  /**
   * Get display label for field dropdown showing "Name (DisplayName)" format
   * If DisplayName equals Name or is not set, just show Name
   */
  GetFieldDisplayLabel(field: EntityFieldInfo): string {
    if (field.DisplayName && field.DisplayName !== field.Name) {
      return `${field.Name} (${field.DisplayName})`;
    }
    return field.Name;
  }

  /** @deprecated Use {@link GetFieldDisplayLabel}. */
  getFieldDisplayLabel(field: EntityFieldInfo): string {
    return this.GetFieldDisplayLabel(field);
  }
}
