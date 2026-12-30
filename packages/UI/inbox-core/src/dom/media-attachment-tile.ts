/**
 * L1 Vanilla DOM Inline Media Attachment Tiles (Video & Audio Players + Safe Object-URL helpers).
 * Pure framework-agnostic DOM mounted identically by React (`@memberjunction/inbox-react`) and
 * Angular (`@memberjunction/ng-inbox`, `@memberjunction/ng-inbox-workspace`).
 */

import {
  DEFAULT_MAX_CLIENT_IMAGE_THUMBNAIL_BYTES,
  DEFAULT_MAX_INLINE_AUDIO_BYTES,
  DEFAULT_MAX_INLINE_VIDEO_BYTES,
  DEFAULT_MEDIA_PLAYBACK_RATES,
  DecodeBase64ToBytes,
  FormatMediaDuration,
  IsSafeAudioMime,
  IsSafeVideoMime,
  NextMediaPlaybackRate,
  SniffSafeRasterImageMime,
  ValidateSafeHttpsUrl,
  type InboxAttachmentFileBadge,
} from '../engines/attachment-preview.engine.js';
import { BuildSafeInlineImageDataUrl } from '../engines/email-html.engine.js';
import type { InboxMediaPlaybackCoordinator } from '../engines/media-attachment-cache.engine.js';
import type { InboxAttachmentModel } from '../types/inbox-models.js';
import { CreateBtn, CreateEl, CreateInboxIconButton, InboxDomListenerBag } from './dom-helpers.js';

/** Result of creating a safe browser-renderable media/thumbnail URL. */
export interface SafeMediaUrlCreationResult {
  Url: string;
  ContentType: string;
  ByteLength: number;
  IsObjectUrl: boolean;
}

/** Shared context for building an inline video or audio player tile. */
export interface InlineMediaTileRenderContext {
  Document: Document;
  Listeners: InboxDomListenerBag;
  Attachment: InboxAttachmentModel;
  Badge: InboxAttachmentFileBadge;
  SourceLabel: string | null;
  MetaText: string;
  TestId: string;
  MediaKey: string;
  MediaUrl: string | null;
  ExternalUrl?: string | null;
  /** Whether a server fetcher is available to retry failed playback (false for embedded-only decode errors). */
  CanRetry?: boolean;
  IsLoading: boolean;
  ErrorMessage: string | null;
  TooLargeForInline: boolean;
  IsActivePreview: boolean;
  AutoPlayPending: boolean;
  PlaybackCoordinator: InboxMediaPlaybackCoordinator;
  RegisterDisposer: (disposer: () => void) => void;
  OnRequestMediaLoad: (autoPlayAfterLoad: boolean) => void;
  OnExpandPreview: () => void;
  OnClearAutoPlayPending: () => void;
  OnPlaybackStarted?: () => void;
  OnPlaybackDecodeError?: (message: string) => void;
}

/** Estimate decoded byte length of a Base64 string without allocating a decoded buffer. */
export function EstimateBase64ByteLength(base64: string | null | undefined): number {
  if (!base64) return 0;
  const cleaned = base64.replace(/\s+/g, '');
  if (cleaned.length === 0) return 0;
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

/**
 * Create a browser `blob:` object URL for validated media/raster bytes, returning `null`
 * when `URL.createObjectURL` is unavailable (e.g. bare Node / minimal jsdom).
 */
export function CreateSafeBlobUrl(bytes: Uint8Array, contentType: string): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: contentType });
  return URL.createObjectURL(blob);
}

/**
 * Decode and magic-byte-verify a raster thumbnail image (`PNG`, `JPEG`, `GIF`, `WebP`, `BMP`, `AVIF`),
 * enforcing `maxBytes` BEFORE decoding and allocating Blobs, and rejecting spoofed SVG/HTML payloads.
 */
export function BuildVerifiedRasterThumbnailUrl(
  base64: string | null | undefined,
  declaredContentType?: string | null,
  maxBytes: number = DEFAULT_MAX_CLIENT_IMAGE_THUMBNAIL_BYTES,
): SafeMediaUrlCreationResult | null {
  if (!base64 || !base64.trim()) return null;
  if (EstimateBase64ByteLength(base64) > maxBytes) {
    return null;
  }
  const bytes = DecodeBase64ToBytes(base64);
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return null;
  const sniffedMime = SniffSafeRasterImageMime(bytes);
  if (!sniffedMime) {
    return null;
  }
  const blobUrl = CreateSafeBlobUrl(bytes, sniffedMime);
  if (blobUrl) {
    return {
      Url: blobUrl,
      ContentType: sniffedMime,
      ByteLength: bytes.byteLength,
      IsObjectUrl: true,
    };
  }
  const dataUrl = BuildSafeInlineImageDataUrl(base64, sniffedMime || declaredContentType || 'image/png');
  if (!dataUrl) return null;
  return {
    Url: dataUrl,
    ContentType: sniffedMime,
    ByteLength: bytes.byteLength,
    IsObjectUrl: false,
  };
}

/**
 * Decode and MIME-allowlist a video or audio payload into a tracked `blob:` URL (or validated `data:`
 * fallback in non-blob environments), enforcing byte ceilings BEFORE decoding to protect client RAM.
 */
export function BuildVerifiedMediaPlaybackUrl(
  base64: string | null | undefined,
  kind: 'video' | 'audio',
  normalizedContentType: string,
  maxBytes: number = kind === 'video' ? DEFAULT_MAX_INLINE_VIDEO_BYTES : DEFAULT_MAX_INLINE_AUDIO_BYTES,
): SafeMediaUrlCreationResult | null {
  if (!base64 || !base64.trim()) return null;
  const validMime = kind === 'video'
    ? IsSafeVideoMime(normalizedContentType)
    : IsSafeAudioMime(normalizedContentType);
  if (!validMime) return null;
  if (EstimateBase64ByteLength(base64) > maxBytes) return null;

  const bytes = DecodeBase64ToBytes(base64);
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return null;

  const blobUrl = CreateSafeBlobUrl(bytes, normalizedContentType);
  if (blobUrl) {
    return {
      Url: blobUrl,
      ContentType: normalizedContentType,
      ByteLength: bytes.byteLength,
      IsObjectUrl: true,
    };
  }
  const cleaned = base64.replace(/\s+/g, '');
  return {
    Url: `data:${normalizedContentType};base64,${cleaned}`,
    ContentType: normalizedContentType,
    ByteLength: bytes.byteLength,
    IsObjectUrl: false,
  };
}

/** Build a compact inline `<video>` player attachment tile with custom controls & Preview Pane expand. */
export function BuildInlineVideoAttachmentTile(ctx: InlineMediaTileRenderContext): HTMLElement {
  const { Document: doc, Attachment: att } = ctx;
  const card = CreateEl(doc, 'div', 'mj-inbox-att-media-card mj-inbox-att-video-card');
  card.dataset['testid'] = ctx.TestId;
  card.dataset['mediaKind'] = 'video';
  card.dataset['attachmentKind'] = (att.AttachmentKind ?? 'File').toLowerCase();
  card.dataset['active'] = String(ctx.IsActivePreview);
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', `Video attachment ${att.FileName}`);

  const stage = ctx.MediaUrl && !ctx.TooLargeForInline && !ctx.ErrorMessage
    ? buildHydratedVideoStage(ctx, ctx.MediaUrl)
    : buildDeferredVideoStage(ctx);
  const footer = buildMediaTileFooter(ctx, 'Expand video in Preview Pane');

  card.append(stage, footer);
  return card;
}

/** Build a compact, modern inline `<audio>` player attachment tile with scrubber, speed & Preview Pane expand. */
export function BuildInlineAudioAttachmentTile(ctx: InlineMediaTileRenderContext): HTMLElement {
  const { Document: doc, Attachment: att } = ctx;
  const card = CreateEl(doc, 'div', 'mj-inbox-att-media-card mj-inbox-att-audio-card');
  card.dataset['testid'] = ctx.TestId;
  card.dataset['mediaKind'] = 'audio';
  card.dataset['attachmentKind'] = (att.AttachmentKind ?? 'File').toLowerCase();
  card.dataset['active'] = String(ctx.IsActivePreview);
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', `Audio attachment ${att.FileName}`);

  let audioEl: HTMLAudioElement | null = null;
  if (ctx.MediaUrl && !ctx.TooLargeForInline && !ctx.ErrorMessage) {
    audioEl = doc.createElement('audio');
    audioEl.className = 'mj-inbox-att-audio-native';
    audioEl.preload = 'metadata';
    audioEl.src = ctx.MediaUrl;
    audioEl.dataset['testid'] = `inbox-audio-el-${att.ID}`;
    card.appendChild(audioEl);
  }

  const playState: MediaPlayIntentState = { PendingEpoch: null };
  const playBtn = buildAudioPlayButton(ctx, audioEl, playState);
  const bodyParts = buildAudioBodySection(ctx, audioEl);
  const actions = buildAudioActionsSection(ctx, audioEl);

  card.append(playBtn, bodyParts.Body, actions);
  if (audioEl) {
    bindAudioElementLifecycle(ctx, audioEl, playBtn, bodyParts.Scrubber, bodyParts.TimeEl, playState);
  }
  return card;
}

function buildSafeExternalMediaLink(ctx: InlineMediaTileRenderContext): HTMLAnchorElement | null {
  const safeUrl = ValidateSafeHttpsUrl(ctx.ExternalUrl ?? ctx.Attachment.ExternalUrl);
  if (!safeUrl) return null;
  const { Document: doc, Attachment: att } = ctx;
  const link = doc.createElement('a');
  link.className = 'mj-inbox-btn-subtle mj-inbox-media-retry-btn';
  link.href = safeUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.dataset['testid'] = `inbox-media-open-external-${att.ID}`;
  link.textContent = ctx.SourceLabel ? `Open in ${ctx.SourceLabel}` : 'Open link';
  return link;
}

function buildDeferredVideoStage(ctx: InlineMediaTileRenderContext): HTMLElement {
  const { Document: doc, Attachment: att } = ctx;
  const stage = CreateEl(doc, 'div', 'mj-inbox-att-video-stage mj-inbox-att-video-stage--poster');

  if (ctx.IsLoading) {
    stage.dataset['loading'] = 'true';
    stage.appendChild(CreateEl(doc, 'span', 'mj-inbox-att-card-skeleton'));
    const status = CreateEl(doc, 'span', 'mj-inbox-media-poster-status');
    status.append(
      CreateEl(doc, 'i', 'fa-solid fa-circle-notch fa-spin'),
      doc.createTextNode('Loading video…'),
    );
    stage.appendChild(status);
  } else if (ctx.TooLargeForInline) {
    const notice = CreateEl(doc, 'div', 'mj-inbox-media-poster-notice');
    notice.append(
      CreateEl(doc, 'i', 'fa-regular fa-file-video'),
      CreateEl(doc, 'span', undefined, 'Large video — open in Preview Pane to play or download'),
    );
    const extLink = buildSafeExternalMediaLink(ctx);
    if (extLink) notice.appendChild(extLink);
    stage.appendChild(notice);
  } else if (ctx.ErrorMessage) {
    const notice = CreateEl(doc, 'div', 'mj-inbox-media-poster-notice');
    notice.append(
      CreateEl(doc, 'i', 'fa-solid fa-triangle-exclamation'),
      CreateEl(doc, 'span', undefined, ctx.ErrorMessage),
    );
    const extLink = buildSafeExternalMediaLink(ctx);
    if (extLink) {
      notice.appendChild(extLink);
    } else {
      if (ctx.CanRetry === false) {
        const previewBtn = CreateBtn(doc, 'mj-inbox-btn-subtle mj-inbox-media-retry-btn', 'Open in Preview', `inbox-video-preview-fallback-${att.ID}`);
        ctx.Listeners.Add(previewBtn, 'click', () => ctx.OnExpandPreview());
        notice.appendChild(previewBtn);
      } else {
        const retryBtn = CreateBtn(doc, 'mj-inbox-btn-subtle mj-inbox-media-retry-btn', 'Retry', `inbox-video-retry-${att.ID}`);
        ctx.Listeners.Add(retryBtn, 'click', () => ctx.OnRequestMediaLoad(true));
        notice.appendChild(retryBtn);
      }
    }
    stage.appendChild(notice);
  } else {
    const playOverlay = CreateBtn(
      doc,
      'mj-inbox-video-poster-play',
      '',
      `inbox-video-load-play-${att.ID}`,
    );
    playOverlay.setAttribute('aria-label', `Play ${att.FileName}`);
    const playIcon = CreateEl(doc, 'i', 'fa-solid fa-play');
    playIcon.setAttribute('aria-hidden', 'true');
    playOverlay.appendChild(playIcon);
    ctx.Listeners.Add(playOverlay, 'click', () => ctx.OnRequestMediaLoad(true));
    stage.appendChild(playOverlay);
    const extLink = buildSafeExternalMediaLink(ctx);
    if (extLink) {
      stage.appendChild(extLink);
    }
  }

  appendVideoStageBadges(ctx, stage);
  return stage;
}

function buildHydratedVideoStage(ctx: InlineMediaTileRenderContext, mediaUrl: string): HTMLElement {
  const { Document: doc, Attachment: att } = ctx;
  const stage = CreateEl(doc, 'div', 'mj-inbox-att-video-stage mj-inbox-att-video-stage--ready');

  const video = doc.createElement('video');
  video.className = 'mj-inbox-att-video-el';
  video.src = mediaUrl;
  video.preload = 'metadata';
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.dataset['testid'] = `inbox-video-el-${att.ID}`;
  stage.appendChild(video);

  const playState: MediaPlayIntentState = { PendingEpoch: null };
  const controls = buildVideoControlsBar(ctx, video, playState);
  stage.appendChild(controls.Bar);
  appendVideoStageBadges(ctx, stage);

  bindVideoElementLifecycle(ctx, video, controls.PlayBtn, controls.Scrubber, controls.TimeEl, playState);
  return stage;
}

function appendVideoStageBadges(ctx: InlineMediaTileRenderContext, stage: HTMLElement): void {
  const { Document: doc, Attachment: att } = ctx;
  const cornerLabel = ctx.SourceLabel || ctx.Badge.Label;
  if (cornerLabel) {
    const corner = CreateEl(doc, 'span', 'mj-inbox-att-card-corner-badge', cornerLabel);
    corner.dataset['fileTone'] = ctx.Badge.Tone;
    corner.setAttribute('aria-hidden', 'true');
    stage.appendChild(corner);
  }
  const expandOverlay = CreateInboxIconButton(
    doc,
    'fa-solid fa-up-right-and-down-left-from-center',
    `Expand ${att.FileName} in Preview Pane`,
    `inbox-media-expand-overlay-${att.ID}`,
  );
  expandOverlay.classList.add('mj-inbox-media-expand-overlay');
  ctx.Listeners.Add(expandOverlay, 'click', (evt) => {
    evt.stopPropagation();
    ctx.PlaybackCoordinator.PauseAll();
    ctx.OnExpandPreview();
  });
  stage.appendChild(expandOverlay);
}

interface MediaPlayIntentState {
  PendingEpoch: number | null;
}

function buildVideoControlsBar(
  ctx: InlineMediaTileRenderContext,
  video: HTMLVideoElement,
  playState: MediaPlayIntentState,
): {
  Bar: HTMLElement;
  PlayBtn: HTMLButtonElement;
  Scrubber: HTMLInputElement;
  TimeEl: HTMLElement;
} {
  const { Document: doc, Attachment: att } = ctx;
  const bar = CreateEl(doc, 'div', 'mj-inbox-media-controls');
  bar.dataset['testid'] = `inbox-video-controls-${att.ID}`;

  const playBtn = CreateBtn(doc, 'mj-inbox-media-ctrl-btn mj-inbox-media-play-btn', '', `inbox-video-play-${att.ID}`);
  playBtn.setAttribute('aria-label', `Play ${att.FileName}`);
  playBtn.setAttribute('aria-pressed', 'false');
  playBtn.appendChild(CreateEl(doc, 'i', 'fa-solid fa-play'));

  const scrubber = doc.createElement('input');
  scrubber.type = 'range';
  scrubber.className = 'mj-inbox-media-scrubber';
  scrubber.min = '0';
  scrubber.max = '100';
  scrubber.step = '0.1';
  scrubber.value = '0';
  scrubber.setAttribute('aria-label', `Seek ${att.FileName}`);
  scrubber.dataset['testid'] = `inbox-video-scrubber-${att.ID}`;

  const timeEl = CreateEl(doc, 'span', 'mj-inbox-media-time', '0:00 / --:--');
  timeEl.dataset['testid'] = `inbox-video-time-${att.ID}`;

  const muteBtn = CreateBtn(doc, 'mj-inbox-media-ctrl-btn', '', `inbox-video-mute-${att.ID}`);
  muteBtn.setAttribute('aria-label', `Mute ${att.FileName}`);
  muteBtn.setAttribute('aria-pressed', 'false');
  muteBtn.appendChild(CreateEl(doc, 'i', 'fa-solid fa-volume-high'));

  const expandBtn = CreateBtn(doc, 'mj-inbox-media-ctrl-btn', '', `inbox-media-expand-${att.ID}`);
  expandBtn.setAttribute('aria-label', `Expand ${att.FileName} in Preview Pane`);
  expandBtn.title = 'Expand in Preview Pane';
  expandBtn.appendChild(CreateEl(doc, 'i', 'fa-solid fa-table-columns'));

  ctx.Listeners.Add(playBtn, 'click', () => toggleMediaElementPlayback(video, ctx, playBtn, playState));
  ctx.Listeners.Add(video, 'click', () => toggleMediaElementPlayback(video, ctx, playBtn, playState));
  ctx.Listeners.Add(scrubber, 'input', () => seekMediaFromScrubber(video, scrubber));
  ctx.Listeners.Add(muteBtn, 'click', () => toggleVideoMute(video, muteBtn, att.FileName));
  ctx.Listeners.Add(expandBtn, 'click', () => {
    ctx.PlaybackCoordinator.PauseAll();
    ctx.OnExpandPreview();
  });

  bar.append(playBtn, scrubber, timeEl, muteBtn, expandBtn);
  return { Bar: bar, PlayBtn: playBtn, Scrubber: scrubber, TimeEl: timeEl };
}

function bindVideoElementLifecycle(
  ctx: InlineMediaTileRenderContext,
  video: HTMLVideoElement,
  playBtn: HTMLButtonElement,
  scrubber: HTMLInputElement,
  timeEl: HTMLElement,
  playState: MediaPlayIntentState,
): void {
  const { Attachment: att } = ctx;

  const unregister = ctx.PlaybackCoordinator.Register(ctx.MediaKey, () => {
    if (!video.paused) {
      try {
        video.pause();
      } catch {
        // Ignore jsdom unimplemented pause errors.
      }
    }
    syncPlayButtonIcon(playBtn, false, att.FileName);
  });
  ctx.RegisterDisposer(unregister);

  ctx.Listeners.Add(video, 'play', () => {
    handleNativeMediaPlayEvent(video, ctx, playBtn, playState);
  });
  ctx.Listeners.Add(video, 'pause', () => {
    if (playState.PendingEpoch === ctx.PlaybackCoordinator.GetEpoch()) {
      playState.PendingEpoch = -1;
    }
    ctx.PlaybackCoordinator.NotifyPause(ctx.MediaKey);
    syncPlayButtonIcon(playBtn, false, att.FileName);
  });
  ctx.Listeners.Add(video, 'ended', () => {
    playState.PendingEpoch = null;
    ctx.PlaybackCoordinator.NotifyPause(ctx.MediaKey);
    syncPlayButtonIcon(playBtn, false, att.FileName);
  });
  ctx.Listeners.Add(video, 'error', () => {
    playState.PendingEpoch = null;
    ctx.PlaybackCoordinator.NotifyPause(ctx.MediaKey);
    syncPlayButtonIcon(playBtn, false, att.FileName);
    ctx.OnPlaybackDecodeError?.('Video format could not be decoded — open in Preview Pane to download');
  });
  ctx.Listeners.Add(video, 'loadedmetadata', () => syncMediaProgressReadout(video, scrubber, timeEl));
  ctx.Listeners.Add(video, 'timeupdate', () => syncMediaProgressReadout(video, scrubber, timeEl));

  if (ctx.AutoPlayPending) {
    ctx.OnClearAutoPlayPending();
    safePlayMediaElement(video, ctx, playBtn, playState);
  }
}

function buildAudioPlayButton(
  ctx: InlineMediaTileRenderContext,
  audioEl: HTMLAudioElement | null,
  playState: MediaPlayIntentState,
): HTMLButtonElement {
  const { Document: doc, Attachment: att } = ctx;
  const playBtn = CreateBtn(doc, 'mj-inbox-audio-play-btn', '', `inbox-audio-play-${att.ID}`);
  playBtn.setAttribute('aria-label', `Play ${att.FileName}`);
  playBtn.setAttribute('aria-pressed', 'false');
  // Keep clickable while queued/loading so explicit clicks promote priority and arm autoplay.
  playBtn.disabled = ctx.TooLargeForInline || Boolean(ctx.ErrorMessage);

  if (ctx.IsLoading) {
    playBtn.appendChild(CreateEl(doc, 'i', 'fa-solid fa-circle-notch fa-spin'));
  } else {
    playBtn.appendChild(CreateEl(doc, 'i', 'fa-solid fa-play'));
  }

  ctx.Listeners.Add(playBtn, 'click', () => {
    if (ctx.TooLargeForInline || ctx.ErrorMessage) return;
    if (!audioEl) {
      ctx.OnRequestMediaLoad(true);
      return;
    }
    toggleMediaElementPlayback(audioEl, ctx, playBtn, playState);
  });
  return playBtn;
}

function buildAudioBodySection(
  ctx: InlineMediaTileRenderContext,
  audioEl: HTMLAudioElement | null,
): { Body: HTMLElement; Scrubber: HTMLInputElement | null; TimeEl: HTMLElement | null } {
  let scrubberRef: HTMLInputElement | null = null;
  let timeElRef: HTMLElement | null = null;
  const { Document: doc, Attachment: att } = ctx;
  const body = CreateEl(doc, 'div', 'mj-inbox-audio-body');

  const topRow = CreateEl(doc, 'div', 'mj-inbox-audio-header');
  const badgeEl = CreateEl(doc, 'span', 'mj-inbox-attachment-badge', ctx.Badge.Label);
  badgeEl.dataset['fileTone'] = ctx.Badge.Tone;
  badgeEl.dataset['testid'] = `inbox-attachment-badge-${att.ID}`;
  badgeEl.setAttribute('aria-hidden', 'true');

  const nameSpan = CreateEl(doc, 'span', 'mj-inbox-attachment-name', att.FileName);
  nameSpan.title = att.FileName;
  topRow.append(badgeEl, nameSpan);
  if (ctx.MetaText) {
    topRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-attachment-meta', ctx.MetaText));
  }

  const trackRow = CreateEl(doc, 'div', 'mj-inbox-audio-track-row');
  if (ctx.TooLargeForInline) {
    trackRow.appendChild(
      CreateEl(doc, 'span', 'mj-inbox-audio-status', 'Large audio file — open in Preview Pane to play'),
    );
    const extLink = buildSafeExternalMediaLink(ctx);
    if (extLink) trackRow.appendChild(extLink);
  } else if (ctx.ErrorMessage) {
    trackRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-audio-status', ctx.ErrorMessage));
    const extLink = buildSafeExternalMediaLink(ctx);
    if (extLink) {
      trackRow.appendChild(extLink);
    } else {
      if (ctx.CanRetry === false) {
        const previewBtn = CreateBtn(doc, 'mj-inbox-btn-subtle mj-inbox-media-retry-btn', 'Open in Preview', `inbox-audio-preview-fallback-${att.ID}`);
        ctx.Listeners.Add(previewBtn, 'click', () => ctx.OnExpandPreview());
        trackRow.appendChild(previewBtn);
      } else {
        const retryBtn = CreateBtn(doc, 'mj-inbox-btn-subtle mj-inbox-media-retry-btn', 'Retry', `inbox-audio-retry-${att.ID}`);
        ctx.Listeners.Add(retryBtn, 'click', () => ctx.OnRequestMediaLoad(true));
        trackRow.appendChild(retryBtn);
      }
    }
  } else {
    const scrubber = doc.createElement('input');
    scrubber.type = 'range';
    scrubber.className = 'mj-inbox-media-scrubber';
    scrubber.min = '0';
    scrubber.max = '100';
    scrubber.step = '0.1';
    scrubber.value = '0';
    scrubber.disabled = !audioEl;
    scrubber.setAttribute('aria-label', `Seek ${att.FileName}`);
    scrubber.dataset['testid'] = `inbox-audio-scrubber-${att.ID}`;

    const timeEl = CreateEl(
      doc,
      'span',
      'mj-inbox-media-time',
      ctx.IsLoading ? 'Loading…' : '0:00 / --:--',
    );
    timeEl.dataset['testid'] = `inbox-audio-time-${att.ID}`;
    scrubberRef = scrubber;
    timeElRef = timeEl;

    if (audioEl) {
      ctx.Listeners.Add(scrubber, 'input', () => seekMediaFromScrubber(audioEl, scrubber));
      trackRow.append(scrubber, timeEl);
    } else {
      const extLink = buildSafeExternalMediaLink(ctx);
      if (extLink) {
        trackRow.append(extLink);
      } else {
        trackRow.append(scrubber, timeEl);
      }
    }
  }

  body.append(topRow, trackRow);
  return { Body: body, Scrubber: scrubberRef, TimeEl: timeElRef };
}

function buildAudioActionsSection(
  ctx: InlineMediaTileRenderContext,
  audioEl: HTMLAudioElement | null,
): HTMLElement {
  const { Document: doc, Attachment: att } = ctx;
  const actions = CreateEl(doc, 'div', 'mj-inbox-audio-actions');

  let currentRate = DEFAULT_MEDIA_PLAYBACK_RATES[0] ?? 1;
  const speedBtn = CreateBtn(doc, 'mj-inbox-audio-speed-btn', `${currentRate}x`, `inbox-audio-speed-${att.ID}`);
  speedBtn.title = 'Playback speed (1x / 1.5x / 2x)';
  speedBtn.setAttribute('aria-label', `Playback speed ${currentRate}x for ${att.FileName}`);
  ctx.Listeners.Add(speedBtn, 'click', () => {
    currentRate = NextMediaPlaybackRate(currentRate);
    speedBtn.textContent = `${currentRate}x`;
    speedBtn.setAttribute('aria-label', `Playback speed ${currentRate}x for ${att.FileName}`);
    if (audioEl) {
      audioEl.playbackRate = currentRate;
    }
  });

  const expandBtn = CreateInboxIconButton(
    doc,
    'fa-solid fa-table-columns',
    `Open ${att.FileName} in Preview Pane`,
    `inbox-media-expand-${att.ID}`,
  );
  expandBtn.classList.add('mj-inbox-media-expand-btn');
  ctx.Listeners.Add(expandBtn, 'click', () => {
    ctx.PlaybackCoordinator.PauseAll();
    ctx.OnExpandPreview();
  });

  actions.append(speedBtn, expandBtn);
  return actions;
}

function bindAudioElementLifecycle(
  ctx: InlineMediaTileRenderContext,
  audioEl: HTMLAudioElement,
  playBtn: HTMLButtonElement,
  scrubber: HTMLInputElement | null,
  timeEl: HTMLElement | null,
  playState: MediaPlayIntentState,
): void {
  const { Attachment: att } = ctx;

  const unregister = ctx.PlaybackCoordinator.Register(ctx.MediaKey, () => {
    if (!audioEl.paused) {
      try {
        audioEl.pause();
      } catch {
        // Ignore jsdom unimplemented pause errors.
      }
    }
    syncPlayButtonIcon(playBtn, false, att.FileName);
  });
  ctx.RegisterDisposer(unregister);

  ctx.Listeners.Add(audioEl, 'play', () => {
    handleNativeMediaPlayEvent(audioEl, ctx, playBtn, playState);
  });
  ctx.Listeners.Add(audioEl, 'pause', () => {
    if (playState.PendingEpoch === ctx.PlaybackCoordinator.GetEpoch()) {
      playState.PendingEpoch = -1;
    }
    ctx.PlaybackCoordinator.NotifyPause(ctx.MediaKey);
    syncPlayButtonIcon(playBtn, false, att.FileName);
  });
  ctx.Listeners.Add(audioEl, 'ended', () => {
    playState.PendingEpoch = null;
    ctx.PlaybackCoordinator.NotifyPause(ctx.MediaKey);
    syncPlayButtonIcon(playBtn, false, att.FileName);
  });
  ctx.Listeners.Add(audioEl, 'error', () => {
    playState.PendingEpoch = null;
    ctx.PlaybackCoordinator.NotifyPause(ctx.MediaKey);
    syncPlayButtonIcon(playBtn, false, att.FileName);
    ctx.OnPlaybackDecodeError?.('Audio format could not be decoded — open in Preview Pane to download');
  });
  ctx.Listeners.Add(audioEl, 'loadedmetadata', () => syncMediaProgressReadout(audioEl, scrubber, timeEl));
  ctx.Listeners.Add(audioEl, 'timeupdate', () => syncMediaProgressReadout(audioEl, scrubber, timeEl));

  if (ctx.AutoPlayPending) {
    ctx.OnClearAutoPlayPending();
    safePlayMediaElement(audioEl, ctx, playBtn, playState);
  }
}

function buildMediaTileFooter(
  ctx: InlineMediaTileRenderContext,
  expandLabel: string,
): HTMLElement {
  const { Document: doc, Attachment: att } = ctx;
  const footer = CreateEl(doc, 'div', 'mj-inbox-att-card-footer');
  const badgeEl = CreateEl(doc, 'span', 'mj-inbox-attachment-badge', ctx.Badge.Label);
  badgeEl.dataset['fileTone'] = ctx.Badge.Tone;
  badgeEl.dataset['testid'] = `inbox-attachment-badge-${att.ID}`;
  badgeEl.setAttribute('aria-hidden', 'true');

  const infoEl = CreateEl(doc, 'span', 'mj-inbox-attachment-info');
  const nameSpan = CreateEl(doc, 'span', 'mj-inbox-attachment-name', att.FileName);
  nameSpan.title = att.FileName;
  infoEl.appendChild(nameSpan);
  if (ctx.MetaText) {
    infoEl.appendChild(CreateEl(doc, 'span', 'mj-inbox-attachment-meta', ctx.MetaText));
  }

  const expandBtn = CreateInboxIconButton(
    doc,
    'fa-solid fa-table-columns',
    expandLabel,
    `inbox-media-footer-expand-${att.ID}`,
  );
  expandBtn.classList.add('mj-inbox-media-expand-btn');
  ctx.Listeners.Add(expandBtn, 'click', () => {
    ctx.PlaybackCoordinator.PauseAll();
    ctx.OnExpandPreview();
  });

  footer.append(badgeEl, infoEl, expandBtn);
  return footer;
}

function handleNativeMediaPlayEvent(
  mediaEl: HTMLMediaElement,
  ctx: InlineMediaTileRenderContext,
  playBtn: HTMLButtonElement | null,
  playState: MediaPlayIntentState,
): void {
  if (playState.PendingEpoch !== null) {
    const expectedEpoch = playState.PendingEpoch;
    playState.PendingEpoch = null;
    if (ctx.PlaybackCoordinator.GetEpoch() !== expectedEpoch) {
      // Stale asynchronous play event after a newer player or PauseAll superseded this request.
      try {
        mediaEl.pause();
      } catch {
        // Ignore jsdom unimplemented pause errors.
      }
      syncPlayButtonIcon(playBtn, false, ctx.Attachment.FileName);
      return;
    }
    // Coordinator was already notified synchronously by safePlayMediaElement; avoid re-bumping epoch.
    syncPlayButtonIcon(playBtn, true, ctx.Attachment.FileName);
    return;
  }
  ctx.OnPlaybackStarted?.();
  ctx.PlaybackCoordinator.NotifyPlay(ctx.MediaKey);
  syncPlayButtonIcon(playBtn, true, ctx.Attachment.FileName);
}

function toggleMediaElementPlayback(
  mediaEl: HTMLMediaElement,
  ctx: InlineMediaTileRenderContext,
  playBtn?: HTMLButtonElement | null,
  playState?: MediaPlayIntentState,
): void {
  if (mediaEl.paused) {
    safePlayMediaElement(mediaEl, ctx, playBtn, playState);
  } else {
    if (playState && playState.PendingEpoch !== null) {
      // Preserve cancelled sentinel so a queued async play event from before manual pause cannot pause a newer player.
      playState.PendingEpoch = -1;
    }
    try {
      mediaEl.pause();
    } catch {
      // Ignore jsdom unimplemented pause errors.
    }
    ctx.PlaybackCoordinator.NotifyPause(ctx.MediaKey);
    syncPlayButtonIcon(playBtn ?? null, false, ctx.Attachment.FileName);
  }
}

function safePlayMediaElement(
  mediaEl: HTMLMediaElement,
  ctx: InlineMediaTileRenderContext,
  playBtn?: HTMLButtonElement | null,
  playState?: MediaPlayIntentState,
): void {
  ctx.OnPlaybackStarted?.();
  ctx.PlaybackCoordinator.NotifyPlay(ctx.MediaKey);
  if (playState) {
    playState.PendingEpoch = ctx.PlaybackCoordinator.GetEpoch();
  }
  try {
    const result = mediaEl.play();
    if (result && typeof result.catch === 'function') {
      void result.catch(() => {
        if (playState) {
          playState.PendingEpoch = null;
        }
        ctx.PlaybackCoordinator.NotifyPause(ctx.MediaKey);
        syncPlayButtonIcon(playBtn ?? null, false, ctx.Attachment.FileName);
      });
    }
  } catch {
    if (playState) {
      playState.PendingEpoch = null;
    }
    // Ignore jsdom unimplemented play errors; coordinator already paused siblings.
  }
}

function seekMediaFromScrubber(mediaEl: HTMLMediaElement, scrubber: HTMLInputElement): void {
  const duration = mediaEl.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  const pct = Number.parseFloat(scrubber.value);
  if (!Number.isFinite(pct)) return;
  mediaEl.currentTime = Math.max(0, Math.min(duration, (pct / 100) * duration));
}

function toggleVideoMute(
  video: HTMLVideoElement,
  muteBtn: HTMLButtonElement,
  fileName: string,
): void {
  video.muted = !video.muted;
  muteBtn.setAttribute('aria-pressed', String(video.muted));
  muteBtn.setAttribute('aria-label', `${video.muted ? 'Unmute' : 'Mute'} ${fileName}`);
  const icon = muteBtn.querySelector('i');
  if (icon) {
    icon.className = video.muted ? 'fa-solid fa-volume-xmark' : 'fa-solid fa-volume-high';
  }
}

function syncPlayButtonIcon(
  playBtn: HTMLButtonElement | null,
  isPlaying: boolean,
  fileName: string,
): void {
  if (!playBtn) return;
  playBtn.setAttribute('aria-pressed', String(isPlaying));
  playBtn.setAttribute('aria-label', `${isPlaying ? 'Pause' : 'Play'} ${fileName}`);
  const icon = playBtn.querySelector('i');
  if (icon) {
    icon.className = isPlaying ? 'fa-solid fa-pause' : 'fa-solid fa-play';
  }
}

function syncMediaProgressReadout(
  mediaEl: HTMLMediaElement,
  scrubber: HTMLInputElement | null,
  timeEl: HTMLElement | null,
): void {
  const duration = mediaEl.duration;
  const current = mediaEl.currentTime || 0;
  if (scrubber && Number.isFinite(duration) && duration > 0) {
    scrubber.value = String(Math.max(0, Math.min(100, (current / duration) * 100)));
  }
  if (timeEl) {
    const totalLabel = Number.isFinite(duration) && duration > 0 ? FormatMediaDuration(duration) : '--:--';
    timeEl.textContent = `${FormatMediaDuration(current)} / ${totalLabel}`;
  }
}
