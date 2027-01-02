import { createHash } from 'node:crypto';
import * as ts from 'typescript';
import {
  ResolveComponentLanguageInfo,
  type ComponentSpec,
  type ComponentTsxDisallowedSyntax,
  type ResolvedComponentLanguageInfo,
} from '@memberjunction/interactive-component-types';
import { ResolveSpecCodeLanguage } from '@memberjunction/react-runtime';
import type { Violation } from '../component-linter';
import { CreateTsxCompilerHost, REACT_TYPES_ENTRY, type TsxVirtualFile } from './compiler-host';
import { GenerateComponentSpecDeclarations } from './declaration-generator';
import { AssignTsxDiagnosticSeverity } from './diagnostic-severity';
import type {
  GeneratedDeclarationsResult,
  TsxAmbientSource,
  TsxDiagnostic,
  TsxDiagnosticCategory,
  TsxTypeCheckOptions,
  TsxTypeCheckResult,
} from './types';

function isErasableDiagnosticCode(code: number): boolean {
  // TypeScript 5.8+ erasableSyntaxOnly diagnostics (TS1294, TS1295, etc.)
  return code === 1294 || code === 1295 || code === 5109;
}

function isNamespaceWithRuntimeCode(node: ts.ModuleDeclaration): boolean {
  // Ambient `declare namespace` is erasable; value namespaces are non-erasable.
  const hasDeclareModifier = ts.canHaveModifiers(node)
    ? (ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) ?? false)
    : false;
  if (hasDeclareModifier) {
    return false;
  }
  return node.body !== undefined;
}

interface DiagnosticSpan {
  start: number;
  end: number;
}

function isCoveredBySpan(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  spans: readonly DiagnosticSpan[],
): boolean {
  const nodeStart = node.getStart(sourceFile);
  const nodeEnd = node.getEnd();
  return spans.some((span) => span.start >= nodeStart && span.start < nodeEnd);
}

function collectDisallowedSyntaxDiagnostics(
  sourceFile: ts.SourceFile,
  disallowed: readonly ComponentTsxDisallowedSyntax[],
  nativeErasableSpans: readonly DiagnosticSpan[],
): TsxDiagnostic[] {
  const disallowedSet = new Set<ComponentTsxDisallowedSyntax>(disallowed);
  const diagnostics: TsxDiagnostic[] = [];

  const recordNode = (node: ts.Node, message: string, code: number) => {
    if (isCoveredBySpan(node, sourceFile, nativeErasableSpans)) {
      return;
    }
    const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    diagnostics.push({
      code,
      message,
      line: pos.line + 1,
      column: pos.character + 1,
      severity: 'critical',
      category: 'erasable-syntax',
      sourceText: node.getText(sourceFile).slice(0, 120),
    });
  };

  const visit = (node: ts.Node) => {
    if (disallowedSet.has('enum') && ts.isEnumDeclaration(node)) {
      recordNode(
        node,
        `Non-erasable syntax "enum ${node.name.text}" is disallowed when erasableSyntaxOnly is enabled. Use a union type or "as const" object instead.`,
        1294,
      );
    } else if (disallowedSet.has('namespace') && ts.isModuleDeclaration(node) && isNamespaceWithRuntimeCode(node)) {
      recordNode(
        node,
        `Non-erasable syntax "namespace ${node.name.getText(sourceFile)}" is disallowed when erasableSyntaxOnly is enabled.`,
        1294,
      );
    } else if (disallowedSet.has('parameter-property') && ts.isParameter(node) && ts.isParameterPropertyDeclaration(node, node.parent)) {
      recordNode(
        node,
        'Non-erasable constructor parameter property is disallowed when erasableSyntaxOnly is enabled.',
        1294,
      );
    } else if (disallowedSet.has('decorator') && ts.canHaveDecorators(node)) {
      const decorators = ts.getDecorators(node);
      if (decorators && decorators.length > 0) {
        recordNode(
          decorators[0],
          'Non-erasable decorator syntax is disallowed when erasableSyntaxOnly is enabled.',
          1294,
        );
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return diagnostics;
}

/**
 * Walks the component AST and flags every explicit `any` type annotation (`AnyKeyword`)
 * such as `props: any`, `value as any`, `useState<any>()`, or `Record<string, any>`.
 * Mirrors the Babel `no-explicit-any` rule directly inside Gate G8 so TSX verification
 * refuses `any` escape hatches without duplicating diagnostics across passes.
 */
function collectExplicitAnyDiagnostics(sourceFile: ts.SourceFile): TsxDiagnostic[] {
  const diagnostics: TsxDiagnostic[] = [];
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      diagnostics.push({
        code: 0,
        message:
          'Explicit "any" type is forbidden in TSX/TS components. Use "unknown", "MJJsonValue", "MJRunViewCellValue", or the generated spec row/props type instead.',
        line: pos.line + 1,
        column: pos.character + 1,
        severity: 'critical',
        category: 'explicit-any',
        sourceText: node.parent ? node.parent.getText(sourceFile).slice(0, 120) : 'any',
      });
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return diagnostics;
}

function mapTsDiagnostic(
  diag: ts.Diagnostic,
  isSyntax: boolean,
): TsxDiagnostic {
  const message = ts.flattenDiagnosticMessageText(diag.messageText, '\n');
  let line = 1;
  let column = 1;
  let sourceText: string | undefined;

  if (diag.file && diag.start !== undefined) {
    const pos = diag.file.getLineAndCharacterOfPosition(diag.start);
    line = pos.line + 1;
    column = pos.character + 1;
    sourceText = diag.file.text.slice(diag.start, diag.start + (diag.length ?? 0)).slice(0, 120);
  }

  let category: TsxDiagnosticCategory = 'type';
  if (isSyntax) {
    category = 'syntax';
  } else if (isErasableDiagnosticCode(diag.code)) {
    category = 'erasable-syntax';
  }

  return {
    code: diag.code,
    message,
    line,
    column,
    severity: 'critical',
    category,
    sourceText,
  };
}

function computeGateG8Hash(
  declarationContractHash: string,
  code: string,
  erasableSyntaxOnly: boolean,
  ambientSources: readonly TsxAmbientSource[],
): string {
  const ambient = ambientSources.map((a) => ({ name: a.name, content: a.content, isDeclarationFile: a.isDeclarationFile !== false }));
  return createHash('sha256')
    .update(JSON.stringify({ declarationContractHash, code, erasableSyntaxOnly, ambient }))
    .digest('hex');
}

function deduplicateDiagnostics(diagnostics: readonly TsxDiagnostic[]): TsxDiagnostic[] {
  const seen = new Set<string>();
  const unique: TsxDiagnostic[] = [];
  for (const diag of diagnostics) {
    const key = `${diag.category}:${diag.code}:${diag.line}:${diag.column}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(diag);
    }
  }
  unique.sort((a, b) => (a.line !== b.line ? a.line - b.line : a.column - b.column));
  return unique;
}

function violationRuleFor(diag: TsxDiagnostic): string {
  if (diag.category === 'contract') return 'tsx-contract-defect';
  if (diag.category === 'explicit-any') return 'no-explicit-any';
  return diag.category === 'erasable-syntax' ? 'tsx-erasable-syntax' : 'tsx-type-check';
}

function toViolations(diagnostics: readonly TsxDiagnostic[]): Violation[] {
  return diagnostics.map((diag) => ({
    rule: violationRuleFor(diag),
    severity: diag.severity,
    line: diag.line,
    column: diag.column,
    message:
      diag.category === 'contract'
        ? `TS${diag.code} in generated/injected declarations (a contract defect, not a component error): ${diag.message}`
        : diag.category === 'explicit-any'
          ? diag.message
          : `TS${diag.code}: ${diag.message}`,
    code: diag.sourceText,
  }));
}

/**
 * Resolves the component's language settings through the same resolver the runtime uses, so the
 * undeclared `codeLanguage` alias and `language` give identical results (incl. `erasableSyntaxOnly`).
 */
export function ResolveTsxLanguageInfo(spec: ComponentSpec): ResolvedComponentLanguageInfo {
  return ResolveComponentLanguageInfo({
    language: ResolveSpecCodeLanguage(spec),
    erasableSyntaxOnly: spec.erasableSyntaxOnly,
    tsxMetadata: spec.tsxMetadata,
  });
}

function buildCompilerOptions(erasableSyntaxOnly: boolean, reactJsx: boolean): ts.CompilerOptions {
  return {
    strict: true,
    noImplicitAny: true,
    strictNullChecks: true,
    strictFunctionTypes: true,
    erasableSyntaxOnly,
    jsx: reactJsx ? ts.JsxEmit.ReactJSX : ts.JsxEmit.React,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowUmdGlobalAccess: true,
    types: [],
    noEmit: true,
    skipLibCheck: true,
  };
}

interface TsxProgramFiles {
  componentPath: string;
  /** The generated contract plus every injected ambient source. */
  contractPaths: string[];
  rootNames: string[];
  virtualFiles: Map<string, TsxVirtualFile>;
}

function ambientFileName(source: TsxAmbientSource, index: number): string {
  const safe = source.name.replace(/[^A-Za-z0-9_$-]/g, '_') || 'ambient';
  return `/virtual/__ambient_${index}_${safe}${source.isDeclarationFile === false ? '.ts' : '.d.ts'}`;
}

function buildProgramFiles(
  spec: ComponentSpec,
  declarations: string,
  ambientSources: readonly TsxAmbientSource[],
): TsxProgramFiles {
  const safeBaseName = (spec.name || 'InteractiveComponent').replace(/[^A-Za-z0-9_$-]/g, '_');
  const isPureTs = ResolveTsxLanguageInfo(spec).language === 'ts';
  const componentPath = isPureTs ? `/virtual/${safeBaseName}.ts` : `/virtual/${safeBaseName}.tsx`;
  const virtualFiles = new Map<string, TsxVirtualFile>([
    [componentPath, { Text: spec.code ?? '', ScriptKind: isPureTs ? ts.ScriptKind.TS : ts.ScriptKind.TSX }],
    // `.ts`, not `.d.ts`: skipLibCheck would silently skip a declaration file, hiding generator defects.
    [`/virtual/${safeBaseName}.contract.ts`, { Text: declarations, ScriptKind: ts.ScriptKind.TS }],
  ]);
  ambientSources.forEach((source, i) => {
    virtualFiles.set(ambientFileName(source, i), { Text: source.content, ScriptKind: ts.ScriptKind.TS });
  });
  const contractPaths = [...virtualFiles.keys()].filter((p) => p !== componentPath);
  return {
    componentPath,
    contractPaths,
    rootNames: [REACT_TYPES_ENTRY, ...contractPaths, componentPath],
    virtualFiles,
  };
}

function requireSourceFile(program: ts.Program, fileName: string): ts.SourceFile {
  const file = program.getSourceFile(fileName);
  if (!file) {
    throw new Error(`TSX type check: virtual file "${fileName}" was not loaded into the program.`);
  }
  return file;
}

function collectComponentDiagnostics(program: ts.Program, component: ts.SourceFile): {
  diagnostics: TsxDiagnostic[];
  nativeErasableSpans: DiagnosticSpan[];
} {
  const diagnostics: TsxDiagnostic[] = [];
  const nativeErasableSpans: DiagnosticSpan[] = [];
  for (const diag of program.getSyntacticDiagnostics(component)) {
    diagnostics.push(mapTsDiagnostic(diag, true));
  }
  for (const diag of program.getSemanticDiagnostics(component)) {
    diagnostics.push(mapTsDiagnostic(diag, false));
    if (isErasableDiagnosticCode(diag.code) && diag.start !== undefined) {
      nativeErasableSpans.push({ start: diag.start, end: diag.start + (diag.length ?? 0) });
    }
  }
  return { diagnostics, nativeErasableSpans };
}

function collectContractDiagnostics(program: ts.Program, contracts: readonly ts.SourceFile[]): TsxDiagnostic[] {
  const diagnostics: TsxDiagnostic[] = [];
  for (const file of contracts) {
    const fileDiagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
    for (const diag of fileDiagnostics) {
      diagnostics.push({ ...mapTsDiagnostic(diag, false), category: 'contract' });
    }
  }
  return diagnostics;
}

/**
 * Global diagnostics (e.g. a duplicate global declared in two contract files) have no file; they
 * are reported against the contract because only the generator or an injected source can cause them.
 */
function collectGlobalDiagnostics(program: ts.Program): TsxDiagnostic[] {
  return program.getGlobalDiagnostics().map((diag) => ({ ...mapTsDiagnostic(diag, false), category: 'contract' }));
}

function runTypeCheck(
  spec: ComponentSpec,
  generated: GeneratedDeclarationsResult,
  ambientSources: readonly TsxAmbientSource[],
  langInfo: Pick<ResolvedComponentLanguageInfo, 'erasableSyntaxOnly' | 'jsxTransform' | 'disallowedSyntax'>,
): TsxDiagnostic[] {
  const compilerOptions = buildCompilerOptions(langInfo.erasableSyntaxOnly, langInfo.jsxTransform === 'react-jsx');
  const files = buildProgramFiles(spec, generated.declarations, ambientSources);
  const host = CreateTsxCompilerHost(files.virtualFiles, compilerOptions);
  const program = ts.createProgram(files.rootNames, compilerOptions, host);
  const componentFile = requireSourceFile(program, files.componentPath);

  const component = collectComponentDiagnostics(program, componentFile);
  const raw = [
    ...component.diagnostics,
    ...collectExplicitAnyDiagnostics(componentFile),
    ...collectContractDiagnostics(program, files.contractPaths.map((p) => requireSourceFile(program, p))),
    ...collectGlobalDiagnostics(program),
  ];
  if (langInfo.erasableSyntaxOnly) {
    raw.push(...collectDisallowedSyntaxDiagnostics(componentFile, langInfo.disallowedSyntax, component.nativeErasableSpans));
  }
  return deduplicateDiagnostics(raw);
}

/**
 * Server-side TypeScript verification service (Gate G8) for TSX {@link ComponentSpec}s.
 *
 * Generates strict, bridge-accurate `.d.ts` declarations via {@link GenerateComponentSpecDeclarations},
 * runs the real TypeScript compiler API with `strict: true`, real `@types/react` JSX/event types and
 * `erasableSyntaxOnly` enforcement, assigns tiered severities (contract defects and undeclared-but-real
 * fields are `medium`), applies the caller's extension points, and returns deterministic diagnostics
 * plus a SHA-256 contract stamp.
 */
export function TypeCheckTsxComponentSpec(
  spec: ComponentSpec,
  options?: TsxTypeCheckOptions,
): TsxTypeCheckResult {
  const startedAt = Date.now();
  const resolved = ResolveTsxLanguageInfo(spec);
  const langInfo = {
    erasableSyntaxOnly: options?.erasableSyntaxOnly ?? resolved.erasableSyntaxOnly,
    jsxTransform: options?.jsxTransform ?? resolved.jsxTransform,
    disallowedSyntax: options?.disallowedSyntax ?? resolved.disallowedSyntax,
  };
  const ambientSources = options?.ambientSources ?? [];
  const generated = GenerateComponentSpecDeclarations(spec, options);

  const diagnostics = AssignTsxDiagnosticSeverity(
    runTypeCheck(spec, generated, ambientSources, langInfo),
    { UndeclaredEntityFields: generated.undeclaredEntityFields },
    options,
  );
  const valid = diagnostics.every((d) => d.severity !== 'critical' && d.severity !== 'high');

  return {
    valid,
    passed: valid,
    diagnostics,
    violations: toViolations(diagnostics),
    declarations: generated.declarations,
    contractHash: computeGateG8Hash(generated.contractHash, spec.code ?? '', langInfo.erasableSyntaxOnly, ambientSources),
    erasableSyntaxOnly: langInfo.erasableSyntaxOnly,
    durationMs: Date.now() - startedAt,
    warnings: generated.warnings,
  };
}
