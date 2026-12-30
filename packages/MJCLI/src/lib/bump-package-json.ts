/**
 * JSON-aware updater for `@memberjunction/*` dependencies and override pins in `package.json`,
 * used by `mj bump`.
 *
 * Updates standard dependency sections while preserving `0.x` packages and protocol specs
 * (`workspace:`, `catalog:`, `link:`, `npm:`, `file:`), and updates exact MJ release-line pins
 * in `overrides`, `resolutions`, and `pnpm.overrides` while preserving non-exact overrides,
 * selector keys, nested objects, and `0.x` packages.
 */

const MJ_SCOPED_PACKAGE_NAME_RE = /^@memberjunction\/[a-z0-9._-]+$/;
const DEPENDENCY_MJ_SEMVER_RE = /^([~^]?)([1-9]\d*\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;
const EXACT_MJ_RELEASE_SEMVER_RE = /^([2-9]|[1-9]\d+)\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

/** Result of bumping `@memberjunction/*` entries in a `package.json` file. */
export interface BumpPackageJsonResult {
  Content: string;
  Changed: boolean;
  UpdatedTopLevelOverrides: string[];
}

function IsPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function DetectJsonIndent(content: string): string {
  const match = /\r?\n([ \t]+)"/.exec(content);
  return match ? match[1] : '  ';
}

function BumpOverrideRecord(
  record: Record<string, unknown>,
  targetVersion: string,
): { Changed: boolean; UpdatedKeys: string[] } {
  let changed = false;
  const updatedKeys: string[] = [];

  for (const [key, value] of Object.entries(record)) {
    if (!MJ_SCOPED_PACKAGE_NAME_RE.test(key) || typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!EXACT_MJ_RELEASE_SEMVER_RE.test(trimmed)) continue;
    if (trimmed !== targetVersion) {
      record[key] = targetVersion;
      changed = true;
      updatedKeys.push(key);
    }
  }

  return { Changed: changed, UpdatedKeys: updatedKeys.sort() };
}

/**
 * Updates `@memberjunction/*` versions in a `package.json` string while preserving formatting,
 * non-exact host overrides, selector keys, nested override objects, and `0.x` packages.
 */
export function BumpPackageJsonContent(content: string, targetVersion: string): BumpPackageJsonResult {
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(content) as unknown;
    if (!IsPlainRecord(raw)) {
      return { Content: content, Changed: false, UpdatedTopLevelOverrides: [] };
    }
    parsed = raw;
  } catch {
    return { Content: content, Changed: false, UpdatedTopLevelOverrides: [] };
  }

  let changed = false;

  for (const sectionName of DEPENDENCY_SECTIONS) {
    const section = parsed[sectionName];
    if (!IsPlainRecord(section)) continue;
    for (const [key, value] of Object.entries(section)) {
      if (!MJ_SCOPED_PACKAGE_NAME_RE.test(key) || typeof value !== 'string') continue;
      const match = DEPENDENCY_MJ_SEMVER_RE.exec(value.trim());
      if (!match) continue;
      const nextValue = `${match[1]}${targetVersion}`;
      if (value !== nextValue) {
        section[key] = nextValue;
        changed = true;
      }
    }
  }

  let updatedTopLevelOverrides: string[] = [];
  if (IsPlainRecord(parsed.overrides)) {
    const res = BumpOverrideRecord(parsed.overrides, targetVersion);
    if (res.Changed) {
      changed = true;
      updatedTopLevelOverrides = res.UpdatedKeys;
    }
  }

  if (IsPlainRecord(parsed.resolutions)) {
    const res = BumpOverrideRecord(parsed.resolutions, targetVersion);
    if (res.Changed) {
      changed = true;
    }
  }

  if (IsPlainRecord(parsed.pnpm) && IsPlainRecord(parsed.pnpm.overrides)) {
    const res = BumpOverrideRecord(parsed.pnpm.overrides, targetVersion);
    if (res.Changed) {
      changed = true;
    }
  }

  if (!changed) {
    return { Content: content, Changed: false, UpdatedTopLevelOverrides: [] };
  }

  const indent = DetectJsonIndent(content);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const hadTrailingNewline = content.endsWith('\n');
  let serialized = JSON.stringify(parsed, null, indent);
  if (eol === '\r\n') {
    serialized = serialized.replaceAll('\n', '\r\n');
  }
  if (hadTrailingNewline) {
    serialized += eol;
  }

  return {
    Content: serialized,
    Changed: true,
    UpdatedTopLevelOverrides: updatedTopLevelOverrides,
  };
}
