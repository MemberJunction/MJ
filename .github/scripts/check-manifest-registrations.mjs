#!/usr/bin/env node
/**
 * Class-registration manifest completeness gate.
 *
 * The committed `mj-class-registrations.ts` manifests pull `@RegisterClass` subclasses into
 * bundled apps so tree-shaking cannot drop them. A subclass missing from its package's
 * manifest still compiles and passes unit tests, then silently falls back to the base class
 * at runtime.
 *
 * This check runs statically on committed source and manifests with no build required:
 *
 *   > if a manifest imports from package P, every concrete bootstrap `@RegisterClass` subclass
 *   > exported by P must be imported by that manifest.
 *
 * Non-bootstrap families loaded by other mechanisms (`BaseFormComponent`, `BaseLintRule`,
 * `BaseCLIPlugin`, `BaseTransportDriverFactory`, `BaseResourceComponent`, `BaseDashboard`,
 * `BaseWorkHandler`) and helper scripts under `scripts/` are skipped. Ordering/whitespace drift
 * and `lazy-feature-config.ts` remain covered by the full-suite manifest freshness gate.
 *
 * ## Escape hatch
 *
 * A class that must stay out of a manifest carries, on the decorator line or within the two
 * lines above the class, a marker naming the reason:
 *
 *   // manifest-registration-ok: abstract base, never instantiated directly
 *
 * Exit codes: 0 clean, 1 violations found, 2 misconfiguration (no populated manifests or no
 * registered classes discovered, which would mean this gate silently checks nothing).
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { basename, join, dirname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = process.cwd();
const PACKAGES = join(REPO_ROOT, 'packages');
const MANIFEST_BASENAMES = ['mj-class-registrations.ts', 'class-registrations-manifest.ts'];
const ALLOW_MARKER = 'manifest-registration-ok:';
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', '__tests__', 'coverage', '.turbo', 'scripts']);

/** Every .ts file under packages/, minus build output and tests. */
function collectSourceFiles(dir, out = []) {
   let entries;
   try {
      entries = readdirSync(dir, { withFileTypes: true });
   } catch {
      return out;
   }
   for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
         if (!SKIP_DIRS.has(entry.name)) collectSourceFiles(full, out);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) {
         out.push(full);
      }
   }
   return out;
}

/** Comments hold `@RegisterClass` examples; they are not registrations. */
export function stripComments(text) {
   return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^([ \t]*)\/\/.*$/gm, '$1');
}

/** The nearest package.json name above a file, cached per directory. */
const packageNameCache = new Map();
function owningPackage(file) {
   let dir = dirname(file);
   const seen = [];
   while (dir.startsWith(PACKAGES)) {
      if (packageNameCache.has(dir)) {
         const hit = packageNameCache.get(dir);
         for (const d of seen) packageNameCache.set(d, hit);
         return hit;
      }
      seen.push(dir);
      const pkgPath = join(dir, 'package.json');
      if (existsSync(pkgPath)) {
         let name = null;
         try {
            name = JSON.parse(readFileSync(pkgPath, 'utf8')).name ?? null;
         } catch {
            name = null;
         }
         for (const d of seen) packageNameCache.set(d, name);
         return name;
      }
      dir = dirname(dir);
   }
   for (const d of seen) packageNameCache.set(d, null);
   return null;
}

/**
 * Each manifest's imports, as (identifier -> package) plus the set of packages it draws from.
 * Identifiers are taken from the IMPORT statements rather than the body: the bodies are full of
 * names that collide with entity class names, and an import ties the identifier to its package.
 */
export function parseManifestImports(text) {
   const identifiers = new Map();
   const packages = new Set();
   const byPackage = new Map();
   for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['\"]([^'\"]+)['\"]/g)) {
      const pkg = m[2];
      packages.add(pkg);
      let pkgSet = byPackage.get(pkg);
      if (!pkgSet) {
         pkgSet = new Set();
         byPackage.set(pkg, pkgSet);
      }
      for (const raw of m[1].split(',')) {
         const name = raw.trim().split(/\s+as\s+/)[0].trim();
         if (name) {
            identifiers.set(name, pkg);
            pkgSet.add(name);
         }
      }
   }
   return { identifiers, packages, byPackage };
}

// Base-class families loaded outside the bootstrap class-registration manifests (e.g., lazy
// Angular forms/dashboards/resources, linter rules, CLI plugins, work-queue/transport loaders).
const EXCLUDED_BASE_CLASSES = new Set([
   'BaseFormComponent',
   'BaseLintRule',
   'BaseCLIPlugin',
   'BaseTransportDriverFactory',
   'BaseResourceComponent',
   'BaseDashboard',
   'BaseWorkHandler',
]);

/** An optional trailing `// …` comment after a decorator. */
const TRAILING_COMMENT = String.raw`(?:[ \t]*\/\/[^\n]*)?`;
/** Zero or more further decorators, each `@Name` or `@Name(…)`, each with an optional trailing comment. */
const STACKED_DECORATORS = String.raw`(?:\s*@[A-Za-z_$][\w$.]*(?:\([^)]*\))?` + TRAILING_COMMENT + ')*';
const MONITORED_REGISTRATION_PATTERN = new RegExp(
   String.raw`@RegisterClass\(\s*([A-Za-z0-9_$]+)\b[^)]*\)` +
      TRAILING_COMMENT +
      STACKED_DECORATORS +
      String.raw`\s*export\s+(abstract\s+)?class\s+([A-Za-z0-9_$]+)`,
   'g'
);

/**
 * Every monitored `@RegisterClass(<Base>, …)` class declared in a source file.
 * Concrete-only for non-`BaseEntity` families so shared abstract base classes don't create noise.
 */
export function extractMonitoredRegistrations(raw) {
   const text = stripComments(raw);
   const rawLines = raw.split('\n');
   const out = [];
   const pattern = MONITORED_REGISTRATION_PATTERN;
   pattern.lastIndex = 0;
   let match;
   while ((match = pattern.exec(text))) {
      const baseClass = match[1];
      const isAbstract = Boolean(match[2]);
      const className = match[3];
      if (EXCLUDED_BASE_CLASSES.has(baseClass)) continue;
      if (match[0].includes('${') || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(className)) continue;
      if (baseClass !== 'BaseEntity' && isAbstract) continue;
      const lineIndex = text.slice(0, match.index).split('\n').length - 1;
      // The marker may sit just above the class, below any stacked decorators.
      const classLineIndex = lineIndex + match[0].split('\n').length - 1;
      const window = rawLines.slice(Math.max(0, lineIndex - 2), Math.max(classLineIndex, lineIndex + 2) + 1).join('\n');
      out.push({ className, baseClass, lineIndex, allowed: window.includes(ALLOW_MARKER) });
   }
   return out;
}

/**
 * Every `@RegisterClass(BaseEntity, …)` class declared in a source file.
 *
 * Takes RAW text (not comment-stripped) because the allow marker lives in a comment, and skips
 * matches that carry a `${…}` substitution or a non-identifier name: CodeGen's own emitters hold
 * `@RegisterClass(BaseEntity, '${entity.Name}') export class ${sClassName}` inside template
 * literals, which is the generator's output rather than a registration in that file.
 *
 * Other decorators may sit between the registration and `export class` (`@Injectable()`, a
 * decorator with arguments, one with a trailing `//` comment), so a subclass that gains a second
 * decorator does not silently drop out of the scan. Anything that is not a decorator in between
 * ends the match, so a registration is never credited to an unrelated class further down.
 * Known blind spot: a `)` inside the `@RegisterClass(…)` arguments, or inside a stacked
 * decorator's arguments, ends the match early. Nothing in the repo does either today.
 */
export function extractBaseEntityRegistrations(raw) {
   return extractMonitoredRegistrations(raw)
      .filter((r) => r.baseClass === 'BaseEntity')
      .map(({ className, lineIndex, allowed }) => ({ className, lineIndex, allowed }));
}

function readManifests() {
   const files = collectSourceFiles(PACKAGES).filter((f) => MANIFEST_BASENAMES.includes(basename(f)));
   return files.map((file) => {
      const { identifiers, packages, byPackage } = parseManifestImports(readFileSync(file, 'utf8'));
      return { file, relPath: relative(REPO_ROOT, file), identifiers, packages, byPackage };
   });
}

const SIBLING_MANIFEST_PAIRS = [
   { fullPrefix: 'packages/ServerBootstrap/', litePrefix: 'packages/ServerBootstrapLite/' },
   { fullPrefix: 'packages/Angular/Bootstrap/', litePrefix: 'packages/Angular/BootstrapLite/' },
];

export function findSiblingParityViolations(manifests) {
   const parityViolations = [];
   for (const pair of SIBLING_MANIFEST_PAIRS) {
      const fullManifest = manifests.find((m) => m.relPath.replaceAll('\\', '/').startsWith(pair.fullPrefix));
      const liteManifest = manifests.find((m) => m.relPath.replaceAll('\\', '/').startsWith(pair.litePrefix));
      if (!fullManifest || !liteManifest) continue;

      for (const pkg of liteManifest.packages) {
         if (!fullManifest.packages.has(pkg)) continue;
         const fullClasses = fullManifest.byPackage.get(pkg) ?? new Set();
         const liteClasses = liteManifest.byPackage.get(pkg) ?? new Set();
         for (const cls of fullClasses) {
            if (!liteClasses.has(cls)) {
               parityViolations.push({
                  className: cls,
                  pkg,
                  missingFrom: liteManifest.relPath,
                  presentIn: fullManifest.relPath,
               });
            }
         }
         for (const cls of liteClasses) {
            if (!fullClasses.has(cls)) {
               parityViolations.push({
                  className: cls,
                  pkg,
                  missingFrom: fullManifest.relPath,
                  presentIn: liteManifest.relPath,
               });
            }
         }
      }
   }
   return parityViolations;
}

/** Which root script regenerates a given manifest, read from package.json rather than hardcoded. */
function regenerationScripts(manifestRelPath) {
   let scripts = {};
   try {
      scripts = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts ?? {};
   } catch {
      return [];
   }
   const needle = manifestRelPath.replace(/^\.\//, '');
   return Object.entries(scripts)
      .filter(([name, body]) => name.startsWith('mj:manifest') && typeof body === 'string' && body.includes(needle))
      .map(([name]) => name);
}

function main() {
   if (!existsSync(PACKAGES)) {
      console.error('check:manifest-registrations — no packages/ directory; run from the repository root.');
      process.exit(2);
   }
   const manifests = readManifests();
   if (!manifests.some((m) => m.packages.size > 0)) {
      console.error('check:manifest-registrations — found no populated class-registration manifests. This gate would check nothing.');
      process.exit(2);
   }

   const sourceFiles = collectSourceFiles(PACKAGES).filter((f) => !MANIFEST_BASENAMES.includes(basename(f)));
   const violations = [];
   let scanned = 0;
   let allowed = 0;

   for (const file of sourceFiles) {
      let raw;
      try {
         raw = readFileSync(file, 'utf8');
      } catch {
         continue;
      }
      if (!raw.includes('@RegisterClass')) continue;
      for (const hit of extractMonitoredRegistrations(raw)) {
         if (hit.allowed) {
            allowed++;
            continue;
         }
         const className = hit.className;
         scanned++;
         const pkg = owningPackage(file);
         if (!pkg) continue;
         const covering = manifests.filter((m) => m.packages.has(pkg));
         if (covering.length === 0) continue; // nothing ships this package's registrations
         const missing = covering.filter((m) => !(m.byPackage.get(pkg)?.has(className)));
         if (missing.length > 0) {
            violations.push({ className, pkg, file: relative(REPO_ROOT, file), missing: missing.map((m) => m.relPath) });
         }
      }
   }

   const parityViolations = findSiblingParityViolations(manifests);

   if (scanned === 0 && allowed === 0) {
      console.error('check:manifest-registrations — found no monitored @RegisterClass classes in packages/. This gate would check nothing.');
      process.exit(2);
   }

   if (violations.length === 0 && parityViolations.length === 0) {
      console.log(
         `✅ check:manifest-registrations — ${scanned} monitored registration(s) across ${manifests.length} manifest(s); ` +
            `all present${allowed ? `, ${allowed} allow-marked` : ''}.`
      );
      return;
   }

   console.error(
      `❌ check:manifest-registrations — ${violations.length} missing source registration(s), ` +
         `${parityViolations.length} sibling manifest parity drift(s):\n`
   );
   const scriptsToRun = new Set();
   for (const v of violations) {
      console.error(`  ${v.className}`);
      console.error(`    declared in : ${v.file}  (${v.pkg})`);
      console.error(`    missing from: ${v.missing.join('\n                  ')}`);
      for (const m of v.missing) for (const s of regenerationScripts(m)) scriptsToRun.add(s);
   }
   for (const p of parityViolations) {
      console.error(`  ${p.className} (${p.pkg})`);
      console.error(`    present in  : ${p.presentIn}`);
      console.error(`    missing from: ${p.missingFrom}`);
      for (const s of regenerationScripts(p.missingFrom)) scriptsToRun.add(s);
   }
   console.error('\nA class missing here compiles and tests green, then the app instantiates the BASE class at runtime.');
   console.error('PR CI cannot catch this any other way: the freshness gate that regenerates and diffs the manifests');
   console.error("needs a fully built tree, so it runs only on full-suite builds (a push to `next`), never on a PR.\n");
   if (scriptsToRun.size > 0) {
      console.error('Regenerate with:');
      for (const s of [...scriptsToRun].sort()) console.error(`  pnpm run ${s}`);
      console.error('\nRun these on a FULLY BUILT tree. On a partly built one the generators emit hundreds of spurious');
      console.error('lines for packages whose dist is missing.');
   }
   console.error(`\nIf a class genuinely belongs outside the manifests, mark it: // ${ALLOW_MARKER} <reason>`);
   process.exit(1);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
   main();
}
