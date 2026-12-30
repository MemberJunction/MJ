/**
 * @fileoverview Safe discovery, repo-local persistent journaled holdback, crash recovery, and
 * guaranteed non-overwriting atomic restoration of unreleased Metadata_Sync migrations.
 *
 * Security & data-safety guarantees:
 * - Uses `execFileSync` with `--end-of-options` / `--no-renames` (zero shell interpolation, zero flag injection).
 * - Fails closed when no prior release tag is available and matching files exist; refuses
 *   `--initial-release` whenever ANY git tag exists (or git is unreadable) so shipped migrations are never held back.
 * - Selects ONLY newly added (`--diff-filter=A --no-renames`) or untracked files since the prior tag.
 * - Uses `git diff --relative` and `git status --porcelain -z` against `git rev-parse --show-toplevel` so
 *   subdirectory Open Apps resolve exact paths without quoting bugs.
 * - Persists holdback backups and `holdback-journal.json` inside `<repo>/.mj-release/holdback/<runId>/`
 *   with a self-protecting `.mj-release/.gitignore` (`*`), writes each entry to the journal BEFORE moving
 *   the file, prints the journal path to stderr BEFORE moving any file, never overwrites an existing file
 *   on restore, refuses cleanup while any backup file remains in `files/`, and reconstructs recovery paths
 *   strictly from `repoDir` + `RelativePath` with containment checks.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import fg from 'fast-glob';
import { RELEASE_GIT_TAG_PATTERN_REGEX } from '@memberjunction/open-app-engine';
import type { ReleaseGitInspector } from './types.js';

/** Default relative glob used when a contract omits `holdbackUnreleasedGlob`. */
export const DEFAULT_HOLDBACK_GLOB_PATTERN = '**/*__Metadata_Sync*.sql';

/** Default git tag glob pattern when a contract omits `metadataSync.tagPattern`. */
export const DEFAULT_RELEASE_TAG_PATTERN = 'v*';

/** Repo-local state directory name (self-gitignored with `.mj-release/.gitignore`). */
export const MJ_RELEASE_STATE_DIR = '.mj-release';

/** Repo-local persistent directory holding active/crash-recovery holdback sessions. */
export const HOLDBACK_ROOT_RELATIVE_DIR = path.posix.join(MJ_RELEASE_STATE_DIR, 'holdback');

/** Journal filename written inside each holdback backup directory for crash/SIGKILL recovery. */
export const HOLDBACK_JOURNAL_FILE_NAME = 'holdback-journal.json';

const SAFE_GIT_REF_REGEX = /^[A-Za-z0-9._/@+-]+$/;

/** Lifecycle status recorded in `holdback-journal.json`. */
export type HoldbackJournalStatus = 'in-progress' | 'active' | 'replaced' | 'restored';

/** Candidate file discovered for holdback, including git tracking status for accurate cleanup guidance. */
export interface DiscoveredHoldbackFile {
  RelativePath: string;
  IsTracked: boolean;
}

/** Single held-back migration file mapping its repository path to its backup path. */
export interface HeldBackFileEntry {
  RelativePath: string;
  OriginalAbsPath: string;
  BackupAbsPath: string;
  IsTracked: boolean;
  Restored: boolean;
}

/** On-disk JSON structure of `holdback-journal.json`. */
export interface HoldbackJournalRecord {
  Status: HoldbackJournalStatus;
  CreatedAt: string;
  UpdatedAt: string;
  RepoDir: string;
  TempDir: string;
  Entries: HeldBackFileEntry[];
}

/** Active holdback session holding aside unreleased migration files with a repo-local journal. */
export interface HoldbackSession {
  RepoDir: string;
  TempDir: string;
  JournalPath: string;
  Status: HoldbackJournalStatus;
  Entries: HeldBackFileEntry[];
  CleanedUp: boolean;
}

/** Structured error thrown when holdback setup fails (carrying preserved backup paths if rollback restore also failed). */
export class HoldbackSetupError extends Error {
  public readonly TempDir: string;
  public readonly JournalPath: string;
  public readonly RestoreFailed: boolean;

  constructor(message: string, tempDir: string, journalPath: string, restoreFailed: boolean) {
    super(message);
    this.name = 'HoldbackSetupError';
    this.TempDir = tempDir;
    this.JournalPath = journalPath;
    this.RestoreFailed = restoreFailed;
  }
}

/** Unfinished holdback journal discovered on disk from a prior crashed/interrupted run. */
export interface PendingHoldbackJournal {
  SessionDir: string;
  JournalPath: string;
  Status: HoldbackJournalStatus | 'corrupt';
  EntryCount: number;
  ParseError?: string;
}

/** Result of recovering unfinished holdback journals via `--recover-holdback`. */
export interface HoldbackRecoveryResult {
  JournalsFound: number;
  RestoredFiles: string[];
  PreservedBackupDirs: string[];
  Errors: string[];
}

/** Result of discovering unreleased `Metadata_Sync` files to hold back. */
export interface HoldbackDiscoveryResult {
  Files: DiscoveredHoldbackFile[];
  Error?: string;
}

/** Validates a git tag/ref name to prevent argument injection (rejects leading `-`, `..`, whitespace). */
export function ValidateGitRefName(ref: string): string {
  const trimmed = ref.trim();
  if (
    trimmed.length === 0 ||
    trimmed.startsWith('-') ||
    trimmed.includes('..') ||
    !SAFE_GIT_REF_REGEX.test(trimmed)
  ) {
    throw new Error(
      `Invalid git ref "${ref}": must be a non-empty ref without leading "-", "..", or whitespace.`,
    );
  }
  return trimmed;
}

/** Validates a git tag glob pattern (e.g. `v*`, `@acme/pkg@*`) against option injection and whitespace. */
export function ValidateGitTagPattern(pattern: string): string {
  const trimmed = pattern.trim();
  if (!RELEASE_GIT_TAG_PATTERN_REGEX.test(trimmed)) {
    throw new Error(
      `Invalid metadataSync.tagPattern "${pattern}": must be 1-128 chars without leading "-", whitespace, or control chars.`,
    );
  }
  return trimmed;
}

/** Default {@link ReleaseGitInspector} backed by `git` via `execFileSync`. */
export const DefaultReleaseGitInspector: ReleaseGitInspector = {
  FindLastReleaseTag(repoDir: string, tagPattern: string = DEFAULT_RELEASE_TAG_PATTERN): string | null {
    const safePattern = ValidateGitTagPattern(tagPattern);
    const out = runGitQuietly(repoDir, ['describe', '--tags', '--abbrev=0', '--match', safePattern]);
    return out && out.trim().length > 0 ? out.trim() : null;
  },

  ListAllTags(repoDir: string): string[] | null {
    const out = runGitQuietly(repoDir, ['tag', '--list']);
    if (out === null) {
      return null;
    }
    return splitGitLines(out);
  },

  VerifyTagExists(repoDir: string, tag: string): boolean {
    const safeTag = ValidateGitRefName(tag);
    const out = runGitQuietly(repoDir, ['rev-parse', '--verify', '--end-of-options', `refs/tags/${safeTag}`]);
    if (out && out.trim().length > 0) {
      return true;
    }
    const commitOut = runGitQuietly(repoDir, ['rev-parse', '--verify', '--end-of-options', `${safeTag}^{commit}`]);
    return Boolean(commitOut && commitOut.trim().length > 0);
  },

  ListAddedFilesSinceTag(repoDir: string, tag: string): string[] {
    const safeTag = ValidateGitRefName(tag);
    const committedOrWorking = runGitQuietly(repoDir, [
      'diff',
      '--relative',
      '--no-renames',
      '--name-only',
      '--diff-filter=A',
      '--end-of-options',
      safeTag,
    ]);
    const staged = runGitQuietly(repoDir, [
      'diff',
      '--cached',
      '--relative',
      '--no-renames',
      '--name-only',
      '--diff-filter=A',
      '--end-of-options',
      safeTag,
    ]);
    return [...new Set([...splitGitLines(committedOrWorking), ...splitGitLines(staged)])];
  },

  ListUntrackedFiles(repoDir: string): string[] {
    const out = runGitQuietly(repoDir, ['ls-files', '--others', '--exclude-standard']);
    return splitGitLines(out);
  },

  GetWorkingTreeSnapshot(repoDir: string): Record<string, string> | null {
    const topLevelRaw = runGitQuietly(repoDir, ['rev-parse', '--show-toplevel']);
    if (topLevelRaw === null || topLevelRaw.trim().length === 0) {
      return null;
    }
    const gitTopLevel = topLevelRaw.trim();
    const out = runGitQuietly(repoDir, ['status', '--porcelain', '-z', '--untracked-files=all']);
    if (out === null) {
      return null;
    }

    const snapshot: Record<string, string> = {};
    const entries = parsePorcelainZEntries(out);
    for (const entry of entries) {
      const normalized = toPosix(entry.RepoRootRelativePath);
      if (normalized === MJ_RELEASE_STATE_DIR || normalized.startsWith(`${MJ_RELEASE_STATE_DIR}/`) || normalized.includes(`/${MJ_RELEASE_STATE_DIR}/`)) {
        continue;
      }
      const absPath = path.resolve(gitTopLevel, entry.RepoRootRelativePath);
      const digest = hashFileIfPresent(absPath);
      snapshot[normalized] = `${entry.StatusCode}:${digest}`;
    }
    return snapshot;
  },
};

/**
 * Identifies unreleased `*__Metadata_Sync*.sql` migration files in `repoDir`.
 *
 * Security & safety invariants:
 * - Fails closed if `lastReleaseTag` is null and matching files exist unless `initialRelease` is true.
 * - Refuses `initialRelease` whenever ANY git tag already exists in the repo (even non-`v*` tags like
 *   `pkg@1.0.0`) or git is unreadable, so previously shipped migrations can never be misclassified.
 */
export function DiscoverUnreleasedMetadataSyncFiles(
  repoDir: string,
  migrationsDir: string,
  holdbackGlob: string | undefined,
  lastReleaseTag: string | null,
  initialRelease: boolean,
  git: ReleaseGitInspector,
  tagPattern: string = DEFAULT_RELEASE_TAG_PATTERN,
): HoldbackDiscoveryResult {
  const resolvedRepo = path.resolve(repoDir);
  const pattern = holdbackGlob?.trim() || path.posix.join(toPosix(migrationsDir), DEFAULT_HOLDBACK_GLOB_PATTERN);

  const globMatches = fg.sync(pattern, {
    cwd: resolvedRepo,
    onlyFiles: true,
    dot: false,
    unique: true,
    followSymbolicLinks: false,
  });

  const safeMatches = globMatches
    .map(toPosix)
    .filter((relPath) => isContainedRelativePath(resolvedRepo, relPath));

  if (safeMatches.length === 0) {
    return { Files: [] };
  }

  const untrackedSet = new Set<string>(git.ListUntrackedFiles(resolvedRepo).map(toPosix));

  if (!lastReleaseTag) {
    if (initialRelease) {
      const allTags = git.ListAllTags(resolvedRepo);
      if (allTags === null) {
        return {
          Files: [],
          Error:
            '--initial-release requires a readable git repository to confirm no release tags exist. ' +
            'Run from a git checkout or pass --last-release-tag <tag>.',
        };
      }
      if (allTags.length > 0) {
        const sample = allTags.slice(0, 3).join(', ');
        return {
          Files: [],
          Error:
            `Refusing --initial-release because this repository already has ${allTags.length} git tag(s) (e.g. ${sample}). ` +
            'Previously shipped migrations must not be held back. Pass --last-release-tag <tag> or set metadataSync.tagPattern in your release contract.',
        };
      }
      return {
        Files: safeMatches.sort().map((relPath) => ({
          RelativePath: relPath,
          IsTracked: !untrackedSet.has(relPath),
        })),
      };
    }

    return {
      Files: [],
      Error:
        `Found ${safeMatches.length} matching Metadata_Sync file(s) (${safeMatches.join(', ')}) but no prior release git tag matching "${tagPattern}" was resolved. ` +
        'Refusing to guess which migrations are unreleased — pass --last-release-tag <tag>, configure metadataSync.tagPattern, or pass --initial-release on a brand-new untagged repo.',
    };
  }

  let safeTag: string;
  try {
    safeTag = ValidateGitRefName(lastReleaseTag);
  } catch (err: unknown) {
    return { Files: [], Error: err instanceof Error ? err.message : String(err) };
  }

  if (!git.VerifyTagExists(resolvedRepo, safeTag)) {
    return {
      Files: [],
      Error: `Release tag "${safeTag}" could not be verified in git repository ${resolvedRepo}.`,
    };
  }

  const addedSinceTag = new Set<string>(git.ListAddedFilesSinceTag(resolvedRepo, safeTag).map(toPosix));
  const selected = safeMatches
    .filter((relPath) => addedSinceTag.has(relPath) || untrackedSet.has(relPath))
    .sort()
    .map((relPath) => ({
      RelativePath: relPath,
      IsTracked: !untrackedSet.has(relPath),
    }));

  return { Files: selected };
}

/**
 * Scans `<repoDir>/.mj-release/holdback/` for any unfinished (`in-progress` / `active`) or corrupt
 * journals left behind by a prior SIGKILL, OOM, or failed restore. Completed `--replace-held-back`
 * archives (`status: "replaced"`) are intentionally excluded.
 */
export function FindUnfinishedHoldbackJournals(repoDir: string): PendingHoldbackJournal[] {
  const holdbackRoot = path.resolve(repoDir, HOLDBACK_ROOT_RELATIVE_DIR);
  if (!existsSync(holdbackRoot)) {
    return [];
  }

  const pending: PendingHoldbackJournal[] = [];
  for (const dirent of readdirSync(holdbackRoot, { withFileTypes: true })) {
    if (!dirent.isDirectory()) {
      continue;
    }
    const sessionDir = path.join(holdbackRoot, dirent.name);
    const journalPath = path.join(sessionDir, HOLDBACK_JOURNAL_FILE_NAME);
    if (!existsSync(journalPath)) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(journalPath, 'utf8'));
      if (!isJournalRecord(parsed)) {
        pending.push({
          SessionDir: sessionDir,
          JournalPath: journalPath,
          Status: 'corrupt',
          EntryCount: 0,
          ParseError: 'Journal file has an unexpected JSON shape',
        });
        continue;
      }
      if (parsed.Status === 'in-progress' || parsed.Status === 'active') {
        pending.push({
          SessionDir: sessionDir,
          JournalPath: journalPath,
          Status: parsed.Status,
          EntryCount: parsed.Entries.length,
        });
      }
    } catch (error: unknown) {
      pending.push({
        SessionDir: sessionDir,
        JournalPath: journalPath,
        Status: 'corrupt',
        EntryCount: 0,
        ParseError: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return pending.sort((a, b) => a.JournalPath.localeCompare(b.JournalPath));
}

/**
 * Restores all files listed in unfinished holdback journals under `<repoDir>/.mj-release/holdback/`.
 * Reconstructs target and backup paths strictly from `repoDir` + `SessionDir` + `RelativePath` with
 * containment checks (L-R3-3: works after moving checkouts/mounts and rejects tampered paths).
 * Deletes a session backup directory ONLY when every entry restores with zero errors and `files/` is empty.
 */
export function RecoverUnfinishedHoldbackJournals(repoDir: string): HoldbackRecoveryResult {
  const resolvedRepo = path.resolve(repoDir);
  const pending = FindUnfinishedHoldbackJournals(resolvedRepo);
  const result: HoldbackRecoveryResult = {
    JournalsFound: pending.length,
    RestoredFiles: [],
    PreservedBackupDirs: [],
    Errors: [],
  };

  for (const item of pending) {
    if (item.Status === 'corrupt') {
      result.PreservedBackupDirs.push(item.SessionDir);
      result.Errors.push(
        `Cannot auto-recover corrupt holdback journal ${item.JournalPath} (${item.ParseError ?? 'unreadable'}). Inspect ${item.SessionDir} manually.`,
      );
      continue;
    }
    let record: HoldbackJournalRecord;
    try {
      record = JSON.parse(readFileSync(item.JournalPath, 'utf8')) as HoldbackJournalRecord;
    } catch (error: unknown) {
      result.PreservedBackupDirs.push(item.SessionDir);
      result.Errors.push(`Failed to read journal ${item.JournalPath}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }

    const filesBaseDir = path.join(item.SessionDir, 'files');
    const safeEntries: HeldBackFileEntry[] = [];
    let pathValidationError = false;
    for (const rawEntry of record.Entries) {
      const relPath = typeof rawEntry.RelativePath === 'string' ? toPosix(rawEntry.RelativePath) : '';
      if (!isContainedRelativePath(resolvedRepo, relPath) || !isContainedRelativePath(filesBaseDir, relPath)) {
        result.Errors.push(
          `Refusing to recover unsafe relative path "${relPath}" in journal ${item.JournalPath} (escapes repository or backup directory).`,
        );
        pathValidationError = true;
        continue;
      }
      safeEntries.push({
        RelativePath: relPath,
        OriginalAbsPath: path.resolve(resolvedRepo, relPath),
        BackupAbsPath: path.resolve(filesBaseDir, relPath),
        IsTracked: Boolean(rawEntry.IsTracked),
        Restored: Boolean(rawEntry.Restored),
      });
    }

    if (pathValidationError) {
      result.PreservedBackupDirs.push(item.SessionDir);
      continue;
    }

    const session: HoldbackSession = {
      RepoDir: resolvedRepo,
      TempDir: item.SessionDir,
      JournalPath: item.JournalPath,
      Status: record.Status,
      Entries: safeEntries,
      CleanedUp: false,
    };

    const restoreOutcome = RestoreHeldBackFilesSync(session);
    result.RestoredFiles.push(...restoreOutcome.Restored);
    if (restoreOutcome.Errors.length === 0 && !hasRemainingFilesRecursive(filesBaseDir)) {
      CleanupHoldbackTempDirSync(session);
    } else {
      result.PreservedBackupDirs.push(item.SessionDir);
      result.Errors.push(...restoreOutcome.Errors);
      if (restoreOutcome.Errors.length === 0 && hasRemainingFilesRecursive(filesBaseDir)) {
        result.Errors.push(
          `Preserved backup directory ${item.SessionDir} because unexpected files remain under ${filesBaseDir}.`,
        );
      }
    }
  }

  return result;
}

/**
 * Moves each file in `files` out of `repoDir` into a repo-local persistent backup directory
 * (`<repoDir>/.mj-release/holdback/<runId>/`), writing `.mj-release/.gitignore`, printing the
 * journal path to stderr BEFORE moving the first file, and journaling each entry BEFORE moving it
 * (write-ahead). If any move fails midway, every already-moved file is restored immediately; the
 * backup directory is deleted ONLY if restore succeeds with zero errors and `files/` is empty.
 */
export function CreateHoldbackSession(
  repoDir: string,
  files: readonly (string | DiscoveredHoldbackFile)[],
  writeStderr: (message: string) => void = (msg) => process.stderr.write(msg),
): HoldbackSession {
  const resolvedRepo = path.resolve(repoDir);
  const stateDir = path.join(resolvedRepo, MJ_RELEASE_STATE_DIR);
  const holdbackRoot = path.join(resolvedRepo, HOLDBACK_ROOT_RELATIVE_DIR);
  mkdirSync(holdbackRoot, { recursive: true });
  ensureStateDirGitignore(stateDir);

  const runId = `run-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(4).toString('hex')}`;
  const backupDir = path.join(holdbackRoot, runId);
  mkdirSync(backupDir, { recursive: true });
  const journalPath = path.join(backupDir, HOLDBACK_JOURNAL_FILE_NAME);

  const session: HoldbackSession = {
    RepoDir: resolvedRepo,
    TempDir: backupDir,
    JournalPath: journalPath,
    Status: 'in-progress',
    Entries: [],
    CleanedUp: false,
  };

  try {
    writeJournal(session);
    writeStderr(`[mj release] Holdback journal initialized: ${journalPath}\n`);

    for (const item of files) {
      const relPath = typeof item === 'string' ? item : item.RelativePath;
      const isTracked = typeof item === 'string' ? true : item.IsTracked;
      if (!isContainedRelativePath(resolvedRepo, relPath)) {
        throw new Error(`Refusing to hold back path outside repository root: ${relPath}`);
      }
      const originalAbs = path.resolve(resolvedRepo, relPath);
      if (!existsSync(originalAbs)) {
        continue;
      }
      const backupAbs = path.resolve(backupDir, 'files', relPath);
      mkdirSync(path.dirname(backupAbs), { recursive: true });

      // L-R3-2: Write-ahead journal BEFORE moving the file so a SIGKILL mid-move never orphans a backup.
      const entry: HeldBackFileEntry = {
        RelativePath: toPosix(relPath),
        OriginalAbsPath: originalAbs,
        BackupAbsPath: backupAbs,
        IsTracked: isTracked,
        Restored: false,
      };
      session.Entries.push(entry);
      writeJournal(session);

      try {
        moveFileSyncAtomic(originalAbs, backupAbs);
      } catch (moveErr: unknown) {
        if (!existsSync(backupAbs)) {
          session.Entries.pop();
          writeJournal(session);
        }
        throw moveErr;
      }
    }

    session.Status = 'active';
    writeJournal(session);
    return session;
  } catch (error: unknown) {
    const baseMsg = error instanceof Error ? error.message : String(error);
    const restore = RestoreHeldBackFilesSync(session);
    if (restore.Errors.length === 0 && !hasRemainingFilesRecursive(path.join(session.TempDir, 'files'))) {
      CleanupHoldbackTempDirSync(session);
      throw new HoldbackSetupError(baseMsg, session.TempDir, session.JournalPath, false);
    }
    writeStderr(
      `[mj release] ERROR: Holdback setup failed AND restore encountered error(s); backups preserved at ${session.TempDir} (journal: ${session.JournalPath})\n`,
    );
    throw new HoldbackSetupError(
      `${baseMsg}; restore failed — backups preserved at ${session.TempDir} (journal: ${session.JournalPath}): ${restore.Errors.join('; ')}`,
      session.TempDir,
      session.JournalPath,
      true,
    );
  }
}

/** Updates the journal status on disk (e.g. `'replaced'` when `--replace-held-back` completes cleanly). */
export function MarkHoldbackJournalStatus(session: HoldbackSession, status: HoldbackJournalStatus): void {
  session.Status = status;
  if (existsSync(session.TempDir)) {
    writeJournal(session);
  }
}

/**
 * Synchronously restores every held-back file atomically WITHOUT overwriting any file that already
 * exists at `OriginalAbsPath` (L-R3-1). Idempotent and safe to invoke from `finally` blocks, crash
 * recovery, and `SIGINT`/`SIGTERM`/`SIGHUP` signal handlers. Callers MUST NOT delete `session.TempDir`
 * if `Errors.length > 0`.
 */
export function RestoreHeldBackFilesSync(session: HoldbackSession): { Restored: string[]; Errors: string[] } {
  const restored: string[] = [];
  const errors: string[] = [];

  for (const entry of session.Entries) {
    if (entry.Restored) {
      continue;
    }
    try {
      if (existsSync(entry.BackupAbsPath)) {
        if (existsSync(entry.OriginalAbsPath)) {
          errors.push(
            `Refusing to restore ${entry.RelativePath}: destination ${entry.OriginalAbsPath} already exists (will not overwrite)`,
          );
          continue;
        }
        mkdirSync(path.dirname(entry.OriginalAbsPath), { recursive: true });
        moveFileSyncAtomic(entry.BackupAbsPath, entry.OriginalAbsPath);
        entry.Restored = true;
        restored.push(entry.RelativePath);
        try {
          writeJournal(session);
        } catch {
          // Best-effort journal refresh after successful restore
        }
      } else if (existsSync(entry.OriginalAbsPath)) {
        // Write-ahead entry where process was killed BEFORE file moved: original is already in place.
        entry.Restored = true;
      } else {
        errors.push(`Backup missing for ${entry.RelativePath} at ${entry.BackupAbsPath}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Failed to restore ${entry.RelativePath}: ${msg}`);
    }
  }

  if (errors.length === 0) {
    session.Status = 'restored';
    try {
      if (existsSync(session.TempDir)) {
        writeJournal(session);
      }
    } catch {
      // Best-effort journal status update
    }
  }

  return { Restored: restored, Errors: errors };
}

/**
 * Removes the holdback session directory ONLY after every file has been verified restored with zero
 * errors AND no files remain anywhere under `<session.TempDir>/files/`.
 */
export function CleanupHoldbackTempDirSync(session: HoldbackSession): void {
  if (session.CleanedUp) {
    return;
  }
  const hasUnrestored = session.Entries.some((entry) => !entry.Restored && existsSync(entry.BackupAbsPath));
  if (hasUnrestored) {
    return;
  }
  // L-R3-2: Never delete session directory if any file still exists inside files/
  if (hasRemainingFilesRecursive(path.join(session.TempDir, 'files'))) {
    return;
  }
  session.CleanedUp = true;
  try {
    if (existsSync(session.TempDir)) {
      rmSync(session.TempDir, { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup
  }
}

function ensureStateDirGitignore(stateDir: string): void {
  const gitignorePath = path.join(stateDir, '.gitignore');
  if (!existsSync(gitignorePath)) {
    writeFileSync(
      gitignorePath,
      '# Auto-generated by mj release metadata-migration — never commit holdback backups\n*\n',
      'utf8',
    );
  }
}

function hasRemainingFilesRecursive(dir: string): boolean {
  if (!existsSync(dir)) {
    return false;
  }
  const stack: string[] = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else {
        return true;
      }
    }
  }
  return false;
}

function writeJournal(session: HoldbackSession): void {
  const now = new Date().toISOString();
  const record: HoldbackJournalRecord = {
    Status: session.Status,
    CreatedAt: now,
    UpdatedAt: now,
    RepoDir: session.RepoDir,
    TempDir: session.TempDir,
    Entries: session.Entries.map((e) => ({
      RelativePath: e.RelativePath,
      OriginalAbsPath: e.OriginalAbsPath,
      BackupAbsPath: e.BackupAbsPath,
      IsTracked: e.IsTracked,
      Restored: e.Restored,
    })),
  };
  writeFileSync(session.JournalPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
}

/**
 * Moves `src` to `dest` atomically. Uses same-filesystem `renameSync` first; on `EXDEV` copies to
 * a sibling temporary file in `path.dirname(dest)`, preserves timestamps, atomically renames into
 * place, and only then removes `src` — leaving `src` intact on any write/ENOSPC failure.
 */
function moveFileSyncAtomic(src: string, dest: string): void {
  try {
    renameSync(src, dest);
  } catch (error: unknown) {
    const code = isNodeErrorWithCode(error) ? error.code : undefined;
    if (code !== 'EXDEV') {
      throw error;
    }
    const stats = statSync(src);
    const tmpDest = path.join(
      path.dirname(dest),
      `.${path.basename(dest)}.mj-tmp-${process.pid}-${randomBytes(4).toString('hex')}`,
    );
    try {
      copyFileSync(src, tmpDest);
      utimesSync(tmpDest, stats.atime, stats.mtime);
      renameSync(tmpDest, dest);
    } catch (copyErr: unknown) {
      try {
        if (existsSync(tmpDest)) {
          unlinkSync(tmpDest);
        }
      } catch {
        // Best-effort tmp cleanup; original src remains untouched
      }
      throw copyErr;
    }
    unlinkSync(src);
  }
}

interface PorcelainZEntry {
  StatusCode: string;
  RepoRootRelativePath: string;
}

function parsePorcelainZEntries(raw: string): PorcelainZEntry[] {
  const entries: PorcelainZEntry[] = [];
  const tokens = raw.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    i++;
    if (token.length < 4) {
      continue;
    }
    const statusCode = token.slice(0, 2);
    const filePath = token.slice(3);
    entries.push({ StatusCode: statusCode, RepoRootRelativePath: filePath });
    if (statusCode[0] === 'R' || statusCode[0] === 'C' || statusCode[1] === 'R' || statusCode[1] === 'C') {
      i++;
    }
  }
  return entries;
}

function isJournalRecord(value: unknown): value is HoldbackJournalRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj['Status'] === 'string' &&
    typeof obj['RepoDir'] === 'string' &&
    typeof obj['TempDir'] === 'string' &&
    Array.isArray(obj['Entries'])
  );
}

function isNodeErrorWithCode(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

function isContainedRelativePath(repoRoot: string, relPath: string): boolean {
  if (!relPath || path.isAbsolute(relPath)) {
    return false;
  }
  const abs = path.resolve(repoRoot, relPath);
  const rel = path.relative(repoRoot, abs);
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function runGitQuietly(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function splitGitLines(output: string | null): string[] {
  if (!output) {
    return [];
  }
  return output
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

function hashFileIfPresent(absPath: string): string {
  try {
    if (!existsSync(absPath)) {
      return 'DELETED';
    }
    const stats = statSync(absPath);
    if (stats.isDirectory()) {
      return 'DIR';
    }
    const content = readFileSync(absPath);
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return 'UNREADABLE';
  }
}

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}
