import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import * as ts from 'typescript';
import {
  ResolveComponentLanguageInfo,
  type ComponentSpec,
  type ComponentTsxDisallowedSyntax,
} from '@memberjunction/interactive-component-types';
import type { Violation } from '../component-linter';
import { GenerateComponentSpecDeclarations } from './declaration-generator';
import type {
  TsxDiagnostic,
  TsxDiagnosticCategory,
  TsxTypeCheckOptions,
  TsxTypeCheckResult,
} from './types';

const _require = createRequire(import.meta.url);
const TS_LIB_DIR = path.join(path.dirname(_require.resolve('typescript/package.json')), 'lib');

// Cache parsed TypeScript standard library SourceFiles so repeated Gate G8 checks run in ~15ms.
const libSourceFileCache = new Map<string, ts.SourceFile>();

function getCachedLibSourceFile(
  filePath: string,
  languageVersion: ts.ScriptTarget | ts.CreateSourceFileOptions,
): ts.SourceFile | undefined {
  const cacheKey = `${filePath}:${typeof languageVersion === 'number' ? languageVersion : languageVersion.languageVersion}`;
  const cached = libSourceFileCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  if (!existsSync(filePath)) {
    return undefined;
  }
  const content = readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(filePath, content, languageVersion, true);
  libSourceFileCache.set(cacheKey, sourceFile);
  return sourceFile;
}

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

function createVirtualCompilerHost(
  virtualFiles: ReadonlyMap<string, ts.SourceFile>,
  options: ts.CompilerOptions,
): ts.CompilerHost {
  const defaultHost = ts.createCompilerHost(options, true);
  const target = options.target ?? ts.ScriptTarget.ES2022;

  return {
    ...defaultHost,
    getSourceFile: (fileName, languageVersion) => {
      const virtual = virtualFiles.get(fileName);
      if (virtual) {
        return virtual;
      }
      const normalized = fileName.startsWith('/') ? fileName : path.join(TS_LIB_DIR, fileName);
      if (normalized.startsWith(TS_LIB_DIR)) {
        return getCachedLibSourceFile(normalized, languageVersion ?? target);
      }
      return undefined;
    },
    getDefaultLibFileName: () => path.join(TS_LIB_DIR, 'lib.es2022.full.d.ts'),
    getDefaultLibLocation: () => TS_LIB_DIR,
    fileExists: (fileName) => {
      if (virtualFiles.has(fileName)) return true;
      const normalized = fileName.startsWith('/') ? fileName : path.join(TS_LIB_DIR, fileName);
      return normalized.startsWith(TS_LIB_DIR) && existsSync(normalized);
    },
    readFile: (fileName) => {
      const virtual = virtualFiles.get(fileName);
      if (virtual) return virtual.text;
      const normalized = fileName.startsWith('/') ? fileName : path.join(TS_LIB_DIR, fileName);
      if (normalized.startsWith(TS_LIB_DIR) && existsSync(normalized)) {
        return readFileSync(normalized, 'utf8');
      }
      return undefined;
    },
    writeFile: () => undefined,
    getCurrentDirectory: () => '/virtual',
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  };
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
): string {
  return createHash('sha256')
    .update(JSON.stringify({ declarationContractHash, code, erasableSyntaxOnly }))
    .digest('hex');
}

function deduplicateDiagnostics(diagnostics: readonly TsxDiagnostic[]): TsxDiagnostic[] {
  const seen = new Set<string>();
  const unique: TsxDiagnostic[] = [];
  for (const diag of diagnostics) {
    const key = `${diag.code}:${diag.line}:${diag.column}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(diag);
    }
  }
  unique.sort((a, b) => (a.line !== b.line ? a.line - b.line : a.column - b.column));
  return unique;
}

function toViolations(diagnostics: readonly TsxDiagnostic[]): Violation[] {
  return diagnostics.map((diag) => ({
    rule: diag.category === 'erasable-syntax' ? 'tsx-erasable-syntax' : 'tsx-type-check',
    severity: diag.severity,
    line: diag.line,
    column: diag.column,
    message: `TS${diag.code}: ${diag.message}`,
    code: diag.sourceText,
  }));
}

/**
 * Server-side TypeScript verification service (Gate G8) for TSX {@link ComponentSpec}s.
 *
 * Generates strict, bridge-accurate `.d.ts` declarations via {@link GenerateComponentSpecDeclarations},
 * runs the real TypeScript compiler API with `strict: true` and `erasableSyntaxOnly` enforcement,
 * and returns deterministic diagnostics plus a SHA-256 contract stamp.
 */
export function TypeCheckTsxComponentSpec(
  spec: ComponentSpec,
  options?: TsxTypeCheckOptions,
): TsxTypeCheckResult {
  const startedAt = Date.now();
  const langInfo = ResolveComponentLanguageInfo(spec);
  const erasableSyntaxOnly = options?.erasableSyntaxOnly ?? langInfo.erasableSyntaxOnly;
  const jsxTransform = options?.jsxTransform ?? langInfo.jsxTransform;
  const disallowedSyntax = options?.disallowedSyntax ?? langInfo.disallowedSyntax;

  const generated = GenerateComponentSpecDeclarations(spec, options);
  const safeBaseName = (spec.name || 'InteractiveComponent').replace(/[^A-Za-z0-9_$-]/g, '_');
  const contractPath = `/virtual/${safeBaseName}.contract.d.ts`;
  const componentPath = `/virtual/${safeBaseName}.tsx`;
  const sourceCode = spec.code ?? '';

  const compilerOptions: ts.CompilerOptions = {
    strict: true,
    noImplicitAny: true,
    strictNullChecks: true,
    strictFunctionTypes: true,
    erasableSyntaxOnly,
    jsx: jsxTransform === 'react-jsx' ? ts.JsxEmit.ReactJSX : ts.JsxEmit.React,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
  };

  const contractFile = ts.createSourceFile(contractPath, generated.declarations, ts.ScriptTarget.ES2022, true);
  const componentFile = ts.createSourceFile(componentPath, sourceCode, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);

  const virtualFiles = new Map<string, ts.SourceFile>([
    [contractPath, contractFile],
    [componentPath, componentFile],
  ]);

  const host = createVirtualCompilerHost(virtualFiles, compilerOptions);
  const program = ts.createProgram([contractPath, componentPath], compilerOptions, host);

  const rawDiagnostics: TsxDiagnostic[] = [];
  const nativeErasableSpans: DiagnosticSpan[] = [];

  for (const diag of program.getSyntacticDiagnostics(componentFile)) {
    rawDiagnostics.push(mapTsDiagnostic(diag, true));
  }
  for (const diag of program.getSemanticDiagnostics(componentFile)) {
    rawDiagnostics.push(mapTsDiagnostic(diag, false));
    if (isErasableDiagnosticCode(diag.code) && diag.start !== undefined) {
      nativeErasableSpans.push({
        start: diag.start,
        end: diag.start + (diag.length ?? 0),
      });
    }
  }
  for (const diag of program.getSemanticDiagnostics(contractFile)) {
    rawDiagnostics.push({
      ...mapTsDiagnostic(diag, false),
      category: 'contract',
    });
  }

  if (erasableSyntaxOnly) {
    rawDiagnostics.push(
      ...collectDisallowedSyntaxDiagnostics(componentFile, disallowedSyntax, nativeErasableSpans),
    );
  }

  const diagnostics = deduplicateDiagnostics(rawDiagnostics);
  const valid = diagnostics.every((d) => d.severity !== 'critical' && d.severity !== 'high');
  const contractHash = computeGateG8Hash(generated.contractHash, sourceCode, erasableSyntaxOnly);

  return {
    valid,
    passed: valid,
    diagnostics,
    violations: toViolations(diagnostics),
    declarations: generated.declarations,
    contractHash,
    erasableSyntaxOnly,
    durationMs: Date.now() - startedAt,
  };
}
