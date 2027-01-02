import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
    BuildAgentConfigurationFromLegacyFields,
    BuildAgentTypeConfigurationFromLegacyFields,
    DeepMergeAgentConfigurations,
    IsLegacyAIAgentConfigSqlDefault,
    IsLegacyAIAgentTypeConfigSqlDefault,
    LEGACY_AI_AGENT_CONFIG_SQL_DEFAULTS,
    LEGACY_AI_AGENT_TYPE_CONFIG_SQL_DEFAULTS,
    ParseAgentConfiguration,
    ResolveAgentInstantiationConfig,
    SyncAgentLegacyColumnsAndConfiguration,
    SyncAgentTypeLegacyColumnsAndConfiguration,
    ValidateAgentConfigurationJson,
    ValidateLegacyAgentConfigFields,
    ValidateLegacyAgentTypeConfigFields,
    type BidirectionalConfigSyncResult,
    type IAgentConfiguration,
    type LegacyAIAgentConfigColumns,
    type LegacyAIAgentTypeConfigColumns,
} from '../agent-configuration';
import {
    BuildAgentConfigurationFromLegacyFields as IndexBuildAgentConfigurationFromLegacyFields,
    BuildAgentTypeConfigurationFromLegacyFields as IndexBuildAgentTypeConfigurationFromLegacyFields,
    DeepMergeAgentConfigurations as IndexDeepMergeAgentConfigurations,
    IsLegacyAIAgentConfigSqlDefault as IndexIsLegacyAIAgentConfigSqlDefault,
    IsLegacyAIAgentTypeConfigSqlDefault as IndexIsLegacyAIAgentTypeConfigSqlDefault,
    LEGACY_AI_AGENT_CONFIG_SQL_DEFAULTS as INDEX_LEGACY_AI_AGENT_CONFIG_SQL_DEFAULTS,
    LEGACY_AI_AGENT_TYPE_CONFIG_SQL_DEFAULTS as INDEX_LEGACY_AI_AGENT_TYPE_CONFIG_SQL_DEFAULTS,
    ParseAgentConfiguration as IndexParseAgentConfiguration,
    ResolveAgentInstantiationConfig as IndexResolveAgentInstantiationConfig,
    SyncAgentLegacyColumnsAndConfiguration as IndexSyncAgentLegacyColumnsAndConfiguration,
    SyncAgentTypeLegacyColumnsAndConfiguration as IndexSyncAgentTypeLegacyColumnsAndConfiguration,
    ValidateAgentConfigurationJson as IndexValidateAgentConfigurationJson,
    ValidateLegacyAgentConfigFields as IndexValidateLegacyAgentConfigFields,
    ValidateLegacyAgentTypeConfigFields as IndexValidateLegacyAgentTypeConfigFields,
} from '../index';

type FunctionLikeNode =
    | ts.FunctionDeclaration
    | ts.FunctionExpression
    | ts.ArrowFunction
    | ts.MethodDeclaration
    | ts.ConstructorDeclaration
    | ts.GetAccessorDeclaration
    | ts.SetAccessorDeclaration;

function isFunctionLikeNode(node: ts.Node): node is FunctionLikeNode {
    return (
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)
    );
}

function resolveFunctionName(node: FunctionLikeNode, sf: ts.SourceFile): string {
    if (
        (ts.isFunctionDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isGetAccessorDeclaration(node) ||
            ts.isSetAccessorDeclaration(node)) &&
        node.name
    ) {
        return node.name.getText(sf);
    }
    if (ts.isConstructorDeclaration(node)) {
        return 'constructor';
    }
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent)) {
        return parent.name.getText(sf);
    }
    if (ts.isPropertyAssignment(parent)) {
        return parent.name.getText(sf);
    }
    const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return `<anon@${lc.line + 1}:${lc.character + 1}>`;
}

function measureLogicalOperatorSequence(expr: ts.Expression): number {
    let score = 0;
    let prevOp: ts.SyntaxKind | null = null;
    const walkExpr = (node: ts.Node): void => {
        if (ts.isParenthesizedExpression(node)) {
            walkExpr(node.expression);
            return;
        }
        if (
            ts.isBinaryExpression(node) &&
            (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ) {
            const op = node.operatorToken.kind;
            walkExpr(node.left);
            if (op !== prevOp) {
                score += 1;
                prevOp = op;
            }
            walkExpr(node.right);
            return;
        }
        prevOp = null;
        ts.forEachChild(node, (child) => {
            if (!isFunctionLikeNode(child)) {
                walkExpr(child);
            }
        });
    };
    walkExpr(expr);
    return score;
}

function measureCognitiveComplexity(fnNode: FunctionLikeNode, includeNested = false): number {
    let score = 0;

    const visitElseIf = (ifNode: ts.IfStatement, nesting: number): void => {
        score += 1;
        visit(ifNode.expression, nesting);
        visit(ifNode.thenStatement, nesting + 1);
        if (ifNode.elseStatement) {
            if (ts.isIfStatement(ifNode.elseStatement)) {
                visitElseIf(ifNode.elseStatement, nesting);
            } else {
                score += 1;
                visit(ifNode.elseStatement, nesting + 1);
            }
        }
    };

    const visit = (node: ts.Node, nesting: number): void => {
        if (node !== fnNode && isFunctionLikeNode(node)) {
            if (includeNested) {
                ts.forEachChild(node, (child) => visit(child, nesting + 1));
            }
            return;
        }
        if (ts.isIfStatement(node)) {
            score += 1 + nesting;
            visit(node.expression, nesting);
            visit(node.thenStatement, nesting + 1);
            if (node.elseStatement) {
                if (ts.isIfStatement(node.elseStatement)) {
                    visitElseIf(node.elseStatement, nesting);
                } else {
                    score += 1;
                    visit(node.elseStatement, nesting + 1);
                }
            }
            return;
        }
        if (
            ts.isForStatement(node) ||
            ts.isForOfStatement(node) ||
            ts.isForInStatement(node) ||
            ts.isWhileStatement(node) ||
            ts.isDoStatement(node) ||
            ts.isSwitchStatement(node) ||
            ts.isCatchClause(node) ||
            ts.isConditionalExpression(node)
        ) {
            score += 1 + nesting;
            ts.forEachChild(node, (child) => visit(child, nesting + 1));
            return;
        }
        if (
            ts.isBinaryExpression(node) &&
            (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ) {
            score += measureLogicalOperatorSequence(node);
            return;
        }
        ts.forEachChild(node, (child) => visit(child, nesting));
    };

    ts.forEachChild(fnNode, (child) => visit(child, 0));
    return score;
}

describe('agent-configuration DesignQualityGate & Public Exports', () => {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const sourcePath = resolve(currentDir, '../agent-configuration.ts');

    it('preserves all public exports identically on module and package index', () => {
        expect(IndexBuildAgentConfigurationFromLegacyFields).toBe(BuildAgentConfigurationFromLegacyFields);
        expect(IndexBuildAgentTypeConfigurationFromLegacyFields).toBe(BuildAgentTypeConfigurationFromLegacyFields);
        expect(IndexDeepMergeAgentConfigurations).toBe(DeepMergeAgentConfigurations);
        expect(IndexIsLegacyAIAgentConfigSqlDefault).toBe(IsLegacyAIAgentConfigSqlDefault);
        expect(IndexIsLegacyAIAgentTypeConfigSqlDefault).toBe(IsLegacyAIAgentTypeConfigSqlDefault);
        expect(INDEX_LEGACY_AI_AGENT_CONFIG_SQL_DEFAULTS).toBe(LEGACY_AI_AGENT_CONFIG_SQL_DEFAULTS);
        expect(INDEX_LEGACY_AI_AGENT_TYPE_CONFIG_SQL_DEFAULTS).toBe(LEGACY_AI_AGENT_TYPE_CONFIG_SQL_DEFAULTS);
        expect(IndexParseAgentConfiguration).toBe(ParseAgentConfiguration);
        expect(IndexResolveAgentInstantiationConfig).toBe(ResolveAgentInstantiationConfig);
        expect(IndexSyncAgentLegacyColumnsAndConfiguration).toBe(SyncAgentLegacyColumnsAndConfiguration);
        expect(IndexSyncAgentTypeLegacyColumnsAndConfiguration).toBe(SyncAgentTypeLegacyColumnsAndConfiguration);
        expect(IndexValidateAgentConfigurationJson).toBe(ValidateAgentConfigurationJson);
        expect(IndexValidateLegacyAgentConfigFields).toBe(ValidateLegacyAgentConfigFields);
        expect(IndexValidateLegacyAgentTypeConfigFields).toBe(ValidateLegacyAgentTypeConfigFields);
    });

    it('satisfies Blocking v2.2 DesignQualityGate Pareto envelope', () => {
        const sourceText = readFileSync(sourcePath, 'utf8');
        const sf = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);

        const functions: Array<{ Name: string; Line: number; Cog: number; NestedCog: number; Params: number }> = [];
        const walk = (node: ts.Node): void => {
            if (isFunctionLikeNode(node)) {
                const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                functions.push({
                    Name: resolveFunctionName(node, sf),
                    Line: lc.line + 1,
                    Cog: measureCognitiveComplexity(node, false),
                    NestedCog: measureCognitiveComplexity(node, true),
                    Params: node.parameters.length,
                });
            }
            ts.forEachChild(node, walk);
        };
        walk(sf);

        const expectedFunctionNames = [
            'IsLegacyAIAgentConfigSqlDefault',
            'IsLegacyAIAgentTypeConfigSqlDefault',
            'ResolveAgentInstantiationConfig',
            'ValidateLegacyAgentConfigFields',
            'ValidateLegacyAgentTypeConfigFields',
            'ParseAgentConfiguration',
            'DeepMergeAgentConfigurations',
            'BuildAgentConfigurationFromLegacyFields',
            'BuildAgentTypeConfigurationFromLegacyFields',
            'ValidateAgentConfigurationJson',
            'SyncAgentLegacyColumnsAndConfiguration',
            'SyncAgentTypeLegacyColumnsAndConfiguration',
        ];
        for (const expectedName of expectedFunctionNames) {
            expect(functions.some((f) => f.Name === expectedName)).toBe(true);
        }

        const complexityViolations = functions.filter((f) => f.Cog > 15 || f.NestedCog > 15);
        expect(complexityViolations).toEqual([]);

        const helperParamBags = functions.filter((f) => f.Params >= 5);
        expect(helperParamBags).toEqual([]);

        const totalNonNestedCog = functions.reduce((sum, f) => sum + f.Cog, 0);
        expect(totalNonNestedCog).toBeLessThan(557);

        let totalTopLevelNestedCog = 0;
        const walkTopLevel = (node: ts.Node): void => {
            if (isFunctionLikeNode(node)) {
                totalTopLevelNestedCog += measureCognitiveComplexity(node, true);
                return;
            }
            ts.forEachChild(node, walkTopLevel);
        };
        walkTopLevel(sf);
        expect(totalTopLevelNestedCog).toBeLessThan(557);

        const isNonExecutableNode = (n: ts.Node): boolean =>
            ts.isTypeAliasDeclaration(n) ||
            ts.isInterfaceDeclaration(n) ||
            ts.isTypeNode(n) ||
            ts.isTypeParameterDeclaration(n) ||
            ts.isImportDeclaration(n);

        let executableStatements = 0;
        const normTokens: Array<{ kind: ts.SyntaxKind; line: number }> = [];
        const collectExecutableMetrics = (node: ts.Node): void => {
            if (isNonExecutableNode(node)) {
                return;
            }
            if (ts.isStatement(node) && !ts.isBlock(node) && !ts.isEmptyStatement(node)) {
                executableStatements++;
            }
            if (node.getChildCount(sf) === 0) {
                if (node.kind !== ts.SyntaxKind.EndOfFileToken) {
                    normTokens.push({
                        kind: node.kind,
                        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
                    });
                }
                return;
            }
            for (const child of node.getChildren(sf)) {
                collectExecutableMetrics(child);
            }
        };
        collectExecutableMetrics(sf);

        // Baseline on next: 708 executable statements, 8412 executable tokens
        expect(executableStatements).toBeLessThanOrEqual(Math.floor(708 * 1.15));
        expect(normTokens.length).toBeLessThanOrEqual(Math.floor(8412 * 1.25));

        const controlFlowKinds = new Set<ts.SyntaxKind>([
            ts.SyntaxKind.IfKeyword,
            ts.SyntaxKind.ElseKeyword,
            ts.SyntaxKind.ForKeyword,
            ts.SyntaxKind.WhileKeyword,
            ts.SyntaxKind.DoKeyword,
            ts.SyntaxKind.SwitchKeyword,
            ts.SyntaxKind.CaseKeyword,
            ts.SyntaxKind.CatchKeyword,
            ts.SyntaxKind.QuestionToken,
            ts.SyntaxKind.AmpersandAmpersandToken,
            ts.SyntaxKind.BarBarToken,
            ts.SyntaxKind.QuestionQuestionToken,
        ]);

        const seenWindows = new Map<string, number>();
        const clonePairs: Array<{ lineA: number; lineB: number }> = [];
        for (let i = 0; i <= normTokens.length - 40; i++) {
            const window = normTokens.slice(i, i + 40);
            if (!window.some((t) => controlFlowKinds.has(t.kind))) {
                continue;
            }
            const sig = window.map((t) => t.kind).join(',');
            const prev = seenWindows.get(sig);
            if (prev !== undefined && normTokens[i].line > normTokens[prev + 39].line) {
                clonePairs.push({ lineA: normTokens[prev].line, lineB: normTokens[i].line });
            } else if (prev === undefined) {
                seenWindows.set(sig, i);
            }
        }
        expect(clonePairs).toEqual([]);
    });

    it('contains zero forbidden double-casts (as unknown as T / <T><unknown>) or any escape hatches', () => {
        const sourceText = readFileSync(sourcePath, 'utf8');
        const sf = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);
        const violations: Array<{ line: number; text: string }> = [];

        const unwrapParens = (expr: ts.Expression): ts.Expression => {
            let cur = expr;
            while (ts.isParenthesizedExpression(cur)) {
                cur = cur.expression;
            }
            return cur;
        };

        const isUnknownCast = (node: ts.Node): boolean =>
            (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
            node.type.kind === ts.SyntaxKind.UnknownKeyword;

        const visit = (node: ts.Node): void => {
            if (node.kind === ts.SyntaxKind.AnyKeyword) {
                const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                violations.push({ line: lc.line + 1, text: node.getText(sf) });
            }
            if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && isUnknownCast(unwrapParens(node.expression))) {
                const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
                violations.push({ line: lc.line + 1, text: node.getText(sf) });
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);

        expect(violations).toEqual([]);
    });
});

describe('agent-configuration Behavioral Parity', () => {
    const fullLegacyRow: LegacyAIAgentConfigColumns = {
        ModelSelectionMode: 'Agent',
        DefaultPromptEffortLevel: 65,
        ChatHandlingOption: 'Consult',
        SupportsPlanMode: false,
        RequirePlanMode: true,
        DeclareActionsAsNativeTools: false,
        EnableContextCompression: true,
        ContextCompressionMessageThreshold: 24,
        ContextCompressionPromptID: '11111111-1111-4111-8111-111111111111',
        ContextCompressionMessageRetentionCount: 6,
        ContextWindowMaxTokens: 96000,
        CompactionTriggerPercent: 82,
        CompactionTargetPercent: 40,
        ConversationSummaryPromptID: '22222222-2222-4222-8222-222222222222',
        InjectNotes: false,
        MaxNotesToInject: 9,
        NoteInjectionStrategy: 'Recent',
        InjectExamples: true,
        MaxExamplesToInject: 7,
        ExampleInjectionStrategy: 'Rated',
        NoteRetentionDays: 45,
        ExampleRetentionDays: 120,
        AutoArchiveEnabled: false,
        AllowMemoryWrite: false,
        RerankerConfiguration: '{"enabled":true,"topK":4}',
        PayloadDownstreamPaths: '["customer.*","order.id"]',
        PayloadUpstreamPaths: '["result.summary"]',
        PayloadSelfReadPaths: '["input.*"]',
        PayloadSelfWritePaths: '["scratch.*"]',
        PayloadScope: 'workspace.alpha',
        StartingPayloadValidation: '{"type":"object"}',
        StartingPayloadValidationMode: 'Warn',
        FinalPayloadValidation: '{"type":"object","required":["ok"]}',
        FinalPayloadValidationMode: 'Fail',
        FinalPayloadValidationMaxRetries: 5,
        ExecutionMode: 'Parallel',
        MinExecutionsPerRun: 1,
        MaxExecutionsPerRun: 4,
        MaxSubAgentConsultRounds: 3,
        MessageMode: 'Bookend',
        MaxMessages: 16,
        AttachmentRootPath: '/agents/custom',
        InlineStorageThresholdBytes: 4096,
        AcceptUnregisteredFiles: true,
        ArtifactCreationMode: 'System Only',
        DefaultArtifactTypeID: '33333333-3333-4333-8333-333333333333',
        SearchScopeAccess: 'Assigned',
        ScopeConfig: '{"tenant":"acme"}',
        SkillActivationMode: 'Auto',
        AllowEphemeralClientTools: false,
        RecordingDefault: 'AudioVideo',
    };

    it('round-trips all 51 AIAgent legacy columns cleanly between Build and Bidirectional Sync', () => {
        const built = BuildAgentConfigurationFromLegacyFields(fullLegacyRow);
        const builtJson = JSON.stringify(built);
        expect(ValidateAgentConfigurationJson(builtJson)).toEqual([]);

        const allKeys = new Set(Object.keys(fullLegacyRow) as Array<keyof LegacyAIAgentConfigColumns>);
        const dir2: BidirectionalConfigSyncResult<LegacyAIAgentConfigColumns> = SyncAgentLegacyColumnsAndConfiguration({
            IsNewRecord: false,
            ConfigurationJson: null,
            ConfigurationDirty: false,
            LegacyValues: fullLegacyRow,
            DirtyLegacyFields: allKeys,
        });
        expect(dir2.ShouldUpdateConfiguration).toBe(true);
        expect(dir2.LegacyColumnUpdates).toEqual({});
        expect(ParseAgentConfiguration(dir2.ConfigurationJson)).toEqual(built);

        const dir1 = SyncAgentLegacyColumnsAndConfiguration({
            IsNewRecord: false,
            ConfigurationJson: builtJson,
            PreviousConfigurationJson: null,
            ConfigurationDirty: true,
            LegacyValues: {},
            DirtyLegacyFields: new Set(),
        });
        expect(dir1.ShouldUpdateConfiguration).toBe(false);
        expect(dir1.LegacyColumnUpdates).toEqual(fullLegacyRow);
    });

    it('preserves narrow-only vs nullable vs NOT NULL reset semantics on explicit null and key removal', () => {
        // Explicit nulls when keys were NOT in PreviousConfigurationJson:
        // - NOT NULL non-security columns reset to DB defaults
        // - Nullable columns with non-null DB defaults (NoteRetentionDays, ExampleRetentionDays) set null
        // - Narrow-only columns do NOT loosen when absent from PreviousConfigurationJson
        const explicitNullFromEmpty = SyncAgentLegacyColumnsAndConfiguration({
            IsNewRecord: false,
            ConfigurationJson: JSON.stringify({
                execution: { modelSelectionMode: null, supportsPlanMode: null, requirePlanMode: null },
                memory: { noteRetentionDays: null, exampleRetentionDays: null, allowMemoryWrite: null, maxNotesToInject: null },
                attachments: { acceptUnregisteredFiles: null },
                scope: { searchScopeAccess: null },
                skills: { activationMode: null },
                clientTools: { allowEphemeral: null },
            }),
            PreviousConfigurationJson: JSON.stringify({}),
            ConfigurationDirty: true,
            LegacyValues: {},
            DirtyLegacyFields: new Set(),
        });

        expect(explicitNullFromEmpty.LegacyColumnUpdates.ModelSelectionMode).toBe('Agent Type');
        expect(explicitNullFromEmpty.LegacyColumnUpdates.MaxNotesToInject).toBe(5);
        expect(explicitNullFromEmpty.LegacyColumnUpdates.NoteRetentionDays).toBeNull();
        expect(explicitNullFromEmpty.LegacyColumnUpdates.ExampleRetentionDays).toBeNull();

        expect(explicitNullFromEmpty.LegacyColumnUpdates.SupportsPlanMode).toBeUndefined();
        expect(explicitNullFromEmpty.LegacyColumnUpdates.RequirePlanMode).toBeUndefined();
        expect(explicitNullFromEmpty.LegacyColumnUpdates.AllowMemoryWrite).toBeUndefined();
        expect(explicitNullFromEmpty.LegacyColumnUpdates.AcceptUnregisteredFiles).toBeUndefined();
        expect(explicitNullFromEmpty.LegacyColumnUpdates.SearchScopeAccess).toBeUndefined();
        expect(explicitNullFromEmpty.LegacyColumnUpdates.SkillActivationMode).toBeUndefined();
        expect(explicitNullFromEmpty.LegacyColumnUpdates.AllowEphemeralClientTools).toBeUndefined();

        // When narrow-only and nullable-with-default keys WERE in PreviousConfigurationJson, removal resets to DB defaults
        const removedFromPrior = SyncAgentLegacyColumnsAndConfiguration({
            IsNewRecord: false,
            ConfigurationJson: JSON.stringify({}),
            PreviousConfigurationJson: JSON.stringify({
                execution: { supportsPlanMode: false, requirePlanMode: true },
                memory: { noteRetentionDays: 10, exampleRetentionDays: 20, allowMemoryWrite: false },
                attachments: { acceptUnregisteredFiles: true },
                scope: { searchScopeAccess: 'All' },
                skills: { activationMode: 'Auto' },
                clientTools: { allowEphemeral: false },
                recording: { defaultMode: 'Audio' },
            }),
            ConfigurationDirty: true,
            LegacyValues: {},
            DirtyLegacyFields: new Set(),
        });

        expect(removedFromPrior.LegacyColumnUpdates.SupportsPlanMode).toBe(true);
        expect(removedFromPrior.LegacyColumnUpdates.RequirePlanMode).toBe(false);
        expect(removedFromPrior.LegacyColumnUpdates.AllowMemoryWrite).toBe(true);
        expect(removedFromPrior.LegacyColumnUpdates.AcceptUnregisteredFiles).toBe(false);
        expect(removedFromPrior.LegacyColumnUpdates.SearchScopeAccess).toBe('None');
        expect(removedFromPrior.LegacyColumnUpdates.SkillActivationMode).toBe('RequestedOnly');
        expect(removedFromPrior.LegacyColumnUpdates.AllowEphemeralClientTools).toBe(true);
        expect(removedFromPrior.LegacyColumnUpdates.NoteRetentionDays).toBe(90);
        expect(removedFromPrior.LegacyColumnUpdates.ExampleRetentionDays).toBe(180);
        expect(removedFromPrior.LegacyColumnUpdates.RecordingDefault).toBeNull();
    });

    it('preserves AIAgentType explicit-null vs removal semantics across all 7 contextWindow columns', () => {
        const typeRow: LegacyAIAgentTypeConfigColumns = {
            ContextCompressionMessageThreshold: 30,
            ContextCompressionPromptID: '11111111-1111-4111-8111-111111111111',
            ContextCompressionMessageRetentionCount: 10,
            ContextWindowMaxTokens: 128000,
            CompactionTriggerPercent: 80,
            CompactionTargetPercent: 35,
            ConversationSummaryPromptID: '22222222-2222-4222-8222-222222222222',
        };
        const built = BuildAgentTypeConfigurationFromLegacyFields(typeRow);
        expect(ValidateAgentConfigurationJson(JSON.stringify(built), 'DefaultAgentConfiguration')).toEqual([]);

        const allKeys = new Set(Object.keys(typeRow) as Array<keyof LegacyAIAgentTypeConfigColumns>);
        const syncedToJson = SyncAgentTypeLegacyColumnsAndConfiguration({
            IsNewRecord: false,
            DefaultAgentConfigurationJson: null,
            DefaultAgentConfigurationDirty: false,
            LegacyValues: typeRow,
            DirtyLegacyFields: allKeys,
        });
        expect(syncedToJson.ShouldUpdateConfiguration).toBe(true);
        expect(ParseAgentConfiguration(syncedToJson.ConfigurationJson)).toEqual(built);

        // Explicit null on CompactionTriggerPercent/CompactionTargetPercent when NOT in prior JSON does NOT reset to 75/30
        const nullWithoutPrior = SyncAgentTypeLegacyColumnsAndConfiguration({
            IsNewRecord: false,
            DefaultAgentConfigurationJson: JSON.stringify({
                contextWindow: { compactionTriggerPercent: null, compactionTargetPercent: null, maxTokens: null },
            }),
            PreviousDefaultAgentConfigurationJson: JSON.stringify({}),
            DefaultAgentConfigurationDirty: true,
            LegacyValues: {},
            DirtyLegacyFields: new Set(),
        });
        expect(nullWithoutPrior.LegacyColumnUpdates.CompactionTriggerPercent).toBeUndefined();
        expect(nullWithoutPrior.LegacyColumnUpdates.CompactionTargetPercent).toBeUndefined();
        expect(nullWithoutPrior.LegacyColumnUpdates.ContextWindowMaxTokens).toBeNull();

        // Removing them when present in prior JSON resets to 75 / 30 / null
        const removedWithPrior = SyncAgentTypeLegacyColumnsAndConfiguration({
            IsNewRecord: false,
            DefaultAgentConfigurationJson: JSON.stringify({}),
            PreviousDefaultAgentConfigurationJson: JSON.stringify(built),
            DefaultAgentConfigurationDirty: true,
            LegacyValues: {},
            DirtyLegacyFields: new Set(),
        });
        expect(removedWithPrior.LegacyColumnUpdates).toEqual({
            ContextCompressionMessageThreshold: null,
            ContextCompressionPromptID: null,
            ContextCompressionMessageRetentionCount: null,
            ContextWindowMaxTokens: null,
            CompactionTriggerPercent: 75,
            CompactionTargetPercent: 30,
            ConversationSummaryPromptID: null,
        });
    });

    it('preserves ValidateAgentConfigurationJson validation coverage and error message formats', () => {
        expect(ValidateAgentConfigurationJson(undefined)).toEqual([]);
        expect(ValidateAgentConfigurationJson('   ')).toEqual([]);
        expect(ValidateAgentConfigurationJson('123')).toEqual(['Configuration must be a JSON object.']);
        expect(ValidateAgentConfigurationJson('[1]')).toEqual(['Configuration must be a JSON object.']);

        const topLevelErrors = ValidateAgentConfigurationJson(
            JSON.stringify({
                allowWidenFromBase: 'yes',
                execution: 'bad',
                helperPlugins: [
                    'not-an-obj',
                    { seam: '', driverClass: '', priority: 'high' },
                    { seam: 'limits', driverClass: 'EvilLimits' },
                    { seam: 'notASeam', driverClass: 'CustomHelper' },
                ],
            }),
            'DefaultConfiguration'
        );
        expect(topLevelErrors).toContain('DefaultConfiguration.allowWidenFromBase must be a boolean or null.');
        expect(topLevelErrors).toContain('DefaultConfiguration.execution must be a JSON object or null.');
        expect(topLevelErrors).toContain('DefaultConfiguration.helperPlugins[0] must be an object.');
        expect(topLevelErrors).toContain('DefaultConfiguration.helperPlugins[1].seam must be a non-empty string.');
        expect(topLevelErrors).toContain('DefaultConfiguration.helperPlugins[1].driverClass must be a non-empty string.');
        expect(topLevelErrors).toContain('DefaultConfiguration.helperPlugins[1].priority must be a finite number.');
        expect(
            topLevelErrors.some((e) =>
                e.includes("DefaultConfiguration.helperPlugins[2].seam 'limits' is code-only")
            )
        ).toBe(true);
        expect(
            topLevelErrors.some((e) =>
                e.includes("DefaultConfiguration.helperPlugins[3].seam 'notASeam' is not a valid helper seam.")
            )
        ).toBe(true);

        const fieldErrors = ValidateAgentConfigurationJson(
            JSON.stringify({
                execution: {
                    modelSelectionMode: 'Invalid',
                    defaultPromptEffortLevel: 101,
                    chatHandlingOption: 'Ignore',
                    supportsPlanMode: 'yes',
                },
                contextWindow: {
                    compressionMessageThreshold: 0,
                    compressionPromptID: 42,
                    compactionTriggerPercent: 50,
                    compactionTargetPercent: 50,
                },
                memory: {
                    reranker: [1, 2],
                    maxNotesToInject: 1.5,
                },
                payload: {
                    downstreamPaths: ['ok', 123],
                },
                subAgentExecution: {
                    minExecutionsPerRun: 4,
                    maxExecutionsPerRun: 2,
                },
                artifacts: {
                    creationMode: 'Sometimes',
                },
                recording: {
                    defaultMode: 'VideoOnly',
                },
                instantiation: {
                    maxInstancesPerUser: 0,
                    personalityPresets: [
                        42,
                        { label: 'Brief', tone: 'Direct', speakingStyle: 123, description: null },
                    ],
                },
            })
        );
        expect(fieldErrors).toContain(
            "Configuration.execution.modelSelectionMode must be one of [Agent, Agent Type] or null (got 'Invalid')."
        );
        expect(fieldErrors).toContain('Configuration.execution.defaultPromptEffortLevel must be <= 100 (got 101).');
        expect(fieldErrors).toContain('Configuration.execution.supportsPlanMode must be a boolean or null.');
        expect(fieldErrors).toContain('Configuration.contextWindow.compressionMessageThreshold must be >= 1 (got 0).');
        expect(fieldErrors).toContain('Configuration.contextWindow.compressionPromptID must be a string or null.');
        expect(fieldErrors).toContain(
            'Configuration.contextWindow.compactionTargetPercent (50) must be < compactionTriggerPercent (50).'
        );
        expect(fieldErrors).toContain('Configuration.memory.reranker must be a JSON object or null.');
        expect(fieldErrors).toContain('Configuration.memory.maxNotesToInject must be an integer (got 1.5).');
        expect(fieldErrors).toContain('Configuration.payload.downstreamPaths must be an array of strings or null.');
        expect(fieldErrors).toContain(
            'Configuration.subAgentExecution.minExecutionsPerRun (4) must be <= maxExecutionsPerRun (2).'
        );
        expect(fieldErrors).toContain(
            "Configuration.artifacts.creationMode must be one of [Always, Never, System Only] or null (got 'Sometimes')."
        );
        expect(fieldErrors).toContain('Configuration.instantiation.maxInstancesPerUser must be >= 1 (got 0).');
        expect(fieldErrors).toContain('Configuration.instantiation.personalityPresets[0] must be an object.');
        expect(fieldErrors).toContain(
            'Configuration.instantiation.personalityPresets[1] must have string label, tone, and speakingStyle.'
        );
        expect(fieldErrors).toContain(
            'Configuration.instantiation.personalityPresets[1].description must be a string.'
        );
    });

    it('preserves ParseAgentConfiguration, DeepMergeAgentConfigurations, ResolveAgentInstantiationConfig, and ValidateLegacy* parity', () => {
        const nestedProto = '{"execution":{"requirePlanMode":true},"nested":{"constructor":{"x":1}},"arr":[{"prototype":{"y":2},"ok":true}]}';
        const parsed = ParseAgentConfiguration(nestedProto);
        expect(parsed?.execution?.requirePlanMode).toBe(true);
        const arrPair = Object.entries(parsed ?? {}).find(([key]) => key === 'arr');
        expect(Array.isArray(arrPair?.[1])).toBe(true);
        if (Array.isArray(arrPair?.[1])) {
            const firstItem = arrPair[1][0] as Record<string, unknown>;
            expect(Object.prototype.hasOwnProperty.call(firstItem, 'prototype')).toBe(false);
            expect(firstItem.ok).toBe(true);
        }

        const base: IAgentConfiguration = {
            execution: { modelSelectionMode: 'Agent Type', defaultPromptEffortLevel: 50 },
            payload: { downstreamPaths: ['a.*'] },
        };
        const merged = DeepMergeAgentConfigurations(base, {
            execution: { defaultPromptEffortLevel: undefined, requirePlanMode: true },
            payload: { downstreamPaths: null },
        });
        expect(merged).toEqual({
            execution: { modelSelectionMode: 'Agent Type', defaultPromptEffortLevel: 50, requirePlanMode: true },
            payload: { downstreamPaths: null },
        });
        expect(base.execution?.requirePlanMode).toBeUndefined();

        expect(
            ResolveAgentInstantiationConfig(
                { instantiation: { onboardingGreeting: 'Hi from config' } },
                { instantiation: { maxInstancesPerUser: 4, onboardingGreeting: 'Hi from type' } }
            )
        ).toEqual({
            maxInstancesPerUser: 4,
            onboardingGreeting: 'Hi from config',
        });

        const legacyErrors = ValidateLegacyAgentConfigFields({
            RerankerConfiguration: '{"__proto__":{"evil":1}}',
            ScopeConfig: 'not-json',
            DefaultPromptEffortLevel: -1,
        });
        expect(legacyErrors.some((e) => e.includes('RerankerConfiguration.__proto__'))).toBe(true);
        expect(legacyErrors.some((e) => e.includes('ScopeConfig is not valid JSON'))).toBe(true);
        expect(legacyErrors.some((e) => e.includes('defaultPromptEffortLevel must be >= 0'))).toBe(true);
        expect(ValidateLegacyAgentTypeConfigFields({})).toEqual([]);
        expect(ValidateLegacyAgentTypeConfigFields({ CompactionTargetPercent: 120 })).toEqual([
            'DefaultAgentConfiguration.contextWindow.compactionTargetPercent must be <= 100 (got 120).',
        ]);
    });

    it('covers new-record JSON-to-legacy writeback, unchanged ShouldUpdateConfiguration, and __proto__ skipping in DeepMergeAgentConfigurations', () => {
        const newRecordSync = SyncAgentLegacyColumnsAndConfiguration({
            IsNewRecord: true,
            ConfigurationDirty: true,
            ConfigurationJson: JSON.stringify({
                execution: { modelSelectionMode: 'Agent', requirePlanMode: true },
                memory: { maxNotesToInject: 12 },
            }),
            PreviousConfigurationJson: null,
            DirtyLegacyFields: new Set(),
            LegacyValues: {},
        });
        expect(newRecordSync.LegacyColumnUpdates.ModelSelectionMode).toBe('Agent');
        expect(newRecordSync.LegacyColumnUpdates.RequirePlanMode).toBe(true);
        expect(newRecordSync.LegacyColumnUpdates.MaxNotesToInject).toBe(12);

        const unchangedSync = SyncAgentLegacyColumnsAndConfiguration({
            IsNewRecord: false,
            ConfigurationDirty: false,
            ConfigurationJson: JSON.stringify({ execution: { modelSelectionMode: 'Agent' } }),
            PreviousConfigurationJson: JSON.stringify({ execution: { modelSelectionMode: 'Agent' } }),
            DirtyLegacyFields: new Set(),
            LegacyValues: { ModelSelectionMode: 'Agent' },
        });
        expect(unchangedSync.ShouldUpdateConfiguration).toBe(false);
        expect(unchangedSync.LegacyColumnUpdates).toEqual({});

        const protoOverride = JSON.parse('{"__proto__":{"polluted":true},"execution":{"requirePlanMode":true}}') as IAgentConfiguration;
        const mergedSafe = DeepMergeAgentConfigurations({ execution: { modelSelectionMode: 'Agent Type' } }, protoOverride);
        expect(mergedSafe.execution?.requirePlanMode).toBe(true);
        expect(Object.prototype.hasOwnProperty.call(mergedSafe, '__proto__')).toBe(false);
        expect((({} as Record<string, unknown>).polluted)).toBeUndefined();
    });
});
