import fs from 'fs';
import path from 'path';
import { mkdirSync } from 'fs';
import ts from 'typescript';
import {
    ComputeRemoteOperationContractFingerprint,
    ParseAllowedPrincipalClasses,
} from '@memberjunction/core';
import { MJRemoteOperationEntity } from '@memberjunction/core-entities';
import { ordinalCompare } from '@memberjunction/global';
import { logError } from './status_logging';

/**
 * Items imported into EVERY generated server Remote Operation file (`remote_operations.server.ts`)
 * that contains an AI/Default body, so an authored body can use them with no declaration — the RO
 * analog of the Generated-Actions "System Libraries" set. The generation prompt
 * (`remote-operation-generation.template.md`) advertises the same defaults, so the model never
 * declares them. All are exported by `@memberjunction/core`.
 */
export const DEFAULT_REMOTE_OP_LIBRARY_ITEMS: ReadonlyArray<string> = [
    'RunView',
    'Metadata',
    'RunQuery',
    'RemoteOperationError',
];

/**
 * Minimal entity descriptor shape needed to resolve a Remote Operation's schema.
 */
export interface RemoteOperationEntityDescriptor {
    Name: string;
    BaseTable?: string;
    CodeName?: string;
    SchemaName: string;
}

/**
 * Resolves the logical schema that an MJ: Remote Operations row belongs to.
 *
 * Precedence:
 * 1. An explicit SchemaName property if present on the entity object (forward compatibility).
 * 2. An entity in the entities list matching the OperationKey's namespace (authoritative entity declaration).
 * 3. An OpenApp schema matching the OperationKey's namespace (anchored heuristic).
 * 4. Fallback to mjCoreSchema ('__mj').
 */
export function ResolveRemoteOperationSchema(
    op: MJRemoteOperationEntity & { SchemaName?: string },
    entities: ReadonlyArray<RemoteOperationEntityDescriptor>,
    allSchemas: string[],
    mjCoreSchema: string = '__mj',
): string {
    // 1. Explicit SchemaName property if present
    if (op.SchemaName && typeof op.SchemaName === 'string' && op.SchemaName.trim().length > 0) {
        return op.SchemaName.trim();
    }

    // OperationKey is namespaced by convention: <Namespace>.<OperationName>
    const opKey = (op.OperationKey || '').trim();
    const keyParts = opKey.split('.');
    const namespace = (keyParts[0] || '').trim().toLowerCase();
    if (!namespace) {
        return mjCoreSchema;
    }

    // 2. Entity match: an entity row authoritatively declares its schema
    const entityMatch = entities.find((e) => {
        const bt = (e.BaseTable || '').trim().toLowerCase();
        const cn = (e.CodeName || '').trim().toLowerCase();
        const n = (e.Name || '').trim().toLowerCase();
        return (
            bt === namespace ||
            cn === namespace ||
            n === namespace ||
            n === `mj: ${namespace}` ||
            n.endsWith(`: ${namespace}`) ||
            n.endsWith(`: ${namespace}s`)
        );
    });
    if (entityMatch && entityMatch.SchemaName) {
        return entityMatch.SchemaName.trim();
    }

    // 3. Direct schema name match: anchored to exact namespace, '__mj_bizapps' + namespace, or suffix '_<namespace>'
    const schemaMatch = allSchemas.find((s) => {
        const sLower = s.trim().toLowerCase();
        return (
            sLower === namespace ||
            sLower === `__mj_bizapps${namespace}` ||
            sLower.endsWith(`_${namespace}`)
        );
    });
    if (schemaMatch && schemaMatch.trim().toLowerCase() !== mjCoreSchema.trim().toLowerCase()) {
        return schemaMatch.trim();
    }

    // 4. Fallback to core schema
    return mjCoreSchema;
}

/** @deprecated Use {@link ResolveRemoteOperationSchema}. */
export function resolveRemoteOperationSchema(
    op: MJRemoteOperationEntity & { SchemaName?: string },
    entities: ReadonlyArray<RemoteOperationEntityDescriptor>,
    allSchemas: string[],
    mjCoreSchema: string = '__mj',
): string {
    return ResolveRemoteOperationSchema(op, entities, allSchemas, mjCoreSchema);
}

/**
 * Generates strongly-typed Remote Operation bases and (when approved AI/Default bodies exist)
 * server-only execution subclasses:
 *
 *  - **`remote_operations.ts` (ALWAYS client-safe):** emits typed `BaseRemotableOperation<TInput, TOutput>`
 *    shells and shared I/O type definitions ONLY — never `@RegisterClass`, never `InternalExecute`, and
 *    never server-side library imports from `LibrariesObject`. Safe to export from browser/mobile packages.
 *  - **`remote_operations.server.ts` (ALWAYS emitted as a stable server-only entry point):** extends the
 *    generated shell from `./remote_operations.js`, decorates Active approved AI/Default rows with
 *    `@RegisterClass(BaseRemotableOperation, key)`, imports `DEFAULT_REMOTE_OP_LIBRARY_ITEMS` plus declared
 *    `LibrariesObject` packages and helper types, emits `InternalExecute`, and exports
 *    `LoadGeneratedRemoteOperationsServer()` so server bootstraps automatically register generated operations.
 *    Browser bundles never import or re-export this file.
 */
export class RemoteOperationGeneratorBase {
    /**
     * Resolves the logical schema that an operation belongs to.
     */
    public ResolveOperationSchema(
        op: MJRemoteOperationEntity & { SchemaName?: string },
        entities: ReadonlyArray<RemoteOperationEntityDescriptor>,
        allSchemas: string[],
        mjCoreSchema: string = '__mj',
    ): string {
        return ResolveRemoteOperationSchema(op, entities, allSchemas, mjCoreSchema);
    }

    /** @deprecated Use {@link ResolveOperationSchema}. */
    public resolveOperationSchema(
        op: MJRemoteOperationEntity & { SchemaName?: string },
        entities: ReadonlyArray<RemoteOperationEntityDescriptor>,
        allSchemas: string[],
        mjCoreSchema: string = '__mj',
    ): string {
        return this.ResolveOperationSchema(op, entities, allSchemas, mjCoreSchema);
    }

    /**
     * Emits client-safe `remote_operations.ts` into `directory`, plus `remote_operations.server.ts`
     * when one or more Active operations carry approved AI/Default server bodies.
     * @param remoteOps All `MJ: Remote Operations` rows (any status; non-Active rows are skipped).
     * @param directory The target output directory (resolved from the `RemoteOperations` output config).
     */
    public async GenerateRemoteOperations(remoteOps: MJRemoteOperationEntity[], directory: string): Promise<boolean> {
        try {
            const clientFilePath = path.join(directory, 'remote_operations.ts');
            const serverFilePath = path.join(directory, 'remote_operations.server.ts');

            // Emit shells for all Active rows AND for non-Active Manual rows (so toggling Status='Disabled'
            // on a metadata row referenced by a hand-authored server subclass never breaks TypeScript builds;
            // runtime dispatch still strictly enforces Status === 'Active'). Non-Active AI/Default rows are skipped.
            const candidateShellOps = remoteOps
                .filter((o) => o.Status === 'Active' || o.GenerationType === 'Manual')
                .sort((a, b) => ordinalCompare(a.OperationKey, b.OperationKey));

            // Skip operations whose InputTypeName/OutputTypeName are declared externally
            // (e.g. hand-authored in another package with no InputTypeDefinition/OutputTypeDefinition
            // in metadata) so remote_operations.ts never emits uncompilable references.
            const declaredNames = this.collectDeclaredTypeNames(candidateShellOps);
            const emittable = candidateShellOps.filter(
                (o) =>
                    this.hasGeneratedBody(o) ||
                    (this.isResolvableTypeReference(o.InputTypeName, declaredNames) &&
                        this.isResolvableTypeReference(o.OutputTypeName, declaredNames)),
            );

            const clientHeader = this.buildClientFileHeader();
            const typeDefs = this.collectTypeDefinitions(emittable);
            const clientShells = emittable.map((o) => this.GenerateSingleOperation(o)).join('\n');

            mkdirSync(directory, { recursive: true });
            fs.writeFileSync(clientFilePath, clientHeader + typeDefs + clientShells + '\n');

            const bodyOps = emittable.filter((o) => this.hasGeneratedBody(o));
            if (bodyOps.length > 0) {
                const serverHeader = this.buildServerFileHeader(bodyOps, declaredNames);
                const serverClasses = bodyOps.map((o) => this.GenerateSingleServerOperation(o)).join('\n');
                const anchor = this.buildServerLoadAnchor(bodyOps);
                fs.writeFileSync(serverFilePath, serverHeader + serverClasses + '\n' + anchor + '\n');
            } else {
                fs.writeFileSync(serverFilePath, this.buildEmptyServerFile());
            }
            return true;
        } catch (e) {
            logError('Error generating remote operations', e);
            return false;
        }
    }

    /** @deprecated Use {@link GenerateRemoteOperations}. */
    public async generateRemoteOperations(remoteOps: MJRemoteOperationEntity[], directory: string): Promise<boolean> {
        return this.GenerateRemoteOperations(remoteOps, directory);
    }

    /** True when the row is Active and carries an approved, generated server body. */
    protected hasGeneratedBody(op: MJRemoteOperationEntity): boolean {
        return (
            op.Status === 'Active' &&
            (op.GenerationType === 'AI' || op.GenerationType === 'Default') &&
            op.CodeApprovalStatus === 'Approved' &&
            !!op.Code &&
            op.Code.trim().length > 0
        );
    }

    /** Extracts every identifier referenced inside a generated TypeScript method body using the TS compiler API. */
    protected collectReferencedIdentifiers(code: string): Set<string> {
        const refs = new Set<string>();
        if (!code || !code.trim()) {
            return refs;
        }
        const wrapped = `async function __mjRemoteOpBody() {
${code}
}`;
        const sf = ts.createSourceFile('remote_op_body.ts', wrapped, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        const visit = (node: ts.Node): void => {
            if (ts.isIdentifier(node)) {
                refs.add(node.text);
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
        return refs;
    }

    /** Extracts every top-level exported declaration name from a TypeScript type-definition snippet via AST. */
    protected collectExportedDeclarationNames(typeDef: string): string[] {
        const names: string[] = [];
        if (!typeDef || !typeDef.trim()) {
            return names;
        }
        const sf = ts.createSourceFile('remote_op_types.ts', typeDef, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        for (const stmt of sf.statements) {
            const modifiers = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
            const isExported = Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
            if (!isExported) {
                continue;
            }
            if (
                (ts.isInterfaceDeclaration(stmt) ||
                    ts.isTypeAliasDeclaration(stmt) ||
                    ts.isEnumDeclaration(stmt) ||
                    ts.isClassDeclaration(stmt)) &&
                stmt.name
            ) {
                names.push(stmt.name.text);
            } else if (ts.isVariableStatement(stmt)) {
                for (const decl of stmt.declarationList.declarations) {
                    if (ts.isIdentifier(decl.name)) {
                        names.push(decl.name.text);
                    }
                }
            }
        }
        return names;
    }

    /**
     * Splits a definition block containing one or more top-level declarations (with their preceding comments)
     * so individual types/interfaces can be de-duplicated independently.
     */
    protected splitDeclarations(text: string): Array<{ name: string | null; content: string }> {
        const lines = text.split('\n');
        const decls: Array<{ name: string | null; content: string }> = [];
        let currentComment: string[] = [];
        let currentDecl: string[] = [];
        let currentName: string | null = null;
        let braceDepth = 0;
        let inComment = false;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const trimmed = line.trim();

            if (braceDepth === 0 && (trimmed.startsWith('/*') || inComment)) {
                if (currentDecl.length > 0) {
                    decls.push({ name: currentName, content: currentDecl.join('\n').trim() });
                    currentDecl = [];
                    currentName = null;
                }
                currentComment.push(line);
                if (trimmed.includes('*/')) {
                    inComment = false;
                } else {
                    inComment = true;
                }
                continue;
            }

            if (braceDepth === 0 && trimmed.startsWith('//')) {
                if (currentDecl.length > 0) {
                    decls.push({ name: currentName, content: currentDecl.join('\n').trim() });
                    currentDecl = [];
                    currentName = null;
                }
                currentComment.push(line);
                continue;
            }

            const match = braceDepth === 0 ? line.match(/^export\s+(?:type|interface|enum|class|const)\s+([A-Za-z0-9_$]+)/) : null;
            if (match) {
                if (currentDecl.length > 0) {
                    decls.push({ name: currentName, content: currentDecl.join('\n').trim() });
                    currentDecl = [];
                }
                currentName = match[1];
                if (currentComment.length > 0) {
                    currentDecl.push(...currentComment);
                    currentComment = [];
                }
                currentDecl.push(line);
            } else if (currentDecl.length > 0) {
                currentDecl.push(line);
            } else if (trimmed.length > 0) {
                currentDecl.push(...currentComment, line);
                currentComment = [];
            }

            let inBlock = false;
            let inQuote: string | null = null;
            for (let j = 0; j < line.length; j++) {
                const ch = line[j];
                const next = line[j + 1];
                if (!inBlock && !inQuote && ch === '/' && next === '/') break;
                if (!inBlock && !inQuote && ch === '/' && next === '*') { inBlock = true; j++; continue; }
                if (inBlock && ch === '*' && next === '/') { inBlock = false; j++; continue; }
                if (!inBlock) {
                    if (inQuote) {
                        if (ch === '\\') { j++; continue; }
                        if (ch === inQuote) inQuote = null;
                    } else {
                        if (ch === "'" || ch === '"' || ch === '`') inQuote = ch;
                        else if (ch === '{' || ch === '(') braceDepth++;
                        else if (ch === '}' || ch === ')') braceDepth = Math.max(0, braceDepth - 1);
                    }
                }
            }
        }

        if (currentDecl.length > 0) {
            decls.push({ name: currentName, content: currentDecl.join('\n').trim() });
        }
        return decls;
    }

    /** Collects every top-level exported type/interface/enum/class/const name declared by the batch. */
    protected collectDeclaredTypeNames(ops: MJRemoteOperationEntity[]): Set<string> {
        const names = new Set<string>();
        for (const op of ops) {
            for (const def of [op.InputTypeDefinition, op.OutputTypeDefinition]) {
                const trimmed = def?.trim();
                if (!trimmed) continue;
                for (const name of this.collectExportedDeclarationNames(trimmed)) {
                    names.add(name);
                }
                for (const decl of this.splitDeclarations(trimmed)) {
                    if (decl.name) names.add(decl.name);
                }
            }
        }
        return names;
    }

    /** True when a type name is empty, a built-in/inline TS type, or declared in this generated file. */
    protected isResolvableTypeReference(typeName: string | null | undefined, declaredNames: ReadonlySet<string>): boolean {
        const trimmed = typeName?.trim();
        if (!trimmed) return true;
        if (/[{<|&(]/.test(trimmed)) return true;
        const base = trimmed.replace(/\[\]$/, '').trim();
        const builtins = new Set(['unknown', 'void', 'any', 'never', 'string', 'number', 'boolean', 'object', 'null', 'undefined', 'bigint', 'symbol']);
        if (builtins.has(base)) return true;
        return declaredNames.has(base);
    }

    /**
     * Emits every distinct Input/Output type definition ONCE (de-duped by name and content), as a shared block above
     * the classes.
     */
    protected collectTypeDefinitions(ops: MJRemoteOperationEntity[]): string {
        const seenNames = new Set<string>();
        const seenContent = new Set<string>();
        const blocks: string[] = [];
        for (const op of ops) {
            for (const def of [op.InputTypeDefinition, op.OutputTypeDefinition]) {
                const trimmed = def?.trim();
                if (!trimmed) continue;

                const decls = this.splitDeclarations(trimmed);
                for (const decl of decls) {
                    if (decl.name) {
                        if (!seenNames.has(decl.name)) {
                            seenNames.add(decl.name);
                            seenContent.add(decl.content);
                            blocks.push(decl.content);
                        }
                    } else if (!seenContent.has(decl.content)) {
                        seenContent.add(decl.content);
                        blocks.push(decl.content);
                    }
                }
            }
        }
        return blocks.length ? blocks.join('\n\n') + '\n\n' : '';
    }

    /** Derives the TypeScript shell class name from the dotted key: `RecordProcess.RunNow` → `RecordProcessRunNowOperation`. */
    protected operationClassName(operationKey: string): string {
        return (
            operationKey
                .split('.')
                .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
                .join('') + 'Operation'
        );
    }

    /** Derives the TypeScript server subclass name from the dotted key: `Test.AI` → `TestAIServerOperation`. */
    protected operationServerClassName(operationKey: string): string {
        return (
            operationKey
                .split('.')
                .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
                .join('') + 'ServerOperation'
        );
    }

    /**
     * Header for the ALWAYS client-safe `remote_operations.ts` shell module.
     * Never imports server libraries, `@RegisterClass`, or generated bodies.
     */
    protected buildClientFileHeader(): string {
        return `/*************************************************
* GENERATED CODE - DO NOT MODIFY
* Generated by MemberJunction CodeGen — Remote Operation typed bases (client-safe shells)
*
* One typed base class per "MJ: Remote Operations" row (a subclass of BaseRemotableOperation),
* emitted from the operation's metadata: OperationKey, ExecutionMode, RequiredScope, governance
* Code Floor defaults, and the raw TypeScript Input/Output type definitions.
*
* This file NEVER contains server execution bodies or server-side library imports so it remains
* safe for browser and mobile bundles. Approved AI/Default bodies are emitted into the sibling
* server-only file \`remote_operations.server.ts\`.
**************************************************/
import { BaseRemotableOperation } from "@memberjunction/core";

`;
    }

    /**
     * Header for `remote_operations.server.ts`: imports server execution primitives, the shell bases
     * and I/O types from `./remote_operations`, {@link DEFAULT_REMOTE_OP_LIBRARY_ITEMS}, and every
     * declared library from each approved operation's `LibrariesObject`.
     */
    protected buildServerFileHeader(bodyOps: MJRemoteOperationEntity[], declaredNames: ReadonlySet<string>): string {
        const imports = new Map<string, Set<string>>();
        const add = (library: string | undefined | null, items: ReadonlyArray<string>): void => {
            if (!library) return;
            const set = imports.get(library) ?? new Set<string>();
            for (const item of items) {
                if (item) set.add(item);
            }
            imports.set(library, set);
        };

        add('@memberjunction/core', [
            'BaseRemotableOperation',
            'IMetadataProvider',
            'RemoteOpServerContext',
            'UserInfo',
            ...DEFAULT_REMOTE_OP_LIBRARY_ITEMS,
        ]);
        add('@memberjunction/global', ['RegisterClass']);

        const localImports = new Set<string>();
        for (const op of bodyOps) {
            localImports.add(this.operationClassName(op.OperationKey));
            for (const rawType of [op.InputTypeName, op.OutputTypeName]) {
                const base = rawType?.trim().replace(/\[\]$/, '').trim();
                if (base && declaredNames.has(base)) {
                    localImports.add(base);
                }
            }
            // Import any exported helper types declared alongside Input/Output or referenced inside op.Code.
            for (const refId of this.collectReferencedIdentifiers(op.Code ?? '')) {
                if (declaredNames.has(refId)) {
                    localImports.add(refId);
                }
            }
            for (const lib of op.LibrariesObject ?? []) {
                add(lib.Library, lib.ItemsUsed ?? []);
            }
        }

        const importLines = [...imports.entries()]
            .sort(([a], [b]) => (a === '@memberjunction/core' ? -1 : b === '@memberjunction/core' ? 1 : ordinalCompare(a, b)))
            .map(([library, items]) => `import { ${[...items].sort(ordinalCompare).join(', ')} } from "${library}";`);

        importLines.push(`import { ${[...localImports].sort(ordinalCompare).join(', ')} } from "./remote_operations.js";`);

        return `/*************************************************
* GENERATED CODE - DO NOT MODIFY
* Generated by MemberJunction CodeGen — Remote Operation server implementations (SERVER-ONLY)
*
* Registered server subclasses for approved GenerationType=AI/Default "MJ: Remote Operations" rows.
* Do NOT import or re-export this file from browser/client bundles.
**************************************************/
${importLines.join('\n')}

`;
    }

    /**
     * Emits one client-safe typed shell class (never includes `@RegisterClass` or `InternalExecute`).
     */
    public GenerateSingleOperation(op: MJRemoteOperationEntity): string {
        const className = this.operationClassName(op.OperationKey);
        const inputName = op.InputTypeName || 'unknown';
        const outputName = op.OutputTypeName || 'unknown';
        const banner =
            `// ============================================================\n` +
            `// ${op.OperationKey} — ${op.Name}\n` +
            `// ============================================================`;
        const jsdoc = ` * ${op.Name}${op.Description ? '\n * ' + op.Description.replace(/\n/g, '\n * ') : ''}`;
        const members = this.buildMembers(op);

        const bodyNote = this.hasGeneratedBody(op)
            ? `GenerationType=${op.GenerationType} — approved server body is emitted into remote_operations.server.ts (client-safe shell here).`
            : `GenerationType=${op.GenerationType} — the server body is supplied by a hand-authored subclass registered\n * under '${op.OperationKey}'. This generated base provides the typed contract only (client-safe).`;

        return `${banner}
/**
${jsdoc}
 * ${bodyNote}
 */
export class ${className} extends BaseRemotableOperation<${inputName}, ${outputName}> {
${members}
}
`;
    }

    /** Emits a minimal server-only anchor module when no approved AI/Default server bodies exist. */
    protected buildEmptyServerFile(): string {
        return `/*************************************************
* GENERATED CODE - DO NOT MODIFY
* Generated by MemberJunction CodeGen — Remote Operation server implementations (SERVER-ONLY)
*
* No Active, approved GenerationType=AI/Default server bodies were present during CodeGen.
* Server bootstraps import this stable entry point so approved generated operations auto-register.
**************************************************/
export function LoadGeneratedRemoteOperationsServer(): void {
    // Tree-shaking anchor; no generated server operations in this build.
}
`;
    }

    /** Emits a tree-shaking anchor referencing every emitted server subclass so `@RegisterClass` survives bundling. */
    protected buildServerLoadAnchor(bodyOps: MJRemoteOperationEntity[]): string {
        const refs = bodyOps
            .map((op) => `    void ${this.operationServerClassName(op.OperationKey)};`)
            .join('\n');
        return `/** Tree-shaking anchor imported by server bootstraps to retain generated @RegisterClass registrations. */
export function LoadGeneratedRemoteOperationsServer(): void {
${refs}
}`;
    }

    /**
     * Emits one server-only registered subclass extending the client-safe shell from `./remote_operations.js`.
     */
    public GenerateSingleServerOperation(op: MJRemoteOperationEntity): string {
        const shellClassName = this.operationClassName(op.OperationKey);
        const serverClassName = this.operationServerClassName(op.OperationKey);
        const inputName = op.InputTypeName || 'unknown';
        const outputName = op.OutputTypeName || 'unknown';
        const banner =
            `// ============================================================\n` +
            `// ${op.OperationKey} — ${op.Name} (Server Implementation)\n` +
            `// ============================================================`;
        const jsdoc = ` * ${op.Name}${op.Description ? '\n * ' + op.Description.replace(/\n/g, '\n * ') : ''}`;
        const body = (op.Code ?? '').trim().replace(/\n/g, '\n        ');

        return `${banner}
/**
${jsdoc}
 * GenerationType=${op.GenerationType} — server body emitted from approved Code.
 */
@RegisterClass(BaseRemotableOperation, ${JSON.stringify(op.OperationKey)})
export class ${serverClassName} extends ${shellClassName} {
    protected async InternalExecute(input: ${inputName}, provider: IMetadataProvider, user: UserInfo, context: RemoteOpServerContext): Promise<${outputName}> {
        ${body}
    }
}
`;
    }

    /** @deprecated Use {@link GenerateSingleOperation}. */
    public generateSingleOperation(op: MJRemoteOperationEntity): string {
        return this.GenerateSingleOperation(op);
    }

    /** The readonly members common to every operation shell, derived from metadata columns. */
    protected buildMembers(op: MJRemoteOperationEntity): string {
        const execMode = op.ExecutionMode === 'LongRunning' ? "'LongRunning'" : "'Sync'";
        const lines: string[] = [
            `    public readonly OperationKey = ${JSON.stringify(op.OperationKey)};`,
            `    public readonly ExecutionMode = ${execMode} as const;`,
        ];

        if (op.RequiredScope) {
            lines.push(`    public readonly RequiredScope = ${JSON.stringify(op.RequiredScope)};`);
        }

        lines.push(`    public readonly RequiresSystemUser = ${op.RequiresSystemUser ? 'true' : 'false'};`);

        if (op.ExposureTier && op.ExposureTier !== 'Internal') {
            lines.push(`    public readonly ExposureTier = ${JSON.stringify(op.ExposureTier)} as const;`);
        }
        if (op.SideEffectClass && op.SideEffectClass !== 'Write') {
            lines.push(`    public readonly SideEffectClass = ${JSON.stringify(op.SideEffectClass)} as const;`);
        }
        const principalClasses = ParseAllowedPrincipalClasses(op.AllowedPrincipalClasses);
        if (principalClasses && principalClasses.length > 0) {
            lines.push(`    public readonly AllowedPrincipalClasses = ${JSON.stringify(principalClasses)} as const;`);
        }
        if (typeof op.MaxCallsPerMinute === 'number' && op.MaxCallsPerMinute > 0) {
            lines.push(`    public readonly MaxCallsPerMinute = ${Math.floor(op.MaxCallsPerMinute)};`);
        }
        if (typeof op.MaxInputBytes === 'number' && op.MaxInputBytes > 0) {
            lines.push(`    public readonly MaxInputBytes = ${Math.floor(op.MaxInputBytes)};`);
        }
        if (typeof op.TimeoutMS === 'number' && op.TimeoutMS > 0) {
            lines.push(`    public readonly TimeoutMS = ${Math.floor(op.TimeoutMS)};`);
        }
        if (typeof op.MaxConcurrency === 'number' && op.MaxConcurrency > 0) {
            lines.push(`    public readonly MaxConcurrency = ${Math.floor(op.MaxConcurrency)};`);
        }
        if (op.DefaultAuditLevel && op.DefaultAuditLevel !== 'Errors') {
            lines.push(`    public readonly DefaultAuditLevel = ${JSON.stringify(op.DefaultAuditLevel)} as const;`);
        }

        const fingerprint = ComputeRemoteOperationContractFingerprint({
            OperationKey: op.OperationKey,
            ExecutionMode: op.ExecutionMode,
            InputTypeName: op.InputTypeName,
            InputTypeDefinition: op.InputTypeDefinition,
            InputTypeIsArray: op.InputTypeIsArray,
            OutputTypeName: op.OutputTypeName,
            OutputTypeDefinition: op.OutputTypeDefinition,
            OutputTypeIsArray: op.OutputTypeIsArray,
        });
        lines.push(`    public readonly ContractFingerprint = ${JSON.stringify(fingerprint)};`);

        return lines.join('\n');
    }
}
