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

function findWeakTypes(filePath: string): string[] {
    const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
        if (node.kind === ts.SyntaxKind.AnyKeyword || node.kind === ts.SyntaxKind.UnknownKeyword) {
            const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
            found.push(`${line}:${node.kind === ts.SyntaxKind.AnyKeyword ? 'any' : 'unknown'}`);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

describe('@memberjunction/public-pages-core type safety + zero-dependency contract', () => {
    const packageRoot = resolve(__dirname, '../..');
    const srcRoot = resolve(packageRoot, 'src');

    it('contains zero any/unknown type keywords', () => {
        const files = collectTypeScriptFiles(srcRoot);
        expect(files.length).toBeGreaterThan(10);
        const violations = files.flatMap((file) => findWeakTypes(file).map((v) => `${relative(packageRoot, file)}:${v}`));
        expect(violations).toEqual([]);
    });

    it('declares zero runtime dependencies and imports nothing from Angular or @memberjunction', () => {
        const pkg: { dependencies?: Record<string, string>; peerDependencies?: Record<string, string> } = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
        expect(Object.keys(pkg.dependencies ?? {})).toEqual([]);
        expect(Object.keys(pkg.peerDependencies ?? {})).toEqual([]);
        const runtimeFiles = collectTypeScriptFiles(srcRoot).filter((f) => !f.includes('__tests__'));
        for (const file of runtimeFiles) {
            expect(readFileSync(file, 'utf8'), relative(packageRoot, file)).not.toMatch(/from '(?:@angular|@memberjunction)\//);
        }
    });

    it('uses .js extensions on every relative import (native ESM)', () => {
        const runtimeFiles = collectTypeScriptFiles(srcRoot).filter((f) => !f.includes('__tests__'));
        for (const file of runtimeFiles) {
            const bad = readFileSync(file, 'utf8').match(/from '\.{1,2}\/[^']*(?<!\.js)'/g) ?? [];
            expect(bad, relative(packageRoot, file)).toEqual([]);
        }
    });
});
