import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import crypto from 'crypto';

/**
 * Persisted state for incremental sync operations.
 *
 * Stored in ~/.mj/sync-state/<hash>.json where <hash> is derived from the
 * sync root directory path. This keeps machine-local state out of the project
 * directory entirely — nothing to gitignore, no risk of committing stale state.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SyncState {
  /** The original root directory this state belongs to (for debugging) */
  rootDir: string;
  /** Last successful push timestamp (per entity directory) */
  pushTimestamps: Record<string, string>;  // entityDir (relative) -> ISO timestamp
  /** Last successful pull timestamp (per entity name) */
  pullTimestamps: Record<string, string>;  // entityName -> ISO timestamp
  /** File checksums from last push (per relative file path) */
  fileChecksums: Record<string, string>;   // relative file path -> SHA256
}

const STATE_DIR = path.join(os.homedir(), '.mj', 'sync-state');

const eMPTY_STATE = (rootDir: string): SyncState => ({
  rootDir,
  pushTimestamps: {},
  pullTimestamps: {},
  fileChecksums: {},
});

export class SyncStateManager {
  private statePath: string;
  private state: SyncState;
  private rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = rootDir;
    const hash = crypto.createHash('sha256').update(rootDir).digest('hex').slice(0, 12);
    this.statePath = path.join(STATE_DIR, `${hash}.json`);
    this.state = eMPTY_STATE(rootDir);
  }

  /** Load state from ~/.mj/sync-state/. Gracefully handles missing or corrupt files. */
  async Load(): Promise<void> {
    try {
      if (await fs.pathExists(this.statePath)) {
        const raw = await fs.readJson(this.statePath);
        this.state = {
          rootDir: raw.rootDir || this.rootDir,
          pushTimestamps: raw.pushTimestamps && typeof raw.pushTimestamps === 'object' ? raw.pushTimestamps : {},
          pullTimestamps: raw.pullTimestamps && typeof raw.pullTimestamps === 'object' ? raw.pullTimestamps : {},
          fileChecksums:  raw.fileChecksums  && typeof raw.fileChecksums  === 'object' ? raw.fileChecksums  : {},
        };
      }
    } catch {
      this.state = eMPTY_STATE(this.rootDir);
    }
  }

  /** @deprecated Use {@link Load}. */
  async load(): Promise<void> {
    return this.Load();
  }

  /** Save state to ~/.mj/sync-state/. */
  async Save(): Promise<void> {
    await fs.ensureDir(STATE_DIR);
    await fs.writeJson(this.statePath, this.state, { spaces: 2 });
  }

  /** @deprecated Use {@link Save}. */
  async save(): Promise<void> {
    return this.Save();
  }

  // ---------------------------------------------------------------------------
  // Pull timestamps
  // ---------------------------------------------------------------------------

  GetLastPullTimestamp(entityName: string): string | undefined {
    return this.state.pullTimestamps[entityName];
  }

  /** @deprecated Use {@link GetLastPullTimestamp}. */
  getLastPullTimestamp(entityName: string): string | undefined {
    return this.GetLastPullTimestamp(entityName);
  }

  SetLastPullTimestamp(entityName: string, timestamp: string): void {
    this.state.pullTimestamps[entityName] = timestamp;
  }

  /** @deprecated Use {@link SetLastPullTimestamp}. */
  setLastPullTimestamp(entityName: string, timestamp: string): void {
    return this.SetLastPullTimestamp(entityName, timestamp);
  }

  // ---------------------------------------------------------------------------
  // Push timestamps
  // ---------------------------------------------------------------------------

  GetLastPushTimestamp(entityDir: string): string | undefined {
    return this.state.pushTimestamps[entityDir];
  }

  /** @deprecated Use {@link GetLastPushTimestamp}. */
  getLastPushTimestamp(entityDir: string): string | undefined {
    return this.GetLastPushTimestamp(entityDir);
  }

  SetLastPushTimestamp(entityDir: string, timestamp: string): void {
    this.state.pushTimestamps[entityDir] = timestamp;
  }

  /** @deprecated Use {@link SetLastPushTimestamp}. */
  setLastPushTimestamp(entityDir: string, timestamp: string): void {
    return this.SetLastPushTimestamp(entityDir, timestamp);
  }

  // ---------------------------------------------------------------------------
  // File checksums (push)
  // ---------------------------------------------------------------------------

  /** Returns true if the file's current checksum differs from the stored one. */
  HasFileChanged(relativePath: string, currentChecksum: string): boolean {
    const stored = this.state.fileChecksums[relativePath];
    return stored !== currentChecksum;
  }

  /** @deprecated Use {@link HasFileChanged}. */
  hasFileChanged(relativePath: string, currentChecksum: string): boolean {
    return this.HasFileChanged(relativePath, currentChecksum);
  }

  SetFileChecksum(relativePath: string, checksum: string): void {
    this.state.fileChecksums[relativePath] = checksum;
  }

  /** @deprecated Use {@link SetFileChecksum}. */
  setFileChecksum(relativePath: string, checksum: string): void {
    return this.SetFileChecksum(relativePath, checksum);
  }

  /**
   * Remove checksums for files that no longer exist on disk.
   * @param baseDir - The folder the checksum keys are relative to
   * @param withinDirs - When given, only keys under these folders (relative to `baseDir`) are checked
   */
  async PruneStaleChecksums(baseDir: string, withinDirs?: string[]): Promise<number> {
    let pruned = 0;
    for (const relativePath of Object.keys(this.state.fileChecksums)) {
      if (withinDirs && !withinDirs.some((dir) => isUnderDir(relativePath, dir))) {
        continue;
      }
      const fullPath = path.join(baseDir, relativePath);
      if (!(await fs.pathExists(fullPath))) {
        delete this.state.fileChecksums[relativePath];
        pruned++;
      }
    }
    return pruned;
  }

  /** @deprecated Use {@link PruneStaleChecksums}. */
  async pruneStaleChecksums(baseDir: string, withinDirs?: string[]): Promise<number> {
    return this.PruneStaleChecksums(baseDir, withinDirs);
  }
}

/** Whether a relative path is inside a relative folder. An empty folder is the base folder. */
function isUnderDir(relativePath: string, dir: string): boolean {
  if (dir === '') {
    return true;
  }
  const relative = path.relative(dir, relativePath);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
