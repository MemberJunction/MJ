import { Component, Input, Output, EventEmitter, ChangeDetectorRef, ChangeDetectionStrategy, OnInit, OnDestroy, HostListener } from '@angular/core';
import { MJCredentialEntity, MJCredentialTypeEntity, MJCredentialCategoryEntity } from '@memberjunction/core-entities';
import { RunView } from '@memberjunction/core';
import { IsValueEncrypted, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

interface FieldSchemaProperty {
    name: string;
    type: string;
    title: string;
    description: string;
    isSecret: boolean;
    required: boolean;
    order: number;
    // JSON Schema constraint properties
    enum?: string[];       // List of allowed values
    const?: unknown;           // Fixed immutable value
    default?: unknown;         // Pre-filled value
    format?: string;       // Format validation (uri, email, date, etc.)
    pattern?: string;      // Regex pattern
    minLength?: number;    // Minimum string length
    maxLength?: number;    // Maximum string length
    minimum?: number;      // Minimum numeric value
    maximum?: number;      // Maximum numeric value
}

interface CredentialValues {
    [key: string]: string | number | boolean;
}

@Component({
  standalone: false,
    selector: 'mj-credential-edit-panel',
    templateUrl: './credential-edit-panel.component.html',
    styleUrls: ['./credential-edit-panel.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class CredentialEditPanelComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    @Input() credential: MJCredentialEntity | null = null;
    @Input() credentialTypes: MJCredentialTypeEntity[] = [];
    @Input() isOpen = false;

    @Output() close = new EventEmitter<void>();
    @Output() saved = new EventEmitter<MJCredentialEntity>();
    @Output() deleted = new EventEmitter<string>();

    public isLoading = false;
    public isSaving = false;
    public isNew = false;
    public categories: MJCredentialCategoryEntity[] = [];

    // Form fields
    public name = '';
    public description = '';
    public selectedTypeId = '';
    public selectedCategoryId = '';
    public isActive = true;
    public isDefault = false;
    public expiresAt: Date | null = null;

    /**
     * True when the credential being edited has stored values the server did not send. They cannot be
     * shown, so unless {@link ReplacingValues} is on, a save leaves them exactly as they are.
     */
    public StoredValuesHidden = false;

    /** True once the user has chosen to enter a full new set of values over hidden stored ones. */
    public ReplacingValues = false;

    /** Whether the value inputs are shown, validated and saved. */
    public get EditingValues(): boolean {
        return !this.StoredValuesHidden || this.ReplacingValues;
    }

    // Dynamic credential values based on type schema
    public credentialValues: CredentialValues = {};
    public schemaFields: FieldSchemaProperty[] = [];
    public showSecretFields: Set<string> = new Set();

    // Friendly inline error shown beneath the Name field (e.g. duplicate-name conflict)
    public nameError: string | null = null;

    private get _metadata() { return this.ProviderToUse; }

    constructor(private cdr: ChangeDetectorRef, private confirmService: MJConfirmService) { super(); }

    ngOnInit(): void {
        this.loadCategories();
    }

    ngOnDestroy(): void {
        // Cleanup
    }

    public get selectedType(): MJCredentialTypeEntity | null {
        return this.credentialTypes.find(t => UUIDsEqual(t.ID, this.selectedTypeId)) || null;
    }

    public get panelTitle(): string {
        return this.isNew ? 'Create Credential' : 'Edit Credential';
    }

    public get canSave(): boolean {
        if (!this.name.trim() || !this.selectedTypeId) {
            return false;
        }
        // Stored values that are being kept were validated when they were entered
        if (!this.EditingValues) {
            return true;
        }
        // Check required fields
        for (const field of this.schemaFields) {
            if (field.required && !this.credentialValues[field.name]) {
                return false;
            }
        }
        return true;
    }

    public async open(credential: MJCredentialEntity | null, preselectedTypeId?: string, preselectedCategoryId?: string): Promise<void> {
        this.isLoading = true;
        this.isOpen = true;
        this.credential = credential;
        this.isNew = !credential || !credential.ID;
        this.cdr.markForCheck();

        // Reset form
        this.resetForm();

        if (credential && credential.ID) {
            // Edit mode - populate from existing credential
            this.populateFromCredential(credential);
        } else {
            // Create mode with optional preselections
            if (preselectedTypeId) {
                this.selectedTypeId = preselectedTypeId;
                this.onTypeChange();
            }
            if (preselectedCategoryId) {
                this.selectedCategoryId = preselectedCategoryId;
            }
        }

        this.isLoading = false;
        this.cdr.markForCheck();
    }

    private resetForm(): void {
        this.name = '';
        this.description = '';
        this.selectedTypeId = '';
        this.selectedCategoryId = '';
        this.isActive = true;
        this.isDefault = false;
        this.expiresAt = null;
        this.credentialValues = {};
        this.StoredValuesHidden = false;
        this.ReplacingValues = false;
        this.schemaFields = [];
        this.showSecretFields.clear();
        this.nameError = null;
    }

    private populateFromCredential(credential: MJCredentialEntity): void {
        this.name = credential.Name || '';
        this.description = credential.Description || '';
        this.selectedTypeId = credential.CredentialTypeID || '';
        this.selectedCategoryId = credential.CategoryID || '';
        this.isActive = credential.IsActive;
        this.isDefault = credential.IsDefault;
        this.expiresAt = credential.ExpiresAt ? new Date(credential.ExpiresAt) : null;

        // Parse the type schema
        this.onTypeChange();

        // The server masks stored values, so there is nothing to show or parse
        this.StoredValuesHidden = IsValueEncrypted(credential.Values);
        if (this.StoredValuesHidden) {
            return;
        }

        // Parse stored values and filter out "undefined" strings
        try {
            if (credential.Values) {
                const parsedValues = JSON.parse(credential.Values) as CredentialValues;

                // Filter out "undefined" string values that may have been stored
                this.credentialValues = {};
                for (const [key, value] of Object.entries(parsedValues)) {
                    if (value !== 'undefined' && value !== undefined && value !== null) {
                        this.credentialValues[key] = value;
                    }
                }
            }
        } catch (e) {
            console.error('Error parsing credential values:', e);
            this.credentialValues = {};
        }
    }

    /** Opens the value inputs, empty except for the type's defaults, to replace hidden stored values. */
    public StartReplacingValues(): void {
        this.credentialValues = {};
        this.ReplacingValues = true;
        this.onTypeChange();
    }

    /** Discards what was entered and goes back to keeping the stored values. */
    public CancelReplacingValues(): void {
        this.credentialValues = {};
        this.showSecretFields.clear();
        this.ReplacingValues = false;
        this.cdr.markForCheck();
    }

    private async loadCategories(): Promise<void> {
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<MJCredentialCategoryEntity>({
                EntityName: 'MJ: Credential Categories',
                OrderBy: 'Name',
                ResultType: 'entity_object'
            });

            if (result.Success) {
                this.categories = result.Results;
            }
        } catch (error) {
            console.error('Error loading categories:', error);
        }
        this.cdr.markForCheck();
    }

    public onTypeChange(): void {
        // Uniqueness is scoped to (CredentialTypeID, Name); changing the type can
        // resolve or introduce a conflict, so any prior inline name error is now stale.
        this.nameError = null;

        const type = this.selectedType;
        if (!type || !type.FieldSchema) {
            this.schemaFields = [];
            return;
        }

        try {
            const schema = JSON.parse(type.FieldSchema) as {
                properties?: Record<string, Record<string, unknown>>;
                required?: string[]
            };
            const properties = schema.properties || {};
            const required = schema.required || [];

            this.schemaFields = Object.entries(properties).map(([name, prop]) => {
                const field: FieldSchemaProperty = {
                    name,
                    type: (prop.type as string) || 'string',
                    title: (prop.title as string) || name,
                    description: (prop.description as string) || '',
                    isSecret: prop.isSecret === true,
                    required: required.includes(name),
                    order: typeof prop.order === 'number' ? prop.order : 999
                };

                // Extract JSON Schema constraint properties
                if ('enum' in prop && Array.isArray(prop.enum)) {
                    field.enum = prop.enum as string[];
                }
                if ('const' in prop) {
                    field.const = prop.const;
                }
                if ('default' in prop) {
                    field.default = prop.default;
                }
                if ('format' in prop) {
                    field.format = prop.format as string;
                }
                if ('pattern' in prop) {
                    field.pattern = prop.pattern as string;
                }
                if ('minLength' in prop) {
                    field.minLength = prop.minLength as number;
                }
                if ('maxLength' in prop) {
                    field.maxLength = prop.maxLength as number;
                }
                if ('minimum' in prop) {
                    field.minimum = prop.minimum as number;
                }
                if ('maximum' in prop) {
                    field.maximum = prop.maximum as number;
                }

                return field;
            });

            // Sort by order
            this.schemaFields.sort((a, b) => a.order - b.order);

            // Initialize any missing values with defaults or const values
            for (const field of this.schemaFields) {
                if (!(field.name in this.credentialValues)) {
                    // Priority: const > default > empty
                    if (field.const !== undefined) {
                        this.credentialValues[field.name] = String(field.const);
                    } else if (field.default !== undefined) {
                        this.credentialValues[field.name] = String(field.default);
                    } else {
                        this.credentialValues[field.name] = '';
                    }
                }
            }
        } catch (e) {
            console.error('Error parsing field schema:', e);
            this.schemaFields = [];
        }
        this.cdr.markForCheck();
    }

    public toggleSecretVisibility(fieldName: string): void {
        if (this.showSecretFields.has(fieldName)) {
            this.showSecretFields.delete(fieldName);
        } else {
            this.showSecretFields.add(fieldName);
        }
        this.cdr.markForCheck();
    }

    public isSecretVisible(fieldName: string): boolean {
        return this.showSecretFields.has(fieldName);
    }

    public async save(): Promise<void> {
        if (!this.canSave) {
            MJNotificationService.Instance.CreateSimpleNotification('Please fill in all required fields', 'warning', 3000);
            return;
        }

        // Validate all fields against schema constraints
        const validationErrors = this.EditingValues ? this.validateAllFields() : [];
        if (validationErrors.length > 0) {
            const errorMessage = validationErrors.length === 1
                ? validationErrors[0]
                : `Validation errors:\n${validationErrors.map(e => `• ${e}`).join('\n')}`;
            MJNotificationService.Instance.CreateSimpleNotification(errorMessage, 'error', 5000);
            return;
        }

        // Pre-save uniqueness check: the DB enforces UNIQUE (CredentialTypeID, Name).
        // Catch the conflict here so the user sees a friendly inline message instead
        // of a raw unique-constraint error from the database.
        const nameTaken = await this.isNameAlreadyTaken();
        if (nameTaken) {
            this.nameError = `A credential named "${this.name.trim()}" already exists for this type. Choose a different name.`;
            MJNotificationService.Instance.CreateSimpleNotification(this.nameError, 'warning', 5000);
            this.cdr.markForCheck();
            return;
        }

        this.isSaving = true;
        this.cdr.markForCheck();

        try {
            let entity: MJCredentialEntity;

            if (this.isNew) {
                // Create new credential
                entity = await this._metadata.GetEntityObject<MJCredentialEntity>('MJ: Credentials');
                entity.NewRecord();
            } else {
                entity = this.credential!;
            }

            // Set all fields
            entity.Name = this.name.trim();
            entity.Description = this.description.trim() || null;
            entity.CredentialTypeID = this.selectedTypeId;
            entity.CategoryID = this.selectedCategoryId || null;
            entity.IsActive = this.isActive;
            entity.IsDefault = this.isDefault;
            entity.ExpiresAt = this.expiresAt;

            // Clean credential values before saving (remove "undefined" strings and empty non-required fields).
            // Hidden values that are not being replaced are left alone: writing the blank form would erase them.
            if (this.EditingValues) {
                entity.Values = JSON.stringify(this.cleanCredentialValues());
            }

            const success = await entity.Save();

            if (success) {
                const action = this.isNew ? 'created' : 'updated';
                MJNotificationService.Instance.CreateSimpleNotification(
                    `Credential "${entity.Name}" ${action} successfully`,
                    'success',
                    3000
                );
                this.saved.emit(entity);
                this.closePanel();
            } else {
                // Use CompleteMessage for full error details, fall back to Message
                const rawError = entity.LatestResult?.CompleteMessage || entity.LatestResult?.Message || 'Unknown error';
                console.error('Credential save failed:', rawError, entity.LatestResult);

                // Defense-in-depth: a concurrent save can still trip the DB UNIQUE (CredentialTypeID, Name)
                // constraint after our pre-save check. Translate that into the same friendly message
                // rather than showing the raw constraint text.
                if (this.isDuplicateNameError(rawError)) {
                    this.nameError = `A credential named "${this.name.trim()}" already exists for this type. Choose a different name.`;
                    MJNotificationService.Instance.CreateSimpleNotification(this.nameError, 'warning', 5000);
                } else {
                    MJNotificationService.Instance.CreateSimpleNotification(
                        `Failed to save credential: ${rawError}`,
                        'error',
                        8000
                    );
                }
            }
        } catch (error) {
            console.error('Error saving credential:', error);
            MJNotificationService.Instance.CreateSimpleNotification(
                'Error saving credential',
                'error',
                3000
            );
        } finally {
            this.isSaving = false;
            this.cdr.markForCheck();
        }
    }

    public async deleteCredential(): Promise<void> {
        if (this.isNew || !this.credential) return;

        const confirmed = await this.confirmService.ConfirmDelete({ title: 'Delete Credential', message: `Delete "${this.credential.Name}"?`, detail: 'This action cannot be undone.' });
        if (!confirmed) return;

        this.isSaving = true;
        this.cdr.markForCheck();

        try {
            const success = await this.credential.Delete();
            if (success) {
                MJNotificationService.Instance.CreateSimpleNotification(
                    `Credential "${this.credential.Name}" deleted successfully`,
                    'success',
                    3000
                );
                this.deleted.emit(this.credential.ID);
                this.closePanel();
            } else {
                // Use CompleteMessage for full error details, fall back to Message
                const errorMessage = this.credential.LatestResult?.CompleteMessage || this.credential.LatestResult?.Message || 'Unknown error';
                console.error('Credential delete failed:', errorMessage, this.credential.LatestResult);
                MJNotificationService.Instance.CreateSimpleNotification(
                    `Failed to delete credential: ${errorMessage}`,
                    'error',
                    8000
                );
            }
        } catch (error) {
            console.error('Error deleting credential:', error);
            MJNotificationService.Instance.CreateSimpleNotification(
                'Error deleting credential',
                'error',
                3000
            );
        } finally {
            this.isSaving = false;
            this.cdr.markForCheck();
        }
    }

    public closePanel(): void {
        this.isOpen = false;
        this.credential = null;
        this.resetForm();
        this.close.emit();
        this.cdr.markForCheck();
    }

    public onBackdropClick(): void {
        // Backdrop click disabled - panel only closeable via Cancel button or ESC key
        // This prevents accidental closes when clicking outside the panel
    }

    @HostListener('document:keydown.escape', ['$event'])
    public onEscapeKey(event: Event): void {
        if (this.isOpen && !this.isSaving) {
            event.preventDefault();
            this.closePanel();
        }
    }

    private _cachedGroupedTypes: Array<{ category: string; types: MJCredentialTypeEntity[] }> = [];
    private _lastCredentialTypesRef: MJCredentialTypeEntity[] = [];

    public get groupedCredentialTypes(): Array<{ category: string; types: MJCredentialTypeEntity[] }> {
        // Only rebuild when the input array reference changes
        if (this.credentialTypes !== this._lastCredentialTypesRef) {
            this._lastCredentialTypesRef = this.credentialTypes;
            const grouped = new Map<string, MJCredentialTypeEntity[]>();
            for (const type of this.credentialTypes) {
                const category = type.Category || 'Other';
                if (!grouped.has(category)) {
                    grouped.set(category, []);
                }
                grouped.get(category)!.push(type);
            }
            this._cachedGroupedTypes = Array.from(grouped.entries()).map(([category, types]) => ({ category, types }));
        }
        return this._cachedGroupedTypes;
    }

    public getTypeIcon(type: MJCredentialTypeEntity): string {
        const iconMap: Record<string, string> = {
            'AI': 'fa-solid fa-brain',
            'Communication': 'fa-solid fa-envelope',
            'Storage': 'fa-solid fa-cloud',
            'Database': 'fa-solid fa-database',
            'Authentication': 'fa-solid fa-shield-halved',
            'Integration': 'fa-solid fa-plug'
        };
        return type.IconClass || iconMap[type.Category] || 'fa-solid fa-key';
    }

    public getTypeColor(type: MJCredentialTypeEntity): string {
        const colorMap: Record<string, string> = {
            'AI': 'var(--mj-brand-primary)',
            'Communication': 'var(--mj-brand-primary)',
            'Storage': 'var(--mj-brand-primary)',
            'Database': 'var(--mj-status-warning)',
            'Authentication': 'var(--mj-status-success)',
            'Integration': 'var(--mj-brand-primary)'
        };
        return colorMap[type.Category] || 'var(--mj-brand-primary)';
    }

    public onValueChange(fieldName: string, value: string): void {
        this.credentialValues[fieldName] = value;
        this.cdr.markForCheck();
    }

    /**
     * Clears the inline duplicate-name error as soon as the user edits the Name field,
     * so a stale conflict message doesn't linger after they've started fixing it.
     */
    public onNameChange(): void {
        if (this.nameError) {
            this.nameError = null;
            this.cdr.markForCheck();
        }
    }

    public formatDateForInput(date: Date | null): string {
        if (!date) return '';
        const d = new Date(date);
        return d.toISOString().split('T')[0];
    }

    public onExpiresAtChange(value: string): void {
        this.expiresAt = value ? new Date(value) : null;
        this.cdr.markForCheck();
    }

    /**
     * Validates a field value against format constraints.
     */
    private validateFormat(fieldTitle: string, value: string, format: string): string | null {
        if (!value || !format) return null;

        switch (format) {
            case 'uri':
            case 'url':
                try {
                    new URL(value);
                    return null;
                } catch {
                    return `${fieldTitle} must be a valid URL`;
                }

            case 'email':
                const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                return emailRegex.test(value) ? null : `${fieldTitle} must be a valid email`;

            case 'date':
                return isNaN(Date.parse(value)) ? `${fieldTitle} must be a valid date` : null;

            case 'date-time':
                return isNaN(Date.parse(value)) ? `${fieldTitle} must be a valid date-time` : null;

            case 'uuid':
                const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                return uuidRegex.test(value) ? null : `${fieldTitle} must be a valid UUID`;

            default:
                return null;
        }
    }

    /**
     * Checks whether another credential with the same Name already exists for the
     * selected credential type. Mirrors the DB constraint UNIQUE (CredentialTypeID, Name).
     * The current record is excluded so re-saving an unchanged credential never reports a conflict.
     * Fails open (returns false) on query errors, so a transient lookup failure surfaces the
     * underlying save error rather than incorrectly blocking the user.
     */
    private async isNameAlreadyTaken(): Promise<boolean> {
        const trimmedName = this.name.trim();
        if (!trimmedName || !this.selectedTypeId) {
            return false;
        }

        const escapedName = trimmedName.replace(/'/g, "''");
        let filter = `CredentialTypeID='${this.selectedTypeId}' AND Name='${escapedName}'`;

        // In edit mode, exclude the record being edited from the conflict check.
        const currentId = this.credential?.ID;
        if (!this.isNew && currentId) {
            filter += ` AND ID<>'${currentId}'`;
        }

        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const result = await rv.RunView<MJCredentialEntity>({
            EntityName: 'MJ: Credentials',
            ExtraFilter: filter,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple'
        });

        if (!result.Success) {
            console.error('Credential name uniqueness check failed:', result.ErrorMessage);
            return false;
        }

        return result.Results.length > 0;
    }

    /**
     * Heuristic detection of a unique-constraint violation on the credential Name from a raw
     * save error. Covers SQL Server (UQ_Credential_TypeName / "duplicate key" / 2627 / 2601)
     * and PostgreSQL ("duplicate key value violates unique constraint" / 23505) wording.
     */
    private isDuplicateNameError(rawError: string): boolean {
        const message = rawError.toLowerCase();
        const mentionsUniqueViolation =
            message.includes('uq_credential_typename') ||
            message.includes('duplicate key') ||
            message.includes('unique constraint') ||
            message.includes('unique index') ||
            message.includes('violation of unique') ||
            message.includes('2627') ||
            message.includes('2601') ||
            message.includes('23505');
        return mentionsUniqueViolation;
    }

    /**
     * Validates all credential fields against their schema constraints.
     * Returns array of error messages (empty if all valid).
     */
    private validateAllFields(): string[] {
        const errors: string[] = [];

        for (const field of this.schemaFields) {
            const value = this.credentialValues[field.name];
            const stringValue = String(value || '');

            // Skip validation for const fields (they're auto-populated and read-only)
            if (field.const !== undefined) {
                continue;
            }

            // Required field validation (already handled by canSave, but included for completeness)
            if (field.required && !stringValue) {
                errors.push(`${field.title} is required`);
                continue;
            }

            // Skip further validation if field is empty and not required
            if (!stringValue) {
                continue;
            }

            // Enum validation
            if (field.enum && field.enum.length > 0) {
                if (!field.enum.includes(stringValue)) {
                    errors.push(`${field.title} must be one of: ${field.enum.join(', ')}`);
                }
            }

            // Format validation
            if (field.format) {
                const formatError = this.validateFormat(field.title, stringValue, field.format);
                if (formatError) {
                    errors.push(formatError);
                }
            }

            // Pattern validation
            if (field.pattern) {
                try {
                    const regex = new RegExp(field.pattern);
                    if (!regex.test(stringValue)) {
                        errors.push(`${field.title} does not match required pattern`);
                    }
                } catch (e) {
                    console.error(`Invalid regex pattern for ${field.name}:`, e);
                }
            }

            // Length validation
            if (field.minLength !== undefined && stringValue.length < field.minLength) {
                errors.push(`${field.title} must be at least ${field.minLength} characters`);
            }
            if (field.maxLength !== undefined && stringValue.length > field.maxLength) {
                errors.push(`${field.title} must be no more than ${field.maxLength} characters`);
            }

            // Numeric range validation (if type is number or integer)
            if (field.type === 'number' || field.type === 'integer') {
                const numValue = Number(value);
                if (!isNaN(numValue)) {
                    if (field.minimum !== undefined && numValue < field.minimum) {
                        errors.push(`${field.title} must be at least ${field.minimum}`);
                    }
                    if (field.maximum !== undefined && numValue > field.maximum) {
                        errors.push(`${field.title} must be no more than ${field.maximum}`);
                    }
                }
            }
        }

        return errors;
    }

    /**
     * Cleans credential values before saving by removing:
     * - "undefined" string values
     * - Empty strings for non-required fields
     * - null and undefined values
     */
    private cleanCredentialValues(): CredentialValues {
        const cleaned: CredentialValues = {};

        for (const field of this.schemaFields) {
            const value = this.credentialValues[field.name];

            // Skip "undefined" strings
            if (value === 'undefined') {
                continue;
            }

            // Skip null and undefined
            if (value === null || value === undefined) {
                continue;
            }

            // Skip empty strings for non-required fields (but keep empty strings for required fields)
            if (value === '' && !field.required) {
                continue;
            }

            // Keep all other values
            cleaned[field.name] = value;
        }

        return cleaned;
    }
}
