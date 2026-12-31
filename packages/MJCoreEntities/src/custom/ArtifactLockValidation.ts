import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { DocumentLiveBlockEngine } from './DocumentLiveBlockEngine';
import { SlideDeckEngine, SlideDeckSpec, SlideRegionSpec, SlideSpec } from './SlideDeckEngine';
import {
  EXCEL_MAX_COLS,
  EXCEL_MAX_ROWS,
  FormatCellAddress,
  ParseCellAddress,
  ParseRangeAddress,
  SpreadsheetEngine,
  SpreadsheetProtectedRangeSpec,
  WorkbookSpec,
  WorksheetSpec,
} from './SpreadsheetEngine';

/**
 * Outcome of validating an artifact content mutation against document locks, slide locks,
 * and spreadsheet protected ranges.
 */
export interface ArtifactLockValidationResult {
  Allowed: boolean;
  Reason?: string;
}

/** Optional configuration and pre-parsed workbook cache evaluated alongside primary `Content` during lock validation. */
export interface ArtifactLockValidationOptions {
  currentConfiguration?: string | null;
  nextConfiguration?: string | null;
  /** Optional pre-parsed workbooks (e.g. `.xlsx` decoded off-thread once per save) keyed by {@link MakePreParsedWorkbookCacheKey}. */
  preParsedWorkbooks?: ReadonlyMap<string, WorkbookSpec>;
}

/**
 * Builds an unambiguous `(content, configuration)` composite cache key for `preParsedWorkbooks`.
 * Never share keys across different `(content, config)` pairs because JSON `Configuration` overrides `.xlsx` metadata.
 */
export function MakePreParsedWorkbookCacheKey(content: string | null | undefined, configuration?: string | null): string {
  const c = typeof content === 'string' ? content : '';
  const cfg = typeof configuration === 'string' ? configuration : '';
  return `${c.length}:${c}\0${cfg.length}:${cfg}`;
}

type StructuredJsonKind = 'slides' | 'workbook' | null;
type SlideLockFields = { Locked?: boolean; LockedByUserID?: string; AllowEditors?: boolean };

interface RangeBounds {
  startRow: number;
  endRow: number;
  startCol: number;
  endCol: number;
}

interface CompiledProtectedRangeEntry extends RangeBounds {
  rule: SpreadsheetProtectedRangeSpec;
}

interface CompiledProtectedRangeIndex {
  byRow: Map<number, CompiledProtectedRangeEntry[]>;
  byCol: Map<number, CompiledProtectedRangeEntry[]>;
  wideRules: CompiledProtectedRangeEntry[];
}

interface CompiledProtectedRangeData {
  index: CompiledProtectedRangeIndex;
  allEntries: CompiledProtectedRangeEntry[];
  unparsedRules: SpreadsheetProtectedRangeSpec[];
}

interface ActorLockContext {
  actorUserId: string | null | undefined;
  normActor: string;
  isOwner: boolean;
  effectiveOwnerId: string;
}

interface SpreadsheetEditContext {
  UserID?: string;
  OwnerUserID: string;
  IsEditor: boolean;
}

interface SheetStructureDiff {
  prevRowsLen: number;
  nextRowsLen: number;
  firstRowMismatchIdx: number;
  prevColsLen: number;
  nextColsLen: number;
  firstColMismatchIdx: number;
  sortSpecChanged: boolean;
  mergeRangesChanged: boolean;
}

interface MutationPayloadContext {
  currentContent: string;
  nextContent: string;
  currentConfig: string | null;
  nextConfig: string | null;
  currentContentKind: StructuredJsonKind;
  nextContentKind: StructuredJsonKind;
  currentConfigKind: StructuredJsonKind;
  nextConfigKind: StructuredJsonKind;
  hasCurrentSlides: boolean;
  isSlidesInvolved: boolean;
  hasCurrentWorkbook: boolean;
  isWorkbookInvolved: boolean;
}

// Maximum row/column span eligible for per-axis bucket indexing before falling back to wideRules.
const INDEXED_BUCKET_SPAN = 64;

function createActorLockContext(actorUserId: string | null | undefined, isOwner: boolean): ActorLockContext {
  const normActor = actorUserId ? NormalizeUUID(actorUserId) : '';
  const effectiveOwnerId = isOwner && actorUserId ? actorUserId : '__artifact_owner__';
  return { actorUserId, normActor, isOwner, effectiveOwnerId };
}

function parseWorkbookWithCache(
  content: string | null | undefined,
  config: string | null | undefined,
  preParsedWorkbooks?: ReadonlyMap<string, WorkbookSpec>,
): WorkbookSpec {
  if (preParsedWorkbooks) {
    const hit = preParsedWorkbooks.get(MakePreParsedWorkbookCacheKey(content, config));
    if (hit) {
      return hit;
    }
  }
  return SpreadsheetEngine.Instance.ParseWorkbook(content, config, { SkipEvaluate: true });
}

function isSlideLockConfigEqual(a: SlideLockFields | undefined, b: SlideLockFields | undefined): boolean {
  return (
    Boolean(a?.Locked) === Boolean(b?.Locked) &&
    (a?.LockedByUserID ?? '').trim().toLowerCase() === (b?.LockedByUserID ?? '').trim().toLowerCase() &&
    Boolean(a?.AllowEditors) === Boolean(b?.AllowEditors)
  );
}

function checkUniqueNonEmptyIds<T>(
  items: readonly T[] | undefined,
  getId: (item: T) => string | undefined | null,
  formatReason: (dupId: string) => string,
): ArtifactLockValidationResult | null {
  if (!items || items.length === 0) {
    return null;
  }
  const dupId = findDuplicateNonEmptyId(items.map(getId));
  return dupId ? { Allowed: false, Reason: formatReason(dupId) } : null;
}

function doParsedRangesOverlap(a: RangeBounds, b: RangeBounds): boolean {
  return a.startRow <= b.endRow && b.startRow <= a.endRow && a.startCol <= b.endCol && b.startCol <= a.endCol;
}

function addEntryToAxisBuckets(buckets: Map<number, CompiledProtectedRangeEntry[]>, start: number, end: number, entry: CompiledProtectedRangeEntry): void {
  for (let idx = start; idx <= end; idx++) {
    let list = buckets.get(idx);
    if (!list) {
      list = [];
      buckets.set(idx, list);
    }
    list.push(entry);
  }
}

function indexProtectedRangeEntry(index: CompiledProtectedRangeIndex, entry: CompiledProtectedRangeEntry): void {
  if (entry.endRow - entry.startRow <= INDEXED_BUCKET_SPAN) {
    addEntryToAxisBuckets(index.byRow, entry.startRow, entry.endRow, entry);
  } else if (entry.endCol - entry.startCol <= INDEXED_BUCKET_SPAN) {
    addEntryToAxisBuckets(index.byCol, entry.startCol, entry.endCol, entry);
  } else {
    index.wideRules.push(entry);
  }
}

function buildCompiledProtectedRangeIndex(
  rules: readonly SpreadsheetProtectedRangeSpec[],
  maxRows: number,
  maxCols: number,
  predicate?: (rule: SpreadsheetProtectedRangeSpec) => boolean,
): CompiledProtectedRangeData {
  const index: CompiledProtectedRangeIndex = {
    byRow: new Map<number, CompiledProtectedRangeEntry[]>(),
    byCol: new Map<number, CompiledProtectedRangeEntry[]>(),
    wideRules: [],
  };
  const allEntries: CompiledProtectedRangeEntry[] = [];
  const unparsedRules: SpreadsheetProtectedRangeSpec[] = [];

  for (const rule of rules) {
    if (predicate && !predicate(rule)) {
      continue;
    }
    const bounds = ParseRangeAddress(rule.Range, maxRows, maxCols);
    if (!bounds) {
      unparsedRules.push(rule);
      continue;
    }
    const entry: CompiledProtectedRangeEntry = {
      rule,
      startRow: bounds.startRow,
      endRow: bounds.endRow,
      startCol: bounds.startCol,
      endCol: bounds.endCol,
    };
    allEntries.push(entry);
    indexProtectedRangeEntry(index, entry);
  }

  return { index, allEntries, unparsedRules };
}

function isActorAllowedForLockRule(rule: SpreadsheetProtectedRangeSpec, editCtx: SpreadsheetEditContext): boolean {
  const actor = (editCtx.UserID ?? '').trim();
  if (actor && editCtx.OwnerUserID && UUIDsEqual(actor, editCtx.OwnerUserID)) {
    return true;
  }
  if (actor && rule.LockedByUserID && UUIDsEqual(actor, rule.LockedByUserID)) {
    return true;
  }
  return Boolean(rule.AllowEditors && editCtx.IsEditor);
}

function isCellBlockedByEntry(entry: CompiledProtectedRangeEntry, row: number, col: number, editCtx: SpreadsheetEditContext): boolean {
  const inBounds = row >= entry.startRow && row <= entry.endRow && col >= entry.startCol && col <= entry.endCol;
  return inBounds && !isActorAllowedForLockRule(entry.rule, editCtx);
}

function checkSheetCellWithIndex(index: CompiledProtectedRangeIndex, cellAddress: string, editCtx: SpreadsheetEditContext): ArtifactLockValidationResult {
  const pos = ParseCellAddress(cellAddress);
  if (!pos) {
    return { Allowed: true };
  }
  const candidates: Array<readonly CompiledProtectedRangeEntry[] | undefined> = [index.byRow.get(pos.row), index.byCol.get(pos.col), index.wideRules];
  for (const bucket of candidates) {
    if (!bucket) {
      continue;
    }
    for (const entry of bucket) {
      if (isCellBlockedByEntry(entry, pos.row, pos.col, editCtx)) {
        return {
          Allowed: false,
          Reason: `Cell '${cellAddress}' falls inside protected range '${entry.rule.Range}' (locked by ${entry.rule.LockedByUserID}).`,
        };
      }
    }
  }
  return { Allowed: true };
}

function findOverlappingEntryInList(
  nextBounds: RangeBounds,
  entries: readonly CompiledProtectedRangeEntry[] | undefined,
  seen: Set<CompiledProtectedRangeEntry>,
): SpreadsheetProtectedRangeSpec | null {
  if (!entries) {
    return null;
  }
  for (const entry of entries) {
    if (seen.has(entry)) {
      continue;
    }
    seen.add(entry);
    if (doParsedRangesOverlap(nextBounds, entry)) {
      return entry.rule;
    }
  }
  return null;
}

function findOverlappingEntryInAxisBuckets(
  nextBounds: RangeBounds,
  buckets: Map<number, CompiledProtectedRangeEntry[]>,
  axis: 'row' | 'col',
  seen: Set<CompiledProtectedRangeEntry>,
): SpreadsheetProtectedRangeSpec | null {
  const start = axis === 'row' ? nextBounds.startRow : nextBounds.startCol;
  const end = axis === 'row' ? nextBounds.endRow : nextBounds.endCol;
  if (end - start <= INDEXED_BUCKET_SPAN) {
    for (let idx = start; idx <= end; idx++) {
      const hit = findOverlappingEntryInList(nextBounds, buckets.get(idx), seen);
      if (hit) {
        return hit;
      }
    }
    return null;
  }
  for (const bucketEntries of buckets.values()) {
    const hit = findOverlappingEntryInList(nextBounds, bucketEntries, seen);
    if (hit) {
      return hit;
    }
  }
  return null;
}

function findOverlappingIndexedProtectedRule(nextBounds: RangeBounds, compiled: CompiledProtectedRangeData): SpreadsheetProtectedRangeSpec | null {
  const isRowNarrow = nextBounds.endRow - nextBounds.startRow <= INDEXED_BUCKET_SPAN;
  const isColNarrow = nextBounds.endCol - nextBounds.startCol <= INDEXED_BUCKET_SPAN;
  if (!isRowNarrow && !isColNarrow) {
    return findOverlappingEntryInList(nextBounds, compiled.allEntries, new Set());
  }
  const seen = new Set<CompiledProtectedRangeEntry>();
  const primaryAxis = isRowNarrow ? 'row' : 'col';
  const secondaryAxis = isRowNarrow ? 'col' : 'row';
  const primaryBuckets = isRowNarrow ? compiled.index.byRow : compiled.index.byCol;
  const secondaryBuckets = isRowNarrow ? compiled.index.byCol : compiled.index.byRow;
  return (
    findOverlappingEntryInAxisBuckets(nextBounds, primaryBuckets, primaryAxis, seen) ??
    findOverlappingEntryInList(nextBounds, compiled.index.wideRules, seen) ??
    findOverlappingEntryInAxisBuckets(nextBounds, secondaryBuckets, secondaryAxis, seen)
  );
}

function findFirstIdMismatchIndex<T>(prevItems: ReadonlyArray<T> | undefined, nextItems: ReadonlyArray<T> | undefined, getId: (item: T) => string): number {
  const prev = prevItems ?? [];
  const next = nextItems ?? [];
  const shared = Math.min(prev.length, next.length);
  for (let i = 0; i < shared; i++) {
    if (getId(prev[i]) !== getId(next[i])) {
      return i;
    }
  }
  return shared;
}

function inspectStructuredJsonKind(raw: string | null | undefined): StructuredJsonKind {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as { Slides?: Array<object>; Worksheets?: Array<object> };
    if (Array.isArray(parsed.Slides)) {
      return 'slides';
    }
    if (Array.isArray(parsed.Worksheets)) {
      return 'workbook';
    }
  } catch {
    return null;
  }
  return null;
}

function isXlsxBinaryTextPayload(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') {
    return false;
  }
  const trimmed = raw.trim();
  return trimmed.startsWith('data:') || trimmed.startsWith('UEsDB');
}

function isLockedByOtherUser(locked: boolean | undefined, lockedByUserId: string | undefined, normActor: string): boolean {
  if (!locked) {
    return false;
  }
  return !normActor || NormalizeUUID(lockedByUserId ?? '') !== normActor;
}

function findDuplicateNonEmptyId(ids: Array<string | undefined | null>): string | null {
  const seen = new Set<string>();
  for (const raw of ids) {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
      continue;
    }
    if (seen.has(trimmed)) {
      return trimmed;
    }
    seen.add(trimmed);
  }
  return null;
}

function buildSpreadsheetOrMalformedResult(err: unknown, fallbackReason: string): ArtifactLockValidationResult {
  const msg = err instanceof Error ? err.message : '';
  if (msg.startsWith('Spreadsheet ')) {
    return { Allowed: false, Reason: msg };
  }
  return { Allowed: false, Reason: fallbackReason };
}

function validateNewRegionLocks(
  regions: readonly SlideRegionSpec[],
  normActor: string,
  existingRegionIds?: ReadonlySet<string>,
): ArtifactLockValidationResult | null {
  for (const reg of regions) {
    if (existingRegionIds && existingRegionIds.has(reg.RegionID)) {
      continue;
    }
    if (isLockedByOtherUser(reg.Locked, reg.LockedByUserID, normActor)) {
      return {
        Allowed: false,
        Reason: 'Cannot create locked region with another user as LockedByUserID.',
      };
    }
  }
  return null;
}

function validateNewSlideLocks(slide: SlideSpec, normActor: string, isOwner: boolean): ArtifactLockValidationResult | null {
  const dupRegionErr = checkUniqueNonEmptyIds(
    slide.Regions,
    (r) => r.RegionID,
    (id) => `Duplicate RegionID '${id}' is not allowed.`,
  );
  if (dupRegionErr) {
    return dupRegionErr;
  }
  if (isOwner) {
    return null;
  }
  if (isLockedByOtherUser(slide.Locked, slide.LockedByUserID, normActor)) {
    return {
      Allowed: false,
      Reason: 'Cannot create locked slide with another user as LockedByUserID.',
    };
  }
  return validateNewRegionLocks(slide.Regions, normActor);
}

function findFirstValidationError<T>(items: readonly T[], check: (item: T) => ArtifactLockValidationResult | null): ArtifactLockValidationResult | null {
  for (const item of items) {
    const err = check(item);
    if (err) {
      return err;
    }
  }
  return null;
}

function validateCollectionIdsAndItems<T>(
  items: readonly T[],
  getId: (item: T) => string,
  idLabel: string,
  checkItem: (item: T) => ArtifactLockValidationResult | null,
): ArtifactLockValidationResult | null {
  return checkUniqueNonEmptyIds(items, getId, (id) => `Duplicate ${idLabel} '${id}' is not allowed.`) ?? findFirstValidationError(items, checkItem);
}

function validateNewSlideDeckPayload(nextContent: string, normActor: string, isOwner: boolean): ArtifactLockValidationResult {
  const nextDeck = SlideDeckEngine.Instance.ParseDeckSpec(nextContent);
  const err = validateCollectionIdsAndItems(
    nextDeck.Slides,
    (s) => s.SlideID,
    'SlideID',
    (slide) => validateNewSlideLocks(slide, normActor, isOwner),
  );
  return err ?? { Allowed: true };
}

function validateNewSheetProtectedRanges(
  sheet: WorksheetSpec,
  normActor: string,
  isOwner: boolean,
  includeWorksheetName: boolean,
): ArtifactLockValidationResult | null {
  const ranges = sheet.ProtectedRanges ?? [];
  const dupRangeErr = checkUniqueNonEmptyIds(
    ranges,
    (r) => r.RangeID,
    (id) => (includeWorksheetName ? `Duplicate RangeID '${id}' on worksheet '${sheet.Name}' is not allowed.` : `Duplicate RangeID '${id}' is not allowed.`),
  );
  if (dupRangeErr) {
    return dupRangeErr;
  }
  if (isOwner) {
    return null;
  }
  for (const rule of ranges) {
    if (!normActor || NormalizeUUID(rule.LockedByUserID) !== normActor) {
      return {
        Allowed: false,
        Reason: `Cannot create protected range '${rule.Range}' with spoofed LockedByUserID.`,
      };
    }
  }
  return null;
}

function validateNewWorkbookPayload(
  nextContent: string,
  actorCtx: ActorLockContext,
  preParsedWorkbooks?: ReadonlyMap<string, WorkbookSpec>,
): ArtifactLockValidationResult {
  const nextWb = parseWorkbookWithCache(nextContent, undefined, preParsedWorkbooks);
  const err = validateCollectionIdsAndItems(
    nextWb.Worksheets,
    (w) => w.SheetID,
    'SheetID',
    (sheet) => validateNewSheetProtectedRanges(sheet, actorCtx.normActor, actorCtx.isOwner, false),
  );
  return err ?? { Allowed: true };
}

function validateNewLocksOnEmptyContent(
  nextContent: string,
  actorCtx: ActorLockContext,
  preParsedWorkbooks?: ReadonlyMap<string, WorkbookSpec>,
): ArtifactLockValidationResult | null {
  const kind = inspectStructuredJsonKind(nextContent);
  const isWorkbookPayload = kind === 'workbook' || isXlsxBinaryTextPayload(nextContent);
  const isSlidePayload = kind === 'slides';
  if (!isWorkbookPayload && !isSlidePayload) {
    return null;
  }
  try {
    return isSlidePayload
      ? validateNewSlideDeckPayload(nextContent, actorCtx.normActor, actorCtx.isOwner)
      : validateNewWorkbookPayload(nextContent, actorCtx, preParsedWorkbooks);
  } catch (err) {
    return buildSpreadsheetOrMalformedResult(err, 'Write rejected: malformed update to structured document.');
  }
}

function canNonOwnerModifySlideLockMetadata(prevLock: SlideLockFields, nextLock: SlideLockFields, normActor: string): boolean {
  if (isSlideLockConfigEqual(prevLock, nextLock)) {
    return true;
  }
  if (normActor === '') {
    return false;
  }
  const nextOwnerMatch = NormalizeUUID(nextLock.LockedByUserID ?? '') === normActor;
  if (!prevLock.Locked) {
    return Boolean(nextLock.Locked) && nextOwnerMatch && !nextLock.AllowEditors;
  }
  const prevOwnerMatch = NormalizeUUID(prevLock.LockedByUserID ?? '') === normActor;
  return prevOwnerMatch && (!nextLock.Locked || nextOwnerMatch);
}

function validateSlideDeckUniqueIds(nextDeck: SlideDeckSpec): ArtifactLockValidationResult | null {
  return (
    checkUniqueNonEmptyIds(
      nextDeck.Slides,
      (s) => s.SlideID,
      (id) => `Duplicate SlideID '${id}' is not allowed.`,
    ) ??
    findFirstValidationError(nextDeck.Slides, (slide) =>
      checkUniqueNonEmptyIds(
        slide.Regions,
        (r) => r.RegionID,
        (id) => `Duplicate RegionID '${id}' on slide '${slide.SlideID}' is not allowed.`,
      ),
    )
  );
}

function validateSlideRegionsTransition(
  prevSlide: SlideSpec,
  nextSlide: SlideSpec | undefined,
  actorCtx: ActorLockContext,
): ArtifactLockValidationResult | null {
  if (prevSlide.Regions.length === 0) {
    return null;
  }
  const nextRegionsById = nextSlide ? new Map(nextSlide.Regions.map((r) => [r.RegionID, r])) : null;
  for (const prevRegion of prevSlide.Regions) {
    const regionCheck = SlideDeckEngine.Instance.CanActorEditRegion(prevSlide, prevRegion, actorCtx.actorUserId, actorCtx.effectiveOwnerId, true);
    const nextRegion = nextRegionsById?.get(prevRegion.RegionID);
    if (!regionCheck.Allowed) {
      if (!nextSlide || !nextRegion || JSON.stringify(prevRegion) !== JSON.stringify(nextRegion)) {
        return { Allowed: false, Reason: regionCheck.Reason };
      }
      continue;
    }
    if (!actorCtx.isOwner && nextRegion && !canNonOwnerModifySlideLockMetadata(prevRegion, nextRegion, actorCtx.normActor)) {
      return {
        Allowed: false,
        Reason: 'Cannot modify slide region lock metadata without owner permission.',
      };
    }
  }
  return null;
}

function validateExistingSlideTransition(
  prevSlide: SlideSpec,
  nextSlide: SlideSpec | undefined,
  actorCtx: ActorLockContext,
): ArtifactLockValidationResult | null {
  const slideCheck = SlideDeckEngine.Instance.CanActorEditSlide(prevSlide, actorCtx.actorUserId, actorCtx.effectiveOwnerId, true);
  if (!slideCheck.Allowed) {
    if (!nextSlide || JSON.stringify(prevSlide) !== JSON.stringify(nextSlide)) {
      return { Allowed: false, Reason: slideCheck.Reason };
    }
    return null;
  }
  if (!actorCtx.isOwner && nextSlide && !canNonOwnerModifySlideLockMetadata(prevSlide, nextSlide, actorCtx.normActor)) {
    return {
      Allowed: false,
      Reason: 'Cannot modify slide lock metadata without owner permission.',
    };
  }
  return validateSlideRegionsTransition(prevSlide, nextSlide, actorCtx);
}

function validateAddedSlideAndRegionLocks(
  prevSlidesById: Map<string, SlideSpec>,
  nextDeck: SlideDeckSpec,
  normActor: string,
): ArtifactLockValidationResult | null {
  return findFirstValidationError(nextDeck.Slides, (nextSlide) => {
    const prevSlide = prevSlidesById.get(nextSlide.SlideID);
    if (!prevSlide && isLockedByOtherUser(nextSlide.Locked, nextSlide.LockedByUserID, normActor)) {
      return {
        Allowed: false,
        Reason: 'Cannot create locked slide with another user as LockedByUserID.',
      };
    }
    const prevRegIds = new Set(prevSlide ? prevSlide.Regions.map((r) => r.RegionID) : []);
    return validateNewRegionLocks(nextSlide.Regions, normActor, prevRegIds);
  });
}

function validateSlideDeckLockTransition(prevDeck: SlideDeckSpec, nextDeck: SlideDeckSpec, actorCtx: ActorLockContext): ArtifactLockValidationResult {
  const nextSlidesById = new Map(nextDeck.Slides.map((s) => [s.SlideID, s]));
  const err =
    validateSlideDeckUniqueIds(nextDeck) ??
    findFirstValidationError(prevDeck.Slides, (prevSlide) => validateExistingSlideTransition(prevSlide, nextSlidesById.get(prevSlide.SlideID), actorCtx)) ??
    (actorCtx.isOwner ? null : validateAddedSlideAndRegionLocks(new Map(prevDeck.Slides.map((s) => [s.SlideID, s])), nextDeck, actorCtx.normActor));
  return err ?? { Allowed: true };
}

function serializeSheetCellForLockDiff(cell: WorkbookSpec['Worksheets'][number]['Cells'][string] | undefined): string {
  if (!cell) {
    return 'null';
  }
  return JSON.stringify({ ...cell, ComputedValue: undefined, DisplayValue: undefined });
}

function isProtectedRangeRuleModified(rule: SpreadsheetProtectedRangeSpec, nextRule: SpreadsheetProtectedRangeSpec | undefined): boolean {
  if (!nextRule) {
    return true;
  }
  return (
    nextRule.Range !== rule.Range ||
    Boolean(nextRule.AllowEditors) !== Boolean(rule.AllowEditors) ||
    NormalizeUUID(nextRule.LockedByUserID) !== NormalizeUUID(rule.LockedByUserID) ||
    (nextRule.Description ?? '') !== (rule.Description ?? '') ||
    (nextRule.LockedAt ?? '') !== (rule.LockedAt ?? '')
  );
}

function validateExistingSheetRuleEdits(
  rules: readonly SpreadsheetProtectedRangeSpec[],
  nextRulesById: Map<string, SpreadsheetProtectedRangeSpec>,
  actorCtx: ActorLockContext,
): ArtifactLockValidationResult | null {
  for (const rule of rules) {
    const isRuleOwner = actorCtx.isOwner || (actorCtx.normActor !== '' && NormalizeUUID(rule.LockedByUserID) === actorCtx.normActor);
    if (!isRuleOwner && isProtectedRangeRuleModified(rule, nextRulesById.get(rule.RangeID))) {
      return {
        Allowed: false,
        Reason: `Cannot alter or remove protected range '${rule.Range}' without owner permission.`,
      };
    }
  }
  return null;
}

function computeSheetBounds(prevSheet: WorksheetSpec, nextSheet: WorksheetSpec): { maxRows: number; maxCols: number } {
  return {
    maxRows: Math.max(prevSheet.Rows?.length ?? 0, nextSheet.Rows?.length ?? 0, 1000),
    maxCols: Math.max(prevSheet.Columns?.length ?? 0, nextSheet.Columns?.length ?? 0, 260),
  };
}

function buildDisallowedPrevRuleIndex(
  prevRules: readonly SpreadsheetProtectedRangeSpec[],
  bounds: { maxRows: number; maxCols: number },
  normActor: string,
): CompiledProtectedRangeData | null {
  if (prevRules.length === 0) {
    return null;
  }
  return buildCompiledProtectedRangeIndex(prevRules, bounds.maxRows, bounds.maxCols, (prevRule) => {
    const isCreator = normActor !== '' && NormalizeUUID(prevRule.LockedByUserID) === normActor;
    return !isCreator && !prevRule.AllowEditors;
  });
}

function validateSingleNewSheetRangeRule(
  nextRule: SpreadsheetProtectedRangeSpec,
  bounds: { maxRows: number; maxCols: number },
  normActor: string,
  disallowedPrev: CompiledProtectedRangeData | null,
): ArtifactLockValidationResult | null {
  if (!normActor || NormalizeUUID(nextRule.LockedByUserID) !== normActor) {
    return {
      Allowed: false,
      Reason: `Cannot create protected range '${nextRule.Range}' with spoofed LockedByUserID.`,
    };
  }
  const nextParsed = ParseRangeAddress(nextRule.Range, bounds.maxRows, bounds.maxCols);
  if (!nextParsed) {
    return {
      Allowed: false,
      Reason: `Invalid protected range address '${nextRule.Range}'.`,
    };
  }
  if (!disallowedPrev) {
    return null;
  }
  if (disallowedPrev.unparsedRules.length > 0) {
    return {
      Allowed: false,
      Reason: `Cannot add protected range '${nextRule.Range}' overlapping locked range '${disallowedPrev.unparsedRules[0].Range}'.`,
    };
  }
  const overlapping = findOverlappingIndexedProtectedRule(nextParsed, disallowedPrev);
  if (overlapping) {
    return {
      Allowed: false,
      Reason: `Cannot add protected range '${nextRule.Range}' overlapping locked range '${overlapping.Range}'.`,
    };
  }
  return null;
}

function validateNewSheetRangeRules(nextSheet: WorksheetSpec, prevSheet: WorksheetSpec, actorCtx: ActorLockContext): ArtifactLockValidationResult | null {
  if (actorCtx.isOwner) {
    return null;
  }
  const prevRules = prevSheet.ProtectedRanges ?? [];
  const prevRulesById = new Map(prevRules.map((r) => [r.RangeID, r]));
  const newRules = (nextSheet.ProtectedRanges ?? []).filter((nr) => !prevRulesById.has(nr.RangeID));
  if (newRules.length === 0) {
    return null;
  }
  const bounds = computeSheetBounds(prevSheet, nextSheet);
  const disallowedPrev = buildDisallowedPrevRuleIndex(prevRules, bounds, actorCtx.normActor);
  for (const nextRule of newRules) {
    const err = validateSingleNewSheetRangeRule(nextRule, bounds, actorCtx.normActor, disallowedPrev);
    if (err) {
      return err;
    }
  }
  return null;
}

function computeAxisDiff<T>(
  prevItems: ReadonlyArray<T> | undefined,
  nextItems: ReadonlyArray<T> | undefined,
  getId: (item: T) => string,
): { prevLen: number; nextLen: number; firstMismatchIdx: number } {
  return {
    prevLen: prevItems?.length ?? 0,
    nextLen: nextItems?.length ?? 0,
    firstMismatchIdx: findFirstIdMismatchIndex(prevItems, nextItems, getId),
  };
}

function computeSheetStructureDiff(prevSheet: WorksheetSpec, nextSheet: WorksheetSpec): SheetStructureDiff {
  const rowDiff = computeAxisDiff(prevSheet.Rows, nextSheet.Rows, (r) => r.RowID);
  const colDiff = computeAxisDiff(prevSheet.Columns, nextSheet.Columns, (c) => c.ColumnID);
  return {
    prevRowsLen: rowDiff.prevLen,
    nextRowsLen: rowDiff.nextLen,
    firstRowMismatchIdx: rowDiff.firstMismatchIdx,
    prevColsLen: colDiff.prevLen,
    nextColsLen: colDiff.nextLen,
    firstColMismatchIdx: colDiff.firstMismatchIdx,
    sortSpecChanged: JSON.stringify(prevSheet.SortSpec ?? null) !== JSON.stringify(nextSheet.SortSpec ?? null),
    mergeRangesChanged: JSON.stringify(prevSheet.MergeRanges ?? []) !== JSON.stringify(nextSheet.MergeRanges ?? []),
  };
}

function hasAxisPrefixChanged(prevLen: number, nextLen: number, mismatchIdx: number, endIndex: number): boolean {
  const prevPrefixLen = Math.min(prevLen, endIndex);
  const nextPrefixLen = Math.min(nextLen, endIndex);
  return prevPrefixLen !== nextPrefixLen || mismatchIdx < prevPrefixLen;
}

function validateRuleAgainstStructureDiff(
  rule: SpreadsheetProtectedRangeSpec,
  parsedRange: RangeBounds,
  diff: SheetStructureDiff,
): ArtifactLockValidationResult | null {
  const sampleAddr = FormatCellAddress(parsedRange.startRow, parsedRange.startCol);
  const sampleDeniedReason = `Cell '${sampleAddr}' falls inside protected range '${rule.Range}' (locked by ${rule.LockedByUserID}).`;

  if (
    hasAxisPrefixChanged(diff.prevRowsLen, diff.nextRowsLen, diff.firstRowMismatchIdx, parsedRange.endRow) ||
    hasAxisPrefixChanged(diff.prevColsLen, diff.nextColsLen, diff.firstColMismatchIdx, parsedRange.endCol)
  ) {
    return { Allowed: false, Reason: sampleDeniedReason };
  }

  if (diff.sortSpecChanged) {
    return {
      Allowed: false,
      Reason: `Cannot alter sort specification on worksheet with protected range '${rule.Range}'.`,
    };
  }
  if (diff.mergeRangesChanged) {
    return {
      Allowed: false,
      Reason: `Cannot alter merged ranges on worksheet with protected range '${rule.Range}'.`,
    };
  }
  return null;
}

function validateSheetStructuralEdits(
  prevSheet: WorksheetSpec,
  nextSheet: WorksheetSpec,
  editCtx: SpreadsheetEditContext,
  isOwner: boolean,
): ArtifactLockValidationResult | null {
  const bounds = computeSheetBounds(prevSheet, nextSheet);
  const diff = computeSheetStructureDiff(prevSheet, nextSheet);
  for (const rule of prevSheet.ProtectedRanges ?? []) {
    const parsedRange = ParseRangeAddress(rule.Range, bounds.maxRows, bounds.maxCols);
    if (!parsedRange) {
      if (!isOwner) {
        return {
          Allowed: false,
          Reason: `Blocked structural edit: invalid protected range '${rule.Range}'.`,
        };
      }
      continue;
    }
    if (isActorAllowedForLockRule(rule, editCtx)) {
      continue;
    }
    const structErr = validateRuleAgainstStructureDiff(rule, parsedRange, diff);
    if (structErr) {
      return structErr;
    }
  }
  return null;
}

function validateSheetCellEdits(prevSheet: WorksheetSpec, nextSheet: WorksheetSpec, editCtx: SpreadsheetEditContext): ArtifactLockValidationResult | null {
  const compiledPrevCellIndex = buildCompiledProtectedRangeIndex(prevSheet.ProtectedRanges ?? [], EXCEL_MAX_ROWS, EXCEL_MAX_COLS).index;
  const prevCells = prevSheet.Cells ?? {};
  const nextCells = nextSheet.Cells ?? {};
  const allAddresses = new Set<string>([...Object.keys(prevCells), ...Object.keys(nextCells)]);
  for (const addr of allAddresses) {
    if (serializeSheetCellForLockDiff(prevCells[addr]) === serializeSheetCellForLockDiff(nextCells[addr])) {
      continue;
    }
    const perm = checkSheetCellWithIndex(compiledPrevCellIndex, addr, editCtx);
    if (!perm.Allowed) {
      return { Allowed: false, Reason: perm.Reason };
    }
  }
  return null;
}

function validateExistingWorksheetTransition(
  prevSheet: WorksheetSpec,
  nextSheet: WorksheetSpec | undefined,
  actorCtx: ActorLockContext,
  editCtx: SpreadsheetEditContext,
): ArtifactLockValidationResult | null {
  const rules = prevSheet.ProtectedRanges ?? [];
  if (!nextSheet) {
    if (rules.length > 0 && !actorCtx.isOwner) {
      return {
        Allowed: false,
        Reason: `Cannot delete worksheet '${prevSheet.Name}' containing protected ranges.`,
      };
    }
    return null;
  }

  const dupRangeErr = checkUniqueNonEmptyIds(
    nextSheet.ProtectedRanges,
    (r) => r.RangeID,
    (id) => `Duplicate RangeID '${id}' on worksheet '${prevSheet.Name}' is not allowed.`,
  );
  if (dupRangeErr) {
    return dupRangeErr;
  }

  const nextRulesById = new Map((nextSheet.ProtectedRanges ?? []).map((r) => [r.RangeID, r]));
  const ruleEditErr = validateExistingSheetRuleEdits(rules, nextRulesById, actorCtx);
  if (ruleEditErr) {
    return ruleEditErr;
  }

  const newRuleErr = validateNewSheetRangeRules(nextSheet, prevSheet, actorCtx);
  if (newRuleErr) {
    return newRuleErr;
  }

  if (rules.length === 0) {
    return null;
  }
  return validateSheetStructuralEdits(prevSheet, nextSheet, editCtx, actorCtx.isOwner) ?? validateSheetCellEdits(prevSheet, nextSheet, editCtx);
}

function indexWorksheetsById(sheets: readonly WorksheetSpec[]): Map<string, WorksheetSpec> {
  return new Map(sheets.map((s) => [s.SheetID, s]));
}

function validateAddedWorksheetsProtectedRanges(prevWb: WorkbookSpec, nextWb: WorkbookSpec, normActor: string): ArtifactLockValidationResult | null {
  const prevSheetsById = indexWorksheetsById(prevWb.Worksheets);
  return findFirstValidationError(nextWb.Worksheets, (nextSheet) =>
    prevSheetsById.has(nextSheet.SheetID) ? null : validateNewSheetProtectedRanges(nextSheet, normActor, false, true),
  );
}

function validateWorkbookLockTransition(prevWb: WorkbookSpec, nextWb: WorkbookSpec, actorCtx: ActorLockContext): ArtifactLockValidationResult {
  const nextSheetsById = indexWorksheetsById(nextWb.Worksheets);
  const editCtx: SpreadsheetEditContext = {
    UserID: actorCtx.actorUserId ?? undefined,
    OwnerUserID: actorCtx.effectiveOwnerId,
    IsEditor: true,
  };
  const err =
    validateCollectionIdsAndItems(
      nextWb.Worksheets,
      (s) => s.SheetID,
      'SheetID',
      () => null,
    ) ??
    findFirstValidationError(prevWb.Worksheets, (prevSheet) =>
      validateExistingWorksheetTransition(prevSheet, nextSheetsById.get(prevSheet.SheetID), actorCtx, editCtx),
    ) ??
    (actorCtx.isOwner ? null : validateAddedWorksheetsProtectedRanges(prevWb, nextWb, actorCtx.normActor));
  return err ?? { Allowed: true };
}

function validateEmptyInitialPayloads(
  currentContent: string,
  nextContent: string,
  actorCtx: ActorLockContext,
  options?: ArtifactLockValidationOptions,
): ArtifactLockValidationResult | null {
  const currentConfig = options?.currentConfiguration ?? null;
  if (currentContent.trim() || (currentConfig ?? '').trim()) {
    return null;
  }
  const nextConfig = options?.nextConfiguration ?? null;
  if (nextConfig && inspectStructuredJsonKind(nextConfig)) {
    const emptyConfigCheck = validateNewLocksOnEmptyContent(nextConfig, actorCtx, options?.preParsedWorkbooks);
    if (emptyConfigCheck !== null && !emptyConfigCheck.Allowed) {
      return emptyConfigCheck;
    }
  }
  const emptyContentCheck = validateNewLocksOnEmptyContent(nextContent, actorCtx, options?.preParsedWorkbooks);
  return emptyContentCheck !== null && !emptyContentCheck.Allowed ? emptyContentCheck : null;
}

function buildMutationPayloadContext(
  currentContent: string,
  nextContent: string,
  currentConfig: string | null,
  nextConfig: string | null,
): MutationPayloadContext {
  const currentContentKind = inspectStructuredJsonKind(currentContent);
  const nextContentKind = inspectStructuredJsonKind(nextContent);
  const currentConfigKind = inspectStructuredJsonKind(currentConfig);
  const nextConfigKind = inspectStructuredJsonKind(nextConfig);
  const hasCurrentSlides = currentContentKind === 'slides' || currentConfigKind === 'slides';
  const hasCurrentWorkbook = currentContentKind === 'workbook' || currentConfigKind === 'workbook' || isXlsxBinaryTextPayload(currentContent);
  return {
    currentContent,
    nextContent,
    currentConfig,
    nextConfig,
    currentContentKind,
    nextContentKind,
    currentConfigKind,
    nextConfigKind,
    hasCurrentSlides,
    isSlidesInvolved: hasCurrentSlides || nextContentKind === 'slides' || nextConfigKind === 'slides',
    hasCurrentWorkbook,
    isWorkbookInvolved: hasCurrentWorkbook || nextContentKind === 'workbook' || nextConfigKind === 'workbook' || isXlsxBinaryTextPayload(nextContent),
  };
}

function checkSlidePair(prevPayload: string, nextPayload: string, actorCtx: ActorLockContext): ArtifactLockValidationResult | null {
  if (!prevPayload.trim()) {
    const newCheck = validateNewLocksOnEmptyContent(nextPayload, actorCtx);
    return newCheck && !newCheck.Allowed ? newCheck : null;
  }
  const res = validateSlideDeckLockTransition(
    SlideDeckEngine.Instance.ParseDeckSpec(prevPayload),
    SlideDeckEngine.Instance.ParseDeckSpec(nextPayload),
    actorCtx,
  );
  return res.Allowed ? null : res;
}

function resolveRenderedSlidePayloads(ctx: MutationPayloadContext, isOwner: boolean): { prevPayload: string; nextPayload: string } {
  // Use Content only when it parses as slides (so an owner with Markdown Content + slides Configuration
  // never fails parsing), while still blocking non-owners replacing locked slides with Markdown Content.
  const prevPayload = ctx.currentContentKind === 'slides' ? ctx.currentContent : ctx.currentConfigKind === 'slides' ? (ctx.currentConfig ?? '') : '';
  const nonOwnerNonSlideOverride = !isOwner && ctx.nextContent.trim().length > 0 && ctx.nextContentKind !== 'slides';
  const nextPayload = nonOwnerNonSlideOverride
    ? ctx.nextContent
    : ctx.nextContentKind === 'slides'
      ? ctx.nextContent
      : ctx.nextConfigKind === 'slides'
        ? (ctx.nextConfig ?? '')
        : '';
  return { prevPayload, nextPayload };
}

function validateNewSlideSlot(payload: string | null, kind: StructuredJsonKind, actorCtx: ActorLockContext): ArtifactLockValidationResult | null {
  if (kind !== 'slides' || !payload) {
    return null;
  }
  const check = validateNewLocksOnEmptyContent(payload, actorCtx);
  return check && !check.Allowed ? check : null;
}

function validateSlideRenderedOrNewSlots(ctx: MutationPayloadContext, actorCtx: ActorLockContext): ArtifactLockValidationResult | null {
  if (ctx.hasCurrentSlides) {
    const { prevPayload, nextPayload } = resolveRenderedSlidePayloads(ctx, actorCtx.isOwner);
    if (prevPayload || nextPayload) {
      return checkSlidePair(prevPayload, nextPayload, actorCtx);
    }
    return null;
  }
  return validateNewSlideSlot(ctx.nextContent, ctx.nextContentKind, actorCtx) ?? validateNewSlideSlot(ctx.nextConfig, ctx.nextConfigKind, actorCtx);
}

function validateSlideSlotPairs(ctx: MutationPayloadContext, actorCtx: ActorLockContext): ArtifactLockValidationResult | null {
  if (ctx.currentContentKind === 'slides' || (ctx.hasCurrentSlides && ctx.nextContentKind === 'slides')) {
    const contentCheck = checkSlidePair(ctx.currentContent, ctx.nextContent, actorCtx);
    if (contentCheck) {
      return contentCheck;
    }
  }
  if (ctx.currentConfigKind === 'slides' || (ctx.hasCurrentSlides && ctx.nextConfigKind === 'slides')) {
    const configCheck = checkSlidePair(ctx.currentConfig ?? '', ctx.nextConfig ?? '', actorCtx);
    if (configCheck) {
      return configCheck;
    }
  }
  return null;
}

function validateSlidesLockMutation(ctx: MutationPayloadContext, actorCtx: ActorLockContext): ArtifactLockValidationResult | null {
  try {
    return validateSlideRenderedOrNewSlots(ctx, actorCtx) ?? validateSlideSlotPairs(ctx, actorCtx);
  } catch {
    return {
      Allowed: false,
      Reason: 'Write rejected: malformed update to structured presentation with protected regions.',
    };
  }
}

function validateNewWorkbookSlot(
  payload: string | null,
  isWorkbookSlot: boolean,
  actorCtx: ActorLockContext,
  preParsedWorkbooks?: ReadonlyMap<string, WorkbookSpec>,
): ArtifactLockValidationResult | null {
  if (!isWorkbookSlot || !payload) {
    return null;
  }
  const check = validateNewLocksOnEmptyContent(payload, actorCtx, preParsedWorkbooks);
  return check && !check.Allowed ? check : null;
}

function validateWorkbookEffectiveOrNewSlots(
  ctx: MutationPayloadContext,
  actorCtx: ActorLockContext,
  preParsedWorkbooks?: ReadonlyMap<string, WorkbookSpec>,
): ArtifactLockValidationResult | null {
  if (ctx.hasCurrentWorkbook) {
    const prevEffective = parseWorkbookWithCache(ctx.currentContent, ctx.currentConfig, preParsedWorkbooks);
    const nextEffective = parseWorkbookWithCache(ctx.nextContent, ctx.nextConfig, preParsedWorkbooks);
    const res = validateWorkbookLockTransition(prevEffective, nextEffective, actorCtx);
    return res.Allowed ? null : res;
  }
  const isNextContentWb = ctx.nextContentKind === 'workbook' || isXlsxBinaryTextPayload(ctx.nextContent);
  return (
    validateNewWorkbookSlot(ctx.nextContent, isNextContentWb, actorCtx, preParsedWorkbooks) ??
    validateNewWorkbookSlot(ctx.nextConfig, ctx.nextConfigKind === 'workbook', actorCtx, preParsedWorkbooks)
  );
}

function validateWorkbookSlotTransition(
  prevPayload: string | null,
  nextPayload: string | null,
  isContentSlot: boolean,
  wbCtx: { actorCtx: ActorLockContext; preParsedWorkbooks?: ReadonlyMap<string, WorkbookSpec> },
): ArtifactLockValidationResult | null {
  if (prevPayload === nextPayload) {
    return null;
  }
  const prevWb = parseWorkbookWithCache(isContentSlot ? prevPayload : null, isContentSlot ? null : prevPayload, wbCtx.preParsedWorkbooks);
  const nextWb = parseWorkbookWithCache(isContentSlot ? nextPayload : null, isContentSlot ? null : nextPayload, wbCtx.preParsedWorkbooks);
  const res = validateWorkbookLockTransition(prevWb, nextWb, wbCtx.actorCtx);
  return res.Allowed ? null : res;
}

function validateWorkbookIndependentSlotPairs(
  ctx: MutationPayloadContext,
  actorCtx: ActorLockContext,
  preParsedWorkbooks?: ReadonlyMap<string, WorkbookSpec>,
): ArtifactLockValidationResult | null {
  const wbCtx = { actorCtx, preParsedWorkbooks };
  const prevContentIsWb = ctx.currentContentKind === 'workbook' || isXlsxBinaryTextPayload(ctx.currentContent);
  const nextContentIsWb = ctx.nextContentKind === 'workbook' || isXlsxBinaryTextPayload(ctx.nextContent);
  if (prevContentIsWb && nextContentIsWb) {
    const contentErr = validateWorkbookSlotTransition(ctx.currentContent, ctx.nextContent, true, wbCtx);
    if (contentErr) {
      return contentErr;
    }
  }
  if (ctx.currentConfigKind === 'workbook' && ctx.nextConfigKind === 'workbook') {
    return validateWorkbookSlotTransition(ctx.currentConfig, ctx.nextConfig, false, wbCtx);
  }
  return null;
}

function validateWorkbookLockMutation(
  ctx: MutationPayloadContext,
  actorCtx: ActorLockContext,
  preParsedWorkbooks?: ReadonlyMap<string, WorkbookSpec>,
): ArtifactLockValidationResult | null {
  try {
    return validateWorkbookEffectiveOrNewSlots(ctx, actorCtx, preParsedWorkbooks) ?? validateWorkbookIndependentSlotPairs(ctx, actorCtx, preParsedWorkbooks);
  } catch (err) {
    return buildSpreadsheetOrMalformedResult(err, 'Write rejected: malformed update to structured workbook with protected ranges.');
  }
}

function formatDocumentLockKey(lock: { Kind: string; Scope: string; LockedByUserID?: string; Label: string }): string {
  const userPart = lock.LockedByUserID ? NormalizeUUID(lock.LockedByUserID) : '';
  return `${lock.Kind}|${lock.Scope}|${userPart}|${lock.Label}`;
}

function validateDocumentLockMutation(currentContent: string, nextContent: string, actorCtx: ActorLockContext): ArtifactLockValidationResult {
  const docCheck = DocumentLiveBlockEngine.Instance.ValidateDocumentEditAgainstLocks(
    currentContent,
    nextContent,
    actorCtx.actorUserId,
    actorCtx.effectiveOwnerId,
    true,
  );
  if (!docCheck.Allowed) {
    return { Allowed: false, Reason: docCheck.ViolationReason };
  }
  if (actorCtx.isOwner) {
    return { Allowed: true };
  }
  const prevLocks = DocumentLiveBlockEngine.Instance.ParseDocumentLocks(currentContent);
  const nextLocks = DocumentLiveBlockEngine.Instance.ParseDocumentLocks(nextContent);
  if (nextLocks.length <= prevLocks.length) {
    return { Allowed: true };
  }
  const prevKeys = prevLocks.map(formatDocumentLockKey);
  for (const nl of nextLocks) {
    const existingIdx = prevKeys.indexOf(formatDocumentLockKey(nl));
    if (existingIdx >= 0) {
      prevKeys.splice(existingIdx, 1);
      continue;
    }
    const lockedByNorm = nl.LockedByUserID ? NormalizeUUID(nl.LockedByUserID) : '';
    if (nl.Scope === 'owner-only' || !actorCtx.normActor || lockedByNorm !== actorCtx.normActor) {
      return {
        Allowed: false,
        Reason: `Cannot add document lock '${nl.Label}' without owner permission.`,
      };
    }
  }
  return { Allowed: true };
}

/**
 * Validates an artifact content mutation (`currentContent -> nextContent`) and optional
 * `Configuration` transition against Markdown heading/block locks, Slide Deck locks (`Locked`,
 * `LockedByUserID`, `AllowEditors`), and Spreadsheet protected ranges (`ProtectedRanges`).
 */
export function ValidateArtifactContentMutationAgainstLocks(
  currentContent: string,
  nextContent: string,
  actorUserId?: string | null,
  isOwner: boolean = false,
  options?: ArtifactLockValidationOptions,
): ArtifactLockValidationResult {
  const currentConfig = options?.currentConfiguration ?? null;
  const nextConfig = options?.nextConfiguration ?? null;
  if (currentContent === nextContent && currentConfig === nextConfig) {
    return { Allowed: true };
  }

  const actorCtx = createActorLockContext(actorUserId, isOwner);
  const emptyErr = validateEmptyInitialPayloads(currentContent, nextContent, actorCtx, options);
  if (emptyErr) {
    return emptyErr;
  }

  const payloadCtx = buildMutationPayloadContext(currentContent, nextContent, currentConfig, nextConfig);
  if (payloadCtx.isSlidesInvolved) {
    const slidesErr = validateSlidesLockMutation(payloadCtx, actorCtx);
    if (slidesErr) {
      return slidesErr;
    }
  }

  if (payloadCtx.isWorkbookInvolved) {
    const wbErr = validateWorkbookLockMutation(payloadCtx, actorCtx, options?.preParsedWorkbooks);
    if (wbErr) {
      return wbErr;
    }
  }

  return validateDocumentLockMutation(currentContent, nextContent, actorCtx);
}
