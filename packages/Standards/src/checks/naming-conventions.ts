/**
 * @fileoverview The naming-convention standard.
 *
 * Enforces the convention documented in the MJ repo's `.claude/rules/typescript-style.md`, which is
 * deliberately inverted from ordinary TypeScript style:
 *
 *   public class members        PascalCase      `public IsLoading`, `@Input() QueryId`
 *   exported types & members    PascalCase      interfaces, type literals, enums, classes
 *   exported functions & consts PascalCase      `export function EscapeSQLString()` (SCREAMING_SNAKE allowed for value constants)
 *   private class members       camelCase       `private destroy$`, `private _internalState`
 *   protected class members     camelCase       `protected buildPayload()` (inherited base-class contracts exempt)
 *   non-exported functions      camelCase       `function buildHelper()`, `const parseRow = () => ...`
 *
 * ## Why an AST and not a regex
 *
 * The rule keys off information only a parser has. Visibility is the obvious part — TypeScript's
 * default is *public*, so `foo()` with no modifier is a public member and must be PascalCase, which
 * no regex can tell from a local function. The exemptions matter even more: whether a member
 * implements or overrides a base contract depends on heritage clauses, whether it carries
 * `@HostListener` depends on decorators, and whether a `.tsx` function is a React component
 * depends on whether it renders JSX.
 *
 * Parsing is syntax-only and **streamed file-by-file** — Pass 1 collects class/interface heritage
 * and exported-symbol indexes one file at a time (without retaining ASTs or parent pointers), and
 * Pass 2 parses, checks, and immediately releases each `SourceFile`. Peak heap across ~9,200 files
 * stays under ~400 MB instead of holding ~9,200 ASTs simultaneously (~3.9 GB) and OOMing under
 * Node's default 4 GB heap.
 *
 * @module @memberjunction/standards
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type * as TSApi from 'typescript';
import type { CheckContext, CheckResult, Severity, StandardCheck, Violation } from '../types.js';
import { HasMarkerNear } from '../lib/markers.js';
import { FindPackageDirs, FindSourceFiles } from '../lib/walk.js';

type TypeScriptApi = typeof TSApi;

// ─────────────────────────────────────────────────────────────────────────────
// The parser, as an optional peer dependency
// ─────────────────────────────────────────────────────────────────────────────

let typeScriptLoad: Promise<TypeScriptApi | null> | undefined;

/**
 * Resolve `typescript`, or `null` if the host repo does not have it.
 *
 * A dynamic import under category 2 of the repo's dynamic-import rule — an **optional peer
 * dependency**, declared as such in this package's `package.json`.
 */
function loadTypeScript(): Promise<TypeScriptApi | null> {
    // dynamic-import: optional peer dependency (typescript) loaded lazily so repos without tsc skip cleanly
    typeScriptLoad ??= import('typescript')
        .then((mod) => ((mod as { default?: TypeScriptApi }).default ?? mod) as TypeScriptApi)
        .catch(() => null);
    return typeScriptLoad;
}

// ─────────────────────────────────────────────────────────────────────────────
// What gets read
// ─────────────────────────────────────────────────────────────────────────────

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'] as const;

/**
 * The parse mode for a file, by extension.
 *
 * A `.tsx` file parsed as plain TS silently misparses JSX tags as comparisons/assertions.
 */
function scriptKindFor(ts: TypeScriptApi, file: string): TSApi.ScriptKind {
    return file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

const SKIP_DIRS = new Set([
    'node_modules',
    'dist',
    'build',
    '.git',
    '.angular',
    'coverage',
    'generated',
    '.claude',
    '.turbo',
]);

const ALLOW_MARKER = 'case-violation-ok-legacy-back-compat';
const ALLOW_MARKER_WITH_REASON = /case-violation-ok-legacy-back-compat:\s*\S/;

const DECLARATION_FILE = /\.d\.[mc]?ts$/;
const TEST_FILE = /\.(test|spec)\.[mc]?tsx?$/;
const TEST_DIR = /[\\/]__tests__[\\/]/;

// ─────────────────────────────────────────────────────────────────────────────
// Name shapes
// ─────────────────────────────────────────────────────────────────────────────

/** `Foo`, `FooBar`, `HTTPClient` — an initial capital and nothing but letters and digits after. */
export function IsPascalCase(name: string): boolean {
    return /^[A-Z][A-Za-z0-9]*$/.test(name);
}

/**
 * `MAX_ROWS`, `PREFS_KEY`, `URL` — a constant, not a misnamed member.
 */
export function IsScreamingSnake(name: string): boolean {
    return (/^[A-Z][A-Z0-9_]*$/.test(name) && name.includes('_')) || /^[A-Z][A-Z0-9]{1,}$/.test(name);
}

/**
 * The PascalCase form of a name, for the "rename to …" half of a message.
 */
export function SuggestPascalCase(name: string): string {
    const parts = name.replace(/^[^A-Za-z0-9]+/, '').split(/[_-]+/).filter(Boolean);
    if (parts.length === 0) return name;
    return parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');
}

/** The camelCase form of a name, preserving any leading underscores. */
function suggestCamelCase(name: string): string {
    return name.replace(/^(_*)([A-Z])/, (_, u: string, c: string) => u + c.toLowerCase());
}

/** Is this name owned by a spec or framework that uses a `$` sigil? */
function isSigilName(name: string): boolean {
    return name.startsWith('$');
}

/**
 * `destroy$`, `_internalState` — the shape an internal (`private` / `protected` / non-exported) symbol must have.
 */
export function IsPrivateShaped(name: string): boolean {
    return /^_*[a-z$]/.test(name);
}

/**
 * Check for `// case-violation-ok-legacy-back-compat: <reason>` on `lineNumber` or the line directly above it.
 *
 * Requires a non-empty `: <reason>` after the marker, matching `global-provider-ok: <reason>`.
 */
function hasLegacyMarkerNear(lines: string[], lineNumber: number): boolean {
    if (!HasMarkerNear(lines, lineNumber, ALLOW_MARKER)) return false;
    const own = lines[lineNumber - 1] ?? '';
    const above = lineNumber >= 2 ? (lines[lineNumber - 2] ?? '') : '';
    return ALLOW_MARKER_WITH_REASON.test(own) || ALLOW_MARKER_WITH_REASON.test(above);
}

// ─────────────────────────────────────────────────────────────────────────────
// Framework contracts — names whose casing is not ours to choose
// ─────────────────────────────────────────────────────────────────────────────

/** `ngOnInit`, `ngOnDestroy`, `ngAfterViewInit`, … — Angular calls these by name. */
const ANGULAR_LIFECYCLE = /^ng[A-Z]/;

/** Members a JS runtime, the DOM, or a framework invokes by an exact lowercase name. */
const PLATFORM_CONTRACT = new Set([
    'toJSON', 'toString', 'valueOf',
    'writeValue', 'registerOnChange', 'registerOnTouched', 'setDisabledState', 'transform',
    'canActivate', 'intercept',
    'connectedCallback', 'disconnectedCallback', 'attributeChangedCallback', 'observedAttributes', 'render',
    'dispose',
    '_transform', '_flush', '_read', '_write', '_writev', '_final', '_destroy', '_construct',
]);

/** React lifecycle methods and statics invoked by exact name. */
const REACT_LIFECYCLE = new Set([
    'getDerivedStateFromError', 'getDerivedStateFromProps',
    'componentDidCatch', 'componentDidMount', 'componentDidUpdate', 'componentWillUnmount',
    'shouldComponentUpdate', 'getSnapshotBeforeUpdate',
    'componentWillMount', 'componentWillReceiveProps', 'componentWillUpdate',
    'UNSAFE_componentWillMount', 'UNSAFE_componentWillReceiveProps', 'UNSAFE_componentWillUpdate',
    'defaultProps', 'displayName', 'contextType', 'contextTypes', 'propTypes',
]);

/** oclif reads these off a `Command` subclass, and calls `run()` by name. */
const OCLIF_MEMBERS = new Set([
    'run', 'flags', 'args', 'description', 'examples', 'topic', 'aliases',
    'hidden', 'strict', 'usage', 'baseFlags', 'summary', 'enableJsonFlag',
]);

/** `Error` subclasses inherit these; renaming one breaks `instanceof` reporting. */
const ERROR_MEMBERS = new Set(['name', 'message', 'stack', 'cause']);

/** Decorators that let a framework bind a member under a name of its own choosing. */
const EXEMPT_MEMBER_DECORATORS = new Set(['HostListener', 'HostBinding']);

/** MJ's own generated system columns. Their casing comes from the database, not from style. */
const MJ_SYSTEM_PREFIX = '__mj_';

/**
 * Legacy PascalCase `protected` extension points declared on MJ framework base classes that
 * downstream repositories extend (where the base class lives in `node_modules/@memberjunction/*`
 * rather than in the repo itself). Checked ONLY when the class has an `extends` clause.
 */
const MJ_PROTECTED_BASE_CONTRACTS = new Set([
    'AdditionalLoading',
    'AllowRefresh',
    'AllowRefreshCheck',
    'Authorize',
    'Base',
    'BuildSavePlan',
    'CheckPermissionsOrSkipAll',
    'DefaultLogCategory',
    'DefaultModel',
    'DefaultPromptName',
    'DoCreateMeeting',
    'DoDecide',
    'DoDeleteMeeting',
    'DoGetMeetingOwner',
    'DoUpdateMeeting',
    'Domain',
    'EngineDefaultResultType',
    'GetCurrentUser',
    'GetDerivedStateCensus',
    'GetEndpointURL',
    'HandleIndividualBaseEntityEvent',
    'HandleIndividualEvent',
    'InternalExecute',
    'InternalExecuteQueryFromSpec',
    'InternalGetEntityRecordName',
    'InternalGetEntityRecordNames',
    'InternalRunAction',
    'InternalRunQueries',
    'InternalRunQuery',
    'InternalRunView',
    'InternalRunViews',
    'InternalSaveRecord',
    'Metadata',
    'NotifyDataChange',
    'Now',
    'OnInitialize',
    'OnOpen',
    'OnQueryParamsChanged',
    'ProviderName',
    'ProviderToUse',
    'Reconnect',
    'ResolveConfig',
    'SegmentCore',
    'SendRequest',
    'ServiceName',
    'SetProvider',
    'UpdateQueryParams',
    'ValidateCredential',
]);

/**
 * Every line that carries the NAME of a `@deprecated` declaration.
 *
 * NOTE: `ts.getJSDocTags` reads `node.jsDoc`, which requires `setParentNodes: true`.
 */
function deprecatedNameLines(ts: TypeScriptApi, source: TSApi.SourceFile): Set<number> {
    const lines = new Set<number>();
    const isDeprecated = (node: TSApi.Node): boolean => {
        try {
            return ts.getJSDocTags(node).some((tag) => tag.tagName.text === 'deprecated');
        } catch {
            return false;
        }
    };
    const visit = (node: TSApi.Node): void => {
        if (isDeprecated(node)) {
            if (ts.isVariableStatement(node)) {
                for (const declaration of node.declarationList.declarations) {
                    if (ts.isIdentifier(declaration.name)) lines.add(lineOf(source, declaration.name));
                }
            } else {
                const named = node as TSApi.Node & { name?: TSApi.Node };
                if (named.name && ts.isIdentifier(named.name)) lines.add(lineOf(source, named.name));
            }
        }
        ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);
    return lines;
}

// ─────────────────────────────────────────────────────────────────────────────
// Shapes used while walking
// ─────────────────────────────────────────────────────────────────────────────

interface Finding {
    Line: number;
    Message: string;
    DataShapeOwner?: string;
}

interface ClassContext {
    Extends: string[];
    Implements: string[];
    IsOclifCommand: boolean;
    IsErrorSubclass: boolean;
}

interface FileContext {
    Ts: TypeScriptApi;
    Source: TSApi.SourceFile;
    Lines: string[];
    Contract: ReadonlySet<string>;
    Implemented: ReadonlySet<string>;
    DeprecatedSuppressed: { Count: number };
    AllowedNames: ReadonlySet<string>;
    AllowedPrefixes: readonly string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Pass 1 — the inherited-contract index (streamed, zero AST retention)
// ─────────────────────────────────────────────────────────────────────────────

function forEachClass(ts: TypeScriptApi, source: TSApi.SourceFile, visit: (node: TSApi.ClassLikeDeclaration) => void): void {
    const walk = (node: TSApi.Node): void => {
        if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) visit(node);
        ts.forEachChild(node, walk);
    };
    ts.forEachChild(source, walk);
}

/** `Foo<Bar>` / `ns.Foo` → `Foo`. */
function heritageName(type: TSApi.ExpressionWithTypeArguments, source: TSApi.SourceFile): string {
    return type.expression.getText(source).replace(/<[\s\S]*$/, '').split('.').pop() ?? '';
}

function extendsNames(
    ts: TypeScriptApi,
    node: TSApi.ClassLikeDeclaration | TSApi.InterfaceDeclaration,
    source: TSApi.SourceFile,
): string[] {
    const names: string[] = [];
    for (const clause of node.heritageClauses ?? []) {
        if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
        for (const type of clause.types) names.push(heritageName(type, source));
    }
    return names;
}

function implementsNames(ts: TypeScriptApi, node: TSApi.ClassLikeDeclaration, source: TSApi.SourceFile): string[] {
    const names: string[] = [];
    for (const clause of node.heritageClauses ?? []) {
        if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue;
        for (const type of clause.types) names.push(heritageName(type, source));
    }
    return names;
}

/** Record class/interface member names into `membersByType`, merging across same-named declarations. */
function recordTypeMembers(
    ts: TypeScriptApi,
    membersByType: Map<string, Set<string>>,
    typeName: string,
    members: ReadonlyArray<{ name?: TSApi.Node }>,
): void {
    let set = membersByType.get(typeName);
    if (!set) {
        set = new Set<string>();
        membersByType.set(typeName, set);
    }
    for (const member of members) {
        if (member.name && ts.isIdentifier(member.name)) set.add(member.name.text);
    }
}

/** Collect `.d.ts` files inside `@memberjunction/*` and `@mj-biz-apps/*` in `node_modules` for external base-class lookup. */
function findExternalDeclarationFiles(repoRoot: string): string[] {
    const out: string[] = [];
    for (const scope of ['@memberjunction', '@mj-biz-apps']) {
        const scopeDir = join(repoRoot, 'node_modules', scope);
        if (!existsSync(scopeDir)) continue;
        let pkgs: string[];
        try {
            pkgs = readdirSync(scopeDir);
        } catch {
            continue;
        }
        for (const pkg of pkgs) {
            const distDir = join(scopeDir, pkg, 'dist');
            if (!existsSync(distDir)) continue;
            const walk = (dir: string): void => {
                let entries;
                try {
                    entries = readdirSync(dir, { withFileTypes: true });
                } catch {
                    return;
                }
                for (const entry of entries) {
                    const full = join(dir, entry.name);
                    if (entry.isDirectory()) walk(full);
                    else if (entry.isFile() && entry.name.endsWith('.d.ts')) out.push(full);
                }
            };
            walk(distDir);
        }
    }
    return out;
}

/**
 * Stream every source file once (without parent nodes or AST retention) to build the inherited-contract index.
 */
function buildIndexes(
    ts: TypeScriptApi,
    repoRoot: string,
    files: Iterable<string>,
): { Contract: Set<string>; Implemented: Set<string> } {
    const inherited = new Set<string>();
    const implemented = new Set<string>();
    const membersByType = new Map<string, Set<string>>();

    for (const file of files) {
        let text: string;
        try {
            text = readFileSync(file, 'utf8');
        } catch {
            continue;
        }
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, scriptKindFor(ts, file));
        forEachClass(ts, source, (node) => {
            for (const name of extendsNames(ts, node, source)) inherited.add(name);
            for (const name of implementsNames(ts, node, source)) {
                inherited.add(name);
                implemented.add(name);
            }
            if (node.name) recordTypeMembers(ts, membersByType, node.name.text, node.members);
        });
        for (const statement of source.statements) {
            if (!ts.isInterfaceDeclaration(statement)) continue;
            for (const name of extendsNames(ts, statement, source)) inherited.add(name);
            recordTypeMembers(ts, membersByType, statement.name.text, statement.members);
        }
    }

    // Resolve external base classes (e.g. BaseAction, BaseEngine, @mj-biz-apps/* bases) from installed .d.ts files
    const unresolvedInherited = new Set([...inherited].filter((name) => !membersByType.has(name)));
    if (unresolvedInherited.size > 0) {
        for (const dtsFile of findExternalDeclarationFiles(repoRoot)) {
            let text: string;
            try {
                text = readFileSync(dtsFile, 'utf8');
            } catch {
                continue;
            }
            const source = ts.createSourceFile(dtsFile, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
            forEachClass(ts, source, (node) => {
                if (!node.name || !unresolvedInherited.has(node.name.text)) return;
                recordTypeMembers(ts, membersByType, node.name.text, node.members);
                for (const parent of extendsNames(ts, node, source)) inherited.add(parent);
            });
            for (const statement of source.statements) {
                if (!ts.isInterfaceDeclaration(statement) || !unresolvedInherited.has(statement.name.text)) continue;
                recordTypeMembers(ts, membersByType, statement.name.text, statement.members);
            }
        }
    }

    const contract = new Set<string>();
    for (const [typeName, names] of membersByType) {
        if (!inherited.has(typeName)) continue;
        for (const name of names) contract.add(name);
    }
    return { Contract: contract, Implemented: implemented };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pass 2 — the rules
// ─────────────────────────────────────────────────────────────────────────────

function modifierKinds(ts: TypeScriptApi, node: TSApi.Node): TSApi.SyntaxKind[] {
    if (!ts.canHaveModifiers(node)) return [];
    return (ts.getModifiers(node) ?? []).map((m) => m.kind);
}

function decoratorNames(ts: TypeScriptApi, node: TSApi.Node, source: TSApi.SourceFile): string[] {
    if (!ts.canHaveDecorators(node)) return [];
    return (ts.getDecorators(node) ?? []).map((d) => d.expression.getText(source).replace(/[(<][\s\S]*$/, ''));
}

function lineOf(source: TSApi.SourceFile, node: TSApi.Node): number {
    return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function isRepoAllowed(name: string, context: FileContext): boolean {
    return context.AllowedNames.has(name) || context.AllowedPrefixes.some((p) => name.startsWith(p));
}

function isContractName(
    name: string,
    member: TSApi.ClassElement,
    classContext: ClassContext,
    context: FileContext,
): boolean {
    const { Ts: ts, Source: source } = context;
    if (ANGULAR_LIFECYCLE.test(name)) return true;
    if (PLATFORM_CONTRACT.has(name)) return true;
    if (REACT_LIFECYCLE.has(name)) return true;
    if (name.startsWith(MJ_SYSTEM_PREFIX)) return true;
    if (classContext.IsOclifCommand && OCLIF_MEMBERS.has(name)) return true;
    if (classContext.IsErrorSubclass && ERROR_MEMBERS.has(name)) return true;
    if (decoratorNames(ts, member, source).some((d) => EXEMPT_MEMBER_DECORATORS.has(d))) return true;
    if (isRepoAllowed(name, context)) return true;

    const kinds = modifierKinds(ts, member);
    if (kinds.includes(ts.SyntaxKind.OverrideKeyword)) return true;
    const hasHeritage = classContext.Extends.length > 0 || classContext.Implements.length > 0;
    if (hasHeritage && context.Contract.has(name)) return true;
    return classContext.Extends.length > 0 && MJ_PROTECTED_BASE_CONTRACTS.has(name);
}

function isNamedMember(ts: TypeScriptApi, member: TSApi.ClassElement): member is TSApi.ClassElement & { name: TSApi.Identifier } {
    if (ts.isConstructorDeclaration(member)) return false;
    return !!member.name && ts.isIdentifier(member.name);
}

/** Judge one class member. Returns a message, or `null` when it is fine or exempt. */
function checkMember(member: TSApi.ClassElement & { name: TSApi.Identifier }, classContext: ClassContext, context: FileContext): string | null {
    const ts = context.Ts;
    const kinds = modifierKinds(ts, member);
    const name = member.name.text;

    if (kinds.includes(ts.SyntaxKind.ProtectedKeyword)) {
        if (IsPrivateShaped(name) || IsScreamingSnake(name.replace(/^_+/, ''))) return null;
        if (isContractName(name, member, classContext, context)) return null;
        return `protected member "${name}" is PascalCase — protected members are camelCase; rename to "${suggestCamelCase(name)}"`;
    }

    if (kinds.includes(ts.SyntaxKind.PrivateKeyword)) {
        if (IsPrivateShaped(name) || IsScreamingSnake(name.replace(/^_+/, ''))) return null;
        if (isRepoAllowed(name, context)) return null;
        return `private member "${name}" is PascalCase — private members are camelCase; rename to "${suggestCamelCase(name)}"`;
    }

    if (IsPascalCase(name) || IsScreamingSnake(name) || isSigilName(name)) return null;
    if (isContractName(name, member, classContext, context)) return null;
    return `public member "${name}" is not PascalCase — rename to "${SuggestPascalCase(name)}"`;
}

/** Judge every member of one class. */
function checkClass(node: TSApi.ClassLikeDeclaration, context: FileContext): Finding[] {
    const ts = context.Ts;
    const extendsList = extendsNames(ts, node, context.Source);
    const classContext: ClassContext = {
        Extends: extendsList,
        Implements: implementsNames(ts, node, context.Source),
        IsOclifCommand: extendsList.some((e) => /Command$/.test(e)),
        IsErrorSubclass: extendsList.some((e) => /Error$/.test(e)),
    };

    const findings: Finding[] = [];
    const record = (node2: TSApi.Node, message: string | null): void => {
        if (!message) return;
        const line = lineOf(context.Source, node2);
        if (hasLegacyMarkerNear(context.Lines, line)) return;
        findings.push({ Line: line, Message: message });
    };

    for (const member of node.members) {
        if (ts.isConstructorDeclaration(member)) {
            findings.push(...checkParameterProperties(member, classContext, context));
            continue;
        }
        if (!isNamedMember(ts, member)) continue;
        record(member.name, checkMember(member, classContext, context));
    }
    return findings;
}

/**
 * Judge `constructor(public Foo: X, protected bar: Y, private baz: Z)`.
 */
function checkParameterProperties(
    constructorNode: TSApi.ConstructorDeclaration,
    classContext: ClassContext,
    context: FileContext,
): Finding[] {
    const ts = context.Ts;
    const findings: Finding[] = [];
    for (const parameter of constructorNode.parameters) {
        const kinds = modifierKinds(ts, parameter);
        if (kinds.length === 0) continue;
        if (!ts.isIdentifier(parameter.name)) continue;
        const name = parameter.name.text;

        let message: string | null = null;
        if (kinds.includes(ts.SyntaxKind.ProtectedKeyword)) {
            const hasHeritage = classContext.Extends.length > 0 || classContext.Implements.length > 0;
            const exempt =
                IsPrivateShaped(name) ||
                IsScreamingSnake(name.replace(/^_+/, '')) ||
                isRepoAllowed(name, context) ||
                kinds.includes(ts.SyntaxKind.OverrideKeyword) ||
                (hasHeritage && context.Contract.has(name)) ||
                (classContext.Extends.length > 0 && MJ_PROTECTED_BASE_CONTRACTS.has(name));
            if (!exempt) {
                message = `protected parameter property "${name}" is PascalCase — protected members are camelCase; rename to "${suggestCamelCase(name)}"`;
            }
        } else if (kinds.includes(ts.SyntaxKind.PrivateKeyword)) {
            if (!IsPrivateShaped(name) && !IsScreamingSnake(name.replace(/^_+/, '')) && !isRepoAllowed(name, context)) {
                message = `private parameter property "${name}" is PascalCase — private members are camelCase; rename to "${suggestCamelCase(name)}"`;
            }
        } else if (!IsPascalCase(name) && !IsScreamingSnake(name) && !isSigilName(name)) {
            const hasHeritage = classContext.Extends.length > 0 || classContext.Implements.length > 0;
            const exempt = isRepoAllowed(name, context) || (hasHeritage && context.Contract.has(name));
            if (!exempt) {
                message = `public parameter property "${name}" is not PascalCase — rename to "${SuggestPascalCase(name)}"`;
            }
        }
        if (!message) continue;
        const line = lineOf(context.Source, parameter.name);
        if (hasLegacyMarkerNear(context.Lines, line)) continue;
        findings.push({ Line: line, Message: message });
    }
    return findings;
}

/**
 * Judge the members of an exported interface, type literal, or enum.
 */
function checkTypeMembers(
    members: ReadonlyArray<TSApi.TypeElement | TSApi.EnumMember>,
    kindLabel: string,
    hasHeritage: boolean,
    context: FileContext,
    ownerName?: string,
): Finding[] {
    const ts = context.Ts;
    const findings: Finding[] = [];
    for (const member of members) {
        if (!member.name || !ts.isIdentifier(member.name)) continue;
        const name = member.name.text;
        if (IsPascalCase(name) || IsScreamingSnake(name) || isSigilName(name)) continue;
        if (name.startsWith(MJ_SYSTEM_PREFIX)) continue;
        if (PLATFORM_CONTRACT.has(name)) continue;
        if (isRepoAllowed(name, context)) continue;
        if (hasHeritage && context.Contract.has(name)) continue;
        const line = lineOf(context.Source, member.name);
        if (hasLegacyMarkerNear(context.Lines, line)) continue;
        const isDataShape = !ownerName || !context.Implemented.has(ownerName);
        findings.push({
            Line: line,
            Message: `exported ${kindLabel} member "${name}" is not PascalCase — rename to "${SuggestPascalCase(name)}"`,
            ...(isDataShape && ownerName ? { DataShapeOwner: ownerName } : {}),
        });
    }
    return findings;
}

function collectTypeLiterals(ts: TypeScriptApi, node: TSApi.Node): TSApi.TypeLiteralNode[] {
    const found: TSApi.TypeLiteralNode[] = [];
    const walk = (current: TSApi.Node): void => {
        if (ts.isTypeLiteralNode(current)) found.push(current);
        ts.forEachChild(current, walk);
    };
    walk(node);
    return found;
}

function checkExportList(statement: TSApi.ExportDeclaration, context: FileContext): Finding[] {
    const ts = context.Ts;
    if (statement.moduleSpecifier) return [];
    if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) return [];
    const findings: Finding[] = [];
    for (const element of statement.exportClause.elements) {
        const name = element.name.text;
        if (IsPascalCase(name) || IsScreamingSnake(name) || isSigilName(name) || isRepoAllowed(name, context)) continue;
        const line = lineOf(context.Source, element.name);
        if (hasLegacyMarkerNear(context.Lines, line)) continue;
        findings.push({
            Line: line,
            Message: `exported name "${name}" is not PascalCase — rename to "${SuggestPascalCase(name)}"`,
        });
    }
    return findings;
}

/** Collect local declaration names re-exported via `export { Foo }` or `export default Foo` in this file. */
function collectReexportedLocalNames(ts: TypeScriptApi, source: TSApi.SourceFile): Set<string> {
    const names = new Set<string>();
    for (const statement of source.statements) {
        if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
            for (const element of statement.exportClause.elements) {
                names.add((element.propertyName ?? element.name).text);
            }
        } else if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) {
            names.add(statement.expression.text);
        }
    }
    return names;
}

/** True when `node` contains JSX syntax inside a `.tsx` file — React requires JSX component names to be PascalCase. */
function isReactComponentInTsx(ts: TypeScriptApi, node: TSApi.Node, source: TSApi.SourceFile): boolean {
    if (!source.fileName.endsWith('.tsx')) return false;
    let found = false;
    const walk = (current: TSApi.Node): void => {
        if (found) return;
        if (ts.isJsxElement(current) || ts.isJsxSelfClosingElement(current) || ts.isJsxFragment(current)) {
            found = true;
            return;
        }
        ts.forEachChild(current, walk);
    };
    ts.forEachChild(node, walk);
    return found;
}

/** Judge one non-exported module-scope function declaration or function-valued variable binding. */
function checkNonExportedStatement(
    statement: TSApi.Statement,
    reexportedLocalNames: ReadonlySet<string>,
    context: FileContext,
): Finding[] {
    const ts = context.Ts;
    if (modifierKinds(ts, statement).includes(ts.SyntaxKind.ExportKeyword)) return [];
    const findings: Finding[] = [];
    const checkFnName = (node: TSApi.Identifier, bodyNode: TSApi.Node): void => {
        const name = node.text;
        if (reexportedLocalNames.has(name) || isSigilName(name) || isRepoAllowed(name, context)) return;
        if (IsPrivateShaped(name)) return;
        if (isReactComponentInTsx(ts, bodyNode, context.Source)) return;
        const line = lineOf(context.Source, node);
        if (hasLegacyMarkerNear(context.Lines, line)) return;
        findings.push({
            Line: line,
            Message: `non-exported function "${name}" is not camelCase — internal functions are camelCase; rename to "${suggestCamelCase(name)}"`,
        });
    };

    if (ts.isFunctionDeclaration(statement) && statement.name) {
        checkFnName(statement.name, statement);
    } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
            if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
            const init = declaration.initializer;
            if (!ts.isArrowFunction(init) && !ts.isFunctionExpression(init)) continue;
            checkFnName(declaration.name, init);
        }
    }
    return findings;
}

/** Judge one exported module-scope declaration. */
function checkExportedStatement(statement: TSApi.Statement, context: FileContext): Finding[] {
    const ts = context.Ts;
    if (ts.isExportDeclaration(statement)) return checkExportList(statement, context);
    if (!modifierKinds(ts, statement).includes(ts.SyntaxKind.ExportKeyword)) return [];
    const findings: Finding[] = [];
    const flag = (node: TSApi.Node, message: string): void => {
        const line = lineOf(context.Source, node);
        if (hasLegacyMarkerNear(context.Lines, line)) return;
        findings.push({ Line: line, Message: message });
    };
    const pascalize = SuggestPascalCase;

    if (ts.isFunctionDeclaration(statement) && statement.name && !IsPascalCase(statement.name.text)) {
        const name = statement.name.text;
        if (!isRepoAllowed(name, context) && !isSigilName(name)) {
            flag(statement.name, `exported function "${name}" is not PascalCase — rename to "${pascalize(name)}"`);
        }
    }

    const typeDeclaration =
        (ts.isClassDeclaration(statement) && 'class') ||
        (ts.isInterfaceDeclaration(statement) && 'interface') ||
        (ts.isTypeAliasDeclaration(statement) && 'type') ||
        (ts.isEnumDeclaration(statement) && 'enum');
    if (typeDeclaration && statement.name && ts.isIdentifier(statement.name) && !IsPascalCase(statement.name.text)) {
        const name = statement.name.text;
        if (!isRepoAllowed(name, context)) {
            flag(statement.name, `exported ${typeDeclaration} "${name}" is not PascalCase — rename to "${pascalize(name)}"`);
        }
    }

    // A legacy marker on the line above `export interface` / `export type` / `export enum` grandfathers all of its members.
    const typeHeaderExempt =
        (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement)) &&
        hasLegacyMarkerNear(context.Lines, lineOf(context.Source, statement));

    if (!typeHeaderExempt) {
        if (ts.isInterfaceDeclaration(statement)) {
            const hasHeritage = extendsNames(ts, statement, context.Source).length > 0;
            findings.push(...checkTypeMembers(statement.members, 'interface', hasHeritage, context, statement.name.text));
        }
        if (ts.isTypeAliasDeclaration(statement)) {
            for (const literal of collectTypeLiterals(ts, statement.type)) {
                findings.push(...checkTypeMembers(literal.members, 'type', false, context, statement.name.text));
            }
        }
        if (ts.isEnumDeclaration(statement)) {
            findings.push(...checkTypeMembers(statement.members, 'enum', false, context, statement.name.text));
        }
    }

    if (ts.isVariableStatement(statement)) {
        const keyword = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 ? 'const' : 'binding';
        for (const declaration of statement.declarationList.declarations) {
            if (!ts.isIdentifier(declaration.name)) continue;
            const name = declaration.name.text;
            if (isRepoAllowed(name, context)) continue;
            const initializer = declaration.initializer;
            const isFunction = !!initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer));
            if (isFunction) {
                if (!IsPascalCase(name)) {
                    flag(declaration.name, `exported function "${name}" is not PascalCase — rename to "${pascalize(name)}"`);
                }
            } else if (!IsPascalCase(name) && !IsScreamingSnake(name)) {
                flag(declaration.name, `exported ${keyword} "${name}" is neither PascalCase nor SCREAMING_SNAKE_CASE`);
            }
        }
    }

    return findings;
}

/** Judge one file. */
export function CheckSourceFile(context: FileContext): Finding[] {
    const findings: Finding[] = [];
    const reexportedLocalNames = collectReexportedLocalNames(context.Ts, context.Source);
    forEachClass(context.Ts, context.Source, (node) => findings.push(...checkClass(node, context)));
    for (const statement of context.Source.statements) {
        findings.push(...checkExportedStatement(statement, context));
        findings.push(...checkNonExportedStatement(statement, reexportedLocalNames, context));
    }

    const deprecated = deprecatedNameLines(context.Ts, context.Source);
    context.DeprecatedSuppressed.Count += findings.filter((f) => deprecated.has(f.Line)).length;
    return findings
        .filter((f) => !deprecated.has(f.Line))
        .filter((f) => !/rename to "([^"]+)"$/.test(f.Message) || !isNoOpSuggestion(f.Message))
        .sort((a, b) => a.Line - b.Line);
}

function isNoOpSuggestion(message: string): boolean {
    const declared = /^[^"]*"([^"]+)" is /.exec(message);
    if (!declared) return false;
    const suggested = /rename to "([^"]+)"$/.exec(message);
    return !!suggested && declared[1] === suggested[1];
}

// ─────────────────────────────────────────────────────────────────────────────
// What a package actually publishes
// ─────────────────────────────────────────────────────────────────────────────

function collectExportTargets(node: unknown, out: string[]): void {
    if (typeof node === 'string') {
        out.push(node);
        return;
    }
    if (Array.isArray(node)) {
        for (const item of node) collectExportTargets(item, out);
        return;
    }
    if (node && typeof node === 'object') {
        for (const value of Object.values(node as Record<string, unknown>)) collectExportTargets(value, out);
    }
}

function resolveEntrySources(packageDir: string): { Entries: string[]; Private: boolean } {
    let manifest: { main?: string; types?: string; typings?: string; private?: boolean; exports?: unknown };
    try {
        manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as typeof manifest;
    } catch {
        return { Entries: [], Private: false };
    }
    const isPrivate = manifest.private === true;
    const raw: string[] = [];
    for (const field of [manifest.types, manifest.typings, manifest.main]) {
        if (typeof field === 'string') raw.push(field);
    }
    collectExportTargets(manifest.exports, raw);

    const candidates = raw.map((field) =>
        field.replace(/^\.\//, '').replace(/^dist\//, 'src/').replace(/\.d\.ts$|\.js$/, '.ts'),
    );
    const entries: string[] = [];
    const seen = new Set<string>();
    const take = (candidate: string): void => {
        const full = join(packageDir, candidate);
        if (seen.has(full)) return;
        if (existsSync(full) && statSync(full).isFile()) {
            seen.add(full);
            entries.push(full);
        }
    };
    for (const candidate of candidates) take(candidate);
    if (entries.length === 0) {
        for (const fallback of ['src/index.ts', 'src/public-api.ts', 'src/public_api.ts', 'index.ts']) take(fallback);
    }
    return { Entries: entries, Private: isPrivate };
}

function resolveRelativeImport(fromFile: string, specifier: string): string | null {
    if (!specifier.startsWith('.')) return null;
    const base = resolve(dirname(fromFile), specifier).replace(/\.js$/, '');
    for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    return null;
}

/**
 * Every symbol name a package publishes, reached transitively from its entry points.
 * Parses entry/barrel files on demand without retaining ASTs in memory.
 */
function collectPublicSymbols(ts: TypeScriptApi, entryFiles: readonly string[]): Set<string> {
    const names = new Set<string>();
    const seen = new Set<string>();
    const queue = [...entryFiles];
    while (queue.length > 0) {
        const file = queue.shift() as string;
        if (seen.has(file)) continue;
        seen.add(file);
        let text: string;
        try {
            text = readFileSync(file, 'utf8');
        } catch {
            continue;
        }
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, scriptKindFor(ts, file));
        for (const statement of source.statements) {
            if (ts.isExportDeclaration(statement)) {
                const specifier =
                    statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
                        ? statement.moduleSpecifier.text
                        : null;
                if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
                    for (const element of statement.exportClause.elements) {
                        names.add(element.name.text);
                        if (element.propertyName) names.add(element.propertyName.text);
                    }
                } else if (!statement.exportClause && specifier) {
                    const target = resolveRelativeImport(file, specifier);
                    if (target) queue.push(target);
                }
                continue;
            }
            if (!modifierKinds(ts, statement).includes(ts.SyntaxKind.ExportKeyword)) continue;
            if (ts.isVariableStatement(statement)) {
                for (const declaration of statement.declarationList.declarations) {
                    if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
                }
            } else {
                const named = statement as TSApi.Statement & { name?: TSApi.Node };
                if (named.name && ts.isIdentifier(named.name)) names.add(named.name.text);
            }
        }
    }
    return names;
}

// ─────────────────────────────────────────────────────────────────────────────
// Options
// ─────────────────────────────────────────────────────────────────────────────

function stringArrayOption(options: CheckContext['Options'], key: string): string[] {
    const raw = options[key];
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === 'string');
}

function toPosix(path: string): string {
    return path.split('\\').join('/');
}

// ─────────────────────────────────────────────────────────────────────────────
// The check
// ─────────────────────────────────────────────────────────────────────────────

export const NamingConventionsCheck: StandardCheck = {
    Id: 'naming-conventions',
    Title: 'Public API surface is PascalCase; private/protected members and non-exported functions are camelCase',
    Since: '6.2.0',
    DefaultSeverity: 'warn',
    DocsUrl: 'https://github.com/MemberJunction/MJ/blob/next/guides/NAMING_CONVENTIONS_GUIDE.md',
    Description:
        'MJ inverts the usual TypeScript convention: public class members, exported types/members, and exported symbols are PascalCase; ' +
        'private members, protected members, and non-exported functions are camelCase (a leading underscore is fine on private/protected). ' +
        'Framework contracts — Angular lifecycle hooks, oclif command members, inherited base-class overrides, SCREAMING_SNAKE constants, ' +
        'and TSX React components — are exempt. Legacy declarations can be grandfathered with // case-violation-ok-legacy-back-compat: <reason>.',
    DefaultRoots: ['packages'],
    DefaultOptions: {
        enforceTypeMembers: false,
        includeTests: false,
        allowedNames: [] as string[],
        allowedPrefixes: [] as string[],
    },

    async Run(context: CheckContext): Promise<CheckResult> {
        const ts = await loadTypeScript();
        if (!ts) {
            return {
                Violations: [],
                Notes: ['typescript could not be resolved — naming-conventions skipped. Install it to enable this check.'],
            };
        }

        const includeTests = context.Options['includeTests'] === true;
        const enforceTypeMembers = context.Options['enforceTypeMembers'] === true;
        const allowedNames = new Set(stringArrayOption(context.Options, 'allowedNames'));
        const allowedPrefixes = stringArrayOption(context.Options, 'allowedPrefixes');

        const isExcludedFile = (file: string): boolean => {
            if (DECLARATION_FILE.test(file)) return true;
            if (includeTests) return false;
            return TEST_FILE.test(file) || TEST_DIR.test(toPosix(file));
        };

        const packages: Array<{ Dir: string; Rel: string; Files: string[]; Public: Set<string> | null; Private: boolean }> = [];
        for (const root of context.Roots) {
            for (const dir of FindPackageDirs(join(context.RepoRoot, root), { SkipDirs: SKIP_DIRS })) {
                const files = FindSourceFiles(dir, {
                    SkipDirs: SKIP_DIRS,
                    Extensions: SOURCE_EXTENSIONS,
                    Exclude: isExcludedFile,
                });
                if (files.length > 0) packages.push({ Dir: dir, Rel: toPosix(relative(context.RepoRoot, dir)), Files: files, Public: null, Private: false });
            }
        }

        const ownerByFile = new Map<string, string>();
        for (const pkg of packages) {
            for (const file of pkg.Files) {
                const current = ownerByFile.get(file);
                if (!current || pkg.Rel.length > current.length) ownerByFile.set(file, pkg.Rel);
            }
        }

        let packagesWithoutEntry = 0;
        for (const pkg of packages) {
            const { Entries, Private } = resolveEntrySources(pkg.Dir);
            pkg.Private = Private;
            if (Entries.length === 0) {
                if (!Private) packagesWithoutEntry++;
                continue;
            }
            pkg.Public = collectPublicSymbols(ts, Entries);
        }
        const packageByRel = new Map(packages.map((p) => [p.Rel, p]));

        // Pass 1: stream files to collect inherited contracts without retaining ASTs
        const { Contract, Implemented } = buildIndexes(ts, context.RepoRoot, ownerByFile.keys());
        const deprecatedSuppressed = { Count: 0 };

        const severityFor = (finding: Finding, pkgRel: string | undefined): Exclude<Severity, 'off'> => {
            if (!finding.DataShapeOwner || enforceTypeMembers) return 'error';
            const pkg = pkgRel ? packageByRel.get(pkgRel) : undefined;
            if (!pkg) return 'warn';
            if (pkg.Private) return 'error';
            if (pkg.Public === null) return 'warn';
            return pkg.Public.has(finding.DataShapeOwner) ? 'warn' : 'error';
        };

        // Pass 2: stream files one by one so SourceFile ASTs and Lines arrays are immediately GC-eligible
        const violations: Violation[] = [];
        let fileCount = 0;
        for (const [file, pkgRel] of ownerByFile.entries()) {
            let text: string;
            try {
                text = readFileSync(file, 'utf8');
            } catch {
                continue;
            }
            if (text.startsWith("/**\n * AUTO-COPIED FROM metadata/") || text.startsWith("/**\r\n * AUTO-COPIED FROM metadata/")) continue;
            fileCount++;
            // `setParentNodes: true` is required so `ts.getJSDocTags` can read `node.jsDoc` for `@deprecated`
            const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKindFor(ts, file));
            const lines = text.split('\n');
            const rel = toPosix(relative(context.RepoRoot, file));
            const findings = CheckSourceFile({
                Ts: ts,
                Source: source,
                Lines: lines,
                Contract,
                Implemented,
                DeprecatedSuppressed: deprecatedSuppressed,
                AllowedNames: allowedNames,
                AllowedPrefixes: allowedPrefixes,
            });
            for (const finding of findings) {
                violations.push({
                    File: rel,
                    Line: finding.Line,
                    Message: finding.Message,
                    ...(pkgRel ? { Package: pkgRel } : {}),
                    Severity: severityFor(finding, pkgRel),
                });
            }
        }

        return { Violations: violations, Notes: buildNotes(violations, fileCount, packages.length, packagesWithoutEntry, deprecatedSuppressed.Count) };
    },
};

function buildNotes(
    violations: ReadonlyArray<Violation>,
    fileCount: number,
    packageCount: number,
    packagesWithoutEntry: number,
    deprecatedSuppressed: number,
): string[] {
    const errors = violations.filter((v) => v.Severity === 'error');
    const warnings = violations.length - errors.length;
    const notes = [
        `${fileCount} file(s) in ${packageCount} package(s) scanned — ${errors.length} failing, ${warnings} reported`,
    ];
    if (warnings > 0) {
        notes.push(
            `${warnings} are members of exported data shapes: an interface has no runtime carrier, so there is no ` +
                'deprecated-stub form for them and no fix that keeps consumers compiling. Renaming them is a ' +
                'breaking change; "enforceTypeMembers" opts into that and is off by default.',
        );
    }
    if (deprecatedSuppressed > 0) {
        notes.push(`${deprecatedSuppressed} finding(s) suppressed by an @deprecated tag — back-compat stubs, working as intended.`);
    }
    if (packagesWithoutEntry > 0) {
        notes.push(`${packagesWithoutEntry} package(s) have no resolvable entry point; their data shapes are treated as published.`);
    }
    if (errors.length === 0) return notes;

    const byPackage = new Map<string, number>();
    for (const violation of errors) {
        const key = violation.Package ?? '(unattributed)';
        byPackage.set(key, (byPackage.get(key) ?? 0) + 1);
    }
    const ranked = [...byPackage.entries()].sort((a, b) => b[1] - a[1]);
    notes.push(`failing findings span ${ranked.length} package(s); the heaviest:`);
    for (const [name, count] of ranked.slice(0, PACKAGE_TABLE_LIMIT)) {
        notes.push(`  ${String(count).padStart(6)}  ${name}`);
    }
    if (ranked.length > PACKAGE_TABLE_LIMIT) {
        notes.push(`  … and ${ranked.length - PACKAGE_TABLE_LIMIT} more package(s)`);
    }
    return notes;
}

const PACKAGE_TABLE_LIMIT = 15;

export async function FindCleanPackages(repoRoot: string, roots: string[]): Promise<string[]> {
    const summary = await NamingConventionsCheck.Run({ RepoRoot: repoRoot, Roots: roots, Options: {} });
    const dirty = new Set<string>();
    for (const violation of summary.Violations) if (violation.Package) dirty.add(violation.Package);

    const ts = await loadTypeScript();
    if (!ts) return [];
    const clean: string[] = [];
    for (const root of roots) {
        for (const dir of FindPackageDirs(join(repoRoot, root), { SkipDirs: SKIP_DIRS })) {
            const rel = toPosix(relative(repoRoot, dir));
            const files = FindSourceFiles(dir, {
                SkipDirs: SKIP_DIRS,
                Extensions: SOURCE_EXTENSIONS,
                Exclude: (f) => DECLARATION_FILE.test(f) || TEST_FILE.test(f) || TEST_DIR.test(toPosix(f)),
            });
            if (files.length > 0 && !dirty.has(rel)) clean.push(rel);
        }
    }
    return clean.sort();
}
