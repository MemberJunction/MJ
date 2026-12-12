/**
 * @fileoverview Pure tile sorting, view filtering, active-speaker page-1 bubbling, and pagination
 * for large LiveKit meeting galleries (9 / 16 / 25 tiles per page) with Host Spotlight priority.
 *
 * @module @memberjunction/livekit-room-core
 */

/** Supported gallery grid page sizes (3×3, 4×4, 5×5). */
export const GALLERY_PAGE_SIZES = [9, 16, 25] as const;

/** Allowed gallery page size union derived from {@link GALLERY_PAGE_SIZES}. */
export type GalleryPageSize = (typeof GALLERY_PAGE_SIZES)[number];

/** Default gallery page size (3×3 grid). */
export const DEFAULT_GALLERY_PAGE_SIZE: GalleryPageSize = 9; // Default 3x3 grid balancing tile legibility and density

/** Minimal video source descriptor inside {@link GallerySortableParticipant.Video}. */
export interface GalleryParticipantVideoEntry {
  /** Video source kind (e.g. `'stream'` or `'element'`). */
  Kind?: string;
}

/** Structural participant shape consumed by {@link SortAndPaginateGalleryTiles}. */
export interface GallerySortableParticipant {
  /** Stable participant identity. */
  Identity: string;
  /** True for the local participant (LiveKit view shape). */
  IsLocal?: boolean;
  /** Role string (`'self'` for vendor-neutral MediaParticipant, or `'host' | 'agent' | 'participant'`). */
  Role?: string;
  /** True when currently speaking. */
  IsSpeaking?: boolean;
  /** True when camera video is published (LiveKit view shape). */
  HasVideo?: boolean;
  /** True when screen sharing (LiveKit view shape). */
  IsScreenSharing?: boolean;
  /** Video sources map (MediaParticipant shape). */
  Video?: {
    camera?: GalleryParticipantVideoEntry;
    screen?: GalleryParticipantVideoEntry;
    avatar?: GalleryParticipantVideoEntry;
  };
}

/** Input parameters for {@link SortAndPaginateGalleryTiles}. */
export interface GallerySortInput<T extends GallerySortableParticipant> {
  /** Candidate participants in the room. */
  Participants: readonly T[];
  /** Currently active speaker identities, most recent first. */
  ActiveSpeakerIdentities?: readonly string[];
  /** Epoch-ms timestamps of last speech per identity for speaker recency tie-breaking. */
  LastSpokeAtByIdentity?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  /** Identity pinned globally by the meeting host via `mj.roomState` (takes precedence over local pin). */
  HostSpotlightIdentity?: string | null;
  /** Identity pinned locally by the viewing user. */
  LocalPinnedIdentity?: string | null;
  /** Exclude the local self-view tile when true. */
  HideSelfView?: boolean;
  /** Exclude participants without active camera, screen, or avatar video when true. */
  HideNonVideo?: boolean;
  /** Number of tiles per gallery page (`9`, `16`, or `25`). Defaults to `9`. */
  PageSize?: GalleryPageSize;
  /** Zero-based page index (clamped to `[0, TotalPages - 1]`). Defaults to `0`. */
  PageIndex?: number;
}

/** Output of {@link SortAndPaginateGalleryTiles}. */
export interface GallerySortResult<T extends GallerySortableParticipant> {
  /** All filtered participants sorted in display priority order. */
  Filtered: T[];
  /** Slice of {@link Filtered} visible on the resolved {@link PageIndex}. */
  PageItems: T[];
  /** Resolved spotlight identity (Host Spotlight wins over Local Pin, when present in filtered list). */
  SpotlightIdentity: string | null;
  /** Clamped zero-based current page index. */
  PageIndex: number;
  /** Resolved page size (`9 | 16 | 25`). */
  PageSize: GalleryPageSize;
  /** Total page count (minimum `1`). */
  TotalPages: number;
  /** Total count of filtered participants across all pages. */
  TotalCount: number;
  /** True when a previous page exists (`PageIndex > 0`). */
  HasPrev: boolean;
  /** True when a next page exists (`PageIndex < TotalPages - 1`). */
  HasNext: boolean;
}

/**
 * Filters, speaker-bubbles, and paginates gallery tiles:
 * 1. Applies `HideSelfView` and `HideNonVideo` filters.
 * 2. Resolves spotlight precedence (`HostSpotlightIdentity` > `LocalPinnedIdentity`).
 * 3. Bubbles spotlighted participant first, then active speakers (ordered by `ActiveSpeakerIdentities`
 *    and recent speech timestamps) onto Page 1, followed by screen-sharing, video-on, and remaining audio tiles.
 * 4. Slices the sorted list according to `PageSize` (`9 | 16 | 25`) and clamped `PageIndex`.
 */
export function SortAndPaginateGalleryTiles<T extends GallerySortableParticipant>(
  input: GallerySortInput<T>
): GallerySortResult<T> {
  const pageSize = normalizePageSize(input.PageSize);
  const hideSelfView = input.HideSelfView ?? false;
  const hideNonVideo = input.HideNonVideo ?? false;

  const filtered = input.Participants.filter((p) => {
    if (hideSelfView && isSelfParticipant(p)) {
      return false;
    }
    if (hideNonVideo && !participantHasVideo(p)) {
      return false;
    }
    return true;
  });

  const activeSpeakerOrder = new Map<string, number>();
  (input.ActiveSpeakerIdentities ?? []).forEach((id, idx) => {
    if (!activeSpeakerOrder.has(id)) {
      activeSpeakerOrder.set(id, idx);
    }
  });

  const lastSpokeLookup = toTimestampMap(input.LastSpokeAtByIdentity);

  const hostSpotlight = normalizeId(input.HostSpotlightIdentity);
  const localPin = normalizeId(input.LocalPinnedIdentity);
  const filteredIds = new Set(filtered.map((p) => p.Identity));
  const resolvedSpotlight =
    (hostSpotlight && filteredIds.has(hostSpotlight) ? hostSpotlight : null) ??
    (localPin && filteredIds.has(localPin) ? localPin : null);

  const originalIndex = new Map<string, number>();
  filtered.forEach((p, idx) => originalIndex.set(p.Identity, idx));

  const sorted = [...filtered].sort((a, b) => {
    const aSpot = a.Identity === resolvedSpotlight ? 1 : 0;
    const bSpot = b.Identity === resolvedSpotlight ? 1 : 0;
    if (aSpot !== bSpot) {
      return bSpot - aSpot;
    }

    const aActiveIdx = activeSpeakerOrder.get(a.Identity);
    const bActiveIdx = activeSpeakerOrder.get(b.Identity);
    const aActive = aActiveIdx !== undefined || Boolean(a.IsSpeaking);
    const bActive = bActiveIdx !== undefined || Boolean(b.IsSpeaking);
    if (aActive !== bActive) {
      return aActive ? -1 : 1;
    }
    if (aActive && bActive) {
      const aOrder = aActiveIdx ?? Number.MAX_SAFE_INTEGER;
      const bOrder = bActiveIdx ?? Number.MAX_SAFE_INTEGER;
      if (aOrder !== bOrder) {
        return aOrder - bOrder;
      }
    }

    const aLastSpoke = lastSpokeLookup.get(a.Identity) ?? 0;
    const bLastSpoke = lastSpokeLookup.get(b.Identity) ?? 0;
    if (aLastSpoke !== bLastSpoke) {
      return bLastSpoke - aLastSpoke;
    }

    const aScreen = participantHasScreenShare(a) ? 1 : 0;
    const bScreen = participantHasScreenShare(b) ? 1 : 0;
    if (aScreen !== bScreen) {
      return bScreen - aScreen;
    }

    const aVideo = participantHasVideo(a) ? 1 : 0;
    const bVideo = participantHasVideo(b) ? 1 : 0;
    if (aVideo !== bVideo) {
      return bVideo - aVideo;
    }

    const aSelf = isSelfParticipant(a) ? 1 : 0;
    const bSelf = isSelfParticipant(b) ? 1 : 0;
    if (aSelf !== bSelf) {
      return bSelf - aSelf;
    }

    return (originalIndex.get(a.Identity) ?? 0) - (originalIndex.get(b.Identity) ?? 0);
  });

  const totalCount = sorted.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rawIndex = typeof input.PageIndex === 'number' && Number.isFinite(input.PageIndex) ? Math.floor(input.PageIndex) : 0;
  const pageIndex = Math.max(0, Math.min(rawIndex, totalPages - 1));
  const start = pageIndex * pageSize;
  const pageItems = sorted.slice(start, start + pageSize);

  return {
    Filtered: sorted,
    PageItems: pageItems,
    SpotlightIdentity: resolvedSpotlight,
    PageIndex: pageIndex,
    PageSize: pageSize,
    TotalPages: totalPages,
    TotalCount: totalCount,
    HasPrev: pageIndex > 0,
    HasNext: pageIndex < totalPages - 1,
  };
}

function normalizePageSize(size: number | undefined): GalleryPageSize {
  if (size === 9 || size === 16 || size === 25) {
    return size;
  }
  return DEFAULT_GALLERY_PAGE_SIZE;
}

function normalizeId(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function isSelfParticipant(p: GallerySortableParticipant): boolean {
  return Boolean(p.IsLocal) || p.Role === 'self';
}

function participantHasScreenShare(p: GallerySortableParticipant): boolean {
  return Boolean(p.IsScreenSharing) || p.Video?.screen !== undefined;
}

function participantHasVideo(p: GallerySortableParticipant): boolean {
  if (p.HasVideo || participantHasScreenShare(p)) {
    return true;
  }
  return p.Video?.camera !== undefined || p.Video?.avatar !== undefined;
}

function toTimestampMap(
  input: ReadonlyMap<string, number> | Readonly<Record<string, number>> | undefined
): ReadonlyMap<string, number> {
  if (!input) {
    return new Map();
  }
  if (input instanceof Map) {
    return input;
  }
  return new Map(Object.entries(input as Readonly<Record<string, number>>));
}
