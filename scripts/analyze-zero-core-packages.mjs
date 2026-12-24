#!/usr/bin/env node
/**
 * Deterministic Monorepo Dependency-Graph Topological Sort Analyzer
 *
 * Parses every `packages/**\/package.json`, computes transitive `@memberjunction/*`
 * dependency closures (dependencies + peerDependencies + optionalDependencies),
 * runs Kahn's topological sort, and mathematically identifies every package with
 * ZERO transitive dependency on `@memberjunction/core`, `@memberjunction/core-entities`,
 * database providers, or MJ server/metadata infrastructure.
 *
 * Usage:
 *   node scripts/analyze-zero-core-packages.mjs          # human-readable summary
 *   node scripts/analyze-zero-core-packages.mjs --json   # JSON output for HTML guide
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PACKAGES_DIR = path.join(REPO_ROOT, 'packages');

const SKIP_DIRS = new Set(['node_modules', 'dist', '.angular', 'out-tsc', 'generated', '.git', 'coverage']);

/** Explicit forbidden roots representing MJ runtime/core/DB/server/metadata infrastructure. */
const FORBIDDEN_PACKAGES = new Set([
  '@memberjunction/core',
  '@memberjunction/core-entities',
  '@memberjunction/core-entities-server',
  '@memberjunction/sqlserver-dataprovider',
  '@memberjunction/postgresql-dataprovider',
  '@memberjunction/graphql-dataprovider',
  '@memberjunction/generic-database-provider',
  '@memberjunction/server',
  '@memberjunction/server-bootstrap',
  '@memberjunction/server-bootstrap-lite',
  '@memberjunction/data-context',
  '@memberjunction/data-context-server',
  '@memberjunction/core-actions',
  '@memberjunction/actions',
  '@memberjunction/actions-base',
]);

const FORBIDDEN_NAME_PATTERN = /(dataprovider|server-bootstrap|core-entities)/;

function isForbidden(pkgName) {
  return FORBIDDEN_PACKAGES.has(pkgName) || FORBIDDEN_NAME_PATTERN.test(pkgName);
}

function collectPackageJsonFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectPackageJsonFiles(full, out);
    } else if (entry.isFile() && entry.name === 'package.json') {
      out.push(full);
    }
  }
  return out;
}

function extractInternalDepEdges(pkgJson, knownNames) {
  const deps = new Set();
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    const map = pkgJson[field];
    if (!map || typeof map !== 'object') continue;
    for (const depName of Object.keys(map)) {
      if (depName.startsWith('@memberjunction/') && knownNames.has(depName)) {
        deps.add(depName);
      }
    }
  }
  return [...deps].sort();
}

function extractAllMjDeps(pkgJson) {
  const deps = new Set();
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    const map = pkgJson[field];
    if (!map || typeof map !== 'object') continue;
    for (const depName of Object.keys(map)) {
      if (depName.startsWith('@memberjunction/')) {
        deps.add(depName);
      }
    }
  }
  return [...deps].sort();
}

function classifyPillar(pkg) {
  const n = pkg.name;
  const dir = pkg.relDir;
  const layer = pkg.mjUILayer || '';

  // Pillar 4: Standalone Framework UI Libraries (L1A Angular & L1R React / Next.js)
  if (
    layer === 'L1A' ||
    layer === 'L1R' ||
    n === '@memberjunction/display-react' ||
    dir.startsWith('packages/Angular/')
  ) {
    if (n === '@memberjunction/ng-public-host') {
      return { pillar: 'foundation', subGroup: 'Public Host & Theming' };
    }
    return {
      pillar: 'framework-ui',
      subGroup: layer === 'L1R' || n === '@memberjunction/display-react'
        ? 'React / Next.js (L1R)'
        : layer === 'L1A'
          ? 'Angular Display Widgets (L1A)'
          : 'Angular UI Kit & Helpers',
    };
  }

  // Pillar 3: Standalone Headless UI & Visualization Cores (L0 + L1)
  if (
    n === '@memberjunction/ui-primitives-core' ||
    n === '@memberjunction/display-core' ||
    n === '@memberjunction/geo-maps' ||
    n === '@memberjunction/graph' ||
    n === '@memberjunction/ai-diagrams'
  ) {
    return {
      pillar: 'headless-ui',
      subGroup: n === '@memberjunction/geo-maps' ? 'L1 Visualization Engine' : 'L0 / L1 Core',
    };
  }

  // Pillar 2: Standalone AI Abstraction & Provider Drivers
  if (
    n === '@memberjunction/ai' ||
    n.startsWith('@memberjunction/ai-') ||
    dir.startsWith('packages/AI/')
  ) {
    let subGroup = 'AI Abstraction & Tooling';
    if (dir.startsWith('packages/AI/Providers/')) {
      subGroup = 'AI Provider Drivers';
    } else if (n === '@memberjunction/ai' || n === '@memberjunction/ai-realtime-client') {
      subGroup = 'Core AI SDK';
    }
    return { pillar: 'ai-sdk', subGroup };
  }

  // Pillar 1: Foundation & Utility Roots
  return { pillar: 'foundation', subGroup: 'Foundation & Utility Roots' };
}

function runTopologicalSort(nodes, depsByName) {
  const inDegree = new Map();
  const dependents = new Map();
  for (const name of nodes) {
    inDegree.set(name, 0);
    dependents.set(name, []);
  }

  for (const name of nodes) {
    const deps = (depsByName.get(name) || []).filter((d) => inDegree.has(d));
    inDegree.set(name, deps.length);
    for (const d of deps) {
      dependents.get(d).push(name);
    }
  }

  const queue = [...nodes].filter((n) => inDegree.get(n) === 0).sort();
  const sorted = [];
  const depth = new Map();
  for (const root of queue) depth.set(root, 0);

  while (queue.length > 0) {
    const curr = queue.shift();
    sorted.push(curr);
    const currDepth = depth.get(curr) ?? 0;
    const nextList = [...(dependents.get(curr) || [])].sort();
    for (const next of nextList) {
      depth.set(next, Math.max(depth.get(next) ?? 0, currDepth + 1));
      const rem = inDegree.get(next) - 1;
      inDegree.set(next, rem);
      if (rem === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }

  const cycles = [...nodes].filter((n) => !sorted.includes(n)).sort();
  return { sorted, depth, cycles };
}

function analyze() {
  const files = collectPackageJsonFiles(PACKAGES_DIR).sort();
  const packages = new Map();
  let totalManifests = 0;

  for (const file of files) {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!json.name) continue;
    totalManifests += 1;
    if (!json.name.startsWith('@memberjunction/')) continue;
    packages.set(json.name, {
      name: json.name,
      version: json.version || '',
      description: json.description || '',
      relDir: path.relative(REPO_ROOT, path.dirname(file)).replace(/\\/g, '/'),
      mjUILayer: json.mjUILayer || null,
      mjUILayerExports: json.mjUILayerExports || null,
      license: json.license || 'BUSL-1.1',
      private: Boolean(json.private),
      json,
    });
  }

  const allNames = [...packages.keys()].sort();
  const knownSet = new Set(allNames);
  const directDeps = new Map();
  const allMjDeps = new Map();

  for (const name of allNames) {
    const pkg = packages.get(name);
    directDeps.set(name, extractInternalDepEdges(pkg.json, knownSet));
    allMjDeps.set(name, extractAllMjDeps(pkg.json));
  }

  // Transitive closure with cycle guard
  const closureCache = new Map();
  function getClosure(name, visiting = new Set()) {
    if (closureCache.has(name)) return closureCache.get(name);
    if (visiting.has(name)) return new Set();
    visiting.add(name);
    const closure = new Set();
    for (const d of allMjDeps.get(name) || []) {
      closure.add(d);
      if (packages.has(d)) {
        for (const t of getClosure(d, visiting)) {
          closure.add(t);
        }
      }
    }
    visiting.delete(name);
    closureCache.set(name, closure);
    return closure;
  }

  const zeroCoreNames = [];
  for (const name of allNames) {
    const closure = getClosure(name);
    const forbiddenSelf = isForbidden(name);
    const forbiddenTransitive = [...closure].some((d) => isForbidden(d));
    if (!forbiddenSelf && !forbiddenTransitive) {
      zeroCoreNames.push(name);
    }
  }

  const fullTopo = runTopologicalSort(allNames, directDeps);
  const zeroTopo = runTopologicalSort(zeroCoreNames, directDeps);

  // Double-check forbidden third-party packages
  const forbiddenThirdParty = [];
  for (const file of files) {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies']) {
      const map = json[field];
      if (!map || typeof map !== 'object') continue;
      for (const dep of Object.keys(map)) {
        if (/dhtmlx|ag-grid-enterprise/i.test(dep)) {
          forbiddenThirdParty.push({ package: json.name, field, dep });
        }
      }
    }
  }

  const catalog = zeroTopo.sorted.map((name, idx) => {
    const pkg = packages.get(name);
    const { pillar, subGroup } = classifyPillar(pkg);
    const closure = [...getClosure(name)].filter((d) => zeroCoreNames.includes(d)).sort();
    return {
      name: pkg.name,
      version: pkg.version,
      description: pkg.description,
      relDir: pkg.relDir,
      mjUILayer: pkg.mjUILayer,
      mjUILayerExports: pkg.mjUILayerExports,
      license: pkg.license,
      private: pkg.private,
      pillar,
      subGroup,
      topoOrder: idx + 1,
      topoDepth: zeroTopo.depth.get(name) ?? 0,
      deps: (directDeps.get(name) || []).filter((d) => zeroCoreNames.includes(d)),
      transitiveClosure: closure,
      dependents: zeroTopo.sorted.filter((other) => (directDeps.get(other) || []).includes(name)),
    };
  });

  const pillarCounts = {
    foundation: 0,
    'ai-sdk': 0,
    'headless-ui': 0,
    'framework-ui': 0,
  };
  for (const item of catalog) {
    pillarCounts[item.pillar] = (pillarCounts[item.pillar] || 0) + 1;
  }

  return {
    generatedFrom: 'packages/**/package.json',
    totalManifests,
    totalMjPackages: allNames.length,
    zeroCoreCount: catalog.length,
    fullGraphCycles: fullTopo.cycles,
    zeroCoreCycles: zeroTopo.cycles,
    forbiddenThirdPartyHits: forbiddenThirdParty,
    pillarCounts,
    maxTopoDepth: catalog.reduce((max, item) => Math.max(max, item.topoDepth), 0),
    packages: catalog,
  };
}

const result = analyze();
if (process.argv.includes('--json')) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  console.log(`Total manifests scanned: ${result.totalManifests}`);
  console.log(`Total @memberjunction/* packages: ${result.totalMjPackages}`);
  console.log(`Zero-core standalone packages: ${result.zeroCoreCount}`);
  console.log(`Topological max depth: ${result.maxTopoDepth}`);
  console.log(`Cycles in zero-core graph: ${result.zeroCoreCycles.length}`);
  console.log(`Forbidden deps (dhtmlx / ag-grid-enterprise): ${result.forbiddenThirdPartyHits.length}`);
  console.log('Pillar breakdown:', result.pillarCounts);
  for (const pillar of ['foundation', 'ai-sdk', 'headless-ui', 'framework-ui']) {
    const items = result.packages.filter((p) => p.pillar === pillar);
    console.log(`\n=== ${pillar.toUpperCase()} (${items.length}) ===`);
    for (const p of items) {
      const deps = p.deps.map((d) => d.replace('@memberjunction/', '')).join(', ');
      console.log(`  #${String(p.topoOrder).padStart(3, '0')} [d=${p.topoDepth}] ${p.name.padEnd(46)} deps=[${deps}]`);
    }
  }
}
