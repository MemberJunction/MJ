#!/usr/bin/env node
/**
 * CI gate: an abstract class the ClassFactory resolves by key must say what a missing key means (#7922).
 *
 * `ClassFactory.CreateInstance(Base, key)` never returns null. When no subclass is registered for the key
 * it returns `new Base()`. TypeScript's `abstract` does not exist at runtime, so for an abstract base that
 * is a hollow object: every `if (!instance)` guard after the call is dead code, and the first call to an
 * abstract member fails as "x is not a function", after the caller has taken locks or written rows.
 *
 * So every abstract class with abstract members that is passed to CreateInstance / TryCreateInstance (or
 * the Async forms) by name must carry one of these decorators:
 *
 *   @RequiresSubclass()            a missing key is an error: CreateInstance throws and names the key
 *   @OptionalKeyedSpecialization() falling back to the base is intended
 *
 * The baseline lists the bases that had neither when this gate was added. Do not add to it. Before you
 * mark one of those, check its callers: some rely on getting an object back, and have to move to
 * TryCreateInstance first. A baseline entry that is no longer needed fails the gate, so the list shrinks.
 *
 * Classes are matched by name, because the scan has no type information.
 *
 * Usage:
 *   node check-requires-subclass.mjs                    # scan packages/
 *   node check-requires-subclass.mjs --root <dir>       # scan <dir> instead
 *   node check-requires-subclass.mjs --baseline <file>  # use another baseline
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_BASELINE = fileURLToPath(new URL('./requires-subclass-baseline.json', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'generated', '__tests__', '__mocks__', '.git', '.angular', '.turbo']);
const FACTORY_METHODS = new Set(['CreateInstance', 'CreateInstanceAsync', 'TryCreateInstance', 'TryCreateInstanceAsync']);
const MARKERS = new Set(['RequiresSubclass', 'OptionalKeyedSpecialization']);

const hasModifier = (node, kind) => (node.modifiers ?? []).some((m) => m.kind === kind);

/** Name of a decorator: `@Foo()` and `@Foo` both give `Foo`. */
function decoratorName(decorator) {
  const e = ts.isCallExpression(decorator.expression) ? decorator.expression.expression : decorator.expression;
  return ts.isIdentifier(e) ? e.text : null;
}

/**
 * The abstract classes one file declares (`{ name, line, abstractMembers, marked }`) and the class names it
 * passes to a ClassFactory method.
 */
export function ScanSource(sourceText, fileName = 'file.ts') {
  const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const classes = [];
  const resolved = [];
  const visit = (node) => {
    if (ts.isClassDeclaration(node) && node.name && hasModifier(node, ts.SyntaxKind.AbstractKeyword)) {
      classes.push({
        name: node.name.text,
        line: ts.getLineAndCharacterOfPosition(sf, node.name.getStart()).line + 1,
        abstractMembers: node.members.filter((m) => hasModifier(m, ts.SyntaxKind.AbstractKeyword)).length,
        marked: (ts.getDecorators(node) ?? []).some((d) => MARKERS.has(decoratorName(d))),
      });
    }
    if (
      ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      FACTORY_METHODS.has(node.expression.name.text) && node.arguments.length > 0 && ts.isIdentifier(node.arguments[0])
    ) {
      resolved.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { classes, resolved };
}

function sourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) sourceFiles(path, out);
    } else if (/\.ts$/.test(entry.name) && !/\.(d|test|spec)\.ts$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

/** Every unmarked abstract class under `root` that the factory resolves: `{ name, file, line }`, by name. */
export function FindUnmarkedBases(root) {
  const candidates = [];
  const resolved = new Set();
  const files = sourceFiles(root);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    // Parsing is the slow part, and most files have neither.
    if (!/\babstract\s+class\b|CreateInstance/.test(text)) continue;
    const scan = ScanSource(text, file);
    scan.resolved.forEach((name) => resolved.add(name));
    for (const c of scan.classes) {
      if (c.abstractMembers > 0 && !c.marked) candidates.push({ name: c.name, file: relative(root, file), line: c.line });
    }
  }
  return { scanned: files.length, unmarked: candidates.filter((c) => resolved.has(c.name)).sort((a, b) => a.name.localeCompare(b.name)) };
}

function argument(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : resolve(process.argv[i + 1]);
}

function main() {
  const root = argument('--root', join(REPO_ROOT, 'packages'));
  const baseline = new Set(JSON.parse(readFileSync(argument('--baseline', DEFAULT_BASELINE), 'utf8')).bases);
  const { scanned, unmarked } = FindUnmarkedBases(root);
  if (scanned === 0) {
    console.error(`check-requires-subclass: no source files under ${root}`);
    process.exit(1);
  }
  const names = new Set(unmarked.map((u) => u.name));
  const added = unmarked.filter((u) => !baseline.has(u.name));
  const stale = [...baseline].filter((name) => !names.has(name));

  for (const u of added) {
    console.error(`${u.file}:${u.line}  ${u.name} is abstract and resolved by the ClassFactory, but has no @RequiresSubclass()`);
  }
  if (added.length > 0) {
    console.error(
      '\nWithout it, an unregistered key gives callers an instance whose abstract members do not exist. Add ' +
      '@RequiresSubclass(), or @OptionalKeyedSpecialization() when the base works on its own (@memberjunction/global).',
    );
  }
  for (const name of stale) {
    console.error(`${name} is in requires-subclass-baseline.json but no longer needs to be. Remove it.`);
  }
  if (added.length > 0 || stale.length > 0) process.exit(1);
  console.log(`check-requires-subclass: ${scanned} files scanned, no new unmarked ClassFactory base (${baseline.size} in the baseline).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
