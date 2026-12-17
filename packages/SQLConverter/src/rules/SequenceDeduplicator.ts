/**
 * Post-conversion deduplication for EntityField Sequence values.
 *
 * Problem: MJ CodeGen assigns temporary high sequence values (MAX + 100000 + ordinal)
 * that get compacted by spUpdateExistingEntityFieldsFromSchema on the next CodeGen run.
 * When two migrations independently add fields to the same entity, they both compute
 * the same temporary sequence, violating UQ_EntityField_EntityID_Sequence on PG.
 * On SQL Server this is masked because CodeGen runs between migrations and renumbers.
 *
 * Fix: After all migration files are converted to PG, scan for INSERT INTO EntityField
 * statements, detect (EntityID, Sequence) collisions across files, and auto-bump the
 * later file's sequence. The values are temporary anyway — CodeGen renumbers them.
 *
 * Usage:
 *   import { deduplicateEntityFieldSequences } from './SequenceDeduplicator.js';
 *   const result = deduplicateEntityFieldSequences('/path/to/migrations-pg/v5');
 *   // result.fixes contains every bump applied; result.totalCollisions is the count
 */

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SequenceFix {
  /** Migration file that was modified */
  file: string;
  /** EntityID where the collision occurred */
  entityId: string;
  /** Original sequence value (collided) */
  originalSequence: number;
  /** New sequence value (bumped) */
  newSequence: number;
  /** Line number in the file where the fix was applied */
  line: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DeduplicationResult {
  /** Total files scanned */
  filesScanned: number;
  /** Total EntityField INSERT statements found */
  totalInserts: number;
  /** Number of (EntityID, Sequence) collisions detected */
  totalCollisions: number;
  /** Details of every fix applied */
  fixes: SequenceFix[];
  /**
   * Both sides of every detected collision. Lets callers distinguish benign
   * cross-file collisions in CodeGen's +100000 staging zone (sequences are
   * renumbered by spUpdateExistingEntityFieldsFromSchema between migrations,
   * so the same staged value recurring in a LATER migration never collides at
   * runtime) from real same-file or real-sequence collisions.
   */
  collisions: Array<{ first: SequenceEntry; duplicate: SequenceEntry }>;
  /**
   * Collisions left unchanged because neither side is in `writableFiles`: both files are
   * committed history, which this run must not edit (issue #3166). Empty when no
   * `writableFiles` set is given.
   */
  committedCollisions: Array<{ first: SequenceEntry; duplicate: SequenceEntry }>;
}

export interface SequenceEntry {
  entityId: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  sequence: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  file: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Line number of the sequence value in the file */
  line: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Character offset of the sequence value within the line */
  offset: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Length of the sequence string (e.g., "100048" = 6 chars) */
  length: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Scans all .pg.sql files in a directory for EntityField INSERT statements,
 * detects (EntityID, Sequence) collisions, and rewrites later files to bump
 * the sequence. Returns a report of all changes made.
 *
 * @param migrationsDir - Directory containing .pg.sql files (e.g., migrations-pg/v5)
 * @param dryRun - If true, detect collisions but don't modify files
 * @param writableFiles - File names (no directory) this caller may edit, normally the files a
 *   convert run just wrote. A collision is fixed in its later file when that one is writable,
 *   else in its earlier file when that one is; a collision between two files outside the set
 *   is left alone and listed in `committedCollisions`, because a committed migration may
 *   already be applied and must never change (issue #3166). Omitted: every file is writable.
 */
export function DeduplicateEntityFieldSequences(
  migrationsDir: string,
  dryRun: boolean = false,
  writableFiles?: ReadonlySet<string>
): DeduplicationResult {
  const files = readdirSync(migrationsDir)
    .filter(f => f.endsWith('.pg.sql') || f.endsWith('.pg-only.sql'))
    .sort(); // sorted by version timestamp = chronological order

  const allEntries: SequenceEntry[] = [];

  // Phase 1: Extract all (EntityID, Sequence) pairs from all files
  for (const file of files) {
    const filePath = join(migrationsDir, file);
    const content = readFileSync(filePath, 'utf-8');
    const entries = extractEntityFieldInserts(content, file);
    allEntries.push(...entries);
  }

  // Phase 2: Detect collisions — group by (EntityID, Sequence)
  const seen = new Map<string, SequenceEntry>(); // key: "entityId|sequence"
  const collisions: Array<{ first: SequenceEntry; duplicate: SequenceEntry }> = [];

  for (const entry of allEntries) {
    const key = `${entry.entityId.toLowerCase()}|${entry.sequence}`;
    const existing = seen.get(key);
    if (existing) {
      collisions.push({ first: existing, duplicate: entry });
    } else {
      seen.set(key, entry);
    }
  }

  if (collisions.length === 0) {
    return {
      filesScanned: files.length,
      totalInserts: allEntries.length,
      totalCollisions: 0,
      fixes: [],
      collisions: [],
      committedCollisions: [],
    };
  }

  // Phase 3: Compute fixes — bump each duplicate to the next available sequence for that entity
  const maxSeqPerEntity = new Map<string, number>();
  for (const entry of allEntries) {
    const eid = entry.entityId.toLowerCase();
    const cur = maxSeqPerEntity.get(eid) ?? 0;
    if (entry.sequence > cur) maxSeqPerEntity.set(eid, entry.sequence);
  }

  const fixes: SequenceFix[] = [];
  // Group fixes by file so we can apply them in a single pass per file
  const fixesByFile = new Map<string, Array<{ entry: SequenceEntry; newSequence: number }>>();

  const committedCollisions: Array<{ first: SequenceEntry; duplicate: SequenceEntry }> = [];
  const isWritable = (file: string): boolean => !writableFiles || writableFiles.has(file);

  // An earlier entry can collide with several later ones. Once it is renumbered it must not be
  // rewritten again, and the later entries now collide with each other instead: the first of
  // them takes over the value (`successor`), and the rest are collisions with it.
  const successor = new Map<SequenceEntry, SequenceEntry>();

  for (const collision of collisions) {
    const target = pickFixTarget(collision, isWritable);
    if (!target) {
      committedCollisions.push(collision);
      continue;
    }
    const heir = successor.get(target);
    if (heir) {
      committedCollisions.push({ first: heir, duplicate: collision.duplicate });
      continue;
    }
    if (target === collision.first) successor.set(target, collision.duplicate);
    const eid = target.entityId.toLowerCase();
    const current = maxSeqPerEntity.get(eid) ?? target.sequence;
    const newSeq = current + 1;
    maxSeqPerEntity.set(eid, newSeq);

    // Also register the new sequence in `seen` to avoid cascading collisions
    seen.set(`${eid}|${newSeq}`, { ...target, sequence: newSeq });

    fixes.push({
      file: target.file,
      entityId: target.entityId,
      originalSequence: target.sequence,
      newSequence: newSeq,
      line: target.line,
    });

    if (!fixesByFile.has(target.file)) fixesByFile.set(target.file, []);
    fixesByFile.get(target.file)!.push({ entry: target, newSequence: newSeq });
  }

  // Phase 4: Apply fixes — rewrite files
  if (!dryRun) {
    for (const [file, fileFixes] of fixesByFile) {
      const filePath = join(migrationsDir, file);
      let lines = readFileSync(filePath, 'utf-8').split('\n');

      // Apply fixes in reverse line order so line numbers stay valid
      const sortedFixes = fileFixes.sort((a, b) => b.entry.line - a.entry.line);
      for (const { entry, newSequence } of sortedFixes) {
        const lineIdx = entry.line - 1; // 0-based
        const line = lines[lineIdx];
        const seqStr = String(entry.sequence);
        const newLine =
          line.substring(0, entry.offset) +
          String(newSequence) +
          ', -- auto-bumped from ' + seqStr + ' (UQ_EntityField_EntityID_Sequence dedup)' +
          line.substring(entry.offset + entry.length);
        lines[lineIdx] = newLine;
      }

      writeFileSync(filePath, lines.join('\n'), 'utf-8');
    }
  }

  return {
    filesScanned: files.length,
    totalInserts: allEntries.length,
    totalCollisions: collisions.length,
    fixes,
    collisions,
    committedCollisions,
  };
}

/**
 * The side of a collision to renumber: the later entry, unless only the earlier one may be
 * edited. Null when neither may.
 */
function pickFixTarget(
  collision: { first: SequenceEntry; duplicate: SequenceEntry },
  isWritable: (file: string) => boolean
): SequenceEntry | null {
  if (isWritable(collision.duplicate.file)) return collision.duplicate;
  if (isWritable(collision.first.file)) return collision.first;
  return null;
}

/** @deprecated Use {@link DeduplicateEntityFieldSequences}. */
export function deduplicateEntityFieldSequences(
  migrationsDir: string,
  dryRun: boolean = false,
  writableFiles?: ReadonlySet<string>
): DeduplicationResult {
  return DeduplicateEntityFieldSequences(migrationsDir, dryRun, writableFiles);
}

/**
 * Extracts all EntityField INSERT (EntityID, Sequence) pairs from a SQL file.
 *
 * Matches the pattern produced by the converter:
 *   INSERT INTO __mj."EntityField"
 *   (
 *   "ID",
 *   "EntityID",
 *   "Sequence",
 *   ...
 *   )
 *   VALUES
 *   (
 *   'uuid-id',
 *   'uuid-entity-id', -- optional comment
 *   100048,
 *   ...
 */
function extractEntityFieldInserts(content: string, fileName: string): SequenceEntry[] {
  const entries: SequenceEntry[] = [];
  const lines = content.split('\n');

  // Strategy: find lines with INSERT INTO __mj."EntityField", then scan forward
  // through column list to find VALUES, then extract positional values for EntityID (pos 2) and Sequence (pos 3).
  for (let i = 0; i < lines.length; i++) {
    // Accept `__mj."EntityField"` as well as `"__mj"."EntityField"` — the v5.3
    // Missing_Metadata file quotes the schema, older regex missed its inserts
    // and the (EntityID, Sequence) collisions went undetected (e.g. v5.3
    // ReplayRun at 100040 collided with v5.28 RestoreReason at the same value).
    if (!/INSERT\s+INTO\s+"?__mj"?\."EntityField"/i.test(lines[i])) continue;

    // Found an INSERT. Determine the column order by scanning the column list.
    // Look for the column list to find positions of "EntityID" and "Sequence"
    let entityIdPos = -1;
    let sequencePos = -1;
    let colIndex = 0;
    let j = i + 1;

    // Skip to opening paren of column list
    while (j < lines.length && !lines[j].includes('(')) j++;
    j++; // skip the ( line itself

    // Read column names until closing )
    while (j < lines.length && !lines[j].trim().startsWith(')')) {
      const colName = lines[j].trim().replace(/,$/, '').replace(/"/g, '').trim();
      if (colName === 'EntityID') entityIdPos = colIndex;
      if (colName === 'Sequence') sequencePos = colIndex;
      colIndex++;
      j++;
    }

    if (entityIdPos === -1 || sequencePos === -1) continue;

    // Now find the VALUES section
    while (j < lines.length && !/\bVALUES\b/i.test(lines[j])) j++;
    if (j >= lines.length) continue;

    // Skip to opening paren of VALUES
    while (j < lines.length && !lines[j].includes('(')) j++;
    j++; // skip the ( line itself

    // Read values positionally
    let valIndex = 0;
    let entityId = '';
    let sequence = 0;
    let seqLine = 0;
    let seqOffset = 0;
    let seqLength = 0;

    while (j < lines.length && !lines[j].trim().startsWith(')')) {
      const rawValue = lines[j].trim();

      if (valIndex === entityIdPos) {
        // EntityID value — extract UUID from 'uuid', possibly with trailing comment
        const match = rawValue.match(/^'([^']+)'/);
        if (match) entityId = match[1];
      }

      if (valIndex === sequencePos) {
        // Sequence value — extract integer, possibly with trailing comma/comment
        const match = rawValue.match(/^(\d+)/);
        if (match) {
          sequence = parseInt(match[1], 10);
          seqLine = j + 1; // 1-based line number
          // Find the offset of the number within the line
          const lineContent = lines[j];
          const numMatch = lineContent.match(/^(\s*)(\d+)/);
          if (numMatch) {
            seqOffset = numMatch[1].length;
            seqLength = numMatch[2].length;
          }
        }
      }

      valIndex++;
      j++;
    }

    if (entityId && sequence > 0 && seqLine > 0) {
      entries.push({
        entityId,
        sequence,
        file: fileName,
        line: seqLine,
        offset: seqOffset,
        length: seqLength,
      });
    }
  }

  return entries;
}
