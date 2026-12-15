/**
 * Validation types and interfaces for MetadataSync
 */

import type { MetadataKeyword } from '../constants/metadata-keywords';

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ValidationResult {
    isValid: boolean;
    errors: ValidationError[];
    warnings: ValidationWarning[];
    summary: ValidationSummary;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ValidationError {
    type: 'entity' | 'field' | 'value' | 'reference' | 'dependency' | 'circular' | 'validation';
    severity: 'error';
    entity?: string;
    field?: string;
    file: string;
    message: string;
    suggestion?: string;
    details?: any;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ValidationWarning {
    type: 'nesting' | 'naming' | 'bestpractice' | 'performance' | 'validation';
    severity: 'warning';
    entity?: string;
    field?: string;
    file: string;
    message: string;
    suggestion?: string;
    details?: any;
}

export interface ValidationSummary {
    totalFiles: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    totalEntities: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    totalErrors: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    totalWarnings: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    fileResults: Map<string, FileValidationResult>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Custom error class for validation errors
 */
export class ValidationErrorClass extends Error {
    public readonly type: ValidationError['type'];
    public readonly severity: ValidationError['severity'];
    public readonly File: string;

    /** @deprecated Use {@link File}. */
    public get file(): string {
        return this.File;
    }
    public readonly entity?: string;
    public readonly field?: string;
    public readonly suggestion?: string;
    public readonly line?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    public readonly column?: number;
    
    constructor(error: ValidationError) {
        super(error.message);
        this.name = 'ValidationError';
        this.type = error.type;
        this.severity = error.severity;
        this.File = error.file;
        this.entity = error.entity;
        this.field = error.field;
        this.suggestion = error.suggestion;
        
        // Try to extract line/column from error message if present
        const lineMatch = error.message.match(/line (\d+)/i);
        const colMatch = error.message.match(/column (\d+)/i);
        this.line = lineMatch ? parseInt(lineMatch[1]) : undefined;
        this.column = colMatch ? parseInt(colMatch[1]) : undefined;
        
        // Ensure proper prototype chain
        Object.setPrototypeOf(this, ValidationErrorClass.prototype);
    }
    
    /**
     * Get formatted error message with location info
     */
    GetFormattedMessage(): string {
        let msg = this.message;
        if (this.line) {
            msg += ` (line ${this.line}`;
            if (this.column) {
                msg += `, column ${this.column}`;
            }
            msg += ')';
        }
        return msg;
    }

    /** @deprecated Use {@link GetFormattedMessage}. */
    getFormattedMessage(): string {
        return this.GetFormattedMessage();
    }
}

/**
 * Custom warning class for validation warnings
 */
export class ValidationWarningClass extends Error {
    public readonly type: ValidationWarning['type'];
    public readonly severity: ValidationWarning['severity'];
    public readonly File: string;

    /** @deprecated Use {@link File}. */
    public get file(): string {
        return this.File;
    }
    public readonly entity?: string;
    public readonly field?: string;
    public readonly suggestion?: string;
    public readonly line?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    public readonly column?: number;
    
    constructor(warning: ValidationWarning) {
        super(warning.message);
        this.name = 'ValidationWarning';
        this.type = warning.type;
        this.severity = warning.severity;
        this.File = warning.file;
        this.entity = warning.entity;
        this.field = warning.field;
        this.suggestion = warning.suggestion;
        
        // Try to extract line/column from warning message if present
        const lineMatch = warning.message.match(/line (\d+)/i);
        const colMatch = warning.message.match(/column (\d+)/i);
        this.line = lineMatch ? parseInt(lineMatch[1]) : undefined;
        this.column = colMatch ? parseInt(colMatch[1]) : undefined;
        
        // Ensure proper prototype chain
        Object.setPrototypeOf(this, ValidationWarningClass.prototype);
    }
    
    /**
     * Get formatted warning message with location info
     */
    GetFormattedMessage(): string {
        let msg = this.message;
        if (this.line) {
            msg += ` (line ${this.line}`;
            if (this.column) {
                msg += `, column ${this.column}`;
            }
            msg += ')';
        }
        return msg;
    }

    /** @deprecated Use {@link GetFormattedMessage}. */
    getFormattedMessage(): string {
        return this.GetFormattedMessage();
    }
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FileValidationResult {
    file: string;
    entityCount: number;
    errors: ValidationError[];
    warnings: ValidationWarning[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EntityDependency {
    entityName: string;
    dependsOn: Set<string>;
    file: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ValidationOptions {
    verbose: boolean;
    outputFormat: 'human' | 'json';
    maxNestingDepth: number;
    checkBestPractices: boolean;
    include?: string[]; // Only process these directories (whitelist, supports patterns)
    exclude?: string[]; // Skip these directories (blacklist, supports patterns)
    /** When true, folders that push would skip because of their pushWhen are not validated. */
    HonorPushWhen?: boolean;
    /** When true, `dir` is treated as a root: its child folders are validated even when its own config has an entity. */
    ValidateChildFoldersOnly?: boolean;
}

/**
 * Reference type representing metadata keywords.
 * This type is now sourced from the centralized metadata-keywords constants.
 */
export type ReferenceType = MetadataKeyword;

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ParsedReference {
    type: ReferenceType;
    value: string;
    entity?: string;
    field?: string;
    fields?: Array<{field: string, value: string}>; // For multi-field lookups
    createIfMissing?: boolean;
    additionalFields?: Record<string, any>;
    /** Lowercased bare `@lookup:` flags other than `create` and `allowDefer`. Set only when there are any. */
    UnknownFlags?: string[];
}