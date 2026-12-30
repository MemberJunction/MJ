#!/usr/bin/env node
/**
 * Canonical zero-dependency validator for a repository's per-repo release contract
 * (`mj-release.json` or `mj-app.json` `"release"` block).
 *
 * Parity-locked against `schemas/mj-release.schema.json` and `@memberjunction/open-app-engine`'s
 * `MjReleaseContractSchema`. Identical script ships in `MJ/.github/scripts/check-release-contract.mjs`
 * and `open-app-template/.github/scripts/validate-release-contract.mjs` so CI can run before `pnpm install`.
 *
 * Usage:
 *   node <script> [--root <dir>] [--file <path>]
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VALID_REPO_TYPES = new Set(['core', 'open-app', 'tool']);
const VALID_STRATEGIES = new Set(['changesets-npm', 'open-app-bundle', 'none']);
const VALID_EDGE_HITL = new Set(['github-issue', 'pr-approval']);
const VALID_BACKPORT_CATEGORIES = new Set(['security', 'data-loss', 'critical-regression']);
const REPO_SLUG_RE = /^[a-z][a-z0-9-]{1,126}[a-z0-9]$/;
const SQL_SCHEMA_RE = /^_{0,2}[a-zA-Z][a-zA-Z0-9_]{0,60}[a-zA-Z0-9]$/;
const GIT_TAG_PATTERN_RE = /^[^-\s\u0000-\u001f\u007f][^\s\u0000-\u001f\u007f]{0,127}$/;
const NO_EDGE_WHITESPACE_RE = /^\S(?:[^\r\n]*\S)?$/;
const MIN_SPLIT_MAX_LINES = 100; // Matches schemas/mj-release.schema.json
const MAX_SQL_SCHEMA_LENGTH = 63; // PostgreSQL NAMEDATALEN - 1

const TOP_KEYS = new Set([
  '$schema',
  'schemaVersion',
  'repoType',
  'appName',
  'schema',
  'topoDependencies',
  'metadataSync',
  'certification',
  'publish',
  'backport',
  'runbookPath',
]);
const METADATA_SYNC_KEYS = new Set([
  'enabled',
  'includedDirs',
  'excludedOptionalDirs',
  'holdbackUnreleasedGlob',
  'tagPattern',
  'migrationsDir',
  'pgMigrationsDir',
  'pgConvert',
  'splitMaxLines',
  'verifyCodeGenNoDrift',
  'versionSource',
]);
const CERTIFICATION_KEYS = new Set(['enabled', 'worldManifestPath', 'testSuites', 'estateCertifyConfig']);
const TEST_SUITE_KEYS = new Set(['deterministic', 'liveModel', 'uiRegression', 'mjBench']);
const PUBLISH_KEYS = new Set(['strategy', 'dryRunOnly', 'credentialRef', 'hitlPolicy']);
const HITL_KEYS = new Set(['edge', 'lts']);
const BACKPORT_KEYS = new Set(['enabled', 'ltsBranches', 'labels', 'autoProposeCategories']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isNonEmptyNoEdgeWhitespace(v) {
  return typeof v === 'string' && v.length > 0 && NO_EDGE_WHITESPACE_RE.test(v);
}

export function isSafeRelativePath(value) {
  if (!isNonEmptyNoEdgeWhitespace(value) || value.includes('\0')) return false;
  if (path.isAbsolute(value) || value.startsWith('/') || value.startsWith('\\')) return false;
  if (/^[a-zA-Z]:/.test(value)) return false;
  return !value.split(/[/\\]+/).includes('..');
}

function isValidGitTagPattern(value) {
  return typeof value === 'string' && GIT_TAG_PATTERN_RE.test(value);
}

function checkAllowedKeys(obj, allowed, prefix, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(`${prefix ? `${prefix}.` : ''}${key}: unexpected property`);
    }
  }
}

function checkUniqueStringArray(val, fieldPath, errors, options = {}) {
  if (!Array.isArray(val)) {
    errors.push(`${fieldPath}: must be an array`);
    return;
  }
  const seen = new Set();
  for (let i = 0; i < val.length; i++) {
    const item = val[i];
    if (!isNonEmptyNoEdgeWhitespace(item)) {
      errors.push(`${fieldPath}[${i}]: must be a non-empty string without leading/trailing whitespace or newlines`);
      continue;
    }
    if (options.slug && !REPO_SLUG_RE.test(item)) {
      errors.push(`${fieldPath}[${i}]: must match canonical slug /^[a-z][a-z0-9-]{1,126}[a-z0-9]$/`);
    }
    if (options.relativePath && !isSafeRelativePath(item)) {
      errors.push(`${fieldPath}[${i}]: must be a safe relative path without ".." traversal`);
    }
    if (options.allowedValues && !options.allowedValues.has(item)) {
      errors.push(`${fieldPath}[${i}]: invalid value "${item}"`);
    }
    if (seen.has(item)) {
      errors.push(`${fieldPath}[${i}]: duplicate entry "${item}"`);
    }
    seen.add(item);
  }
}

export function validateReleaseContract(contract, options = {}) {
  const errors = [];
  const embedded = options.embedded === true;
  if (!isPlainObject(contract)) {
    return ['Release contract root must be a JSON object'];
  }
  checkAllowedKeys(contract, TOP_KEYS, '', errors);

  if (contract.$schema !== undefined && !isNonEmptyNoEdgeWhitespace(contract.$schema)) {
    errors.push('$schema: must be a non-empty string without leading/trailing whitespace or newlines');
  }
  if (contract.schemaVersion !== '1.0') {
    errors.push('schemaVersion: must be "1.0"');
  }
  if (!embedded || contract.repoType !== undefined) {
    if (!VALID_REPO_TYPES.has(contract.repoType)) {
      errors.push('repoType: must be one of "core", "open-app", "tool"');
    }
  }
  if (contract.appName !== undefined && (typeof contract.appName !== 'string' || !REPO_SLUG_RE.test(contract.appName))) {
    errors.push('appName: must match /^[a-z][a-z0-9-]{1,126}[a-z0-9]$/');
  }
  if (
    contract.schema !== undefined &&
    (typeof contract.schema !== 'string' || contract.schema.length > MAX_SQL_SCHEMA_LENGTH || !SQL_SCHEMA_RE.test(contract.schema))
  ) {
    errors.push(`schema: must be a valid SQL schema identifier (2-${MAX_SQL_SCHEMA_LENGTH} chars)`);
  }
  if (!embedded || contract.topoDependencies !== undefined) {
    checkUniqueStringArray(contract.topoDependencies, 'topoDependencies', errors, { slug: true });
  }
  if (contract.runbookPath !== undefined && !isSafeRelativePath(contract.runbookPath)) {
    errors.push('runbookPath: must be a safe relative path');
  }

  validateMetadataSync(contract.metadataSync, errors);
  validateCertification(contract.certification, errors);
  validatePublish(contract.publish, errors);
  validateBackport(contract.backport, errors);

  const effectiveRepoType = contract.repoType ?? (embedded ? 'open-app' : undefined);
  if (!embedded && effectiveRepoType === 'open-app' && isPlainObject(contract.metadataSync) && contract.metadataSync.enabled === true) {
    if (typeof contract.schema !== 'string' || contract.schema.length === 0) {
      errors.push('schema: required when repoType is "open-app" and metadataSync.enabled is true');
    } else if (contract.schema.toLowerCase() === '__mj') {
      errors.push('schema: Open App schema must not be "__mj" (reserved for Core MJ)');
    }
  }

  return errors;
}

function validateMetadataSync(ms, errors) {
  if (!isPlainObject(ms)) {
    errors.push('metadataSync: must be an object');
    return;
  }
  checkAllowedKeys(ms, METADATA_SYNC_KEYS, 'metadataSync', errors);
  if (typeof ms.enabled !== 'boolean') {
    errors.push('metadataSync.enabled: must be a boolean');
  }
  checkUniqueStringArray(ms.includedDirs, 'metadataSync.includedDirs', errors, { relativePath: true });
  if (ms.enabled === true && Array.isArray(ms.includedDirs) && ms.includedDirs.length === 0) {
    errors.push('metadataSync.includedDirs: must be non-empty when metadataSync.enabled is true');
  }
  if (ms.excludedOptionalDirs !== undefined) {
    checkUniqueStringArray(ms.excludedOptionalDirs, 'metadataSync.excludedOptionalDirs', errors, { relativePath: true });
  }
  if (ms.holdbackUnreleasedGlob !== undefined && !isSafeRelativePath(ms.holdbackUnreleasedGlob)) {
    errors.push('metadataSync.holdbackUnreleasedGlob: must be a safe relative path/glob');
  }
  if (ms.tagPattern !== undefined && !isValidGitTagPattern(ms.tagPattern)) {
    errors.push('metadataSync.tagPattern: must be a valid git tag glob pattern (1-128 chars, no leading "-", whitespace, or control chars)');
  }
  if (!isSafeRelativePath(ms.migrationsDir)) {
    errors.push('metadataSync.migrationsDir: must be a safe relative path');
  }
  if (ms.pgMigrationsDir !== undefined && !isSafeRelativePath(ms.pgMigrationsDir)) {
    errors.push('metadataSync.pgMigrationsDir: must be a safe relative path');
  }
  if (ms.pgConvert !== undefined && typeof ms.pgConvert !== 'boolean') {
    errors.push('metadataSync.pgConvert: must be a boolean');
  }
  if (ms.splitMaxLines !== undefined && (!Number.isInteger(ms.splitMaxLines) || ms.splitMaxLines < MIN_SPLIT_MAX_LINES)) {
    errors.push(`metadataSync.splitMaxLines: must be an integer >= ${MIN_SPLIT_MAX_LINES}`);
  }
  if (ms.verifyCodeGenNoDrift !== undefined && typeof ms.verifyCodeGenNoDrift !== 'boolean') {
    errors.push('metadataSync.verifyCodeGenNoDrift: must be a boolean');
  }
  if (ms.versionSource !== undefined && !isSafeRelativePath(ms.versionSource)) {
    errors.push('metadataSync.versionSource: must be a safe relative path');
  }
}

function validateCertification(cert, errors) {
  if (!isPlainObject(cert)) {
    errors.push('certification: must be an object');
    return;
  }
  checkAllowedKeys(cert, CERTIFICATION_KEYS, 'certification', errors);
  if (typeof cert.enabled !== 'boolean') {
    errors.push('certification.enabled: must be a boolean');
  }
  if (cert.worldManifestPath !== undefined && cert.worldManifestPath !== null && !isSafeRelativePath(cert.worldManifestPath)) {
    errors.push('certification.worldManifestPath: must be null or a safe relative path');
  }
  if (cert.estateCertifyConfig !== undefined && !isSafeRelativePath(cert.estateCertifyConfig)) {
    errors.push('certification.estateCertifyConfig: must be a safe relative path');
  }
  if (cert.testSuites !== undefined) {
    if (!isPlainObject(cert.testSuites)) {
      errors.push('certification.testSuites: must be an object');
    } else {
      checkAllowedKeys(cert.testSuites, TEST_SUITE_KEYS, 'certification.testSuites', errors);
      for (const k of ['deterministic', 'liveModel', 'uiRegression']) {
        if (cert.testSuites[k] !== undefined && !isNonEmptyNoEdgeWhitespace(cert.testSuites[k])) {
          errors.push(`certification.testSuites.${k}: must be a non-empty string without leading/trailing whitespace or newlines`);
        }
      }
      if (cert.testSuites.mjBench !== undefined && typeof cert.testSuites.mjBench !== 'boolean') {
        errors.push('certification.testSuites.mjBench: must be a boolean');
      }
    }
  }
}

function validatePublish(pub, errors) {
  if (!isPlainObject(pub)) {
    errors.push('publish: must be an object');
    return;
  }
  checkAllowedKeys(pub, PUBLISH_KEYS, 'publish', errors);
  if (!VALID_STRATEGIES.has(pub.strategy)) {
    errors.push('publish.strategy: must be "changesets-npm", "open-app-bundle", or "none"');
  }
  if (pub.dryRunOnly !== undefined && typeof pub.dryRunOnly !== 'boolean') {
    errors.push('publish.dryRunOnly: must be a boolean');
  }
  if (pub.credentialRef !== undefined && !isNonEmptyNoEdgeWhitespace(pub.credentialRef)) {
    errors.push('publish.credentialRef: must be a non-empty string without leading/trailing whitespace or newlines');
  }
  if (!isPlainObject(pub.hitlPolicy)) {
    errors.push('publish.hitlPolicy: must be an object');
  } else {
    checkAllowedKeys(pub.hitlPolicy, HITL_KEYS, 'publish.hitlPolicy', errors);
    if (!VALID_EDGE_HITL.has(pub.hitlPolicy.edge)) {
      errors.push('publish.hitlPolicy.edge: must be "github-issue" or "pr-approval"');
    }
    if (pub.hitlPolicy.lts !== 'github-issue') {
      errors.push('publish.hitlPolicy.lts: must be "github-issue"');
    }
  }
}

function validateBackport(bp, errors) {
  if (!isPlainObject(bp)) {
    errors.push('backport: must be an object');
    return;
  }
  checkAllowedKeys(bp, BACKPORT_KEYS, 'backport', errors);
  if (typeof bp.enabled !== 'boolean') {
    errors.push('backport.enabled: must be a boolean');
  }
  checkUniqueStringArray(bp.ltsBranches, 'backport.ltsBranches', errors);
  if (bp.labels !== undefined) {
    checkUniqueStringArray(bp.labels, 'backport.labels', errors);
  }
  if (bp.autoProposeCategories !== undefined) {
    checkUniqueStringArray(bp.autoProposeCategories, 'backport.autoProposeCategories', errors, {
      allowedValues: VALID_BACKPORT_CATEGORIES,
    });
  }
}

function checkManifestIdentityAlignment(contract, manifest, prefix, errors) {
  if (contract.appName && typeof manifest.name === 'string' && contract.appName !== manifest.name) {
    errors.push(`${prefix}.appName ("${contract.appName}") must match mj-app.json name ("${manifest.name}")`);
  }
  if (contract.schema && isPlainObject(manifest.schema) && typeof manifest.schema.name === 'string' && contract.schema !== manifest.schema.name) {
    errors.push(`${prefix}.schema ("${contract.schema}") must match mj-app.json schema.name ("${manifest.schema.name}")`);
  }
}

export function validateRepoReleaseContract(rootDir, explicitFile) {
  const resolvedRoot = path.resolve(rootDir);
  const errors = [];

  const schemaPath = path.join(resolvedRoot, 'schemas', 'mj-release.schema.json');
  if (existsSync(schemaPath)) {
    try {
      const schemaDoc = JSON.parse(readFileSync(schemaPath, 'utf8'));
      if (schemaDoc.$schema !== 'https://json-schema.org/draft/2020-12/schema') {
        errors.push(`schemas/mj-release.schema.json: unexpected $schema "${schemaDoc.$schema}"`);
      }
    } catch (err) {
      errors.push(`schemas/mj-release.schema.json: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  if (explicitFile) {
    const explicitPath = path.isAbsolute(explicitFile) ? explicitFile : path.resolve(resolvedRoot, explicitFile);
    if (!existsSync(explicitPath)) {
      return { ok: false, source: explicitPath, errors: [`Explicit release contract file not found: ${explicitPath}`] };
    }
    return validateStandaloneContractFile(explicitPath, resolvedRoot, path.join(resolvedRoot, 'mj-app.json'), errors);
  }

  const standalonePath = path.join(resolvedRoot, 'mj-release.json');
  const appManifestPath = path.join(resolvedRoot, 'mj-app.json');

  if (existsSync(standalonePath)) {
    return validateStandaloneContractFile(standalonePath, resolvedRoot, appManifestPath, errors);
  }

  if (existsSync(appManifestPath)) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(appManifestPath, 'utf8'));
    } catch (err) {
      return { ok: false, source: appManifestPath, errors: [`Invalid JSON in ${appManifestPath}: ${err instanceof Error ? err.message : String(err)}`] };
    }
    if (!parsed.release) {
      return { ok: false, source: appManifestPath, errors: [`${appManifestPath} has no "release" block and no mj-release.json exists`] };
    }
    const effective = {
      repoType: 'open-app',
      appName: typeof parsed.name === 'string' ? parsed.name : undefined,
      schema: isPlainObject(parsed.schema) && typeof parsed.schema.name === 'string' ? parsed.schema.name : undefined,
      topoDependencies: [],
      ...parsed.release,
    };
    errors.push(...validateReleaseContract(effective, { embedded: false }));
    checkManifestIdentityAlignment(parsed.release, parsed, 'release', errors);
    if (parsed.release.runbookPath && isSafeRelativePath(parsed.release.runbookPath) && !existsSync(path.join(resolvedRoot, parsed.release.runbookPath))) {
      errors.push(`release.runbookPath: referenced file "${parsed.release.runbookPath}" does not exist`);
    }
    return { ok: errors.length === 0, source: appManifestPath, errors };
  }

  return { ok: false, source: resolvedRoot, errors: [`No mj-release.json or mj-app.json found in ${resolvedRoot}`] };
}

function validateStandaloneContractFile(standalonePath, resolvedRoot, appManifestPath, errors) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(standalonePath, 'utf8'));
  } catch (err) {
    return { ok: false, source: standalonePath, errors: [`Invalid JSON in ${standalonePath}: ${err instanceof Error ? err.message : String(err)}`] };
  }

  let sibling = null;
  if (existsSync(appManifestPath)) {
    try {
      const candidate = JSON.parse(readFileSync(appManifestPath, 'utf8'));
      if (isPlainObject(candidate)) sibling = candidate;
    } catch {
      // Ignore malformed sibling here; manifest validator handles mj-app.json syntax
    }
  }

  // Standalone mj-release.json must be self-contained and valid against schemas/mj-release.schema.json.
  errors.push(...validateReleaseContract(parsed, { embedded: false }));
  if (sibling) {
    checkManifestIdentityAlignment(parsed, sibling, 'mj-release.json', errors);
  }
  if (parsed.runbookPath && isSafeRelativePath(parsed.runbookPath) && !existsSync(path.join(resolvedRoot, parsed.runbookPath))) {
    errors.push(`runbookPath: referenced file "${parsed.runbookPath}" does not exist`);
  }
  return { ok: errors.length === 0, source: standalonePath, errors };
}

function parseArgs(argv) {
  const opts = { root: process.cwd(), file: undefined };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) opts.root = argv[++i];
    else if (argv[i] === '--file' && argv[i + 1]) opts.file = argv[++i];
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { root, file } = parseArgs(process.argv.slice(2));
  const result = validateRepoReleaseContract(root, file);
  if (!result.ok) {
    console.error(`Release contract validation failed (${result.source}):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`Release contract valid: ${result.source}`);
}
