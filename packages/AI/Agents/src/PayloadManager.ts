/**
 * @fileoverview Payload management for hierarchical agent execution.
 * 
 * This module provides functionality to control which parts of a payload
 * are accessible to sub-agents (downstream) and which parts they can
 * modify (upstream). It supports JSON path-based access control with
 * wildcards and nested path support.
 * 
 * ## Key Features:
 * - Path-based access control for sub-agent data isolation
 * - Operation-level permissions (add, update, delete) per path
 * - Automatic detection of suspicious payload changes
 * - Human-readable diff generation for audit trails
 * - Configurable warning thresholds for content changes
 * 
 * ## Path Syntax:
 * - Exact paths: "customer.name"
 * - Wildcards: "customer.*" (all properties under customer)
 * - Array indices: "items[0].price" or "items[*].price"
 * - Deep wildcards: "**.id" (all id fields at any depth)
 * - Root wildcard: "*" (entire payload)
 * - Operation control: "path:add,update" (specific operations only)
 * 
 * ## Change Detection Rules:
 * - Content truncation: Warns when text reduced by >70%
 * - Key removal: Flags when non-empty keys are removed
 * - Type changes: Detects object→primitive conversions
 * - Pattern anomalies: Identifies placeholder replacements
 * 
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 * @since 3.0.0
 */

import { LogError, LogStatus } from '@memberjunction/core';
import { AgentPayloadChangeRequest } from '@memberjunction/ai-core-plus';
import { DeepDiffer, DeepDiffResult } from '@memberjunction/global';
import _ from 'lodash';
import { PayloadChangeAnalyzer, PayloadAnalysisResult, PayloadWarning } from './PayloadChangeAnalyzer';
import { 
    PayloadOperation, 
    ParsedPathWithOperations,
    ParsePathWithOperations, 
    ParsePathsWithOperations,
    isOperationAllowed
} from './types/payload-operations';
import { IsUnsafeObjectKey, StripUnsafeObjectKeys } from './unsafe-object-keys';
import {
    ApplyDeferredContainerReplacements,
    BuildNestedValue,
    CollectDeferredContainerReplacement,
    CollectProtectedDeferredSlots,
    DeferredContainerReplacement,
    FormatPayloadPath,
    GetAtPayloadSegments,
    HasCompatibleContainerPrefix,
    IsEmptiedPayloadContainer,
    IsPathKey,
    IsPlainPayloadObject,
    ParsePathKey,
    PayloadPathSegment,
    ProtectedDeferredSlots,
    ResolvePayloadPath,
    ShouldPreserveArraySlot,
} from './payload-path-keys';

type ChangeBucket = 'updateElements' | 'newElements' | 'removeElements' | 'replaceElements';

const CHANGE_BUCKETS: ChangeBucket[] = ['updateElements', 'newElements', 'removeElements', 'replaceElements'];

/** The operation each bucket performs, used when a path key in it is refused. */
const BUCKET_OPERATION: Record<ChangeBucket, PayloadOperation> = {
    updateElements: 'update',
    newElements: 'add',
    removeElements: 'delete',
    replaceElements: 'update'
};

/** A `replaceElements` path key, applied at its exact location after the rest of the change. */
interface PathReplacement {
    Key: string;
    Segments: PayloadPathSegment[];
    Value: unknown;
}

/** A path key in update/new/remove, merged into its bucket as nested objects and sparse arrays. */
interface PathExpansion {
    Bucket: ChangeBucket;
    Segments: PayloadPathSegment[];
    Value: unknown;
}

/** One blocked operation, as reported in {@link PayloadManagerResult.blockedOperations}. */
type BlockedOperation = NonNullable<PayloadManagerResult['blockedOperations']>[number];

/** Everything needed to route one path key; the arrays collect the outcome. */
interface PathKeyRoute {
    Bucket: ChangeBucket;
    Key: string;
    Value: unknown;
    Root: Record<string, unknown>;
    Expansions: PathExpansion[];
    Replacements: PathReplacement[];
    Warnings: string[];
    BlockedOperations: BlockedOperation[];
}

/** A change request with its path keys resolved into the nested form the merge understands. */
interface NormalizedChangeRequest {
    Request: AgentPayloadChangeRequest<Record<string, unknown>>;
    Replacements: PathReplacement[];
}


/**
 * Result of applying a payload change request with enhanced tracking
 */
/**
 * Summary of payload change operations for audit trail storage
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PayloadChangeResultSummary {
    /** Operation counts */
    applied: {
        additions: number;
        updates: number;
        deletions: number;
    };
    /** Warning messages */
    warnings: string[];
    /** Whether feedback is required */
    requiresFeedback: boolean;
    /** Timestamp of the operation */
    timestamp: Date | string;
    /** Payload validation tracking */
    payloadValidation?: {
        selfWriteViolations?: {
            deniedOperations: Array<{
                path: string;
                operation: 'add' | 'update' | 'delete';
                from?: unknown;
                to?: unknown;
                reason: string;
                timestamp: string;
            }>;
            timestamp: string;
        };
        upstreamMergeViolations?: {
            subAgentName: string;
            attemptedOperations: Array<{
                path: string;
                operation: 'add' | 'update' | 'delete';
                from?: unknown;
                to?: unknown;
                reason: string;
                timestamp: string;
            }>;
            authorizedPaths: string[];
            timestamp: string;
        };
    };
    /** Analysis summary */
    analysis?: {
        totalWarnings: number;
        warningsByType: Record<string, number>;
        suspiciousChanges: number;
        criticalWarnings: Array<{
            type: string;
            severity: string;
            path: string;
            message: string;
        }>;
    };
    /** Diff summary */
    diffSummary?: {
        added: number;
        removed: number;
        modified: number;
        totalChanges: number;
    };
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PayloadManagerResult<P = any> {
    /** The resulting payload after changes */
    result: P;
    /** Counts of applied operations */
    applied: {
        additions: number;
        updates: number;
        deletions: number;
    };
    /** Basic warnings from the change process */
    warnings: string[];
    /** Detailed analysis of suspicious changes */
    analysis?: PayloadAnalysisResult;
    /** Diff between original and result payload */
    diff?: DeepDiffResult;
    /** Whether feedback is required from the agent */
    requiresFeedback?: boolean;
    /** Timestamp of the operation */
    timestamp: Date;
    /** Blocked operations with detailed tracking */
    blockedOperations?: Array<{
        path: string;
        operation: 'add' | 'update' | 'delete';
        from?: unknown;
        to?: unknown;
        reason: string;
        timestamp: string;
    }>;
}

/**
 * Manages payload access control for agent hierarchies.
 * 
 * This class handles extracting specific paths from payloads when sending
 * data downstream to sub-agents, and merging results back upstream while
 * respecting write permissions.
 * 
 * Path syntax supports:
 * - Exact paths: "customer.name"
 * - Wildcards: "customer.*" (all properties under customer)
 * - Array indices: "items[0].price" or "items[*].price"
 * - Deep wildcards: "**.id" (all id fields at any depth)
 * - Root wildcard: "*" (entire payload)
 */
export class PayloadManager {
    /**
     * Extracts only the allowed paths from a payload for downstream transmission.
     * 
     * @param fullPayload The complete payload object
     * @param downstreamPaths Array of path patterns defining what to extract
     * @returns A new object containing only the allowed paths
     * 
     * @example
     * ```typescript
     * const payload = { customer: { id: 1, name: 'John', secret: 'xxx' }, order: { id: 2 } };
     * const paths = ['customer.id', 'customer.name', 'order.*'];
     * const result = extractDownstreamPayload(payload, paths);
     * // Returns: { customer: { id: 1, name: 'John' }, order: { id: 2 } }
     * ```
     */
    public ExtractDownstreamPayload<P = any>(subAgentName: string, fullPayload: P | null | undefined, downstreamPaths: string[]): Partial<P> | null {
        if (!fullPayload) return null;
        if (!downstreamPaths || downstreamPaths.length === 0) return {};
        
        // Handle wildcard - return everything
        if (downstreamPaths.includes('*')) {
            return _.cloneDeep(fullPayload);
        }

        const result = {};
        
        for (const pathPattern of downstreamPaths) {
            try {
                this.extractPathPattern(fullPayload, pathPattern, result);
            } catch (error) {
                LogError(`Failed to extract path pattern '${pathPattern}': ${error.message}`);
            }
        }
        
        return result;
    }

    /** @deprecated Use {@link ExtractDownstreamPayload}. */
    public extractDownstreamPayload<P = any>(subAgentName: string, fullPayload: P | null | undefined, downstreamPaths: string[]): Partial<P> | null {
        return this.ExtractDownstreamPayload(subAgentName, fullPayload, downstreamPaths);
    }

    /**
     * Merges sub-agent results back into the parent payload, respecting write permissions.
     * 
     * @param parentPayload The original parent payload
     * @param subAgentPayload The payload returned by the sub-agent
     * @param upstreamPaths Array of path patterns the sub-agent is allowed to write
     * @returns A new merged payload object
     * 
     * @example
     * ```typescript
     * const parent = { customer: { id: 1 }, analysis: { sentiment: null } };
     * const subResult = { customer: { id: 2 }, analysis: { sentiment: 'positive', score: 0.9 } };
     * const writePaths = ['analysis.*'];
     * const merged = mergeUpstreamPayload(parent, subResult, writePaths);
     * // Returns: { customer: { id: 1 }, analysis: { sentiment: 'positive', score: 0.9 } }
     * ```
     */
    public MergeUpstreamPayload<P = any>(
        subAgentName: string,
        parentPayload: P | null | undefined, 
        subAgentPayload: Partial<P> | null | undefined, 
        upstreamPaths: string[],
        verbose?: boolean,
        childStartPayload?: Partial<P> | null
    ): PayloadManagerResult<P> {
        const blockedOperations: Array<{
            path: string;
            operation: 'add' | 'update' | 'delete';
            from?: unknown;
            to?: unknown;
            reason: string;
            timestamp: string;
        }> = [];

        if (!parentPayload && !subAgentPayload) {
            return {
                result: null,
                applied: { additions: 0, updates: 0, deletions: 0 },
                warnings: [],
                timestamp: new Date(),
                blockedOperations
            };
        }
        
        if (!subAgentPayload) {
            return {
                result: parentPayload,
                applied: { additions: 0, updates: 0, deletions: 0 },
                warnings: [],
                timestamp: new Date(),
                blockedOperations
            };
        }
        
        if (!upstreamPaths || upstreamPaths.length === 0) {
            if (verbose) {
                LogStatus('Warning: No upstream paths specified - sub-agent changes will be ignored');
            }
            return {
                result: parentPayload,
                applied: { additions: 0, updates: 0, deletions: 0 },
                warnings: ['No upstream paths specified - sub-agent changes ignored'],
                timestamp: new Date(),
                blockedOperations
            };
        }
        
        const counts = { additions: 0, updates: 0, deletions: 0 };
        
        // Handle wildcard - merge everything (DeepMerge already returns a newly cloned object)
        if (upstreamPaths.includes('*')) {
            const merged = this.DeepMerge((parentPayload || {}) as P, subAgentPayload);
            // Count changes
            this.countChanges(parentPayload, merged, counts);
            return {
                result: merged as P,
                applied: counts,
                warnings: [],
                timestamp: new Date(),
                blockedOperations
            };
        }
        
        // Start with a fast deep clone of the parent payload
        const result = this.fastCloneDeep(parentPayload || {});

        // Check each path in the sub-agent payload
        const mergeResult = this.mergeAllowedPaths(result, subAgentPayload, upstreamPaths, subAgentName, verbose, childStartPayload);
        
        return {
            result: result as P,
            applied: mergeResult.counts,
            warnings: mergeResult.warnings,
            timestamp: new Date(),
            blockedOperations: mergeResult.blockedOperations
        };
    }

    /** @deprecated Use {@link MergeUpstreamPayload}. */
    public mergeUpstreamPayload<P = any>(
        subAgentName: string,
        parentPayload: P | null | undefined, 
        subAgentPayload: Partial<P> | null | undefined, 
        upstreamPaths: string[],
        verbose?: boolean,
        childStartPayload?: Partial<P> | null
    ): PayloadManagerResult<P> {
        return this.MergeUpstreamPayload(subAgentName, parentPayload, subAgentPayload, upstreamPaths, verbose, childStartPayload);
    }

    /**
     * Extracts a path pattern from source object into destination.
     * 
     * @private
     */
    private extractPathPattern(source: any, pathPattern: string, destination: any): void {
        // Handle deep wildcards (**)
        if (pathPattern.includes('**')) {
            this.extractDeepWildcard(source, pathPattern, destination);
            return;
        }
        
        // Handle regular paths with potential wildcards
        const pathParts = this.parsePathParts(pathPattern);
        this.extractPath(source, pathParts, destination, []);
    }

    /**
     * Recursively extracts paths based on parsed path parts.
     * 
     * @private
     */
    private extractPath(
        source: any, 
        pathParts: string[], 
        destination: any, 
        currentPath: string[]
    ): void {
        if (!source || pathParts.length === 0) return;
        
        const [currentPart, ...remainingParts] = pathParts;
        
        // Handle wildcards
        if (currentPart === '*') {
            if (_.isObject(source) && !_.isArray(source)) {
                for (const key in source) {
                    if (source.hasOwnProperty(key)) {
                        const newPath = [...currentPath, key];
                        if (remainingParts.length === 0) {
                            // Terminal wildcard - copy the value
                            _.set(destination, newPath, _.cloneDeep(source[key]));
                        } else {
                            // Non-terminal wildcard - continue recursion
                            this.extractPath(source[key], remainingParts, destination, newPath);
                        }
                    }
                }
            }
            return;
        }
        
        // Handle array notation
        if (currentPart.includes('[')) {
            this.extractArrayPath(source, currentPart, remainingParts, destination, currentPath);
            return;
        }
        
        // Handle regular property
        if (source.hasOwnProperty(currentPart)) {
            const newPath = [...currentPath, currentPart];
            if (remainingParts.length === 0) {
                // Terminal property - copy the value
                _.set(destination, newPath, _.cloneDeep(source[currentPart]));
            } else {
                // Non-terminal property - continue recursion
                this.extractPath(source[currentPart], remainingParts, destination, newPath);
            }
        }
    }

    /**
     * Handles array path extraction (e.g., items[0] or items[*]).
     * 
     * @private
     */
    private extractArrayPath(
        source: any,
        arrayPart: string,
        remainingParts: string[],
        destination: any,
        currentPath: string[]
    ): void {
        const match = arrayPart.match(/^([^[]+)\[([^\]]+)\]$/);
        if (!match) return;
        
        const [, propertyName, indexPart] = match;
        const sourceArray = source[propertyName];
        
        if (!Array.isArray(sourceArray)) return;
        
        const newPath = [...currentPath, propertyName];
        
        if (indexPart === '*') {
            // Extract all array elements
            const destArray = [];
            for (let i = 0; i < sourceArray.length; i++) {
                if (remainingParts.length === 0) {
                    destArray.push(_.cloneDeep(sourceArray[i]));
                } else {
                    const itemDest = {};
                    this.extractPath(sourceArray[i], remainingParts, itemDest, []);
                    if (Object.keys(itemDest).length > 0) {
                        destArray.push(itemDest);
                    }
                }
            }
            if (destArray.length > 0) {
                _.set(destination, newPath, destArray);
            }
        } else {
            // Extract specific index
            const index = parseInt(indexPart, 10);
            if (!isNaN(index) && index >= 0 && index < sourceArray.length) {
                if (remainingParts.length === 0) {
                    _.set(destination, [...newPath, index], _.cloneDeep(sourceArray[index]));
                } else {
                    this.extractPath(sourceArray[index], remainingParts, destination, [...newPath, index.toString()]);
                }
            }
        }
    }

    /**
     * Handles deep wildcard extraction (e.g., **.id).
     * 
     * @private
     */
    private extractDeepWildcard(source: any, pathPattern: string, destination: any): void {
        const parts = pathPattern.split('**.');
        if (parts.length !== 2 || parts[0] !== '') return;
        
        const targetProperty = parts[1];
        
        const extractRecursive = (obj: any, path: string[] = []): void => {
            if (!obj || typeof obj !== 'object') return;
            
            if (Array.isArray(obj)) {
                obj.forEach((item, index) => {
                    extractRecursive(item, [...path, index.toString()]);
                });
            } else {
                for (const key in obj) {
                    if (obj.hasOwnProperty(key)) {
                        if (key === targetProperty) {
                            _.set(destination, [...path, key], _.cloneDeep(obj[key]));
                        }
                        extractRecursive(obj[key], [...path, key]);
                    }
                }
            }
        };
        
        extractRecursive(source);
    }

    /**
     * Merges allowed paths from sub-agent payload into result.
     * 
     * @private
     */
    private mergeAllowedPaths<P = any>(
        result: P,
        subAgentPayload: Partial<P>,
        upstreamPaths: string[],
        subAgentName: string,
        verbose?: boolean,
        childStartPayload?: Partial<P> | null
    ): {
        counts: { additions: number; updates: number; deletions: number };
        warnings: string[];
        blockedOperations: Array<{
            path: string;
            operation: 'add' | 'update' | 'delete';
            from?: any;
            to?: any;
            reason: string;
            timestamp: string;
        }>;
    } {
        // Get all paths (with raw segment arrays) from sub-agent payload
        const subAgentEntries = this.getAllPathEntries(subAgentPayload);
        const parsedUpstreamRules = this.getParsedPatternRules(upstreamPaths);
        const counts = { additions: 0, updates: 0, deletions: 0 };
        
        // Track unauthorized changes for consolidated warning
        const unauthorizedChanges: Array<{
            path: string;
            from: unknown;
            to: unknown;
            operation: string;
            reason: string;
        }> = [];
        const deferredReplacements = new Map<string, DeferredContainerReplacement>();
        
        // Check each path against allowed patterns
        for (const entry of subAgentEntries) {
            const { path: actualPath, segments } = entry;
            if (CollectDeferredContainerReplacement(result, subAgentPayload, entry, deferredReplacements)) {
                continue;
            }

            const subAgentValue = this.getAtSegments(subAgentPayload, segments);
            const originalValue = this.getAtSegments(result, segments);
            
            // Determine the operation type
            const operation: PayloadOperation = originalValue === undefined ? 'add' : 'update';
            
            // Check if the operation is allowed for this path
            const isOperationAllowed = this.isOperationAllowedForPath(actualPath, operation, upstreamPaths, parsedUpstreamRules);
            
            if (isOperationAllowed) {
                if (operation === 'add') {
                    counts.additions++;
                } else if (!_.isEqual(originalValue, subAgentValue)) {
                    counts.updates++;
                }
                this.setAtSegments(result, subAgentPayload, segments, this.fastCloneDeep(subAgentValue));
            } else {
                // Only track if the sub-agent is trying to change the value
                if (!_.isEqual(subAgentValue, originalValue)) {
                    // Check if any operation is allowed on this path
                    const isPathAllowed = this.isPathAllowed(actualPath, upstreamPaths, parsedUpstreamRules);
                    
                    unauthorizedChanges.push({
                        path: actualPath,
                        from: originalValue,
                        to: subAgentValue,
                        operation: operation,
                        reason: isPathAllowed ? `operation '${operation}' not allowed` : 'path not allowed'
                    });
                }
            }
        }
        
        // Also check for deletions (paths in result but not in subAgentPayload)
        const resultEntries = this.getAllPathEntries(result);
        const vacatedSegmentsList: string[][] = [];

        for (const entry of resultEntries) {
            const { path: resultPath, segments } = entry;
            // Skip paths never handed to the child downstream so scoping never fabricates delete violations.
            if (childStartPayload != null && this.getAtSegments(childStartPayload, segments) === undefined) {
                continue;
            }
            const resultValue = this.getAtSegments(result, segments);
            const subAgentValue = HasCompatibleContainerPrefix(result, subAgentPayload, segments)
                ? this.getAtSegments(subAgentPayload, segments)
                : undefined;
            
            // If the path exists in result but not in subAgentPayload, it's a deletion attempt
            if (resultValue !== undefined && subAgentValue === undefined) {
                // Check if delete operation is allowed
                const isDeleteAllowed = this.isOperationAllowedForPath(resultPath, 'delete', upstreamPaths, parsedUpstreamRules);
                
                if (isDeleteAllowed) {
                    // Delete the path from result
                    this.unsetAtSegments(result, segments);
                    vacatedSegmentsList.push(segments);
                    counts.deletions++;
                } else {
                    const isPathAllowed = this.isPathAllowed(resultPath, upstreamPaths, parsedUpstreamRules);
                    unauthorizedChanges.push({
                        path: resultPath,
                        from: resultValue,
                        to: undefined,
                        operation: 'delete',
                        reason: isPathAllowed ? `operation 'delete' not allowed` : 'path not allowed'
                    });
                }
            }
        }
        
        // Drop the array elements this merge emptied out, keeping deferred slots & preceding sibling indices unshifted.
        const protectedDeferredSlots = CollectProtectedDeferredSlots(deferredReplacements);
        this.pruneVacatedArrayElements(result, vacatedSegmentsList, protectedDeferredSlots, true);
        this.cleanupEmptyArrayElements(result, protectedDeferredSlots, [], true);
        ApplyDeferredContainerReplacements(deferredReplacements, {
            Result: result,
            SubAgentPayload: subAgentPayload,
            IsOperationAllowed: (path, op) => this.isOperationAllowedForPath(path, op, upstreamPaths, parsedUpstreamRules),
            IsPathAllowed: (path) => this.isPathAllowed(path, upstreamPaths, parsedUpstreamRules),
            SetAtSegments: (target, sourceTemplate, segments, value) => this.setAtSegments(target, sourceTemplate, segments, value),
            CloneDeep: <T>(value: T) => this.fastCloneDeep(value),
            Counts: counts,
            UnauthorizedChanges: unauthorizedChanges,
        });
        // Sweep any genuine empty elements that only stayed to keep downstream deferred replacement indices aligned.
        if (protectedDeferredSlots.Keys.size > 0) {
            this.pruneVacatedArrayElements(result, vacatedSegmentsList, protectedDeferredSlots, false);
            this.cleanupEmptyArrayElements(result, protectedDeferredSlots, [], false);
        }
        
        const warnings: string[] = [];
        const blockedOperations: Array<{
            path: string;
            operation: 'add' | 'update' | 'delete';
            from?: unknown;
            to?: unknown;
            reason: string;
            timestamp: string;
        }> = [];

        // Output consolidated warning if there were unauthorized changes
        if (unauthorizedChanges.length > 0) {
            // Convert to blocked operations format
            const now = new Date().toISOString();
            for (const change of unauthorizedChanges) {
                blockedOperations.push({
                    path: change.path,
                    operation: change.operation as 'add' | 'update' | 'delete',
                    from: change.from,
                    to: change.to,
                    reason: change.reason,
                    timestamp: now
                });
            }

            warnings.push(`Sub-agent "${subAgentName}" attempted ${unauthorizedChanges.length} unauthorized operation(s)`);

            // Only log to console in verbose mode
            if (verbose) {
                const groupedChanges = this.groupUnauthorizedChanges(unauthorizedChanges);
                let warningMessage = `\n⚠️  Sub-agent "${subAgentName}" attempted ${unauthorizedChanges.length} unauthorized operation${unauthorizedChanges.length > 1 ? 's' : ''}:\n`;
                
                for (const [category, changes] of Object.entries(groupedChanges)) {
                    warningMessage += `\n  📁 ${category}:\n`;
                    for (const change of changes) {
                        const fromStr = this.formatValue(change.from);
                        const toStr = this.formatValue(change.to);
                        warningMessage += `     • ${change.path} [${change.operation}]: ${fromStr} → ${toStr} (${change.reason})\n`;
                    }
                }
                
                warningMessage += `\n  ℹ️  Authorized paths: ${upstreamPaths.join(', ')}\n`;
                LogStatus(warningMessage);
            }
        }

        return { counts, warnings, blockedOperations };
    }
    
    /**
     * Count changes between two payloads for tracking operations
     * 
     * @private
     */
    private countChanges(original: unknown, modified: unknown, counts: { additions: number; updates: number; deletions: number }): void {
        const originalEntries = this.getAllPathEntries(original || {});
        const modifiedEntries = this.getAllPathEntries(modified || {});
        const modifiedPathSet = new Set(modifiedEntries.map(e => e.path));
        
        // Check for additions and updates
        for (const entry of modifiedEntries) {
            const originalValue = this.getAtSegments(original, entry.segments);
            const modifiedValue = this.getAtSegments(modified, entry.segments);

            // An emptied array or plain object is accounted for as per-element/per-key deletions below.
            if (IsEmptiedPayloadContainer(originalValue, modifiedValue)) {
                continue;
            }
            
            if (originalValue === undefined) {
                counts.additions++;
            } else if (!_.isEqual(originalValue, modifiedValue)) {
                counts.updates++;
            }
        }
        
        // Check for deletions
        for (const entry of originalEntries) {
            if (!modifiedPathSet.has(entry.path)) {
                counts.deletions++;
            }
        }
    }
    
    /**
     * Groups unauthorized changes by their root path for cleaner display.
     * 
     * @private
     */
    private groupUnauthorizedChanges(changes: Array<{path: string; from: any; to: any; operation?: string; reason?: string}>): Record<string, Array<{path: string; from: any; to: any; operation?: string; reason?: string}>> {
        const grouped: Record<string, Array<{path: string; from: any; to: any; operation?: string; reason?: string}>> = {};
        
        for (const change of changes) {
            // Extract the root category (first part of the path)
            const rootCategory = change.path.split('.')[0] || 'root';
            
            if (!grouped[rootCategory]) {
                grouped[rootCategory] = [];
            }
            
            grouped[rootCategory].push(change);
        }
        
        return grouped;
    }
    
    /**
     * Formats a value for display in warning messages.
     * 
     * @private
     */
    private formatValue(value: any): string {
        if (value === undefined) return 'undefined';
        if (value === null) return 'null';
        if (typeof value === 'string') {
            // Clip long strings to 50 characters
            const trimmed = value.length > 50 ? value.substring(0, 50) + '...' : value;
            return `"${trimmed}"`;
        }
        if (typeof value === 'object') {
            const str = JSON.stringify(value);
            // Clip long JSON to 50 characters
            return str.length > 50 ? str.substring(0, 50) + '...' : str;
        }
        return String(value);
    }

    /**
     * Gets all leaf paths (and empty container paths) from an object, preserving literal
     * segment names so keys containing `.` or `[` are not split during value lookup/assignment.
     *
     * @private
     */
    private getAllPathEntries(
        obj: unknown,
        currentPath: string[] = [],
        currentSegments: string[] = []
    ): Array<{ path: string; segments: string[] }> {
        const entries: Array<{ path: string; segments: string[] }> = [];

        if (!obj || typeof obj !== 'object') {
            return currentPath.length > 0 ? [{ path: currentPath.join('.'), segments: currentSegments }] : [];
        }

        if (Array.isArray(obj)) {
            if (obj.length === 0 && currentPath.length > 0) {
                entries.push({ path: currentPath.join('.'), segments: currentSegments });
            } else {
                obj.forEach((item, index) => {
                    entries.push(
                        ...this.getAllPathEntries(
                            item,
                            [...currentPath, `[${index}]`],
                            [...currentSegments, String(index)]
                        )
                    );
                });
            }
        } else {
            const record = obj as Record<string, unknown>;
            const keys = Object.keys(record).filter(k => !IsUnsafeObjectKey(k));
            if (keys.length === 0 && currentPath.length > 0) {
                entries.push({ path: currentPath.join('.'), segments: currentSegments });
            } else {
                for (const key of keys) {
                    entries.push(
                        ...this.getAllPathEntries(
                            record[key],
                            [...currentPath, key],
                            [...currentSegments, key]
                        )
                    );
                }
            }
        }

        return entries;
    }

    /**
     * Reads a nested property by walking literal path segments without splitting segment keys on `.` or `[`.
     *
     * @private
     */
    private getAtSegments(obj: unknown, segments: string[]): unknown {
        return GetAtPayloadSegments(obj, segments);
    }

    /**
     * Writes a nested property by walking literal path segments without splitting segment keys on `.` or `[`.
     * Uses `sourceTemplate` to decide whether a missing intermediate container should be an array or plain object.
     *
     * @private
     */
    private setAtSegments(target: unknown, sourceTemplate: unknown, segments: string[], value: unknown): void {
        if (!target || typeof target !== 'object' || segments.length === 0) {
            return;
        }
        let curTarget: unknown = target;
        let curSource: unknown = sourceTemplate;

        for (let i = 0; i < segments.length - 1; i++) {
            const seg = segments[i];
            if (IsUnsafeObjectKey(seg)) {
                return;
            }
            const nextSource = this.getAtSegments(curSource, [seg]);
            const shouldBeArray = Array.isArray(nextSource);

            if (Array.isArray(curTarget)) {
                const idx = /^\d+$/.test(seg) ? Number(seg) : -1;
                if (idx < 0) {
                    return;
                }
                const existing = curTarget[idx];
                if (existing === null || existing === undefined || typeof existing !== 'object' || Array.isArray(existing) !== shouldBeArray) {
                    curTarget[idx] = shouldBeArray ? [] : {};
                }
                curTarget = curTarget[idx];
            } else if (curTarget && typeof curTarget === 'object') {
                const rec = curTarget as Record<string, unknown>;
                const existing = Object.prototype.hasOwnProperty.call(rec, seg) ? rec[seg] : undefined;
                if (existing === null || existing === undefined || typeof existing !== 'object' || Array.isArray(existing) !== shouldBeArray) {
                    rec[seg] = shouldBeArray ? [] : {};
                }
                curTarget = rec[seg];
            } else {
                return;
            }
            curSource = nextSource;
        }

        const lastSeg = segments[segments.length - 1];
        if (IsUnsafeObjectKey(lastSeg)) {
            return;
        }
        if (Array.isArray(curTarget)) {
            const idx = /^\d+$/.test(lastSeg) ? Number(lastSeg) : -1;
            if (idx >= 0) {
                curTarget[idx] = value;
            }
        } else if (curTarget && typeof curTarget === 'object') {
            (curTarget as Record<string, unknown>)[lastSeg] = value;
        }
    }

    /**
     * Unsets a property by walking literal path segments without splitting segment keys on `.` or `[`.
     * For array elements, uses `delete arr[idx]` so {@link pruneVacatedArrayElements} can splice holes in descending order.
     *
     * @private
     */
    private unsetAtSegments(target: unknown, segments: string[]): void {
        if (!target || typeof target !== 'object' || segments.length === 0) {
            return;
        }
        const parent = segments.length === 1 ? target : this.getAtSegments(target, segments.slice(0, -1));
        if (!parent || typeof parent !== 'object') {
            return;
        }
        const lastSeg = segments[segments.length - 1];
        if (IsUnsafeObjectKey(lastSeg)) {
            return;
        }
        if (Array.isArray(parent)) {
            const idx = /^\d+$/.test(lastSeg) ? Number(lastSeg) : -1;
            if (idx >= 0 && idx < parent.length) {
                delete parent[idx];
            }
        } else {
            delete (parent as Record<string, unknown>)[lastSeg];
        }
    }

    /**
     * True when a value carries no primitive content anywhere inside it.
     *
     * `_.unset` removes leaf properties but leaves the containers that held them, so deleting
     * every scalar from an array element does not reduce it to `{}` — it reduces it to a shell
     * of empty objects and arrays (`{ config: {}, items: [null] }`). Such a shell is data-free
     * but not key-free, which is why {@link pruneVacatedArrayElements} needs this rather than an
     * `Object.keys().length` test.
     *
     * Only arrays and plain objects are descended into: a `Date`, a class instance, or any other
     * boxed value has no own enumerable keys and would otherwise read as vacant.
     *
     * SCOPE WARNING: recursive vacancy is far too aggressive to apply to a payload at large —
     * `{ MemberName: null, OrderTotal: null }` is a legitimate record, not a shell — so this test
     * is only ever asked about array elements that the current merge itself emptied. Two other
     * emptiness tests live in this class and deliberately differ; see the note on
     * {@link cleanupEmptyArrayElements}.
     *
     * @private
     */
    private isVacantValue(value: unknown): boolean {
        if (value === null || value === undefined) {
            return true;
        }
        if (Array.isArray(value)) {
            return value.every(element => this.isVacantValue(element));
        }
        if (_.isPlainObject(value)) {
            return Object.values(value as Record<string, unknown>).every(v => this.isVacantValue(v));
        }
        // A primitive — including `false`, `0` and `''` — is content.
        return false;
    }

    /**
     * Drops the array elements that THIS merge emptied out, and only those.
     *
     * WHY THIS IS SCOPED RATHER THAN GLOBAL
     *
     * A sub-agent that legitimately shortens an array returns fewer elements than the parent
     * holds. The guardrail expresses that as a deletion per surviving leaf path, and `_.unset`
     * removes each leaf while leaving the containers that held it. The vacated element therefore
     * does not collapse to `{}` — it lingers as a shell of empty objects and arrays that
     * downstream consumers read as a real (but nameless) record. Something has to remove it.
     *
     * What must NOT happen is removing it everywhere. "No primitive content anywhere inside"
     * describes plenty of perfectly good data: a query result row whose columns all came back
     * null, an element whose only fields are an empty `tags: []` and an empty `config: {}`, a
     * record with just a `parentId: null`. Sweeping the whole merged payload with that criterion
     * silently deletes such rows — including rows under paths the sub-agent was never granted,
     * and rows whose deletion the guardrail had just recorded as BLOCKED. That is data loss
     * performed on the parent's own data, by a sub-agent with no write permission for it.
     *
     * So the recursive-vacancy criterion is applied to exactly the positions this merge touched:
     * the paths handed to `unsetAtSegments` on an AUTHORIZED delete. An untouched element is never a
     * candidate no matter how empty it looks, which keeps every pre-existing payload byte-identical
     * through a merge and keeps the guardrail's blocked/allowed decision the only thing that can
     * remove parent data.
     *
     * MECHANICS
     *
     * For each vacated path, every prefix is a candidate position — the vacated leaf's own slot
     * included, since deleting an array index leaves a hole (`['a', 'b', <hole>]`, which
     * serializes as `["a","b",null]`) rather than shortening the array. A prefix qualifies when
     * its last segment is an array index and its parent resolves to an array; the element there is
     * then dropped if {@link isVacantValue}. Unlike the global sweep, nested ARRAYS are eligible
     * here: a vacated `rows[1]` that was itself `['c', 'd']` is now `[<hole>, <hole>]`, and
     * exempting arrays would leave that phantom row in place.
     *
     * Candidates are grouped by their container array and processed deepest container first, then
     * highest index first within a container. Both orderings exist to keep the queued indices
     * meaningful while the arrays underneath them are being spliced. Deepest-first: splicing a
     * shallow array shifts everything below it, so a deeper container path still queued would
     * resolve to the wrong array. Highest-index-first: each splice then only moves elements below
     * the indices still queued, so surviving elements keep their order, no candidate is skipped by
     * running off the shortened end, and no candidate index lands on its former neighbour.
     *
     * @param result The merged payload, mutated in place.
     * @param vacatedSegmentsList Segment arrays passed to `unsetAtSegments` during this merge's authorized deletions.
     *
     * @private
     */
    private pruneVacatedArrayElements(
        result: unknown,
        vacatedSegmentsList: string[][],
        protectedDeferredSlots?: ProtectedDeferredSlots,
        preserveFollowing: boolean = false
    ): void {
        if (!result || typeof result !== 'object' || vacatedSegmentsList.length === 0) {
            return;
        }

        // Container array -> the indices under it that this merge may have emptied. Keyed by the
        // JSON encoding of the container's segments: a plain '.'-join would let a property
        // literally named '0.1' collide with the nested path ['0', '1'].
        const candidates = new Map<string, { containerSegments: string[]; indices: Set<number> }>();

        for (const segments of vacatedSegmentsList) {
            for (let depth = segments.length; depth >= 1; depth--) {
                const segment = segments[depth - 1];
                if (!/^\d+$/.test(segment)) {
                    continue; // an object key, so this prefix is not an array element
                }
                if (ShouldPreserveArraySlot(segments.slice(0, depth), protectedDeferredSlots, preserveFollowing)) {
                    continue; // keep slot/prefix stable until ApplyDeferredContainerReplacements overwrites it
                }

                const containerSegments = segments.slice(0, depth - 1);
                const container = containerSegments.length === 0
                    ? result
                    : this.getAtSegments(result, containerSegments);
                if (!Array.isArray(container)) {
                    continue; // a numeric key on a plain object is not an array position
                }

                const containerKey = JSON.stringify(containerSegments);
                let candidate = candidates.get(containerKey);
                if (!candidate) {
                    candidate = { containerSegments, indices: new Set<number>() };
                    candidates.set(containerKey, candidate);
                }
                candidate.indices.add(Number(segment));
            }
        }

        // Deepest container first — see MECHANICS above.
        const ordered = [...candidates.values()].sort(
            (a, b) => b.containerSegments.length - a.containerSegments.length
        );

        for (const { containerSegments, indices } of ordered) {
            const container = containerSegments.length === 0
                ? result
                : this.getAtSegments(result, containerSegments);
            if (!Array.isArray(container)) {
                continue; // an ancestor element was already removed, taking this array with it
            }

            // Highest index first, and vacancy judged here against the tree as it actually
            // stands after any deeper pruning rather than cached from collection time.
            for (const index of [...indices].sort((a, b) => b - a)) {
                if (index < container.length && this.isVacantValue(container[index])) {
                    container.splice(index, 1);
                }
            }
        }
    }

    /**
     * Recursively cleans up empty objects from arrays after merge operations.
     * This is necessary because property-level deletions can leave empty object shells in arrays.
     *
     * The criterion here is deliberately narrow — an object element with literally zero own keys —
     * and it stays narrow because this sweep runs over the ENTIRE merged payload, including paths
     * no sub-agent was granted. Anything broader (see {@link isVacantValue}) would delete
     * pre-existing parent records whose fields simply happen to all be null or empty. Elements
     * emptied by the current merge are handled by {@link pruneVacatedArrayElements}, which can
     * afford the recursive criterion because it only looks at positions this merge touched.
     *
     * NOTE ON THE THREE EMPTINESS TESTS IN THIS CLASS: this key-count check,
     * {@link isVacantValue} (recursive, scoped to vacated positions) and
     * {@link isSignificantValue} (shallow, used by the change-request array paths) have drifted
     * apart and are NOT interchangeable. Each is load-bearing for its own call site; unifying them
     * would change merge behavior, so leave them separate and pick the one that matches your path.
     *
     * @private
     */
    private cleanupEmptyArrayElements(
        obj: any,
        protectedDeferredSlots?: ProtectedDeferredSlots,
        currentSegments: string[] = [],
        preserveFollowing: boolean = false
    ): void {
        if (!obj || typeof obj !== 'object') {
            return;
        }

        if (Array.isArray(obj)) {
            // Filter out empty objects from the array
            // We need to modify the array in place to maintain references
            let writeIndex = 0;
            for (let readIndex = 0; readIndex < obj.length; readIndex++) {
                const element = obj[readIndex];
                const elementSegments = [...currentSegments, String(readIndex)];
                const isProtectedSlot = ShouldPreserveArraySlot(elementSegments, protectedDeferredSlots, preserveFollowing);

                // Keep the element if it's reserved for a deferred replacement or is not an empty object
                const isEmptyObject =
                    element !== null &&
                    typeof element === 'object' &&
                    !Array.isArray(element) &&
                    Object.keys(element).length === 0;

                if (isProtectedSlot || !isEmptyObject) {
                    // First recurse into the element to clean up any nested arrays
                    this.cleanupEmptyArrayElements(element, protectedDeferredSlots, elementSegments, preserveFollowing);

                    // Then keep the element in the array
                    if (writeIndex !== readIndex) {
                        obj[writeIndex] = element;
                    }
                    writeIndex++;
                }
            }

            // Truncate the array to remove the empty slots at the end
            obj.length = writeIndex;
        } else {
            // For objects, recursively clean up any nested arrays
            for (const key of Object.keys(obj)) {
                this.cleanupEmptyArrayElements(obj[key], protectedDeferredSlots, [...currentSegments, key], preserveFollowing);
            }
        }
    }

    private getPathPatternRegex(pathPattern: string): RegExp {
        let compiled = this._pathPatternRegexCache.get(pathPattern);
        if (compiled) {
            return compiled;
        }
        // Paths are checked in dot form (`items.0.price`), so `items[*]` / `items[0]` become `items.*` / `items.0`.
        const pattern = pathPattern.replace(/\[(\*|\d+)\]/g, '.$1');
        const toSegmentRegex = (part: string): string => part
            .replace(/\\/g, '\\\\')
            .replace(/\./g, '\\.')
            .replace(/\*/g, '[^.]+');
        if (pattern.includes('**')) {
            // `**` spans any number of segments; it is split out first so the single-`*` rule can't rewrite it
            compiled = new RegExp(`^${pattern.split('**').map(toSegmentRegex).join('.*')}$`);
        } else if (pattern.endsWith('.*')) {
            const basePath = pattern.slice(0, -2);
            const escapedBase = basePath.replace(/\\/g, '\\\\').replace(/\./g, '\\.');
            compiled = new RegExp(`^${escapedBase}(\\..*)?$`);
        } else {
            compiled = new RegExp(`^${toSegmentRegex(pattern)}$`);
        }
        this._pathPatternRegexCache.set(pathPattern, compiled);
        return compiled;
    }

    /**
     * Static cache for parsed path specifications (`ParsePathWithOperations`).
     * Avoids re-parsing pattern strings on every payload path during upstream merges
     * and change-request validation.
     *
     * @private
     */
    private static readonly _parsedPathSpecCache = new Map<string, ParsedPathWithOperations>();

    /**
     * Returns the parsed `ParsedPathWithOperations` list for `allowedPatterns`, using the static
     * per-spec cache (or returning `preParsedPatterns` directly when already computed by the caller).
     *
     * @private
     */
    private getParsedPatternRules(
        allowedPatterns: string[],
        preParsedPatterns?: ParsedPathWithOperations[]
    ): ParsedPathWithOperations[] {
        if (preParsedPatterns) {
            return preParsedPatterns;
        }
        return allowedPatterns.map((spec) => {
            let cached = PayloadManager._parsedPathSpecCache.get(spec);
            if (!cached) {
                cached = ParsePathWithOperations(spec);
                PayloadManager._parsedPathSpecCache.set(spec, cached);
            }
            return cached;
        });
    }

    /**
     * Checks if a path matches any of the allowed patterns.
     * 
     * @private
     */
    private isPathAllowed(
        actualPath: string,
        allowedPatterns: string[],
        preParsedPatterns?: ParsedPathWithOperations[]
    ): boolean {
        const normalizedPath = actualPath.replace(/\[(\d+)\]/g, '.$1');
        const parsedPatterns = this.getParsedPatternRules(allowedPatterns, preParsedPatterns);
        
        for (const parsedPattern of parsedPatterns) {
            const pathPattern = parsedPattern.path;
            if (pathPattern === '*') return true;
            if (this.getPathPatternRegex(pathPattern).test(normalizedPath)) {
                return true;
            }
        }
        
        return false;
    }

    /**
     * Checks if a specific operation is allowed for a path.
     * 
     * @param actualPath The actual path to check
     * @param operation The operation to check
     * @param allowedPatterns Array of allowed patterns with optional operations
     * @param preParsedPatterns Optional pre-parsed pattern rules to avoid re-parsing in hot loops
     * @returns True if the operation is allowed on this path
     */
    private isOperationAllowedForPath(
        actualPath: string, 
        operation: PayloadOperation, 
        allowedPatterns: string[],
        preParsedPatterns?: ParsedPathWithOperations[]
    ): boolean {
        const normalizedPath = actualPath.replace(/\[(\d+)\]/g, '.$1');
        const parsedPatterns = this.getParsedPatternRules(allowedPatterns, preParsedPatterns);
        
        for (const parsedPattern of parsedPatterns) {
            const pathPattern = parsedPattern.path;
            const pathMatches = pathPattern === '*' || this.getPathPatternRegex(pathPattern).test(normalizedPath);
            
            // If path matches, check if operation is allowed
            if (pathMatches && isOperationAllowed(parsedPattern, operation)) {
                return true;
            }
        }
        
        return false;
    }

    /**
     * Parses a path string into parts, handling array notation.
     * 
     * @private
     */
    private parsePathParts(path: string): string[] {
        // Split by dots but preserve array notation
        const parts: string[] = [];
        let current = '';
        let inBracket = false;
        
        for (const char of path) {
            if (char === '[') {
                inBracket = true;
                current += char;
            } else if (char === ']') {
                inBracket = false;
                current += char;
            } else if (char === '.' && !inBracket) {
                if (current) {
                    parts.push(current);
                    current = '';
                }
            } else {
                current += char;
            }
        }
        
        if (current) {
            parts.push(current);
        }
        
        return parts;
    }

    /**
     * Deep merges two objects, with source overriding destination.
     *
     * This method preserves existing nested properties in the destination while
     * adding or updating properties from the source. It handles nested objects
     * recursively, ensuring that partial updates don't wipe out existing data.
     *
     * @example
     * ```typescript
     * const dest = { decision: { Y: 4, Z: 2 } };
     * const src = { decision: { x: "string" } };
     * const result = deepMerge(dest, src);
     * // Returns: { decision: { x: "string", Y: 4, Z: 2 } }
     * ```
     *
     * @param destination The target object to merge into
     * @param source The source object to merge from
     * @returns A new merged object with all properties from both objects
     *
     * @public
     */
    public DeepMerge<T = any>(destination: T | null | undefined, source: Partial<T> | null | undefined): T {
        if (!source) return destination as T;
        if (!destination) return this.fastCloneDeep(source) as T;

        const destObj = destination as Record<string, unknown>;
        const srcObj = source as Record<string, unknown>;
        const result: Record<string, unknown> = {};

        for (const key of Object.keys(destObj)) {
            if (IsUnsafeObjectKey(key)) continue;
            if (!Object.prototype.hasOwnProperty.call(srcObj, key)) {
                result[key] = this.fastCloneDeep(destObj[key]);
            } else {
                result[key] = undefined;
            }
        }

        for (const key of Object.keys(srcObj)) {
            if (IsUnsafeObjectKey(key)) continue;
            const srcVal = srcObj[key];
            const destVal = destObj[key];
            // Only plain objects merge key by key. A Date or class instance has no own keys to merge,
            // so recursing would collapse it to `{}`; like an array or primitive, it replaces the
            // destination value.
            if (IsPlainPayloadObject(srcVal) && IsPlainPayloadObject(destVal)) {
                result[key] = this.DeepMerge(destVal, srcVal);
            } else {
                result[key] = this.fastCloneDeep(srcVal);
            }
        }

        return result as T;
    }

    /** @deprecated Use {@link DeepMerge}. */
    public deepMerge<T = any>(destination: T | null | undefined, source: Partial<T> | null | undefined): T {
        return this.DeepMerge(destination, source);
    }

    private _defaultAnalyzer = new PayloadChangeAnalyzer();
    private _defaultDiffer = new DeepDiffer();
    private _pathPatternRegexCache = new Map<string, RegExp>();

    private fastCloneDeep<T>(value: T): T {
        if (value === null || typeof value !== 'object') {
            return value;
        }
        if (Array.isArray(value)) {
            const len = value.length;
            const copy = new Array(len);
            for (let i = 0; i < len; i++) {
                const item = value[i];
                copy[i] = (item !== null && typeof item === 'object') ? this.fastCloneDeep(item) : item;
            }
            return copy as unknown as T;
        }
        if (IsPlainPayloadObject(value)) {
            const copy: Record<string, unknown> = {};
            const keys = Object.keys(value);
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                // Assigning `__proto__` on the copy would replace its prototype instead of copying data.
                if (IsUnsafeObjectKey(k)) continue;
                const val = (value as Record<string, unknown>)[k];
                copy[k] = (val !== null && typeof val === 'object') ? this.fastCloneDeep(val) : val;
            }
            return copy as unknown as T;
        }
        return _.cloneDeep(value);
    }

    /**
     * Returns true if any property key inside a changeRequest bucket contains '.' or '['
     * (e.g. from TransformChangeRequestPaths).
     */
    private hasDottedKeys(obj: unknown): boolean {
        if (!obj || typeof obj !== 'object') return false;
        if (Array.isArray(obj)) {
            for (let i = 0; i < obj.length; i++) {
                if (this.hasDottedKeys(obj[i])) return true;
            }
            return false;
        }
        const keys = Object.keys(obj);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (k.includes('.') || k.includes('[')) return true;
            if (this.hasDottedKeys((obj as Record<string, unknown>)[k])) return true;
        }
        return false;
    }

    /**
     * Resolves path keys at the top of each bucket (`"meta.title"`, `"dependencies[2].code"`), so a
     * change can name one nested field without restating the objects and arrays around it.
     *
     * - A key the payload already holds as a literal property name is left as it is.
     * - Path keys in updateElements, newElements and removeElements become the nested form the merge
     *   already handles. A newElements path that already holds a value is treated as an update.
     * - Path keys in replaceElements are set at their exact location after the rest of the change,
     *   because the nested form would replace the whole top-level property.
     * - A path that can't be written (index out of range, a step through a string) is refused as a
     *   blocked operation with a warning. It is never written as a literal key.
     */
    private normalizePathKeys(
        changeRequest: AgentPayloadChangeRequest<Record<string, unknown>>,
        originalPayload: unknown,
        warnings: string[],
        blockedOperations: BlockedOperation[]
    ): NormalizedChangeRequest {
        const root: Record<string, unknown> = IsPlainPayloadObject(originalPayload) ? originalPayload : {};
        const replacements: PathReplacement[] = [];
        if (!CHANGE_BUCKETS.some(bucket => this.bucketHasPathKeys(changeRequest[bucket], root))) {
            return { Request: changeRequest, Replacements: replacements };
        }
        const request: AgentPayloadChangeRequest<Record<string, unknown>> = { ...changeRequest };
        const expansions: PathExpansion[] = [];
        for (const bucket of CHANGE_BUCKETS) {
            const source = changeRequest[bucket];
            if (!IsPlainPayloadObject(source) || !this.bucketHasPathKeys(source, root)) continue;
            const kept: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(source)) {
                if (IsPathKey(key) && !(key in root)) {
                    this.routePathKey({ Bucket: bucket, Key: key, Value: value, Root: root, Expansions: expansions, Replacements: replacements, Warnings: warnings, BlockedOperations: blockedOperations });
                } else {
                    kept[key] = value;
                }
            }
            request[bucket] = kept;
        }
        for (const expansion of expansions) {
            this.mergePathExpansion(request, expansion);
        }
        return { Request: request, Replacements: replacements };
    }

    /** True when a bucket has a top-level path key that is not a literal property of the payload. */
    private bucketHasPathKeys(bucket: unknown, root: Record<string, unknown>): boolean {
        if (!IsPlainPayloadObject(bucket)) return false;
        return Object.keys(bucket).some(key => IsPathKey(key) && !(key in root));
    }

    /** Checks one path key against the payload and sends it to the bucket that will apply it. */
    private routePathKey(route: PathKeyRoute): void {
        const segments = ParsePathKey(route.Key);
        // A path segment named like a prototype key would walk into Object.prototype when the
        // change is applied, the same hole StripUnsafeObjectKeys closes for whole keys.
        const unsafe = segments?.find(segment => typeof segment === 'string' && IsUnsafeObjectKey(segment));
        if (unsafe !== undefined) {
            this.refusePathKey(route, `Cannot apply '${route.Key}' in ${route.Bucket}: '${unsafe}' is not a data key`);
            return;
        }
        const resolved = segments ? ResolvePayloadPath(route.Root, segments) : null;
        if (!resolved || resolved.Error) {
            const reason = resolved?.Error ?? 'the path is malformed';
            this.refusePathKey(route, `Cannot apply '${route.Key}' in ${route.Bucket}: ${reason}`);
            return;
        }
        switch (route.Bucket) {
            case 'replaceElements':
                route.Replacements.push({ Key: route.Key, Segments: resolved.Segments, Value: route.Value });
                return;
            case 'removeElements':
                if (!resolved.Exists) {
                    route.Warnings.push(`Nothing to remove at '${route.Key}': the payload has no value there`);
                    return;
                }
                break;
            case 'newElements':
                if (resolved.Exists) {
                    route.Warnings.push(`Auto-corrected: '${route.Key}' was in newElements but already exists (treated as update)`);
                    route.Expansions.push({ Bucket: 'updateElements', Segments: resolved.Segments, Value: route.Value });
                    return;
                }
                break;
        }
        route.Expansions.push({ Bucket: route.Bucket, Segments: resolved.Segments, Value: route.Value });
    }

    /** Records a path key that can't be applied, so the caller sees a refusal, not a silent no-op. */
    private refusePathKey(route: PathKeyRoute, message: string): void {
        route.Warnings.push(message);
        route.BlockedOperations.push({
            path: route.Key,
            operation: BUCKET_OPERATION[route.Bucket],
            to: route.Value,
            reason: message,
            timestamp: new Date().toISOString()
        });
    }

    /**
     * Merges one resolved path into its bucket as nested objects and sparse arrays. A top-level
     * property the bucket already had is copied before the merge, so the caller's request is not
     * changed.
     */
    private mergePathExpansion(request: AgentPayloadChangeRequest<Record<string, unknown>>, expansion: PathExpansion): void {
        const existing = request[expansion.Bucket];
        const bucket: Record<string, unknown> = IsPlainPayloadObject(existing) ? existing : {};
        const rootKey = String(expansion.Segments[0]);
        if (rootKey in bucket) {
            bucket[rootKey] = this.fastCloneDeep(bucket[rootKey]);
        }
        _.merge(bucket, BuildNestedValue(expansion.Segments, expansion.Value));
        request[expansion.Bucket] = bucket;
    }

    /**
     * Sets each replaceElements path key at its exact location in `result`, after the rest of the
     * change is applied. Missing parent objects are created. Each write is checked against
     * `allowedPaths` as an add (nothing there yet) or an update.
     */
    private applyPathReplacements(
        result: unknown,
        replacements: PathReplacement[],
        counts: { additions: number; updates: number; deletions: number },
        warnings: string[],
        allowedPaths: string[] | undefined,
        blockedOperations: BlockedOperation[]
    ): void {
        for (const replacement of replacements) {
            const resolved = ResolvePayloadPath(result, replacement.Segments);
            if (resolved.Error) {
                const message = `Cannot apply '${replacement.Key}' in replaceElements: ${resolved.Error}`;
                warnings.push(message);
                blockedOperations.push({ path: replacement.Key, operation: 'update', to: replacement.Value, reason: message, timestamp: new Date().toISOString() });
                continue;
            }
            const operation: PayloadOperation = resolved.Exists ? 'update' : 'add';
            const permissionPath = replacement.Segments.join('.');
            if (allowedPaths && !this.isOperationAllowedForPath(permissionPath, operation, allowedPaths)) {
                const message = `Operation denied: Cannot replace '${FormatPayloadPath(replacement.Segments)}' - operation '${operation}' not allowed`;
                warnings.push(message);
                blockedOperations.push({ path: permissionPath, operation, to: replacement.Value, reason: `operation '${operation}' not allowed`, timestamp: new Date().toISOString() });
                continue;
            }
            this.setAtPath(result, replacement.Segments, replacement.Value);
            if (resolved.Exists) counts.deletions++;
            counts.additions++;
        }
    }

    /** Writes `value` at `segments`, creating missing parent objects. The path must already resolve. */
    private setAtPath(root: unknown, segments: PayloadPathSegment[], value: unknown): void {
        let node = root as Record<string | number, unknown>;
        for (let i = 0; i < segments.length - 1; i++) {
            const segment = segments[i];
            if (node[segment] === undefined) {
                node[segment] = {};
            }
            node = node[segment] as Record<string | number, unknown>;
        }
        node[segments[segments.length - 1]] = value;
    }

    /**
     * Applies an AgentPayloadChangeRequest to a payload
     *
     * @param originalPayload The original payload to apply changes to
     * @param changeRequest The change request from the AI agent
     * @param options Configuration options for the operation
     * @returns Result object with the modified payload, operation counts, and any warnings
     */
    public ApplyAgentChangeRequest<P = any>(
        originalPayload: P,
        changeRequest: AgentPayloadChangeRequest<any>,
        options?: {
            validateChanges?: boolean;
            logChanges?: boolean;
            agentName?: string;
            analyzeChanges?: boolean;
            generateDiff?: boolean;
            allowedPaths?: string[];
            verbose?: boolean;
            ignoreStrayKeys?: boolean;
        }
    ): PayloadManagerResult<P> {
        const warnings: string[] = [];
        const blockedOperations: Array<{
            path: string;
            operation: 'add' | 'update' | 'delete';
            from?: any;
            to?: any;
            reason: string;
            timestamp: string;
        }> = [];

        // The change request is model-written JSON. A `__proto__` key in it would lead the key walk
        // below into Object.prototype and write there, so those keys are dropped before anything runs.
        for (const removedPath of StripUnsafeObjectKeys(changeRequest)) {
            warnings.push(`Ignored unsafe key '${removedPath}' in payloadChangeRequest`);
        }

        // Auto-correct stray keys in the changeRequest unless ignoreStrayKeys is true.
        // LLMs sometimes place payload properties (e.g. changeRequest, dataRequirements) as
        // siblings of updateElements/newElements instead of inside them. This detects those
        // stray keys and moves them into the appropriate bucket so the changes aren't silently lost.
        if (!options?.ignoreStrayKeys) {
            this.autoCorrectStrayKeys(changeRequest, originalPayload, warnings, options?.agentName, options?.allowedPaths);
        }

        // Resolve path keys ("meta.title", "dependencies[2].code") into nested form. The caller's
        // request is left as it was; `request` is a copy whenever anything had to change.
        const { Request: request, Replacements: replacements } =
            this.normalizePathKeys(changeRequest, originalPayload, warnings, blockedOperations);

        const result = this.fastCloneDeep(originalPayload) || {} as P;
        const counts = { additions: 0, updates: 0, deletions: 0 };
        const requestHasDottedKeys =
            this.hasDottedKeys(request.newElements) ||
            this.hasDottedKeys(request.updateElements) ||
            this.hasDottedKeys(request.removeElements) ||
            this.hasDottedKeys(request.replaceElements);

        // Process all changes recursively
        this.processChangeRequest(
            result,
            originalPayload,
            request,
            [],
            counts,
            warnings,
            options?.allowedPaths,
            blockedOperations,
            requestHasDottedKeys
        );
        this.applyPathReplacements(result, replacements, counts, warnings, options?.allowedPaths, blockedOperations);

        // Log if requested and in verbose mode
        if (options?.logChanges && options?.verbose) {
            this.logChangesSummary(counts, changeRequest.reasoning, options.agentName);
        }
        
        // Analyze changes if requested
        let analysis: PayloadAnalysisResult | undefined;
        if (options?.analyzeChanges !== false) { // Default to true
            analysis = this._defaultAnalyzer.AnalyzeChangeRequest<unknown>(originalPayload, request, result);
            
            // Add analysis warnings to the main warnings array
            if (analysis.warnings.length > 0) {
                warnings.push(...analysis.warnings.map(w => `[${w.severity}] ${w.message}`));
            }
        }
        
        // Generate diff if requested
        let diff: DeepDiffResult | undefined;
        if (options?.generateDiff !== false) { // Default to true
            diff = this._defaultDiffer.Diff(originalPayload, result);
        }
        
        return {
            result,
            applied: counts,
            warnings,
            analysis,
            diff,
            requiresFeedback: analysis?.requiresFeedback || false,
            timestamp: new Date(),
            blockedOperations
        };
    }

    /** @deprecated Use {@link ApplyAgentChangeRequest}. */
    public applyAgentChangeRequest<P = any>(
        originalPayload: P,
        changeRequest: AgentPayloadChangeRequest<any>,
        options?: {
            validateChanges?: boolean;
            logChanges?: boolean;
            agentName?: string;
            analyzeChanges?: boolean;
            generateDiff?: boolean;
            allowedPaths?: string[];
            verbose?: boolean;
            ignoreStrayKeys?: boolean;
        }
    ): PayloadManagerResult<P> {
        return this.ApplyAgentChangeRequest(originalPayload, changeRequest, options);
    }

    /**
     * Process a change request recursively through the payload structure
     */
    private processChangeRequest(
        target: any,
        original: any,
        changeRequest: AgentPayloadChangeRequest<any>,
        path: string[],
        counts: { additions: number; updates: number; deletions: number; },
        warnings: string[],
        allowedPaths?: string[],
        blockedOperations?: Array<{
            path: string;
            operation: 'add' | 'update' | 'delete';
            from?: any;
            to?: any;
            reason: string;
            timestamp: string;
        }>,
        requestHasDottedKeys: boolean = false,
        basePath: string[] = []
    ): void {
        if (Array.isArray(target)) {
            this.processArrayChanges(target, original, changeRequest, path, counts, warnings, allowedPaths, blockedOperations, requestHasDottedKeys, basePath);
        } else if (typeof target === 'object' && target !== null) {
            this.processObjectChanges(target, original, changeRequest, path, counts, warnings, allowedPaths, blockedOperations, requestHasDottedKeys, basePath);
        }
    }

    /**
     * Detects and auto-corrects stray keys in a payloadChangeRequest.
     * LLMs sometimes place payload properties as siblings of updateElements/newElements
     * instead of nesting them inside, or wrap payload properties inside an alias object
     * such as `setFields` / `setElements`. This method moves those stray keys into the
     * appropriate bucket (updateElements if the key exists on the payload, newElements if not).
     *
     * Only keys starting with a letter (a-z, A-Z) are considered — keys starting with
     * underscore, dollar sign, or other non-letter characters are left alone as they may
     * be internal markers.
     */
    protected autoCorrectStrayKeys<P = any>(
        changeRequest: AgentPayloadChangeRequest<any>,
        originalPayload: P,
        warnings: string[],
        agentName?: string,
        allowedPaths?: string[]
    ): void {
        const recognizedKeys = new Set(['newElements', 'updateElements', 'replaceElements', 'removeElements', 'reasoning']);
        const wrapperAliasKeys = new Set([
            'setFields', 'setElements', 'createElements', 'addElements',
            'modifyElements', 'patchElements', 'updates', 'fields', 'set', 'add'
        ]);
        const strayKeys: string[] = [];

        for (const key of Object.keys(changeRequest)) {
            if (recognizedKeys.has(key)) continue;

            // Only auto-correct keys that start with a letter — skip internal markers like _foo, $bar
            if (!/^[a-zA-Z]/.test(key)) continue;

            strayKeys.push(key);
        }

        if (strayKeys.length === 0) return;

        const prefix = agentName ? `[PayloadManager:${agentName}]` : '[PayloadManager]';

        const placeKeyInBucket = (targetKey: string, targetValue: unknown, unwrappedFrom?: string): void => {
            const existsOnPayload = originalPayload && typeof originalPayload === 'object' && targetKey in (originalPayload as Record<string, unknown>);
            const targetBucket = existsOnPayload ? 'updateElements' : 'newElements';

            // Ensure the target bucket exists
            if (!changeRequest[targetBucket]) {
                (changeRequest as Record<string, unknown>)[targetBucket] = {};
            }

            // Deep-merge the stray value into the target bucket (don't overwrite existing explicit entries)
            const bucket = (changeRequest as Record<string, Record<string, unknown>>)[targetBucket];
            if (targetKey in bucket) {
                // Existing explicit entry takes precedence — merge stray value underneath
                if (typeof bucket[targetKey] === 'object' && bucket[targetKey] !== null &&
                    typeof targetValue === 'object' && targetValue !== null &&
                    !Array.isArray(bucket[targetKey]) && !Array.isArray(targetValue)) {
                    // Deep merge: stray values fill in gaps, explicit values win
                    bucket[targetKey] = _.defaultsDeep(bucket[targetKey], targetValue);
                }
                // For primitives or mismatched types, explicit entry wins — skip
            } else {
                bucket[targetKey] = targetValue;
            }

            const warningMsg = unwrappedFrom
                ? `${prefix} Auto-corrected stray key "${targetKey}" (unwrapped from "${unwrappedFrom}") in payloadChangeRequest — moved to ${targetBucket}`
                : `${prefix} Auto-corrected stray key "${targetKey}" in payloadChangeRequest — moved to ${targetBucket}`;
            warnings.push(warningMsg);
            console.warn(`⚠️  ${warningMsg}`);
        };

        for (const key of strayKeys) {
            const value = (changeRequest as Record<string, unknown>)[key];
            const existsOnPayload = originalPayload && typeof originalPayload === 'object' && key in (originalPayload as Record<string, unknown>);
            const isPlainObject = typeof value === 'object' && value !== null && !Array.isArray(value);

            if (isPlainObject && !existsOnPayload) {
                const innerEntries = Object.entries(value as Record<string, unknown>);
                const isExplicitlyInAllowedPaths = Boolean(
                    allowedPaths &&
                    allowedPaths.some(p => p === key || p.startsWith(`${key}.`) || p.startsWith(`${key}:`))
                );
                const isAllowedDirectly = !allowedPaths || this.isOperationAllowedForPath(key, 'add', allowedPaths);
                const isKnownWrapperAlias = wrapperAliasKeys.has(key) && !isExplicitlyInAllowedPaths;
                const isDisallowedWrapperOfAllowedKeys = Boolean(
                    allowedPaths &&
                    !isAllowedDirectly &&
                    innerEntries.length > 0 &&
                    innerEntries.every(([ik]) =>
                        this.isOperationAllowedForPath(ik, 'add', allowedPaths) ||
                        this.isOperationAllowedForPath(ik, 'update', allowedPaths)
                    )
                );

                if (isKnownWrapperAlias || isDisallowedWrapperOfAllowedKeys) {
                    for (const [innerKey, innerValue] of innerEntries) {
                        placeKeyInBucket(innerKey, innerValue, key);
                    }
                    delete (changeRequest as Record<string, unknown>)[key];
                    continue;
                }
            }

            placeKeyInBucket(key, value);
            delete (changeRequest as Record<string, unknown>)[key];
        }
    }

    /**
     * Process changes for array elements with support for deep merging object elements.
     * 
     * For arrays containing objects, updates are merged deeply rather than replacing
     * the entire element. This preserves existing properties while updating only the
     * specified fields.
     * 
     * Example:
     * Original: [{id: 1, name: "Test", value: 100}]
     * Update: [{value: 200}]
     * Result: [{id: 1, name: "Test", value: 200}]
     * 
     * Arrays of primitives still use replacement behavior for backwards compatibility.
     */
    private processArrayChanges(
        target: any[],
        original: any[],
        changeRequest: AgentPayloadChangeRequest<any>,
        path: string[],
        counts: { additions: number; updates: number; deletions: number; },
        warnings: string[],
        allowedPaths?: string[],
        blockedOperations?: Array<{
            path: string;
            operation: 'add' | 'update' | 'delete';
            from?: unknown;
            to?: unknown;
            reason: string;
            timestamp: string;
        }>,
        requestHasDottedKeys: boolean = false,
        basePath: string[] = []
    ): void {
        // Get change arrays for this path using segment-aware lookup so keys containing '.' or '[' work
        const removeArray = (path.length > 0
            ? this.getChangeBucketValue(changeRequest.removeElements, path, requestHasDottedKeys)
            : changeRequest.removeElements) as unknown[] | undefined;
        const updateArray = (path.length > 0
            ? this.getChangeBucketValue(changeRequest.updateElements, path, requestHasDottedKeys)
            : changeRequest.updateElements) as unknown[] | undefined;
        const newArray = (path.length > 0
            ? this.getChangeBucketValue(changeRequest.newElements, path, requestHasDottedKeys)
            : changeRequest.newElements) as unknown[] | undefined;
        const replaceArray = (path.length > 0
            ? this.getChangeBucketValue(changeRequest.replaceElements, path, requestHasDottedKeys)
            : changeRequest.replaceElements) as unknown[] | undefined;
        
        // Build a new array with all changes applied
        const newTargetArray: unknown[] = [];
        const arrayPath = [...basePath, ...path].join('.');
        const blocked = { warnings, blockedOperations };
        
        // Process existing elements
        for (let i = 0; i < target.length; i++) {
            // __DELETE__ may come from removeElements or, forgivingly, from updateElements
            const deleteRequested = (removeArray && removeArray[i] === '__DELETE__') ||
                                    (updateArray && updateArray[i] === '__DELETE__');
            if (deleteRequested) {
                if (this.isArrayElementOperationAllowed(arrayPath, i, 'delete', allowedPaths)) {
                    counts.deletions++;
                    continue; // Skip deleted items
                }
                this.recordBlockedOperation(blocked, `${arrayPath}.${i}`, 'delete', target[i], undefined);
                newTargetArray.push(target[i]); // A refused delete keeps the element unchanged
                continue;
            }
            
            // Use updated value if provided, otherwise keep original
            let elementToAdd = target[i];
            
            if (updateArray && this.isSignificantValue(updateArray[i])) {
                // Check if both the update and current element are objects for deep merge
                if (typeof updateArray[i] === 'object' && typeof elementToAdd === 'object' && 
                    !Array.isArray(updateArray[i]) && !Array.isArray(elementToAdd) &&
                    updateArray[i] !== null && elementToAdd !== null) {
                    // Create a synthetic change request with just this update
                    // The updateElements should be the object itself at the root level
                    const elementChangeRequest: AgentPayloadChangeRequest<any> = {
                        updateElements: updateArray[i]
                    };
                    this.processChangeRequest(
                        elementToAdd,
                        original ? original[i] : undefined,
                        elementChangeRequest,
                        [], // Empty path since updateArray[i] is already at the element level
                        counts,
                        warnings,
                        allowedPaths,
                        blockedOperations,
                        requestHasDottedKeys,
                        [...basePath, ...path, i.toString()] // ...so permissions see the element's full path
                    );
                } else if (this.isArrayElementOperationAllowed(arrayPath, i, 'update', allowedPaths)) {
                    // For primitives or arrays, replace entirely (existing behavior)
                    elementToAdd = updateArray[i];
                    counts.updates++;
                } else {
                    this.recordBlockedOperation(blocked, `${arrayPath}.${i}`, 'update', elementToAdd, updateArray[i]);
                }
            } else if (
                typeof elementToAdd === 'object' &&
                elementToAdd !== null &&
                (requestHasDottedKeys || (removeArray && removeArray[i] !== undefined) || (replaceArray && replaceArray[i] !== undefined))
            ) {
                // For objects/arrays that aren't being replaced, process nested changes only when changes exist
                // IMPORTANT: Don't pass newElements for existing array elements -
                // newElements items should be appended to the array, not merged into existing items
                const changeRequestWithoutNew: AgentPayloadChangeRequest<any> = {
                    updateElements: changeRequest.updateElements,
                    removeElements: changeRequest.removeElements,
                    replaceElements: changeRequest.replaceElements,
                    reasoning: changeRequest.reasoning
                    // Intentionally omit newElements
                };
                this.processChangeRequest(
                    elementToAdd,
                    original ? original[i] : undefined,
                    changeRequestWithoutNew,
                    [...path, i.toString()],
                    counts,
                    warnings,
                    allowedPaths,
                    blockedOperations,
                    requestHasDottedKeys,
                    basePath
                );
            }
            
            newTargetArray.push(elementToAdd);
        }

        // Handle items in updateArray that are beyond target.length
        // These should be treated as additions (AI put new items in updateElements)
        if (updateArray && Array.isArray(updateArray)) {
            for (let i = target.length; i < updateArray.length; i++) {
                if (!this.isSignificantValue(updateArray[i])) continue;
                if (this.isArrayElementOperationAllowed(arrayPath, i, 'add', allowedPaths)) {
                    newTargetArray.push(updateArray[i]);
                    counts.additions++;
                } else {
                    this.recordBlockedOperation(blocked, `${arrayPath}.${i}`, 'add', undefined, updateArray[i]);
                }
            }
        }

        // Add new elements. Appends are not checked against allowedPaths (they never have been).
        if (newArray && Array.isArray(newArray)) {
            for (const item of newArray) {
                if (this.isSignificantValue(item)) {
                    newTargetArray.push(item);
                    counts.additions++;
                }
            }
        }

        // Replace array contents in-place
        target.length = 0;
        target.push(...newTargetArray);
    }


    /**
     * Whether an operation on one array element is allowed. Element operations used to be gated only
     * by 'update' on the array itself, so that permission still allows them. A pattern naming the
     * element path (for example `dependencies.*`) allows them too.
     */
    private isArrayElementOperationAllowed(
        arrayPath: string,
        index: number,
        operation: PayloadOperation,
        allowedPaths?: string[]
    ): boolean {
        if (!allowedPaths) return true;
        return this.isOperationAllowedForPath(arrayPath, 'update', allowedPaths) ||
               this.isOperationAllowedForPath(`${arrayPath}.${index}`, operation, allowedPaths);
    }

    /**
     * Whether a `"__DELETE__"` value in updateElements may delete `key`. It needs 'delete' or 'update'
     * on the key itself, or 'update' on the object that holds it (the gate it used to pass through).
     */
    private isUpdateDeleteAllowed(containerPath: string[], key: string, allowedPaths?: string[]): boolean {
        if (!allowedPaths) return true;
        const keyPath = [...containerPath, key].join('.');
        return this.isOperationAllowedForPath(keyPath, 'delete', allowedPaths) ||
               this.isOperationAllowedForPath(keyPath, 'update', allowedPaths) ||
               (containerPath.length > 0 && this.isOperationAllowedForPath(containerPath.join('.'), 'update', allowedPaths));
    }

    /** Adds a warning and a blocked-operation record for an operation `allowedPaths` refused. */
    private recordBlockedOperation(
        sink: { warnings: string[]; blockedOperations?: BlockedOperation[] },
        path: string,
        operation: PayloadOperation,
        from: unknown,
        to: unknown
    ): void {
        sink.warnings.push(`Operation denied: Cannot ${operation} '${path}' - operation '${operation}' not allowed`);
        sink.blockedOperations?.push({
            path,
            operation,
            from,
            to,
            reason: `operation '${operation}' not allowed`,
            timestamp: new Date().toISOString()
        });
    }

    /**
     * Process changes for object properties
     */
    private processObjectChanges(
        target: any,
        original: any,
        changeRequest: AgentPayloadChangeRequest<any>,
        path: string[],
        counts: { additions: number; updates: number; deletions: number; },
        warnings: string[],
        allowedPaths?: string[],
        blockedOperations?: Array<{
            path: string;
            operation: 'add' | 'update' | 'delete';
            from?: unknown;
            to?: unknown;
            reason: string;
            timestamp: string;
        }>,
        requestHasDottedKeys: boolean = false,
        basePath: string[] = []
    ): void {
        // Get all unique keys from change request
        const changeKeys = this.getChangeKeys(changeRequest, path, requestHasDottedKeys);
        
        // Process changes for each key
        for (const key of changeKeys) {
            this.processKeyChange(
                target,
                original,
                changeRequest,
                [...path, key],
                key,
                counts,
                warnings,
                allowedPaths,
                blockedOperations,
                requestHasDottedKeys,
                basePath
            );
        }
        
        // After processing all changes, check for "_DELETE_" values in updateElements
        // This allows deletion within update operations at any depth
        const updateObj = path.length > 0
            ? this.getChangeBucketValue(changeRequest.updateElements, path, requestHasDottedKeys)
            : changeRequest.updateElements;
        
        if (updateObj && typeof updateObj === 'object' && !Array.isArray(updateObj)) {
            const keysToDelete: string[] = [];
            
            for (const [key, value] of Object.entries(updateObj)) {
                if (value === '__DELETE__' && key in target) {
                    if (this.isUpdateDeleteAllowed([...basePath, ...path], key, allowedPaths)) {
                        keysToDelete.push(key);
                    } else {
                        this.recordBlockedOperation({ warnings, blockedOperations }, [...basePath, ...path, key].join('.'), 'delete', target[key], undefined);
                    }
                }
            }
            
            // Delete the keys after iteration to avoid modification during iteration
            for (const key of keysToDelete) {
                delete target[key];
                counts.deletions++;
            }
        }
        
        // Only recurse into keys not in changeKeys if the changeRequest contains dotted/bracketed keys
        if (requestHasDottedKeys) {
            for (const key of Object.keys(target)) {
                if (!changeKeys.has(key) && typeof target[key] === 'object' && target[key] !== null) {
                    this.processChangeRequest(
                        target[key],
                        original ? original[key] : undefined,
                        changeRequest,
                        [...path, key],
                        counts,
                        warnings,
                        allowedPaths,
                        blockedOperations,
                        requestHasDottedKeys,
                        basePath
                    );
                }
            }
        }
    }

    /**
     * Process a single key change (add, update, or delete)
     */
    private processKeyChange<P = any>(
        target: any,
        original: any,
        changeRequest: AgentPayloadChangeRequest<any>,
        keyPath: string[],
        key: string,
        counts: { additions: number; updates: number; deletions: number; },
        warnings: string[],
        allowedPaths?: string[],
        blockedOperations?: Array<{
            path: string;
            operation: 'add' | 'update' | 'delete';
            from?: unknown;
            to?: unknown;
            reason: string;
            timestamp: string;
        }>,
        requestHasDottedKeys: boolean = false,
        basePath: string[] = []
    ): void {
        // The path checked against allowedPaths and reported when blocked. It differs from keyPath
        // inside an array element merge, where keyPath is relative to the element.
        const permissionPath = [...basePath, ...keyPath].join('.');
        
        // Check for replacement first (complete replacement - remove then add)
        const replaceValue = this.getChangeBucketValue(changeRequest.replaceElements, keyPath, requestHasDottedKeys);
        if (replaceValue !== undefined) {
            // Check if appropriate operation is allowed (delete if exists, add if not)
            const operation = key in target ? 'update' : 'add';
            if (allowedPaths && !this.isOperationAllowedForPath(permissionPath, operation, allowedPaths)) {
                const warning = `Operation denied: Cannot replace '${permissionPath}' - operation '${operation}' not allowed`;
                warnings.push(warning);
                if (blockedOperations) {
                    blockedOperations.push({
                        path: permissionPath,
                        operation: operation,
                        from: target[key],
                        to: replaceValue,
                        reason: `operation '${operation}' not allowed`,
                        timestamp: new Date().toISOString()
                    });
                }
                return;
            }
            
            // Count the operations
            if (key in target) {
                counts.deletions++;
                counts.additions++;
            } else {
                counts.additions++;
            }
            
            // Replace the value
            target[key] = replaceValue;
            return; // Skip other operations since this is a complete replacement
        }
        
        // Check for deletion
        const removeValue = this.getChangeBucketValue(changeRequest.removeElements, keyPath, requestHasDottedKeys);
        if (removeValue === '__DELETE__') {
            // Check if delete operation is allowed
            if (allowedPaths && !this.isOperationAllowedForPath(permissionPath, 'delete', allowedPaths)) {
                const warning = `Operation denied: Cannot delete '${permissionPath}' - operation 'delete' not allowed`;
                warnings.push(warning);
                if (blockedOperations) {
                    blockedOperations.push({
                        path: permissionPath,
                        operation: 'delete',
                        from: target[key],
                        to: undefined,
                        reason: "operation 'delete' not allowed",
                        timestamp: new Date().toISOString()
                    });
                }
                return;
            }
            delete target[key];
            counts.deletions++;
            // Don't return here - check if there's also a new value to add
            // This handles the case where AI wants to replace by removing then adding
        }
        
        // Check for addition first
        const newValue = this.getChangeBucketValue(changeRequest.newElements, keyPath, requestHasDottedKeys);
        if (newValue !== undefined && !(key in target)) {
            // Check if add operation is allowed
            if (allowedPaths && !this.isOperationAllowedForPath(permissionPath, 'add', allowedPaths)) {
                const warning = `Operation denied: Cannot add '${permissionPath}' - operation 'add' not allowed`;
                warnings.push(warning);
                if (blockedOperations) {
                    blockedOperations.push({
                        path: permissionPath,
                        operation: 'add',
                        from: undefined,
                        to: newValue,
                        reason: "operation 'add' not allowed",
                        timestamp: new Date().toISOString()
                    });
                }
                return;
            }
            target[key] = newValue;
            counts.additions++;
            return;
        }
        
        // Check for update
        const updateValue = this.getChangeBucketValue(changeRequest.updateElements, keyPath, requestHasDottedKeys);

        // Be forgiving: if AI put an update in newElements by mistake, treat it as an update
        // EXCEPTIONS where we should NOT treat newElements as updateElements:
        // 1. Both are arrays - let processArrayChanges handle append semantics
        // 2. Both are objects - recurse to find nested arrays that need append semantics
        const bothAreArrays = Array.isArray(newValue) && Array.isArray(target[key]);
        const bothAreObjects = newValue !== undefined &&
                               typeof newValue === 'object' && !Array.isArray(newValue) &&
                               key in target &&
                               typeof target[key] === 'object' && !Array.isArray(target[key]) &&
                               target[key] !== null;
        const shouldTreatNewAsUpdate = newValue !== undefined &&
                                       key in target &&
                                       !bothAreArrays &&
                                       !bothAreObjects;
        const effectiveUpdateValue = (updateValue !== undefined) ? updateValue :
                                    shouldTreatNewAsUpdate ? newValue :
                                    undefined;
        
        if (effectiveUpdateValue !== undefined && key in target) {
            // When the update merges into an existing object or array, permission is checked on each
            // value it writes inside, not on the container: allowing `dependencies.*.code` must let a
            // change write that code without also allowing every other update to `dependencies`.
            const mergesIntoContainer = typeof effectiveUpdateValue === 'object' && effectiveUpdateValue !== null &&
                                        typeof target[key] === 'object' && target[key] !== null;
            if (!mergesIntoContainer && allowedPaths && !this.isOperationAllowedForPath(permissionPath, 'update', allowedPaths)) {
                const warning = `Operation denied: Cannot update '${permissionPath}' - operation 'update' not allowed`;
                warnings.push(warning);
                if (blockedOperations) {
                    blockedOperations.push({
                        path: permissionPath,
                        operation: 'update',
                        from: target[key],
                        to: effectiveUpdateValue,
                        reason: "operation 'update' not allowed",
                        timestamp: new Date().toISOString()
                    });
                }
                return;
            }
            
            // If both values are objects or arrays, we need to recursively process the update
            if (mergesIntoContainer) {
                // Recursively process nested updates for both objects and arrays
                this.processChangeRequest(
                    target[key],
                    original ? original[key] : undefined,
                    changeRequest,
                    keyPath,
                    counts,
                    warnings,
                    allowedPaths,
                    blockedOperations,
                    requestHasDottedKeys,
                    basePath
                );
            } else {
                // For primitives or type mismatches, replace the value
                target[key] = effectiveUpdateValue;
                counts.updates++;
            }
            
            // Add a soft warning if we auto-corrected the placement (but not for arrays which use append semantics)
            if (updateValue === undefined && newValue !== undefined && shouldTreatNewAsUpdate) {
                warnings.push(`Auto-corrected: '${key}' was in newElements but already exists (treated as update)`);
            }
        } else if (updateValue !== undefined && !(key in target)) {
            // Be forgiving: if AI put an addition in updateElements by mistake, treat it as an addition
            // Check if add operation is allowed
            if (allowedPaths && !this.isOperationAllowedForPath(permissionPath, 'add', allowedPaths)) {
                const warning = `Operation denied: Cannot add '${permissionPath}' - operation 'add' not allowed`;
                warnings.push(warning);
                if (blockedOperations) {
                    blockedOperations.push({
                        path: permissionPath,
                        operation: 'add',
                        from: undefined,
                        to: updateValue,
                        reason: "operation 'add' not allowed",
                        timestamp: new Date().toISOString()
                    });
                }
                return;
            }
            target[key] = updateValue;
            counts.additions++;
            warnings.push(`Auto-corrected: '${key}' was in updateElements but doesn't exist (treated as addition)`);
        } else if (removeValue !== undefined && removeValue !== '__DELETE__' &&
                   typeof target[key] === 'object' && target[key] !== null) {
            // Handle case where removeValue exists but isn't a direct deletion
            // This happens with arrays where removeValue is like [{}, '_DELETE_', {}]
            // We need to recurse to process the array removals
            this.processChangeRequest(
                target[key],
                original ? original[key] : undefined,
                changeRequest,
                keyPath,
                counts,
                warnings,
                allowedPaths,
                blockedOperations,
                requestHasDottedKeys,
                basePath
            );
        } else if (newValue !== undefined && Array.isArray(newValue) && Array.isArray(target[key])) {
            // Handle array append: newElements has an array for an existing array key
            // Recurse to let processArrayChanges handle the append
            this.processChangeRequest(
                target[key],
                original ? original[key] : undefined,
                changeRequest,
                keyPath,
                counts,
                warnings,
                allowedPaths,
                blockedOperations,
                requestHasDottedKeys,
                basePath
            );
        } else if (bothAreObjects) {
            // Handle object in newElements for existing object key
            // Recurse to find nested arrays that need append semantics
            this.processChangeRequest(
                target[key],
                original ? original[key] : undefined,
                changeRequest,
                keyPath,
                counts,
                warnings,
                allowedPaths,
                blockedOperations,
                requestHasDottedKeys,
                basePath
            );
        }
    }

    /**
     * Resolves a value inside a changeRequest bucket (`newElements`, `updateElements`, `removeElements`,
     * `replaceElements`) by walking literal path segments first so keys containing `.` or `[`
     * (e.g. `Files["index.html"]`) are never split into nested paths by lodash `_.get`.
     * Falls back to `_.get` only when flat dotted keys were used at the top level (e.g. `TransformChangeRequestPaths`).
     *
     * @private
     */
    private getChangeBucketValue(bucket: unknown, segments: string[], requestHasDottedKeys: boolean): unknown {
        if (!bucket || typeof bucket !== 'object' || segments.length === 0) {
            return segments.length === 0 ? bucket : undefined;
        }
        const direct = this.getAtSegments(bucket, segments);
        if (direct !== undefined || !requestHasDottedKeys) {
            return direct;
        }
        if (segments.some(s => s.includes('.') || s.includes('['))) {
            return undefined;
        }
        return _.get(bucket, segments.join('.'));
    }

    /**
     * Get all unique keys from change request for a given path
     */
    private getChangeKeys<P = unknown>(
        changeRequest: AgentPayloadChangeRequest<P>,
        path: string[],
        requestHasDottedKeys: boolean = false
    ): Set<string> {
        const keys = new Set<string>();
        
        const addKeysFromObject = (obj: unknown) => {
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                Object.keys(obj).filter(k => !IsUnsafeObjectKey(k)).forEach(k => keys.add(k));
            }
        };
        
        const removeObj = path.length > 0
            ? this.getChangeBucketValue(changeRequest.removeElements, path, requestHasDottedKeys)
            : changeRequest.removeElements;
        const updateObj = path.length > 0
            ? this.getChangeBucketValue(changeRequest.updateElements, path, requestHasDottedKeys)
            : changeRequest.updateElements;
        const newObj = path.length > 0
            ? this.getChangeBucketValue(changeRequest.newElements, path, requestHasDottedKeys)
            : changeRequest.newElements;
        const replaceObj = path.length > 0
            ? this.getChangeBucketValue(changeRequest.replaceElements, path, requestHasDottedKeys)
            : changeRequest.replaceElements;
        
        addKeysFromObject(removeObj);
        addKeysFromObject(updateObj);
        addKeysFromObject(newObj);
        addKeysFromObject(replaceObj);
        
        return keys;
    }

    /**
     * Check if a value is significant (not empty object or undefined)
     *
     * A SHALLOW emptiness test, used only by the change-request array paths: `undefined` and a
     * key-less object are insignificant, `null` and every other value is significant. It is a
     * near-twin of {@link isVacantValue} (recursive, `null` counts as empty, scoped to array
     * elements the merge vacated) and of the key-count check inside
     * {@link cleanupEmptyArrayElements}. The three have drifted apart and are deliberately NOT
     * unified — each call site depends on its own criterion, so collapsing them would change
     * merge behavior. Pick the one matching your path rather than reusing whichever is nearest.
     */
    private isSignificantValue(value: unknown): boolean {
        if (value === undefined) return false;
        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
            return Object.keys(value).length > 0;
        }
        return true;
    }


    /**
     * Log a summary of changes applied
     */
    private logChangesSummary(
        counts: { additions: number; updates: number; deletions: number; },
        reasoning: string | undefined,
        agentName: string | undefined
    ): void {
        const agent = agentName ? ` by ${agentName}` : '';
        const reason = reasoning ? ` | Reason: ${reasoning}` : '';
        LogStatus(
            `Payload changes applied${agent}: ` +
            `+${counts.additions} additions, ~${counts.updates} updates, -${counts.deletions} deletions${reason}`
        );
    }

    /**
     * Apply a change request to a sub-agent payload with upstream guardrails
     * 
     * This method first applies the change request, then enforces upstream path restrictions
     * to ensure the sub-agent only modifies allowed paths.
     */
    public ApplySubAgentChangeRequest<P = any>(
        parentPayload: P,
        changeRequest: AgentPayloadChangeRequest<P>,
        upstreamPaths: string[],
        subAgentName: string
    ): PayloadManagerResult<P> & { blocked: number } {
        // First apply the full change request
        const changeResult = this.ApplyAgentChangeRequest(
            parentPayload,
            changeRequest,
            { validateChanges: true }
        );
        
        // Then apply upstream guardrails
        const guardedResult = this.MergeUpstreamPayload(
            subAgentName,
            parentPayload,
            changeResult.result,
            upstreamPaths
        );
        
        // Count blocked changes (this is a simplified count)
        const blocked = this.countBlockedChanges(parentPayload, changeResult.result, guardedResult.result);
        
        return {
            ...changeResult,
            result: guardedResult.result,
            blocked,
            blockedOperations: guardedResult.blockedOperations
        };
    }

    /** @deprecated Use {@link ApplySubAgentChangeRequest}. */
    public applySubAgentChangeRequest<P = any>(
        parentPayload: P,
        changeRequest: AgentPayloadChangeRequest<P>,
        upstreamPaths: string[],
        subAgentName: string
    ): PayloadManagerResult<P> & { blocked: number } {
        return this.ApplySubAgentChangeRequest(parentPayload, changeRequest, upstreamPaths, subAgentName);
    }

    /**
     * Count how many changes were blocked by guardrails
     */
    private countBlockedChanges<P = any>(_original: P, intended: P, actual: P): number {
        // This is a simplified implementation
        // A full implementation would do deep comparison
        const intendedStr = JSON.stringify(intended);
        const actualStr = JSON.stringify(actual);
        return intendedStr === actualStr ? 0 : 1;
    }

    /**
     * Applies a payload scope transformation to extract only the scoped portion.
     * 
     * @param payload The full payload to scope
     * @param scopePath The scope path (e.g., "/functionalRequirements" or "/PropA/SubProp1")
     * @returns The scoped portion of the payload
     * 
     * @example
     * ```typescript
     * const payload = { functionalRequirements: { feature1: "..." }, technicalDesign: { ... } };
     * const scoped = applyPayloadScope(payload, "/functionalRequirements");
     * // Returns: { feature1: "..." }
     * ```
     */
    public ApplyPayloadScope<P = any>(payload: P, scopePath: string): any | null {
        if (!payload || !scopePath) return payload;
        
        // Remove leading slash and split path
        const pathParts = scopePath.startsWith('/') 
            ? scopePath.slice(1).split('/') 
            : scopePath.split('/');
        
        // Navigate to the scoped portion
        let current: unknown = payload;
        for (const part of pathParts) {
            if (current && typeof current === 'object' && current !== null && part in current) {
                current = (current)[part];
            } else {
                // Path doesn't exist, return null
                return null;
            }
        }
        
        // Return a deep clone of the scoped portion
        return _.cloneDeep(current);
    }

    /** @deprecated Use {@link ApplyPayloadScope}. */
    public applyPayloadScope<P = any>(payload: P, scopePath: string): any | null {
        return this.ApplyPayloadScope(payload, scopePath);
    }

    /**
     * Reverses a payload scope transformation by wrapping the scoped content back into the full structure.
     * 
     * @param scopedPayload The scoped payload to wrap
     * @param scopePath The scope path used for extraction
     * @returns A full payload structure with the scoped content at the correct path
     * 
     * @example
     * ```typescript
     * const scoped = { feature1: "updated" };
     * const full = reversePayloadScope(scoped, "/functionalRequirements");
     * // Returns: { functionalRequirements: { feature1: "updated" } }
     * ```
     */
    public ReversePayloadScope<P = any>(scopedPayload: unknown, scopePath: string): P {
        if (!scopePath) return scopedPayload as P;
        
        // Remove leading slash and split path
        const pathParts = scopePath.startsWith('/') 
            ? scopePath.slice(1).split('/') 
            : scopePath.split('/');
        
        // Build the structure from the inside out
        let result = _.cloneDeep(scopedPayload);
        for (let i = pathParts.length - 1; i >= 0; i--) {
            result = { [pathParts[i]]: result };
        }
        
        return result as P;
    }

    /** @deprecated Use {@link ReversePayloadScope}. */
    public reversePayloadScope<P = any>(scopedPayload: unknown, scopePath: string): P {
        return this.ReversePayloadScope(scopedPayload, scopePath);
    }

    /**
     * Transforms paths in a change request to account for payload scoping.
     * Prepends the scope path to all paths in the change request.
     * 
     * @param changeRequest The change request with paths relative to the scoped view
     * @param scopePath The scope path to prepend
     * @returns A new change request with transformed paths
     * 
     * @example
     * ```typescript
     * const request = { updateElements: { "field1": "value" } };
     * const transformed = transformChangeRequestPaths(request, "/functionalRequirements");
     * // Returns: { updateElements: { "functionalRequirements.field1": "value" } }
     * ```
     */
    public TransformChangeRequestPaths<P = any>(
        changeRequest: AgentPayloadChangeRequest<P>,
        scopePath: string
    ): AgentPayloadChangeRequest<P> {
        if (!scopePath) return changeRequest;
        
        // Remove leading slash and convert to dot notation
        const pathPrefix = scopePath.startsWith('/') 
            ? scopePath.slice(1).replace(/\//g, '.') 
            : scopePath.replace(/\//g, '.');
        
        const transformObject = (obj: any, prefix: string): any => {
            if (!obj || typeof obj !== 'object') return obj;
            
            const result: any = {};
            for (const [key, value] of Object.entries(obj)) {
                const newKey = prefix ? `${prefix}.${key}` : key;
                if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
                    // For nested objects, check if it's a leaf value
                    if (this.isLeafValue(value)) {
                        result[newKey] = value;
                    } else {
                        // It's a nested path structure, recurse without adding to prefix
                        Object.assign(result, transformObject(value, newKey));
                    }
                } else {
                    result[newKey] = value;
                }
            }
            return result;
        };
        
        return {
            newElements: transformObject(changeRequest.newElements, pathPrefix) as Partial<P>,
            updateElements: transformObject(changeRequest.updateElements, pathPrefix) as Partial<P>,
            removeElements: transformObject(changeRequest.removeElements, pathPrefix) as Partial<P>,
            replaceElements: transformObject(changeRequest.replaceElements, pathPrefix) as Partial<P>,
            reasoning: changeRequest.reasoning
        } as AgentPayloadChangeRequest<P>;
    }

    /** @deprecated Use {@link TransformChangeRequestPaths}. */
    public transformChangeRequestPaths<P = any>(
        changeRequest: AgentPayloadChangeRequest<P>,
        scopePath: string
    ): AgentPayloadChangeRequest<P> {
        return this.TransformChangeRequestPaths(changeRequest, scopePath);
    }

    /**
     * Helper to determine if a value is a leaf value (not a path structure)
     */
    private isLeafValue(value: any): boolean {
        if (!value || typeof value !== 'object') return true;
        
        // Check if it looks like a data value rather than a path structure
        // This is a heuristic - may need refinement based on actual use cases
        const keys = Object.keys(value);
        
        // If it has common data properties, it's likely a value
        if (keys.some(k => ['id', 'name', 'value', 'data', 'type'].includes(k.toLowerCase()))) {
            return true;
        }
        
        // If all values are primitives, it's likely a value object
        return Object.values(value).every(v => 
            v === null || 
            v === undefined || 
            typeof v !== 'object'
        );
    }
}