import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import {
    buildASTSchema,
    coerceInputValue,
    parse,
    typeFromAST,
    validate,
    type GraphQLInputType,
    type GraphQLSchema,
    type DocumentNode,
} from 'graphql';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const MJSERVER_SRC = join(REPO_ROOT, 'packages/MJServer/src');
const CHECKS_DIR = join(REPO_ROOT, 'packages/TestingFramework/integration-test-suite/src/checks');

interface FieldDef {
    name: string;
    type: string;
}

interface ArgDef {
    name: string;
    type: string;
}

interface RootOpDef {
    kind: 'Query' | 'Mutation' | 'Subscription';
    name: string;
    args: ArgDef[];
    returnType: string;
}

interface ParsedSchemaDefs {
    objectTypes: Map<string, FieldDef[]>;
    inputTypes: Map<string, FieldDef[]>;
    rootOps: RootOpDef[];
}

function stripDecoratedType(expr: ts.Expression): string | null {
    if (ts.isArrowFunction(expr) && ts.isExpression(expr.body)) {
        return expr.body.getText().replace(/\s+/g, '');
    }
    return null;
}

function mapTsTypeToGraphQL(tsType: string, nullable: boolean): string {
    const clean = tsType.replace(/\s+/g, '').replace(/\|undefined/g, '').replace(/\|null/g, '');
    let gql: string;
    if (clean === 'string') gql = 'String';
    else if (clean === 'boolean') gql = 'Boolean';
    else if (clean === 'number') gql = 'Float';
    else if (clean === 'Date') gql = 'DateTime';
    else if (clean === 'ID') gql = 'ID';
    else if (clean === 'Int') gql = 'Int';
    else if (clean === 'Float') gql = 'Float';
    else if (clean === 'GraphQLJSONObject' || clean === 'Record<string,any>' || clean === 'Record<string,string>' || clean === 'Record<string,unknown>') gql = 'JSONObject';
    else if (clean === 'GraphQLJSON' || clean === 'unknown') gql = 'JSON';
    else if (clean.startsWith('[') && clean.endsWith(']')) {
        const inner = clean.slice(1, -1);
        gql = `[${mapTsTypeToGraphQL(inner, false)}]`;
    } else if (clean.endsWith('[]')) {
        const inner = clean.slice(0, -2);
        gql = `[${mapTsTypeToGraphQL(inner, false)}]`;
    } else {
        gql = clean;
    }
    return nullable ? gql : `${gql}!`;
}

function isNullableDecoratorOptions(decoratorCall: ts.CallExpression): boolean {
    for (const arg of decoratorCall.arguments) {
        if (ts.isObjectLiteralExpression(arg)) {
            for (const prop of arg.properties) {
                if (
                    ts.isPropertyAssignment(prop) &&
                    ts.isIdentifier(prop.name) &&
                    prop.name.text === 'nullable' &&
                    prop.initializer.kind === ts.SyntaxKind.TrueKeyword
                ) {
                    return true;
                }
            }
        }
    }
    return false;
}

function hasDefaultValueDecoratorOption(decoratorCall: ts.CallExpression): boolean {
    for (const arg of decoratorCall.arguments) {
        if (ts.isObjectLiteralExpression(arg)) {
            for (const prop of arg.properties) {
                if (
                    ts.isPropertyAssignment(prop) &&
                    ts.isIdentifier(prop.name) &&
                    prop.name.text === 'defaultValue'
                ) {
                    return true;
                }
            }
        }
    }
    return false;
}

function parseResolverFilesToDefs(files: string[]): ParsedSchemaDefs {
    const objectTypes = new Map<string, FieldDef[]>();
    const inputTypes = new Map<string, FieldDef[]>();
    const rootOps: RootOpDef[] = [];

    for (const filePath of files) {
        if (!existsSync(filePath)) continue;
        const source = readFileSync(filePath, 'utf8');
        const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);

        const visit = (node: ts.Node): void => {
            if (ts.isClassDeclaration(node) && node.name) {
                const className = node.name.text;
                const classDecorators = ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : [];
                const isObject = classDecorators.some((d) => ts.isCallExpression(d.expression) && d.expression.expression.getText() === 'ObjectType');
                const isInput = classDecorators.some((d) => ts.isCallExpression(d.expression) && d.expression.expression.getText() === 'InputType');

                if (isObject || isInput) {
                    const fields: FieldDef[] = [];
                    for (const member of node.members) {
                        if (!ts.isPropertyDeclaration(member) || !member.name) continue;
                        const decs = ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : [];
                        const fieldDec = decs.find((d) => ts.isCallExpression(d.expression) && d.expression.expression.getText() === 'Field');
                        if (!fieldDec || !ts.isCallExpression(fieldDec.expression)) continue;
                        const fieldName = member.name.getText();
                        const explicitType = fieldDec.expression.arguments[0] ? stripDecoratedType(fieldDec.expression.arguments[0]) : null;
                        const rawType = explicitType ?? member.type?.getText() ?? 'String';
                        const nullable =
                            isNullableDecoratorOptions(fieldDec.expression) ||
                            (isInput && hasDefaultValueDecoratorOption(fieldDec.expression)) ||
                            Boolean(member.questionToken);
                        fields.push({ name: fieldName, type: mapTsTypeToGraphQL(rawType, nullable) });
                    }
                    // Include inherited fields for simple single-class extends (e.g. CacheStatsDetailGQL extends CacheStatsGQL).
                    const heritage = node.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword);
                    const baseName = heritage?.types[0]?.expression.getText();
                    const baseFields = baseName ? (isInput ? inputTypes.get(baseName) : objectTypes.get(baseName)) ?? [] : [];
                    const merged = [...baseFields, ...fields];
                    const existing = (isInput ? inputTypes.get(className) : objectTypes.get(className)) ?? [];
                    const map = isInput ? inputTypes : objectTypes;
                    map.set(className, merged.length >= existing.length ? merged : existing);
                }

                for (const member of node.members) {
                    if (!ts.isMethodDeclaration(member) || !member.name) continue;
                    const decs = ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : [];
                    const opDec = decs.find((d) => {
                        if (!ts.isCallExpression(d.expression)) return false;
                        const t = d.expression.expression.getText();
                        return t === 'Query' || t === 'Mutation' || t === 'Subscription';
                    });
                    if (!opDec || !ts.isCallExpression(opDec.expression)) continue;
                    const kind = opDec.expression.expression.getText() as 'Query' | 'Mutation' | 'Subscription';
                    const opName = member.name.getText();
                    const returnTypeRaw = opDec.expression.arguments[0] ? stripDecoratedType(opDec.expression.arguments[0]) : 'String';
                    const returnNullable = isNullableDecoratorOptions(opDec.expression);
                    const args: ArgDef[] = [];
                    for (const param of member.parameters) {
                        const pDecs = ts.canHaveDecorators(param) ? (ts.getDecorators(param) ?? []) : [];
                        const argDec = pDecs.find((d) => ts.isCallExpression(d.expression) && d.expression.expression.getText() === 'Arg');
                        if (!argDec || !ts.isCallExpression(argDec.expression)) continue;
                        const firstArg = argDec.expression.arguments[0];
                        if (!firstArg || !ts.isStringLiteral(firstArg)) continue;
                        const argName = firstArg.text;
                        const typeArg = argDec.expression.arguments[1];
                        const explicitArgType = typeArg && ts.isArrowFunction(typeArg) ? stripDecoratedType(typeArg) : null;
                        const rawArgType = explicitArgType ?? param.type?.getText() ?? 'String';
                        const nullable =
                            isNullableDecoratorOptions(argDec.expression) ||
                            hasDefaultValueDecoratorOption(argDec.expression) ||
                            Boolean(param.questionToken) ||
                            Boolean(param.initializer);
                        args.push({ name: argName, type: mapTsTypeToGraphQL(rawArgType, nullable) });
                    }
                    rootOps.push({
                        kind,
                        name: opName,
                        args,
                        returnType: mapTsTypeToGraphQL(returnTypeRaw ?? 'String', returnNullable),
                    });
                }
            }
            ts.forEachChild(node, visit);
        };

        visit(sf);
    }

    return { objectTypes, inputTypes, rootOps };
}

function buildProbeValidationSchema(): GraphQLSchema {
    const files = [
        join(MJSERVER_SRC, 'generic/DeleteOptionsInput.ts'),
        join(MJSERVER_SRC, 'generic/PushStatusResolver.ts'),
        join(MJSERVER_SRC, 'generic/CacheInvalidationResolver.ts'),
        join(MJSERVER_SRC, 'generic/RunViewResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/AttachmentUploadResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/RunAIAgentResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/ClientToolRequestResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/IdentityClaimRedemptionResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/SearchKnowledgeResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/SearchKnowledgeSystemUserResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/CacheStatsResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/VersionHistoryResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/FileCategoryResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/GeoResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/ISAEntityResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/InfoResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/ColorResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/AvailableSearchProvidersResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/GetDataResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/SyncDataResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/UserResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/UserImpersonationResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/ExecuteRemoteOperationResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/HumanHandoffResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/IntegrationProgressResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/IntegrationDiscoveryResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/RSUResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/MCPResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/NotificationClientConfigResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/PipelineProgressResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/RealtimeSessionEventsResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/SearchKnowledgeStreamResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/TaskGraphFrameResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/AdhocQueryResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/TestQuerySQLResolver.ts'),
        join(MJSERVER_SRC, 'resolvers/QueryResolver.ts'),
        join(MJSERVER_SRC, 'generated/graphql-schemas/__mj.ts'),
    ];

    const defs = parseResolverFilesToDefs(files);
    const sdlParts: string[] = [
        'scalar DateTime',
        'scalar JSONObject',
        'scalar JSON',
        'input KeyValuePairInput { Key: String! Value: String }',
        'input ActionItemInputType { Type: String! EntityName: String! }',
        'input CompositeKeyInputType { KeyValuePairs: [KeyValuePairInput!]! }',
        'input AggregateExpressionInput { expression: String! alias: String }',
        'input QueryDependencySpecInput { QueryName: String }',
        'type CurrentUserType { ID: String! Email: String Name: String }',
    ];

    const referencedTypes = new Set<string>(['MJFileCategory_', 'MJFileCategory']);
    const collectRefs = (t: string): void => {
        const bare = t.replace(/[!\[\]]/g, '');
        if (!['String', 'Int', 'Float', 'Boolean', 'ID', 'DateTime', 'JSONObject', 'JSON', 'CurrentUserType'].includes(bare)) {
            referencedTypes.add(bare);
        }
    };

    for (const op of defs.rootOps) {
        collectRefs(op.returnType);
        for (const a of op.args) collectRefs(a.type);
    }

    // Transitively collect referenced object/input types.
    let expanded = true;
    while (expanded) {
        expanded = false;
        for (const typeName of [...referencedTypes]) {
            const fields = defs.objectTypes.get(typeName) ?? defs.inputTypes.get(typeName);
            if (!fields) continue;
            for (const f of fields) {
                const bare = f.type.replace(/[!\[\]]/g, '');
                if (!referencedTypes.has(bare) && (defs.objectTypes.has(bare) || defs.inputTypes.has(bare))) {
                    referencedTypes.add(bare);
                    expanded = true;
                }
            }
        }
    }

    // Only emit the referenced types to keep SDL small & valid.
    const emittedTypes = new Set<string>([
        'DateTime', 'JSONObject', 'JSON', 'String', 'Int', 'Float', 'Boolean', 'ID',
        'KeyValuePairInput', 'ActionItemInputType', 'CompositeKeyInputType',
        'AggregateExpressionInput', 'QueryDependencySpecInput', 'CurrentUserType',
    ]);

    for (const [name, fields] of defs.objectTypes) {
        if (!referencedTypes.has(name) || emittedTypes.has(name) || fields.length === 0) continue;
        emittedTypes.add(name);
    }
    for (const [name, fields] of defs.inputTypes) {
        if (!referencedTypes.has(name) || emittedTypes.has(name) || fields.length === 0) continue;
        emittedTypes.add(name);
    }

    const sanitizeTypeRef = (t: string, isInputContext: boolean): string => {
        const bare = t.replace(/[!\[\]]/g, '');
        if (emittedTypes.has(bare)) return t;
        const fallback = isInputContext ? 'JSONObject' : 'String';
        return t.replace(bare, fallback);
    };

    for (const [name, fields] of defs.objectTypes) {
        if (!referencedTypes.has(name) || fields.length === 0 || name === 'CurrentUserType') continue;
        sdlParts.push(`type ${name} { ${fields.map((f) => `${f.name}: ${sanitizeTypeRef(f.type, false)}`).join(' ')} }`);
    }
    for (const [name, fields] of defs.inputTypes) {
        if (!referencedTypes.has(name) || fields.length === 0 || ['KeyValuePairInput', 'ActionItemInputType', 'CompositeKeyInputType', 'AggregateExpressionInput', 'QueryDependencySpecInput'].includes(name)) continue;
        sdlParts.push(`input ${name} { ${fields.map((f) => `${f.name}: ${sanitizeTypeRef(f.type, true)}`).join(' ')} }`);
    }

    const byKind = (kind: RootOpDef['kind']): string[] => {
        const seen = new Set<string>();
        const lines: string[] = [];
        for (const op of defs.rootOps) {
            if (op.kind !== kind || seen.has(op.name)) continue;
            seen.add(op.name);
            const argsStr = op.args.length > 0
                ? `(${op.args.map((a) => `${a.name}: ${sanitizeTypeRef(a.type, true)}`).join(', ')})`
                : '';
            lines.push(`  ${op.name}${argsStr}: ${sanitizeTypeRef(op.returnType, false)}`);
        }
        return lines;
    };

    sdlParts.push(`type Query {\n${byKind('Query').join('\n')}\n}`);
    sdlParts.push(`type Mutation {\n${byKind('Mutation').join('\n')}\n}`);
    sdlParts.push(`type Subscription {\n${byKind('Subscription').join('\n')}\n}`);

    return buildASTSchema(parse(sdlParts.join('\n\n')));
}

function extractProbeQueriesFromFile(fileName: string): Array<{ label: string; query: string }> {
    const source = readFileSync(join(CHECKS_DIR, fileName), 'utf8');
    const results: Array<{ label: string; query: string }> = [];
    const re = /Query:\s*'((?:query|mutation|subscription)[^']*)'/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
        results.push({ label: `${fileName}:${results.length + 1}`, query: m[1] });
    }
    return results;
}

describe('GraphQL pen-IT document schema validation (F-5)', () => {
    const schema = buildProbeValidationSchema();

    it('validates every GraphQL probe document in GR1-GR4, WA1-WA4, and FS1-FS4 against MJServer resolver types', () => {
        const files = [
            'graphql-resolver-pen-it.checks.ts',
            'graphql-wire-auth-ws-pen-it.checks.ts',
            'graphql-fls-sqli-xss-pen-it.checks.ts',
        ];
        const docs = files.flatMap((f) => extractProbeQueriesFromFile(f));
        expect(docs.length).toBeGreaterThanOrEqual(30);

        const errors: string[] = [];
        for (const doc of docs) {
            let ast: DocumentNode;
            try {
                ast = parse(doc.query);
            } catch (err) {
                errors.push(`${doc.label}: parse error: ${err instanceof Error ? err.message : String(err)}`);
                continue;
            }
            const validationErrors = validate(schema, ast);
            if (validationErrors.length > 0) {
                errors.push(`${doc.label}: ${validationErrors.map((e) => e.message).join('; ')} | query=${doc.query}`);
            }
        }
        expect(errors, errors.join('\n')).toEqual([]);
    });

    it('validates concrete variable values for the 6 previously broken probe documents (F-5)', () => {
        const cases: Array<{ label: string; query: string; variables: Record<string, unknown> }> = [
            {
                label: 'DeleteFileCategory',
                query: 'mutation($id: String!) { DeleteFileCategory(ID: $id, options___: { SkipEntityAIActions: false, SkipEntityActions: false, ReplayOnly: false, IsParentEntityDelete: false }) { ID } }',
                variables: { id: 'f2a00351-0000-4000-8000-000000000014' },
            },
            {
                label: 'GetAllEntities',
                query: 'query { GetAllEntities { Success ErrorMessage Results { ID } } }',
                variables: {},
            },
            {
                label: 'RemoteOperationProgress',
                query: 'subscription($cid: ID!) { RemoteOperationProgress(channelId: $cid) { ChannelId ProgressJSON } }',
                variables: { cid: 'f2a00352-0000-4000-8000-000000000021' },
            },
            {
                label: 'RealtimeSessionEvents',
                query: 'subscription($sid: String!) { RealtimeSessionEvents(agentSessionId: $sid) { Type AgentSessionID OccurredAt PayloadJson } }',
                variables: { sid: 'f2a00351-0000-4000-8000-000000000012' },
            },
            {
                label: 'taskGraphFrames',
                query: 'subscription($tid: ID!) { taskGraphFrames(parentTaskId: $tid) { kind parentTaskId } }',
                variables: { tid: 'f2a00352-0000-4000-8000-000000000024' },
            },
            {
                label: 'statusUpdates',
                query: 'subscription($sid: String!) { statusUpdates(sessionId: $sid) { message date sessionId } }',
                variables: { sid: 'f2a00351-0000-4000-8000-000000000012' },
            },
            {
                label: 'cacheInvalidation',
                query: 'subscription { cacheInvalidation { EntityName Action SourceServerID Timestamp } }',
                variables: {},
            },
        ];

        for (const c of cases) {
            const ast = parse(c.query);
            expect(validate(schema, ast), `${c.label} validation`).toEqual([]);
            const opDef = ast.definitions.find((d) => d.kind === 'OperationDefinition');
            expect(opDef && opDef.kind === 'OperationDefinition', `${c.label} has OperationDefinition`).toBe(true);
            if (opDef && opDef.kind === 'OperationDefinition') {
                for (const varDef of opDef.variableDefinitions ?? []) {
                    const varName = varDef.variable.name.value;
                    const varType = typeFromAST(schema, varDef.type as Parameters<typeof typeFromAST>[1]) as GraphQLInputType | undefined;
                    expect(varType, `${c.label} variable $${varName} type`).toBeDefined();
                    const coercedErrors: string[] = [];
                    coerceInputValue(c.variables[varName], varType!, (_path, _value, error) => {
                        coercedErrors.push(error.message);
                    });
                    expect(coercedErrors, `${c.label} variable $${varName} coercion`).toEqual([]);
                }
            }
        }
    });
});
