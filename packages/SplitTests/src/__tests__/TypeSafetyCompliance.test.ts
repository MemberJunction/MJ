import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

function collectTypeScriptFiles(rootDir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTypeScriptFiles(fullPath));
    } else if (entry.isFile() && extname(entry.name) === '.ts') {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function findForbiddenWeakTypeKeywords(filePath: string): Array<{ Line: number; Kind: string }> {
  const sourceText = readFileSync(filePath, 'utf8');
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const violations: Array<{ Line: number; Kind: string }> = [];

  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword || node.kind === ts.SyntaxKind.UnknownKeyword) {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      violations.push({
        Line: pos.line + 1,
        Kind: node.kind === ts.SyntaxKind.AnyKeyword ? 'any' : 'unknown',
      });
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return violations;
}

describe('SplitTests strict TypeScript AST compliance', () => {
  const repoRoot = resolve(__dirname, '../../../..');
  const packageSrcDirs = [
    resolve(repoRoot, 'packages/SplitTests/src'),
    resolve(repoRoot, 'packages/SplitTestsClient/src'),
  ];

  it('contains zero forbidden any or unknown type keywords across @memberjunction/split-tests and @memberjunction/split-tests-client', () => {
    const files = packageSrcDirs.flatMap((dir) => collectTypeScriptFiles(dir));
    expect(files.length).toBeGreaterThan(10);

    const allViolations: string[] = [];
    for (const file of files) {
      for (const v of findForbiddenWeakTypeKeywords(file)) {
        allViolations.push(`${relative(repoRoot, file)}:${v.Line}: forbidden '${v.Kind}' type`);
      }
    }

    expect(allViolations).toEqual([]);
  });
});
