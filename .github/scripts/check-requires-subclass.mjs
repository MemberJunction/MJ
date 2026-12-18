#!/usr/bin/env node
/**
 * CI gate: an abstract class the ClassFactory resolves by key must say what a missing key means (#7922).
 *
 * `ClassFactory.CreateInstance(Base, key)` never returns null. When no subclass is registered for the key
 * it returns `new Base()`. TypeScript's `abstract` does not exist at runtime, so for an abstract base that
 * is a hollow object: every `if (!instance)` guard after the call is dead code, and the first call to an
 * abstract member fails as "x is not a function", after the caller has taken locks or written rows.
 *
 * So every abstract class that leaves abstract members without a body, its own or inherited, and that the
 * factory knows, must carry one of these decorators. The factory knows a class that is passed by name to
 * CreateInstance / TryCreateInstance (or the Async forms), or that subclasses are registered against with
 * @RegisterClass or ClassFactory.Register. The second form matters because a call can hold the base in a
 * variable. The markers are not inherited, so an abstract subclass needs its own.
 *
 *   @RequiresSubclass()            a missing key is an error: CreateInstance throws and names the key
 *   @OptionalKeyedSpecialization() falling back to the base is intended
 *
 * The baseline lists the bases that had neither when this gate was added. Do not add to it. Before you
 * mark one of those, check its callers: some rely on getting an object back, and have to move to
 * TryCreateInstance first. A baseline entry that is no longer needed fails the gate, so the list shrinks.
 *
 * Classes are matched by name, because the scan has no type information. Baseline entries also carry the
 * file (`path#Class`), so an entry does not excuse a new class of the same name somewhere else.
 *
 * Usage:
 *   node check-requires-subclass.mjs                    # scan packages/
 *   node check-requires-subclass.mjs --root <dir>       # scan <dir> instead
 *   node check-requires-subclass.mjs --baseline <file>  # use another baseline
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_BASELINE = fileURLToPath(new URL('./requires-subclass-baseline.json', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'generated', '__tests__', '__mocks__', '.git', '.angular', '.turbo']);
const FACTORY_METHODS = new Set(['CreateInstance', 'CreateInstanceAsync', 'TryCreateInstance', 'TryCreateInstanceAsync']);
const MARKERS = new Set(['RequiresSubclass', 'OptionalKeyedSpecialization']);

const REGISTER_DECORATORS = new Set(['RegisterClass', 'RegisterClassEx']);

const hasModifier = (node, kind) => (node.modifiers ?? []).some((m) => m.kind === kind);

const memberNames = (node, isAbstract) =>
  node.members.filter((m) => m.name && hasModifier(m, ts.SyntaxKind.AbstractKeyword) === isAbstract).map((m) => m.name.getText());

/** Name of a decorator: `@Foo()` and `@Foo` both give `Foo`. */
function decoratorName(decorator) {
  const e = ts.isCallExpression(decorator.expression) ? decorator.expression.expression : decorator.expression;
  return ts.isIdentifier(e) ? e.text : null;
}

/** The class a call makes known to the factory as a base, or null. `@RegisterClass(Base, key)` is a call too. */
function factoryBase(call) {
  const [first] = call.arguments;
  if (!first || !ts.isIdentifier(first)) return null;
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return REGISTER_DECORATORS.has(callee.text) ? first.text : null;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const registers = callee.name.text === 'Register' && /ClassFactory$/.test(callee.expression.getText());
  return registers || FACTORY_METHODS.has(callee.name.text) ? first.text : null;
}

/** Name of the class a class extends, when it is a plain identifier. */
function parentName(node) {
  const parent = node.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
  return parent && ts.isIdentifier(parent) ? parent.text : null;
}

/**
 * The abstract classes one file declares (`{ name, line, parent, abstractMembers, concreteMembers, marked }`)
 * and the names of the bases it makes known to the factory.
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
        parent: parentName(node),
        abstractMembers: memberNames(node, true),
        concreteMembers: memberNames(node, false),
        marked: (ts.getDecorators(node) ?? []).some((d) => MARKERS.has(decoratorName(d))),
      });
    }
    const base = ts.isCallExpression(node) ? factoryBase(node) : null;
    if (base) resolved.push(base);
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

/** Whether an abstract class leaves a member without a body: one of its own, or one an ancestor declares. */
function isHollow(cls, byName) {
  const implemented = new Set();
  const seen = new Set();
  for (let c = cls; c && !seen.has(c); c = byName.get(c.parent)) {
    seen.add(c);
    if (c.abstractMembers.some((m) => !implemented.has(m))) return true;
    c.concreteMembers.forEach((m) => implemented.add(m));
  }
  return false;
}

/** Every unmarked hollow class under `root` that the factory knows: `{ key, name, file, line }`, by key. */
export function FindUnmarkedBases(root) {
  const classes = [];
  const resolved = new Set();
  const files = sourceFiles(root);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    // Parsing is the slow part, and most files have neither.
    if (!/\babstract\s+class\b|CreateInstance|RegisterClass|ClassFactory/.test(text)) continue;
    const scan = ScanSource(text, file);
    scan.resolved.forEach((name) => resolved.add(name));
    const path = relative(root, file).split(sep).join('/');
    classes.push(...scan.classes.map((c) => ({ ...c, file: path, key: `${path}#${c.name}` })));
  }
  const byName = new Map(classes.map((c) => [c.name, c]));
  const unmarked = classes
    .filter((c) => !c.marked && resolved.has(c.name) && isHollow(c, byName))
    .sort((a, b) => a.key.localeCompare(b.key));
  return { scanned: files.length, unmarked };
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
  const names = new Set(unmarked.map((u) => u.key));
  const added = unmarked.filter((u) => !baseline.has(u.key));
  const stale = [...baseline].filter((name) => !names.has(name));

  for (const u of added) {
    console.error(`${u.file}:${u.line}  ${u.name} is abstract and a ClassFactory base, but has no @RequiresSubclass()`);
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
