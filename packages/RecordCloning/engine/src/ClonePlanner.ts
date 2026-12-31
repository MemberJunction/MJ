/**
 * @file ClonePlanner.ts
 * Computes deterministic clone plans for entity records using graph traversal.
 * Enforces caps, permissions, unique key classification, field transformations, and plan hashing.
 * @see plans/record-cloning/README.md §5, §7, §13.1
 */

import {
    CompositeKey,
    EntityInfo,
    ICloneRowExclusion,
    IEntityCloneConfiguration,
    IMetadataProvider,
    Metadata,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import { DependencyGraphWalker, DependencyNode, GraphEdgeCandidate } from '@memberjunction/record-graph';
import {
    BagEntry,
    CloneConfigMetaFromEntity,
    CloneConfigValidator,
    CloneEdgeKind,
    CloneEdgeOverride,
    CloneEdgePolicy,
    ClonePlan,
    ClonePlanEdge,
    ClonePlanNode,
    CloneRequestOptions,
    CloneWarning,
    DetectIntraPlanCollisions,
    FieldMetaFromEntity,
    GenerateUUID,
    IsEdgeFromRoot,
    IsRenameField,
    MapFieldsForClone,
    NameCollisionPrefix,
    NameTemplateOptions,
    NormalizeClonePresets,
    PlannedRecordNode,
    RecordCloneRequest,
    ResolveEdgePolicy,
    ResolveEffectiveCloneOptions,
    RowMatchesExclusion,
    SplitPresetKey,
    type CloneFieldMappingContext,
    type CloneFieldMappingResult,
    type EdgePolicyResolutionContext,
    type NormalizedClonePreset,
    type UniqueKeyDefinition,
} from '@memberjunction/record-cloning-base';
import { EscapeSQLString } from '@memberjunction/global';
import { CloneAuthorizer, type CloneAuthorizationResult } from './CloneAuthorization';
import { ComputeClonePlanHash } from './ClonePlanHash';
import { DeriveTargetKey, IsUuidColumn, KeyStrategyFor, PrimaryKeyWhereClause, ToRecordKeyString, ValidatedPrimaryKey } from './CloneKeys';

/**
 * Configuration options accepted by {@link ClonePlanner}.
 */
export interface ClonePlannerOptions {
    /** Optional metadata provider override; defaults to the global `Metadata.Provider`. */
    Provider?: IMetadataProvider;
}

interface CompositeKeyLike {
    KeyValuePairs: Array<CompositeKey['KeyValuePairs'][number]>;
}

interface PresetEdgeOverride {
    ChildEntityName?: string;
    JoinField?: string;
    RelationshipID?: string;
    Policy: CloneEdgePolicy;
}

interface ExcludedNodeEntry {
    EntityName: string;
    SourceKey: string;
    Reason: string;
}

interface EdgeEvaluationContext {
    md: IMetadataProvider;
    entityName: string;
    rootConfig: IEntityCloneConfiguration | null;
    presetEdgeOverrides: PresetEdgeOverride[] | undefined;
    edgeOverrides: CloneEdgeOverride[];
    templateMode: boolean;
    maxDepth: number;
    warnings: CloneWarning[];
    candidateEdges: ClonePlanEdge[];
    excludedNodes: ExcludedNodeEntry[];
}

interface NodeMappingContext {
    rootConfig: IEntityCloneConfiguration | null;
    request: RecordCloneRequest;
    contextUser: UserInfo;
    authorizer: CloneAuthorizer;
    keyMap: Record<string, string>;
    targetKeys: Map<string, string | null>;
    unchangedKeyNodes: Set<string>;
    retargetOverrides: Record<string, unknown>;
    existingNames: Map<string, Record<string, Set<string>>>;
    namingFor: (node: DependencyNode) => NameTemplateOptions;
    warnings: CloneWarning[];
}

interface PrefixBucket {
    entity: string;
    field: string;
    prefixes: Set<string>;
}

type OwnershipConfigShape = { Ownership?: string[] };

/**
 * Fields the user may not read or may not supply on create, for entities with field-level security
 * or declared columns.
 * The mapper leaves them out, so a clone never copies a value its user couldn't see or set.
 */
function fieldLevelDenials(entity: EntityInfo, user: UserInfo): { DeniedReadFields: string[]; DeniedCreateFields: string[] } | undefined {
    if (!entity.EffectiveReadFieldSecurityApplies) return undefined;
    const names = (denied: Set<string>) => entity.Fields.filter((f) => denied.has(f.Name.toLowerCase())).map((f) => f.Name);
    return {
        DeniedReadFields: names(entity.GetEffectiveDeniedReadFields(user)),
        DeniedCreateFields: names(entity.GetDeniedCreateFields(user)),
    };
}

function resolvePlanRequest(
    md: IMetadataProvider,
    request: RecordCloneRequest
): { entityName: string; sourceRecordKey: unknown; rootEntityInfo: EntityInfo } {
    const entityName = request.EntityName || request.Roots?.[0]?.EntityName;
    if (!entityName) throw new Error(`RecordCloneRequest must specify EntityName or Roots.`);
    const sourceRecordKey = request.SourceRecordKey || request.Roots?.[0]?.Key;
    if (!sourceRecordKey) throw new Error(`RecordCloneRequest must specify SourceRecordKey or Roots.`);
    const rootEntityInfo = md.EntityByName(entityName);
    if (!rootEntityInfo) throw new Error(`Entity '${entityName}' not found in metadata.`);
    return { entityName, sourceRecordKey, rootEntityInfo };
}

/** The requested root key as a record-id string, whatever shape the request used. */
function requestedKeyString(key: unknown): string {
    if (typeof key === 'string') return ToRecordKeyString(key);
    if (key && typeof key === 'object') {
        if (Array.isArray((key as CompositeKeyLike).KeyValuePairs)) return ToRecordKeyString(key as CompositeKeyLike);
        return ToRecordKeyString({ KeyValuePairs: Object.entries(key).map(([FieldName, Value]) => ({ FieldName, Value })) });
    }
    return '';
}

function findExactPlanEdge(edges: ClonePlanEdge[], disc: NonNullable<DependencyNode['DiscoveringEdge']>): ClonePlanEdge | undefined {
    const joinLower = disc.JoinField.toLowerCase();
    return edges.find((e) => e.FromKey === disc.FromKey && e.ToKey === disc.ToKey && e.JoinField.toLowerCase() === joinLower);
}

function buildRefusedPlan(
    entityName: string,
    sourceRecordKey: unknown,
    effectiveOptions: ClonePlan['EffectiveOptions'],
    warnings: CloneWarning[]
): ClonePlan {
    const rootKey = requestedKeyString(sourceRecordKey);
    return {
        PlanVersion: 1,
        EffectiveOptions: effectiveOptions,
        Hash: '',
        Roots: [rootKey],
        RootEntityName: entityName,
        RootSourceKey: rootKey,
        RootTargetKey: '',
        Nodes: [],
        Edges: [],
        Excluded: [],
        Counts: { ByEntity: { [entityName]: { Create: 0, Reference: 0, Skip: 0 } }, Create: 0, Total: 0 },
        Warnings: warnings,
        Blocked: true,
    };
}

function validateRootCloneConfig(
    rootEntityInfo: EntityInfo,
    rootConfig: IEntityCloneConfiguration | null,
    md: IMetadataProvider,
    warnings: CloneWarning[]
): boolean {
    if (!rootConfig) return false;
    let blocked = false;
    for (const finding of CloneConfigValidator.Validate(
        CloneConfigMetaFromEntity(rootEntityInfo, { ...rootConfig, Enabled: true }),
        md.Entities.map((e) => ({ Name: e.Name, Fields: [] }))
    )) {
        if (finding.Severity === 'Warning' && finding.PropertyPath.startsWith('Relationships[')) continue;
        const blocking = finding.Severity === 'Error' && !finding.PropertyPath.startsWith('Relationships[');
        warnings.push({
            Code: 'CONFIG_INVALID',
            Severity: blocking ? 'Error' : 'Warning',
            Field: finding.PropertyPath,
            Message: `Clone configuration for '${rootEntityInfo.Name}': ${finding.Message}`,
        });
        if (blocking) blocked = true;
    }
    return blocked;
}

function filterEdgeOverrides(
    requested: CloneEdgeOverride[] | undefined,
    editable: string,
    canOverrideScope: boolean,
    warnings: CloneWarning[]
): CloneEdgeOverride[] {
    const mayNarrow = editable === 'scope' || editable === 'all' || canOverrideScope;
    return (requested ?? []).filter((o) => {
        if (o.Policy === 'Deep' ? canOverrideScope : mayNarrow) return true;
        warnings.push({
            Code: o.Policy === 'Deep' ? 'SCOPE_OVERRIDE_FORBIDDEN' : 'OPTION_OVERRIDE_IGNORED',
            Severity: 'Warning',
            Field: 'EdgeOverrides',
            Message: o.Policy === 'Deep'
                ? `Copying a relationship the configuration leaves out needs the 'Clone Records: Override Scope' authorization.`
                : `Relationship overrides were ignored: this entity's clone configuration sets UserEditable to '${editable}'.`,
        });
        return false;
    });
}

function resolvePresetAndOptions(
    request: RecordCloneRequest,
    rootConfig: IEntityCloneConfiguration | null,
    env: { md: IMetadataProvider; authorizer: CloneAuthorizer; contextUser: UserInfo; entityName: string },
    warnings: CloneWarning[]
): {
    preset: NormalizedClonePreset | undefined;
    presetEdgeOverrides: PresetEdgeOverride[] | undefined;
    resolved: ReturnType<typeof ResolveEffectiveCloneOptions>;
    edgeOverrides: CloneEdgeOverride[];
} {
    const presetKey = request.Preset || request.Options?.Preset;
    const preset = presetKey ? NormalizeClonePresets(rootConfig?.Presets).find((p) => p.Key === presetKey) : undefined;
    if (presetKey && !preset) {
        warnings.push({
            Code: 'OPTION_OVERRIDE_IGNORED',
            Severity: 'Warning',
            Field: 'Preset',
            Message: `Preset '${presetKey}' is not defined for '${env.entityName}'.`,
        });
    }
    const presetEdgeOverrides: PresetEdgeOverride[] | undefined = preset?.Relationships
        ? Object.entries(preset.Relationships).map(([key, cfg]) => ({
              ...SplitPresetKey(key, (name) => env.md.EntityByName(name) !== undefined),
              Policy: cfg.Policy,
          }))
        : undefined;
    const canOverrideScope = env.authorizer.CanOverrideScope(env.contextUser);
    const resolved = ResolveEffectiveCloneOptions(
        preset?.Options ? { ...(rootConfig ?? {}), ...preset.Options } : rootConfig,
        request.Options,
        { CanFireHooks: env.authorizer.CanFireHooks(env.contextUser), CanOverrideScope: canOverrideScope }
    );
    warnings.push(...resolved.Warnings);

    return {
        preset,
        presetEdgeOverrides,
        resolved,
        edgeOverrides: filterEdgeOverrides(request.EdgeOverrides, rootConfig?.UserEditable ?? 'all', canOverrideScope, warnings),
    };
}

function checkRootEligibility(
    rootEntityInfo: EntityInfo,
    rootConfig: IEntityCloneConfiguration | null,
    env: { authorizer: CloneAuthorizer; contextUser: UserInfo },
    warnings: CloneWarning[]
): boolean {
    const initialWarnings = warnings.length;
    if (rootConfig?.Enabled !== true || rootConfig?.NotCloneable === true) {
        warnings.push({
            Code: 'NOT_CLONEABLE',
            Severity: 'Error',
            Message: rootConfig?.NotCloneableReason
                || `Cloning is not enabled for '${rootEntityInfo.Name}'. Set Configuration.Clone.Enabled on its MJ: Entities record.`,
        });
    }

    const rootAuth: CloneAuthorizationResult = env.authorizer.CanCloneEntity(rootEntityInfo, env.contextUser);
    if (!rootAuth.Granted) {
        warnings.push({
            Code: 'FORBIDDEN',
            Severity: 'Error',
            Message: `Cloning '${rootEntityInfo.Name}' requires the '${rootAuth.Name}' authorization.`,
        });
    }

    if (rootConfig?.RequiredUserType && env.contextUser.Type?.trim() !== rootConfig.RequiredUserType.trim()) {
        warnings.push({
            Code: 'REQUIRED_USER_TYPE_MISMATCH',
            Severity: 'Error',
            Message: `Cloning entity '${rootEntityInfo.Name}' requires user type '${rootConfig.RequiredUserType}', current user is '${env.contextUser.Type}'.`,
        });
    }

    if (!rootEntityInfo.GetUserPermisions(env.contextUser).CanCreate) {
        warnings.push({
            Code: 'NO_CREATE_PERMISSION',
            Severity: 'Error',
            Message: `User '${env.contextUser.Email || env.contextUser.Name}' lacks CanCreate permission on root entity '${rootEntityInfo.Name}'.`,
        });
    }

    return warnings.length > initialWarnings;
}

function parseSourceCompositeKey(rootEntityInfo: EntityInfo, sourceRecordKey: unknown): CompositeKey {
    const requestedKey = new CompositeKey();
    if (sourceRecordKey instanceof CompositeKey) {
        requestedKey.KeyValuePairs = sourceRecordKey.KeyValuePairs.map((kvp) => ({ FieldName: kvp.FieldName, Value: kvp.Value }));
    } else if (typeof sourceRecordKey === 'object' && sourceRecordKey !== null && Array.isArray((sourceRecordKey as CompositeKeyLike).KeyValuePairs)) {
        requestedKey.KeyValuePairs = (sourceRecordKey as CompositeKeyLike).KeyValuePairs.map((kvp) => ({ FieldName: kvp.FieldName, Value: kvp.Value }));
    } else if (typeof sourceRecordKey === 'string') {
        requestedKey.LoadFromURLSegment(rootEntityInfo, sourceRecordKey);
    } else {
        requestedKey.LoadFromEntityInfoAndRecord(rootEntityInfo, sourceRecordKey);
    }
    return ValidatedPrimaryKey(rootEntityInfo, requestedKey);
}

function candidateEdgeEndpoints(candidate: GraphEdgeCandidate): { FromKey: string; ToKey: string } {
    return {
        FromKey: `${candidate.SourceEntityName}::${candidate.SourceKey.ToConcatenatedString()}`,
        ToKey: `${candidate.TargetEntityName}::${candidate.TargetKey ? candidate.TargetKey.ToConcatenatedString() : 'pending'}`,
    };
}

function buildEdgeResolutionContext(
    ctx: EdgeEvaluationContext,
    candidate: GraphEdgeCandidate,
    parentConfig: IEntityCloneConfiguration | null
): EdgePolicyResolutionContext {
    const targetEntity = ctx.md.EntityByName(candidate.TargetEntityName);
    const joinFieldLower = candidate.JoinField.toLowerCase();
    const joinFieldInfo = targetEntity?.Fields.find((f) => f.Name.toLowerCase() === joinFieldLower);
    const targetConfig = targetEntity?.CloneConfig ?? null;

    return {
        ...candidateEdgeEndpoints(candidate),
        Kind: candidate.Kind as CloneEdgeKind,
        ParentEntityName: candidate.SourceEntityName,
        ChildEntityName: candidate.TargetEntityName,
        RootEntityName: ctx.entityName,
        JoinField: candidate.JoinField,
        RelationshipID: candidate.Relationship?.ID,
        RelationshipConfig: candidate.Relationship?.CloneConfig ?? undefined,
        ChildEntityConfig: {
            NotCloneable: targetConfig?.NotCloneable === true,
            NotCloneableReason: targetConfig?.NotCloneableReason,
            AllowCreateAPI: targetEntity?.AllowCreateAPI,
            CloneableFromTemplate: targetConfig?.CloneableFromTemplate === true,
        },
        TemplateMode: ctx.templateMode,
        IsHierarchyField: joinFieldInfo?.IsHierarchy === true,
        RootEntityConfig: ctx.rootConfig ? { Relationships: ctx.rootConfig.Relationships } : undefined,
        ParentEntityConfig: candidate.SourceEntityName !== ctx.entityName && parentConfig?.Relationships
            ? { Relationships: parentConfig.Relationships }
            : undefined,
        PresetConfig: ctx.presetEdgeOverrides ? { EdgeOverrides: ctx.presetEdgeOverrides } : undefined,
        RequestOverrides: ctx.edgeOverrides.map((o) => ({ RelationshipID: o.RelationshipID, Policy: o.Policy })),
        IsUniqueFK: targetEntity ? EntityInfo.IsUniqueFieldSetOf(targetEntity, [candidate.JoinField]) : false,
        CurrentDepth: candidate.Depth,
        MaxDepth: ctx.maxDepth,
    };
}

function evaluateEdgePolicy(ctx: EdgeEvaluationContext, candidate: GraphEdgeCandidate): 'Deep' | 'Reference' | 'Skip' {
    const parentConfig = ctx.md.EntityByName(candidate.SourceEntityName)?.CloneConfig ?? null;
    if (parentConfig?.Hooks?.ServerGeneratedChildren?.includes(candidate.TargetEntityName)) {
        ctx.warnings.push({
            Code: 'SERVER_GENERATED_CHILD_SKIPPED',
            Severity: 'Warning',
            Message: `Relationship to '${candidate.TargetEntityName}' skipped because parent creates it in server Save() hooks.`,
        });
        ctx.excludedNodes.push({
            EntityName: candidate.TargetEntityName,
            SourceKey: candidate.TargetKey ? candidate.TargetKey.ToConcatenatedString() : '',
            Reason: `Skipped because parent creates it in server Save() hooks.`,
        });
        return 'Skip';
    }

    const upward = candidate.Kind === 'Hierarchy' && candidate.HierarchyDirection === 'Up';
    const resolution = upward
        ? { Policy: 'Reference' as const, PolicySource: 'BuiltIn' as const, Locked: true, Warnings: [] as CloneWarning[] }
        : ResolveEdgePolicy(buildEdgeResolutionContext(ctx, candidate, parentConfig));

    ctx.warnings.push(...resolution.Warnings);
    ctx.candidateEdges.push({
        ...candidateEdgeEndpoints(candidate),
        Kind: candidate.Kind as CloneEdgeKind,
        RelatedEntityName: candidate.TargetEntityName,
        Policy: resolution.Policy,
        PolicySource: resolution.PolicySource,
        Locked: resolution.Locked,
        JoinField: candidate.JoinField,
        RelationshipID: candidate.Relationship?.ID,
    });

    if (resolution.Policy === 'Skip') {
        ctx.excludedNodes.push({
            EntityName: candidate.TargetEntityName,
            SourceKey: candidate.TargetKey ? candidate.TargetKey.ToConcatenatedString() : '',
            Reason: `Edge policy resolved to Skip from ${resolution.PolicySource}`,
        });
    }
    return resolution.Policy;
}

function recordChildLoadFailure(
    warnings: CloneWarning[],
    failure: { Edge: { SourceEntityName: string; SourceKey: CompositeKey; TargetEntityName: string; JoinField: string }; Decision: string; Message: string }
): void {
    if (failure.Decision !== 'Deep') return;
    const edge = failure.Edge;
    warnings.push({
        Code: 'CHILD_ROWS_UNREADABLE',
        Severity: 'Warning',
        NodeKey: `${edge.SourceEntityName}::${edge.SourceKey.ToConcatenatedString()}`,
        Message: `Couldn't read the ${edge.TargetEntityName} rows (by ${edge.JoinField}) of this ${edge.SourceEntityName} record, so the copy leaves them out: ${failure.Message}`,
    });
}

function matchesCandidateEdge(
    cand: ClonePlanEdge,
    disc: NonNullable<DependencyNode['DiscoveringEdge']>,
    requireExactTarget: boolean
): boolean {
    if (cand.FromKey !== disc.FromKey || cand.RelatedEntityName !== disc.TargetEntityName) return false;
    if (cand.JoinField.toLowerCase() !== disc.JoinField.toLowerCase()) return false;
    return !requireExactTarget || cand.ToKey === disc.ToKey;
}

function buildConcreteEdges(flatGraphNodes: DependencyNode[], candidateEdges: ClonePlanEdge[]): ClonePlanEdge[] {
    const edges: ClonePlanEdge[] = [];
    const seen = new Set<string>();
    const edgeKey = (e: ClonePlanEdge) => `${e.FromKey}\0${e.ToKey}\0${e.JoinField.toLowerCase()}`;

    for (const depNode of flatGraphNodes) {
        const disc = depNode.DiscoveringEdge;
        if (!disc) continue;
        const cand = candidateEdges.find((c) => matchesCandidateEdge(c, disc, true))
            ?? candidateEdges.find((c) => matchesCandidateEdge(c, disc, false));
        const edge: ClonePlanEdge = {
            FromKey: disc.FromKey,
            ToKey: disc.ToKey,
            Kind: disc.Kind as CloneEdgeKind,
            RelatedEntityName: disc.TargetEntityName,
            Policy: cand?.Policy ?? 'Deep',
            PolicySource: cand?.PolicySource ?? 'Entity',
            Locked: cand?.Locked ?? false,
            JoinField: disc.JoinField,
            RelationshipID: disc.Relationship?.ID ?? cand?.RelationshipID,
        };
        edges.push(edge);
        seen.add(edgeKey(edge));
    }
    for (const cand of candidateEdges) {
        const key = edgeKey(cand);
        if (!seen.has(key)) {
            seen.add(key);
            edges.push(cand);
        }
    }
    return edges;
}

function isReferenceNode(depNode: DependencyNode, edges: ClonePlanEdge[], referenceNodeKeys: Set<string>): boolean {
    const disc = depNode.DiscoveringEdge;
    if (depNode.Depth === 0 || !disc) return false;
    if (referenceNodeKeys.has(disc.FromKey) || referenceNodeKeys.has(disc.FromKey.split('::')[1] ?? '')) {
        return true;
    }
    return (findExactPlanEdge(edges, disc)?.Policy ?? (disc.Kind === 'ForwardFK' || disc.Kind === 'SelfPointer' ? 'Reference' : 'Deep')) === 'Reference';
}

function findReferenceNodeKeys(flatGraphNodes: DependencyNode[], edges: ClonePlanEdge[]): Set<string> {
    const referenceNodeKeys = new Set<string>();
    for (const depNode of flatGraphNodes) {
        if (isReferenceNode(depNode, edges, referenceNodeKeys)) {
            referenceNodeKeys.add(`${depNode.EntityName}::${depNode.RecordID}`);
            referenceNodeKeys.add(depNode.RecordID);
        }
    }
    return referenceNodeKeys;
}

function registerMintedKey(
    depNode: DependencyNode,
    targetKeys: Map<string, string | null>,
    keyMap: Record<string, string>,
    derivedFallback = false
): void {
    const targetUuid = GenerateUUID();
    targetKeys.set(`${depNode.EntityName}::${depNode.RecordID}`, targetUuid);
    const sourceValue = String(depNode.RecordKey?.KeyValuePairs?.[0]?.Value ?? '');
    const entries: string[] = derivedFallback
        ? [depNode.RecordID, `${depNode.EntityName}::${sourceValue}`]
        : [depNode.RecordID, sourceValue].filter(Boolean).flatMap((k) => [k, `${depNode.EntityName}::${k}`]);
    for (const k of entries) {
        keyMap[k] = targetUuid;
    }
}

function assignDerivedNodeKey(
    depNode: DependencyNode,
    keyMap: Record<string, string>,
    serverAssigned: Set<string>,
    out: { targetKeys: Map<string, string | null>; unchangedKeyNodes: Set<string> }
): void {
    const nodeKey = `${depNode.EntityName}::${depNode.RecordID}`;
    const derived = DeriveTargetKey(depNode.EntityInfo, depNode.RecordKey, keyMap, serverAssigned);
    const pks = depNode.EntityInfo.PrimaryKeys ?? [];
    const onlyKey = pks.length === 1 ? depNode.EntityInfo.Fields.find((f) => f.Name === pks[0].Name) ?? pks[0] : null;
    if (!derived.Changed && onlyKey && IsUuidColumn(onlyKey)) {
        registerMintedKey(depNode, out.targetKeys, keyMap, true);
        return;
    }
    out.targetKeys.set(nodeKey, ToRecordKeyString(derived.Key));
    if (!derived.Changed) out.unchangedKeyNodes.add(nodeKey);
}

function allocateTargetKeys(createNodes: DependencyNode[]): {
    keyMap: Record<string, string>;
    targetKeys: Map<string, string | null>;
    unchangedKeyNodes: Set<string>;
} {
    const keyMap: Record<string, string> = {};
    const targetKeys = new Map<string, string | null>();
    const unchangedKeyNodes = new Set<string>();
    const serverAssigned = new Set<string>();

    for (const depNode of createNodes) {
        const strategy = KeyStrategyFor(depNode.EntityInfo);
        if (strategy === 'mint') {
            registerMintedKey(depNode, targetKeys, keyMap);
        } else if (strategy === 'server') {
            targetKeys.set(`${depNode.EntityName}::${depNode.RecordID}`, null);
            const sourceValue = String(depNode.RecordKey?.KeyValuePairs?.[0]?.Value ?? '');
            if (sourceValue) serverAssigned.add(`${depNode.EntityName}::${sourceValue}`);
        }
    }

    for (const depNode of createNodes) {
        if (KeyStrategyFor(depNode.EntityInfo) === 'derived') {
            assignDerivedNodeKey(depNode, keyMap, serverAssigned, { targetKeys, unchangedKeyNodes });
        }
    }
    return { keyMap, targetKeys, unchangedKeyNodes };
}

function collectRetargetOverrides(
    retarget: CloneRequestOptions['Retarget'],
    entityName: string,
    rootConfig: IEntityCloneConfiguration | null,
    warnings: CloneWarning[]
): Record<string, unknown> {
    const retargetable = new Set((rootConfig?.UI?.RetargetFields ?? []).map((f) => f.toLowerCase()));
    const overrides: Record<string, unknown> = {};
    for (const r of retarget ?? []) {
        if (r.EntityName === entityName && retargetable.has(r.Field.toLowerCase())) {
            overrides[r.Field] = r.Value;
        } else {
            warnings.push({
                Code: 'OPTION_OVERRIDE_IGNORED',
                Severity: 'Warning',
                Field: r.Field,
                Message: `Retarget of '${r.EntityName}.${r.Field}' was ignored: the entity's clone configuration doesn't offer that field for retargeting.`,
            });
        }
    }
    return overrides;
}

function createNamingSelector(
    rootConfig: IEntityCloneConfiguration | null,
    request: RecordCloneRequest,
    contextUser: UserInfo
): (depNode: DependencyNode) => NameTemplateOptions {
    const requestNaming = ['fields', 'all'].includes(rootConfig?.UserEditable ?? 'all');
    const reqNaming = requestNaming ? request.Options : undefined;
    const rootOptions: NameTemplateOptions = {
        Template: reqNaming?.Naming?.Template || reqNaming?.NamingTemplate || rootConfig?.Naming?.Template,
        Strategy: reqNaming?.Naming?.Strategy || reqNaming?.NamingStrategy || rootConfig?.Naming?.Strategy || 'suffix',
        Context: { UserName: contextUser.Name },
    };

    return (depNode: DependencyNode): NameTemplateOptions => {
        if (depNode.Depth === 0) return rootOptions;
        const descNaming = BagEntry(rootConfig?.Descendants, depNode.EntityName)?.Naming;
        const entNaming = depNode.EntityInfo.CloneConfig?.Naming;
        const template = descNaming?.Template || entNaming?.Template;
        return { Template: template, Strategy: descNaming?.Strategy || entNaming?.Strategy || (template ? 'suffix' : 'none'), Context: { UserName: contextUser.Name } };
    };
}

function mergeArrayItems<T>(a?: T[], b?: T[]): T[] | undefined {
    const merged = [...(a ?? []), ...(b ?? [])];
    return merged.length > 0 ? merged : undefined;
}

function buildNodeFieldRules(
    entInfo: EntityInfo,
    rootConfig: IEntityCloneConfiguration | null,
    isRoot: boolean
): CloneFieldMappingContext['FieldRules'] | undefined {
    const entConfig = entInfo.CloneConfig ?? null;
    const descConfig = !isRoot ? BagEntry(rootConfig?.Descendants, entInfo.Name) : undefined;
    const entFields = entConfig?.Fields;
    const descFields = descConfig?.Fields;
    const resetObj = { ...(entFields?.Reset ?? {}), ...(descFields?.Reset ?? {}) };

    const rulesObj: NonNullable<CloneFieldMappingContext['FieldRules']> = {
        Exclude: mergeArrayItems(entFields?.Exclude, descFields?.Exclude),
        Reset: Object.keys(resetObj).length > 0 ? resetObj : undefined,
        Ownership: mergeArrayItems(
            entFields?.Ownership || (entConfig as OwnershipConfigShape | null)?.Ownership,
            descFields?.Ownership || (descConfig as OwnershipConfigShape | undefined)?.Ownership
        ),
        ServerAllocated: mergeArrayItems(entFields?.ServerAllocated, descFields?.ServerAllocated),
        PromptFor: mergeArrayItems(entFields?.PromptFor, descFields?.PromptFor),
        Rules: (descFields?.Rules ?? entFields?.Rules) as NonNullable<CloneFieldMappingContext['FieldRules']>['Rules'],
        JsonRemap: mergeArrayItems(entFields?.JsonRemap, descFields?.JsonRemap),
    };

    return Object.values(rulesObj).some((v) => v !== undefined) ? rulesObj : undefined;
}

function nodeDisplayName(depNode: DependencyNode): string {
    const raw = depNode.RecordData?.[depNode.EntityInfo.NameField?.Name || 'Name'];
    return (raw ? String(raw) : null) || depNode.EntityName;
}

function checkCreateNodeGuards(depNode: DependencyNode, viaEdge: ClonePlanEdge | null, ctx: NodeMappingContext): boolean {
    const initialWarnings = ctx.warnings.length;
    const nodeKey = `${depNode.EntityName}::${depNode.RecordID}`;
    const entInfo = depNode.EntityInfo;

    if (!entInfo.GetUserPermisions(ctx.contextUser).CanCreate) {
        ctx.warnings.push({
            Code: 'NO_CREATE_PERMISSION',
            Severity: 'Error',
            NodeKey: nodeKey,
            Message: `User lacks CanCreate permission on entity '${depNode.EntityName}'.`,
        });
    }

    if (depNode.Depth > 0) {
        const nodeAuth = ctx.authorizer.CanCloneEntity(entInfo, ctx.contextUser);
        if (!nodeAuth.Granted) {
            ctx.warnings.push({
                Code: 'FORBIDDEN',
                Severity: 'Error',
                NodeKey: nodeKey,
                Message: `Copying '${depNode.EntityName}' rows requires the '${nodeAuth.Name}' authorization. Set that relationship to Reference or Skip, or ask for the authorization.`,
            });
        }
    }

    if (ctx.unchangedKeyNodes.has(nodeKey)) {
        ctx.warnings.push({
            Code: 'TARGET_KEY_UNCHANGED',
            Severity: 'Error',
            NodeKey: nodeKey,
            Message: `A copy of this '${depNode.EntityName}' row would keep the same primary key (${entInfo.PrimaryKeys.map((k) => k.Name).join(', ')}), because none of its key columns point at a record being cloned. Skip that relationship, or clone it from a parent whose key it contains.`,
        });
    }

    const disc = depNode.DiscoveringEdge;
    if (disc && (disc.Kind === 'IsASubtype' || disc.Kind === 'Embedded') && viaEdge?.Policy === 'Deep') {
        ctx.warnings.push({
            Code: 'EDGE_KIND_UNSUPPORTED',
            Severity: 'Error',
            NodeKey: nodeKey,
            Message: `Copying ${disc.Kind === 'IsASubtype' ? 'IS-A subtype' : 'embedded'} rows ('${depNode.EntityName}') isn't supported yet. Set Subtypes to exclude, or that relationship to Reference or Skip.`,
        });
    }

    return ctx.warnings.length > initialWarnings;
}

function isBlankPromptValue(value: unknown): boolean {
    return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function collectMappingWarnings(
    depNode: DependencyNode,
    fieldMappingResult: CloneFieldMappingResult,
    ctx: NodeMappingContext
): boolean {
    const nodeKey = `${depNode.EntityName}::${depNode.RecordID}`;
    let planBlocked = false;

    if (depNode.Depth === 0) {
        const prompted = ctx.request.PromptedValues ?? ctx.request.Options?.PromptedValues ?? {};
        for (const field of ctx.rootConfig?.Fields?.PromptFor ?? []) {
            if (!isBlankPromptValue(prompted[field])) continue;
            ctx.warnings.push({
                Code: 'UNIQUE_PROMPT_REQUIRED',
                Severity: 'Error',
                NodeKey: nodeKey,
                Field: field,
                Message: `Enter a value for '${field}': the copy can't reuse the source's.`,
            });
            planBlocked = true;
        }
    }

    for (const field of fieldMappingResult.NamingFailures) {
        ctx.warnings.push({
            Code: 'NAME_UNAVAILABLE',
            Severity: 'Error',
            NodeKey: nodeKey,
            Field: field,
            Message: `No free value for '${field}' fits the column: every candidate is taken or too long. Enter a name, or clear an existing copy.`,
        });
        planBlocked = true;
    }

    for (const ignored of fieldMappingResult.IgnoredRequestValues) {
        ctx.warnings.push({
            Code: 'OPTION_OVERRIDE_IGNORED',
            Severity: 'Warning',
            NodeKey: nodeKey,
            Field: ignored.Field,
            Message: `${ignored.Kind === 'Prompt' ? 'Prompted value' : 'Override'} for '${ignored.Field}' was ignored: ${ignored.Reason}.`,
        });
    }

    return planBlocked;
}

function mapCreatePlanNode(
    depNode: DependencyNode,
    viaEdge: ClonePlanEdge | null,
    ctx: NodeMappingContext
): { planNode: ClonePlanNode; plannedNode: PlannedRecordNode; planBlocked: boolean } {
    const nodeKey = `${depNode.EntityName}::${depNode.RecordID}`;
    const entInfo = depNode.EntityInfo;
    const isRoot = depNode.Depth === 0;
    const nodeBlocked = checkCreateNodeGuards(depNode, viaEdge, ctx);

    const fieldMappingResult = MapFieldsForClone({
        EntityName: depNode.EntityName,
        Fields: FieldMetaFromEntity(entInfo),
        SourceRecord: depNode.RecordData,
        CurrentUserId: ctx.contextUser.ID,
        KeyMap: ctx.keyMap,
        NamingOptions: {
            ...ctx.namingFor(depNode),
            UserName: ctx.contextUser.Name,
            ExistingNamesByField: ctx.existingNames.get(depNode.EntityName),
        },
        FieldRules: buildNodeFieldRules(entInfo, ctx.rootConfig, isRoot),
        RequestOverrides: isRoot ? { ...(ctx.request.FieldOverrides ?? ctx.request.Options?.FieldOverrides ?? {}), ...ctx.retargetOverrides } : undefined,
        PromptedValues: isRoot ? (ctx.request.PromptedValues ?? ctx.request.Options?.PromptedValues) : undefined,
        RequestFieldsEditable: ['fields', 'all'].includes(ctx.rootConfig?.UserEditable ?? 'all'),
        FLS: fieldLevelDenials(entInfo, ctx.contextUser),
        IsRoot: isRoot,
        HierarchyParentField: entInfo.Fields.find((f) => f.IsHierarchy)?.Name,
        NewParentKey: isRoot ? ctx.request.Options?.NewParentKey : undefined,
    });

    const parentKey = depNode.DiscoveringEdge ? depNode.DiscoveringEdge.FromKey : null;
    const mappingBlocked = collectMappingWarnings(depNode, fieldMappingResult, ctx);

    return {
        planNode: {
            Key: nodeKey,
            NodeKey: nodeKey,
            EntityName: depNode.EntityName,
            SourceKey: depNode.RecordID,
            TargetKey: ctx.targetKeys.get(nodeKey) ?? null,
            Action: nodeBlocked ? 'Blocked' : 'Create',
            Reason: nodeBlocked ? 'Permission error' : 'Clone record',
            Depth: depNode.Depth,
            ParentKey: parentKey,
            Via: viaEdge,
            DisplayName: nodeDisplayName(depNode),
            FieldChanges: fieldMappingResult.FieldChanges,
            Warnings: [],
            Route: isRoot ? 'RootSave' : 'Collection',
        },
        plannedNode: { NodeKey: nodeKey, EntityName: depNode.EntityName, ParentKey: parentKey, Values: fieldMappingResult.MappedValues },
        planBlocked: nodeBlocked || mappingBlocked,
    };
}

function mapPlanNodes(
    flatGraphNodes: DependencyNode[],
    referenceNodeKeys: Set<string>,
    edges: ClonePlanEdge[],
    ctx: NodeMappingContext
): { nodes: ClonePlanNode[]; plannedNodes: PlannedRecordNode[]; blocked: boolean } {
    const nodes: ClonePlanNode[] = [];
    const plannedNodes: PlannedRecordNode[] = [];
    let blocked = false;

    for (const depNode of flatGraphNodes) {
        const nodeKey = `${depNode.EntityName}::${depNode.RecordID}`;
        const viaEdge = depNode.DiscoveringEdge ? findExactPlanEdge(edges, depNode.DiscoveringEdge) ?? null : null;
        if (referenceNodeKeys.has(nodeKey)) {
            nodes.push({
                Key: nodeKey,
                NodeKey: nodeKey,
                EntityName: depNode.EntityName,
                SourceKey: depNode.RecordID,
                TargetKey: null,
                Action: 'Reference',
                Reason: 'Referenced existing record',
                Depth: depNode.Depth,
                ParentKey: depNode.DiscoveringEdge ? depNode.DiscoveringEdge.FromKey : null,
                Via: viaEdge,
                DisplayName: nodeDisplayName(depNode),
                FieldChanges: [],
                Warnings: [],
                Route: 'Sidecar',
            });
            continue;
        }
        const mapped = mapCreatePlanNode(depNode, viaEdge, ctx);
        nodes.push(mapped.planNode);
        plannedNodes.push(mapped.plannedNode);
        if (mapped.planBlocked) blocked = true;
    }

    return { nodes, plannedNodes, blocked };
}

function entityUniqueKeys(entity: EntityInfo): UniqueKeyDefinition[] {
    const configured = entity.CloneConfig?.Fields?.UniqueKeys;
    if (configured && configured.length > 0) return [...configured];
    return (entity.UniqueKeySets ?? [])
        .filter((uk) => !uk.IsFiltered && uk.FieldNamesArray.length > 0)
        .map((uk) => ({ Fields: uk.FieldNamesArray, Scope: 'Global' as const }));
}

function reportIntraPlanCollisions(
    createNodes: DependencyNode[],
    plannedNodes: PlannedRecordNode[],
    warnings: CloneWarning[]
): boolean {
    const uniqueKeysByEntity: Record<string, UniqueKeyDefinition[]> = {};
    for (const depNode of createNodes) {
        if (!uniqueKeysByEntity[depNode.EntityName]) {
            uniqueKeysByEntity[depNode.EntityName] = entityUniqueKeys(depNode.EntityInfo);
        }
    }
    const collisions = DetectIntraPlanCollisions(plannedNodes, uniqueKeysByEntity);
    for (const col of collisions) {
        warnings.push({
            Code: 'INTRA_PLAN_COLLISION',
            Severity: 'Error',
            NodeKey: col.NodeKeyB,
            Message: `Intra-plan collision detected between '${col.NodeKeyA}' and '${col.NodeKeyB}' on unique fields: [${col.Fields.join(', ')}].`,
        });
    }
    return collisions.length > 0;
}

function summarizePlanCounts(nodes: ClonePlanNode[]): ClonePlan['Counts'] {
    const byEntity: Record<string, { Create: number; Reference: number; Skip: number }> = {};
    for (const n of nodes) {
        const counts = byEntity[n.EntityName] ?? (byEntity[n.EntityName] = { Create: 0, Reference: 0, Skip: 0 });
        if (n.Action === 'Create' || n.Action === 'Reference' || n.Action === 'Skip') counts[n.Action]++;
    }
    return { ByEntity: byEntity, Create: nodes.filter((n) => n.Action === 'Create').length, Total: nodes.length };
}

function collectRenamePrefixes(
    createNodes: DependencyNode[],
    namingFor: (node: DependencyNode) => NameTemplateOptions
): Map<string, PrefixBucket> {
    const prefixes = new Map<string, PrefixBucket>();
    for (const node of createNodes) {
        const naming = namingFor(node);
        for (const field of FieldMetaFromEntity(node.EntityInfo).filter(IsRenameField)) {
            const value = node.RecordData?.[field.Name];
            if (value == null || value === '') continue;
            const full = NameCollisionPrefix(String(value), { ...naming, MaxLength: field.MaxLength });
            if (!full) continue;
            const key = `${node.EntityName}\u0000${field.Name}`;
            const bucket = prefixes.get(key) ?? { entity: node.EntityName, field: field.Name, prefixes: new Set<string>() };
            bucket.prefixes.add(full.split(/[[\]%_\\]/)[0]);
            prefixes.set(key, bucket);
        }
    }
    return prefixes;
}

async function fetchTakenNamesForBucket(rv: RunView, bucket: PrefixBucket, contextUser: UserInfo): Promise<Set<string>> {
    const all = [...bucket.prefixes];
    const taken = new Set<string>();
    for (let i = 0; i < all.length; i += 50) {
        const filter = all
            .slice(i, i + 50)
            .map((p) => (p ? `${bucket.field} LIKE '${EscapeSQLString(p)}%'` : `${bucket.field} IS NOT NULL`))
            .join(' OR ');
        const res = await rv.RunView<Record<string, unknown>>(
            { EntityName: bucket.entity, Fields: [bucket.field], ExtraFilter: `(${filter})`, ResultType: 'simple', MaxRows: 5000 },
            contextUser
        );
        if (!res?.Success || !res.Results) continue;
        for (const row of res.Results) {
            if (row[bucket.field] != null) taken.add(String(row[bucket.field]));
        }
    }
    return taken;
}

function entryExcludeRows(
    bag: Record<string, { ExcludeRows?: ICloneRowExclusion[] }> | undefined,
    edge: NonNullable<DependencyNode['DiscoveringEdge']>,
    allowBareChildKey: boolean
): ICloneRowExclusion[] | undefined {
    return (
        (edge.Relationship?.ID ? BagEntry(bag, edge.Relationship.ID)?.ExcludeRows : undefined) ??
        BagEntry(bag, `${edge.TargetEntityName}.${edge.JoinField}`)?.ExcludeRows ??
        (allowBareChildKey ? BagEntry(bag, edge.TargetEntityName)?.ExcludeRows : undefined)
    );
}

function resolveExcludeRowRules(
    edge: NonNullable<DependencyNode['DiscoveringEdge']>,
    rootConfig: IEntityCloneConfiguration | null,
    rootEntityName: string,
    provider: IMetadataProvider
): ICloneRowExclusion[] | undefined {
    if (edge.Relationship?.CloneConfig?.ExcludeRows) return edge.Relationship.CloneConfig.ExcludeRows;
    const fromRoot = entryExcludeRows(rootConfig?.Relationships, edge, IsEdgeFromRoot(edge.SourceEntityName, rootEntityName));
    if (fromRoot || edge.SourceEntityName === rootEntityName) return fromRoot;
    return entryExcludeRows(provider.EntityByName(edge.SourceEntityName)?.CloneConfig?.Relationships, edge, true);
}

function emitRowExclusionWarnings(counts: Map<string, number>, warnings: CloneWarning[]): void {
    for (const [entityName, count] of counts) {
        warnings.push({
            Code: 'ROWS_EXCLUDED',
            Severity: 'Info',
            Message: `${count} ${entityName} row${count === 1 ? '' : 's'} left out by the configuration (per-person or per-device data).`,
        });
    }
}

/**
 * Computes deterministic clone plans for entity records, enforcing caps, authorizations,
 * unique key classification, field mappings, and canonical plan hashing.
 */
export class ClonePlanner {
    private _provider?: IMetadataProvider;

    /** Creates a ClonePlanner optionally bound to a specific metadata provider. */
    public constructor(options?: ClonePlannerOptions) {
        this._provider = options?.Provider;
    }

    protected get Provider(): IMetadataProvider {
        return this._provider ?? Metadata.Provider;
    }

    /**
     * Generates a fully calculated ClonePlan for the requested record.
     */
    public async Plan(request: RecordCloneRequest, contextUser: UserInfo): Promise<ClonePlan> {
        const md = this.Provider;
        const { entityName, sourceRecordKey, rootEntityInfo } = resolvePlanRequest(md, request);
        const warnings: CloneWarning[] = [];
        const rootConfig = rootEntityInfo.CloneConfig ?? null;
        const authorizer = new CloneAuthorizer(md);

        let planBlocked = validateRootCloneConfig(rootEntityInfo, rootConfig, md, warnings);
        const { preset, presetEdgeOverrides, resolved, edgeOverrides } = resolvePresetAndOptions(
            request,
            rootConfig,
            { md, authorizer, contextUser, entityName },
            warnings
        );
        const effectiveOptions = resolved.Options;

        if (checkRootEligibility(rootEntityInfo, rootConfig, { authorizer, contextUser }, warnings) || planBlocked) {
            return buildRefusedPlan(entityName, sourceRecordKey, effectiveOptions, warnings);
        }

        const key = parseSourceCompositeKey(rootEntityInfo, sourceRecordKey);
        const templateMode = Boolean(preset?.TemplateSourceField);
        if (templateMode && !(await this.isTemplateSource(rootEntityInfo, key, preset!.TemplateSourceField!, contextUser))) {
            warnings.push({
                Code: 'TEMPLATE_SOURCE_REQUIRED',
                Severity: 'Error',
                Field: preset!.TemplateSourceField,
                Message: `Preset '${preset!.Key}' copies a template, and this ${entityName} record is not one: its '${preset!.TemplateSourceField}' is not set.`,
            });
            return buildRefusedPlan(entityName, sourceRecordKey, effectiveOptions, warnings);
        }

        const edgeCtx: EdgeEvaluationContext = {
            md,
            entityName,
            rootConfig,
            presetEdgeOverrides,
            edgeOverrides,
            templateMode,
            maxDepth: effectiveOptions.MaxDepth,
            warnings,
            candidateEdges: [],
            excludedNodes: [],
        };

        const walker = new DependencyGraphWalker(md);
        const rootNode = await walker.WalkDependents(
            entityName,
            key,
            {
                MaxDepth: effectiveOptions.MaxDepth,
                RequireTrackRecordChanges: false,
                IncludeSubtypes: effectiveOptions.Subtypes === 'include',
                IncludeSoftLinks: effectiveOptions.SoftLinks === 'include',
                FollowHierarchies: effectiveOptions.Hierarchy === 'subtree',
                OnLoadFailure: (failure) => recordChildLoadFailure(warnings, failure),
                EdgePolicy: (candidate) => evaluateEdgePolicy(edgeCtx, candidate),
            },
            contextUser
        );

        if (!rootNode.RecordData || Object.keys(rootNode.RecordData).length === 0) {
            warnings.push({
                Code: 'SOURCE_NOT_FOUND',
                Severity: 'Error',
                Message: `The '${entityName}' record to clone wasn't found, or you can't read it.`,
            });
            return buildRefusedPlan(entityName, sourceRecordKey, effectiveOptions, warnings);
        }

        const flatGraphNodes = this.dropExcludedRows(walker.FlattenTopological(rootNode), rootConfig, entityName, { excludedNodes: edgeCtx.excludedNodes, warnings });
        const edges = buildConcreteEdges(flatGraphNodes, edgeCtx.candidateEdges);
        const referenceNodeKeys = findReferenceNodeKeys(flatGraphNodes, edges);
        const createNodes = flatGraphNodes.filter((n) => !referenceNodeKeys.has(`${n.EntityName}::${n.RecordID}`));

        if (createNodes.length > effectiveOptions.MaxRecords) {
            warnings.push({
                Code: 'CAP_EXCEEDED',
                Severity: 'Error',
                Message: `Clone plan creates ${createNodes.length} records, which exceeds the configured MaxRecords cap of ${effectiveOptions.MaxRecords}.`,
            });
            planBlocked = true;
        }

        const { keyMap, targetKeys, unchangedKeyNodes } = allocateTargetKeys(createNodes);
        const namingFor = createNamingSelector(rootConfig, request, contextUser);
        const existingNames = await this.loadExistingNames(createNodes, namingFor, contextUser);

        const mapped = mapPlanNodes(flatGraphNodes, referenceNodeKeys, edges, {
            rootConfig,
            request,
            contextUser,
            authorizer,
            keyMap,
            targetKeys,
            unchangedKeyNodes,
            retargetOverrides: collectRetargetOverrides(request.Options?.Retarget, entityName, rootConfig, warnings),
            existingNames,
            namingFor,
            warnings,
        });
        const hasCollisions = reportIntraPlanCollisions(createNodes, mapped.plannedNodes, warnings);
        const planHash = ComputeClonePlanHash({ Nodes: mapped.nodes, Edges: edges, Excluded: edgeCtx.excludedNodes });
        const rootConcat = key.ToConcatenatedString();

        return {
            PlanVersion: 1,
            Hash: planHash,
            PlanHash: planHash,
            Roots: [`${entityName}::${rootConcat}`],
            RootEntityName: entityName,
            RootSourceKey: rootConcat,
            RootTargetKey: targetKeys.get(`${entityName}::${rootConcat}`) ?? '',
            Nodes: mapped.nodes,
            Edges: edges,
            Excluded: edgeCtx.excludedNodes,
            Counts: summarizePlanCounts(mapped.nodes),
            Warnings: warnings,
            Blocked: planBlocked || mapped.blocked || hasCollisions,
            EffectiveOptions: effectiveOptions,
            Overrides: resolved.Overrides,
            Reason: request.Options?.Reason,
        };
    }

    private async isTemplateSource(entity: EntityInfo, key: CompositeKey, field: string, contextUser: UserInfo): Promise<boolean> {
        const res = await RunView.FromMetadataProvider(this.Provider).RunView<Record<string, unknown>>(
            { EntityName: entity.Name, Fields: [field], ExtraFilter: PrimaryKeyWhereClause(entity, key), ResultType: 'simple', MaxRows: 1, SkipTotalRowCount: true },
            contextUser
        );
        const value = res?.Success ? res.Results?.[0]?.[field] : undefined;
        return value === true || value === 1 || value === '1' || value === 'true';
    }

    private async loadExistingNames(
        createNodes: DependencyNode[],
        namingFor: (node: DependencyNode) => NameTemplateOptions,
        contextUser: UserInfo
    ): Promise<Map<string, Record<string, Set<string>>>> {
        const result = new Map<string, Record<string, Set<string>>>();
        const rv = RunView.FromMetadataProvider(this.Provider);
        for (const bucket of collectRenamePrefixes(createNodes, namingFor).values()) {
            const taken = await fetchTakenNamesForBucket(rv, bucket, contextUser);
            const entry = result.get(bucket.entity) ?? {};
            entry[bucket.field] = taken;
            result.set(bucket.entity, entry);
        }
        return result;
    }

    private dropExcludedRows(
        nodes: DependencyNode[],
        rootConfig: IEntityCloneConfiguration | null,
        rootEntityName: string,
        out: { excludedNodes: ExcludedNodeEntry[]; warnings: CloneWarning[] }
    ): DependencyNode[] {
        const dropped = new Set<string>();
        const counts = new Map<string, number>();
        const kept: DependencyNode[] = [];

        for (const node of nodes) {
            const edge = node.DiscoveringEdge;
            if (!edge) {
                kept.push(node);
                continue;
            }
            const matched = RowMatchesExclusion(node.RecordData ?? {}, resolveExcludeRowRules(edge, rootConfig, rootEntityName, this.Provider));
            if (!matched && !dropped.has(edge.FromKey)) {
                kept.push(node);
                continue;
            }
            dropped.add(`${node.EntityName}::${node.RecordID}`);
            out.excludedNodes.push({
                EntityName: node.EntityName,
                SourceKey: node.RecordID,
                Reason: matched ? `Row matches the relationship's ExcludeRows.` : 'Parent row was excluded.',
            });
            if (matched) counts.set(node.EntityName, (counts.get(node.EntityName) ?? 0) + 1);
        }

        emitRowExclusionWarnings(counts, out.warnings);
        return kept;
    }
}
