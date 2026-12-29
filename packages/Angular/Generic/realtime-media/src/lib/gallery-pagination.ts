import type { MediaParticipant } from '@memberjunction/ai-realtime-client/media';
import type { MediaStageSurface } from './components/media-stage.component';

/** Supported gallery grid page sizes (3×3, 4×4, 5×5). */
export const MEDIA_STAGE_GALLERY_PAGE_SIZES = [9, 16, 25] as const;

/** Allowed gallery page size values for `<mj-media-stage>`. */
export type MediaStageGalleryPageSize = (typeof MEDIA_STAGE_GALLERY_PAGE_SIZES)[number];

/** Default gallery page size (3×3 grid). */
export const DEFAULT_MEDIA_STAGE_GALLERY_PAGE_SIZE: MediaStageGalleryPageSize = 9; // Default 3x3 grid balancing tile density and legibility

/** Input options for {@link SortAndPaginateMediaStageSurfaces}. */
export interface MediaStageGallerySortInput {
  /** Candidate stage surfaces. */
  Surfaces: readonly MediaStageSurface[];
  /** Currently active speaker identities, most recent first. */
  ActiveSpeakerIdentities?: readonly string[];
  /** Epoch-ms timestamps of last speech per identity for speaker recency tie-breaking. */
  LastSpokeAtByIdentity?: ReadonlyMap<string, number>;
  /** Identity pinned by the meeting host (synced via `mj.roomState`). */
  HostSpotlightIdentity?: string | null;
  /** Identity pinned locally by the viewer. */
  LocalPinnedIdentity?: string | null;
  /** Exclude self-view surfaces when true. */
  HideSelfView?: boolean;
  /** Exclude surfaces whose participant has no active video when true. */
  HideNonVideo?: boolean;
  /** Number of tiles per gallery page (`9`, `16`, or `25`). */
  PageSize?: MediaStageGalleryPageSize;
  /** Zero-based gallery page index (clamped to `[0, TotalPages - 1]`). */
  PageIndex?: number;
}

/** Resolved paginated gallery state for `<mj-media-stage>`. */
export interface MediaStageGallerySortResult {
  /** All surfaces passing active filters, ordered by spotlight and speaker priority. */
  FilteredSurfaces: MediaStageSurface[];
  /** Surfaces rendered on the active page. */
  PageSurfaces: MediaStageSurface[];
  /** Surface keys rendered on the active page. */
  VisibleKeys: Set<string>;
  /** Resolved spotlight key (`HostSpotlightIdentity` takes precedence over `LocalPinnedIdentity`). */
  SpotlightKey: string | null;
  /** Clamped zero-based page index. */
  PageIndex: number;
  /** Resolved page size (`9 | 16 | 25`). */
  PageSize: MediaStageGalleryPageSize;
  /** Total page count (minimum `1`). */
  TotalPages: number;
  /** Total filtered surface count. */
  TotalCount: number;
  /** True when `PageIndex > 0`. */
  HasPrev: boolean;
  /** True when `PageIndex < TotalPages - 1`. */
  HasNext: boolean;
}

/**
 * Filters, active-speaker-bubbles onto Page 1, prioritizes Host Spotlight over local pin,
 * and paginates surfaces into pages of 9, 16, or 25 tiles.
 */
export function SortAndPaginateMediaStageSurfaces(input: MediaStageGallerySortInput): MediaStageGallerySortResult {
  const pageSize = normalizePageSize(input.PageSize);
  const hideSelfView = input.HideSelfView ?? false;
  const hideNonVideo = input.HideNonVideo ?? false;

  const filtered = input.Surfaces.filter((surface) => {
    if (hideSelfView && isSelfSurface(surface)) {
      return false;
    }
    if (hideNonVideo && !surfaceHasVideo(surface)) {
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

  const lastSpoke = input.LastSpokeAtByIdentity ?? new Map<string, number>();
  const filteredKeys = new Set(filtered.map((s) => identityOf(s)));
  const hostSpotlight = normalizeId(input.HostSpotlightIdentity);
  const localPin = normalizeId(input.LocalPinnedIdentity);
  const spotlightKey =
    (hostSpotlight && filteredKeys.has(hostSpotlight) ? hostSpotlight : null) ??
    (localPin && filteredKeys.has(localPin) ? localPin : null);

  const originalOrder = new Map<string, number>();
  filtered.forEach((surface, idx) => originalOrder.set(surface.Key, idx));

  const sorted = [...filtered].sort((a, b) => {
    const aId = identityOf(a);
    const bId = identityOf(b);

    const aSpot = aId === spotlightKey ? 1 : 0;
    const bSpot = bId === spotlightKey ? 1 : 0;
    if (aSpot !== bSpot) {
      return bSpot - aSpot;
    }

    const aActiveIdx = activeSpeakerOrder.get(aId);
    const bActiveIdx = activeSpeakerOrder.get(bId);
    const aActive = aActiveIdx !== undefined || isSurfaceSpeaking(a);
    const bActive = bActiveIdx !== undefined || isSurfaceSpeaking(b);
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

    const aLastSpoke = lastSpoke.get(aId) ?? 0;
    const bLastSpoke = lastSpoke.get(bId) ?? 0;
    if (aLastSpoke !== bLastSpoke) {
      return bLastSpoke - aLastSpoke;
    }

    const aScreen = surfaceHasScreen(a) ? 1 : 0;
    const bScreen = surfaceHasScreen(b) ? 1 : 0;
    if (aScreen !== bScreen) {
      return bScreen - aScreen;
    }

    const aVideo = surfaceHasVideo(a) ? 1 : 0;
    const bVideo = surfaceHasVideo(b) ? 1 : 0;
    if (aVideo !== bVideo) {
      return bVideo - aVideo;
    }

    const aSelf = isSelfSurface(a) ? 1 : 0;
    const bSelf = isSelfSurface(b) ? 1 : 0;
    if (aSelf !== bSelf) {
      return bSelf - aSelf;
    }

    return (originalOrder.get(a.Key) ?? 0) - (originalOrder.get(b.Key) ?? 0);
  });

  const totalCount = sorted.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rawPage = typeof input.PageIndex === 'number' && Number.isFinite(input.PageIndex) ? Math.floor(input.PageIndex) : 0;
  const pageIndex = Math.max(0, Math.min(rawPage, totalPages - 1));
  const start = pageIndex * pageSize;
  const pageSurfaces = sorted.slice(start, start + pageSize);

  return {
    FilteredSurfaces: sorted,
    PageSurfaces: pageSurfaces,
    VisibleKeys: new Set(pageSurfaces.map((s) => s.Key)),
    SpotlightKey: spotlightKey,
    PageIndex: pageIndex,
    PageSize: pageSize,
    TotalPages: totalPages,
    TotalCount: totalCount,
    HasPrev: pageIndex > 0,
    HasNext: pageIndex < totalPages - 1,
  };
}

function normalizePageSize(size: number | undefined): MediaStageGalleryPageSize {
  if (size === 9 || size === 16 || size === 25) {
    return size;
  }
  return DEFAULT_MEDIA_STAGE_GALLERY_PAGE_SIZE;
}

function normalizeId(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function identityOf(surface: MediaStageSurface): string {
  return surface.Participant?.Identity ?? surface.Key;
}

function isSelfSurface(surface: MediaStageSurface): boolean {
  return Boolean(surface.IsSelf) || surface.Participant?.Role === 'self';
}

function isSurfaceSpeaking(surface: MediaStageSurface): boolean {
  return Boolean(surface.IsSpeaking) || Boolean(surface.Participant?.IsSpeaking);
}

function surfaceHasScreen(surface: MediaStageSurface): boolean {
  return surface.Participant?.Video.screen !== undefined;
}

function surfaceHasVideo(surface: MediaStageSurface): boolean {
  if (typeof surface.HasVideo === 'boolean') {
    return surface.HasVideo;
  }
  const p: MediaParticipant | undefined = surface.Participant;
  if (!p) {
    return true;
  }
  return p.Video.camera !== undefined || p.Video.screen !== undefined || p.Video.avatar !== undefined;
}
