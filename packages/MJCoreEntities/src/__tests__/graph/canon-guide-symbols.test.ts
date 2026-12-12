/**
 * Guards `guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md` against documentation drift:
 * 1. Verifies every required Canon feature section is documented.
 * 2. Indexes TypeScript AST declarations (classes, interfaces, types, functions, constants,
 *    and class/interface members) across the Canon packages and asserts that every symbol,
 *    qualified `Owner.Member` reference, `SCREAMING_SNAKE_CASE` constant / result code,
 *    Record Process name, and relative file link named in the guide exists in the codebase.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../../../..');
const guidePath = path.join(repoRoot, 'guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md');

interface SymbolIndex {
    TopLevel: Set<string>;
    MembersByOwner: Map<string, Set<string>>;
    ParentsByOwner: Map<string, string[]>;
    AllMembers: Set<string>;
    StringLiterals: Set<string>;
}

const SOURCE_ROOTS = [
    'packages/MJCoreEntities/src',
    'packages/MJCoreEntitiesServer/src',
    'packages/ContentPipeline/base/src',
    'packages/ContentPipeline/engine/src',
    'packages/Actions/CoreActions/src',
    'packages/Actions/ContentAutotag/src',
    'packages/Actions/Engine/src',
    'packages/AI/Agents/src',
    'packages/AI/CorePlus/src',
    'packages/SearchEngine/src',
    'packages/MJCore/src',
    'packages/MJServer/src',
    'packages/Global/src',
    'packages/GenericDatabaseProvider/src',
];

const METADATA_FILES = [
    'metadata/record-processes/.graph-edge-maintenance.json',
    'metadata/graph-edge-types/.graph-edge-types.json',
    'metadata/graph-edge-type-endpoints/.graph-edge-type-endpoints.json',
    'metadata/actions/.find-graph-path.json',
    'metadata/actions/.get-graph-context.json',
    'metadata/actions/.propose-canon-domains.json',
    'metadata/audit-log-types/.canon-gap-alert-audit-types.json',
    'metadata/remote-operations/.remote-operations.json',
];

function collectTsFiles(dir: string, out: string[] = []): string[] {
    if (!existsSync(dir)) {
        return out;
    }
    for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules' || entry === 'dist' || entry === '__tests__') {
            continue;
        }
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) {
            collectTsFiles(full, out);
        } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.spec.ts')) {
            out.push(full);
        }
    }
    return out;
}

function addMember(membersByOwner: Map<string, Set<string>>, allMembers: Set<string>, owner: string, member: string): void {
    if (!owner || !member) {
        return;
    }
    let set = membersByOwner.get(owner);
    if (!set) {
        set = new Set<string>();
        membersByOwner.set(owner, set);
    }
    set.add(member);
    allMembers.add(member);
}

function memberNameText(name: ts.PropertyName | undefined): string | null {
    if (!name) {
        return null;
    }
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
        return name.text;
    }
    return null;
}

function buildSymbolIndex(): SymbolIndex {
    const topLevel = new Set<string>();
    const membersByOwner = new Map<string, Set<string>>();
    const parentsByOwner = new Map<string, string[]>();
    const allMembers = new Set<string>();
    const stringLiterals = new Set<string>();

    const recordHeritage = (owner: string, heritageClauses: ts.NodeArray<ts.HeritageClause> | undefined): void => {
        if (!heritageClauses) {
            return;
        }
        const parents = parentsByOwner.get(owner) ?? [];
        for (const clause of heritageClauses) {
            for (const typeRef of clause.types) {
                if (ts.isIdentifier(typeRef.expression)) {
                    parents.push(typeRef.expression.text);
                }
            }
        }
        if (parents.length > 0) {
            parentsByOwner.set(owner, parents);
        }
    };

    for (const rootRel of SOURCE_ROOTS) {
        for (const file of collectTsFiles(path.join(repoRoot, rootRel))) {
            const text = readFileSync(file, 'utf8');
            const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

            const visit = (node: ts.Node): void => {
                if (ts.isStringLiteralLike(node)) {
                    stringLiterals.add(node.text);
                }
                if (ts.isClassDeclaration(node) && node.name) {
                    const cls = node.name.text;
                    topLevel.add(cls);
                    recordHeritage(cls, node.heritageClauses);
                    for (const member of node.members) {
                        const mName = memberNameText(member.name);
                        if (mName) {
                            addMember(membersByOwner, allMembers, cls, mName);
                        }
                        if (ts.isConstructorDeclaration(member)) {
                            for (const param of member.parameters) {
                                if (param.modifiers?.length && ts.isIdentifier(param.name)) {
                                    addMember(membersByOwner, allMembers, cls, param.name.text);
                                }
                            }
                        }
                    }
                } else if (ts.isInterfaceDeclaration(node)) {
                    const iface = node.name.text;
                    topLevel.add(iface);
                    recordHeritage(iface, node.heritageClauses);
                    for (const member of node.members) {
                        const mName = memberNameText(member.name);
                        if (mName) {
                            addMember(membersByOwner, allMembers, iface, mName);
                        }
                    }
                } else if (ts.isTypeAliasDeclaration(node)) {
                    const tName = node.name.text;
                    topLevel.add(tName);
                    if (ts.isTypeLiteralNode(node.type)) {
                        for (const member of node.type.members) {
                            const mName = memberNameText(member.name);
                            if (mName) {
                                addMember(membersByOwner, allMembers, tName, mName);
                            }
                        }
                    }
                } else if (ts.isEnumDeclaration(node)) {
                    const eName = node.name.text;
                    topLevel.add(eName);
                    for (const member of node.members) {
                        const mName = memberNameText(member.name);
                        if (mName) {
                            addMember(membersByOwner, allMembers, eName, mName);
                        }
                    }
                } else if (ts.isFunctionDeclaration(node) && node.name) {
                    topLevel.add(node.name.text);
                } else if (ts.isVariableStatement(node) && ts.isSourceFile(node.parent)) {
                    for (const decl of node.declarationList.declarations) {
                        if (ts.isIdentifier(decl.name)) {
                            topLevel.add(decl.name.text);
                        }
                    }
                }
                ts.forEachChild(node, visit);
            };
            visit(sf);
        }
    }

    for (const metaRel of METADATA_FILES) {
        const full = path.join(repoRoot, metaRel);
        if (!existsSync(full)) {
            continue;
        }
        const parsed: unknown = JSON.parse(readFileSync(full, 'utf8'));
        collectJsonStrings(parsed, stringLiterals);
    }

    return {
        TopLevel: topLevel,
        MembersByOwner: membersByOwner,
        ParentsByOwner: parentsByOwner,
        AllMembers: allMembers,
        StringLiterals: stringLiterals,
    };
}

function ownerHasMember(index: SymbolIndex, owner: string, member: string, visited = new Set<string>()): boolean {
    if (visited.has(owner)) {
        return false;
    }
    visited.add(owner);
    if (index.MembersByOwner.get(owner)?.has(member)) {
        return true;
    }
    for (const parent of index.ParentsByOwner.get(owner) ?? []) {
        if (ownerHasMember(index, parent, member, visited)) {
            return true;
        }
    }
    return false;
}

function collectJsonStrings(value: unknown, out: Set<string>): void {
    if (typeof value === 'string') {
        out.add(value);
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            collectJsonStrings(item, out);
        }
        return;
    }
    if (value && typeof value === 'object') {
        for (const v of Object.values(value)) {
            collectJsonStrings(v, out);
        }
    }
}

/**
 * Strip fenced code blocks and return inline backtick spans from prose/tables.
 */
function extractInlineCodeSpans(markdown: string): string[] {
    const withoutFences = markdown.replace(/```[\s\S]*?```/g, '');
    const spans: string[] = [];
    for (const match of withoutFences.matchAll(/`([^`\n]+)`/g)) {
        spans.push(match[1].trim());
    }
    return spans;
}

/**
 * Extract TypeScript identifiers imported or invoked inside ```typescript code blocks.
 */
function extractTsCodeBlockSymbols(markdown: string): string[] {
    const found: string[] = [];
    for (const block of markdown.matchAll(/```typescript\n([\s\S]*?)```/g)) {
        const sf = ts.createSourceFile('guide-snippet.ts', block[1], ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        const visit = (node: ts.Node): void => {
            if (ts.isImportSpecifier(node)) {
                found.push(node.name.text);
            } else if (ts.isCallExpression(node)) {
                if (ts.isIdentifier(node.expression)) {
                    found.push(node.expression.text);
                } else if (ts.isPropertyAccessExpression(node.expression)) {
                    const text = node.expression.getText(sf);
                    const root = text.split('.')[0];
                    if (/^[A-Z]/.test(root)) {
                        found.push(text);
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return found;
}

/**
 * Known non-TypeScript dotted tokens in prose (table/config/entity/file expressions) that do
 * not represent a `ClassName.MemberName` API reference.
 */
const NON_TS_DOTTED_ROOTS = new Set([
    'Configuration',
    'GraphOverlay',
    'Artifacts',
    'Attributes',
    'ClosestSavedWorkflow',
    'ContentSource',
    'EntityField',
    'GraphConcept',
    'GraphConceptType',
    'GraphType',
    'ContentPipeline',
    'Graph',
    'TaskGraph',
    'RunActionParams',
    'AuditLog',
    'Provider',
]);

/**
 * Known non-symbol `SCREAMING_SNAKE_CASE` tokens (SQL identifiers / DB names / test IDs).
 */
const NON_TS_SCREAMING_SNAKE = new Set([
    'IS_A',
    'IT162',
    'SG1',
    'SG7',
    // Integration test and check IDs
    'IT201',
    'IT237',
    'DS4',
    'W1B_24',
]);

/**
 * Known symbol-like identifiers in the guide that refer to TS classes, interfaces, functions,
 * or constants that must exist in the indexed codebase.
 */
const SYMBOL_SHAPE_PATTERN =
    /^(?:[A-Z][a-z0-9]+(?:[A-Z][A-Za-z0-9]*)+|detect[A-Z][A-Za-z0-9]*|[A-Z][A-Z0-9_]{2,})$/;

const NON_TS_CAMEL_OR_PASCAL_TOKENS = new Set([
    // Entity/column/config/enum literals that match PascalCase compound shape
    'AllowStored',
    'AlternateBaseView',
    'AlternateBaseViews',
    'AudienceReaders',
    'AuthorityTier',
    'AuthorityTierID',
    'AutoMergeEligibility',
    'BoardPolicy',
    'BroaderThan',
    'ConceptID',
    'ConceptMatchThreshold',
    'ConceptTaxonomyMode',
    'ConceptType',
    'ConceptTypeID',
    'ConceptTypes',
    'ContentItemChunk',
    'ContentItemID',
    'ContentItems',
    'DefaultAuthorityTierID',
    'DefaultConceptTaxonomyMode',
    'DefaultGroundingMode',
    'DefaultWeight',
    'DefinedBy',
    'DepartmentPractice',
    'DescribedBy',
    'DetectContradictions',
    'DomainAdjustedVelocityRatio',
    'DriverClass',
    'DryRun',
    'EdgeCount',
    'EdgeType',
    'EdgeTypeID',
    'EdgeTypes',
    'EnableGraphOverlay',
    'EndpointNotFound',
    'EntityID',
    'EntityIDFieldName',
    'EntityName',
    'EntityNames',
    'EntityRecordDocumentID',
    'EntityRelationship',
    'ExceptionSpike',
    'ExecutiveSOP',
    'ExistingWorkflowDiscoveryGap',
    'EvolveExistingWorkflow',
    'FieldRules',
    'GovernedBy',
    'GraphID',
    'GraphMaxSectionConcurrency',
    'GraphName',
    'GraphOverlay',
    'GraphRAG',
    'GraphTypeID',
    'GroundingMode',
    'HasActiveSchedule',
    'HasAuthoritativeSource',
    'HopCount',
    'HotspotNodes',
    'HumanReview',
    'IconClass',
    'ImplementedBy',
    'IncludeProposed',
    'IncludeSpecifications',
    'InverseName',
    'IsActive',
    'IsCanon',
    'IsDirected',
    'IsTest',
    'LinksTo',
    'LoadMode',
    'MaxChars',
    'MaxNewConceptsPerRun',
    'MaxNodes',
    'MeasuredBy',
    'MemoryManagerAgent',
    'MentionedIn',
    'MinWeight',
    'NarrowerThan',
    'NoMatch',
    'NoPath',
    'NodeCount',
    'OnDemand',
    'OutcomeDrift',
    'ParentConceptName',
    'ParentID',
    'PermissionLevel',
    'PromoteToWorkflow',
    'PruneOrDeprecate',
    'QueryEntity',
    'RecordID',
    'RelationGraphNames',
    'RelatedTo',
    'RequiredBy',
    'RequiresMutation',
    'RoleID',
    'ScopeFilter',
    'ShadowBypassed',
    'SharesConceptWith',
    'SourcedFrom',
    'SourceEntity',
    'SourceEntityID',
    'SourceOf',
    'SourceRecordID',
    'SupersededBy',
    'SupersedeWithShadowCluster',
    'SynthesizerKey',
    'TaggedItem',
    'TargetEntity',
    'TargetEntityID',
    'TargetGraphType',
    'TargetRecordID',
    'TaskGraph',
    'TaskGraphNodeKind',
    'TaskGraphSpec',
    'UsageDecay',
    'UsageVelocityRatio',
    'UserID',
    'AbortSignal',
    'AmbiguousEndpoint',
    'AuthoritativeFor',
    'AdjustOrReExtract',
    'ContentPipelineStartup',
    'DependsOn',
    'GraphEdgeProvider',
    'GraphEdgeType',
    'GraphEdgeTypeEndpoint',
    'GraphPermission',
    // Evidence alignment status literals (ExtractionEvidence.Status)
    'NotFound',
    'NotProvided',
    'NotApplicable',
    // Graph stage configuration keys
    'GraphExtractionPasses',
    'GraphRejectUngroundedEvidence',
]);

describe('CANON_AND_SEMANTIC_GRAPHS_GUIDE.md symbol and feature coverage', () => {
    const guideText = readFileSync(guidePath, 'utf8');
    const index = buildSymbolIndex();

    it('contains dedicated sections for all core Canon governance and traversal features', () => {
        const requiredSections: Array<{ label: string; pattern: RegExp }> = [
            { label: 'Find Graph Path / Path Finding', pattern: /^#{2,3}\s+.*Path Finding.*Find Graph Path/m },
            { label: 'RenderCanonDocument', pattern: /^#{2,3}\s+.*RenderCanonDocument/m },
            { label: 'Approval Gate', pattern: /^#{2,3}\s+.*Approval Gate/m },
            { label: 'Ambiguity Codes (AMBIGUOUS_CONCEPT, NO_MATCH)', pattern: /^#{2,3}\s+.*AMBIGUOUS_CONCEPT.*NO_MATCH/m },
            { label: 'Redaction & Provenance Access Policies', pattern: /^#{2,3}\s+.*Redaction & Provenance Access Policies/m },
            { label: 'Artifact -> Concept Edge Direction Contract', pattern: /^#{2,3}\s+.*Artifact.*Concept Edge Direction Contract/m },
            { label: 'Edge Maintenance Record Processes', pattern: /^#{2,3}\s+.*Edge Maintenance Record Processes/m },
        ];
        for (const section of requiredSections) {
            expect(guideText, `missing guide section: ${section.label}`).toMatch(section.pattern);
        }
    });

    it('documents both post-upgrade edge-flip Record Processes matching metadata/record-processes/.graph-edge-maintenance.json', () => {
        const processes = JSON.parse(
            readFileSync(path.join(repoRoot, 'metadata/record-processes/.graph-edge-maintenance.json'), 'utf8'),
        ) as Array<{ fields: { Name: string }; primaryKey: { ID: string } }>;
        expect(processes).toHaveLength(2);
        for (const proc of processes) {
            expect(guideText, `guide must name Record Process '${proc.fields.Name}'`).toContain(proc.fields.Name);
            expect(guideText, `guide must include Record Process ID '${proc.primaryKey.ID}'`).toContain(proc.primaryKey.ID);
        }
    });

    it('resolves every relative file link in the guide to an existing file', () => {
        const guideDir = path.dirname(guidePath);
        const missingLinks: string[] = [];
        for (const match of guideText.matchAll(/\[[^\]]+\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)) {
            const target = match[1];
            if (target.startsWith('http://') || target.startsWith('https://')) {
                continue;
            }
            const resolved = path.resolve(guideDir, target);
            if (!existsSync(resolved)) {
                missingLinks.push(target);
            }
        }
        expect(missingLinks, `broken relative links in guide: ${missingLinks.join(', ')}`).toEqual([]);
    });

    it('verifies every qualified Class.Method / Class.Instance.Method reference in the guide exists in TypeScript', () => {
        const spans = [...extractInlineCodeSpans(guideText), ...extractTsCodeBlockSymbols(guideText)];
        const missing: string[] = [];
        const checked: string[] = [];

        for (const raw of spans) {
            // Strip call arguments like Class.Method(a, b) -> Class.Method
            const expr = raw.replace(/\(.*$/, '').trim();
            if (!/^[A-Z][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(expr)) {
                continue;
            }
            const parts = expr.split('.');
            const root = parts[0];
            if (NON_TS_DOTTED_ROOTS.has(root)) {
                continue;
            }
            // Skip file names like CanonGraphEngine.ts, CanonDocumentRenderer.test.ts, MJGraphConceptEntityServer.server.ts
            if (/(?:\.(?:test|spec|server|check))?\.(?:ts|js|mjs|json|sql|md|njk)$/.test(expr)) {
                continue;
            }
            // Remote operation keys like Graph.FindPath are verified against metadata/TS string literals
            if (expr === 'Graph.FindPath') {
                checked.push(expr);
                if (!index.StringLiterals.has(expr)) {
                    missing.push(expr);
                }
                continue;
            }

            checked.push(expr);
            if (!index.TopLevel.has(root)) {
                missing.push(`${expr} (missing owner '${root}')`);
                continue;
            }
            // For Class.Instance.Method, check Instance on Class (or base class) and Method across members;
            // for Class.Member, check Member on Class or its heritage chain.
            const member = parts[parts.length - 1];
            const hasOnOwnerOrInherited =
                ownerHasMember(index, root, member) ||
                (parts.includes('Instance') && ownerHasMember(index, root, 'Instance') && index.AllMembers.has(member));
            if (!hasOnOwnerOrInherited) {
                missing.push(`${expr} (missing member '${member}')`);
            }
        }

        expect(checked.length).toBeGreaterThanOrEqual(15);
        expect(missing, `non-existent qualified symbols in guide: ${missing.join('; ')}`).toEqual([]);
    });

    it('verifies every standalone TypeScript symbol and result/ambiguity code named in the guide exists in the codebase', () => {
        const spans = [...extractInlineCodeSpans(guideText), ...extractTsCodeBlockSymbols(guideText)];
        const missing: string[] = [];
        const checkedSymbols = new Set<string>();

        for (const raw of spans) {
            const candidate = raw.replace(/\(.*$/, '').trim();
            if (!SYMBOL_SHAPE_PATTERN.test(candidate)) {
                continue;
            }
            if (NON_TS_CAMEL_OR_PASCAL_TOKENS.has(candidate) || NON_TS_SCREAMING_SNAKE.has(candidate)) {
                continue;
            }
            checkedSymbols.add(candidate);

            if (/^[A-Z][A-Z0-9_]{2,}$/.test(candidate)) {
                const exists = index.TopLevel.has(candidate) || index.AllMembers.has(candidate) || index.StringLiterals.has(candidate);
                if (!exists) {
                    missing.push(candidate);
                }
            } else {
                const exists = index.TopLevel.has(candidate) || index.AllMembers.has(candidate);
                if (!exists) {
                    missing.push(candidate);
                }
            }
        }

        // Explicitly assert the key Slice 0.8 symbols and ambiguity codes were actually exercised
        for (const required of [
            'FindGraphPathAction',
            'GraphFindPathServerOperation',
            'GraphFindPathOperation',
            'RenderCanonDocumentMarkdown',
            'CanonDocumentOptions',
            'EvaluateGraphConceptApproval',
            'EvaluateGraphEdgeApproval',
            'ClassifyConceptMatches',
            'CONCEPT_AMBIGUITY_MARGIN',
            'AMBIGUOUS_CONCEPT',
            'NO_MATCH',
            'GraphAccessPolicyRegistry',
            'BaseGraphNodeAccessPolicy',
            'GraphConceptProvenancePolicy',
            'ContentItemProvenancePolicy',
            'ContentChunkProvenancePolicy',
            'NeutralGraphNodeLabel',
            'GraphEdgeEndpointAllows',
            'RunRecordProcessAction',
        ]) {
            expect(checkedSymbols, `expected guide to reference '${required}'`).toContain(required);
        }

        expect(missing, `guide symbols missing from codebase: ${missing.join(', ')}`).toEqual([]);
    });
});
